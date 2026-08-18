import type {
  AgentTaskRun,
  AgentThread,
  AgentThreadSummary,
  TaskRunStatus,
} from './tosAgentModel'

const persistedThreadKey = 'tos:agent:last-thread-id'
const threadIdPattern = /^[a-f0-9]{32}$/
const allowedFilePattern = /\.(?:xls|xlsx|xlsm|pdf)$/i
const busyStatuses: ReadonlySet<TaskRunStatus> = new Set(['collecting', 'analyzing', 'running'])

export interface RequestCoordinator {
  beginRecovery: () => number
  beginRefresh: () => number
  invalidateForUserInput: () => void
  accept: (epoch: number) => boolean
  dispose: () => void
}

export type WorkspaceTone = 'neutral' | 'info' | 'warning' | 'success' | 'danger'
export type ExecutionPanelMode = 'sidebar' | 'drawer-open' | 'drawer-closed'
export type WorkspacePrimaryAction =
  | 'none'
  | 'cancel'
  | 'add-input'
  | 'confirm'
  | 'download'
  | 'revise'
  | 'replan'

export interface WorkspaceView {
  readonly label: string
  readonly tone: WorkspaceTone
  readonly executionPanelMode: ExecutionPanelMode
  readonly primaryAction: WorkspacePrimaryAction
}

interface StatusViewDefinition {
  readonly label: string
  readonly tone: WorkspaceTone
  readonly primaryAction: WorkspacePrimaryAction
}

const statusViews: Readonly<Record<TaskRunStatus, StatusViewDefinition>> = {
  collecting: { label: '收集材料', tone: 'info', primaryAction: 'cancel' },
  analyzing: { label: '分析中', tone: 'info', primaryAction: 'cancel' },
  needs_input: { label: '需要补充信息', tone: 'warning', primaryAction: 'add-input' },
  awaiting_confirmation: { label: '等待确认', tone: 'warning', primaryAction: 'confirm' },
  running: { label: '执行中', tone: 'info', primaryAction: 'cancel' },
  succeeded: { label: '已完成', tone: 'success', primaryAction: 'download' },
  failed: { label: '执行失败', tone: 'danger', primaryAction: 'revise' },
  interrupted: { label: '执行已中断', tone: 'warning', primaryAction: 'replan' },
  cancelled: { label: '已取消', tone: 'neutral', primaryAction: 'replan' },
}

const threadStatusLabels: Readonly<Record<TaskRunStatus, string>> = {
  collecting: '收集材料',
  analyzing: '分析中',
  needs_input: '待补充',
  awaiting_confirmation: '待确认',
  running: '执行中',
  succeeded: '已完成',
  failed: '失败',
  interrupted: '已中断',
  cancelled: '已取消',
}

const threadUpdatedAtFormatter = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

export function createRequestCoordinator(): RequestCoordinator {
  let currentEpoch = 0
  let disposed = false

  const begin = (): number => {
    currentEpoch += 1
    return currentEpoch
  }

  return {
    beginRecovery: begin,
    beginRefresh: begin,
    invalidateForUserInput: () => { currentEpoch += 1 },
    accept: (epoch) => !disposed && epoch === currentEpoch,
    dispose: () => {
      disposed = true
      currentEpoch += 1
    },
  }
}

export function loadPersistedThreadId(storage: Storage): string | null {
  const value = storage.getItem(persistedThreadKey)
  if (value && threadIdPattern.test(value)) return value
  if (value !== null) storage.removeItem(persistedThreadKey)
  return null
}

export function savePersistedThreadId(storage: Storage, threadId: string | null): void {
  if (threadId && threadIdPattern.test(threadId)) {
    storage.setItem(persistedThreadKey, threadId)
    return
  }
  storage.removeItem(persistedThreadKey)
}

export function validateComposerFiles(files: readonly File[]): string | null {
  if (files.length > 20) return '一次最多添加 20 个文件。'
  const names = new Set<string>()
  for (const file of files) {
    const basename = fileBasename(file.name)
    if (!allowedFilePattern.test(basename)) {
      return '仅支持 .xls、.xlsx、.xlsm 和 .pdf 文件。'
    }
    const normalizedName = basename.toLowerCase()
    if (names.has(normalizedName)) return '文件名不能重复，请移除重复文件后重试。'
    names.add(normalizedName)
  }
  return null
}

export function hasUnsavedComposerInput(
  draft: string,
  files: readonly File[],
): boolean {
  return draft.trim().length > 0 || files.length > 0
}

export function upsertThreadSummary(
  summaries: readonly AgentThreadSummary[],
  thread: AgentThread,
): readonly AgentThreadSummary[] {
  const currentRun = thread.runs.at(-1)
  const next = summaries
    .filter((item) => item.threadId !== thread.threadId)
    .map((item) => Object.freeze({ ...item }))
  const current = Object.freeze({
    threadId: thread.threadId,
    title: thread.title,
    updatedAt: thread.updatedAt,
    latestRunStatus: currentRun?.status ?? null,
  })
  return Object.freeze(
    [current, ...next]
      .sort(compareSummaryByUpdatedAtThenId)
      .slice(0, 50),
  )
}

export function threadStatusLabel(status: TaskRunStatus | null): string {
  return status === null ? '暂无任务' : threadStatusLabels[status]
}

export function formatThreadUpdatedAt(value: string): string {
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return '时间未知'
  const parts = new Map(
    threadUpdatedAtFormatter
      .formatToParts(new Date(timestamp))
      .map((part) => [part.type, part.value]),
  )
  const month = parts.get('month')
  const day = parts.get('day')
  const hour = parts.get('hour')
  const minute = parts.get('minute')
  if (!month || !day || !hour || !minute) return '时间未知'
  return `${month}月${day}日 ${hour}:${minute}`
}

function compareSummaryByUpdatedAtThenId(
  left: AgentThreadSummary,
  right: AgentThreadSummary,
): number {
  const leftTime = Date.parse(left.updatedAt)
  const rightTime = Date.parse(right.updatedAt)
  if (Number.isFinite(leftTime) && Number.isFinite(rightTime) && leftTime !== rightTime) {
    return rightTime - leftTime
  }
  return left.threadId.localeCompare(right.threadId)
}

export function isRunBusy(status: TaskRunStatus): boolean {
  return busyStatuses.has(status)
}

export function canSubmitMessage(
  content: string,
  files: readonly File[],
  run: AgentTaskRun | null,
  submitting: boolean,
): boolean {
  return Boolean(content.trim())
    && !submitting
    && !(run && isRunBusy(run.status))
    && validateComposerFiles(files) === null
}

export function deriveWorkspaceView(
  run: AgentTaskRun | null,
  viewportWidth: number,
): WorkspaceView {
  const definition: StatusViewDefinition = run
    ? statusViews[run.status]
    : { label: '等待任务', tone: 'neutral', primaryAction: 'none' }
  const isNarrow = viewportWidth < 1024
  return {
    ...definition,
    executionPanelMode: isNarrow
      ? run?.status === 'awaiting_confirmation' ? 'drawer-open' : 'drawer-closed'
      : 'sidebar',
  }
}

export function fileBasename(name: string): string {
  return name.split(/[\\/]/).at(-1) ?? name
}
