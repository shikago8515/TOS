// @vitest-environment jsdom

import { createApp, h, nextTick, ref, type App, type Component } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiMocks = vi.hoisted(() => ({
  buildAgentArtifactUrl: vi.fn(),
  cancelAgentRun: vi.fn(),
  confirmAgentRun: vi.fn(),
  createAgentThread: vi.fn(),
  getAgentThread: vi.fn(),
  listAgentThreads: vi.fn(),
  normalizeTosAgentError: vi.fn((error: unknown) => error instanceof Error ? error.message : '请求失败。'),
  requestAgentConfirmationChallenge: vi.fn(),
  submitAgentMessage: vi.fn(),
}))

const eventStreamMocks = vi.hoisted(() => ({
  openAgentEventStream: vi.fn(),
}))

vi.mock('./tosAgentApi', () => apiMocks)
vi.mock('./tosAgentEventStream', () => eventStreamMocks)

import type {
  AgentAttachment,
  AgentEvent,
  AgentMessage,
  AgentTaskRun,
  AgentThread,
  AgentThreadSummary,
  TaskRunStatus,
} from './tosAgentModel'
import { consumeConfirmation } from './tosAgentModel'
import type { WorkspaceView } from './tosAgentPageController'
import AgentComposer from './components/AgentComposer.vue'
import AgentConfirmationCard from './components/AgentConfirmationCard.vue'
import AgentConversationPane from './components/AgentConversationPane.vue'
import AgentExecutionPanel from './components/AgentExecutionPanel.vue'
import AgentThreadHistory from './components/AgentThreadHistory.vue'
import AgentWorkspaceSidebar from './components/AgentWorkspaceSidebar.vue'
import TosAgentPage from './TosAgentPage.vue'

const threadId = 'a'.repeat(32)
const runId = 'b'.repeat(32)
const messageId = 'c'.repeat(32)

function attachmentFixture(
  attachmentId: string,
  name: string,
  documentType: AgentAttachment['documentType'] = 'invoice',
): AgentAttachment {
  return {
    attachmentId,
    name,
    sizeBytes: 2048,
    sha256: 'f'.repeat(64),
    documentType,
    confidence: documentType === 'unknown' ? 0.25 : 0.96,
    evidence: ['检测到发票号表头'],
    warnings: documentType === 'unknown' ? ['需要用户确认文件用途'] : [],
    createdAt: '2026-08-14T00:00:00Z',
  }
}

function runFixture(status: TaskRunStatus = 'awaiting_confirmation'): AgentTaskRun {
  return {
    runId,
    threadId,
    messageId,
    goal: '核对发票与参考表的价格差异',
    attachmentIds: ['invoice-id', 'packing-id'],
    status,
    planVersion: 2,
    plan: {
      planVersion: 2,
      toolName: 'execute_jessca_invoice_check',
      attachmentIds: ['invoice-id', 'packing-id'],
      normalizedArguments: { hiddenInternalArgument: 'must-not-render' },
      steps: ['校验输入文件', '执行 Jessca 发票核对'],
      expectedArtifacts: ['发票核对结果.xlsx'],
      warnings: ['Packing List 不参与 TC INV 匹配'],
    },
    toolCalls: [{
      toolCallId: 'tool-call-id',
      toolName: 'inspect_excel_structure',
      sideEffect: 'read_only',
      normalizedArguments: { raw: 'must-not-render' },
      status: 'succeeded',
      observation: { summary: '已识别发票工作表', privateValue: 'must-not-render' },
      createdAt: '2026-08-14T00:00:01Z',
      finishedAt: '2026-08-14T00:00:02Z',
    }],
    artifacts: [{
      artifactId: 'artifact-id',
      name: '发票核对结果.xlsx',
      sizeBytes: 4096,
      sha256: 'e'.repeat(64),
      createdAt: '2026-08-14T00:00:03Z',
    }],
    createdAt: '2026-08-14T00:00:00Z',
    updatedAt: '2026-08-14T00:00:03Z',
  }
}

function messageFixture(role: AgentMessage['role'], content: string): AgentMessage {
  return {
    messageId: `${role}-${messageId}`,
    threadId,
    role,
    content,
    attachmentIds: role === 'user' ? ['invoice-id'] : [],
    createdAt: '2026-08-14T00:00:00Z',
  }
}

function threadFixture(
  run: AgentTaskRun | null = runFixture(),
  messages: readonly AgentMessage[] = [],
): AgentThread {
  return {
    threadId,
    title: '发票核对',
    messages,
    attachments: [
      attachmentFixture('invoice-id', 'invoice.xlsx'),
      attachmentFixture('packing-id', 'packing-list.xlsx', 'packing_list'),
    ],
    runs: run ? [run] : [],
    createdAt: '2026-08-14T00:00:00Z',
    updatedAt: '2026-08-14T00:00:03Z',
  }
}

function threadSummaryFixture(
  overrides: Partial<AgentThreadSummary> = {},
): AgentThreadSummary {
  return {
    threadId,
    title: '核对发票',
    updatedAt: '2026-08-17T10:00:00+08:00',
    latestRunStatus: 'awaiting_confirmation',
    ...overrides,
  }
}

interface Deferred<T> {
  readonly promise: Promise<T>
  readonly resolve: (value: T) => void
}

interface CapturedEventHandlers {
  onEvent: (event: AgentEvent) => void
  onError: (message: string) => void
  onReconnect: () => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise })
  return { promise, resolve }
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

function setTextArea(element: HTMLTextAreaElement, value: string): void {
  element.value = value
  element.dispatchEvent(new Event('input', { bubbles: true }))
}

function dropFiles(element: Element, files: readonly File[]): void {
  const event = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: { files } })
  element.dispatchEvent(event)
}

function dispatchFileDrag(
  element: Element,
  type: 'dragenter' | 'dragover' | 'dragleave' | 'drop',
  files: readonly File[] = [],
  types: readonly string[] = ['Files'],
): Event {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', {
    value: {
      files,
      types,
      dropEffect: 'none',
    },
  })
  element.dispatchEvent(event)
  return event
}

function mount(component: Component, props: Record<string, unknown> = {}): App<Element> {
  const root = document.createElement('div')
  document.body.append(root)
  const app = createApp(component, props)
  app.mount(root)
  mountedApps.push(app)
  return app
}

let mountedApps: App<Element>[] = []

beforeEach(() => {
  document.body.innerHTML = ''
  window.localStorage.clear()
  Object.values(apiMocks).forEach((mock) => mock.mockReset())
  apiMocks.normalizeTosAgentError.mockImplementation(
    (error: unknown) => error instanceof Error ? error.message : '请求失败。',
  )
  apiMocks.buildAgentArtifactUrl.mockResolvedValue('http://127.0.0.1/result.xlsx')
  apiMocks.createAgentThread.mockResolvedValue(threadFixture(null))
  apiMocks.getAgentThread.mockResolvedValue(threadFixture())
  apiMocks.listAgentThreads.mockResolvedValue([threadSummaryFixture()])
  apiMocks.requestAgentConfirmationChallenge.mockResolvedValue({
    runId,
    planVersion: 2,
    confirmationToken: 'private-challenge',
  })
  apiMocks.submitAgentMessage.mockResolvedValue({ messageId, runId, status: 'analyzing' })
  apiMocks.confirmAgentRun.mockResolvedValue({ messageId, runId, status: 'running' })
  apiMocks.cancelAgentRun.mockResolvedValue(runFixture('cancelled'))
  eventStreamMocks.openAgentEventStream.mockReset().mockResolvedValue(vi.fn())
})

