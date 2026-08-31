// @vitest-environment jsdom

import { readFileSync } from 'node:fs'
import path from 'node:path'

import ElementPlus from 'element-plus'
import { createApp, defineComponent, nextTick } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import DatabaseDelayReportPage from './DatabaseDelayReportPage.vue'
import {
  getDelayReportFilterOptions,
  listDelayReports,
  saveDelayReportBatch,
} from './delayReportApi'

const delayReportStyleSource = readFileSync(
  path.resolve(process.cwd(), 'src/pages/database-delay-report/delay-report.scss'),
  'utf8',
)

vi.mock('./delayReportApi', async () => {
  const actual = await vi.importActual<typeof import('./delayReportApi')>('./delayReportApi')
  return {
    ...actual,
    listDelayReports: vi.fn(),
    getDelayReportFilterOptions: vi.fn(),
    saveDelayReportBatch: vi.fn(),
    exportDelayReports: vi.fn(),
  }
})

async function flushUi(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await nextTick()
}

function buttonByText(text: string): HTMLButtonElement {
  const button = [...document.querySelectorAll('button')]
    .find((entry) => entry.textContent?.includes(text))
  if (!(button instanceof HTMLButtonElement)) throw new Error(`button not found: ${text}`)
  return button
}

function toolbarButtonByText(toolbar: Element, text: string): HTMLButtonElement {
  const button = [...toolbar.querySelectorAll('button')]
    .find((entry) => entry.textContent?.includes(text))
  if (!(button instanceof HTMLButtonElement)) throw new Error(`toolbar button not found: ${text}`)
  return button
}

function menuItemByText(text: string): HTMLElement {
  const menuItem = [...document.querySelectorAll('[role="menuitem"]')]
    .find((entry) => entry.textContent?.includes(text))
  if (!(menuItem instanceof HTMLElement)) throw new Error(`menu item not found: ${text}`)
  return menuItem
}

describe('DatabaseDelayReportPage', () => {
  let root: HTMLDivElement

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(listDelayReports).mockResolvedValue({
      items: [], total: 0, page: 1, page_size: 50,
    })
    vi.mocked(getDelayReportFilterOptions).mockResolvedValue({
      factory_codes: [],
      po_numbers: [],
      t2_names: [],
      supplier_confirmed: [],
      supplier_confirmed_options: ['Yes', 'No', 'Null'],
      detail_reasons: [{ label: '02    0006    FACTORY GENERAL CAPACITY PROBLEM', code: 6 }],
    })
    vi.mocked(saveDelayReportBatch).mockResolvedValue({ created: 1, updated: 0, deleted: 0 })
    root = document.createElement('div')
    document.body.append(root)
  })

  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('renders the shared workbook controls and all 24 target columns', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/database/delay-report', component: DatabaseDelayReportPage }],
    })
    await router.push('/database/delay-report')
    await router.isReady()
    createApp(defineComponent({ template: '<RouterView />' })).use(router).use(ElementPlus).mount(root)
    await flushUi()

    expect(document.body.textContent).toContain('Delay Report')
    expect(document.body.textContent).toContain('PO Number')
    expect(document.body.textContent).toContain('PODD Detail Reason')
    expect(document.body.textContent).toContain('Fill-in Date')
    expect(document.body.textContent).toContain('暂无 Delay Report 记录')
    expect(document.querySelector('.delay-report-empty-state')).not.toBeNull()
    const toolbar = document.querySelector('[aria-label="Delay Report 操作栏"]')
    expect(toolbar).not.toBeNull()
    if (!toolbar) throw new Error('Delay Report toolbar not found')
    for (const label of ['保存更改', '撤销', '重做', '复制', '粘贴', '删除行', '批量修改', '导入', '导出', '表格样式', '更多', '全屏']) {
      expect(toolbarButtonByText(toolbar, label).querySelector('.el-icon'), `${label} should use the shared icon treatment`).not.toBeNull()
    }
    const filterBar = document.querySelector('.delay-report-filters')
    expect(filterBar).not.toBeNull()
    expect(filterBar?.textContent).not.toContain('新增行')
    expect(toolbarButtonByText(filterBar ?? document.body, '筛选').querySelector('.el-icon')).not.toBeNull()
    expect(delayReportStyleSource).toMatch(/:deep\(\.delay-report-date-range\)\s*\{[^}]*flex:\s*0\s+0\s+260px/s)
    expect(document.querySelector('.spreadsheet-letters .sheet-corner')?.getAttribute('colspan')).toBe('2')
    expect(document.querySelector('.spreadsheet-headers .sheet-select-all')).not.toBeNull()
    expect(document.querySelector('.spreadsheet-headers .row-number-heading')).not.toBeNull()
    expect(document.querySelector('.workbook-footer .workbook-status')).not.toBeNull()
    expect(document.querySelector('.workbook-footer .sheet-tabs')).toBeNull()
    expect(document.querySelector('.workbook-footer [aria-label="工作表缩放"]')).not.toBeNull()
    expect(document.querySelector('.workbook-pagination .el-pagination__total')?.textContent).toContain('0')
    expect(buttonByText('导入')).toBeTruthy()
  })

  it('adds a row and saves a PO Number through the optimistic batch API', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/database/delay-report', component: DatabaseDelayReportPage }],
    })
    await router.push('/database/delay-report')
    await router.isReady()
    createApp(defineComponent({ template: '<RouterView />' })).use(router).use(ElementPlus).mount(root)
    await flushUi()

    buttonByText('更多').click()
    await flushUi()
    menuItemByText('新增行').click()
    await flushUi()
    const poInput = document.querySelector('[data-field="po_number"] input') as HTMLInputElement
    poInput.value = '000123'
    poInput.dispatchEvent(new Event('input', { bubbles: true }))
    await flushUi()

    buttonByText('保存更改').click()
    await flushUi()

    expect(saveDelayReportBatch).toHaveBeenCalledWith({
      creates: [{ values: expect.objectContaining({ po_number: '000123' }) }],
      updates: [],
      deletes: [],
    })
  })
})
