// @vitest-environment jsdom

import { createApp, defineComponent, h, nextTick, type App } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiMocks = vi.hoisted(() => ({
  createFactoryCapacity: vi.fn(),
  deleteFactoryCapacity: vi.fn(),
  downloadOcWorkbook: vi.fn(),
  getOcMasterFilterOptions: vi.fn(),
  getOcRevision: vi.fn(),
  importOcWorkbook: vi.fn(),
  listFactoryCapacities: vi.fn(),
  listOcFactories: vi.fn(),
  saveFactoryCapacitiesBatch: vi.fn(),
  updateFactoryCapacity: vi.fn(),
}))

const elementMocks = vi.hoisted(() => ({
  message: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
  messageBox: { confirm: vi.fn() },
}))

vi.mock('../../features/oc/ocApi', () => apiMocks)
vi.mock('element-plus', async () => {
  const actual = await vi.importActual<typeof import('element-plus')>('element-plus')
  return { ...actual, ElMessage: elementMocks.message, ElMessageBox: elementMocks.messageBox }
})

import ElementPlus from 'element-plus'

import type {
  BatchSaveResponse,
  FactoryCapacityRecord,
  OcFactoryRecord,
  PagedResponse,
} from '../../features/oc/ocTypes'
import DatabaseFactoryOcPage, {
  adjustFactoryOcDraftQuantities,
  applyFactoryOcPaste,
  createFactoryOcDraftRows,
  markFactoryOcConflicts,
  resolveFactoryOcRevisionAction,
  validateFactoryOcDraftRows,
} from './DatabaseFactoryOcPage.vue'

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

const record: FactoryCapacityRecord = {
  id: 7,
  factory_code: factory.factory_code,
  factory_name: factory.factory_name,
  capacity_month: '2026-09',
  capacity_value: 1200,
  updated_at: '2026-08-10T10:01:00',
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

function pageResponse(items: FactoryCapacityRecord[]): PagedResponse<FactoryCapacityRecord> {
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

function dispatchPaste(element: Element, value: string): void {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: { getData: (type: string) => type === 'text/plain' ? value : '' },
  })
  element.dispatchEvent(event)
}

function findButton(ariaLabel: string): HTMLButtonElement {
  const button = document.querySelector<HTMLButtonElement>(`button[aria-label="${ariaLabel}"]`)
  if (!button) throw new Error(`Missing button: ${ariaLabel}`)
  return button
}

function findButtonByText(text: string): HTMLButtonElement {
  const button = Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
    .find((candidate) => candidate.textContent?.trim() === text)
  if (!button) throw new Error(`Missing button text: ${text}`)
  return button
}

function editingRows(): HTMLTableRowElement[] {
  return Array.from(document.querySelectorAll<HTMLTableRowElement>(
    '.oc-factory-oc-table--editing .el-table__body tbody tr',
  )).filter((row) => row.querySelector('.oc-edit-cell'))
}

function capacityInput(rowIndex = 0): HTMLInputElement {
  const input = editingRows()[rowIndex]?.querySelectorAll<HTMLElement>('.oc-edit-cell')[2]
    ?.querySelector<HTMLInputElement>('input')
  if (!input) throw new Error(`Missing capacity input at row ${rowIndex}`)
  return input
}

async function selectDraftRow(rowIndex = 0): Promise<void> {
  const checkbox = editingRows()[rowIndex]?.querySelector<HTMLInputElement>('input[type="checkbox"]')
  if (!checkbox) throw new Error(`Missing selection checkbox at row ${rowIndex}`)
  click(checkbox)
  await flushUi()
}

let mountedApp: App<Element> | null = null
let revisionTick: (() => void) | null = null
let nativeSetInterval: typeof window.setInterval
let nativeClearInterval: typeof window.clearInterval