afterEach(() => {
  mountedApps.forEach((app) => app.unmount())
  mountedApps = []
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('AgentComposer', () => {
  it('submits on Enter while preserving Shift+Enter and Chinese IME composition', async () => {
    const submitted: Array<{ content: string; files: File[] }> = []
    const submitting = ref(false)
    const Wrapper = {
      setup() {
        return () => h(AgentComposer, {
          modelValue: '核对文件',
          files: [],
          disabled: false,
          submitting: submitting.value,
          onSubmit: (payload: { content: string; files: File[] }) => {
            submitted.push(payload)
            submitting.value = true
          },
        })
      },
    }
    mount(Wrapper)
    const textarea = document.querySelector('textarea') as HTMLTextAreaElement

    textarea.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    }))
    await nextTick()
    textarea.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    }))
    expect(submitted).toHaveLength(1)

    submitting.value = false
    await nextTick()
    textarea.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    }))
    expect(submitted).toHaveLength(1)

    textarea.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    const composingEnter = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    })
    Object.defineProperties(composingEnter, {
      isComposing: { value: true },
      keyCode: { value: 229 },
    })
    textarea.dispatchEvent(composingEnter)
    textarea.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    expect(submitted).toHaveLength(1)
  })

  it('auto-sizes the textarea between two and six visual lines', async () => {
    const draft = ref('第一行')
    const Wrapper = {
      setup() {
        return () => h(AgentComposer, {
          modelValue: draft.value,
          files: [],
          disabled: false,
          submitting: false,
          'onUpdate:modelValue': (value: string) => { draft.value = value },
        })
      },
    }
    mount(Wrapper)
    const textarea = document.querySelector('textarea') as HTMLTextAreaElement
    Object.defineProperty(textarea, 'scrollHeight', { configurable: true, value: 80 })
    setTextArea(textarea, '两行内容')
    await flushUi()
    expect(textarea.style.height).toBe('80px')
    expect(textarea.style.overflowY).toBe('hidden')

    Object.defineProperty(textarea, 'scrollHeight', { configurable: true, value: 220 })
    setTextArea(textarea, '很多行内容')
    await flushUi()
    expect(textarea.style.height).toBe('144px')
    expect(textarea.style.overflowY).toBe('auto')
  })

  it('supports accessible drop, remove and raw File submission while rejecting duplicates', async () => {
    const submitted: { content: string; files: File[] }[] = []
    const draft = ref('请核对这些附件')
    const files = ref<File[]>([])
    const Wrapper = {
      setup() {
        return () => h(AgentComposer, {
          modelValue: draft.value,
          files: files.value,
          disabled: false,
          submitting: false,
          'onUpdate:modelValue': (value: string) => { draft.value = value },
          'onUpdate:files': (value: File[]) => { files.value = value },
          onSubmit: (payload: { content: string; files: File[] }) => submitted.push(payload),
        })
      },
    }
    mount(Wrapper)
    const input = document.querySelector<HTMLInputElement>('#tos-agent-file-input')
    const label = document.querySelector<HTMLLabelElement>('label[for="tos-agent-file-input"]')
    const dropzone = document.querySelector('[data-testid="agent-dropzone"]') as Element
    expect(input?.accept).toBe('.xls,.xlsx,.xlsm,.pdf')
    expect(label?.textContent).toContain('添加文件')
    expect(dropzone.getAttribute('tabindex')).toBe('0')

    const invoice = new File(['invoice'], 'invoice.xlsx')
    const reference = new File(['reference'], 'reference.xlsx')
    dropFiles(dropzone, [invoice, reference])
    await flushUi()
    expect(document.body.textContent).toContain('invoice.xlsx')
    expect(document.body.textContent).toContain('reference.xlsx')
    click(document.querySelector('[aria-label="移除 reference.xlsx"]') as Element)
    await flushUi()
    expect(document.body.textContent).not.toContain('reference.xlsx')

    dropFiles(dropzone, [new File(['other'], 'INVOICE.xlsx')])
    await flushUi()
    expect(document.body.textContent).toContain('文件名不能重复')
    click(document.querySelector('[aria-label="发送消息"]') as Element)
    expect(submitted).toHaveLength(1)
    expect(submitted[0]).toEqual({ content: '请核对这些附件', files: [invoice] })
    expect(submitted[0]?.files[0]).toBe(invoice)
  })

  it('enforces twenty files and disables every input while sending without showing upload progress', async () => {
    mount(AgentComposer, {
      modelValue: '核对附件',
      files: [],
      disabled: false,
      submitting: true,
    })
    expect(document.querySelector<HTMLTextAreaElement>('[aria-label="任务目标"]')?.disabled).toBe(true)
    const fileInput = document.querySelector<HTMLInputElement>('#tos-agent-file-input')
    const dropzone = document.querySelector('[data-testid="agent-dropzone"]')
    expect(fileInput?.disabled).toBe(true)
    expect(dropzone?.getAttribute('aria-disabled')).toBe('true')
    expect(dropzone?.getAttribute('tabindex')).toBe('-1')
    expect(document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')?.disabled).toBe(true)
    expect(document.querySelector('[role="progressbar"]')).toBeNull()
    expect(document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')?.textContent).toContain('发送中…')

    mountedApps.forEach((app) => app.unmount())
    mountedApps = []
    document.body.innerHTML = ''
    mount(AgentComposer, {
      modelValue: '核对附件',
      files: [],
      disabled: false,
      submitting: false,
    })
    dropFiles(
      document.querySelector('[data-testid="agent-dropzone"]') as Element,
      Array.from({ length: 21 }, (_, index) => new File(['x'], `${index}.xlsx`)),
    )
    await flushUi()
    expect(document.body.textContent).toContain('一次最多添加 20 个文件')
  })
})

describe('AgentConfirmationCard', () => {
  it('shows only public plan details and emits each busy-protected action once', async () => {
    const confirmed = vi.fn()
    const cancelled = vi.fn()
    mount(AgentConfirmationCard, {
      run: runFixture(),
      fileNames: ['invoice.xlsx', 'packing-list.xlsx'],
      canConfirm: true,
      busy: false,
      onConfirm: confirmed,
      onCancel: cancelled,
    })
    expect(document.body.textContent).toContain('确认后会调用 Jessca 发票核对并生成结果')
    expect(document.body.textContent).toContain('invoice.xlsx')
    expect(document.body.textContent).not.toContain('private-challenge')
    const confirmButton = document.querySelector('[aria-label="确认执行冻结计划"]') as Element
    click(confirmButton)
    click(confirmButton)
    await flushUi()
    expect(confirmed).toHaveBeenCalledTimes(1)
    expect(cancelled).not.toHaveBeenCalled()
  })

  it('disables confirm and cancel while a request is busy', () => {
    mount(AgentConfirmationCard, {
      run: runFixture(),
      fileNames: [],
      canConfirm: true,
      busy: true,
    })
    expect([...document.querySelectorAll<HTMLButtonElement>('button')].every((button) => button.disabled)).toBe(true)
  })
})

