import type {
  AgentRunStatus,
  JesscaAgentPlanResponse,
  JesscaAgentRun,
} from './jesscaAgentApi'

export const jesscaAgentPersistedRunIdKey = 'tos:jessca-agent:last-run-id'

export type JesscaAgentPageStatus = 'idle' | 'uploading' | AgentRunStatus

export interface JesscaAgentPageState {
  status: JesscaAgentPageStatus
  run: JesscaAgentRun | null
  isSubmitting: boolean
  errorMessage: string
}

export interface ConfirmationCredential {
  planVersion: number
  confirmationToken: string
}

export interface JesscaAgentConfirmationAttempt {
  state: JesscaAgentPageState
  credential: ConfirmationCredential
}

const agentRunIdPattern = /^[a-f0-9]{32}$/
const publicAgentErrorPattern = /^[\p{Script=Han}\p{L}\p{N}\s，。！？、：；（）()-]{1,200}$/u
const defaultAgentRequestError = '请求失败，请稍后重试。'
const publicBackendErrors = new Set([
  '运行记录不存在。',
  'Jessca Agent 当前不可用，请稍后重试。',
  '请求参数无效。',
  '运行状态或确认信息已过期。',
  'Jessca Agent 本地服务暂时不可用，请稍后重试。',
  '本地执行失败，请创建新任务重试。',
  '本地模型服务不可用，请稍后重试。',
  '输入文件无效，请创建新任务后重新上传。',
  '上次本地执行被中断，请创建新任务重试。',
])
const terminalStatuses: ReadonlySet<AgentRunStatus> = new Set([
  'succeeded',
  'failed',
  'cancelled',
])
const confirmationCredentials = new WeakMap<JesscaAgentPageState, ConfirmationCredential>()

export function createInitialJesscaAgentPageState(): JesscaAgentPageState {
  return { status: 'idle', run: null, isSubmitting: false, errorMessage: '' }
}

export function canGeneratePlan(state: JesscaAgentPageState): boolean {
  if (!state.run || state.isSubmitting) return false
  return state.run.status === 'draft'
    || state.run.status === 'blocked'
    || state.run.status === 'awaiting_confirmation'
}

export function canConfirmRun(state: JesscaAgentPageState): boolean {
  const run = state.run
  const credential = confirmationCredentials.get(state)
  return !state.isSubmitting
    && run?.status === 'awaiting_confirmation'
    && run.planVersion > 0
    && credential?.planVersion === run.planVersion
    && Boolean(credential.confirmationToken.trim())
}

/**
 * 规划请求失败后不能复用旧的确认凭据，即使随后恢复到相同版本的 Run。
 */
export function clearJesscaAgentConfirmation(state: JesscaAgentPageState): void {
  confirmationCredentials.delete(state)
}

export function canCancelRun(run: JesscaAgentRun): boolean {
  return run.status === 'draft'
    || run.status === 'planning'
    || run.status === 'awaiting_confirmation'
    || run.status === 'blocked'
}

export function isTerminalAgentRunStatus(status: AgentRunStatus): boolean {
  return terminalStatuses.has(status)
}

export function shouldPollJesscaAgentRun(run: JesscaAgentRun | null): boolean {
  return run?.status === 'planning' || run?.status === 'running'
}

export function applyJesscaAgentPlan(
  state: JesscaAgentPageState,
  response: JesscaAgentPlanResponse,
): JesscaAgentPageState {
  confirmationCredentials.delete(state)
  const nextState = stateWithRun(state, response.run)
  const token = response.confirmationToken?.trim() ?? ''
  if (
    response.run.status === 'awaiting_confirmation'
    && response.run.planVersion === response.planVersion
    && token
  ) {
    confirmationCredentials.set(nextState, { planVersion: response.planVersion, confirmationToken: token })
  }
  return nextState
}

