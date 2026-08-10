// @vitest-environment jsdom

import { createApp, defineComponent, h, nextTick, type App } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiMocks = vi.hoisted(() => ({
  createAllStyle: vi.fn(),
  deleteAllStyle: vi.fn(),
  downloadOcWorkbook: vi.fn(),
  getOcMasterFilterOptions: vi.fn(),
  getOcRevision: vi.fn(),
  importOcWorkbook: vi.fn(),
  listAllStyles: vi.fn(),
  listOcFactories: vi.fn(),
  saveAllStylesBatch: vi.fn(),
  updateAllStyle: vi.fn(),
}))

const elementMocks = vi.hoisted(() => ({
  message: {
    error: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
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
  AllStyleRecord,
  BatchSaveResponse,
  OcFactoryRecord,
  PagedResponse,
} from '../../features/oc/ocTypes'
import DatabaseAllStylesPage, {
  adjustAllStyleDraftQuantities,
  applyAllStylesPaste,
  createAllStyleDraftRows,
  markAllStyleConflicts,
  resolveAllStylesRevisionAction,
  validateAllStyleDraftRows,
  type AllStyleEditableKey,
} from './DatabaseAllStylesPage.vue'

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

const factory: OcFactoryRecord = {
  factory_code: '1L8006',
  factory_name: 'DDSLT',
  is_active: true,
  updated_at: '2026-08-10T10:00:00',
}

const inactiveFactory: OcFactoryRecord = {
  factory_code: '1L9999',
  factory_name: 'INACTIVE',
  is_active: false,
  updated_at: '2026-08-10T10:00:00',
}

const record: AllStyleRecord = {
  id: 7,
  pack: 'SS27 RC',
  season: 'SS27',
  working_number: 'WN-001',
  factory_code: factory.factory_code,
  factory_name: factory.factory_name,
  merch: 'JANE',
  fc_month: '2026-09',
  fc_quantity: 1200,
  updated_at: '2026-08-10T10:01:00',
}

const allEditableColumns: AllStyleEditableKey[] = [
  'pack',
  'season',
  'working_number',
  'factory_code',
  'factory_name',
  'merch',
  'fc_month',
  'fc_quantity',
]

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function pageResponse(items: AllStyleRecord[]): PagedResponse<AllStyleRecord> {
  return { items, total: items.length, page: 1, page_size: 50 }
}

async function flushUi(): Promise<void> {
  await Promise.resolve()
  await nextTick()
  await new Promise((resolve) => window.setTimeout(resolve, 0))
  await nextTick()
}

async function waitUntil(assertion: () => boolean, message: string): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (assertion()) return
    await flushUi()
  }
  throw new Error(`${message}: ${document.body.textContent ?? ''}`)
}

function click(element: Element): void {
  element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
}

function setInput(input: HTMLInputElement, value: string): void {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function findButton(ariaLabel: string): HTMLButtonElement {
  const button = document.querySelector<HTMLButtonElement>(`button[aria-label="${ariaLabel}"]`)
  if (!button) throw new Error(`Missing button: ${ariaLabel}`)
  return button
}

function visiblePackInput(): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>('.oc-all-styles-table--editing .oc-edit-cell input')
  if (!input) throw new Error('Missing editable Pack input')
  return input
}

let mountedApp: App<Element> | null = null
let revisionTick: (() => void) | null = null
let nativeSetInterval: typeof window.setInterval
let nativeClearInterval: typeof window.clearInterval

async function mountPage(): Promise<void> {
  const root = document.createElement('div')
  root.id = 'app'
  document.body.append(root)
  mountedApp = createApp(DatabaseAllStylesPage)
  mountedApp.use(ElementPlus)
  mountedApp.component('RouterLink', defineComponent({
    setup(_props, { slots }) {
      return () => h('a', { href: '#/database/factories' }, slots.default?.())
    },
  }))
  mountedApp.mount(root)
  await waitUntil(() => document.body.textContent?.includes('WN-001') === true, 'initial records did not render')
}

beforeEach(() => {
  document.body.innerHTML = ''
  revisionTick = null
  vi.stubGlobal('ResizeObserver', ResizeObserverStub)
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }))
  nativeSetInterval = window.setInterval.bind(window)
  nativeClearInterval = window.clearInterval.bind(window)
  vi.spyOn(window, 'setInterval').mockImplementation((handler, timeout, ...args) => {
    if (timeout === 10_000 && typeof handler === 'function') {
      revisionTick = handler as () => void
      return 9876 as unknown as ReturnType<typeof window.setInterval>
    }
    return nativeSetInterval(handler, timeout, ...args) as unknown as ReturnType<typeof window.setInterval>
  })
  vi.spyOn(window, 'clearInterval').mockImplementation((timerId) => {
    if (timerId !== 9876) nativeClearInterval(timerId)
  })

  apiMocks.createAllStyle.mockReset().mockResolvedValue(record)
  apiMocks.deleteAllStyle.mockReset().mockResolvedValue({ ok: true })
  apiMocks.downloadOcWorkbook.mockReset().mockResolvedValue(undefined)
  apiMocks.getOcMasterFilterOptions.mockReset().mockResolvedValue({
    factories: [factory],
    seasons: ['SS27'],
    packs: ['SS27 RC'],
    months: ['2026-09'],
    merchs: ['JANE'],
  })
  apiMocks.getOcRevision.mockReset().mockResolvedValue({ revision: 1, updated_at: '2026-08-10T10:00:00' })
  apiMocks.importOcWorkbook.mockReset().mockResolvedValue({ batch_id: 'batch', imported_count: 1, duplicate: false })
  apiMocks.listAllStyles.mockReset().mockResolvedValue(pageResponse([record]))
  apiMocks.listOcFactories.mockReset().mockResolvedValue([factory])
  apiMocks.saveAllStylesBatch.mockReset().mockResolvedValue({
    created_count: 0,
    updated_count: 1,
    deleted_count: 0,
    revision: 2,
  } satisfies BatchSaveResponse)
  apiMocks.updateAllStyle.mockReset().mockResolvedValue(record)
  elementMocks.message.error.mockReset()
  elementMocks.message.success.mockReset()
  elementMocks.message.warning.mockReset()
  elementMocks.messageBox.confirm.mockReset().mockResolvedValue(undefined)
})

