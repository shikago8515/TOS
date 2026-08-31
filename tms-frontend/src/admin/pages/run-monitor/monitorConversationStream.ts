import {
  monitorConversationStreamEventTypes,
  type MonitorConversationStreamEvent,
  type MonitorConversationStreamEventType,
} from './monitorConversationStreamModel'

export type MonitorConversationStreamConnectionState = 'connecting' | 'open' | 'reconnecting' | 'closed'
export type MonitorConversationStreamCloseReason = 'terminal' | 'closed' | 'cancelled' | 'failed'

export interface MonitorConversationStreamConnectionInfo {
  readonly state: MonitorConversationStreamConnectionState
  readonly attempt: number
  readonly lastEventId: string
}

export interface MonitorConversationStreamError {
  readonly code: 'connection_unavailable' | 'invalid_event' | 'retry_exhausted'
  readonly message: string
  readonly recoverable: boolean
}

export interface MonitorConversationStreamRetryOptions {
  readonly initialDelayMs?: number
  readonly maxDelayMs?: number
  readonly multiplier?: number
  readonly maxRetries?: number
}

export interface OpenMonitorConversationStreamOptions {
  readonly url: string | URL | (() => string | URL | Promise<string | URL>)
  readonly conversationId?: string
  readonly lastEventId?: string
  readonly credentials?: RequestCredentials
  readonly headers?: HeadersInit
  readonly signal?: AbortSignal
  readonly retry?: MonitorConversationStreamRetryOptions
  readonly closeOnTerminalEvent?: boolean
  readonly maxEventBytes?: number
  readonly fetchImpl?: typeof fetch
  readonly onEvent: (event: MonitorConversationStreamEvent) => void
  readonly onStateChange?: (info: MonitorConversationStreamConnectionInfo) => void
  readonly onReconnect?: (info: MonitorConversationStreamConnectionInfo) => void
  readonly onError?: (error: MonitorConversationStreamError) => void
}

export interface MonitorConversationStreamController {
  readonly finished: Promise<MonitorConversationStreamCloseReason>
  readonly closed: boolean
  readonly lastEventId: string
  close: () => void
  cancel: () => void
}

interface SseBlock {
  readonly event: string
  readonly data: string
  readonly id: string
}

const knownEventTypes = new Set<string>(monitorConversationStreamEventTypes)
const heartbeatTypes = new Set(['heartbeat', 'ping', 'keepalive', 'keep-alive'])
const terminalTypes = new Set(['turn.completed', 'turn.failed'])
const connectionErrorMessage = '监控诊断实时连接暂时不可用，将自动重试。'
const invalidEventMessage = '监控诊断实时事件数据无效，已忽略。'

/**
 * Opens a credentialed fetch-based SSE stream. Unlike EventSource, this sends
 * the durable cursor as a real Last-Event-ID header on every reconnect.
 */
