import type { AgentTrace, AgentTraceEvent, AgentTraceScalar } from './runMonitorTypes'

export interface AgentTimelineEvent extends AgentTraceEvent {
  synthetic?: boolean
}

/**
 * Merge the durable task events with attempt records and the persisted result.
 * The backend intentionally stores attempts separately; the UI needs one ordered
 * chain so administrators can read task -> attempt -> tool/retry -> result.
 */
export function buildAgentTimeline(trace: AgentTrace): AgentTimelineEvent[] {
  const events: AgentTimelineEvent[] = trace.events.map((event) => ({ ...event }))
  const existing = new Set(events.map(eventIdentity))

  trace.attempts.forEach((attempt) => {
    addSynthetic(events, existing, {
      eventId: syntheticEventId(attempt.attempt, 1),
      type: 'attempt.started',
      createdAt: attempt.startedAt,
      details: compactDetails({ attempt: attempt.attempt, provider: attempt.provider }),
      synthetic: true,
    })

    const finishType = attempt.status === 'failed'
      ? 'attempt.failed'
      : attempt.status === 'succeeded' || attempt.status === 'success'
        ? 'attempt.succeeded'
        : 'attempt.finished'
    addSynthetic(events, existing, {
      eventId: syntheticEventId(attempt.attempt, 2),
      type: finishType,
      createdAt: attempt.finishedAt,
      details: compactDetails({
        attempt: attempt.attempt,
        provider: attempt.provider,
        durationMs: attempt.durationMs,
        errorCode: attempt.errorCode,
        retryable: attempt.retryable,
      }),
      synthetic: true,
    })
  })

  if (trace.result) {
    addSynthetic(events, existing, {
      eventId: -9_000_000,
      type: 'result.ready',
      createdAt: trace.updatedAt,
      details: compactDetails({
        provider: trace.provider,
        attempt: trace.result.attempts,
        evidencePages: trace.result.providerMetadata.localEvidencePages,
      }),
      synthetic: true,
    })
  }

  return events
    .filter((event) => Boolean(event.type))
    .sort(compareTimelineEvents)
}

function addSynthetic(
  events: AgentTimelineEvent[],
  existing: Set<string>,
  event: AgentTimelineEvent,
): void {
  if (!event.createdAt || !Number.isFinite(Date.parse(event.createdAt))) return
  const identity = eventIdentity(event)
  if (existing.has(identity)) return
  existing.add(identity)
  events.push(event)
}

function eventIdentity(event: AgentTimelineEvent): string {
  const attempt = event.details.attempt
  const tool = event.details.tool
  const discriminant = typeof attempt === 'number'
    ? attempt
    : typeof tool === 'string'
      ? tool
      : event.eventId
  return `${event.type}:${discriminant}`
}

function syntheticEventId(attempt: number, phase: number): number {
  return -Math.max(1, attempt) * 10 - phase
}

function compactDetails(values: Record<string, AgentTraceScalar | '' | undefined>): Record<string, AgentTraceScalar> {
  const details: Record<string, AgentTraceScalar> = {}
  Object.entries(values).forEach(([key, value]) => {
    if (value === '' || value === undefined) return
    details[key] = value
  })
  return details
}

function compareTimelineEvents(left: AgentTimelineEvent, right: AgentTimelineEvent): number {
  const timeDelta = safeTimestamp(left.createdAt) - safeTimestamp(right.createdAt)
  if (timeDelta !== 0) return timeDelta
  const phaseDelta = eventPhase(left.type) - eventPhase(right.type)
  return phaseDelta || left.eventId - right.eventId
}

function safeTimestamp(value: string): number {
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? timestamp : Number.MAX_SAFE_INTEGER
}

function eventPhase(type: string): number {
  if (type === 'task.queued') return 10
  if (type === 'task.started') return 20
  if (type === 'attempt.started') return 30
  if (type === 'tool.started') return 40
  if (type.startsWith('tool.')) return 50
  if (type === 'attempt.retry_scheduled') return 60
  if (type.startsWith('attempt.')) return 70
  if (type.startsWith('task.')) return 80
  if (type === 'result.ready') return 90
  return 55
}
