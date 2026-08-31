export const monitorConversationStreamEventTypes = [
  'turn.queued',
  'turn.started',
  'model.started',
  'model.completed',
  'model.failed',
  'tool.started',
  'tool.completed',
  'tool.failed',
  'assistant.completed',
  'turn.completed',
  'turn.failed',
] as const

export type MonitorConversationStreamEventType = typeof monitorConversationStreamEventTypes[number] | 'unknown'
export type MonitorConversationTurnStreamStatus = 'idle' | 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'
export type MonitorConversationToolStreamStatus = 'running' | 'completed' | 'failed'
export type MonitorConversationModelStreamStatus = 'idle' | 'running' | 'succeeded' | 'failed' | 'unavailable'

export interface MonitorConversationStreamEvent {
  readonly id: string
  readonly type: MonitorConversationStreamEventType
  readonly rawType: string
  readonly conversationId: string
  readonly turnId: string
  readonly createdAt: string
  readonly payload: Readonly<Record<string, unknown>>
}

export interface MonitorConversationStreamTool {
  readonly callId: string
  readonly tool: string
  readonly status: MonitorConversationToolStreamStatus
  readonly summary: string
  readonly input: unknown
  readonly output: unknown
  readonly error: string
  readonly startedAt: string
  readonly completedAt: string
  readonly lastEventId: string
  readonly details: Readonly<Record<string, unknown>>
}

export interface MonitorConversationStreamAssistant {
  readonly content: string
  readonly turn: unknown
  readonly answer: unknown
  readonly completedAt: string
}

export interface MonitorConversationStreamModelInvocation {
  readonly provider: string
  readonly model: string
  readonly phase: string
  readonly status: MonitorConversationModelStreamStatus
  readonly durationMs: number | null
  readonly promptTokens: number | null
  readonly completionTokens: number | null
  readonly totalTokens: number | null
  readonly reason: string
  readonly startedAt: string
  readonly completedAt: string
  readonly lastEventId: string
}

export interface MonitorConversationStreamState {
  readonly conversationId: string
  readonly turnId: string
  readonly status: MonitorConversationTurnStreamStatus
  readonly lastEventId: string
  readonly toolsById: Readonly<Record<string, MonitorConversationStreamTool>>
  readonly toolOrder: readonly string[]
  readonly model: MonitorConversationStreamModelInvocation
  readonly assistant: MonitorConversationStreamAssistant
  readonly error: string
  readonly startedAt: string
  readonly completedAt: string
  readonly seenEventIds: readonly string[]
  readonly unknownEvents: readonly MonitorConversationStreamEvent[]
}

const seenEventLimit = 1_024
const unknownEventLimit = 50

export function createMonitorConversationStreamState(
  conversationId: string,
  turnId = '',
): MonitorConversationStreamState {
  return {
    conversationId: conversationId.trim(),
    turnId: turnId.trim(),
    status: 'idle',
    lastEventId: '',
    toolsById: {},
    toolOrder: [],
    model: createEmptyModelInvocation(),
    assistant: { content: '', turn: null, answer: null, completedAt: '' },
    error: '',
    startedAt: '',
    completedAt: '',
    seenEventIds: [],
    unknownEvents: [],
  }
}

/**
 * Applies one durable event without changing the identity or position of
 * unrelated tool calls. Duplicate and cross-conversation events are ignored.
 */