export function openMonitorConversationEventStream(
  options: OpenMonitorConversationStreamOptions,
): MonitorConversationStreamController {
  const fetchImpl = options.fetchImpl ?? fetch
  const retry = normalizeRetry(options.retry)
  const maxEventBytes = clampInteger(options.maxEventBytes, 1_024, 4_194_304, 1_048_576)
  let isClosed = false
  let cursor = normalizeEventId(options.lastEventId || '')
  let activeAbort: AbortController | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let connectionCount = 0
  let retryAttempt = 0
  let resolveFinished!: (reason: MonitorConversationStreamCloseReason) => void
  const finished = new Promise<MonitorConversationStreamCloseReason>((resolve) => { resolveFinished = resolve })

  const externalAbort = (): void => closeInternal('cancelled')
  options.signal?.addEventListener('abort', externalAbort, { once: true })

  function notifyState(state: MonitorConversationStreamConnectionState): void {
    options.onStateChange?.({ state, attempt: retryAttempt, lastEventId: cursor })
  }

  function closeInternal(reason: MonitorConversationStreamCloseReason): void {
    if (isClosed) return
    isClosed = true
    if (timer !== null) clearTimeout(timer)
    timer = null
    activeAbort?.abort()
    activeAbort = null
    options.signal?.removeEventListener('abort', externalAbort)
    notifyState('closed')
    resolveFinished(reason)
  }

  async function connect(): Promise<void> {
    if (isClosed) return
    notifyState(connectionCount ? 'reconnecting' : 'connecting')
    activeAbort = new AbortController()
    try {
      const headers = new Headers(options.headers)
      headers.set('Accept', 'text/event-stream')
      headers.set('Cache-Control', 'no-cache')
      if (cursor) headers.set('Last-Event-ID', cursor)
      const response = await fetchImpl(String(await resolveUrl(options.url)), {
        method: 'GET',
        headers,
        credentials: options.credentials ?? 'include',
        cache: 'no-store',
        signal: activeAbort.signal,
      })
      if (!response.ok || !response.body) throw new StreamConnectionError(response.status)
      connectionCount += 1
      notifyState('open')
      if (connectionCount > 1) {
        options.onReconnect?.({ state: 'open', attempt: retryAttempt, lastEventId: cursor })
      }
      let receivedEvent = false
      await consumeSse(response.body, maxEventBytes, (block) => {
        if (isClosed) return
        if (block.id) cursor = normalizeEventId(block.id) || cursor
        if (!block.data) return
        let event: MonitorConversationStreamEvent | null = null
        try {
          event = parseMonitorConversationStreamEvent(block, options.conversationId || '')
        } catch {
          options.onError?.({ code: 'invalid_event', message: invalidEventMessage, recoverable: true })
          return
        }
        if (heartbeatTypes.has(event.rawType.toLowerCase())) {
          if (!block.id) cursor = event.id
          return
        }
        cursor = event.id
        receivedEvent = true
        retryAttempt = 0
        options.onEvent(event)
        if ((options.closeOnTerminalEvent ?? true) && terminalTypes.has(event.rawType)) {
          closeInternal('terminal')
        }
      })
      if (isClosed) return
      if (receivedEvent) retryAttempt = 0
      scheduleReconnect()
    } catch (reason) {
      if (isClosed || isAbortError(reason)) return
      scheduleReconnect()
    }
  }

  function scheduleReconnect(): void {
    if (isClosed) return
    retryAttempt += 1
    if (retryAttempt > retry.maxRetries) {
      options.onError?.({
        code: 'retry_exhausted',
        message: '监控诊断实时连接重试次数已用完。',
        recoverable: false,
      })
      closeInternal('failed')
      return
    }
    options.onError?.({ code: 'connection_unavailable', message: connectionErrorMessage, recoverable: true })
    notifyState('reconnecting')
    const delay = Math.min(
      retry.maxDelayMs,
      Math.round(retry.initialDelayMs * (retry.multiplier ** Math.max(0, retryAttempt - 1))),
    )
    timer = setTimeout(() => {
      timer = null
      void connect()
    }, delay)
  }

  if (options.signal?.aborted) externalAbort()
  else void connect()

  return {
    finished,
    get closed() { return isClosed },
    get lastEventId() { return cursor },
    close: () => closeInternal('closed'),
    cancel: () => closeInternal('cancelled'),
  }
}

export function parseMonitorConversationStreamEvent(
  block: SseBlock,
  fallbackConversationId = '',
): MonitorConversationStreamEvent {
  const raw = JSON.parse(block.data) as unknown
  if (!isPlainObject(raw)) throw new Error(invalidEventMessage)
  const embeddedPayload = isPlainObject(raw.payload)
    ? raw.payload
    : isPlainObject(raw.data) ? raw.data : null
  const payload = embeddedPayload ? snapshotRecord(embeddedPayload) : snapshotRecord(stripEnvelope(raw))
  const rawType = firstString(raw.type, raw.eventType, block.event)
  if (!rawType) throw new Error(invalidEventMessage)
  const normalizedRawType = rawType === 'tool.succeeded' ? 'tool.completed' : rawType
  const type = knownEventTypes.has(normalizedRawType)
    ? normalizedRawType as MonitorConversationStreamEventType
    : 'unknown'
  const id = normalizeEventId(firstString(block.id, raw.eventId, raw.id))
  if (!id) throw new Error(invalidEventMessage)
  return Object.freeze({
    id,
    type,
    rawType: normalizedRawType,
    conversationId: firstString(raw.conversationId, payload.conversationId, fallbackConversationId),
    // The stream reducer is scoped to the durable turn-run. Terminal frames
    // may also carry the persisted assistant turnId, which must not replace
    // the run identity or the client would discard its own completion event.
    turnId: firstString(raw.turnRunId, payload.turnRunId, raw.turnId, payload.turnId),
    createdAt: firstString(raw.createdAt, raw.occurredAt, payload.createdAt),
    payload,
  })
}