async function mountPage(): Promise<void> {
  const root = document.createElement('div')
  document.body.append(root)
  mountedApp = createApp(DatabaseFactoryOcPage)
  mountedApp.use(ElementPlus)
  mountedApp.component('RouterLink', defineComponent({
    setup(_props, { slots }) {
      return () => h('a', { href: '#/database/factories' }, slots.default?.())
    },
  }))
  mountedApp.mount(root)
  await waitUntil(() => document.body.textContent?.includes('1,200') === true, 'initial records did not render')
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

  apiMocks.createFactoryCapacity.mockReset().mockResolvedValue(record)
  apiMocks.deleteFactoryCapacity.mockReset().mockResolvedValue({ ok: true })
  apiMocks.downloadOcWorkbook.mockReset().mockResolvedValue(undefined)
  apiMocks.getOcMasterFilterOptions.mockReset().mockResolvedValue({
    factories: [factory], seasons: [], packs: [], months: ['2026-09'], merchs: [],
  })
  apiMocks.getOcRevision.mockReset().mockResolvedValue({ revision: 1, updated_at: '2026-08-10T10:00:00' })
  apiMocks.importOcWorkbook.mockReset().mockResolvedValue({ batch_id: 'batch', imported_count: 1, duplicate: false })
  apiMocks.listFactoryCapacities.mockReset().mockResolvedValue(pageResponse([record]))
  apiMocks.listOcFactories.mockReset().mockResolvedValue([factory])
  apiMocks.saveFactoryCapacitiesBatch.mockReset().mockResolvedValue({
    created_count: 0,
    updated_count: 1,
    deleted_count: 0,
    revision: 2,
  } satisfies BatchSaveResponse)
  apiMocks.updateFactoryCapacity.mockReset().mockResolvedValue(record)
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

describe('DatabaseFactoryOcPage batch helpers', () => {
  it('clones loaded values and validates active factory, month, OC, and duplicate keys', () => {
    const draft = createFactoryOcDraftRows([record, { ...record, id: 8 }, { ...record, id: 9, capacity_month: '2026-10' }])
    draft[0].values.capacity_value = 2400
    expect(record.capacity_value).toBe(1200)

    draft[2].values.factory_code = inactiveFactory.factory_code
    draft[2].values.factory_name = inactiveFactory.factory_name
    draft[2].values.capacity_value = -1
    const errors = validateFactoryOcDraftRows(draft, [factory, inactiveFactory])
    expect(errors['record-9']).toMatchObject({
      factory_code: 'Factory Code 不存在或已停用。',
      capacity_value: 'OC 必须是大于或等于 0 的数字。',
    })
    expect(errors['record-7']).toMatchObject({
      capacity_month: 'Factory Code 与 Month 不能重复。',
    })

    const missingOc = createFactoryOcDraftRows([{ ...record, id: 10, capacity_value: null }])
    expect(validateFactoryOcDraftRows(missingOc, [factory])['record-10']).toMatchObject({
      capacity_value: 'OC 必须是大于或等于 0 的数字。',
    })
  })

  it('pastes canonical columns, fills the factory name, and preserves invalid numeric text for validation', () => {
    const draft = createFactoryOcDraftRows([record])
    const pasted = applyFactoryOcPaste(draft, '1l8006\t2026-10\tinvalid', 0, 'factory_code', [factory])

    expect(pasted[0].values).toEqual({
      factory_code: '1L8006',
      factory_name: 'DDSLT',
      capacity_month: '2026-10',
      capacity_value: 'invalid',
    })
    expect(validateFactoryOcDraftRows(pasted, [factory])['record-7']).toMatchObject({
      capacity_value: 'OC 必须是大于或等于 0 的数字。',
    })
  })

  it('adjusts finite OC values only and marks only submitted visible conflicts', () => {
    const rows = createFactoryOcDraftRows([
      record,
      { ...record, id: 8, capacity_month: '2026-10', capacity_value: null },
      { ...record, id: 9, capacity_month: '2026-11', capacity_value: 'invalid' },
    ])
    const adjusted = adjustFactoryOcDraftQuantities(rows, new Set(rows.map((row) => row.key)), 1, 500)
    expect(adjusted.map((row) => row.values.capacity_value)).toEqual([1700, null, 'invalid'])

    adjusted[1].deleted = true
    const conflict = markFactoryOcConflicts(adjusted, new Set(['record-7', 'record-8']))
    expect(conflict.conflictRowKeys).toEqual(new Set(['record-7']))
    expect(conflict.deletedConflictCount).toBe(1)
  })

  it('shows dirty revisions as a banner and reloads only clean revisions', () => {
    expect(resolveFactoryOcRevisionAction(4, 5, true)).toBe('banner')
    expect(resolveFactoryOcRevisionAction(4, 5, false)).toBe('reload')
    expect(resolveFactoryOcRevisionAction(5, 5, true)).toBe('none')
  })
})

describe('DatabaseFactoryOcPage mounted behavior', () => {
  it('generates only missing months and displays loaded month conflicts without overwriting OC', async () => {
    await mountPage()
    click(findButtonByText('批量生成月份'))
    await flushUi()

    const factoryTrigger = document.querySelector<HTMLElement>('.oc-generation__factories .el-select__wrapper')
    if (!factoryTrigger) throw new Error('Missing generation factory selector')
    click(factoryTrigger)
    await flushUi()
    const factoryOption = Array.from(document.querySelectorAll<HTMLElement>('.el-select-dropdown__item'))
      .filter((candidate) => candidate.textContent?.includes('1L8006 - DDSLT'))
      .at(-1)
    if (!factoryOption) throw new Error('Missing active factory option')
    click(factoryOption)
    await flushUi()

    const startMonth = document.querySelector<HTMLInputElement>('.oc-generation__start input')
    const endMonth = document.querySelector<HTMLInputElement>('.oc-generation__end input')
    if (!startMonth || !endMonth) throw new Error('Missing generation month inputs')
    setInput(startMonth, '2026-09')
    setInput(endMonth, '2026-10')
    await flushUi()
    click(findButtonByText('生成草稿'))
    await flushUi()

    expect(document.body.textContent).toContain('1L8006/2026-09')
    expect(editingRows()).toHaveLength(2)
    expect(Number(capacityInput(0).value)).toBe(1200)
    expect(capacityInput(1).value).toBe('')

    setInput(startMonth, '2026-12')
    setInput(endMonth, '2026-09')
    await flushUi()
    click(findButtonByText('生成草稿'))
    await flushUi()
    expect(document.body.textContent).toContain('结束月份不能早于开始月份。')
    expect(editingRows()).toHaveLength(2)
    expect(Number(capacityInput(0).value)).toBe(1200)
  })

  it('supports selection, duplicate, delete, paste, and OC adjustment through the rendered controls', async () => {
    await mountPage()
    click(findButton('开始批量编辑'))
    await flushUi()

    await selectDraftRow()
    click(findButton('复制选中行'))
    await flushUi()
    expect(editingRows()).toHaveLength(2)

    await selectDraftRow(1)
    click(findButton('删除选中行'))
    await flushUi()
    expect(editingRows()).toHaveLength(1)

    dispatchPaste(editingRows()[0].querySelectorAll('.oc-edit-cell')[0], '1L8006\t2026-10\t3400')
    await flushUi()
    expect(Number(capacityInput().value)).toBe(3400)

    await selectDraftRow()
    click(findButton('增加 OC'))
    await flushUi()
    expect(Number(capacityInput().value)).toBe(4400)
  })

  it('fills OC for selected rows through the rendered batch controls', async () => {
    await mountPage()
    click(findButton('开始批量编辑'))
    await flushUi()
    await selectDraftRow()

    const fieldTrigger = document.querySelector<HTMLElement>('.oc-batch-fill__field .el-select__wrapper')
    if (!fieldTrigger) throw new Error('Missing batch fill field selector')
    click(fieldTrigger)
    await flushUi()
    const ocOption = Array.from(document.querySelectorAll<HTMLElement>('.el-select-dropdown__item'))
      .filter((candidate) => candidate.textContent?.trim() === 'OC')
      .at(-1)
    if (!ocOption) throw new Error('Missing OC fill option')
    click(ocOption)
    await flushUi()

    const valueInput = document.querySelector<HTMLInputElement>('.oc-batch-fill__value input')
    if (!valueInput) throw new Error('Missing OC fill input')
    setInput(valueInput, '5000')
    await flushUi()
    click(findButtonByText('应用'))
    await flushUi()
    expect(Number(capacityInput().value)).toBe(5000)
  })

  it('locks batch controls while saving and preserves the submitted draft after a 409', async () => {
    const pendingSave = deferred<BatchSaveResponse>()
    apiMocks.saveFactoryCapacitiesBatch.mockReturnValueOnce(pendingSave.promise)
    await mountPage()
    click(findButton('开始批量编辑'))
    await flushUi()
    setInput(capacityInput(), '2400')
    await flushUi()
    click(findButton('保存全部修改'))
    await waitUntil(() => apiMocks.saveFactoryCapacitiesBatch.mock.calls.length === 1, 'batch save did not start')

    expect(capacityInput().disabled).toBe(true)
    expect(findButton('新增一行').disabled).toBe(true)
    pendingSave.reject(new Error('409 conflict'))
    await waitUntil(() => document.body.textContent?.includes('全部草稿已保留') === true, 'conflict banner did not render')
    expect(capacityInput().value).toBe('2400')
    expect(capacityInput().disabled).toBe(false)
  })

  it('clears selection, conflicts, revision banners, and batch mode after a successful save', async () => {
    await mountPage()
    click(findButton('开始批量编辑'))
    await flushUi()
    await selectDraftRow()
    setInput(capacityInput(), '2500')
    await flushUi()
    click(findButton('保存全部修改'))
    await waitUntil(() => apiMocks.saveFactoryCapacitiesBatch.mock.calls.length === 1, 'batch save did not finish')
    await waitUntil(() => editingRows().length === 0, 'batch mode did not reset')

    expect(document.body.textContent).not.toContain('已选 1 行')
    expect(document.body.textContent).not.toContain('当前草稿未被覆盖')
    expect(findButton('开始批量编辑').disabled).toBe(false)
  })

  it('keeps new and batch editing disabled when no active factory master is available', async () => {
    apiMocks.listOcFactories.mockResolvedValueOnce([])
    await mountPage()

    expect(document.body.textContent).toContain('没有可用的 active Factory')
    expect(findButton('开始批量编辑').disabled).toBe(true)
    expect(findButtonByText('批量生成月份').disabled).toBe(true)
  })

  it('reloads a clean batch draft on revision change but keeps a dirty draft behind a banner', async () => {
    const remote = { ...record, capacity_value: 2200, updated_at: '2026-08-10T10:02:00' }
    apiMocks.listFactoryCapacities
      .mockResolvedValueOnce(pageResponse([record]))
      .mockResolvedValueOnce(pageResponse([remote]))
    apiMocks.getOcRevision
      .mockResolvedValueOnce({ revision: 1, updated_at: '2026-08-10T10:00:00' })
      .mockResolvedValueOnce({ revision: 2, updated_at: '2026-08-10T10:02:00' })
      .mockResolvedValueOnce({ revision: 3, updated_at: '2026-08-10T10:03:00' })
    await mountPage()
    click(findButton('开始批量编辑'))
    await flushUi()

    revisionTick?.()
    await waitUntil(() => Number(capacityInput().value) === 2200, 'clean revision did not rebuild draft')

    setInput(capacityInput(), '2300')
    await flushUi()
    revisionTick?.()
    await waitUntil(() => document.body.textContent?.includes('当前草稿未被覆盖') === true, 'dirty revision banner did not render')
    expect(Number(capacityInput().value)).toBe(2300)
    expect(apiMocks.listFactoryCapacities).toHaveBeenCalledTimes(2)
  })

  it('does not overwrite a draft whose generation changes while a clean revision reload is awaiting data', async () => {
    const pendingRecords = deferred<PagedResponse<FactoryCapacityRecord>>()
    const remote = { ...record, capacity_value: 3200, updated_at: '2026-08-10T10:04:00' }
    apiMocks.listFactoryCapacities
      .mockResolvedValueOnce(pageResponse([record]))
      .mockReturnValueOnce(pendingRecords.promise)
    apiMocks.getOcRevision
      .mockResolvedValueOnce({ revision: 1, updated_at: '2026-08-10T10:00:00' })
      .mockResolvedValueOnce({ revision: 4, updated_at: '2026-08-10T10:04:00' })
    await mountPage()
    click(findButton('开始批量编辑'))
    await flushUi()

    revisionTick?.()
    await waitUntil(() => apiMocks.listFactoryCapacities.mock.calls.length === 2, 'revision reload did not start')
    expect(capacityInput().disabled).toBe(true)
    setInput(capacityInput(), '2600')
    await flushUi()
    pendingRecords.resolve(pageResponse([remote]))
    await waitUntil(() => document.body.textContent?.includes('当前草稿未被覆盖') === true, 'race banner did not render')

    expect(Number(capacityInput().value)).toBe(2600)
    expect(capacityInput().disabled).toBe(false)
  })
})
