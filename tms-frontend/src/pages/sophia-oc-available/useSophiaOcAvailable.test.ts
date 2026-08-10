import { describe, expect, it, vi } from 'vitest'

import type {
  BatchSaveResponse,
  OcDetailRow,
  OcFiltersResponse,
  OcMatrixResponse,
  OcQuery,
  OcRevisionResponse,
  StatusOverrideBatchRequest,
} from '../../features/oc/ocTypes'
import { useSophiaOcAvailable } from './useSophiaOcAvailable'

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

const filters: OcFiltersResponse = {
  year: 2026,
  factories: [
    { factory_code: '1L8006', factory_name: 'DDSLT' },
    { factory_code: '3LP001', factory_name: 'XO' },
  ],
  seasons: ['SS26', 'FW26', 'SS27'],
  packs: [
    { season: 'SS26', pack: 'SS26 CORE PACK' },
    { season: 'FW26', pack: 'FW26 WINTER PACK' },
    { season: 'SS27', pack: 'SS27 RC LIBERTY PACK' },
  ],
  months: ['2026-08', '2026-09'],
}

function detailRow(factoryCode: string, factoryName: string, month: string): OcDetailRow {
  return {
    factory_code: factoryCode,
    factory_name: factoryName,
    month,
    capacity_value: 100_000,
    existing_order_quantity: 20_000,
    planned_total_order: 30_000,
    oc_available: 50_000,
    packs: {
      'SS26 CORE PACK': {
        forecast_quantity: 50_000,
        existing_quantity: 20_000,
        planned_quantity: 30_000,
        status: 'N',
        status_source: 'calculated',
      },
      'FW26 WINTER PACK': {
        forecast_quantity: 20_000,
        existing_quantity: 20_000,
        planned_quantity: 0,
        status: 'Y',
        status_source: 'calculated',
      },
      'SS27 RC LIBERTY PACK': {
        forecast_quantity: 0,
        existing_quantity: 0,
        planned_quantity: 0,
        status: 'N',
        status_source: 'calculated',
      },
    },
  }
}

const firstRow = detailRow('1L8006', 'DDSLT', '2026-08')
const secondRow = detailRow('3LP001', 'XO', '2026-09')

const matrix: OcMatrixResponse = {
  year: 2026,
  packs: ['SS26', 'SS26 CORE PACK', 'FW26 WINTER PACK', 'SS27 RC LIBERTY PACK'],
  details: [firstRow, secondRow],
  summary: [
    {
      month: '2026-08',
      factories: [
        { factory_code: '1L8006', factory_name: 'DDSLT' },
        { factory_code: '3LP001', factory_name: 'XO' },
      ],
      factory_count: 2,
      capacity_value: 200_000,
      existing_order_quantity: 40_000,
      planned_total_order: 60_000,
      oc_available: 100_000,
    },
  ],
  warnings: [],
}

function createHarness(overrides: {
  getFilters?: (year: number, seasons: string[]) => Promise<OcFiltersResponse>
  getMatrix?: (query: OcQuery) => Promise<OcMatrixResponse>
  getRevision?: () => Promise<OcRevisionResponse>
  saveBatch?: (payload: StatusOverrideBatchRequest) => Promise<BatchSaveResponse>
  exportMatrix?: (query: OcQuery, view: 'detail' | 'summary') => Promise<void>
  confirm?: (count: number) => Promise<boolean>
  scheduler?: {
    setInterval: (handler: () => void, timeout: number) => number
    clearInterval: (timer: number) => void
  }
  isVisible?: () => boolean
} = {}) {
  const calls = {
    filters: vi.fn(overrides.getFilters ?? (async () => filters)),
    matrix: vi.fn(overrides.getMatrix ?? (async () => matrix)),
    revision: vi.fn(overrides.getRevision ?? (async () => ({ revision: 1, updated_at: '' }))),
    saveBatch: vi.fn(overrides.saveBatch ?? (async () => ({
      created_count: 0,
      updated_count: 1,
      deleted_count: 0,
      revision: 2,
    }))),
    exportMatrix: vi.fn(overrides.exportMatrix ?? (async () => undefined)),
    confirm: vi.fn(overrides.confirm ?? (async () => true)),
  }
  const model = useSophiaOcAvailable({
    api: {
      getFilters: calls.filters,
      getMatrix: calls.matrix,
      getRevision: calls.revision,
      saveStatusOverridesBatch: calls.saveBatch,
      exportMatrix: calls.exportMatrix,
    },
    confirmStatusChange: ({ cellCount }) => calls.confirm(cellCount),
    scheduler: overrides.scheduler,
    isDocumentVisible: overrides.isVisible,
    registerLifecycle: false,
  })
  return { model, calls }
}

