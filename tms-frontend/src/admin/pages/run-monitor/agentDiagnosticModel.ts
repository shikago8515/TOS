import { globalToolLabel } from './globalRunAssistantModel'
import type { GlobalRunAssistantToolTrace } from './runMonitorTypes'

export type AgentToolEventState = 'running' | 'ok' | 'warning' | 'error' | 'stopped' | 'blocked' | 'unknown'
export type AgentModelExecutionState = 'running' | 'succeeded' | 'failed' | 'unavailable'

export interface AgentModelExecution {
  provider: string
  model: string
  status: AgentModelExecutionState
  durationMs: number | null
  promptTokens: number | null
  completionTokens: number | null
  totalTokens: number | null
  reason: string
}

export interface AgentToolEventDetail {
  key: string
  label: string
  value: string
  monospace: boolean
}

export interface AgentToolEvent {
  id: string
  tool: string
  label: string
  state: AgentToolEventState
  stateLabel: string
  summary: string
  details: AgentToolEventDetail[]
}

const stateLabels: Record<AgentToolEventState, string> = {
  running: '正在执行',
  ok: '已完成',
  warning: '需要关注',
  error: '执行失败',
  stopped: '已停止',
  blocked: '等待条件',
  unknown: '状态未知',
}

const detailLabels: Record<string, string> = {
  requestId: '请求编号',
  component: '日志组件',
  canonicalRunKey: '运行标识',
  provider: '分析器',
  reason: '状态原因',
  count: '匹配记录',
  failureRuns: '需关注记录',
  callId: '工具调用',
  subjectUserId: '用户账号',
  resultCount: '返回记录',
  logScope: '日志范围',
  returnedBytes: '返回大小',
  hasMore: '仍有更多',
}

const reasonLabels: Record<string, string> = {
  subject_required: '请先选择一个用户',
  helper_session_not_registered: '当前账号没有唯一在线的已绑定小助手',
  helper_session_ambiguous: '当前账号存在多个在线小助手，已阻止串读日志',
  helper_runtime_source_not_registered: '小助手尚未注册 runtime 日志源',
  helper_binding_session_scope_missing: '小助手缺少可信绑定会话范围',
  helper_binding_session_start_invalid: '小助手绑定会话起始时间无效',
  helper_session_workspace_scope_mismatch: '当前工作区与小助手注册范围不一致',
  binding_session_outside_time_range: '所选时间不在当前绑定会话范围内',
  run_not_found: '对应运行已不存在',
}

export function buildAgentToolEvents(traces: GlobalRunAssistantToolTrace[]): AgentToolEvent[] {
  return traces.map((trace, index) => {
    const state = normalizeAgentToolState(trace.status)
    const reason = readableReason(trace.reason || '')
    const details = collectDetails(trace)
    return {
      id: `${trace.tool}:${trace.requestId || trace.canonicalRunKey || index}`,
      tool: trace.tool,
      label: globalToolLabel(trace),
      state,
      stateLabel: stateLabels[state],
      summary: trace.failureRuns !== null && trace.failureRuns !== undefined
        ? `${trace.failureRuns} 次需关注`
        : trace.count !== null && trace.count !== undefined
          ? `${trace.count} 条记录`
          : reason || trace.component || trace.provider || stateLabels[state],
      details,
    }
  })
}

export function pendingAgentToolEvent(): AgentToolEvent {
  return {
    id: 'diagnostic-turn:pending',
    tool: 'diagnostic_turn',
    label: '诊断请求',
    state: 'running',
    stateLabel: stateLabels.running,
    summary: '正在等待服务返回实际工具轨迹',
    details: [],
  }
}

export function agentDataSourceLabel(value: string): string {
  const source = value.trim().toLowerCase()
  if (source === 'helper_log_evidence') return '本机日志证据'
  if (source === 'structured_run_telemetry') return '结构化运行遥测'
  if (source === 'conversational_response') return '会话说明'
  return value || '诊断服务'
}

