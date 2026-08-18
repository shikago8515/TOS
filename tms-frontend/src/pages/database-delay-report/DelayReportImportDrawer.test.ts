// @vitest-environment jsdom

import ElementPlus from 'element-plus'
import { createApp, defineComponent, nextTick, ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import DelayReportImportDrawer from './DelayReportImportDrawer.vue'
import {
  commitDelayReportImport,
  inspectDelayReportWorkbook,
  listDelayReportMappingProfiles,
  previewDelayReportImport,
} from './delayReportApi'

vi.mock('./delayReportApi', async () => {
  const actual = await vi.importActual<typeof import('./delayReportApi')>('./delayReportApi')
  return {
    ...actual,
    inspectDelayReportWorkbook: vi.fn(),
    previewDelayReportImport: vi.fn(),
    commitDelayReportImport: vi.fn(),
    listDelayReportMappingProfiles: vi.fn(),
  }
})

const inspection = {
  upload_token: 'opaque-upload-token-1234567890',
  sheets: [{ name: 'Delay 汇总表', max_row: 10, max_column: 2 }],
  selected_sheet: {
    name: 'Delay 汇总表',
    header_row: 1,
    max_row: 10,
    max_column: 2,
    headers: [
      { index: 1, label: 'PO Number', sample_value: '000123' },
      { index: 2, label: 'New PODD', sample_value: '2026-09-01' },
    ],
    candidate_header_rows: [{ row: 1, matches: 2, nonempty: 2 }],
  },
  suggestions: [
    { target_field: 'po_number' as const, target_label: 'PO Number', source_column: 1, source_header: 'PO Number', confidence: 'exact' as const },
    { target_field: 'new_podd' as const, target_label: 'New PODD', source_column: 2, source_header: 'New PODD', confidence: 'exact' as const },
  ],
  fingerprint: 'a'.repeat(64),
}

function buttonByText(text: string): HTMLButtonElement {
  const button = [...document.querySelectorAll('button')]
    .find((entry) => entry.textContent?.includes(text))
  if (!(button instanceof HTMLButtonElement)) throw new Error(`button not found: ${text}`)
  return button
}

async function flushUi(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await nextTick()
}

function dispatchFileDragEvent(
  target: Element,
  eventName: 'dragenter' | 'drop',
  files: File[],
): void {
  const event = new Event(eventName, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', {
    value: {
      files,
      types: ['Files'],
      dropEffect: 'none',
    },
  })
  target.dispatchEvent(event)
}

function mountOpenDrawer(root: HTMLDivElement, imported = vi.fn()): void {
  const Host = defineComponent({
    components: { DelayReportImportDrawer },
    setup() {
      return { visible: ref(true), imported }
    },
    template: '<DelayReportImportDrawer v-model="visible" @imported="imported" />',
  })
  createApp(Host).use(ElementPlus).mount(root)
}

describe('DelayReportImportDrawer', () => {
  let root: HTMLDivElement

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(inspectDelayReportWorkbook).mockResolvedValue(inspection)
    vi.mocked(listDelayReportMappingProfiles).mockResolvedValue([])
    vi.mocked(previewDelayReportImport).mockResolvedValue({
      commit_ready: true,
      summary: { total_rows: 1, valid_rows: 1, error_rows: 0, warning_rows: 0 },
      rows: [{ row_number: 2, values: { po_number: '000123', new_podd: '2026-09-01' } }],
      errors: [],
      warnings: [],
    })
    vi.mocked(commitDelayReportImport).mockResolvedValue({
      batch_id: 'batch', created: 1, updated: 0, skipped: 0,
    })
    root = document.createElement('div')
    document.body.append(root)
  })

  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('selects an xlsx file dropped into the upload area', async () => {
    mountOpenDrawer(root)
    await flushUi()

    const uploadArea = document.querySelector('.file-upload-box')
    expect(uploadArea).not.toBeNull()

    const file = new File(['xlsx'], 'delay-report.xlsx')
    dispatchFileDragEvent(uploadArea as Element, 'dragenter', [file])
    await flushUi()
    expect(document.body.textContent).toContain('释放文件')

    dispatchFileDragEvent(uploadArea as Element, 'drop', [file])
    await flushUi()

    expect(document.body.textContent).toContain('delay-report.xlsx')
    expect(buttonByText('上传并识别').disabled).toBe(false)
  })

  it('rejects a non-xlsx file dropped into the upload area', async () => {
    mountOpenDrawer(root)
    await flushUi()

    const uploadArea = document.querySelector('.file-upload-box')
    expect(uploadArea).not.toBeNull()

    dispatchFileDragEvent(
      uploadArea as Element,
      'drop',
      [new File(['xls'], 'delay-report.xls')],
    )
    await flushUi()

    expect(document.body.textContent).toContain('不支持的文件格式：delay-report.xls')
    expect(buttonByText('上传并识别').disabled).toBe(true)
  })

  it('walks through upload, data area, mapping, preview, and commit stages', async () => {
    const imported = vi.fn()
    mountOpenDrawer(root, imported)
    await flushUi()

    expect(document.querySelector('.el-overlay')?.parentElement).toBe(document.body)
    expect(document.body.textContent).toContain('上传文件')
    const input = document.querySelector('input[type="file"]') as HTMLInputElement
    Object.defineProperty(input, 'files', { value: [new File(['xlsx'], 'delay.xlsx')] })
    input.dispatchEvent(new Event('change', { bubbles: true }))
    await flushUi()

    buttonByText('上传并识别').click()
    await flushUi()
    expect(document.body.textContent).toContain('选择数据区域')

    buttonByText('确认数据区域').click()
    await flushUi()
    expect(document.body.textContent).toContain('字段映射')
    expect(document.body.textContent).toContain('PO Number')

    buttonByText('生成预览').click()
    await flushUi()
    expect(document.body.textContent).toContain('有效 1 行')

    buttonByText('设置重复策略').click()
    await flushUi()
    expect(document.body.textContent).toContain('追加新记录')

    buttonByText('确认导入').click()
    await flushUi()
    expect(commitDelayReportImport).toHaveBeenCalledWith('opaque-upload-token-1234567890')
    expect(imported).toHaveBeenCalledWith(expect.objectContaining({ created: 1 }))
  })
})