export function applyMonitorConversationStreamEvent(
  state: MonitorConversationStreamState,
  event: MonitorConversationStreamEvent,
): MonitorConversationStreamState {
  if (state.seenEventIds.includes(event.id)) return state
  if (state.conversationId && event.conversationId && event.conversationId !== state.conversationId) {
    return state
  }
  if (state.turnId && event.turnId && event.turnId !== state.turnId) return state

  const base: MonitorConversationStreamState = {
    ...state,
    conversationId: state.conversationId || event.conversationId,
    turnId: state.turnId || event.turnId,
    lastEventId: event.id,
    seenEventIds: appendBounded(state.seenEventIds, event.id, seenEventLimit),
  }

  switch (event.type) {
    case 'turn.queued':
      return {
        ...base,
        status: isTerminalStatus(state.status) ? state.status : 'queued',
        error: isTerminalStatus(state.status) ? state.error : '',
      }
    case 'turn.started':
      return {
        ...base,
        status: isTerminalStatus(state.status) ? state.status : 'running',
        startedAt: state.startedAt || event.createdAt,
        error: isTerminalStatus(state.status) ? state.error : '',
      }
    case 'model.started':
    case 'model.completed':
    case 'model.failed':
      return applyModelEvent(base, event)
    case 'tool.started':
    case 'tool.completed':
    case 'tool.failed':
      return applyToolEvent(base, event)
    case 'assistant.completed':
      return {
        ...base,
        status: isTerminalStatus(state.status) ? state.status : 'running',
        assistant: projectAssistant(state.assistant, event),
      }
    case 'turn.completed':
      return {
        ...base,
        status: 'completed',
        assistant: projectAssistant(state.assistant, event),
        error: '',
        completedAt: event.createdAt,
      }
    case 'turn.failed':
      return {
        ...base,
        status: 'failed',
        assistant: projectAssistant(state.assistant, event),
        error: projectTurnError(event.payload),
        completedAt: event.createdAt,
      }
    case 'unknown':
      return {
        ...base,
        unknownEvents: appendBounded(state.unknownEvents, event, unknownEventLimit),
      }
  }
}

function createEmptyModelInvocation(): MonitorConversationStreamModelInvocation {
  return {
    provider: '',
    model: '',
    phase: '',
    status: 'idle',
    durationMs: null,
    promptTokens: null,
    completionTokens: null,
    totalTokens: null,
    reason: '',
    startedAt: '',
    completedAt: '',
    lastEventId: '',
  }
}

function applyModelEvent(
  state: MonitorConversationStreamState,
  event: MonitorConversationStreamEvent,
): MonitorConversationStreamState {
  const previous = state.model
  const payloadStatus = readFirstString(event.payload, ['status']).toLowerCase()
  const status: MonitorConversationModelStreamStatus = event.type === 'model.started'
    ? 'running'
    : event.type === 'model.failed'
      ? 'failed'
      : normalizeModelStatus(payloadStatus)
  const usage = isRecord(event.payload.usage) ? event.payload.usage : {}
  const model: MonitorConversationStreamModelInvocation = {
    provider: readFirstString(event.payload, ['provider']) || previous.provider,
    model: readFirstString(event.payload, ['model']) || previous.model,
    phase: readFirstString(event.payload, ['phase']) || previous.phase,
    status,
    durationMs: readNonNegativeNumber(event.payload.durationMs) ?? previous.durationMs,
    promptTokens: readNonNegativeInteger(usage.promptTokens) ?? previous.promptTokens,
    completionTokens: readNonNegativeInteger(usage.completionTokens) ?? previous.completionTokens,
    totalTokens: readNonNegativeInteger(usage.totalTokens) ?? previous.totalTokens,
    reason: status === 'failed' || status === 'unavailable'
      ? readFirstString(event.payload, ['reason']) || previous.reason
      : '',
    startedAt: previous.startedAt || (event.type === 'model.started' ? event.createdAt : ''),
    completedAt: status === 'running' ? '' : event.createdAt,
    lastEventId: event.id,
  }
  return {
    ...state,
    status: isTerminalStatus(state.status) ? state.status : 'running',
    model,
  }
}

function normalizeModelStatus(value: string): MonitorConversationModelStreamStatus {
  if (value === 'failed') return 'failed'
  if (value === 'unavailable') return 'unavailable'
  return 'succeeded'
}

