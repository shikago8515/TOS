import { buildAgentTimeline } from './agentTraceModel'
import {
  businessImpact,
  businessIssueTitle,
  businessModuleLabel,
  businessStatusLabel,
  formatBusinessTime,
} from './businessFollowUpPresentation'
import type {
  AgentTrace,
  AgentTraceEvent,
  RunObserverDetailResponse,
  RunObserverRun,
} from './runMonitorTypes'
import type {
  SourceInvestigationDetail,
  SourceInvestigationEvent,
  SourceInvestigationJob,
} from './sourceInvestigationTypes'

export type MonitorLane = 'business' | 'source'
export type MonitorItemState = 'waiting' | 'running' | 'review' | 'done' | 'error'
export type MonitorToolState = 'running' | 'ok' | 'error' | 'stopped'

export interface MonitorQueueItem {
  key: string
  title: string
  summary: string
  module: string
  state: MonitorItemState
  stateLabel: string
  occurredAt: string
}

export interface MonitorToolRow {
  id: string
  title: string
  summary: string
  state: MonitorToolState
  occurredAt: string
  tool: string
  input: string
  output: string
}

export interface MonitorAgentFlow {
  state: MonitorToolState
  summary: string
  details: string[]
  tools: MonitorToolRow[]
}

export function projectBusinessQueueItem(run: RunObserverRun): MonitorQueueItem {
  const state = businessItemState(run)
  return {
    key: run.canonicalRunKey || `${run.sourceSystem}:${run.environment}:${run.runId}`,
    title: businessIssueTitle(run),
    summary: businessImpact(run),
    module: businessModuleLabel(run.moduleId, run.ownerName),
    state,
    stateLabel: businessStatusLabel(run.businessStatus),
    occurredAt: formatBusinessTime(run.finishedAt || run.lastEventAt),
  }
}

export function projectSourceQueueItem(job: SourceInvestigationJob): MonitorQueueItem {
  const state = sourceItemState(job)
  return {
    key: job.jobId,
    title: job.cloudAnalysis.summary || job.failureEvidence.message || '源码运行异常',
    summary: job.failureEvidence.failedStep || job.cloudAnalysis.category || '等待定位问题源码',
    module: businessModuleLabel(job.module, job.reviewedByName),
    state,
    stateLabel: sourceStateLabel(job),
    occurredAt: formatMonitorTime(job.updatedAt || job.createdAt),
  }
}

export function sourceStateLabel(job: SourceInvestigationJob): string {
  if (job.status === 'queued') return '等待 Agent'
  if (job.status === 'leased') return job.executionAuthorization === 'approved_change' ? '正在修复' : '正在复核'
  if (job.status === 'failed') return '处理失败'
  if (job.status === 'cancelled') return '已停止'
  if (job.reviewStatus === 'pending') return '待你批准'
  if (job.reviewStatus === 'approved_for_change') return job.result ? '修复完成' : '已批准'
  if (job.reviewStatus === 'dismissed') return '无需修改'
  return '分析完成'
}

export function buildBusinessToolRows(detail: RunObserverDetailResponse | null): MonitorToolRow[] {
  if (!detail) return []
  const trace = detail.agentTraces[0]
  if (trace) return buildAgentTraceToolRows(trace)

  const rows: MonitorToolRow[] = []
  if (detail.events.length) {
    rows.push({
      id: 'business-events',
      title: '读取运行记录',
      summary: `已核对 ${detail.events.length} 条运行事件`,
      state: 'ok',
      occurredAt: formatMonitorTime(detail.events.at(-1)?.occurredAt || ''),
      tool: 'run.events',
      input: '读取当前运行的事件记录。',
      output: `已读取 ${detail.events.length} 条运行事件。`,
    })
  }
  if (detail.diagnostics.length) {
    rows.push({
      id: 'business-diagnostics',
      title: '检查错误材料',
      summary: `已读取 ${detail.diagnostics.length} 组日志与文件信息`,
      state: 'ok',
      occurredAt: formatMonitorTime(detail.diagnostics.at(-1)?.capturedAt || ''),
      tool: 'run.diagnostics',
      input: '读取与失败步骤相关的日志和文件摘要。',
      output: `已读取 ${detail.diagnostics.length} 组诊断材料。`,
    })
  }
  if (detail.analyses.length) {
    rows.push({
      id: 'business-analysis',
      title: '判断问题归属',
      summary: '确认属于业务数据问题，不需要修改源码',
      state: 'ok',
      occurredAt: formatMonitorTime(detail.analyses.at(-1)?.createdAt || ''),
      tool: 'run.analysis',
      input: '综合运行记录和诊断材料判断问题归属。',
      output: '已生成面向业务人员的处理结论。',
    })
  }
  return rows
}

