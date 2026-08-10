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

function pageResponse(items: AllStyleRecord[], total = items.length): PagedResponse<AllStyleRecord> {
  return { items, total, page: 1, page_size: 50 }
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

function dispatchPaste(element: Element, text: string): void {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: { getData: (type: string) => type === 'text/plain' ? text : '' },
  })
  element.dispatchEvent(event)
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

const editableColumnIndexes: Record<Exclude<AllStyleEditableKey, 'factory_name'>, number> = {
  pack: 0,
  season: 1,
  working_number: 2,
  factory_code: 3,
  merch: 4,
  fc_month: 5,
  fc_quantity: 6,
}

function editingRows(): HTMLTableRowElement[] {
  return Array.from(document.querySelectorAll<HTMLTableRowElement>(
    '.oc-all-styles-table--editing .el-table__body tbody tr',
  )).filter((row) => row.querySelector('.oc-edit-cell'))
}

function editCell(
  column: Exclude<AllStyleEditableKey, 'factory_name'>,
  rowIndex = 0,
): HTMLElement {
  const row = editingRows()[rowIndex]
  const cell = row?.querySelectorAll<HTMLElement>('.oc-edit-cell')[editableColumnIndexes[column]]
  if (!cell) throw new Error(`Missing ${column} cell at row ${rowIndex}`)
  return cell
}

function editInput(
  column: Exclude<AllStyleEditableKey, 'factory_name'>,
  rowIndex = 0,
): HTMLInputElement {
  const input = editCell(column, rowIndex).querySelector<HTMLInputElement>('input')
  if (!input) throw new Error(`Missing ${column} input at row ${rowIndex}`)
  return input
}

async function selectDraftRow(rowIndex = 0): Promise<void> {
  const checkbox = editingRows()[rowIndex]?.querySelector<HTMLInputElement>('input[type="checkbox"]')
  if (!checkbox) throw new Error(`Missing selection checkbox at row ${rowIndex}`)
  click(checkbox)
  await flushUi()
}

function findButtonByText(containerSelector: string, text: string): HTMLButtonElement {
  const button = Array.from(document.querySelectorAll<HTMLButtonElement>(`${containerSelector} button`))
    .find((candidate) => candidate.textContent?.trim() === text)
  if (!button) throw new Error(`Missing button text: ${text}`)
  return button
}

async function chooseBatchFillField(label: string): Promise<void> {
  const trigger = document.querySelector<HTMLElement>('.oc-batch-fill__field .el-select__wrapper')
  if (!trigger) throw new Error('Missing batch fill field selector')
  click(trigger)
  await flushUi()
  const option = Array.from(document.querySelectorAll<HTMLElement>('.el-select-dropdown__item'))
    .find((candidate) => candidate.textContent?.trim() === label)
  if (!option) throw new Error(`Missing batch fill option: ${label}`)
  click(option)
  await flushUi()
}

async function toggleVisibleColumn(label: string): Promise<void> {
  click(findButton('列显示'))
  await flushUi()
  const checkbox = Array.from(document.querySelectorAll<HTMLElement>('.oc-column-picker .el-checkbox'))
    .find((candidate) => candidate.textContent?.trim() === label)
  const input = checkbox?.querySelector<HTMLInputElement>('input[type="checkbox"]')
  if (!input) throw new Error(`Missing visible-column checkbox: ${label}`)
  click(input)
  await flushUi()
  click(findButton('列显示'))
  await flushUi()
}

let mountedApp: App<Element> | null = null
let revisionTick: (() => void) | null = null
let nativeSetInterval: typeof window.setInterval
let nativeClearInterval: typeof window.clearInterval

async function mountPageWithoutWaiting(): Promise<void> {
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
  await flushUi()
}