export function overallAgentToolState(events: AgentToolEvent[]): AgentToolEventState {
  if (events.some((event) => event.state === 'running')) return 'running'
  if (events.some((event) => event.state === 'error')) return 'error'
  if (events.some((event) => event.state === 'blocked')) return 'blocked'
  if (events.some((event) => event.state === 'warning')) return 'warning'
  if (events.some((event) => event.state === 'stopped')) return 'stopped'
  if (events.length && events.every((event) => event.state === 'ok')) return 'ok'
  return 'unknown'
}

export function agentToolStateLabel(state: AgentToolEventState): string {
  return stateLabels[state]
}

export function agentModelIdentity(value: AgentModelExecution): string {
  const names = [value.provider.trim(), value.model.trim()].filter(Boolean)
  return [...new Set(names)].join(' · ')
}

export function agentModelStateLabel(status: AgentModelExecutionState): string {
  if (status === 'running') return '正在调用'
  if (status === 'succeeded') return '已完成'
  if (status === 'unavailable') return '暂不可用'
  return '调用失败'
}

export function agentModelExecutionSummary(value: AgentModelExecution): string {
  const parts = [agentModelStateLabel(value.status)]
  if (value.status !== 'running' && value.durationMs !== null) {
    parts.push(formatDuration(value.durationMs))
  }
  if (value.totalTokens !== null) {
    parts.push(`${value.totalTokens} tokens`)
  } else {
    if (value.promptTokens !== null) parts.push(`输入 ${value.promptTokens} tokens`)
    if (value.completionTokens !== null) parts.push(`输出 ${value.completionTokens} tokens`)
  }
  return parts.join(' · ')
}

export function agentModelUsageDetail(value: AgentModelExecution): string {
  const parts: string[] = []
  if (value.promptTokens !== null) parts.push(`输入 ${value.promptTokens}`)
  if (value.completionTokens !== null) parts.push(`输出 ${value.completionTokens}`)
  if (value.totalTokens !== null) parts.push(`合计 ${value.totalTokens}`)
  return parts.length ? `${parts.join(' · ')} tokens` : ''
}

function normalizeAgentToolState(value: string): AgentToolEventState {
  const status = value.trim().toLowerCase()
  if (['running', 'queued', 'leased', 'pending', 'processing'].includes(status)) return 'running'
  if (['succeeded', 'success', 'fulfilled', 'completed', 'ok'].includes(status)) return 'ok'
  if (['blocked', 'permission_required', 'waiting_for_user'].includes(status)) return 'blocked'
  if (['stopped', 'canceled', 'cancelled', 'interrupted'].includes(status)) return 'stopped'
  if (['timed_out', 'timeout', 'expired', 'partial', 'unavailable'].includes(status)) return 'warning'
  if (['failed', 'error', 'rejected'].includes(status)) return 'error'
  return 'unknown'
}

function collectDetails(trace: GlobalRunAssistantToolTrace): AgentToolEventDetail[] {
  const source: Record<string, string | number | boolean | null | undefined> = {
    ...(trace.details || {}),
    requestId: trace.requestId,
    component: trace.component,
    canonicalRunKey: trace.canonicalRunKey,
    provider: trace.provider,
    reason: trace.reason ? readableReason(trace.reason) : '',
    count: trace.count,
    failureRuns: trace.failureRuns,
  }
  return Object.entries(source)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([key, value]) => ({
      key,
      label: detailLabels[key] || humanizeKey(key),
      value: typeof value === 'boolean' ? (value ? '是' : '否') : String(value),
      monospace: ['requestId', 'canonicalRunKey', 'component'].includes(key),
    }))
}

function readableReason(value: string): string {
  return reasonLabels[value.trim()] || value.trim()
}

function humanizeKey(value: string): string {
  return value.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ')
}

function formatDuration(milliseconds: number): string {
  if (milliseconds < 1_000) return `${Math.round(milliseconds)} ms`
  const seconds = milliseconds / 1_000
  return `${seconds.toFixed(seconds >= 10 ? 1 : 2).replace(/\.0+$/, '')} s`
}
