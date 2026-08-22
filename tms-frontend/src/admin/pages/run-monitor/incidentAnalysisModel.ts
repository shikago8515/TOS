import { buildAgentTimeline, type AgentTimelineEvent } from './agentTraceModel'
import type {
  AgentTrace,
  AgentTraceScalar,
  RunObserverAnalysis,
  RunObserverIncidentOccurrence,
} from './runMonitorTypes'

export interface IncidentToolCall {
  id: string
  tool: string
  status: 'running' | 'succeeded' | 'failed' | 'denied'
  attempt: number | null
  startedAt: string
  finishedAt: string
  durationMs: number | null
  reason: string
  errorType: string
}

export interface IncidentAnalysisProcess {
  occurrenceAt: string
  trace: AgentTrace | null
  analysis: RunObserverAnalysis | null
  timeline: AgentTimelineEvent[]
  toolCalls: IncidentToolCall[]
  durationMs: number | null
}

const ANALYSIS_MODES = new Set(['analysis', 'incident-analysis'])

/**
 * Pick only the automatic analysis that belongs to the latest occurrence.
 * An older successful trace is intentionally not used as a fallback because
 * that would make the UI imply the newest error had already been analyzed.
 */
export function buildIncidentAnalysisProcess(
  occurrences: RunObserverIncidentOccurrence[],
  traces: AgentTrace[],
  analyses: RunObserverAnalysis[],
): IncidentAnalysisProcess {
  const occurrenceAt = latestDate(occurrences.map((item) => item.occurredAt))
  const automaticTraces = traces.filter((trace) => ANALYSIS_MODES.has(trace.mode))
  const trace = latestAfter(automaticTraces, occurrenceAt, (item) => item.createdAt)
  const analysisCandidates = analyses.filter((item) => !item.question)
  const analysis = latestAfter(analysisCandidates, trace?.createdAt || occurrenceAt, (item) => item.createdAt)
    || (trace?.result ? analysisNearTrace(analysisCandidates, trace) : null)
  const timeline = trace ? buildAgentTimeline(trace) : []

  return {
    occurrenceAt,
    trace,
    analysis,
    timeline,
    toolCalls: buildIncidentToolCalls(timeline),
    durationMs: trace ? traceDuration(trace, timeline) : null,
  }
}

function analysisNearTrace(analyses: RunObserverAnalysis[], trace: AgentTrace): RunObserverAnalysis | null {
  const traceStart = safeTimestamp(trace.createdAt)
  if (traceStart === null) return null
  return [...analyses]
    .map((item) => ({ item, delta: Math.abs((safeTimestamp(item.createdAt) ?? -1) - traceStart) }))
    .filter(({ delta }) => delta <= 5 * 60 * 1000)
    .sort((left, right) => left.delta - right.delta)[0]?.item || null
}

export function buildIncidentToolCalls(timeline: AgentTimelineEvent[]): IncidentToolCall[] {
  const calls: IncidentToolCall[] = []
  const openByTool = new Map<string, IncidentToolCall[]>()

  timeline.forEach((event) => {
    if (!event.type.startsWith('tool.')) return
    const tool = scalarText(event.details.tool) || 'unknown'
    if (event.type === 'tool.started') {
      const call: IncidentToolCall = {
        id: `${event.eventId}:${tool}:${event.createdAt}`,
        tool,
        status: 'running',
        attempt: scalarNumber(event.details.attempt),
        startedAt: event.createdAt,
        finishedAt: '',
        durationMs: scalarNumber(event.details.durationMs),
        reason: scalarText(event.details.reason),
        errorType: scalarText(event.details.errorType),
      }
      calls.push(call)
      openByTool.set(tool, [...(openByTool.get(tool) || []), call])
      return
    }

    const queue = openByTool.get(tool) || []
    const call = queue.shift() || {
      id: `${event.eventId}:${tool}:${event.createdAt}`,
      tool,
      status: 'running' as const,
      attempt: scalarNumber(event.details.attempt),
      startedAt: event.createdAt,
      finishedAt: '',
      durationMs: null,
      reason: '',
      errorType: '',
    }
    if (!calls.includes(call)) calls.push(call)
    openByTool.set(tool, queue)
    call.status = toolStatus(event.type)
    call.finishedAt = event.createdAt
    call.durationMs = scalarNumber(event.details.durationMs) ?? elapsed(call.startedAt, call.finishedAt)
    call.reason = scalarText(event.details.reason) || call.reason
    call.errorType = scalarText(event.details.errorType) || call.errorType
  })

  return calls
}

function latestAfter<T>(items: T[], threshold: string, readDate: (item: T) => string): T | null {
  const thresholdTime = safeTimestamp(threshold)
  return [...items]
    .filter((item) => thresholdTime === null || (safeTimestamp(readDate(item)) ?? -1) >= thresholdTime)
    .sort((left, right) => (safeTimestamp(readDate(right)) ?? -1) - (safeTimestamp(readDate(left)) ?? -1))[0]
    || null
}

function latestDate(values: string[]): string {
  return [...values]
    .filter((value) => safeTimestamp(value) !== null)
    .sort((left, right) => (safeTimestamp(right) || 0) - (safeTimestamp(left) || 0))[0]
    || ''
}

function traceDuration(trace: AgentTrace, timeline: AgentTimelineEvent[]): number | null {
  const direct = elapsed(trace.createdAt, trace.updatedAt)
  if (direct !== null) return direct
  const timestamps = timeline.map((item) => safeTimestamp(item.createdAt)).filter((item): item is number => item !== null)
  if (timestamps.length < 2) return null
  return Math.max(...timestamps) - Math.min(...timestamps)
}

function elapsed(start: string, finish: string): number | null {
  const startTime = safeTimestamp(start)
  const finishTime = safeTimestamp(finish)
  if (startTime === null || finishTime === null || finishTime < startTime) return null
  return finishTime - startTime
}

function safeTimestamp(value: string): number | null {
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? timestamp : null
}

function scalarText(value: AgentTraceScalar | undefined): string {
  return typeof value === 'string' ? value : ''
}

function scalarNumber(value: AgentTraceScalar | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function toolStatus(type: string): IncidentToolCall['status'] {
  if (type === 'tool.succeeded') return 'succeeded'
  if (type === 'tool.denied') return 'denied'
  return type === 'tool.failed' ? 'failed' : 'running'
}
