// @vitest-environment jsdom

import { createApp, defineComponent, h, KeepAlive, nextTick, ref, type App } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiMocks = vi.hoisted(() => ({
  exportOcMatrix: vi.fn(),
  getOcFilters: vi.fn(),
  getOcMatrix: vi.fn(),
  getOcRevision: vi.fn(),
  importReleaseOrders: vi.fn(),
  saveStatusOverridesBatch: vi.fn(),
}))

const elementMocks = vi.hoisted(() => ({
  message: {
    error: vi.fn(),
    success: vi.fn(),
  },
  messageBox: {
    confirm: vi.fn(),
  },
}))

vi.mock('../../features/oc/ocApi', () => apiMocks)
vi.mock('element-plus', async () => {
  const actual = await vi.importActual<typeof import('element-plus')>('element-plus')
  return {
    ...actual,
    ElMessage: elementMocks.message,
    ElMessageBox: elementMocks.messageBox,
  }
})

import ElementPlus from 'element-plus'

import type {
  OcDetailRow,
  OcFiltersResponse,
  OcMatrixResponse,
  OcQuery,
} from '../../features/oc/ocTypes'
import SophiaOcAvailablePage from './SophiaOcAvailablePage.vue'

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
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
  packs: ['SS26 CORE PACK', 'FW26 WINTER PACK', 'SS27 RC LIBERTY PACK'],
  details: [firstRow, secondRow],
  summary: [
    {
      month: '2026-08',
      factories: filters.factories,
      factory_count: 2,
      capacity_value: 200_000,
      existing_order_quantity: 40_000,
      planned_total_order: 60_000,
      oc_available: 100_000,
    },
  ],
  warnings: [],
}

async function flushUi(): Promise<void> {
  await Promise.resolve()
  await nextTick()
  await new Promise((resolve) => window.setTimeout(resolve, 0))
  await nextTick()
}

async function waitUntil(assertion: () => boolean, message: string): Promise<void> {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (assertion()) return
    await flushUi()
  }
  throw new Error(`${message}: ${document.body.textContent ?? ''}`)
}

function click(element: Element): void {
  element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
}

function findButton(text: string): HTMLButtonElement {
  const button = Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
    .find((candidate) => candidate.textContent?.trim() === text)
  if (!button) throw new Error(`Missing button: ${text}`)
  return button
}

function findTextControl(text: string): HTMLElement {
  const control = Array.from(document.querySelectorAll<HTMLElement>('.el-radio-button'))
    .find((candidate) => candidate.textContent?.trim() === text)
  if (!control) throw new Error(`Missing text control: ${text}`)
  return control
}

function mainRows(): HTMLTableRowElement[] {
  return Array.from(document.querySelectorAll<HTMLTableRowElement>(
    '.oc-table-frame--batch .el-table__body-wrapper tbody tr',
  ))
}

function controlledPopup(trigger: HTMLElement): HTMLElement {
  const controller = trigger.matches('[aria-controls]')
    ? trigger
    : trigger.querySelector<HTMLElement>('[aria-controls]')
  const popupId = controller?.getAttribute('aria-controls')?.split(' ')[0]
  const popup = popupId ? document.getElementById(popupId) : null
  if (!popup) throw new Error(`Missing controlled popup for: ${trigger.outerHTML}`)
  return popup
}

async function selectFirstRow(): Promise<void> {
  const checkbox = mainRows()[0]?.querySelector<HTMLElement>('.el-checkbox')
  if (!checkbox) throw new Error('Missing first row checkbox')
  click(checkbox)
  await waitUntil(
    () => document.body.textContent?.includes('已选 1 行') === true,
    'selection-change did not select the first row',
  )
}

async function chooseBulkPack(pack: string): Promise<void> {
  const trigger = document.querySelector<HTMLElement>('.oc-status-toolbar__pack .el-select__wrapper')
  if (!trigger) throw new Error('Missing bulk Pack selector')
  click(trigger)
  await flushUi()
  const option = Array.from(controlledPopup(trigger).querySelectorAll<HTMLElement>('.el-select-dropdown__item'))
    .find((candidate) => candidate.textContent?.trim() === pack)
  if (!option) throw new Error(`Missing Pack option: ${pack}`)
  click(option)
  await waitUntil(() => trigger.textContent?.includes(pack) === true, 'bulk Pack was not selected')
}

function findHeader(label: string): HTMLElement {
  const header = Array.from(document.querySelectorAll<HTMLElement>('.el-table__header-wrapper th'))
    .find((candidate) => candidate.querySelector('.cell')?.textContent?.trim() === label)
  if (!header) throw new Error(`Missing table header: ${label}`)
  return header
}

