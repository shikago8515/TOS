// @vitest-environment jsdom

import { createApp, nextTick, type App } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiMocks = vi.hoisted(() => ({
  process: vi.fn(),
}))

const historyMocks = vi.hoisted(() => ({
  append: vi.fn(),
  download: vi.fn(),
}))

vi.mock('./jesscaTcInvTemplateApi', async () => {
  const actual = await vi.importActual<typeof import('./jesscaTcInvTemplateApi')>(
    './jesscaTcInvTemplateApi',
  )
  return {
    ...actual,
    processJesscaTcInvTemplate: apiMocks.process,
  }
})

vi.mock('../../shared/process/processHistory', async () => {
  const actual = await vi.importActual<typeof import('../../shared/process/processHistory')>(
    '../../shared/process/processHistory',
  )
  return {
    ...actual,
    appendModuleHistory: historyMocks.append,
    clearModuleHistory: vi.fn(),
    downloadCurrentProcessResult: historyMocks.download,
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
    multiple?: boolean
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
      props: {
        message: { type: String, default: '' },
        tone: { type: String, default: 'info' },
      },
      setup(props) {
        return () => h('div', {
          'data-notice': '',
          'data-tone': props.tone,
        }, props.message)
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
            'data-multiple': String(field.multiple ?? false),
            disabled: props.processing,
            onClick: () => emit('update:files', field.id, [
              new File(['a'], 'TC INV A.pdf', { type: 'application/pdf', lastModified: 100 }),
              new File(['b'], 'TC INV B.pdf', { type: 'application/pdf', lastModified: 200 }),
            ]),
          }, `upload-${field.id}`)),
          slots.default?.(),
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
  const { defineComponent } = await import('vue')
  return { default: defineComponent({ template: '<div />' }) }
})

import JesscaTcInvTemplatePage from './JesscaTcInvTemplatePage.vue'
import type { JesscaTcInvTemplateResponse } from './jesscaTcInvTemplateApi'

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