describe('AgentConversationPane', () => {
  it('renders only public user and assistant messages with basename attachments', () => {
    mount(AgentConversationPane, {
      messages: [
        messageFixture('user', '请核对发票'),
        messageFixture('assistant', '已生成核对计划'),
        messageFixture('system', 'internal system prompt'),
        messageFixture('tool', 'raw tool output'),
      ],
      attachments: [attachmentFixture('invoice-id', 'folder\\invoice.xlsx')],
      run: runFixture('analyzing'),
      threadId,
    })
    expect(document.body.textContent).toContain('请核对发票')
    expect(document.body.textContent).toContain('已生成核对计划')
    expect(document.body.textContent).toContain('invoice.xlsx')
    expect(document.body.textContent).not.toContain('folder\\')
    expect(document.body.textContent).not.toContain('internal system prompt')
    expect(document.body.textContent).not.toContain('raw tool output')
    expect(document.body.textContent).toContain('Agent 正在分析公开材料')
    expect(document.body.textContent).not.toContain('思维链')
  })

  it('将 Agent 回答安全整理为段落和列表', () => {
    mount(AgentConversationPane, {
      messages: [messageFixture('assistant', '结论：完成。\\n\\n**下一步**\n1. 下载结果\n2. 核对字段')],
      attachments: [],
      run: null,
      threadId,
    })

    expect(document.querySelectorAll('.agent-message__content li')).toHaveLength(2)
    expect(document.body.textContent).toContain('结论：完成。')
    expect(document.body.textContent).not.toContain('**下一步**')
  })

  it('shows concise goal examples for an empty conversation', () => {
    mount(AgentConversationPane, { messages: [], attachments: [], run: null, threadId })
    expect(document.body.textContent).toContain('你可以这样开始')
    expect(document.querySelectorAll('[data-testid="agent-example"]')).toHaveLength(3)
  })

  it('keeps reading position and exposes return-to-latest for new messages', async () => {
    const messages = ref<readonly AgentMessage[]>([
      { ...messageFixture('user', '第一条'), messageId: '1'.repeat(32) },
      { ...messageFixture('assistant', '第二条'), messageId: '2'.repeat(32) },
    ])
    const Wrapper = {
      setup() {
        return () => h(AgentConversationPane, {
          threadId,
          messages: messages.value,
          attachments: [],
          run: null,
        })
      },
    }
    mount(Wrapper)
    await flushUi()
    const scroller = document.querySelector(
      '[data-testid="agent-message-scroller"]',
    ) as HTMLElement
    Object.defineProperties(scroller, {
      clientHeight: { configurable: true, value: 400 },
      scrollHeight: { configurable: true, value: 1200 },
      scrollTop: { configurable: true, value: 300, writable: true },
    })
    const scrollTo = vi.fn(({ top }: ScrollToOptions) => {
      scroller.scrollTop = Number(top ?? 0)
    })
    Object.defineProperty(scroller, 'scrollTo', { configurable: true, value: scrollTo })
    scroller.dispatchEvent(new Event('scroll'))
    messages.value = [...messages.value, {
      ...messageFixture('assistant', '第三条'),
      messageId: '3'.repeat(32),
    }]
    await flushUi()

    expect(scroller.scrollTop).toBe(300)
    const returnButton = document.querySelector('[data-testid="return-to-latest"]') as Element
    expect(returnButton).not.toBeNull()
    click(returnButton)
    expect(scrollTo).toHaveBeenCalledWith({ top: 1200, behavior: 'smooth' })
  })

  it('follows the latest content at the bottom and resets on thread change', async () => {
    const messages = ref<readonly AgentMessage[]>([messageFixture('user', '第一条')])
    const activeThreadId = ref(threadId)
    const Wrapper = {
      setup() {
        return () => h(AgentConversationPane, {
          threadId: activeThreadId.value,
          messages: messages.value,
          attachments: [],
          run: null,
        })
      },
    }
    mount(Wrapper)
    await flushUi()
    const scroller = document.querySelector(
      '[data-testid="agent-message-scroller"]',
    ) as HTMLElement
    Object.defineProperties(scroller, {
      clientHeight: { configurable: true, value: 400 },
      scrollHeight: { configurable: true, value: 1200 },
      scrollTop: { configurable: true, value: 800, writable: true },
    })
    const scrollTo = vi.fn(({ top }: ScrollToOptions) => {
      scroller.scrollTop = Number(top ?? 0)
    })
    Object.defineProperty(scroller, 'scrollTo', { configurable: true, value: scrollTo })
    scroller.dispatchEvent(new Event('scroll'))
    messages.value = [...messages.value, messageFixture('assistant', '第二条')]
    await flushUi()
    expect(scrollTo).toHaveBeenCalledWith({ top: 1200, behavior: 'auto' })

    scroller.scrollTop = 100
    scroller.dispatchEvent(new Event('scroll'))
    activeThreadId.value = 'd'.repeat(32)
    await flushUi()
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 1200, behavior: 'auto' })
    expect(document.querySelector('[data-testid="return-to-latest"]')).toBeNull()

    scroller.focus()
    const pageDown = new KeyboardEvent('keydown', {
      key: 'PageDown',
      bubbles: true,
      cancelable: true,
    })
    scroller.dispatchEvent(pageDown)
    expect(pageDown.defaultPrevented).toBe(false)
  })
})

describe('AgentExecutionPanel', () => {
  it('renders ordered public execution detail, decisions and a trusted artifact link', async () => {
    mount(AgentExecutionPanel, {
      run: runFixture('succeeded'),
      attachments: threadFixture().attachments,
      busy: false,
    })
    await waitUntil(
      () => document.querySelector<HTMLAnchorElement>('a[download]')?.href === 'http://127.0.0.1/result.xlsx',
      'artifact link was not resolved',
    )
    const text = document.body.textContent ?? ''
    expect(text).toContain('核对发票与参考表的价格差异')
    expect(text).toContain('packing-list.xlsx')
    expect(text).toContain('Packing List')
    expect(text).toContain('跳过 TC INV')
    expect(text).toContain('替换文件')
    expect(text).toContain('查看识别依据')
    expect(text).toContain('inspect_excel_structure')
    expect(text).toContain('已识别发票工作表')
    expect(text).toContain('校验输入文件')
    expect(text).toContain('计划版本 2')
    expect(text).toContain('发票核对结果.xlsx')
    expect(text).not.toContain('must-not-render')
  })

  it('never offers continuing an interrupted execution', () => {
    mount(AgentExecutionPanel, {
      run: runFixture('interrupted'),
      attachments: [],
      busy: false,
    })
    expect(document.body.textContent).toContain('生成恢复计划')
    expect(document.body.textContent).not.toContain('继续原执行')
  })

  it('confirms only frozen-plan inputs and disables mutation decisions while busy', () => {
    const baseRun = runFixture()
    const plannedRun: AgentTaskRun = {
      ...baseRun,
      plan: baseRun.plan ? { ...baseRun.plan, attachmentIds: ['invoice-id'] } : null,
    }
    mount(AgentExecutionPanel, {
      run: plannedRun,
      attachments: threadFixture().attachments,
      busy: true,
      confirmationReady: true,
    })
    const confirmationText = document.querySelector('.agent-confirmation')?.textContent ?? ''
    expect(confirmationText).toContain('invoice.xlsx')
    expect(confirmationText).not.toContain('packing-list.xlsx')
    const mutationButtons = [...document.querySelectorAll<HTMLButtonElement>('.agent-decision-actions button')]
      .filter((button) => button.textContent === '跳过 TC INV' || button.textContent === '替换文件')
    expect(mutationButtons).toHaveLength(2)
    expect(mutationButtons.every((button) => button.disabled)).toBe(true)
  })
})

describe('AgentThreadHistory', () => {
  it('renders active thread text without HTML injection and emits selection', () => {
    const selected: string[] = []
    mount(AgentThreadHistory, {
      threads: [threadSummaryFixture({ title: '<img src=x onerror=alert(1)>' })],
      activeThreadId: threadId,
      loading: false,
      error: false,
      creating: false,
      switchingThreadId: null,
      onSelect: (value: string) => selected.push(value),
    })

    const active = document.querySelector('[aria-current="true"]') as HTMLElement
    expect(document.querySelector('img')).toBeNull()
    expect(active.textContent).toContain('<img src=x onerror=alert(1)>')
    click(active)
    expect(selected).toEqual([threadId])
  })

  it('keeps loading, error and empty states mutually exclusive with fixed actions', () => {
    mount(AgentThreadHistory, {
      threads: [],
      activeThreadId: null,
      loading: true,
      error: true,
      creating: false,
      switchingThreadId: null,
    })
    expect(document.body.textContent).toContain('正在加载历史对话')
    expect(document.body.textContent).not.toContain('暂时无法加载历史对话')
    expect(document.body.textContent).not.toContain('还没有历史对话')

    mountedApps.forEach((app) => app.unmount())
    mountedApps = []
    document.body.innerHTML = ''
    const retried = vi.fn()
    mount(AgentThreadHistory, {
      threads: [],
      activeThreadId: null,
      loading: false,
      error: true,
      creating: false,
      switchingThreadId: null,
      onRetry: retried,
    })
    expect(document.body.textContent).toContain('暂时无法加载历史对话。')
    click(document.querySelector('[data-testid="retry-history"]') as Element)
    expect(retried).toHaveBeenCalledTimes(1)
  })

  it('creates a new thread and exposes progress without leaking message content', () => {
    const created = vi.fn()
    mount(AgentThreadHistory, {
      threads: [threadSummaryFixture()],
      activeThreadId: null,
      loading: false,
      error: false,
      creating: true,
      switchingThreadId: threadId,
      onCreate: created,
    })
    const createButton = document.querySelector<HTMLButtonElement>('[data-testid="new-thread"]')
    expect(createButton?.disabled).toBe(true)
    expect(document.body.textContent).toContain('正在新建…')
    expect(document.body.textContent).toContain('正在打开…')
    expect(document.body.textContent).not.toContain('消息正文')

    mountedApps.forEach((app) => app.unmount())
    mountedApps = []
    document.body.innerHTML = ''
    mount(AgentThreadHistory, {
      threads: [],
      activeThreadId: null,
      loading: false,
      error: false,
      creating: false,
      switchingThreadId: null,
      onCreate: created,
    })
    expect(document.body.textContent).toContain('还没有历史对话')
    click(document.querySelector('[data-testid="new-thread"]') as Element)
    expect(created).toHaveBeenCalledTimes(1)
  })
})