let mountedApp: App<Element> | null = null
let showPage = ref(true)
let visibility = 'visible'
let activeTimers = new Map<number, () => void>()
let nextTimerId = 9000
let nativeSetInterval: typeof window.setInterval
let nativeClearInterval: typeof window.clearInterval

async function mountPage(keepAlive = false): Promise<void> {
  const root = document.createElement('div')
  root.id = 'app'
  document.body.append(root)
  showPage = ref(true)
  const Root = keepAlive
    ? defineComponent({
        setup() {
          return () => h(KeepAlive, null, {
            default: () => showPage.value ? h(SophiaOcAvailablePage) : null,
          })
        },
      })
    : SophiaOcAvailablePage
  mountedApp = createApp(Root)
  mountedApp.use(ElementPlus)
  mountedApp.mount(root)
  await waitUntil(() => document.body.textContent?.includes('DDSLT') === true, 'initial matrix did not render')
}

beforeEach(() => {
  document.body.innerHTML = ''
  visibility = 'visible'
  activeTimers = new Map()
  nextTimerId = 9000
  vi.stubGlobal('ResizeObserver', ResizeObserverStub)
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }))
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility as DocumentVisibilityState)
  nativeSetInterval = window.setInterval.bind(window)
  nativeClearInterval = window.clearInterval.bind(window)
  vi.spyOn(window, 'setInterval').mockImplementation((handler, timeout, ...args) => {
    if (timeout === 10_000 && typeof handler === 'function') {
      nextTimerId += 1
      activeTimers.set(nextTimerId, handler as () => void)
      return nextTimerId as never
    }
    return nativeSetInterval(handler, timeout, ...args) as never
  })
  vi.spyOn(window, 'clearInterval').mockImplementation((timer) => {
    if (typeof timer === 'number' && activeTimers.has(timer)) {
      activeTimers.delete(timer)
      return
    }
    nativeClearInterval(timer)
  })

  apiMocks.exportOcMatrix.mockReset().mockResolvedValue(undefined)
  apiMocks.getOcFilters.mockReset().mockResolvedValue(filters)
  apiMocks.getOcMatrix.mockReset().mockResolvedValue(matrix)
  apiMocks.getOcRevision.mockReset().mockResolvedValue({ revision: 1, updated_at: '' })
  apiMocks.importReleaseOrders.mockReset().mockResolvedValue({ batch_id: 'release', imported_count: 2, duplicate: false })
  apiMocks.saveStatusOverridesBatch.mockReset().mockResolvedValue({
    created_count: 0,
    updated_count: 1,
    deleted_count: 0,
    revision: 2,
  })
  elementMocks.message.error.mockReset()
  elementMocks.message.success.mockReset()
  elementMocks.messageBox.confirm.mockReset().mockResolvedValue(undefined)
})