export function buildSourceToolRows(detail: SourceInvestigationDetail | null): MonitorToolRow[] {
  if (!detail) return []
  const rows = new Map<string, MonitorToolRow>()
  detail.events.slice(-120).forEach((event) => {
    const tool = event.details.progress?.tool || ''
    if (!tool) return
    const key = `${tool}:${event.details.progress?.phase || tool}`
    const projected = sourceEventRow(event)
    const current = rows.get(key)
    rows.set(key, current ? {
      ...current,
      summary: projected.summary,
      state: projected.state,
      output: projected.output,
    } : projected)
  })
  return [...rows.values()].slice(-24)
}

export function buildAgentFlow(
  trace: AgentTrace | null,
  runningFallback = false,
): MonitorAgentFlow {
  if (!trace) {
    return {
      state: runningFallback ? 'running' : 'ok',
      summary: runningFallback ? '正在结合当前记录深入分析…' : '已完成当前问题分析',
      details: runningFallback
        ? ['已提交问题，正在等待模型开始返回可审计的执行事件。']
        : ['已根据当前运行记录形成结论。'],
      tools: [],
    }
  }
  const timeline = buildAgentTimeline(trace)
  const lastEvent = timeline.at(-1)
  const state = traceState(trace.status)
  const attempts = Math.max(trace.attempts.length, trace.result?.attempts || 0)
  const details = timeline
    .filter((event) => !event.type.startsWith('tool.'))
    .slice(-12)
    .map((event) => `${formatMonitorTime(event.createdAt)} · ${agentEventTitle(event.type)} · ${agentEventSummary(event.type)}`)
  return {
    state,
    summary: state === 'running'
      ? agentEventSummary(lastEvent?.type || 'task.started')
      : state === 'error'
        ? trace.error?.message || '本轮分析没有完成'
        : state === 'stopped'
          ? '本轮分析已停止'
          : `已完成本轮分析${attempts > 1 ? `，共尝试 ${attempts} 次` : ''}`,
    details: details.length ? details : ['已创建本轮分析任务。'],
    tools: buildAgentTraceToolRows(trace),
  }
}

export function buildAgentTraceToolRows(trace: AgentTrace | null): MonitorToolRow[] {
  if (!trace) return []
  const rows: MonitorToolRow[] = []
  const openRows = new Map<string, number[]>()
  trace.events.forEach((event) => {
    if (!event.type.startsWith('tool.')) return
    const tool = typeof event.details.tool === 'string' ? event.details.tool : 'agent.tool'
    const attempt = typeof event.details.attempt === 'number' ? event.details.attempt : 1
    const key = `${attempt}:${tool}`
    if (event.type === 'tool.started') {
      const row = traceToolRow(trace, event, tool, attempt, rows.length + 1)
      rows.push(row)
      openRows.set(key, [...(openRows.get(key) || []), rows.length - 1])
      return
    }
    const candidates = openRows.get(key) || []
    const index = candidates.find((candidate) => rows[candidate]?.state === 'running')
    if (index === undefined) {
      rows.push(traceToolRow(trace, event, tool, attempt, rows.length + 1))
      return
    }
    rows[index] = settleTraceToolRow(rows[index], event)
  })
  return rows.slice(-24)
}

