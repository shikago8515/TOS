// @vitest-environment jsdom

import { createApp, nextTick, type App } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiMocks = vi.hoisted(() => ({
  inspectWorkbook: vi.fn(),
  processFiles: vi.fn(),
}))

const historyMocks = vi.hoisted(() => ({
  append: vi.fn(),
}))

const templateMocks = vi.hoisted(() => ({
  fetch: vi.fn(),
}))

vi.mock('./excelTemplateMapperApi', async () => {
  const actual = await vi.importActual<typeof import('./excelTemplateMapperApi')>('./excelTemplateMapperApi')
  return {
    ...actual,
    inspectExcelTemplateMapperWorkbook: apiMocks.inspectWorkbook,
    processExcelTemplateMapperFiles: apiMocks.processFiles,
  }
})

vi.mock('../web-automation/webAutomationApi', () => ({
  fetchAutomationTemplates: templateMocks.fetch,
  uploadAutomationTemplate: vi.fn(),
}))

vi.mock('../../shared/process/processHistory', async () => {
  const actual = await vi.importActual<typeof import('../../shared/process/processHistory')>(
    '../../shared/process/processHistory',
  )
  return {
    ...actual,
    appendModuleHistory: historyMocks.append,
    clearModuleHistory: vi.fn(),
    downloadCurrentProcessResult: vi.fn(),
    loadModuleHistory: vi.fn().mockReturnValue([]),
  }
})

vi.mock('../../shared/process/useProcessHistoryResultPageLink', async () => {
  const { ref } = await import('vue')
  return {
    useProcessHistoryResultPageLink: () => ({
      historyResultToolbarTitle: ref(''),
      openHistoryResultPage: vi.fn(),
    }),
  }
})

vi.mock('../../shared/ui/excel-process', async () => {
  const actual = await vi.importActual<typeof import('../../shared/ui/excel-process')>(
    '../../shared/ui/excel-process',
  )
  const { defineComponent, h } = await import('vue')
  interface TestAction {
    id: string
    label: string
    disabled?: boolean
    visible?: boolean
    onClick: () => void | Promise<void>
  }
  interface TestField {
    id: string
  }
  return {
    ...actual,
    ExcelProcessPageShell: defineComponent({
      props: {
        actions: { type: Array, default: () => [] },
        toolbarStatus: { type: String, default: '' },
      },
      setup(props, { slots }) {
        return () => h('div', { class: 'test-page-shell' }, [
          h('span', { 'data-toolbar-status': '' }, props.toolbarStatus),
          ...(props.actions as TestAction[])
            .filter((action) => action.visible !== false)
            .map((action) => h('button', {
              'data-action': action.id,
              disabled: action.disabled,
              onClick: action.onClick,
            }, action.label)),
          slots.default?.(),
        ])
      },
    }),
    ExcelResultNotice: defineComponent({
      props: { message: { type: String, default: '' } },
      setup(props) {
        return () => h('div', { 'data-notice': '' }, props.message)
      },
    }),
    ExcelUploadSection: defineComponent({
      props: {
        fields: { type: Array, default: () => [] },
        processing: Boolean,
        progress: Number,
      },
      emits: ['update:files'],
      setup(props, { emit, slots }) {
        return () => h('section', {
          'data-processing': String(props.processing),
          'data-progress': String(props.progress ?? 0),
        }, [
          ...(props.fields as TestField[]).map((field) => h('button', {
            'data-upload': field.id,
            onClick: () => emit('update:files', field.id, [
              new File([field.id], `${field.id}.xlsx`, { lastModified: 100 }),
            ]),
          }, `upload-${field.id}`)),
          slots['after-fields']?.(),
        ])
      },
    }),
  }
})

vi.mock('../../shared/ui/FilePrecheckPanel.vue', async () => {
  const { defineComponent } = await import('vue')
  return { default: defineComponent({ template: '<div />' }) }
})

vi.mock('../../shared/ui/ProcessHistoryPanel.vue', async () => {
  const { defineComponent } = await import('vue')
  return { default: defineComponent({ template: '<div />' }) }
})