function successfulResponse(
  invoiceNumber: string,
  outputFile: string,
): JesscaTcInvTemplateResponse {
  return {
    success: true,
    message: '生成完成',
    output_file: outputFile,
    invoice_number: invoiceNumber,
    invoice_date: '2026-09-01',
    delivery_date: '2026-09-02',
    line_count: 2,
    total_quantity: 10,
    invoice_total: 100,
    warnings: [],
    request_id: `request-${invoiceNumber}`,
    result_download_path: `/api/process-history/result-files/${invoiceNumber}/download`,
    result_download_backend_target: 'remote',
    result_file: {
      id: invoiceNumber === 'INV-A' ? 1 : 2,
      filename: outputFile,
      downloadPath: `/api/process-history/result-files/${invoiceNumber}/download`,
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

async function mountSelectedBatch(): Promise<void> {
  const root = document.createElement('div')
  document.body.append(root)
  mountedApp = createApp(JesscaTcInvTemplatePage)
  mountedApp.mount(root)

  click(document.querySelector('[data-upload="tc-invoice"]') as Element)
  await flushUi()
}

let mountedApp: App<Element> | null = null

beforeEach(() => {
  document.body.innerHTML = ''
  window.localStorage.clear()
  apiMocks.process.mockReset()
  historyMocks.append.mockReset().mockImplementation((record) => [record])
  historyMocks.download.mockReset().mockResolvedValue(undefined)
})

afterEach(() => {
  mountedApp?.unmount()
  mountedApp = null
  document.body.innerHTML = ''
})

describe('JesscaTcInvTemplatePage', () => {
  it('accepts multiple TC INV PDFs and enables generation for the selected batch', async () => {
    await mountSelectedBatch()

    const uploadButton = document.querySelector('[data-upload="tc-invoice"]') as HTMLButtonElement
    expect(uploadButton.dataset.multiple).toBe('true')

    expect(document.querySelector('[data-toolbar-status]')?.textContent).toContain('2')
    expect((document.querySelector('[data-action="process"]') as HTMLButtonElement).disabled).toBe(false)
  })

  it('continues with later PDFs when one file fails', async () => {
    const firstRequest = deferred<JesscaTcInvTemplateResponse>()
    const secondRequest = deferred<JesscaTcInvTemplateResponse>()
    apiMocks.process
      .mockImplementationOnce(
        (_request, onProgress: (percentage: number) => void) => {
          onProgress(40)
          return firstRequest.promise
        },
      )
      .mockImplementationOnce(() => secondRequest.promise)
    await mountSelectedBatch()

    click(document.querySelector('[data-action="process"]') as Element)
    await flushUi()

    expect(apiMocks.process).toHaveBeenCalledTimes(1)
    expect(apiMocks.process.mock.calls[0]?.[0].tcInvoiceFile.name).toBe('TC INV A.pdf')

    firstRequest.reject(new Error('A 文件解析失败'))
    await flushUi()
    await flushUi()

    expect(apiMocks.process).toHaveBeenCalledTimes(2)
    expect(apiMocks.process.mock.calls[1]?.[0].tcInvoiceFile.name).toBe('TC INV B.pdf')
    expect(historyMocks.append).toHaveBeenCalledTimes(1)

    secondRequest.resolve(successfulResponse('INV-B', 'TMS_INV_B.xlsx'))
    await flushUi()
    expect(historyMocks.append).toHaveBeenCalledTimes(2)
  })

  it('downloads the selected successful artifact with its own archive fallback metadata', async () => {
    apiMocks.process
      .mockResolvedValueOnce(successfulResponse('INV-A', 'TMS_INV_A.xlsx'))
      .mockResolvedValueOnce(successfulResponse('INV-B', 'TMS_INV_B.xlsx'))
    await mountSelectedBatch()

    click(document.querySelector('[data-action="process"]') as Element)
    await flushUi()
    await flushUi()
    click(document.querySelectorAll('[data-action="download"]')[0] as Element)
    await flushUi()

    expect(historyMocks.download).toHaveBeenCalledWith(expect.objectContaining({
      outputFile: 'TMS_INV_A.xlsx',
      resultDownloadPath: '/api/process-history/result-files/INV-A/download',
      resultDownloadBackendTarget: 'remote',
      resultFile: expect.objectContaining({
        id: 1,
        filename: 'TMS_INV_A.xlsx',
      }),
    }))
  })

  it('restores the batch notice tone after a later download succeeds', async () => {
    apiMocks.process
      .mockResolvedValueOnce(successfulResponse('INV-A', 'TMS_INV_A.xlsx'))
      .mockResolvedValueOnce(successfulResponse('INV-B', 'TMS_INV_B.xlsx'))
    historyMocks.download
      .mockRejectedValueOnce(new Error('下载失败'))
      .mockResolvedValueOnce(undefined)
    await mountSelectedBatch()

    click(document.querySelector('[data-action="process"]') as Element)
    await flushUi()
    await flushUi()

    const downloadButtons = document.querySelectorAll('[data-action="download"]')
    click(downloadButtons[0] as Element)
    await flushUi()
    expect(document.querySelector('[data-notice]')?.getAttribute('data-tone')).toBe('error')

    click(downloadButtons[1] as Element)
    await flushUi()
    expect(document.querySelector('[data-notice]')?.getAttribute('data-tone')).toBe('success')
  })

  it('retries only the failed PDF and keeps the successful artifact', async () => {
    apiMocks.process
      .mockRejectedValueOnce(new Error('A 文件解析失败'))
      .mockResolvedValueOnce(successfulResponse('INV-B', 'TMS_INV_B.xlsx'))
      .mockResolvedValueOnce(successfulResponse('INV-A', 'TMS_INV_A.xlsx'))
    await mountSelectedBatch()

    click(document.querySelector('[data-action="process"]') as Element)
    await flushUi()
    await flushUi()

    const retryButton = document.querySelector('[data-action="retry"]')
    expect(retryButton).not.toBeNull()
    click(retryButton as Element)
    await flushUi()
    await flushUi()

    expect(apiMocks.process.mock.calls.map((call) => call[0].tcInvoiceFile.name)).toEqual([
      'TC INV A.pdf',
      'TC INV B.pdf',
      'TC INV A.pdf',
    ])
    expect(document.querySelectorAll('[data-action="download"]')).toHaveLength(2)
    expect(document.querySelector('[data-action="retry"]')).toBeNull()
    expect(historyMocks.append).toHaveBeenCalledTimes(3)
  })
})