export function formatMonitorTime(value: string): string {
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return '-'
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(timestamp)
}

function businessItemState(run: RunObserverRun): MonitorItemState {
  if (run.businessStatus === 'resolved') return 'done'
  if (run.businessStatus === 'acknowledged') return 'running'
  return 'waiting'
}

function sourceItemState(job: SourceInvestigationJob): MonitorItemState {
  if (job.status === 'failed') return 'error'
  if (job.status === 'leased') return 'running'
  if (job.reviewStatus === 'pending') return 'review'
  if (job.status === 'queued') return 'waiting'
  return 'done'
}

function sourceEventRow(event: SourceInvestigationEvent): MonitorToolRow {
  const progress = event.details.progress
  const status = progress?.status || event.type
  return {
    id: event.eventId || `${event.sequence}:${event.type}`,
    title: progress?.title || sourceEventTitle(event.type),
    summary: sourceToolLabel(progress?.tool || '') || event.details.reason || event.details.action || '状态已更新',
    state: normalizeToolState(status),
    occurredAt: formatMonitorTime(event.occurredAt),
    tool: progress?.tool || 'agent.run',
    input: progress?.phase ? `阶段：${progress.phase}` : '执行当前 Agent 阶段。',
    output: progress?.title || event.details.reason || event.details.action || '状态已更新',
  }
}

function traceToolRow(
  trace: AgentTrace,
  event: AgentTraceEvent,
  tool: string,
  attempt: number,
  sequence: number,
): MonitorToolRow {
  const argumentKeys = Array.isArray(event.details.argumentKeys)
    ? event.details.argumentKeys.filter((item): item is string => typeof item === 'string')
    : []
  const state = agentEventState(event.type)
  return {
    id: `${trace.traceId}:${attempt}:${tool}:${sequence}`,
    title: traceToolTitle(tool),
    summary: state === 'running' ? traceToolRunningSummary(tool) : traceToolResultSummary(event),
    state,
    occurredAt: formatMonitorTime(event.createdAt),
    tool,
    input: argumentKeys.length ? `参数字段：${argumentKeys.join('、')}` : '本次调用未公开原始参数值。',
    output: traceToolOutput(event),
  }
}

function settleTraceToolRow(row: MonitorToolRow, event: AgentTraceEvent): MonitorToolRow {
  return {
    ...row,
    state: agentEventState(event.type),
    summary: traceToolResultSummary(event),
    output: traceToolOutput(event),
  }
}

function traceToolTitle(tool: string): string {
  const labels: Record<string, string> = {
    'local_helper.search_evidence': '读取本机证据',
    'source.search': '搜索源码',
    'source.read': '读取源码',
    'source.symbols': '定位调用关系',
    'source.modify': '修改批准文件',
    'source.verify': '验证修改结果',
    'agent.run': 'LuenThai Agent',
  }
  return labels[tool] || '工具调用'
}

function traceToolRunningSummary(tool: string): string {
  if (tool === 'local_helper.search_evidence') return '正在读取用户电脑上的日志和运行材料…'
  if (tool === 'source.search') return '正在搜索与异常相关的源码…'
  if (tool === 'source.read') return '正在读取定位到的源码片段…'
  if (tool === 'source.symbols') return '正在核对函数与调用关系…'
  if (tool === 'source.modify') return '正在修改你已批准的文件…'
  if (tool === 'source.verify') return '正在运行白名单验证…'
  return '正在执行工具…'
}

function traceToolResultSummary(event: AgentTraceEvent): string {
  if (event.type === 'tool.denied') return '调用被安全策略拒绝'
  if (event.type === 'tool.failed') {
    return friendlyToolFailure(event.details.errorType)
  }
  if (event.type === 'tool.succeeded') {
    return typeof event.details.durationMs === 'number'
      ? `已完成 · ${formatDuration(event.details.durationMs)}`
      : '已完成'
  }
  return traceToolRunningSummary(typeof event.details.tool === 'string' ? event.details.tool : '')
}