describe('AgentWorkspaceSidebar', () => {
  it('switches accessible tabs with keyboard and preserves the tab while mounted', async () => {
    const view = ref<WorkspaceView>({
      label: '等待任务',
      tone: 'neutral',
      executionPanelMode: 'sidebar',
      primaryAction: 'none',
    })
    const Wrapper = {
      setup() {
        return () => h(AgentWorkspaceSidebar, { view: view.value }, {
          details: () => h('p', '详情内容'),
          history: () => h('p', '历史内容'),
        })
      },
    }
    mount(Wrapper)
    const detailsTab = document.querySelector(
      '[role="tab"][data-tab="details"]',
    ) as HTMLButtonElement
    const historyTab = document.querySelector(
      '[role="tab"][data-tab="history"]',
    ) as HTMLButtonElement
    expect(detailsTab.getAttribute('aria-selected')).toBe('true')
    click(historyTab)
    await nextTick()
    expect(historyTab.getAttribute('aria-selected')).toBe('true')
    expect(document.body.textContent).toContain('历史内容')
    view.value = { ...view.value, label: '执行中', tone: 'info' }
    await nextTick()
    expect(historyTab.getAttribute('aria-selected')).toBe('true')

    historyTab.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Home',
      bubbles: true,
      cancelable: true,
    }))
    await nextTick()
    expect(detailsTab.getAttribute('aria-selected')).toBe('true')
    detailsTab.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'ArrowLeft',
      bubbles: true,
      cancelable: true,
    }))
    await nextTick()
    expect(historyTab.getAttribute('aria-selected')).toBe('true')
  })

  it('opens and closes the narrow drawer without resetting the selected tab', async () => {
    mount(AgentWorkspaceSidebar, {
      view: {
        label: '等待确认',
        tone: 'warning',
        executionPanelMode: 'drawer-open',
        primaryAction: 'confirm',
      } satisfies WorkspaceView,
    })
    const trigger = document.querySelector('[aria-controls="tos-agent-workspace-sidebar"]') as HTMLElement
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    click(document.querySelector('[data-tab="history"]') as Element)
    click(document.querySelector('[aria-label="关闭 Agent 侧栏"]') as Element)
    await nextTick()
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    click(trigger)
    await nextTick()
    expect(document.querySelector('[data-tab="history"]')?.getAttribute('aria-selected')).toBe('true')
    const aside = document.querySelector('#tos-agent-workspace-sidebar') as HTMLElement
    aside.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await nextTick()
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
  })
})