async function consumeSse(
  stream: ReadableStream<Uint8Array>,
  maxEventBytes: number,
  onBlock: (block: SseBlock) => void,
): Promise<void> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let event = ''
  let id = ''
  let data: string[] = []
  let eventBytes = 0

  function dispatch(): void {
    if (id || data.length) onBlock({ event: event || 'message', data: data.join('\n'), id })
    event = ''
    id = ''
    data = []
    eventBytes = 0
  }

  function processLine(line: string): void {
    if (!line) { dispatch(); return }
    if (line.startsWith(':')) return
    const separator = line.indexOf(':')
    const field = separator < 0 ? line : line.slice(0, separator)
    let value = separator < 0 ? '' : line.slice(separator + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'event') event = value
    else if (field === 'id' && !value.includes('\0')) id = value
    else if (field === 'data') {
      eventBytes += new TextEncoder().encode(value).byteLength
      if (eventBytes > maxEventBytes) throw new Error('sse_event_too_large')
      data.push(value)
    }
  }

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      while (true) {
        const newline = buffer.indexOf('\n')
        if (newline < 0) break
        const line = buffer.slice(0, newline).replace(/\r$/, '')
        buffer = buffer.slice(newline + 1)
        processLine(line)
      }
      if (buffer.length > maxEventBytes * 2) throw new Error('sse_buffer_too_large')
    }
    buffer += decoder.decode()
    if (buffer) processLine(buffer.replace(/\r$/, ''))
    dispatch()
  } finally {
    reader.releaseLock()
  }
}

function normalizeRetry(value: MonitorConversationStreamRetryOptions | undefined): Required<MonitorConversationStreamRetryOptions> {
  return {
    initialDelayMs: clampInteger(value?.initialDelayMs, 0, 60_000, 750),
    maxDelayMs: clampInteger(value?.maxDelayMs, 0, 120_000, 10_000),
    multiplier: clampNumber(value?.multiplier, 1, 10, 1.8),
    maxRetries: clampInteger(value?.maxRetries, 0, 100_000, 20),
  }
}

async function resolveUrl(
  value: OpenMonitorConversationStreamOptions['url'],
): Promise<string | URL> {
  return typeof value === 'function' ? value() : value
}

function stripEnvelope(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([key]) => ![
    'id', 'eventId', 'type', 'eventType', 'conversationId', 'turnId', 'createdAt',
  ].includes(key)))
}

function snapshotRecord(value: Record<string, unknown>): Readonly<Record<string, unknown>> {
  return Object.freeze({ ...value })
}

function firstString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim()
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value)
  }
  return ''
}

function normalizeEventId(value: string): string {
  const normalized = value.trim()
  return normalized && normalized.length <= 512 && !/[\r\n\0]/.test(normalized) ? normalized : ''
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isAbortError(value: unknown): boolean {
  return value instanceof DOMException && value.name === 'AbortError'
}

function clampInteger(value: unknown, minimum: number, maximum: number, fallback: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value)
    ? Math.max(minimum, Math.min(maximum, value))
    : fallback
}

function clampNumber(value: unknown, minimum: number, maximum: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(minimum, Math.min(maximum, value))
    : fallback
}

class StreamConnectionError extends Error {
  constructor(readonly status: number) {
    super('monitor_conversation_stream_unavailable')
  }
}