export function cancelMonitorConversationStreamState(
  state: MonitorConversationStreamState,
  completedAt = new Date().toISOString(),
): MonitorConversationStreamState {
  if (isTerminalStatus(state.status)) return state
  return { ...state, status: 'cancelled', completedAt, error: '' }
}

export function orderedMonitorConversationStreamTools(
  state: MonitorConversationStreamState,
): readonly MonitorConversationStreamTool[] {
  return state.toolOrder
    .map((callId) => state.toolsById[callId])
    .filter((tool): tool is MonitorConversationStreamTool => Boolean(tool))
}

function applyToolEvent(
  state: MonitorConversationStreamState,
  event: MonitorConversationStreamEvent,
): MonitorConversationStreamState {
  const callId = readFirstString(event.payload, ['callId', 'toolCallId', 'requestId'])
  if (!callId) {
    return {
      ...state,
      unknownEvents: appendBounded(state.unknownEvents, { ...event, type: 'unknown' }, unknownEventLimit),
    }
  }

  const previous = state.toolsById[callId]
  const status: MonitorConversationToolStreamStatus = event.type === 'tool.started'
    ? 'running'
    : event.type === 'tool.failed' ? 'failed' : 'completed'
  const tool = readFirstString(event.payload, ['tool', 'toolName']) || previous?.tool || 'unknown'
  const error = status === 'failed'
    ? readFirstString(event.payload, ['message', 'error', 'errorMessage', 'reason', 'errorCode']) || '工具执行失败。'
    : ''
  const summary = error || readFirstString(event.payload, ['summary', 'resultSummary', 'statusText'])
    || (status === 'running' ? '正在执行' : status === 'completed' ? '已完成' : '执行失败')
  const next: MonitorConversationStreamTool = {
    callId,
    tool,
    status,
    summary,
    input: event.payload.input ?? event.payload.arguments ?? previous?.input ?? null,
    output: event.payload.output ?? event.payload.result ?? previous?.output ?? null,
    error,
    startedAt: previous?.startedAt || (status === 'running' ? event.createdAt : ''),
    completedAt: status === 'running' ? '' : event.createdAt,
    lastEventId: event.id,
    details: event.payload,
  }
  return {
    ...state,
    status: isTerminalStatus(state.status) ? state.status : 'running',
    toolsById: { ...state.toolsById, [callId]: next },
    toolOrder: previous ? state.toolOrder : [...state.toolOrder, callId],
  }
}

function projectAssistant(
  previous: MonitorConversationStreamAssistant,
  event: MonitorConversationStreamEvent,
): MonitorConversationStreamAssistant {
  const result = isRecord(event.payload.result) ? event.payload.result : {}
  const answer = isRecord(event.payload.answer)
    ? event.payload.answer
    : isRecord(result.answer) ? result.answer : null
  return {
    content: readFirstString(event.payload, ['content', 'text', 'answerText'])
      || (answer ? readFirstString(answer, ['text', 'content']) : '')
      || previous.content,
    turn: event.payload.assistantTurn ?? event.payload.turn
      ?? result.assistantTurn ?? result.turn ?? previous.turn,
    answer: answer ?? previous.answer,
    completedAt: event.createdAt || previous.completedAt,
  }
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function projectTurnError(payload: Readonly<Record<string, unknown>>): string {
  const direct = readFirstString(payload, ['message', 'errorMessage', 'reason'])
  if (direct) return direct
  const nested = isRecord(payload.error) ? payload.error : {}
  return readFirstString(nested, ['message', 'code', 'reason']) || '诊断回合执行失败。'
}

function readFirstString(source: Readonly<Record<string, unknown>>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = source[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

function readNonNegativeNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

function readNonNegativeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

function appendBounded<T>(values: readonly T[], value: T, limit: number): readonly T[] {
  const next = [...values, value]
  return next.length > limit ? next.slice(next.length - limit) : next
}

function isTerminalStatus(status: MonitorConversationTurnStreamStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled'
}
