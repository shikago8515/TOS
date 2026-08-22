import { describe, expect, it, vi } from 'vitest'

import type {
  BatchSaveResponse,
  ImportResult,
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
  reject: (reason?: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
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
  importRelease?: (file: File) => Promise<ImportResult>
  confirm?: (count: number) => Promise<boolean>
  scheduler?: {
    setInterval: (handler: () => void, timeout: number) => number
    clearInterval: (timer: number) => void
  }
  isVisible?: () => boolean
  currentYear?: number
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
    importRelease: vi.fn(overrides.importRelease ?? (async () => ({
      batch_id: 'release-batch',
      imported_count: 2,
      duplicate: false,
    }))),
    confirm: vi.fn(overrides.confirm ?? (async () => true)),
    notifyError: vi.fn(),
  }
  const model = useSophiaOcAvailable({
    api: {
      getFilters: calls.filters,
      getMatrix: calls.matrix,
      getRevision: calls.revision,
      saveStatusOverridesBatch: calls.saveBatch,
      exportMatrix: calls.exportMatrix,
      importRelease: calls.importRelease,
    },
    confirmStatusChange: ({ cellCount }) => calls.confirm(cellCount),
    notifyError: calls.notifyError,
    scheduler: overrides.scheduler,
    isDocumentVisible: overrides.isVisible,
    currentYear: overrides.currentYear,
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

  it('provides the stable eight-year window and always includes an out-of-window selected year', () => {
    const { model } = createHarness({ currentYear: 2030 })

    expect(model.year.value).toBe(2030)
    expect(model.yearOptions.value).toEqual([2028, 2029, 2030, 2031, 2032, 2033, 2034, 2035])

    model.year.value = 2040
    expect(model.yearOptions.value).toEqual([2028, 2029, 2030, 2031, 2032, 2033, 2034, 2035, 2040])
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

  it('deduplicates selected rows and rejects empty Pack or empty selection before confirmation', async () => {
    const { model, calls } = createHarness()
    await model.initialize()

    model.selectedRows.value = [firstRow, firstRow]
    await model.applyStatus('SS26 CORE PACK', 'Y', 'selected')
    expect(calls.confirm).toHaveBeenCalledWith(1)
    expect(calls.saveBatch).toHaveBeenLastCalledWith({
      cells: [
        { factory_code: '1L8006', order_month: '2026-08', pack: 'SS26 CORE PACK', status: 'Y' },
      ],
    })

    calls.confirm.mockClear()
    calls.saveBatch.mockClear()
    model.selectedRows.value = []
    await model.applyStatus('SS26 CORE PACK', 'N', 'selected')
    await model.applyStatus('', 'N', 'filtered')
    expect(calls.confirm).not.toHaveBeenCalled()
    expect(calls.saveBatch).not.toHaveBeenCalled()
  })

  it('invalidates old rows before a query and blocks every mutation after the latest matrix fails', async () => {
    const pendingMatrix = deferred<OcMatrixResponse>()
    const { model, calls } = createHarness({
      getMatrix: vi.fn()
        .mockResolvedValueOnce(matrix)
        .mockImplementationOnce(() => pendingMatrix.promise),
    })
    await model.initialize()
    model.selectedRows.value = [firstRow]
    model.selectedFactoryCodes.value = ['3LP001']

    const reload = model.loadMatrix()
    expect(model.matrixReadyForCurrentQuery.value).toBe(false)
    expect(model.canMutateStatus.value).toBe(false)
    expect(model.selectedRows.value).toEqual([])
    pendingMatrix.reject(new Error('matrix failed'))
    await expect(reload).resolves.toBe(false)

    await model.applyStatus('SS26 CORE PACK', 'Y', 'filtered')
    await model.applyCellStatus(firstRow, 'SS26 CORE PACK', null)
    expect(calls.confirm).not.toHaveBeenCalled()
    expect(calls.saveBatch).not.toHaveBeenCalled()
  })

  it('holds one mutation lock while confirmation is pending and releases it on cancel or error', async () => {
    const pendingConfirm = deferred<boolean>()
    const { model, calls } = createHarness({ confirm: () => pendingConfirm.promise })
    await model.initialize()

    const firstMutation = model.applyStatus('SS26 CORE PACK', 'Y', 'filtered')
    expect(model.statusSaving.value).toBe(true)
    const secondMutation = model.applyStatus('FW26 WINTER PACK', 'N', 'filtered')
    expect(calls.confirm).toHaveBeenCalledTimes(1)
    expect(calls.saveBatch).not.toHaveBeenCalled()

    pendingConfirm.resolve(false)
    await Promise.all([firstMutation, secondMutation])
    expect(model.statusSaving.value).toBe(false)

    calls.confirm.mockRejectedValueOnce(new Error('confirm failed'))
    await expect(model.applyStatus('SS26 CORE PACK', 'Y', 'filtered')).resolves.toBeUndefined()
    expect(model.statusSaving.value).toBe(false)
    expect(calls.saveBatch).not.toHaveBeenCalled()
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

  it('requires an explicit Factory selection before exporting the summary', async () => {
    const { model, calls } = createHarness()
    await model.initialize()

    await model.exportView('summary')
    expect(calls.exportMatrix).not.toHaveBeenCalled()
    expect(calls.notifyError).toHaveBeenCalledWith('请先选择需要汇总的工厂。')

    model.selectedFactoryCodes.value = ['F001', 'F002']
    await model.exportView('summary')
    expect(calls.exportMatrix).toHaveBeenCalledWith(
      expect.objectContaining({ factoryCodes: ['F001', 'F002'] }),
      'summary',
    )
  })

  it('publishes Factory selection only after its matrix query succeeds', async () => {
    const pending = deferred<OcMatrixResponse>()
    const { model } = createHarness({
      getMatrix: vi.fn()
        .mockResolvedValueOnce(matrix)
        .mockImplementationOnce(() => pending.promise),
    })
    await model.initialize()
    expect(model.appliedFactoryCodes.value).toEqual([])

    model.selectedFactoryCodes.value = ['F001', 'F002']
    const reload = model.loadMatrix()
    expect(model.appliedFactoryCodes.value).toEqual([])
    pending.resolve(matrix)
    await reload

    expect(model.appliedFactoryCodes.value).toEqual(['F001', 'F002'])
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

  it('keeps an old revision matrix stale when a newer standalone filter query fails', async () => {
    const oldRevisionMatrix = deferred<OcMatrixResponse>()
    const initialMatrix = { ...matrix, details: [firstRow] }
    const refreshedMatrix = { ...matrix, details: [secondRow] }
    const revisions = [
      { revision: 1, updated_at: '' },
      { revision: 2, updated_at: '' },
      { revision: 2, updated_at: '' },
    ]
    const { model, calls } = createHarness({
      getRevision: async () => revisions.shift() ?? { revision: 2, updated_at: '' },
      getFilters: vi.fn()
        .mockResolvedValueOnce(filters)
        .mockResolvedValueOnce(filters)
        .mockRejectedValueOnce(new Error('new filters failed'))
        .mockResolvedValueOnce(filters),
      getMatrix: vi.fn()
        .mockResolvedValueOnce(initialMatrix)
        .mockImplementationOnce(() => oldRevisionMatrix.promise)
        .mockResolvedValueOnce(refreshedMatrix),
    })
    await model.initialize()

    const revisionReload = model.checkRevision()
    for (let attempt = 0; attempt < 10 && calls.matrix.mock.calls.length < 2; attempt += 1) {
      await Promise.resolve()
    }
    expect(calls.matrix).toHaveBeenCalledTimes(2)
    await expect(model.loadFilters()).resolves.toBe(false)
    oldRevisionMatrix.resolve(refreshedMatrix)
    await revisionReload

    expect(model.matrix.value.details).toEqual([firstRow])
    expect(model.matrixReadyForCurrentQuery.value).toBe(false)
    expect(model.errorMessage.value).toContain('new filters failed')
    await model.applyCellStatus(firstRow, 'SS26 CORE PACK', 'Y')
    expect(calls.saveBatch).not.toHaveBeenCalled()

    await model.checkRevision()
    expect(calls.matrix).toHaveBeenCalledTimes(3)
    expect(model.matrix.value.details).toEqual([secondRow])
    expect(model.matrixReadyForCurrentQuery.value).toBe(true)
  })

  it('waits for the revision baseline before starting the initialization refresh', async () => {
    const pendingBaseline = deferred<OcRevisionResponse>()
    const { model, calls } = createHarness({
      getRevision: () => pendingBaseline.promise,
    })

    const initialization = model.initialize()
    await Promise.resolve()
    await Promise.resolve()
    expect(calls.filters).not.toHaveBeenCalled()
    expect(calls.matrix).not.toHaveBeenCalled()

    pendingBaseline.resolve({ revision: 1, updated_at: '' })
    await initialization
    expect(calls.filters).toHaveBeenCalledTimes(1)
    expect(calls.matrix).toHaveBeenCalledTimes(1)
    expect(model.canMutateStatus.value).toBe(true)
  })

  it('blocks status writes for a successful matrix while the revision baseline is pending', async () => {
    const pendingBaseline = deferred<OcRevisionResponse>()
    const { model, calls } = createHarness({
      getRevision: () => pendingBaseline.promise,
    })

    const baselineRequest = model.checkRevision()
    await expect(model.loadMatrix()).resolves.toBe(true)
    expect(model.matrixReadyForCurrentQuery.value).toBe(true)
    expect(model.canMutateStatus.value).toBe(false)
    await model.applyCellStatus(firstRow, 'SS26 CORE PACK', 'Y')
    expect(calls.saveBatch).not.toHaveBeenCalled()

    pendingBaseline.resolve({ revision: 1, updated_at: '' })
    await baselineRequest
    expect(model.canMutateStatus.value).toBe(true)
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

  it('keeps the known baseline after a revision failure and retries a newer revision until refresh succeeds', async () => {
    const getRevision = vi.fn()
      .mockResolvedValueOnce({ revision: 1, updated_at: '' })
      .mockRejectedValueOnce(new Error('revision unavailable'))
      .mockResolvedValueOnce({ revision: 2, updated_at: '' })
      .mockResolvedValueOnce({ revision: 2, updated_at: '' })
      .mockResolvedValueOnce({ revision: 2, updated_at: '' })
    const { model, calls } = createHarness({
      getRevision,
      getMatrix: vi.fn()
        .mockResolvedValueOnce(matrix)
        .mockRejectedValueOnce(new Error('revision recovery failed'))
        .mockResolvedValueOnce({ ...matrix, details: [secondRow] }),
    })
    await model.initialize()
    expect(model.revisionHealthy.value).toBe(true)
    expect(model.canMutateStatus.value).toBe(true)

    await model.checkRevision()
    expect(model.revisionHealthy.value).toBe(false)
    expect(model.matrixReadyForCurrentQuery.value).toBe(true)
    expect(model.canMutateStatus.value).toBe(false)
    await model.applyStatus('SS26 CORE PACK', 'Y', 'filtered')
    expect(calls.saveBatch).not.toHaveBeenCalled()

    await model.checkRevision()
    expect(model.revisionHealthy.value).toBe(false)
    expect(model.matrixReadyForCurrentQuery.value).toBe(false)
    expect(model.canMutateStatus.value).toBe(false)

    await model.checkRevision()
    expect(model.revisionHealthy.value).toBe(true)
    expect(model.canMutateStatus.value).toBe(true)
    expect(model.matrix.value.details).toEqual([secondRow])
    expect(calls.matrix).toHaveBeenCalledTimes(3)

    await model.checkRevision()
    expect(calls.matrix).toHaveBeenCalledTimes(3)
  })

  it('does not let a lower revision response restore authorization after an endpoint failure', async () => {
    const getRevision = vi.fn()
      .mockResolvedValueOnce({ revision: 2, updated_at: '' })
      .mockRejectedValueOnce(new Error('revision unavailable'))
      .mockResolvedValueOnce({ revision: 1, updated_at: '' })
      .mockResolvedValueOnce({ revision: 2, updated_at: '' })
    const { model, calls } = createHarness({
      getRevision,
    })
    await model.initialize()

    await model.checkRevision()
    expect(model.revisionHealthy.value).toBe(false)
    expect(model.canMutateStatus.value).toBe(false)
    expect(model.errorMessage.value).toContain('revision unavailable')

    await model.checkRevision()
    expect(model.revisionHealthy.value).toBe(false)
    expect(model.canMutateStatus.value).toBe(false)
    expect(model.errorMessage.value).toContain('revision unavailable')
    expect(calls.matrix).toHaveBeenCalledTimes(1)

    await model.checkRevision()
    expect(model.revisionHealthy.value).toBe(true)
    expect(model.canMutateStatus.value).toBe(true)
    expect(calls.matrix).toHaveBeenCalledTimes(1)
  })

  it('keeps revision authorization blocked when a pending save refresh finishes after an endpoint failure', async () => {
    const pendingSave = deferred<BatchSaveResponse>()
    const pendingRevision = deferred<OcRevisionResponse>()
    const getRevision = vi.fn()
      .mockResolvedValueOnce({ revision: 1, updated_at: '' })
      .mockImplementationOnce(() => pendingRevision.promise)
      .mockResolvedValueOnce({ revision: 2, updated_at: '' })
    const { model, calls } = createHarness({
      getRevision,
      saveBatch: () => pendingSave.promise,
    })
    await model.initialize()

    const saveRequest = model.applyCellStatus(firstRow, 'SS26 CORE PACK', 'Y')
    for (let attempt = 0; attempt < 10 && calls.saveBatch.mock.calls.length === 0; attempt += 1) {
      await Promise.resolve()
    }
    expect(calls.saveBatch).toHaveBeenCalledTimes(1)

    const revisionRequest = model.checkRevision()
    pendingRevision.reject(new Error('revision unavailable'))
    await revisionRequest
    expect(model.revisionHealthy.value).toBe(false)

    pendingSave.resolve({
      created_count: 0,
      updated_count: 1,
      deleted_count: 0,
      revision: 2,
    })
    await saveRequest
    expect(calls.matrix).toHaveBeenCalledTimes(2)
    expect(model.revisionHealthy.value).toBe(false)
    expect(model.canMutateStatus.value).toBe(false)

    await model.applyCellStatus(firstRow, 'SS26 CORE PACK', 'N')
    expect(calls.saveBatch).toHaveBeenCalledTimes(1)

    await model.checkRevision()
    expect(model.revisionHealthy.value).toBe(true)
    expect(model.canMutateStatus.value).toBe(true)
  })

  it('retries the same first recovered revision until its atomic refresh succeeds', async () => {
    const getRevision = vi.fn()
      .mockRejectedValueOnce(new Error('initial revision unavailable'))
      .mockResolvedValue({ revision: 7, updated_at: '' })
    const { model, calls } = createHarness({
      getRevision,
      getMatrix: vi.fn()
        .mockResolvedValueOnce(matrix)
        .mockRejectedValueOnce(new Error('baseline refresh failed'))
        .mockResolvedValueOnce({ ...matrix, details: [secondRow] }),
    })

    await model.initialize()
    expect(model.matrixReadyForCurrentQuery.value).toBe(true)
    expect(model.revisionHealthy.value).toBe(false)
    expect(model.canMutateStatus.value).toBe(false)

    await model.checkRevision()
    expect(calls.matrix).toHaveBeenCalledTimes(2)
    expect(model.matrixReadyForCurrentQuery.value).toBe(false)
    expect(model.revisionHealthy.value).toBe(false)
    expect(model.canMutateStatus.value).toBe(false)

    await model.checkRevision()
    expect(calls.matrix).toHaveBeenCalledTimes(3)
    expect(model.matrix.value.details).toEqual([secondRow])
    expect(model.matrixReadyForCurrentQuery.value).toBe(true)
    expect(model.revisionHealthy.value).toBe(true)
    expect(model.canMutateStatus.value).toBe(true)

    await model.checkRevision()
    expect(calls.matrix).toHaveBeenCalledTimes(3)
  })

  it('does not let stale poll revision 12 cancel a pending post-save revision 13 refresh', async () => {
    const pendingSave = deferred<BatchSaveResponse>()
    const stalePoll = deferred<OcRevisionResponse>()
    const revision13Matrix = deferred<OcMatrixResponse>()
    const getRevision = vi.fn()
      .mockResolvedValueOnce({ revision: 11, updated_at: '' })
      .mockImplementationOnce(() => stalePoll.promise)
      .mockResolvedValue({ revision: 13, updated_at: '' })
    const { model, calls } = createHarness({
      getRevision,
      saveBatch: () => pendingSave.promise,
      getMatrix: vi.fn()
        .mockResolvedValueOnce(matrix)
        .mockImplementationOnce(() => revision13Matrix.promise)
        .mockResolvedValue(matrix),
    })
    await model.initialize()

    const saveRequest = model.applyCellStatus(firstRow, 'SS26 CORE PACK', 'Y')
    for (let attempt = 0; attempt < 10 && calls.saveBatch.mock.calls.length === 0; attempt += 1) {
      await Promise.resolve()
    }
    expect(calls.saveBatch).toHaveBeenCalledTimes(1)
    const stalePollRequest = model.checkRevision()
    expect(getRevision).toHaveBeenCalledTimes(2)

    pendingSave.resolve({
      created_count: 0,
      updated_count: 1,
      deleted_count: 0,
      revision: 13,
    })
    for (let attempt = 0; attempt < 10 && calls.matrix.mock.calls.length < 2; attempt += 1) {
      await Promise.resolve()
    }
    expect(calls.matrix).toHaveBeenCalledTimes(2)

    stalePoll.resolve({ revision: 12, updated_at: '' })
    await stalePollRequest
    expect(calls.filters).toHaveBeenCalledTimes(2)
    expect(calls.matrix).toHaveBeenCalledTimes(2)
    expect(model.canMutateStatus.value).toBe(false)

    revision13Matrix.resolve({ ...matrix, details: [secondRow] })
    await saveRequest
    expect(model.matrix.value.details).toEqual([secondRow])
    expect(model.revisionHealthy.value).toBe(true)
    expect(model.canMutateStatus.value).toBe(true)

    await model.checkRevision()
    expect(calls.matrix).toHaveBeenCalledTimes(2)
  })

  it('does not let stale save revision 13 cancel a pending poll revision 14 refresh', async () => {
    const pendingSave = deferred<BatchSaveResponse>()
    const revision14Matrix = deferred<OcMatrixResponse>()
    const getRevision = vi.fn()
      .mockResolvedValueOnce({ revision: 12, updated_at: '' })
      .mockResolvedValue({ revision: 14, updated_at: '' })
    const { model, calls } = createHarness({
      getRevision,
      saveBatch: () => pendingSave.promise,
      getMatrix: vi.fn()
        .mockResolvedValueOnce(matrix)
        .mockImplementationOnce(() => revision14Matrix.promise)
        .mockResolvedValue(matrix),
    })
    await model.initialize()

    const saveRequest = model.applyCellStatus(firstRow, 'SS26 CORE PACK', 'Y')
    for (let attempt = 0; attempt < 10 && calls.saveBatch.mock.calls.length === 0; attempt += 1) {
      await Promise.resolve()
    }
    expect(calls.saveBatch).toHaveBeenCalledTimes(1)

    const revision14Request = model.checkRevision()
    for (let attempt = 0; attempt < 10 && calls.matrix.mock.calls.length < 2; attempt += 1) {
      await Promise.resolve()
    }
    expect(calls.matrix).toHaveBeenCalledTimes(2)

    pendingSave.resolve({
      created_count: 0,
      updated_count: 1,
      deleted_count: 0,
      revision: 13,
    })
    await saveRequest
    expect(calls.filters).toHaveBeenCalledTimes(2)
    expect(calls.matrix).toHaveBeenCalledTimes(2)
    expect(model.canMutateStatus.value).toBe(false)

    revision14Matrix.resolve({ ...matrix, details: [secondRow] })
    await revision14Request
    expect(model.matrix.value.details).toEqual([secondRow])
    expect(model.revisionHealthy.value).toBe(true)
    expect(model.canMutateStatus.value).toBe(true)

    await model.checkRevision()
    expect(calls.matrix).toHaveBeenCalledTimes(2)
  })

  it('retries the same changed revision after a failed matrix reload', async () => {
    const revisions = [
      { revision: 4, updated_at: '' },
      { revision: 5, updated_at: '' },
      { revision: 5, updated_at: '' },
    ]
    const { model, calls } = createHarness({
      getRevision: async () => revisions.shift() ?? { revision: 5, updated_at: '' },
      getMatrix: vi.fn()
        .mockResolvedValueOnce(matrix)
        .mockRejectedValueOnce(new Error('revision reload failed'))
        .mockResolvedValueOnce({ ...matrix, details: [secondRow] }),
    })
    await model.initialize()

    await model.checkRevision()
    expect(model.matrixReadyForCurrentQuery.value).toBe(false)
    await model.checkRevision()

    expect(calls.matrix).toHaveBeenCalledTimes(3)
    expect(model.matrix.value.details).toEqual([secondRow])
    expect(model.matrixReadyForCurrentQuery.value).toBe(true)
  })

  it('retries the same saved revision after the post-save and first poll reloads fail', async () => {
    const revisions = [
      { revision: 1, updated_at: '' },
      { revision: 2, updated_at: '' },
      { revision: 2, updated_at: '' },
    ]
    const { model, calls } = createHarness({
      getRevision: async () => revisions.shift() ?? { revision: 2, updated_at: '' },
      getMatrix: vi.fn()
        .mockResolvedValueOnce(matrix)
        .mockRejectedValueOnce(new Error('post-save reload failed'))
        .mockRejectedValueOnce(new Error('first poll reload failed'))
        .mockResolvedValueOnce({ ...matrix, details: [secondRow] }),
    })
    await model.initialize()

    await model.applyCellStatus(firstRow, 'SS26 CORE PACK', 'Y')
    expect(model.matrixReadyForCurrentQuery.value).toBe(false)
    await model.checkRevision()
    expect(model.matrixReadyForCurrentQuery.value).toBe(false)
    await model.checkRevision()

    expect(calls.matrix).toHaveBeenCalledTimes(4)
    expect(model.matrix.value.details).toEqual([secondRow])
    expect(model.matrixReadyForCurrentQuery.value).toBe(true)
  })

  it('keeps imported data stale when its atomic filter refresh fails', async () => {
    const { model, calls } = createHarness({
      getFilters: vi.fn()
        .mockResolvedValueOnce(filters)
        .mockRejectedValueOnce(new Error('import filters failed')),
      getMatrix: vi.fn()
        .mockResolvedValueOnce(matrix)
        .mockResolvedValueOnce({ ...matrix, details: [secondRow] }),
    })
    await model.initialize()

    await model.importRelease({ name: 'release.xlsx' } as File)

    expect(calls.importRelease).toHaveBeenCalledTimes(1)
    expect(calls.matrix).toHaveBeenCalledTimes(1)
    expect(calls.revision).toHaveBeenCalledTimes(1)
    expect(model.matrixReadyForCurrentQuery.value).toBe(false)
    expect(model.errorMessage.value).toContain('import filters failed')
    await model.applyStatus('SS26 CORE PACK', 'Y', 'filtered')
    expect(calls.saveBatch).not.toHaveBeenCalled()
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

  it('formats incomplete forecast warnings for business users', () => {
    const { model } = createHarness()

    expect(model.warningLabel({
      code: 'incomplete_forecast',
      count: 2,
      examples: ['WN-001', 'WN-002'],
    })).toBe('2 条 All Styles 未同时填写 FC Month 与 FC Qty：WN-001, WN-002')
  })
})
