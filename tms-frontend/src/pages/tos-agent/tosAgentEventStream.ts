import { buildBackendEventStreamUrl } from '../../shared/api/backendClient'
import type { AgentEvent } from './tosAgentModel'
import { agentEventTypes, parseAgentEvent } from './tosAgentModel'
import { tosAgentBackendTarget } from './tosAgentBackend'

export interface AgentEventHandlers {
  readonly onEvent: (event: AgentEvent) => void
  readonly onError?: (message: string) => void
  readonly onReconnect?: () => void
}

const invalidCursorMessage = '事件游标无效。'
const invalidEventMessage = 'Agent 事件数据无效。'
const eventConnectionErrorMessage = 'TOS Agent 事件连接暂时不可用，请稍后重试。'

export async function openAgentEventStream(
  threadId: string,
  afterEventId: number,
  handlers: AgentEventHandlers,
): Promise<() => void> {
  if (!Number.isSafeInteger(afterEventId) || afterEventId < 0) {
    throw new Error(invalidCursorMessage)
  }

  let streamUrl: string
  try {
    streamUrl = await buildBackendEventStreamUrl(
      `/api/agent/threads/${encodeURIComponent(threadId)}/events`,
      tosAgentBackendTarget,
    )
  } catch {
    throw new Error(eventConnectionErrorMessage)
  }

  let source: EventSource
  try {
    const url = new URL(streamUrl, window.location.href)
    if (afterEventId > 0) {
      url.searchParams.set('after_event_id', String(afterEventId))
    }
    source = new EventSource(url.toString())
  } catch {
    throw new Error(eventConnectionErrorMessage)
  }

  let closed = false
  const handleEvent = (event: Event): void => {
    if (closed) return
    let parsedEvent: AgentEvent
    try {
      parsedEvent = parseAgentEvent(readEventData(event))
    } catch {
      handlers.onError?.(invalidEventMessage)
      return
    }
    handlers.onEvent(parsedEvent)
  }

  for (const eventType of agentEventTypes) {
    source.addEventListener(eventType, handleEvent)
  }
  source.onmessage = (event) => {
    if (closed) return
    handleEvent(event)
  }
  source.onerror = () => {
    if (closed) return
    handlers.onError?.(eventConnectionErrorMessage)
  }
  if (handlers.onReconnect) {
    source.onopen = () => {
      if (closed) return
      handlers.onReconnect?.()
    }
  }

  return () => {
    if (closed) return
    closed = true
    source.close()
  }
}

function readEventData(event: Event): unknown {
  if (!('data' in event)) return undefined
  return (event as Event & { readonly data: unknown }).data
}
