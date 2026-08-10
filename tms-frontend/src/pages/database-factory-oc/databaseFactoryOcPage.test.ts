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

const activeFactoryWithoutData: OcFactoryRecord = {
  factory_code: '1L8012',
  factory_name: 'VENT',
  is_active: true,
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

function pageResponse(
  items: FactoryCapacityRecord[],
  total = items.length,
  page = 1,
  pageSize = 50,
): PagedResponse<FactoryCapacityRecord> {
  return { items, total, page, page_size: pageSize }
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

function selectOptions(selectRoot: Element): HTMLElement[] {
  const combobox = selectRoot.querySelector<HTMLElement>('[role="combobox"]')
  const controlsId = combobox?.getAttribute('aria-controls')
  const listbox = controlsId ? document.getElementById(controlsId) : null
  if (!listbox) throw new Error(`Missing select listbox: ${controlsId || 'no aria-controls'}`)
  return Array.from(listbox.querySelectorAll<HTMLElement>('.el-select-dropdown__item'))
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

async function mountPageWithoutWaiting(): Promise<void> {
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
  await flushUi()
}

async function mountPage(): Promise<void> {
  await mountPageWithoutWaiting()
  await waitUntil(() => document.body.textContent?.includes('1,200') === true, 'initial records did not render')
}

async function selectGenerationFactory(factoryCode = factory.factory_code): Promise<void> {
  const factorySelect = document.querySelector<HTMLElement>('.oc-generation__factories')
  const factoryTrigger = factorySelect?.querySelector<HTMLElement>('.el-select__wrapper')
  if (!factorySelect || !factoryTrigger) throw new Error('Missing generation factory selector')
  click(factoryTrigger)
  await flushUi()
  const factoryOption = selectOptions(factorySelect)
    .filter((candidate) => candidate.textContent?.includes(factoryCode))
    .at(-1)
  if (!factoryOption) throw new Error(`Missing active factory option: ${factoryCode}`)
  click(factoryOption)
  await flushUi()
}

async function setGenerationRange(start: string, end: string): Promise<void> {
  const startMonth = document.querySelector<HTMLInputElement>('.oc-generation__start input')
  const endMonth = document.querySelector<HTMLInputElement>('.oc-generation__end input')
  if (!startMonth || !endMonth) throw new Error('Missing generation month inputs')
  setInput(startMonth, start)
  setInput(endMonth, end)
  await flushUi()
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

  it('skips the read-only Factory name when pasting a complete Factory OC template row', () => {
    const draft = createFactoryOcDraftRows([record])
    const pasted = applyFactoryOcPaste(
      draft,
      '1l8006\tDDSLT\t2026-10\t3400',
      0,
      'factory_code',
      [factory],
    )

    expect(pasted[0].values).toEqual({
      factory_code: '1L8006',
      factory_name: 'DDSLT',
      capacity_month: '2026-10',
      capacity_value: 3400,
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
  it('uses business-data factories for filters and active master factories for generation', async () => {
    apiMocks.getOcMasterFilterOptions.mockResolvedValueOnce({
      factories: [factory], seasons: [], packs: [], months: ['2026-09'], merchs: [],
    })
    apiMocks.listOcFactories.mockResolvedValueOnce([
      factory,
      activeFactoryWithoutData,
      inactiveFactory,
    ])
    await mountPage()

    const factoryFilter = document.querySelector<HTMLElement>('.oc-filter--wide')
    const filterTrigger = factoryFilter?.querySelector<HTMLElement>('.el-select__wrapper')
    if (!factoryFilter || !filterTrigger) throw new Error('Missing Factory filter')
    click(filterTrigger)
    await flushUi()
    const filterOptionText = selectOptions(factoryFilter)
      .map((option) => option.textContent || '')
    expect(filterOptionText).toContain('1L8006 - DDSLT')
    expect(filterOptionText).not.toContain('1L8012 - VENT')
    expect(filterOptionText).not.toContain('1L9999 - INACTIVE')

    click(findButtonByText('批量生成月份'))
    await flushUi()
    const generationSelect = document.querySelector<HTMLElement>('.oc-generation__factories')
    const generationTrigger = generationSelect?.querySelector<HTMLElement>('.el-select__wrapper')
    if (!generationSelect || !generationTrigger) throw new Error('Missing generation Factory selector')
    click(generationTrigger)
    await flushUi()
    const generationOptionText = selectOptions(generationSelect)
      .map((option) => option.textContent || '')
    expect(generationOptionText).toContain('1L8012 - VENT')
    expect(generationOptionText).not.toContain('1L9999 - INACTIVE')
  })

  it('submits selected Factory and Month filters with case-insensitive partial option search', async () => {
    apiMocks.getOcMasterFilterOptions.mockResolvedValueOnce({
      factories: [factory, activeFactoryWithoutData],
      seasons: [],
      packs: [],
      months: ['2026-09', '2026-10'],
      merchs: [],
    })
    apiMocks.listOcFactories.mockResolvedValueOnce([factory, activeFactoryWithoutData])
    await mountPage()

    const searchInput = document.querySelector<HTMLInputElement>('.oc-filter--search input')
    const factoryFilter = document.querySelector<HTMLElement>('.oc-filter--wide')
    if (!searchInput || !factoryFilter) throw new Error('Missing Factory OC filter controls')
    setInput(searchInput, 'dDs')
    click(factoryFilter.querySelector<HTMLElement>('.el-select__wrapper')!)
    await flushUi()
    const factorySearchInput = factoryFilter.querySelector<HTMLInputElement>('input')
    if (!factorySearchInput) throw new Error('Missing Factory option search input')
    setInput(factorySearchInput, 'ds')
    await flushUi()
    const matchedFactory = selectOptions(factoryFilter)
      .filter((option) => option.textContent?.includes('1L8006 - DDSLT'))
      .at(-1)
    if (!matchedFactory) throw new Error('Case-insensitive partial Factory match was not rendered')
    click(matchedFactory)
    await flushUi()

    const filterSelects = Array.from(document.querySelectorAll<HTMLElement>('.oc-factory-oc-filters .el-select'))
    const monthFilter = filterSelects[1]
    if (!monthFilter) throw new Error('Missing Month filter')
    click(monthFilter.querySelector<HTMLElement>('.el-select__wrapper')!)
    await flushUi()
    const monthOption = selectOptions(monthFilter)
      .filter((option) => option.textContent?.trim() === '2026-09')
      .at(-1)
    if (!monthOption) throw new Error('Missing Month option')
    click(monthOption)
    await flushUi()
    click(findButtonByText('查询'))
    await waitUntil(() => apiMocks.listFactoryCapacities.mock.calls.length >= 2, 'filtered query did not run')

    expect(apiMocks.listFactoryCapacities).toHaveBeenLastCalledWith({
      page: 1,
      pageSize: 50,
      factoryCodes: ['1L8006'],
      months: ['2026-09'],
      factoryCode: '',
      month: '',
      search: 'dDs',
    })
  })

  it('commits only the latest records request when responses finish out of order', async () => {
    const firstRequest = deferred<PagedResponse<FactoryCapacityRecord>>()
    const secondRequest = deferred<PagedResponse<FactoryCapacityRecord>>()
    const latestRequest = deferred<PagedResponse<FactoryCapacityRecord>>()
    const latestRecord = { ...record, id: 9, capacity_value: 2200 }
    apiMocks.listFactoryCapacities
      .mockReturnValueOnce(firstRequest.promise)
      .mockReturnValueOnce(secondRequest.promise)
      .mockReturnValueOnce(latestRequest.promise)

    await mountPageWithoutWaiting()
    await waitUntil(() => apiMocks.listFactoryCapacities.mock.calls.length === 1, 'initial request did not start')
    click(findButtonByText('查询'))
    await waitUntil(() => apiMocks.listFactoryCapacities.mock.calls.length === 2, 'second request did not start')

    firstRequest.resolve(pageResponse([record], 99))
    await flushUi()
    expect(document.body.textContent).not.toContain('99 条记录')
    const activeMaskAfterFirst = document.querySelector<HTMLElement>('.el-loading-mask')
    expect(activeMaskAfterFirst).not.toBeNull()
    expect(activeMaskAfterFirst?.classList.contains('el-loading-fade-leave-active')).toBe(false)

    click(findButtonByText('查询'))
    await waitUntil(() => apiMocks.listFactoryCapacities.mock.calls.length === 3, 'latest request did not start')
    secondRequest.reject(new Error('stale request error'))
    await flushUi()
    expect(document.body.textContent).not.toContain('stale request error')
    const activeMaskAfterError = document.querySelector<HTMLElement>('.el-loading-mask')
    expect(activeMaskAfterError).not.toBeNull()
    expect(activeMaskAfterError?.classList.contains('el-loading-fade-leave-active')).toBe(false)

    latestRequest.resolve(pageResponse([latestRecord], 2))
    await waitUntil(() => document.body.textContent?.includes('2,200') === true, 'latest response did not render')
    expect(document.body.textContent).toContain('2 条记录')
    expect(document.body.textContent).not.toContain('1,200')
    const finalMask = document.querySelector<HTMLElement>('.el-loading-mask')
    expect(finalMask === null || finalMask.classList.contains('el-loading-fade-leave-active')).toBe(true)
  })

  it('generates only missing months and displays loaded month conflicts without overwriting OC', async () => {
    await mountPage()
    click(findButtonByText('批量生成月份'))
    await flushUi()
    await selectGenerationFactory()
    await setGenerationRange('2026-09', '2026-10')
    click(findButtonByText('生成草稿'))
    await flushUi()

    expect(document.body.textContent).toContain('1L8006/2026-09')
    expect(editingRows()).toHaveLength(2)
    expect(Number(capacityInput(0).value)).toBe(1200)
    expect(capacityInput(1).value).toBe('')

    await setGenerationRange('2026-12', '2026-09')
    click(findButtonByText('生成草稿'))
    await flushUi()
    expect(document.body.textContent).toContain('结束月份不能早于开始月份。')
    expect(editingRows()).toHaveLength(2)
    expect(Number(capacityInput(0).value)).toBe(1200)
  })

  it('checks every server page and reports a conflict found on the second page', async () => {
    const remoteConflict = { ...record, id: 208, capacity_month: '2026-10' }
    apiMocks.listFactoryCapacities.mockImplementation((query: { page: number; pageSize: number }) => {
      if (query.pageSize !== 200) return Promise.resolve(pageResponse([record]))
      if (query.page === 1) return Promise.resolve(pageResponse([], 201, 1, 200))
      return Promise.resolve(pageResponse([remoteConflict], 201, 2, 200))
    })
    await mountPage()
    click(findButtonByText('批量生成月份'))
    await flushUi()
    await selectGenerationFactory()
    await setGenerationRange('2026-10', '2026-10')

    click(findButtonByText('生成草稿'))
    await waitUntil(() => document.body.textContent?.includes('1L8006/2026-10') === true, 'second-page conflict did not render')

    expect(editingRows()).toHaveLength(1)
    expect(Number(capacityInput().value)).toBe(1200)
    expect(apiMocks.listFactoryCapacities).toHaveBeenCalledWith(expect.objectContaining({
      page: 2,
      pageSize: 200,
      factoryCodes: ['1L8006'],
      months: ['2026-10'],
      search: '',
    }))
  })

  it('keeps deleted loaded original keys reserved during month generation', async () => {
    apiMocks.listFactoryCapacities
      .mockResolvedValueOnce(pageResponse([record]))
      .mockResolvedValue(pageResponse([], 0, 1, 200))
    await mountPage()
    click(findButton('开始批量编辑'))
    await flushUi()
    await selectDraftRow()
    click(findButton('删除选中行'))
    await flushUi()
    expect(editingRows()).toHaveLength(0)

    click(findButtonByText('批量生成月份'))
    await flushUi()
    await selectGenerationFactory()
    await setGenerationRange('2026-09', '2026-09')
    click(findButtonByText('生成草稿'))
    await waitUntil(() => document.body.textContent?.includes('1L8006/2026-09') === true, 'original-key conflict did not render')

    expect(editingRows()).toHaveLength(0)
  })

  it('locks generation while checking conflicts and preserves the draft on request failure', async () => {
    const pendingConflictCheck = deferred<PagedResponse<FactoryCapacityRecord>>()
    apiMocks.listFactoryCapacities
      .mockResolvedValueOnce(pageResponse([record]))
      .mockReturnValueOnce(pendingConflictCheck.promise)
    await mountPage()
    click(findButtonByText('批量生成月份'))
    await flushUi()
    await selectGenerationFactory()
    await setGenerationRange('2026-10', '2026-10')

    const generateButton = findButtonByText('生成草稿')
    click(generateButton)
    click(generateButton)
    await waitUntil(() => apiMocks.listFactoryCapacities.mock.calls.length === 2, 'conflict check did not start')
    expect(generateButton.disabled).toBe(true)
    expect(editingRows()).toHaveLength(1)

    pendingConflictCheck.reject(new Error('network unavailable'))
    await waitUntil(() => document.body.textContent?.includes('network unavailable') === true, 'generation error did not render')
    expect(apiMocks.listFactoryCapacities).toHaveBeenCalledTimes(2)
    expect(editingRows()).toHaveLength(1)
    expect(Number(capacityInput().value)).toBe(1200)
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

  it('clears real generation conflicts, selection, and revision banners after a successful save', async () => {
    apiMocks.getOcRevision
      .mockResolvedValueOnce({ revision: 1, updated_at: '2026-08-10T10:00:00' })
      .mockResolvedValueOnce({ revision: 2, updated_at: '2026-08-10T10:02:00' })
    await mountPage()
    click(findButtonByText('批量生成月份'))
    await flushUi()
    await selectGenerationFactory()
    await setGenerationRange('2026-09', '2026-10')
    click(findButtonByText('生成草稿'))
    await waitUntil(() => document.body.textContent?.includes('1L8006/2026-09') === true, 'generation conflict did not render')
    expect(editingRows()).toHaveLength(2)
    click(findButtonByText('关闭'))
    await flushUi()

    await selectDraftRow()
    setInput(capacityInput(), '2500')
    setInput(capacityInput(1), '2600')
    await flushUi()
    revisionTick?.()
    await waitUntil(() => document.body.textContent?.includes('当前草稿未被覆盖') === true, 'revision banner did not render')
    click(findButton('保存全部修改'))
    await waitUntil(() => apiMocks.saveFactoryCapacitiesBatch.mock.calls.length === 1, 'batch save did not finish')
    await waitUntil(() => editingRows().length === 0, 'batch mode did not reset')

    expect(document.body.textContent).not.toContain('已选 1 行')
    expect(document.body.textContent).not.toContain('当前草稿未被覆盖')
    expect(document.body.textContent).not.toContain('以下 Factory / Month 已存在，未覆盖')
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

  it('does not advance revision when a reload response becomes stale', async () => {
    const staleRevisionReload = deferred<PagedResponse<FactoryCapacityRecord>>()
    const latestManualRecord = { ...record, capacity_value: 2800, updated_at: '2026-08-10T10:03:00' }
    apiMocks.listFactoryCapacities
      .mockResolvedValueOnce(pageResponse([record]))
      .mockReturnValueOnce(staleRevisionReload.promise)
      .mockResolvedValueOnce(pageResponse([latestManualRecord]))
      .mockResolvedValueOnce(pageResponse([latestManualRecord]))
    apiMocks.getOcRevision
      .mockResolvedValueOnce({ revision: 1, updated_at: '2026-08-10T10:00:00' })
      .mockResolvedValueOnce({ revision: 2, updated_at: '2026-08-10T10:02:00' })
      .mockResolvedValueOnce({ revision: 2, updated_at: '2026-08-10T10:02:00' })
    await mountPage()

    revisionTick?.()
    await waitUntil(() => apiMocks.listFactoryCapacities.mock.calls.length === 2, 'revision reload did not start')
    click(findButtonByText('查询'))
    await waitUntil(() => document.body.textContent?.includes('2,800') === true, 'manual latest response did not render')
    staleRevisionReload.resolve(pageResponse([{ ...record, capacity_value: 3300 }]))
    await flushUi()
    expect(document.body.textContent).toContain('2,800')
    expect(document.body.textContent).not.toContain('3,300')

    revisionTick?.()
    await waitUntil(() => apiMocks.listFactoryCapacities.mock.calls.length === 4, 'same revision was incorrectly treated as committed')
  })
})
