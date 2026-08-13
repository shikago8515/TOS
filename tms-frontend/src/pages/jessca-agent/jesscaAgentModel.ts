import { readErrorMessage } from '../../shared/api/backendClient'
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
  confirmationToken: string
  confirmationPlanVersion: number | null
}

export interface JesscaAgentConfirmableRun extends JesscaAgentRun {
  confirmationToken?: string
  confirmationPlanVersion?: number | null
}

const agentRunIdPattern = /^[a-f0-9]{32}$/
const terminalStatuses: ReadonlySet<AgentRunStatus> = new Set([
  'succeeded',
  'failed',
  'cancelled',
])

export function createInitialJesscaAgentPageState(): JesscaAgentPageState {
  return {
    status: 'idle',
    run: null,
    isSubmitting: false,
    errorMessage: '',
    confirmationToken: '',
    confirmationPlanVersion: null,
  }
}

export function canGeneratePlan(state: JesscaAgentPageState): boolean {
  if (!state.run || state.isSubmitting) {
    return false
  }
  return state.run.status === 'draft'
    || state.run.status === 'blocked'
    || state.run.status === 'awaiting_confirmation'
}

export function createJesscaAgentConfirmableRun(
  run: JesscaAgentRun,
  confirmationToken: string,
  confirmationPlanVersion: number | null,
): JesscaAgentConfirmableRun {
  return {
    ...run,
    confirmationToken,
    confirmationPlanVersion,
  }
}

export function canConfirmRun(run: JesscaAgentConfirmableRun): boolean {
  return run.status === 'awaiting_confirmation'
    && run.planVersion > 0
    && (run.confirmationPlanVersion ?? run.planVersion) === run.planVersion
    && Boolean(run.confirmationToken?.trim())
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
  const responseToken = response.confirmationToken?.trim() ?? ''
  const token = response.run.status === 'awaiting_confirmation'
    && response.run.planVersion === response.planVersion
    && Boolean(responseToken)
    ? responseToken
    : ''
  const planVersion = token ? response.planVersion : null

  return {
    ...state,
    status: response.run.status,
    run: response.run,
    isSubmitting: false,
    errorMessage: '',
    confirmationToken: token,
    confirmationPlanVersion: planVersion,
  }
}

export function beginJesscaAgentConfirmation(
  state: JesscaAgentPageState,
): JesscaAgentPageState {
  return {
    ...state,
    isSubmitting: true,
    errorMessage: '',
    confirmationToken: '',
    confirmationPlanVersion: null,
  }
}

export function applyJesscaAgentRun(
  state: JesscaAgentPageState,
  run: JesscaAgentRun,
): JesscaAgentPageState {
  const keepsConfirmation = run.status === 'awaiting_confirmation'
    && state.confirmationPlanVersion === run.planVersion
    && Boolean(state.confirmationToken.trim())
  return {
    ...state,
    status: run.status,
    run,
    isSubmitting: false,
    confirmationToken: keepsConfirmation ? state.confirmationToken : '',
    confirmationPlanVersion: keepsConfirmation ? state.confirmationPlanVersion : null,
  }
}

export function buildAgentStatusMessage(run: JesscaAgentRun | null): string {
  if (!run) {
    return '请先上传文件并创建本地 Agent 任务。'
  }
  if (run.status === 'draft') {
    return '文件已上传，可以生成执行计划。'
  }
  if (run.status === 'planning') {
    return '正在检查输入文件并生成计划。'
  }
  if (run.status === 'awaiting_confirmation') {
    return '计划已生成。页面刷新后不会恢复确认凭据，请重新生成计划后再确认执行。'
  }
  if (run.status === 'blocked') {
    const missing = run.plan?.missingInputs ?? run.inspection?.missingInputs ?? []
    if (missing.includes('reference')) {
      return '计划被阻止：缺少参考表，请补充后重新生成计划。'
    }
    if (missing.includes('invoice')) {
      return '计划被阻止：缺少发票文件，请补充后重新生成计划。'
    }
    return '计划被阻止，请根据输入文件检查结果补充材料后重试。'
  }
  if (run.status === 'running') {
    return '正在执行 Jessca 发票核对，请勿重复提交。'
  }
  if (run.status === 'succeeded') {
    return '处理完成，可以下载结果文件。'
  }
  if (run.status === 'cancelled') {
    return '任务已取消。'
  }
  return run.publicError?.trim() || '任务执行失败，请创建新任务后重试。'
}

export function normalizeJesscaAgentError(error: unknown): string {
  return readErrorMessage(error, 'Jessca Agent 请求失败，请稍后重试。').trim()
    || 'Jessca Agent 请求失败，请稍后重试。'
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