async function mountPage(): Promise<void> {
  await mountPageWithoutWaiting()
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

  it('skips the read-only Factory name when pasting a complete All Styles template row', () => {
    const draft = createAllStyleDraftRows([record])
    const pasted = applyAllStylesPaste(
      draft,
      'FW28 RC\tFW28\tWN-TEMPLATE\t1l8006\tDDSLT\tJESSICA\t2026-10\t3400',
      0,
      'pack',
      [factory],
      allEditableColumns,
    )

    expect(pasted[0].values).toEqual({
      pack: 'FW28 RC',
      season: 'FW28',
      working_number: 'WN-TEMPLATE',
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

    expect(validateAllStyleDraftRows(draft, [])['record-7']).toMatchObject({
      factory_code: 'Factory Code 不存在或已停用。',
    })
  })

  it('allows an unchanged historical inactive factory but rejects changing another row to it', () => {
    const historicalRecord: AllStyleRecord = {
      ...record,
      factory_code: inactiveFactory.factory_code,
      factory_name: inactiveFactory.factory_name,
    }
    const historicalDraft = createAllStyleDraftRows([historicalRecord])
    expect(validateAllStyleDraftRows(historicalDraft, [factory, inactiveFactory])).toEqual({})

    const changedDraft = createAllStyleDraftRows([record])
    changedDraft[0].values.factory_code = inactiveFactory.factory_code
    changedDraft[0].values.factory_name = inactiveFactory.factory_name
    expect(validateAllStyleDraftRows(changedDraft, [factory, inactiveFactory])['record-7']).toHaveProperty('factory_code')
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
  it('commits only the latest records request when responses finish out of order', async () => {
    const initialRequest = deferred<PagedResponse<AllStyleRecord>>()
    const latestRequest = deferred<PagedResponse<AllStyleRecord>>()
    const staleRecord = { ...record, pack: 'STALE PACK' }
    const latestRecord = { ...record, pack: 'LATEST PACK' }
    apiMocks.listAllStyles
      .mockReturnValueOnce(initialRequest.promise)
      .mockReturnValueOnce(latestRequest.promise)

    await mountPageWithoutWaiting()
    await waitUntil(() => apiMocks.listAllStyles.mock.calls.length === 1, 'initial request did not start')
    const queryButton = document.querySelector<HTMLButtonElement>('.oc-filters button[type="submit"]')
    if (!queryButton) throw new Error('Missing query button')
    click(queryButton)
    await waitUntil(() => apiMocks.listAllStyles.mock.calls.length === 2, 'latest request did not start')

    latestRequest.resolve(pageResponse([latestRecord], 2))
    await waitUntil(() => document.body.textContent?.includes('LATEST PACK') === true, 'latest response did not render')
    initialRequest.resolve(pageResponse([staleRecord], 99))
    await flushUi()

    expect(document.body.textContent).toContain('LATEST PACK')
    expect(document.body.textContent).not.toContain('STALE PACK')
  })

  it('saves another changed row while an unchanged historical row uses an inactive factory', async () => {
    const historicalRecord: AllStyleRecord = {
      ...record,
      id: 8,
      working_number: 'WN-INACTIVE',
      factory_code: inactiveFactory.factory_code,
      factory_name: inactiveFactory.factory_name,
    }
    apiMocks.listAllStyles.mockResolvedValueOnce(pageResponse([historicalRecord, record]))
    apiMocks.listOcFactories.mockImplementation(
      (_search: string, includeInactive: boolean) => Promise.resolve(
        includeInactive ? [factory, inactiveFactory] : [factory],
      ),
    )
    await mountPage()
    click(findButton('开始批量编辑'))
    await flushUi()
    setInput(editInput('pack', 1), 'UPDATED ACTIVE PACK')
    await flushUi()

    click(findButton('保存全部修改'))
    await waitUntil(() => apiMocks.saveAllStylesBatch.mock.calls.length === 1, 'batch save did not start')

    expect(apiMocks.listOcFactories).toHaveBeenCalledWith('', true)
    const request = apiMocks.saveAllStylesBatch.mock.calls[0][0]
    expect(request.updates).toHaveLength(1)
    expect(request.updates[0].values.pack).toBe('UPDATED ACTIVE PACK')
  })

  it('supports real selection, duplicate/delete, paste, fill, adjust, and canonical column order after reselect', async () => {
    await mountPage()
    click(findButton('开始批量编辑'))
    await flushUi()

    await selectDraftRow()
    expect(document.body.textContent).toContain('已选 1 行')
    click(findButton('复制选中行'))
    await flushUi()
    expect(editingRows()).toHaveLength(2)

    await selectDraftRow(1)
    click(findButton('删除选中行'))
    await flushUi()
    expect(editingRows()).toHaveLength(1)

    await toggleVisibleColumn('Season')
    await toggleVisibleColumn('Season')
    dispatchPaste(editCell('pack'), 'FW28 RC\tFW28\tWN-PASTED')
    await flushUi()
    expect(editInput('pack').value).toBe('FW28 RC')
    expect(editInput('season').value).toBe('FW28')
    expect(editInput('working_number').value).toBe('WN-PASTED')

    await selectDraftRow()
    await chooseBatchFillField('Merch')
    setInput(document.querySelector<HTMLInputElement>('.oc-batch-fill__value input')!, 'BULK MERCH')
    await flushUi()
    click(findButtonByText('.oc-batch-fill', '应用'))
    await flushUi()
    expect(editInput('merch').value).toBe('BULK MERCH')

    await selectDraftRow()
    click(findButton('增加 FC Quantity'))
    await flushUi()
    expect(Number(editInput('fc_quantity').value)).toBe(2200)
  })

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

  it('locks a deferred clean revision reload and never overwrites a draft whose generation changes in flight', async () => {
    const pendingRecords = deferred<PagedResponse<AllStyleRecord>>()
    const remoteRecord = { ...record, pack: 'REMOTE SHOULD NOT WIN', updated_at: '2026-08-10T10:04:00' }
    apiMocks.listAllStyles
      .mockResolvedValueOnce(pageResponse([record]))
      .mockReturnValueOnce(pendingRecords.promise)
    apiMocks.getOcRevision
      .mockResolvedValueOnce({ revision: 1, updated_at: '2026-08-10T10:00:00' })
      .mockResolvedValueOnce({ revision: 4, updated_at: '2026-08-10T10:04:00' })
    await mountPage()
    click(findButton('开始批量编辑'))
    await flushUi()

    revisionTick?.()
    await waitUntil(() => apiMocks.listAllStyles.mock.calls.length === 2, 'revision reload did not start')
    expect(visiblePackInput().disabled).toBe(true)
    expect(findButton('新增一行').disabled).toBe(true)

    setInput(visiblePackInput(), 'LOCAL DURING RELOAD')
    dispatchPaste(editCell('pack'), 'PASTE MUST BE LOCKED')
    click(findButton('新增一行'))
    await flushUi()
    pendingRecords.resolve(pageResponse([remoteRecord]))

    await waitUntil(() => document.body.textContent?.includes('服务器数据已更新') === true, 'pending revision banner did not render')
    expect(visiblePackInput().value).toBe('LOCAL DURING RELOAD')
    expect(editingRows()).toHaveLength(1)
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

  it('preserves create/update/delete drafts on 409 and fully resets transient state after retry succeeds', async () => {
    const secondRecord = {
      ...record,
      id: 8,
      pack: 'SS27 SECOND',
      working_number: 'WN-002',
      updated_at: '2026-08-10T10:01:30',
    }
    apiMocks.listAllStyles.mockResolvedValue(pageResponse([record, secondRecord]))
    apiMocks.saveAllStylesBatch
      .mockRejectedValueOnce(new Error('409 conflict'))
      .mockResolvedValueOnce({
        created_count: 1,
        updated_count: 1,
        deleted_count: 1,
        revision: 5,
      } satisfies BatchSaveResponse)
    await mountPage()
    click(findButton('开始批量编辑'))
    await flushUi()

    await selectDraftRow(0)
    click(findButton('复制选中行'))
    await flushUi()
    expect(editingRows()).toHaveLength(3)
    setInput(editInput('pack', 0), 'UPDATED PACK')
    setInput(editInput('pack', 2), 'NEW PACK')
    setInput(editInput('season', 2), 'SS28')
    setInput(editInput('working_number', 2), 'WN-NEW')
    setInput(editInput('merch', 2), 'NEW MERCH')
    await flushUi()
    await selectDraftRow(1)
    click(findButton('删除选中行'))
    await flushUi()

    click(findButton('保存全部修改'))
    await waitUntil(() => apiMocks.saveAllStylesBatch.mock.calls.length === 1, '409 batch request did not start')
    await waitUntil(() => document.body.textContent?.includes('删除记录无法在当前表格标行') === true, 'delete conflict scope did not render')

    const firstRequest = apiMocks.saveAllStylesBatch.mock.calls[0][0]
    expect(firstRequest.creates).toHaveLength(1)
    expect(firstRequest.updates).toHaveLength(1)
    expect(firstRequest.deletes).toHaveLength(1)
    expect(editInput('pack', 0).value).toBe('UPDATED PACK')
    expect(editInput('working_number', 1).value).toBe('WN-NEW')
    expect(editingRows().filter((row) => row.classList.contains('oc-batch-row--conflict'))).toHaveLength(2)

    await chooseBatchFillField('Merch')
    setInput(document.querySelector<HTMLInputElement>('.oc-batch-fill__value input')!, 'RESET ME')
    setInput(document.querySelector<HTMLInputElement>('.oc-batch-adjust input')!, '250')
    editInput('pack').dispatchEvent(new FocusEvent('focus', { bubbles: true }))
    await selectDraftRow()

    click(findButton('保存全部修改'))
    await waitUntil(() => apiMocks.saveAllStylesBatch.mock.calls.length === 2, 'successful retry did not start')
    await waitUntil(() => document.querySelector('.oc-all-styles-table--editing') === null, 'batch mode did not close after success')

    click(findButton('开始批量编辑'))
    await flushUi()
    expect(document.body.textContent).not.toContain('已选 1 行')
    expect(document.querySelectorAll('.oc-batch-row--conflict')).toHaveLength(0)
    expect(document.body.textContent).not.toContain('服务器未返回具体行')
    expect(document.querySelector<HTMLInputElement>('.oc-batch-fill__value input')?.value).toBe('')
    expect(Number(document.querySelector<HTMLInputElement>('.oc-batch-adjust input')?.value.replaceAll(',', ''))).toBe(1000)
    expect(document.querySelectorAll('.oc-edit-cell--error')).toHaveLength(0)
  })

  it('blocks batch mode when active factory options are empty or fail to load', async () => {
    apiMocks.listOcFactories.mockResolvedValueOnce([])
    await mountPage()
    await waitUntil(() => document.body.textContent?.includes('没有可用的 active Factory') === true, 'empty factory error did not render')
    expect(findButton('开始批量编辑').disabled).toBe(true)

    mountedApp?.unmount()
    mountedApp = null
    document.body.innerHTML = ''
    apiMocks.listOcFactories.mockRejectedValueOnce(new Error('factory unavailable'))
    await mountPage()
    await waitUntil(() => document.body.textContent?.includes('工厂资料加载失败') === true, 'factory load error did not render')
    expect(findButton('开始批量编辑').disabled).toBe(true)
  })

  it('disables save but keeps cancel available when factory refresh fails inside batch mode', async () => {
    apiMocks.listOcFactories
      .mockResolvedValueOnce([factory])
      .mockRejectedValueOnce(new Error('factory refresh failed'))
    apiMocks.getOcRevision
      .mockResolvedValueOnce({ revision: 1, updated_at: '2026-08-10T10:00:00' })
      .mockResolvedValueOnce({ revision: 6, updated_at: '2026-08-10T10:06:00' })
    await mountPage()
    click(findButton('开始批量编辑'))
    await flushUi()

    revisionTick?.()
    await waitUntil(() => document.body.textContent?.includes('工厂资料加载失败') === true, 'factory refresh error did not render')
    setInput(visiblePackInput(), 'DIRTY WITHOUT FACTORY DATA')
    await flushUi()

    expect(findButton('保存全部修改').disabled).toBe(true)
    expect(findButton('取消批量编辑').disabled).toBe(false)
  })
})