describe('TosAgentPage lifecycle', () => {
  it('uses server-aware copy after the Agent event stream is connected', async () => {
    mount(TosAgentPage)
    await waitUntil(
      () => document.body.textContent?.includes('服务器事件已连接') === true,
      'server Agent connected status was not shown',
    )

    expect(document.body.textContent).not.toContain('本地事件已连接')
  })

  it('uses server-aware copy while the initial Agent connection is pending', async () => {
    const pendingThread = deferred<AgentThread>()
    apiMocks.createAgentThread.mockImplementationOnce(() => pendingThread.promise)

    mount(TosAgentPage)
    await flushUi()

    expect(document.body.textContent).toContain('正在连接 TOS Agent')
    expect(document.body.textContent).not.toContain('正在连接本地 Agent')
  })

  it('shows a server Agent unavailable status when initialization fails', async () => {
    apiMocks.createAgentThread.mockRejectedValueOnce(
      new Error('TOS Agent 当前不可用，请稍后重试。'),
    )

    mount(TosAgentPage)
    await waitUntil(
      () => document.body.textContent?.includes('服务器 Agent 暂不可用') === true,
      'server Agent unavailable status was not shown',
    )

    expect(document.body.textContent).not.toContain('本地 Agent 暂不可用')
  })

  it('loads history independently and keeps private history failures out of the page error', async () => {
    apiMocks.createAgentThread.mockResolvedValueOnce(threadFixture(null))
    apiMocks.listAgentThreads.mockRejectedValueOnce(new Error('C:\\private\\agent.db Bearer secret'))
    mount(TosAgentPage)
    await waitUntil(() => eventStreamMocks.openAgentEventStream.mock.calls.length === 1, 'SSE did not open')

    click(document.querySelector('[data-tab="history"]') as Element)
    await waitUntil(
      () => document.body.textContent?.includes('暂时无法加载历史对话。') === true,
      'history failure was not rendered',
    )
    expect(document.body.textContent).not.toContain('C:\\private\\agent.db')
    expect(document.body.textContent).not.toContain('Bearer secret')
    expect(document.body.textContent).toContain('等待任务')
  })

  it('keeps the old Thread active until a confirmed history switch succeeds', async () => {
    const targetThreadId = 'd'.repeat(32)
    const targetSnapshot: AgentThread = {
      ...threadFixture(null, [messageFixture('assistant', '目标会话内容')]),
      threadId: targetThreadId,
      title: '目标会话',
    }
    const targetRequest = deferred<AgentThread>()
    const closeOld = vi.fn()
    const closeTarget = vi.fn()
    apiMocks.createAgentThread.mockResolvedValueOnce(threadFixture(null))
    apiMocks.listAgentThreads.mockResolvedValueOnce([
      threadSummaryFixture(),
      threadSummaryFixture({ threadId: targetThreadId, title: '目标会话', latestRunStatus: null }),
    ])
    apiMocks.getAgentThread.mockImplementationOnce(() => targetRequest.promise)
    eventStreamMocks.openAgentEventStream
      .mockResolvedValueOnce(closeOld)
      .mockResolvedValueOnce(closeTarget)
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    mount(TosAgentPage)
    await waitUntil(() => eventStreamMocks.openAgentEventStream.mock.calls.length === 1, 'initial SSE did not open')

    const textarea = document.querySelector('[aria-label="任务目标"]') as HTMLTextAreaElement
    setTextArea(textarea, '尚未发送的草稿')
    click(document.querySelector('[data-tab="history"]') as Element)
    click(document.querySelector(`[data-thread-id="${targetThreadId}"]`) as Element)
    await flushUi()
    expect(apiMocks.getAgentThread).toHaveBeenCalledWith(targetThreadId)
    expect(closeOld).not.toHaveBeenCalled()
    expect(textarea.value).toBe('尚未发送的草稿')

    targetRequest.resolve(targetSnapshot)
    await waitUntil(
      () => window.localStorage.getItem('tos:agent:last-thread-id') === targetThreadId,
      'target Thread was not activated',
    )
    expect(closeOld).toHaveBeenCalledTimes(1)
    expect(eventStreamMocks.openAgentEventStream).toHaveBeenCalledTimes(2)
    expect(textarea.value).toBe('')
    expect(document.body.textContent).toContain('目标会话内容')
    expect(apiMocks.cancelAgentRun).not.toHaveBeenCalled()
  })

  it('retains the old Thread, SSE and unsent composer input when a switch fails', async () => {
    const targetThreadId = 'd'.repeat(32)
    const closeOld = vi.fn()
    apiMocks.createAgentThread.mockResolvedValueOnce(threadFixture(null))
    apiMocks.listAgentThreads.mockResolvedValueOnce([
      threadSummaryFixture(),
      threadSummaryFixture({ threadId: targetThreadId, title: '目标会话', latestRunStatus: null }),
    ])
    apiMocks.getAgentThread.mockRejectedValueOnce(new Error('C:\\private\\switch-token'))
    eventStreamMocks.openAgentEventStream.mockResolvedValueOnce(closeOld)
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    mount(TosAgentPage)
    await waitUntil(() => eventStreamMocks.openAgentEventStream.mock.calls.length === 1, 'initial SSE did not open')

    const textarea = document.querySelector('[aria-label="任务目标"]') as HTMLTextAreaElement
    setTextArea(textarea, '失败后必须保留')
    click(document.querySelector('[data-tab="history"]') as Element)
    click(document.querySelector(`[data-thread-id="${targetThreadId}"]`) as Element)
    await waitUntil(
      () => document.body.textContent?.includes('暂时无法切换历史对话。') === true,
      'safe switch error was not rendered',
    )

    expect(closeOld).not.toHaveBeenCalled()
    expect(textarea.value).toBe('失败后必须保留')
    expect(window.localStorage.getItem('tos:agent:last-thread-id')).toBe(threadId)
    expect(document.body.textContent).not.toContain('C:\\private\\switch-token')
  })

  it('does not request or discard anything when the user rejects a history switch', async () => {
    const targetThreadId = 'd'.repeat(32)
    const closeOld = vi.fn()
    apiMocks.createAgentThread.mockResolvedValueOnce(threadFixture(null))
    apiMocks.listAgentThreads.mockResolvedValueOnce([
      threadSummaryFixture(),
      threadSummaryFixture({ threadId: targetThreadId, title: '目标会话', latestRunStatus: null }),
    ])
    eventStreamMocks.openAgentEventStream.mockResolvedValueOnce(closeOld)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    mount(TosAgentPage)
    await waitUntil(() => eventStreamMocks.openAgentEventStream.mock.calls.length === 1, 'initial SSE did not open')

    const textarea = document.querySelector('[aria-label="任务目标"]') as HTMLTextAreaElement
    setTextArea(textarea, '不要丢弃')
    click(document.querySelector('[data-tab="history"]') as Element)
    click(document.querySelector(`[data-thread-id="${targetThreadId}"]`) as Element)
    await flushUi()

    expect(confirm).toHaveBeenCalledWith('当前有未发送内容，切换后将丢失。确定继续吗？')
    expect(apiMocks.getAgentThread).not.toHaveBeenCalled()
    expect(closeOld).not.toHaveBeenCalled()
    expect(textarea.value).toBe('不要丢弃')
  })

  it('uses last-request-wins for rapid history switches and ignores retained old SSE callbacks', async () => {
    const targetAId = 'd'.repeat(32)
    const targetBId = 'e'.repeat(32)
    const targetARequest = deferred<AgentThread>()
    const targetBRequest = deferred<AgentThread>()
    const handlers: CapturedEventHandlers[] = []
    const closeOld = vi.fn()
    apiMocks.createAgentThread.mockResolvedValueOnce(threadFixture(null))
    apiMocks.listAgentThreads.mockResolvedValueOnce([
      threadSummaryFixture(),
      threadSummaryFixture({ threadId: targetAId, title: '会话 A', latestRunStatus: null }),
      threadSummaryFixture({ threadId: targetBId, title: '会话 B', latestRunStatus: null }),
    ])
    apiMocks.getAgentThread
      .mockImplementationOnce(() => targetARequest.promise)
      .mockImplementationOnce(() => targetBRequest.promise)
    eventStreamMocks.openAgentEventStream.mockImplementation(
      async (_thread: string, _cursor: number, nextHandlers: CapturedEventHandlers) => {
        handlers.push(nextHandlers)
        return handlers.length === 1 ? closeOld : vi.fn()
      },
    )
    mount(TosAgentPage)
    await waitUntil(() => handlers.length === 1, 'initial handlers were not installed')
    click(document.querySelector('[data-tab="history"]') as Element)
    click(document.querySelector(`[data-thread-id="${targetAId}"]`) as Element)
    click(document.querySelector(`[data-thread-id="${targetBId}"]`) as Element)
    targetBRequest.resolve({ ...threadFixture(null), threadId: targetBId, title: '会话 B' })
    await waitUntil(
      () => window.localStorage.getItem('tos:agent:last-thread-id') === targetBId,
      'latest target was not activated',
    )
    targetARequest.resolve({ ...threadFixture(null), threadId: targetAId, title: '会话 A' })
    await flushUi()
    expect(window.localStorage.getItem('tos:agent:last-thread-id')).toBe(targetBId)
    expect(closeOld).toHaveBeenCalledTimes(1)

    const getCount = apiMocks.getAgentThread.mock.calls.length
    handlers[0]?.onError('late-private-error')
    handlers[0]?.onReconnect()
    handlers[0]?.onReconnect()
    handlers[0]?.onEvent({
      eventId: 21,
      threadId,
      runId: null,
      eventType: 'message_appended',
      payload: {},
      createdAt: '2026-08-17T00:00:00Z',
    })
    await flushUi()
    expect(apiMocks.getAgentThread).toHaveBeenCalledTimes(getCount)
    expect(document.body.textContent).not.toContain('late-private-error')
  })

  it('creates a new conversation without an extra GET and activates it safely', async () => {
    const createdThreadId = 'd'.repeat(32)
    const closeOld = vi.fn()
    apiMocks.createAgentThread
      .mockResolvedValueOnce(threadFixture(null))
      .mockResolvedValueOnce({ ...threadFixture(null), threadId: createdThreadId, title: '新对话' })
    eventStreamMocks.openAgentEventStream
      .mockResolvedValueOnce(closeOld)
      .mockResolvedValueOnce(vi.fn())
    mount(TosAgentPage)
    await waitUntil(() => eventStreamMocks.openAgentEventStream.mock.calls.length === 1, 'initial SSE did not open')
    click(document.querySelector('[data-tab="history"]') as Element)
    click(document.querySelector('[data-testid="new-thread"]') as Element)

    await waitUntil(
      () => window.localStorage.getItem('tos:agent:last-thread-id') === createdThreadId,
      'new Thread was not activated',
    )
    expect(apiMocks.createAgentThread).toHaveBeenCalledTimes(2)
    expect(apiMocks.getAgentThread).not.toHaveBeenCalled()
    expect(closeOld).toHaveBeenCalledTimes(1)
    expect(document.body.textContent).toContain('新对话')
  })

  it('keeps the active conversation when creating another one fails', async () => {
    const closeOld = vi.fn()
    apiMocks.createAgentThread
      .mockResolvedValueOnce(threadFixture(null))
      .mockRejectedValueOnce(new Error('C:\\private\\creation-secret'))
    eventStreamMocks.openAgentEventStream.mockResolvedValueOnce(closeOld)
    mount(TosAgentPage)
    await waitUntil(() => eventStreamMocks.openAgentEventStream.mock.calls.length === 1, 'initial SSE did not open')
    click(document.querySelector('[data-tab="history"]') as Element)
    click(document.querySelector('[data-testid="new-thread"]') as Element)

    await waitUntil(
      () => document.body.textContent?.includes('暂时无法新建对话。') === true,
      'safe creation error was not rendered',
    )
    expect(window.localStorage.getItem('tos:agent:last-thread-id')).toBe(threadId)
    expect(closeOld).not.toHaveBeenCalled()
    expect(document.body.textContent).not.toContain('C:\\private\\creation-secret')
  })

  it('accepts files dropped anywhere on the conversation card with stable visual feedback', async () => {
    apiMocks.createAgentThread.mockResolvedValueOnce(threadFixture(null))
    mount(TosAgentPage)
    await waitUntil(() => eventStreamMocks.openAgentEventStream.mock.calls.length === 1, 'SSE did not open')

    const surface = document.querySelector('.tos-agent-workspace__conversation') as Element
    const invoice = new File(['invoice'], 'invoice.xlsx')
    dispatchFileDrag(surface, 'dragenter', [invoice])
    await flushUi()
    expect(document.body.textContent).toContain('松开即可添加文件')

    dispatchFileDrag(surface, 'drop', [invoice])
    await flushUi()
    expect(document.body.textContent).toContain('invoice.xlsx')
    expect(document.body.textContent).not.toContain('松开即可添加文件')
  })

  it('keeps drag feedback stable across children and clears it after leaving the window', async () => {
    apiMocks.createAgentThread.mockResolvedValueOnce(threadFixture(null))
    mount(TosAgentPage)
    await waitUntil(() => eventStreamMocks.openAgentEventStream.mock.calls.length === 1, 'SSE did not open')

    const surface = document.querySelector('.tos-agent-workspace__conversation') as Element
    const child = document.querySelector('[aria-label="任务目标"]') as Element
    dispatchFileDrag(surface, 'dragenter')
    dispatchFileDrag(child, 'dragenter')
    dispatchFileDrag(child, 'dragleave')
    await flushUi()
    expect(document.body.textContent).toContain('松开即可添加文件')

    dispatchFileDrag(surface, 'dragleave')
    await flushUi()
    expect(document.body.textContent).not.toContain('松开即可添加文件')

    dispatchFileDrag(surface, 'dragenter')
    window.dispatchEvent(new Event('blur'))
    await flushUi()
    expect(document.body.textContent).not.toContain('松开即可添加文件')
  })

  it('ignores non-file and busy workspace drops', async () => {
    const accepted = deferred<{ messageId: string; runId: string; status: TaskRunStatus }>()
    apiMocks.createAgentThread.mockResolvedValueOnce(threadFixture(null))
    apiMocks.submitAgentMessage.mockImplementationOnce(() => accepted.promise)
    mount(TosAgentPage)
    await waitUntil(() => eventStreamMocks.openAgentEventStream.mock.calls.length === 1, 'SSE did not open')

    const surface = document.querySelector('.tos-agent-workspace__conversation') as Element
    dispatchFileDrag(surface, 'dragenter', [], ['text/plain'])
    dispatchFileDrag(surface, 'drop', [], ['text/plain'])
    expect(document.body.textContent).not.toContain('松开即可添加文件')

    setTextArea(
      document.querySelector('[aria-label="任务目标"]') as HTMLTextAreaElement,
      '保持提交进行中',
    )
    await flushUi()
    click(document.querySelector('[aria-label="发送消息"]') as Element)
    await waitUntil(() => apiMocks.submitAgentMessage.mock.calls.length === 1, 'submit did not start')
    dispatchFileDrag(surface, 'dragenter', [new File(['busy'], 'busy.xlsx')])
    dispatchFileDrag(surface, 'drop', [new File(['busy'], 'busy.xlsx')])
    await flushUi()
    expect(document.body.textContent).not.toContain('busy.xlsx')
    expect(document.body.textContent).not.toContain('松开即可添加文件')
  })

  it('routes workspace drops through duplicate and twenty-file validation', async () => {
    apiMocks.createAgentThread.mockResolvedValueOnce(threadFixture(null))
    mount(TosAgentPage)
    await waitUntil(() => eventStreamMocks.openAgentEventStream.mock.calls.length === 1, 'SSE did not open')

    const surface = document.querySelector('.tos-agent-workspace__conversation') as Element
    dispatchFileDrag(surface, 'drop', [new File(['one'], 'invoice.xlsx')])
    await flushUi()
    dispatchFileDrag(surface, 'drop', [new File(['two'], 'INVOICE.xlsx')])
    await flushUi()
    expect(document.body.textContent).toContain('文件名不能重复')

    click(document.querySelector('[aria-label="移除 invoice.xlsx"]') as Element)
    dispatchFileDrag(
      surface,
      'drop',
      Array.from({ length: 21 }, (_, index) => new File(['x'], `${index}.xlsx`)),
    )
    await flushUi()
    expect(document.body.textContent).toContain('一次最多添加 20 个文件')
  })

  it('restores a valid Thread, opens SSE, requests a sidecar challenge and closes on unmount', async () => {
    const close = vi.fn()
    const challenge = deferred<{ runId: string; planVersion: number; confirmationToken: string }>()
    let handlers: CapturedEventHandlers | null = null
    apiMocks.requestAgentConfirmationChallenge.mockImplementationOnce(() => challenge.promise)
    eventStreamMocks.openAgentEventStream.mockImplementation(
      async (_thread: string, _cursor: number, nextHandlers: CapturedEventHandlers) => {
        handlers = nextHandlers
        return close
      },
    )
    window.localStorage.setItem('tos:agent:last-thread-id', threadId)
    const app = mount(TosAgentPage)
    await waitUntil(() => eventStreamMocks.openAgentEventStream.mock.calls.length === 1, 'SSE did not open')
    expect(apiMocks.getAgentThread).toHaveBeenCalledWith(threadId)
    expect(apiMocks.createAgentThread).not.toHaveBeenCalled()
    expect(eventStreamMocks.openAgentEventStream).toHaveBeenCalledWith(
      threadId,
      0,
      expect.objectContaining({
        onEvent: expect.any(Function),
        onError: expect.any(Function),
        onReconnect: expect.any(Function),
      }),
    )
    expect(apiMocks.requestAgentConfirmationChallenge).toHaveBeenCalledWith(runId)
    const activeHandlers = handlers as unknown as CapturedEventHandlers
    activeHandlers.onEvent({
      eventId: 8,
      threadId,
      runId,
      eventType: 'confirmation_challenge_issued',
      payload: {},
      createdAt: '2026-08-14T00:00:05Z',
    })
    activeHandlers.onReconnect()
    await flushUi()
    expect(apiMocks.getAgentThread).toHaveBeenCalledTimes(1)
    expect(apiMocks.requestAgentConfirmationChallenge).toHaveBeenCalledTimes(1)
    challenge.resolve({ runId, planVersion: 2, confirmationToken: 'private-challenge' })
    await flushUi()
    expect(document.body.textContent).not.toContain('private-challenge')
    app.unmount()
    mountedApps = mountedApps.filter((candidate) => candidate !== app)
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('creates and persists a Thread when recovery returns not found', async () => {
    const createdId = 'd'.repeat(32)
    apiMocks.getAgentThread.mockRejectedValueOnce(new Error('请求的 Agent 记录或结果不存在。'))
    apiMocks.createAgentThread.mockResolvedValueOnce({ ...threadFixture(null), threadId: createdId })
    window.localStorage.setItem('tos:agent:last-thread-id', threadId)
    mount(TosAgentPage)
    await waitUntil(() => eventStreamMocks.openAgentEventStream.mock.calls.length === 1, 'created SSE did not open')
    expect(apiMocks.createAgentThread).toHaveBeenCalledTimes(1)
    expect(window.localStorage.getItem('tos:agent:last-thread-id')).toBe(createdId)
  })

  it('replaces a pending persisted recovery with a fresh Thread after local input', async () => {
    const persistedRecovery = deferred<AgentThread>()
    const freshThread = { ...threadFixture(null), threadId: 'd'.repeat(32) }
    apiMocks.getAgentThread.mockImplementationOnce(() => persistedRecovery.promise)
    apiMocks.createAgentThread.mockResolvedValueOnce(freshThread)
    window.localStorage.setItem('tos:agent:last-thread-id', threadId)
    mount(TosAgentPage)

    const textarea = document.querySelector<HTMLTextAreaElement>('[aria-label="任务目标"]') as HTMLTextAreaElement
    setTextArea(textarea, '保留这段新草稿')
    await flushUi()
    persistedRecovery.resolve(threadFixture())

    await waitUntil(() => eventStreamMocks.openAgentEventStream.mock.calls.length === 1, 'fresh Thread SSE did not open')
    expect(apiMocks.createAgentThread).toHaveBeenCalledTimes(1)
    expect(eventStreamMocks.openAgentEventStream.mock.calls[0]?.[0]).toBe(freshThread.threadId)
    expect(textarea.value).toBe('保留这段新草稿')
  })

  it('keeps a pending newly-created Thread valid when local input changes', async () => {
    const freshCreation = deferred<AgentThread>()
    const freshThread = { ...threadFixture(null), threadId: 'e'.repeat(32) }
    apiMocks.createAgentThread.mockImplementationOnce(() => freshCreation.promise)
    mount(TosAgentPage)

    const textarea = document.querySelector<HTMLTextAreaElement>('[aria-label="任务目标"]') as HTMLTextAreaElement
    setTextArea(textarea, '创建期间输入的草稿')
    await flushUi()
    freshCreation.resolve(freshThread)

    await waitUntil(() => eventStreamMocks.openAgentEventStream.mock.calls.length === 1, 'new Thread SSE did not open')
    expect(apiMocks.createAgentThread).toHaveBeenCalledTimes(1)
    expect(eventStreamMocks.openAgentEventStream.mock.calls[0]?.[0]).toBe(freshThread.threadId)
    expect(textarea.value).toBe('创建期间输入的草稿')
  })

  it('ignores a stale event refresh after the user changes the draft', async () => {
    const staleRefresh = deferred<AgentThread>()
    interface CapturedEventHandlers {
      onEvent: (event: AgentEvent) => void
      onError: (message: string) => void
      onReconnect: () => void
    }
    let handlers: CapturedEventHandlers | null = null
    eventStreamMocks.openAgentEventStream.mockImplementation(
      async (_thread: string, _cursor: number, nextHandlers: typeof handlers) => {
        handlers = nextHandlers
        return vi.fn()
      },
    )
    apiMocks.getAgentThread
      .mockResolvedValueOnce(threadFixture(null))
      .mockImplementationOnce(() => staleRefresh.promise)
    window.localStorage.setItem('tos:agent:last-thread-id', threadId)
    mount(TosAgentPage)
    await waitUntil(() => handlers !== null, 'event handlers were not installed')
    const activeHandlers = handlers as unknown as CapturedEventHandlers
    activeHandlers.onEvent({
      eventId: 7,
      threadId,
      runId: null,
      eventType: 'message_appended',
      payload: {},
      createdAt: '2026-08-14T00:00:04Z',
    })
    await flushUi()
    setTextArea(document.querySelector<HTMLTextAreaElement>('[aria-label="任务目标"]') as HTMLTextAreaElement, '新的本地草稿')
    staleRefresh.resolve(threadFixture(null, [messageFixture('assistant', '过期响应不应覆盖')]))
    await flushUi()
    expect(document.body.textContent).not.toContain('过期响应不应覆盖')
    expect((document.querySelector('[aria-label="任务目标"]') as HTMLTextAreaElement).value).toBe('新的本地草稿')
  })

  it('keeps submission protected until acceptance, clears the draft, then refreshes', async () => {
    const accepted = deferred<{ messageId: string; runId: string; status: TaskRunStatus }>()
    apiMocks.createAgentThread.mockResolvedValueOnce(threadFixture(null))
    apiMocks.submitAgentMessage.mockImplementation(
      (_thread: string, _content: string, _files: File[], onProgress: (value: number) => void) => {
        onProgress(42)
        return accepted.promise
      },
    )
    mount(TosAgentPage)
    await waitUntil(() => eventStreamMocks.openAgentEventStream.mock.calls.length === 1, 'SSE did not open')
    const textarea = document.querySelector<HTMLTextAreaElement>('[aria-label="任务目标"]') as HTMLTextAreaElement
    setTextArea(textarea, '请核对附件')
    await flushUi()
    click(document.querySelector('[aria-label="发送消息"]') as Element)
    await flushUi()
    expect(document.querySelector('[role="progressbar"]')).toBeNull()
    expect(document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')?.textContent).toContain('发送中…')
    expect(document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')?.disabled).toBe(true)
    expect(textarea.value).toBe('请核对附件')

    accepted.resolve({ messageId, runId, status: 'analyzing' })
    await waitUntil(() => apiMocks.getAgentThread.mock.calls.length === 1, 'accepted message did not refresh')
    expect(textarea.value).toBe('')
  })

  it('replaces the analyzing copy when the accepted run refreshes as failed', async () => {
    const failedRefresh = deferred<AgentThread>()
    apiMocks.createAgentThread.mockResolvedValueOnce(threadFixture(null))
    apiMocks.getAgentThread.mockImplementationOnce(() => failedRefresh.promise)
    mount(TosAgentPage)
    await waitUntil(() => eventStreamMocks.openAgentEventStream.mock.calls.length === 1, 'SSE did not open')

    setTextArea(
      document.querySelector<HTMLTextAreaElement>('[aria-label="任务目标"]') as HTMLTextAreaElement,
      '你能做什么',
    )
    await flushUi()
    click(document.querySelector('[aria-label="发送消息"]') as Element)

    await waitUntil(() => apiMocks.getAgentThread.mock.calls.length === 1, 'accepted message did not refresh')
    expect(document.body.textContent).toContain('请求已接受，Agent 正在分析')
    failedRefresh.resolve(threadFixture(runFixture('failed')))
    await flushUi()
    expect(document.body.textContent).toContain('Agent 分析或执行失败')
    expect(document.body.textContent).not.toContain('请求已接受，Agent 正在分析')
  })

  it('lets an accepted submit converge after an SSE refresh starts during the POST', async () => {
    const accepted = deferred<{ messageId: string; runId: string; status: TaskRunStatus }>()
    let handlers: CapturedEventHandlers | null = null
    apiMocks.createAgentThread.mockResolvedValueOnce(threadFixture(null))
    apiMocks.submitAgentMessage.mockImplementationOnce(() => accepted.promise)
    apiMocks.getAgentThread.mockResolvedValue(threadFixture(null))
    eventStreamMocks.openAgentEventStream.mockImplementation(
      async (_thread: string, _cursor: number, nextHandlers: CapturedEventHandlers) => {
        handlers = nextHandlers
        return vi.fn()
      },
    )
    mount(TosAgentPage)
    await waitUntil(() => handlers !== null, 'event handlers were not installed')
    const textarea = document.querySelector<HTMLTextAreaElement>('[aria-label="任务目标"]') as HTMLTextAreaElement
    setTextArea(textarea, '提交期间收到 SSE')
    await flushUi()
    click(document.querySelector('[aria-label="发送消息"]') as Element)
    await waitUntil(() => apiMocks.submitAgentMessage.mock.calls.length === 1, 'submit did not start')

    ;(handlers as unknown as CapturedEventHandlers).onEvent({
      eventId: 9,
      threadId,
      runId,
      eventType: 'analysis_started',
      payload: {},
      createdAt: '2026-08-14T00:00:06Z',
    })
    await waitUntil(() => apiMocks.getAgentThread.mock.calls.length === 1, 'SSE refresh did not start')
    accepted.resolve({ messageId, runId, status: 'analyzing' })

    await waitUntil(() => textarea.value === '', 'accepted submit did not clear the draft')
    expect(apiMocks.getAgentThread.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('refreshes an awaiting snapshot and obtains a new challenge after confirm fails', async () => {
    apiMocks.createAgentThread.mockResolvedValueOnce(threadFixture())
    apiMocks.confirmAgentRun.mockRejectedValueOnce(new Error('当前状态或确认信息已失效。'))
    apiMocks.getAgentThread.mockResolvedValueOnce(threadFixture())
    mount(TosAgentPage)
    await waitUntil(
      () => document.querySelector<HTMLButtonElement>('[aria-label="确认执行冻结计划"]')?.disabled === false,
      'initial confirmation did not become ready',
    )
    click(document.querySelector('[aria-label="确认执行冻结计划"]') as Element)

    await waitUntil(
      () => apiMocks.requestAgentConfirmationChallenge.mock.calls.length === 2,
      'a replacement challenge was not requested',
    )
    await waitUntil(
      () => document.querySelector<HTMLButtonElement>('[aria-label="确认执行冻结计划"]')?.disabled === false,
      'replacement confirmation did not become ready',
    )
    expect(document.body.textContent).toContain('当前状态或确认信息已失效。')
  })

  it('refreshes and restores one confirmation challenge after cancel fails', async () => {
    let handlers: CapturedEventHandlers | null = null
    eventStreamMocks.openAgentEventStream.mockImplementation(
      async (_thread: string, _cursor: number, nextHandlers: CapturedEventHandlers) => {
        handlers = nextHandlers
        return vi.fn()
      },
    )
    apiMocks.createAgentThread.mockResolvedValueOnce(threadFixture())
    apiMocks.cancelAgentRun.mockRejectedValueOnce(new Error('取消任务失败。'))
    apiMocks.getAgentThread.mockResolvedValueOnce(threadFixture())
    mount(TosAgentPage)
    await waitUntil(
      () => document.querySelector<HTMLButtonElement>('[aria-label="确认执行冻结计划"]')?.disabled === false,
      'initial confirmation did not become ready',
    )

    click(document.querySelector('[aria-label="取消当前 Agent 任务"]') as Element)

    await waitUntil(() => apiMocks.getAgentThread.mock.calls.length === 1, 'cancel failure did not refresh')
    await waitUntil(
      () => apiMocks.requestAgentConfirmationChallenge.mock.calls.length === 2,
      'cancel failure did not request a replacement challenge',
    )
    await waitUntil(
      () => document.querySelector<HTMLButtonElement>('[aria-label="确认执行冻结计划"]')?.disabled === false,
      'replacement confirmation did not become ready',
    )
    expect(document.body.textContent).toContain('取消任务失败。')

    ;(handlers as unknown as CapturedEventHandlers).onEvent({
      eventId: 11,
      threadId,
      runId,
      eventType: 'confirmation_challenge_issued',
      payload: {},
      createdAt: '2026-08-14T00:00:08Z',
    })
    await flushUi()
    expect(apiMocks.getAgentThread).toHaveBeenCalledTimes(1)
    expect(apiMocks.requestAgentConfirmationChallenge).toHaveBeenCalledTimes(2)
  })

  it('preserves the draft and files while restoring confirmation after submit fails', async () => {
    apiMocks.createAgentThread.mockResolvedValueOnce(threadFixture())
    apiMocks.submitAgentMessage.mockRejectedValueOnce(new Error('提交任务失败。'))
    apiMocks.getAgentThread.mockResolvedValueOnce(threadFixture())
    mount(TosAgentPage)
    await waitUntil(
      () => document.querySelector<HTMLButtonElement>('[aria-label="确认执行冻结计划"]')?.disabled === false,
      'initial confirmation did not become ready',
    )
    const textarea = document.querySelector<HTMLTextAreaElement>('[aria-label="任务目标"]') as HTMLTextAreaElement
    setTextArea(textarea, '保留这次提交内容')
    dropFiles(
      document.querySelector('[data-testid="agent-dropzone"]') as Element,
      [new File(['retry'], 'retry.pdf')],
    )
    await flushUi()

    click(document.querySelector('[aria-label="发送消息"]') as Element)

    await waitUntil(() => apiMocks.getAgentThread.mock.calls.length === 1, 'submit failure did not refresh')
    await waitUntil(
      () => apiMocks.requestAgentConfirmationChallenge.mock.calls.length === 2,
      'submit failure did not request a replacement challenge',
    )
    expect(textarea.value).toBe('保留这次提交内容')
    expect(document.body.textContent).toContain('retry.pdf')
    expect(document.body.textContent).toContain('提交任务失败。')
  })

  it('does not request a replacement challenge when submit failure refreshes a changed status', async () => {
    apiMocks.createAgentThread.mockResolvedValueOnce(threadFixture())
    apiMocks.submitAgentMessage.mockRejectedValueOnce(new Error('提交任务失败。'))
    apiMocks.getAgentThread.mockResolvedValueOnce(threadFixture(runFixture('cancelled')))
    mount(TosAgentPage)
    await waitUntil(
      () => document.querySelector<HTMLButtonElement>('[aria-label="确认执行冻结计划"]')?.disabled === false,
      'initial confirmation did not become ready',
    )
    const textarea = document.querySelector<HTMLTextAreaElement>('[aria-label="任务目标"]') as HTMLTextAreaElement
    setTextArea(textarea, '状态变化时不要补领')
    await flushUi()

    click(document.querySelector('[aria-label="发送消息"]') as Element)

    await waitUntil(() => apiMocks.getAgentThread.mock.calls.length === 1, 'submit failure did not refresh')
    await flushUi()
    expect(apiMocks.requestAgentConfirmationChallenge).toHaveBeenCalledTimes(1)
    expect(textarea.value).toBe('状态变化时不要补领')
    expect(document.body.textContent).toContain('提交任务失败。')
  })

  it('does not submit a decision message while confirm is in flight', async () => {
    const confirmation = deferred<{ messageId: string; runId: string; status: TaskRunStatus }>()
    apiMocks.createAgentThread.mockResolvedValueOnce(threadFixture())
    apiMocks.confirmAgentRun.mockImplementationOnce(() => confirmation.promise)
    mount(TosAgentPage)
    await waitUntil(
      () => document.querySelector<HTMLButtonElement>('[aria-label="确认执行冻结计划"]')?.disabled === false,
      'confirmation did not become ready',
    )
    click(document.querySelector('[aria-label="确认执行冻结计划"]') as Element)
    await waitUntil(() => apiMocks.confirmAgentRun.mock.calls.length === 1, 'confirm did not start')
    const skipButton = [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent === '跳过 TC INV')
    expect(skipButton).toBeDefined()
    click(skipButton as HTMLButtonElement)
    await flushUi()
    expect(apiMocks.submitAgentMessage).not.toHaveBeenCalled()
  })

  it('ignores every retained SSE callback after unmount', async () => {
    let handlers: CapturedEventHandlers | null = null
    eventStreamMocks.openAgentEventStream.mockImplementation(
      async (_thread: string, _cursor: number, nextHandlers: CapturedEventHandlers) => {
        handlers = nextHandlers
        return vi.fn()
      },
    )
    window.localStorage.setItem('tos:agent:last-thread-id', threadId)
    const app = mount(TosAgentPage)
    await waitUntil(() => handlers !== null, 'event handlers were not installed')
    const getCountBeforeUnmount = apiMocks.getAgentThread.mock.calls.length
    app.unmount()
    mountedApps = mountedApps.filter((candidate) => candidate !== app)

    const retainedHandlers = handlers as unknown as CapturedEventHandlers
    retainedHandlers.onReconnect()
    retainedHandlers.onReconnect()
    retainedHandlers.onError('late-error')
    retainedHandlers.onEvent({
      eventId: 10,
      threadId,
      runId,
      eventType: 'message_appended',
      payload: {},
      createdAt: '2026-08-14T00:00:07Z',
    })
    await flushUi()
    expect(apiMocks.getAgentThread).toHaveBeenCalledTimes(getCountBeforeUnmount)
  })

  it('lets confirmAgentRun consume the private credential once under a double click', async () => {
    const challenge = deferred<{ runId: string; planVersion: number; confirmationToken: string }>()
    const run = runFixture()
    const postedConfirmations: Array<{ planVersion: number; confirmationToken: string }> = []
    apiMocks.createAgentThread.mockResolvedValueOnce(threadFixture(run))
    apiMocks.requestAgentConfirmationChallenge.mockImplementationOnce(() => challenge.promise)
    apiMocks.confirmAgentRun.mockImplementationOnce(async (confirmedRun: AgentTaskRun) => {
      const credential = consumeConfirmation(confirmedRun)
      if (!credential) throw new Error('当前状态或确认信息已失效。')
      postedConfirmations.push({
        planVersion: credential.planVersion,
        confirmationToken: credential.confirmationToken,
      })
      return { messageId, runId, status: 'running' }
    })
    mount(TosAgentPage)
    await waitUntil(() => apiMocks.requestAgentConfirmationChallenge.mock.calls.length === 1, 'challenge was not requested')
    const confirmButton = document.querySelector<HTMLButtonElement>('[aria-label="确认执行冻结计划"]') as HTMLButtonElement
    expect(confirmButton.disabled).toBe(true)
    challenge.resolve({ runId, planVersion: 2, confirmationToken: 'private-challenge' })
    await waitUntil(() => !confirmButton.disabled, 'confirmation did not become ready')
    click(confirmButton)
    click(confirmButton)
    await waitUntil(() => postedConfirmations.length === 1, 'confirm request did not consume the credential')
    await waitUntil(() => apiMocks.getAgentThread.mock.calls.length === 1, 'confirmed Run did not refresh')
    expect(apiMocks.confirmAgentRun).toHaveBeenCalledTimes(1)
    expect(apiMocks.confirmAgentRun).toHaveBeenCalledWith(run)
    expect(apiMocks.confirmAgentRun.mock.calls[0]).toHaveLength(1)
    expect(postedConfirmations).toEqual([{ planVersion: 2, confirmationToken: 'private-challenge' }])
    expect(apiMocks.requestAgentConfirmationChallenge).toHaveBeenCalledTimes(1)
    expect(document.body.innerHTML).not.toContain('private-challenge')
  })

  it('clears a ready confirmation when the run is cancelled', async () => {
    const run = runFixture()
    apiMocks.createAgentThread.mockResolvedValueOnce(threadFixture(run))
    mount(TosAgentPage)
    await waitUntil(
      () => document.querySelector<HTMLButtonElement>('[aria-label="取消当前 Agent 任务"]')?.disabled === false,
      'cancellation did not become ready',
    )

    click(document.querySelector('[aria-label="取消当前 Agent 任务"]') as Element)

    expect(consumeConfirmation(run)).toBeNull()
  })

  it('clears a ready confirmation when the user changes the draft', async () => {
    const run = runFixture()
    apiMocks.createAgentThread.mockResolvedValueOnce(threadFixture(run))
    mount(TosAgentPage)
    await waitUntil(
      () => document.querySelector<HTMLButtonElement>('[aria-label="确认执行冻结计划"]')?.disabled === false,
      'confirmation did not become ready',
    )

    setTextArea(document.querySelector<HTMLTextAreaElement>('[aria-label="任务目标"]') as HTMLTextAreaElement, '修改任务')

    expect(consumeConfirmation(run)).toBeNull()
  })
})
