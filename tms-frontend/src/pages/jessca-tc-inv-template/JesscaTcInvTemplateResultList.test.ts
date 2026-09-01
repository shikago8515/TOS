// @vitest-environment jsdom

import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue'
import { afterEach, describe, expect, it } from 'vitest'

import { setAppLanguage } from '../../shared/i18n/appLanguage'
import JesscaTcInvTemplateResultList from './JesscaTcInvTemplateResultList.vue'

type ResultItem = {
  id: string
  inputFilename: string
  status: 'pending' | 'processing' | 'success' | 'error'
  invoiceNumber: string
  outputFilename: string
  message: string
  warnings: string[]
}

const items: ResultItem[] = [
  {
    id: 'success-1',
    inputFilename: 'TC INV 001.pdf',
    status: 'success',
    invoiceNumber: 'INV-001',
    outputFilename: 'TMS Invoice 001.xlsx',
    message: '生成完成',
    warnings: ['缺少可选字段'],
  },
  {
    id: 'error-1',
    inputFilename: 'TC INV 002.pdf',
    status: 'error',
    invoiceNumber: 'INV-002',
    outputFilename: '',
    message: '模板解析失败',
    warnings: [],
  },
  {
    id: 'pending-1',
    inputFilename: 'TC INV 003.pdf',
    status: 'pending',
    invoiceNumber: '',
    outputFilename: '',
    message: '',
    warnings: [],
  },
  {
    id: 'processing-1',
    inputFilename: 'TC INV 004.pdf',
    status: 'processing',
    invoiceNumber: '',
    outputFilename: '',
    message: '正在处理',
    warnings: [],
  },
]

let mountedApp: App<Element> | null = null

function mountResultList(list: ResultItem[] = items, disabled = false) {
  const events = {
    downloadId: ref(''),
    retryId: ref(''),
  }
  const Host = defineComponent({
    setup() {
      return () => h(JesscaTcInvTemplateResultList, {
        items: list,
        disabled,
        onDownload: (id: string) => { events.downloadId.value = id },
        onRetry: (id: string) => { events.retryId.value = id },
      })
    },
  })
  const root = document.createElement('div')
  document.body.append(root)
  mountedApp = createApp(Host)
  mountedApp.mount(root)
  return { root, events }
}

function click(element: Element): void {
  element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
}

afterEach(() => {
  mountedApp?.unmount()
  mountedApp = null
  document.body.innerHTML = ''
  setAppLanguage('zh-CN')
})

describe('JesscaTcInvTemplateResultList', () => {
  it('renders each file with status, invoice, output or message, and warnings', () => {
    const { root } = mountResultList()

    expect(root.textContent).toContain('TC INV 001.pdf')
    expect(root.textContent).toContain('成功')
    expect(root.textContent).toContain('INV-001')
    expect(root.textContent).toContain('TMS Invoice 001.xlsx')
    expect(root.textContent).toContain('缺少可选字段')
    expect(root.textContent).toContain('模板解析失败')
    expect(root.textContent).toContain('待处理')
    expect(root.textContent).toContain('处理中')
  })

  it('emits download and retry for actionable results only', async () => {
    const { root, events } = mountResultList()

    const downloadButton = root.querySelector('[data-action="download"]')
    const retryButton = root.querySelector('[data-action="retry"]')
    expect(downloadButton).not.toBeNull()
    expect(retryButton).not.toBeNull()
    expect(root.querySelectorAll('[data-action="download"]').length).toBe(1)
    expect(root.querySelectorAll('[data-action="retry"]').length).toBe(1)

    click(downloadButton as Element)
    click(retryButton as Element)
    await nextTick()

    expect(events.downloadId.value).toBe('success-1')
    expect(events.retryId.value).toBe('error-1')
  })

  it('disables action buttons when disabled', () => {
    const { root } = mountResultList(items, true)

    expect((root.querySelector('[data-action="download"]') as HTMLButtonElement).disabled).toBe(true)
    expect((root.querySelector('[data-action="retry"]') as HTMLButtonElement).disabled).toBe(true)
  })

  it('announces queue status changes without announcing every progress update', () => {
    const { root } = mountResultList()

    const statusElements = [...root.querySelectorAll('.result-item__status')]
    expect(statusElements).toHaveLength(items.length)
    expect(statusElements.every((element) => element.getAttribute('aria-live') === 'polite')).toBe(true)
    expect(statusElements.every((element) => element.getAttribute('aria-atomic') === 'true')).toBe(true)
  })

  it('translates the result region and known failure messages in English mode', () => {
    setAppLanguage('en-US')
    const { root } = mountResultList([{
      id: 'error-en',
      inputFilename: 'TC INV error.pdf',
      status: 'error',
      invoiceNumber: '',
      outputFilename: '',
      message: '文件处理失败，请重试',
      warnings: [],
    }])

    expect(root.querySelector('section')?.getAttribute('aria-label')).toBe('TC INV Processing Results')
    expect(root.textContent).toContain('File processing failed. Please try again.')
    expect(root.textContent).not.toMatch(/[\u4e00-\u9fff]/)
  })
})
