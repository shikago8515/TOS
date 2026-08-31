import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  openMonitorConversationEventStream,
  parseMonitorConversationStreamEvent,
} from './monitorConversationStream'

const encoder = new TextEncoder()

function sseResponse(body: string): Response {
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      const midpoint = Math.max(1, Math.floor(body.length / 2))
      controller.enqueue(encoder.encode(body.slice(0, midpoint)))
      controller.enqueue(encoder.encode(body.slice(midpoint)))
      controller.close()
    },
  }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

describe('monitor conversation SSE client', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('sends Last-Event-ID, joins multiline data, ignores heartbeats, and closes on terminal event', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(sseResponse([
      'id: 42',
      'event: heartbeat',
      'data: {"eventId":"42","type":"heartbeat"}',
      '',
      'id: 43',
      'event: assistant.completed',
      'data: {"eventId":"43","type":"assistant.completed",',
      'data: "conversationId":"conversation-1","turnId":"turn-1","payload":{"content":"完成"}}',
      '',
      'id: 44',
      'event: turn.completed',
      'data: {"eventId":"44","type":"turn.completed","conversationId":"conversation-1","turnId":"turn-1","payload":{}}',
      '',
      '',
    ].join('\n')))
    const events: string[] = []
    const controller = openMonitorConversationEventStream({
      url: 'http://127.0.0.1:8000/api/monitor/conversations/conversation-1/events',
      conversationId: 'conversation-1',
      lastEventId: '41',
      fetchImpl,
      onEvent: (event) => events.push(`${event.id}:${event.rawType}`),
    })

    await expect(controller.finished).resolves.toBe('terminal')
    const init = fetchImpl.mock.calls[0]?.[1]
    expect(new Headers(init?.headers).get('Last-Event-ID')).toBe('41')
    expect(init).toMatchObject({ credentials: 'include', cache: 'no-store' })
    expect(events).toEqual(['43:assistant.completed', '44:turn.completed'])
    expect(controller.lastEventId).toBe('44')
    expect(controller.closed).toBe(true)
  })

  it('reconnects after EOF using the latest cursor and reports the restored connection', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(sseResponse([
        'id: 1',
        'event: tool.started',
        'data: {"type":"tool.started","conversationId":"conversation-1","turnId":"turn-1","payload":{"callId":"call-1","tool":"read_log"}}',
        '',
        '',
      ].join('\n')))
      .mockResolvedValueOnce(sseResponse([
        'id: 2',
        'event: tool.completed',
        'data: {"type":"tool.completed","conversationId":"conversation-1","turnId":"turn-1","payload":{"callId":"call-1"}}',
        '',
        'id: 3',
        'event: turn.completed',
        'data: {"type":"turn.completed","conversationId":"conversation-1","turnId":"turn-1","payload":{}}',
        '',
        '',
      ].join('\n')))
    const onReconnect = vi.fn()
    const events: string[] = []
    const controller = openMonitorConversationEventStream({
      url: () => 'http://127.0.0.1:8000/events',
      fetchImpl,
      retry: { initialDelayMs: 0, maxDelayMs: 0, maxRetries: 2 },
      onReconnect,
      onEvent: (event) => events.push(event.rawType),
    })

    await expect(controller.finished).resolves.toBe('terminal')
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(new Headers(fetchImpl.mock.calls[1]?.[1]?.headers).get('Last-Event-ID')).toBe('1')
    expect(onReconnect).toHaveBeenCalledWith(expect.objectContaining({ state: 'open', lastEventId: '1' }))
    expect(events).toEqual(['tool.started', 'tool.completed', 'turn.completed'])
  })

  it('ignores malformed events, continues the stream, and exposes only a safe error', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(sseResponse([
      'id: bad',
      'event: tool.started',
      'data: <html>secret-token</html>',
      '',
      'id: 2',
      'event: turn.failed',
      'data: {"type":"turn.failed","conversationId":"conversation-1","turnId":"turn-1","payload":{"reason":"helper_offline"}}',
      '',
      '',
    ].join('\n')))
    const onError = vi.fn()
    const onEvent = vi.fn()
    const controller = openMonitorConversationEventStream({
      url: '/events', fetchImpl, onError, onEvent,
    })

    await expect(controller.finished).resolves.toBe('terminal')
    expect(onEvent).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledWith({
      code: 'invalid_event',
      message: '监控诊断实时事件数据无效，已忽略。',
      recoverable: true,
    })
    expect(JSON.stringify(onError.mock.calls)).not.toContain('secret-token')
  })

  it('supports idempotent close and cancellation through an external AbortSignal', async () => {
    const requests: AbortSignal[] = []
    const fetchImpl = vi.fn<typeof fetch>((_url, init) => {
      requests.push(init?.signal as AbortSignal)
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
      })
    })
    const external = new AbortController()
    const controller = openMonitorConversationEventStream({
      url: '/events', fetchImpl, signal: external.signal, onEvent: vi.fn(), onError: vi.fn(),
    })
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1))

    external.abort()
    external.abort()
    await expect(controller.finished).resolves.toBe('cancelled')
    expect(requests[0]?.aborted).toBe(true)
    expect(controller.closed).toBe(true)
    controller.close()
  })

  it('cancels directly and never starts when the supplied signal is already aborted', async () => {
    const hangingFetch = vi.fn<typeof fetch>((_url, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
    }))
    const controller = openMonitorConversationEventStream({
      url: '/events', fetchImpl: hangingFetch, onEvent: vi.fn(),
    })
    await vi.waitFor(() => expect(hangingFetch).toHaveBeenCalledTimes(1))
    controller.cancel()
    controller.cancel()
    await expect(controller.finished).resolves.toBe('cancelled')

    const alreadyAborted = new AbortController()
    alreadyAborted.abort()
    const unusedFetch = vi.fn<typeof fetch>()
    const preCancelled = openMonitorConversationEventStream({
      url: '/events', fetchImpl: unusedFetch, signal: alreadyAborted.signal, onEvent: vi.fn(),
    })
    await expect(preCancelled.finished).resolves.toBe('cancelled')
    expect(unusedFetch).not.toHaveBeenCalled()
  })

  it('parses aliases and preserves unknown events for forward-compatible rendering', () => {
    expect(parseMonitorConversationStreamEvent({
      id: '7',
      event: 'tool.succeeded',
      data: '{"conversationId":"conversation-1","turnId":"turn-1","callId":"call-1"}',
    })).toMatchObject({ id: '7', type: 'tool.completed', rawType: 'tool.completed', payload: { callId: 'call-1' } })
    expect(parseMonitorConversationStreamEvent({
      id: '8', event: 'future.event', data: '{"payload":{"value":1}}',
    })).toMatchObject({ id: '8', type: 'unknown', rawType: 'future.event', payload: { value: 1 } })
  })

  it('recognizes safe model lifecycle events as first-class stream events', () => {
    expect(parseMonitorConversationStreamEvent({
      id: '9',
      event: 'model.completed',
      data: JSON.stringify({
        conversationId: 'conversation-1', turnId: 'turn-1',
        payload: {
          phase: 'grounded_answer', provider: 'deepseek', model: 'deepseek-v4-flash',
          status: 'succeeded', durationMs: 842,
          usage: { promptTokens: 31, completionTokens: 4, totalTokens: 35 },
        },
      }),
    })).toMatchObject({
      id: '9', type: 'model.completed', rawType: 'model.completed',
      payload: { provider: 'deepseek', model: 'deepseek-v4-flash', status: 'succeeded' },
    })
  })

  it('keeps the durable turn-run identity when a terminal frame also has a persisted turn id', () => {
    expect(parseMonitorConversationStreamEvent({
      id: 'run-1:9',
      event: 'turn.completed',
      data: JSON.stringify({
        type: 'turn.completed',
        conversationId: 'conversation-1',
        turnRunId: 'run-1',
        turnId: 'assistant-turn-9',
        payload: { result: { assistantTurn: { turnId: 'assistant-turn-9' } } },
      }),
    })).toMatchObject({ turnId: 'run-1', type: 'turn.completed' })
  })
})