describe('useSophiaOcAvailable', () => {
  it('defaults Year 2026 to seasons and exposes only real packs for those seasons', async () => {
    const { model, calls } = createHarness()

    await model.initialize()

    expect(model.year.value).toBe(2026)
    expect(model.selectedSeasons.value).toEqual(['SS26', 'FW26', 'SS27'])
    expect(calls.filters).toHaveBeenCalledWith(2026, ['SS26', 'FW26', 'SS27'])
    expect(model.packOptions.value.map((option) => option.pack)).toEqual([
      'SS26 CORE PACK',
      'FW26 WINTER PACK',
      'SS27 RC LIBERTY PACK',
    ])
    expect(model.displayPacks.value).toEqual([
      'SS26 CORE PACK',
      'FW26 WINTER PACK',
      'SS27 RC LIBERTY PACK',
    ])
  })

  it('builds explicit filtered, selected, and single-cell status payloads after confirming count', async () => {
    const { model, calls } = createHarness()
    await model.initialize()

    await model.applyStatus('SS26 CORE PACK', 'Y', 'filtered')
    expect(calls.confirm).toHaveBeenLastCalledWith(2)
    expect(calls.saveBatch).toHaveBeenLastCalledWith({
      cells: [
        { factory_code: '1L8006', order_month: '2026-08', pack: 'SS26 CORE PACK', status: 'Y' },
        { factory_code: '3LP001', order_month: '2026-09', pack: 'SS26 CORE PACK', status: 'Y' },
      ],
    })

    model.selectedRows.value = [secondRow]
    await model.applyStatus('FW26 WINTER PACK', 'N', 'selected')
    expect(calls.confirm).toHaveBeenLastCalledWith(1)
    expect(calls.saveBatch).toHaveBeenLastCalledWith({
      cells: [
        { factory_code: '3LP001', order_month: '2026-09', pack: 'FW26 WINTER PACK', status: 'N' },
      ],
    })

    await model.applyCellStatus(firstRow, 'SS27 RC LIBERTY PACK', null)
    expect(calls.saveBatch).toHaveBeenLastCalledWith({
      cells: [
        { factory_code: '1L8006', order_month: '2026-08', pack: 'SS27 RC LIBERTY PACK', status: null },
      ],
    })
  })

  it('maps custom sorting and exports through the same complete query', async () => {
    const { model, calls } = createHarness()
    await model.initialize()
    model.selectedFactoryCodes.value = ['3LP001']
    model.selectedMonths.value = ['2026-09']
    model.selectedPacks.value = ['SS27 RC LIBERTY PACK']

    await model.changeSort('oc_available', 'desc')
    const sortedQuery = calls.matrix.mock.calls.at(-1)?.[0]
    expect(sortedQuery).toEqual({
      year: 2026,
      factoryCodes: ['3LP001'],
      seasons: ['SS26', 'FW26', 'SS27'],
      packs: ['SS27 RC LIBERTY PACK'],
      months: ['2026-09'],
      sortBy: 'oc_available',
      sortOrder: 'desc',
    })

    await model.exportView('detail')
    expect(calls.exportMatrix).toHaveBeenCalledWith(sortedQuery, 'detail')
  })

  it('ignores stale matrix and filter responses that resolve out of order', async () => {
    const oldMatrix = deferred<OcMatrixResponse>()
    const newMatrix = deferred<OcMatrixResponse>()
    const oldFilters = deferred<OcFiltersResponse>()
    const newFilters = deferred<OcFiltersResponse>()
    const { model } = createHarness({
      getFilters: vi.fn()
        .mockResolvedValueOnce(filters)
        .mockImplementationOnce(() => oldFilters.promise)
        .mockImplementationOnce(() => newFilters.promise),
      getMatrix: vi.fn()
        .mockResolvedValueOnce(matrix)
        .mockImplementationOnce(() => oldMatrix.promise)
        .mockImplementationOnce(() => newMatrix.promise),
    })
    await model.initialize()

    const oldFilterLoad = model.loadFilters()
    const newFilterLoad = model.loadFilters()
    newFilters.resolve({ ...filters, months: ['2026-12'] })
    await newFilterLoad
    oldFilters.resolve({ ...filters, months: ['2026-01'] })
    await oldFilterLoad
    expect(model.filterOptions.value.months).toEqual(['2026-12'])

    const oldLoad = model.changeSort('month', 'asc')
    const newLoad = model.changeSort('capacity_value', 'desc')
    newMatrix.resolve({ ...matrix, details: [secondRow] })
    await newLoad
    oldMatrix.resolve({ ...matrix, details: [firstRow] })
    await oldLoad
    expect(model.matrix.value.details).toEqual([secondRow])
    expect(model.loading.value).toBe(false)
  })

  it('reloads filters and matrix only when the server revision changes', async () => {
    const revisions = [
      { revision: 4, updated_at: '' },
      { revision: 4, updated_at: '' },
      { revision: 5, updated_at: '' },
    ]
    const { model, calls } = createHarness({
      getRevision: async () => revisions.shift() ?? { revision: 5, updated_at: '' },
    })
    await model.initialize()
    expect(calls.matrix).toHaveBeenCalledTimes(1)

    await model.checkRevision()
    expect(calls.matrix).toHaveBeenCalledTimes(1)

    await model.checkRevision()
    expect(calls.filters).toHaveBeenCalledTimes(2)
    expect(calls.matrix).toHaveBeenCalledTimes(2)
  })

  it('runs one poll timer only while active and visible, then cleans it up', async () => {
    let visible = true
    let nextTimer = 0
    const activeTimers = new Map<number, () => void>()
    const scheduler = {
      setInterval: vi.fn((handler: () => void, timeout: number) => {
        expect(timeout).toBe(10_000)
        nextTimer += 1
        activeTimers.set(nextTimer, handler)
        return nextTimer
      }),
      clearInterval: vi.fn((timer: number) => {
        activeTimers.delete(timer)
      }),
    }
    const { model } = createHarness({ scheduler, isVisible: () => visible })

    await model.activatePage()
    await model.activatePage()
    expect(activeTimers.size).toBe(1)

    visible = false
    await model.handleVisibilityChange()
    expect(activeTimers.size).toBe(0)

    visible = true
    await model.handleVisibilityChange()
    expect(activeTimers.size).toBe(1)

    model.deactivatePage()
    expect(activeTimers.size).toBe(0)
    await model.activatePage()
    expect(activeTimers.size).toBe(1)
    model.dispose()
    expect(activeTimers.size).toBe(0)
  })

  it('formats summary factory names instead of returning the factory count', () => {
    const { model } = createHarness()

    expect(model.formatSummaryFactories(matrix.summary[0])).toBe(
      '1L8006 - DDSLT, 3LP001 - XO',
    )
  })
})