afterEach(() => {
  mountedApp?.unmount()
  mountedApp = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('DatabaseAllStylesPage batch helpers', () => {
  it('creates a deep-cloned draft that cannot mutate loaded records', () => {
    const records = [{ ...record }]
    const draft = createAllStyleDraftRows(records)

    draft[0].values.pack = 'FW27 RC'
    draft[0].values.fc_quantity = 2400

    expect(records[0].pack).toBe('SS27 RC')
    expect(records[0].fc_quantity).toBe(1200)
    expect(draft[0].original).toEqual({
      pack: 'SS27 RC',
      season: 'SS27',
      working_number: 'WN-001',
      factory_code: '1L8006',
      factory_name: 'DDSLT',
      merch: 'JANE',
      fc_month: '2026-09',
      fc_quantity: 1200,
    })
    expect(draft[0].values).not.toBe(draft[0].original)
  })

  it('accepts an empty FC pair and reports the exact half-complete cells', () => {
    const draft = createAllStyleDraftRows([{ ...record, fc_month: null, fc_quantity: null }])
    expect(validateAllStyleDraftRows(draft, [factory])).toEqual({})

    draft[0].values.fc_month = '2026-10'
    expect(validateAllStyleDraftRows(draft, [factory])).toEqual({
      'record-7': {
        fc_quantity: 'FC Quantity 必须与 FC Month 同时填写或同时为空。',
      },
    })

    draft[0].values.fc_month = null
    draft[0].values.fc_quantity = 3000
    expect(validateAllStyleDraftRows(draft, [factory])).toEqual({
      'record-7': {
        fc_month: 'FC Month 必须与 FC Quantity 同时填写或同时为空。',
      },
    })
  })

  it('maps paste through visible editable columns when Factory Name is hidden', () => {
    const draft = createAllStyleDraftRows([record])
    const visibleColumns = allEditableColumns.filter((column) => column !== 'factory_name')
    const pasted = applyAllStylesPaste(
      draft,
      '1l8006\tJESSICA\t2026-10\t3400',
      0,
      'factory_code',
      [factory],
      visibleColumns,
    )

    expect(pasted[0].values).toMatchObject({
      factory_code: '1L8006',
      factory_name: 'DDSLT',
      merch: 'JESSICA',
      fc_month: '2026-10',
      fc_quantity: 3400,
    })
  })

  it('keeps unknown or inactive pasted factory codes and blocks save with a cell error', () => {
    const draft = createAllStyleDraftRows([record])
    const unknown = applyAllStylesPaste(
      draft,
      'unknown',
      0,
      'factory_code',
      [factory, inactiveFactory],
      allEditableColumns,
    )
    expect(unknown[0].values.factory_code).toBe('UNKNOWN')
    expect(validateAllStyleDraftRows(unknown, [factory, inactiveFactory])['record-7']).toMatchObject({
      factory_code: 'Factory Code 不存在或已停用。',
    })

    const inactive = applyAllStylesPaste(
      draft,
      '1L9999',
      0,
      'factory_code',
      [factory, inactiveFactory],
      allEditableColumns,
    )
    expect(inactive[0].values.factory_code).toBe('1L9999')
    expect(validateAllStyleDraftRows(inactive, [factory, inactiveFactory])['record-7']).toMatchObject({
      factory_code: 'Factory Code 不存在或已停用。',
    })
  })

  it('adjusts only finite quantities while preserving null and invalid values', () => {
    const rows = createAllStyleDraftRows([
      record,
      { ...record, id: 8, fc_month: null, fc_quantity: null },
      { ...record, id: 9, fc_quantity: 'invalid' },
    ])
    const adjusted = adjustAllStyleDraftQuantities(
      rows,
      new Set(rows.map((row) => row.key)),
      1,
      500,
    )

    expect(adjusted[0].values.fc_quantity).toBe(1700)
    expect(adjusted[1].values.fc_quantity).toBeNull()
    expect(adjusted[2].values.fc_quantity).toBe('invalid')
    expect(validateAllStyleDraftRows(adjusted, [factory])['record-9']).toMatchObject({
      fc_quantity: 'FC Quantity 必须是大于或等于 0 的数字。',
    })
  })

  it('marks every submitted visible row and reports submitted deletes without guessing ids', () => {
    const draft = createAllStyleDraftRows([record, { ...record, id: 8 }])
    draft[0].values.merch = 'UPDATED'
    draft[1].deleted = true
    draft.push({
      key: 'new-row',
      values: { ...draft[0].values, working_number: 'WN-NEW' },
      deleted: false,
    })

    const conflict = markAllStyleConflicts(draft, new Set(draft.map((row) => row.key)))

    expect(conflict.rows.map((row) => row.values.working_number)).toEqual(['WN-001', 'WN-001', 'WN-NEW'])
    expect(conflict.conflictRowKeys).toEqual(new Set(['record-7', 'new-row']))
    expect(conflict.deletedConflictCount).toBe(1)
  })

  it('shows a reload banner for dirty revisions and reloads only clean data', () => {
    expect(resolveAllStylesRevisionAction(4, 5, true)).toBe('banner')
    expect(resolveAllStylesRevisionAction(4, 5, false)).toBe('reload')
    expect(resolveAllStylesRevisionAction(5, 5, true)).toBe('none')
  })
})

describe('DatabaseAllStylesPage mounted behavior', () => {
  it('freezes every batch edit surface while a deferred save is pending and preserves the submitted draft on 409', async () => {
    const pendingSave = deferred<BatchSaveResponse>()
    apiMocks.saveAllStylesBatch.mockReturnValueOnce(pendingSave.promise)
    await mountPage()

    click(findButton('开始批量编辑'))
    await flushUi()
    setInput(visiblePackInput(), 'SUBMITTED PACK')
    await flushUi()
    click(findButton('保存全部修改'))
    await waitUntil(() => apiMocks.saveAllStylesBatch.mock.calls.length === 1, 'batch save did not start')

    expect(visiblePackInput().disabled).toBe(true)
    expect(findButton('新增一行').disabled).toBe(true)
    expect(findButton('取消批量编辑').disabled).toBe(true)
    const rowCountWhileSaving = document.querySelectorAll('.oc-all-styles-table--editing .el-table__row').length
    click(findButton('新增一行'))
    expect(document.querySelectorAll('.oc-all-styles-table--editing .el-table__row')).toHaveLength(rowCountWhileSaving)

    pendingSave.reject(new Error('409 conflict'))
    await waitUntil(() => document.body.textContent?.includes('服务器未返回具体行') === true, 'conflict banner did not render')
    expect(visiblePackInput().value).toBe('SUBMITTED PACK')
    expect(visiblePackInput().disabled).toBe(false)
  })

  it('rebuilds a clean batch draft and filter options when revision changes', async () => {
    const remoteRecord = { ...record, pack: 'REMOTE PACK', updated_at: '2026-08-10T10:02:00' }
    apiMocks.listAllStyles
      .mockResolvedValueOnce(pageResponse([record]))
      .mockResolvedValueOnce(pageResponse([remoteRecord]))
    apiMocks.getOcRevision
      .mockResolvedValueOnce({ revision: 1, updated_at: '2026-08-10T10:00:00' })
      .mockResolvedValueOnce({ revision: 2, updated_at: '2026-08-10T10:02:00' })
    await mountPage()
    click(findButton('开始批量编辑'))
    await flushUi()

    expect(revisionTick).not.toBeNull()
    revisionTick?.()
    await waitUntil(() => apiMocks.listAllStyles.mock.calls.length === 2, 'clean revision did not reload records')

    expect(visiblePackInput().value).toBe('REMOTE PACK')
    expect(apiMocks.getOcMasterFilterOptions).toHaveBeenCalledTimes(2)
  })

  it('keeps a dirty draft on revision change and reloads records and filters immediately after cancel', async () => {
    const remoteRecord = { ...record, pack: 'REMOTE AFTER CANCEL', updated_at: '2026-08-10T10:03:00' }
    apiMocks.listAllStyles
      .mockResolvedValueOnce(pageResponse([record]))
      .mockResolvedValueOnce(pageResponse([remoteRecord]))
    apiMocks.getOcRevision
      .mockResolvedValueOnce({ revision: 1, updated_at: '2026-08-10T10:00:00' })
      .mockResolvedValueOnce({ revision: 3, updated_at: '2026-08-10T10:03:00' })
    await mountPage()
    click(findButton('开始批量编辑'))
    await flushUi()
    setInput(visiblePackInput(), 'LOCAL DIRTY')
    await flushUi()

    revisionTick?.()
    await waitUntil(() => document.body.textContent?.includes('服务器数据已更新') === true, 'dirty revision banner did not render')
    expect(visiblePackInput().value).toBe('LOCAL DIRTY')
    expect(apiMocks.listAllStyles).toHaveBeenCalledTimes(1)

    click(findButton('取消批量编辑'))
    await waitUntil(() => apiMocks.listAllStyles.mock.calls.length === 2, 'cancel did not reload pending revision')
    expect(document.body.textContent).toContain('REMOTE AFTER CANCEL')
    expect(apiMocks.getOcMasterFilterOptions).toHaveBeenCalledTimes(2)
  })
})