export function beginJesscaAgentConfirmation(
  state: JesscaAgentPageState,
): JesscaAgentConfirmationAttempt | null {
  const credential = confirmationCredentials.get(state)
  if (!canConfirmRun(state) || !credential) return null
  confirmationCredentials.delete(state)
  const nextState: JesscaAgentPageState = {
    ...state,
    isSubmitting: true,
    errorMessage: '',
  }
  return { state: nextState, credential }
}

export function applyJesscaAgentRun(
  state: JesscaAgentPageState,
  run: JesscaAgentRun,
): JesscaAgentPageState {
  const priorCredential = confirmationCredentials.get(state)
  confirmationCredentials.delete(state)
  const nextState = stateWithRun(state, run)
  if (
    run.status === 'awaiting_confirmation'
    && state.run?.runId === run.runId
    && priorCredential?.planVersion === run.planVersion
    && priorCredential.confirmationToken.trim()
  ) {
    confirmationCredentials.set(nextState, priorCredential)
  }
  return nextState
}

export function buildAgentStatusMessage(stateOrRun: JesscaAgentPageState | JesscaAgentRun | null): string {
  let state: JesscaAgentPageState | null = null
  let run: JesscaAgentRun | null = null
  if (isPageState(stateOrRun)) {
    state = stateOrRun
    run = stateOrRun.run
  } else {
    run = stateOrRun
  }
  if (!run) return '请先上传文件并创建本地 Agent 任务。'
  if (run.status === 'draft') return '文件已上传，可以生成执行计划。'
  if (run.status === 'planning') return '正在检查输入文件并生成计划。'
  if (run.status === 'awaiting_confirmation') {
    return state && canConfirmRun(state)
      ? '计划已生成，可以确认执行。'
      : '计划已生成。页面刷新后不会恢复确认凭据，请重新生成计划后再确认执行。'
  }
  if (run.status === 'blocked') {
    const missing = run.plan?.missingInputs ?? run.inspection?.missingInputs ?? []
    if (missing.includes('reference')) return '计划被阻止：缺少参考表，请补充后重新生成计划。'
    if (missing.includes('invoice')) return '计划被阻止：缺少发票文件，请补充后重新生成计划。'
    return '计划被阻止，请根据输入文件检查结果补充材料后重试。'
  }
  if (run.status === 'running') return '正在执行 Jessca 发票核对，请勿重复提交。'
  if (run.status === 'succeeded') return '处理完成，可以下载结果文件。'
  if (run.status === 'cancelled') return '任务已取消。'
  return run.publicError?.trim() || '任务执行失败，请创建新任务后重试。'
}

export function normalizeJesscaAgentError(error: unknown): string {
  const message = readPublicAgentError(error)
  return message ?? defaultAgentRequestError
}

export function loadPersistedRunId(storage: Storage): string | null {
  const runId = storage.getItem(jesscaAgentPersistedRunIdKey)?.trim() || ''
  return agentRunIdPattern.test(runId) ? runId : null
}

export function savePersistedRunId(storage: Storage, runId: string | null): void {
  if (runId && agentRunIdPattern.test(runId)) {
    storage.setItem(jesscaAgentPersistedRunIdKey, runId)
    return
  }
  storage.removeItem(jesscaAgentPersistedRunIdKey)
}

function stateWithRun(state: JesscaAgentPageState, run: JesscaAgentRun): JesscaAgentPageState {
  return {
    ...state,
    status: run.status,
    run,
    isSubmitting: false,
    errorMessage: '',
  }
}

function isPageState(value: JesscaAgentPageState | JesscaAgentRun | null): value is JesscaAgentPageState {
  return value !== null && 'isSubmitting' in value
}

function readPublicAgentError(error: unknown): string | null {
  if (!(error instanceof Error)) return null
  const normalized = error.message.replace(/\p{Cc}/gu, ' ').trim()
  return publicAgentErrorPattern.test(normalized) && publicBackendErrors.has(normalized)
    ? normalized
    : null
}