vi.mock('../../shared/ui/ResultSummary.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      props: {
        items: { type: Array, default: () => [] },
        warnings: { type: Array, default: () => [] },
      },
      setup(props) {
        return () => h('div', { 'data-result-summary': '' }, [
          JSON.stringify(props.items),
          JSON.stringify(props.warnings),
        ])
      },
    }),
  }
})

vi.mock('./ExcelSmartProcessPanel.vue', async () => {
  const { defineComponent } = await import('vue')
  return { default: defineComponent({ template: '<div />' }) }
})

import type {
  ExcelTemplateMapperInspectionResponse,
  ExcelTemplateMapperProcessResponse,
} from './excelTemplateMapperApi'
import ExcelTemplateMapperTestPage from './ExcelTemplateMapperTestPage.vue'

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

function inspection(name: string): ExcelTemplateMapperInspectionResponse {
  return {
    sheets: [{ name, max_row: 2, max_column: 1 }],
    selected_sheet: {
      name,
      header_row: 1,
      max_row: 2,
      max_column: 1,
      data_row_count: 1,
      headers: [{ index: 1, letter: 'A', label: 'Order', sample_value: 'PO-1' }],
      sample_rows: [{ row_number: 2, values: ['PO-1'] }],
    },
  }
}

async function flushUi(): Promise<void> {
  await Promise.resolve()
  await nextTick()
  await new Promise((resolve) => window.setTimeout(resolve, 0))
  await nextTick()
}

function click(element: Element): void {
  element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
}

function findButton(label: string): HTMLButtonElement {
  const button = Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
    .find((candidate) => candidate.textContent?.trim() === label)
  if (!button) throw new Error(`Missing button: ${label}`)
  return button
}