afterEach(() => {
  mountedApp?.unmount()
  mountedApp = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('SophiaOcAvailablePage mounted behavior', () => {
  it('shows a selection prompt before rendering the Factory-first summary', async () => {
    await mountPage()
    expect(document.querySelector('.workbook-footer .workbook-status')).not.toBeNull()
    expect(document.querySelector('.workbook-footer .sheet-tabs')).toBeNull()
    expect(document.querySelector('.workbook-footer [aria-label="工作表缩放"]')).not.toBeNull()
    click(findTextControl('汇总'))
    await flushUi()

    expect(document.body.textContent).toContain('请先选择需要汇总的工厂')
    expect(document.querySelector('.workbook-pagination')).toBeNull()
    expect(apiMocks.getOcMatrix).toHaveBeenCalledTimes(1)
  })

  it('renders eight year options and submits selected and single-cell reset payloads after exact confirmation', async () => {
    await mountPage()

    const yearTrigger = document.querySelector<HTMLElement>('.oc-filters .el-select__wrapper')
    if (!yearTrigger) throw new Error('Missing Year selector')
    click(yearTrigger)
    await flushUi()
    const currentYear = new Date().getFullYear()
    const yearPopup = controlledPopup(yearTrigger)
    const yearLabels = Array.from(yearPopup.querySelectorAll<HTMLElement>('.el-select-dropdown__item'))
      .map((option) => option.textContent?.trim())
      .filter(Boolean)
    expect(yearLabels).toEqual(
      Array.from({ length: 8 }, (_, index) => String(currentYear - 2 + index)),
    )
    click(yearTrigger)

    await selectFirstRow()
    await chooseBulkPack('SS26 CORE PACK')
    click(findButton('设为 Y'))
    await waitUntil(() => apiMocks.saveStatusOverridesBatch.mock.calls.length === 1, 'selected status was not saved')
    expect(elementMocks.messageBox.confirm.mock.calls[0]?.[0]).toContain('1 个单元格')
    expect(apiMocks.saveStatusOverridesBatch).toHaveBeenLastCalledWith({
      cells: [
        { factory_code: '1L8006', order_month: '2026-08', pack: 'SS26 CORE PACK', status: 'Y' },
      ],
    })

    const resetButton = document.querySelector<HTMLButtonElement>(
      'button[aria-label="1L8006 / 2026-08 / SS26 CORE PACK 恢复默认"]',
    )
    expect(resetButton).not.toBeNull()
    click(resetButton as HTMLButtonElement)
    await waitUntil(() => apiMocks.saveStatusOverridesBatch.mock.calls.length === 2, 'single reset was not saved')
    expect(elementMocks.messageBox.confirm.mock.calls[1]?.[0]).toContain('1 个单元格')
    expect(apiMocks.saveStatusOverridesBatch).toHaveBeenLastCalledWith({
      cells: [
        { factory_code: '1L8006', order_month: '2026-08', pack: 'SS26 CORE PACK', status: null },
      ],
    })
  })

  it('resets a cleared sort before export and disables mutation controls for loading or stale rows', async () => {
    await mountPage()

    const availableHeader = findHeader('OC available')
    click(availableHeader)
    await waitUntil(
      () => apiMocks.getOcMatrix.mock.calls.at(-1)?.[0]?.sortBy === 'oc_available',
      'ascending custom sort did not run',
    )
    click(availableHeader)
    await waitUntil(
      () => apiMocks.getOcMatrix.mock.calls.at(-1)?.[0]?.sortOrder === 'desc',
      'descending custom sort did not run',
    )
    click(availableHeader)
    await waitUntil(
      () => {
        const query = apiMocks.getOcMatrix.mock.calls.at(-1)?.[0] as OcQuery | undefined
        return query?.sortBy === 'factory_code' && query.sortOrder === 'asc'
      },
      'cleared sort did not restore the default',
    )
    click(findButton('导出明细'))
    await waitUntil(() => apiMocks.exportOcMatrix.mock.calls.length === 1, 'export did not run')
    expect(apiMocks.exportOcMatrix.mock.calls[0]?.[0]).toMatchObject({
      sortBy: 'factory_code',
      sortOrder: 'asc',
    })

    await selectFirstRow()
    await chooseBulkPack('SS26 CORE PACK')
    expect(findButton('设为 Y').disabled).toBe(false)
    const failedMatrix = deferred<OcMatrixResponse>()
    apiMocks.getOcMatrix.mockImplementationOnce(() => failedMatrix.promise)
    document.querySelector<HTMLFormElement>('form.oc-filters')
      ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await flushUi()
    expect(findButton('设为 Y').disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('button[aria-label$="批量状态"]')?.disabled).toBe(true)
    failedMatrix.reject(new Error('query failed'))
    await waitUntil(() => document.body.textContent?.includes('query failed') === true, 'matrix error did not render')
    expect(findButton('设为 Y').disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('button[aria-label$="恢复默认"]')?.disabled).toBe(true)
  })

  it('wires mounted, activated, deactivated, visibility, and unmount without duplicate polling', async () => {
    const addListener = vi.spyOn(document, 'addEventListener')
    const removeListener = vi.spyOn(document, 'removeEventListener')
    await mountPage(true)

    expect(activeTimers.size).toBe(1)
    expect(addListener.mock.calls.filter(([event]) => event === 'visibilitychange')).toHaveLength(1)

    showPage.value = false
    await flushUi()
    expect(activeTimers.size).toBe(0)
    showPage.value = true
    await waitUntil(() => activeTimers.size === 1, 'activated page did not restart polling')

    visibility = 'hidden'
    document.dispatchEvent(new Event('visibilitychange'))
    await flushUi()
    expect(activeTimers.size).toBe(0)
    visibility = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    await waitUntil(() => activeTimers.size === 1, 'visible page did not restart polling')

    mountedApp?.unmount()
    mountedApp = null
    expect(activeTimers.size).toBe(0)
    expect(removeListener.mock.calls.filter(([event]) => event === 'visibilitychange')).toHaveLength(1)
  })
})