function traceToolOutput(event: AgentTraceEvent): string {
  if (event.type === 'tool.started') return '状态：正在运行'
  if (event.type === 'tool.succeeded') {
    const duration = typeof event.details.durationMs === 'number'
      ? `\n耗时：${formatDuration(event.details.durationMs)}`
      : ''
    return `状态：已完成${duration}`
  }
  if (event.type === 'tool.denied') return `状态：已拒绝\n原因：${String(event.details.reason || '权限不允许')}`
  return `状态：执行失败\n说明：${friendlyToolFailure(event.details.errorType)}`
}

function friendlyToolFailure(value: unknown): string {
  const type = String(value || '').trim().toLowerCase()
  if (type.includes('evidencebroker')) return '本机证据探针本次未成功返回'
  if (type.includes('timeout')) return '读取等待超时'
  if (type.includes('protocol') || type.includes('json')) return '模型返回内容无法解析'
  if (type.includes('permission') || type.includes('denied')) return '本次读取未获授权'
  return '工具执行失败'
}

function formatDuration(value: number): string {
  if (value < 1_000) return `${Math.max(0, Math.round(value))} ms`
  return `${(value / 1_000).toFixed(2)} s`
}

function traceState(value: string): MonitorToolState {
  const normalized = value.toLowerCase()
  if (normalized === 'failed') return 'error'
  if (normalized === 'cancelled' || normalized === 'stopped') return 'stopped'
  if (normalized === 'queued' || normalized === 'running') return 'running'
  return 'ok'
}

function sourceToolLabel(tool: string): string {
  const labels: Record<string, string> = {
    'agent.run': 'LuenThai Agent',
    'source.search': '搜索源码',
    'source.read': '读取源码',
    'source.symbols': '定位调用关系',
    'source.modify': '修改已批准文件',
    'source.verify': '运行白名单验证',
  }
  return labels[tool] || ''
}

function sourceEventTitle(type: string): string {
  if (type.includes('queued')) return '任务已排队'
  if (type.includes('leased') || type.includes('started')) return 'Agent 已领取任务'
  if (type.includes('completed')) return '本阶段已完成'
  if (type.includes('failed')) return '本阶段执行失败'
  if (type.includes('cancel')) return '任务已停止'
  return '分析进度'
}

function agentEventTitle(type: string): string {
  if (type === 'task.queued') return '分析任务已排队'
  if (type === 'task.started') return '开始读取问题材料'
  if (type === 'attempt.started') return '大模型开始分析'
  if (type.startsWith('tool.')) return type.includes('failed') ? '工具读取失败' : '读取运行证据'
  if (type.includes('retry')) return '准备重新分析'
  if (type === 'result.ready') return '操作建议已生成'
  if (type.includes('failed')) return '分析未完成'
  return '分析状态已更新'
}

function agentEventSummary(type: string): string {
  if (type === 'result.ready') return '已生成面向用户的处理步骤'
  if (type.includes('retry')) return '保留已有证据并再次尝试'
  if (type.includes('failed')) return '可展开问题后重新分析'
  return '运行记录、日志和相关文件均保持只读'
}

function agentEventState(type: string): MonitorToolState {
  if (type.includes('failed') || type.includes('denied')) return 'error'
  if (type.includes('stopped') || type.includes('cancel')) return 'stopped'
  if (type.includes('started') || type === 'task.queued') return 'running'
  return 'ok'
}

function normalizeToolState(value: string): MonitorToolState {
  const normalized = value.toLowerCase()
  if (normalized.includes('failed') || normalized.includes('error')) return 'error'
  if (normalized.includes('cancel') || normalized.includes('stop')) return 'stopped'
  if (normalized.includes('start') || normalized.includes('running') || normalized.includes('leased')) return 'running'
  return 'ok'
}