function setNumberInput(input: HTMLInputElement, value: number): void {
  input.value = String(value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

async function mountReadyFiles(): Promise<void> {
  const root = document.createElement('div')
  document.body.append(root)
  mountedApp = createApp(ExcelTemplateMapperTestPage)
  mountedApp.mount(root)
  await flushUi()
  click(document.querySelector('[data-upload="source"]') as Element)
  click(document.querySelector('[data-upload="template"]') as Element)
  await flushUi()
}

async function completeInspection(): Promise<void> {
  apiMocks.inspectWorkbook
    .mockResolvedValueOnce(inspection('Source'))
    .mockResolvedValueOnce(inspection('Template'))
  click(findButton('识别字段'))
  await flushUi()
  expect(apiMocks.inspectWorkbook).toHaveBeenCalledTimes(2)
}

function headerInputs(): HTMLInputElement[] {
  return Array.from(document.querySelectorAll<HTMLInputElement>('.mapper-controls input[type="number"]'))
}

let mountedApp: App<Element> | null = null

beforeEach(() => {
  document.body.innerHTML = ''
  window.localStorage.clear()
  apiMocks.inspectWorkbook.mockReset()
  apiMocks.processFiles.mockReset()
  historyMocks.append.mockReset().mockReturnValue([])
  templateMocks.fetch.mockReset().mockResolvedValue([])
})

afterEach(() => {
  mountedApp?.unmount()
  mountedApp = null
  document.body.innerHTML = ''
})

describe('ExcelTemplateMapperTestPage async context safety', () => {
  it('disables every process payload control and restores uploads after a pending request', async () => {
    const processRequest = deferred<ExcelTemplateMapperProcessResponse>()
    apiMocks.processFiles.mockImplementationOnce(() => processRequest.promise)
    await mountReadyFiles()
    await completeInspection()

    click(document.querySelector('[data-action="process"]') as Element)
    await flushUi()

    const workbookSettingControls = Array.from(document.querySelectorAll<HTMLElement>(
      '.mapper-panel:nth-of-type(2) input, .mapper-panel:nth-of-type(2) select',
    ))
    const mappingControls = Array.from(document.querySelectorAll<HTMLElement>(
      '.mapper-table input, .mapper-table select',
    ))
    const templateSourceControls = Array.from(document.querySelectorAll<HTMLElement>(
      '.mapper-source-switch input',
    ))
    const uploadButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-upload]'))

    expect(workbookSettingControls).toHaveLength(6)
    expect(mappingControls).toHaveLength(2)
    expect(templateSourceControls).toHaveLength(2)
    expect(uploadButtons).toHaveLength(2)
    for (const uploadButton of uploadButtons) {
      expect(uploadButton.matches(':disabled')).toBe(true)
    }
    for (const control of [
      ...workbookSettingControls,
      ...mappingControls,
      ...templateSourceControls,
    ]) {
      expect(control.hasAttribute('disabled')).toBe(true)
    }
    expect(findButton('自动匹配').disabled).toBe(true)

    processRequest.resolve({ success: true, message: 'completed' })
    await flushUi()
    for (const uploadButton of uploadButtons) {
      expect(uploadButton.matches(':disabled')).toBe(false)
    }
  })

  it('disables the source upload in template-center mode while processing', async () => {
    const processRequest = deferred<ExcelTemplateMapperProcessResponse>()
    apiMocks.processFiles.mockImplementationOnce(() => processRequest.promise)
    templateMocks.fetch.mockResolvedValueOnce([{
      id: 7,
      moduleId: 'excel-template-mapper-test',
      templateKey: 'default',
      displayName: 'Center Template',
      originalFilename: 'center-template.xlsx',
    }])
    await mountReadyFiles()

    click(findButton('刷新模板'))
    await flushUi()
    const centerMode = document.querySelector<HTMLInputElement>('input[value="template-center"]') as HTMLInputElement
    centerMode.checked = true
    centerMode.dispatchEvent(new Event('change', { bubbles: true }))
    await flushUi()
    const centerSelect = document.querySelector<HTMLSelectElement>('.mapper-controls--two select') as HTMLSelectElement
    centerSelect.value = '7'
    centerSelect.dispatchEvent(new Event('change', { bubbles: true }))
    await flushUi()
    await completeInspection()

    click(document.querySelector('[data-action="process"]') as Element)
    await flushUi()

    const sourceUpload = document.querySelector<HTMLButtonElement>('[data-upload="source"]') as HTMLButtonElement
    expect(document.querySelector('[data-upload="template"]')).toBeNull()
    expect(sourceUpload.matches(':disabled')).toBe(true)

    processRequest.resolve({ success: true, message: 'completed' })
    await flushUi()
    expect(sourceUpload.matches(':disabled')).toBe(false)
  })

  it('rejects an inspection after its header context changes A to B to A', async () => {
    const sourceRequest = deferred<ExcelTemplateMapperInspectionResponse>()
    const templateRequest = deferred<ExcelTemplateMapperInspectionResponse>()
    apiMocks.inspectWorkbook
      .mockImplementationOnce(() => sourceRequest.promise)
      .mockImplementationOnce(() => templateRequest.promise)
    await mountReadyFiles()

    click(findButton('识别字段'))
    setNumberInput(headerInputs()[0] as HTMLInputElement, 2)
    setNumberInput(headerInputs()[0] as HTMLInputElement, 1)
    await flushUi()
    sourceRequest.resolve(inspection('Source'))
    templateRequest.resolve(inspection('Template'))
    await flushUi()

    expect(document.querySelector('[data-action="process"]')?.hasAttribute('disabled')).toBe(true)
    expect(document.querySelector('.mapper-table')).toBeNull()
  })

  it('keeps inspection loading owned by the newest request', async () => {
    const firstSource = deferred<ExcelTemplateMapperInspectionResponse>()
    const firstTemplate = deferred<ExcelTemplateMapperInspectionResponse>()
    const secondSource = deferred<ExcelTemplateMapperInspectionResponse>()
    const secondTemplate = deferred<ExcelTemplateMapperInspectionResponse>()
    apiMocks.inspectWorkbook
      .mockImplementationOnce(() => firstSource.promise)
      .mockImplementationOnce(() => firstTemplate.promise)
      .mockImplementationOnce(() => secondSource.promise)
      .mockImplementationOnce(() => secondTemplate.promise)
    await mountReadyFiles()

    const inspectButton = findButton('识别字段')
    click(inspectButton)
    click(inspectButton)
    expect(apiMocks.inspectWorkbook).toHaveBeenCalledTimes(4)
    firstSource.resolve(inspection('Old Source'))
    firstTemplate.resolve(inspection('Old Template'))
    await flushUi()

    expect(document.querySelector('[data-processing]')?.getAttribute('data-processing')).toBe('true')
    secondSource.resolve(inspection('Source'))
    secondTemplate.resolve(inspection('Template'))
    await flushUi()
    expect(document.querySelector('[data-processing]')?.getAttribute('data-processing')).toBe('false')
  })

  it('ignores stale process progress, success, warnings, result and history', async () => {
    const processRequest = deferred<ExcelTemplateMapperProcessResponse>()
    apiMocks.processFiles.mockImplementationOnce(() => processRequest.promise)
    await mountReadyFiles()
    await completeInspection()

    click(document.querySelector('[data-action="process"]') as Element)
    await flushUi()
    const onProgress = apiMocks.processFiles.mock.calls[0]?.[1] as ((percentage: number) => void)
    setNumberInput(headerInputs()[0] as HTMLInputElement, 2)
    await flushUi()
    onProgress(83)
    processRequest.resolve({
      success: true,
      message: 'stale success',
      output_file: 'stale.xlsx',
      template_warnings: ['stale warning'],
    })
    await flushUi()

    expect(document.querySelector('[data-progress]')?.getAttribute('data-progress')).toBe('0')
    expect(document.body.textContent).not.toContain('stale success')
    expect(document.body.textContent).not.toContain('stale warning')
    expect(document.querySelector('[data-result-summary]')).toBeNull()
    expect(historyMocks.append).not.toHaveBeenCalled()
  })

  it('ignores a stale process failure after the context changes', async () => {
    const processRequest = deferred<ExcelTemplateMapperProcessResponse>()
    apiMocks.processFiles.mockImplementationOnce(() => processRequest.promise)
    await mountReadyFiles()
    await completeInspection()

    click(document.querySelector('[data-action="process"]') as Element)
    await flushUi()
    setNumberInput(headerInputs()[0] as HTMLInputElement, 2)
    processRequest.reject(new Error('stale process failure'))
    await flushUi()

    expect(document.body.textContent).not.toContain('stale process failure')
    expect(document.querySelector('[data-result-summary]')).toBeNull()
    expect(historyMocks.append).not.toHaveBeenCalled()
  })

  it('keeps process loading owned by the newest request when an older request finishes', async () => {
    const olderProcess = deferred<ExcelTemplateMapperProcessResponse>()
    const newerProcess = deferred<ExcelTemplateMapperProcessResponse>()
    apiMocks.processFiles
      .mockImplementationOnce(() => olderProcess.promise)
      .mockImplementationOnce(() => newerProcess.promise)
    await mountReadyFiles()
    await completeInspection()

    click(document.querySelector('[data-action="process"]') as Element)
    setNumberInput(headerInputs()[0] as HTMLInputElement, 2)
    await flushUi()
    apiMocks.inspectWorkbook.mockReset()
    await completeInspection()
    click(document.querySelector('[data-action="process"]') as Element)
    await flushUi()

    olderProcess.resolve({ success: true, message: 'old process' })
    await flushUi()
    expect(document.querySelector('[data-processing]')?.getAttribute('data-processing')).toBe('true')

    newerProcess.resolve({ success: true, message: 'new process' })
    await flushUi()
    expect(document.querySelector('[data-processing]')?.getAttribute('data-processing')).toBe('false')
    expect(document.body.textContent).toContain('new process')
    expect(document.body.textContent).not.toContain('old process')
  })
})
