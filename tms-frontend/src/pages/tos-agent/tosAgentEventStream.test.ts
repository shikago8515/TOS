import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { buildBackendEventStreamUrl } from '../../shared/api/backendClient'
import { agentEventTypes } from './tosAgentModel'
import { openAgentEventStream } from './tosAgentEventStream'

vi.mock('../../shared/api/backendClient', () => ({
  buildBackendEventStreamUrl: vi.fn(),
}))

type StreamListener = (event: MessageEvent<string>) => void

class FakeEventSource {
  static instances: FakeEventSource[] = []

  readonly url: string
  readonly listeners = new Map<string, StreamListener[]>()
  readonly close = vi.fn()
  onmessage: StreamListener | null = null
  onerror: ((event: Event) => void) | null = null
  onopen: ((event: Event) => void) | null = null

  constructor(url: string) {
    this.url = url
    FakeEventSource.instances.push(this)
  }

  addEventListener(type: string, listener: EventListenerOrEventListenerObject | null): void {
    if (typeof listener !== 'function') return
    const wrapped: StreamListener = (event) => listener(event)
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), wrapped])
  }

  emitNamed(type: string, data: string): void {
    const event = new MessageEvent<string>(type, { data })
    this.listeners.get(type)?.forEach((listener) => listener(event))
  }
}

const validEvent = JSON.stringify({
  eventId: 8,
  threadId: 'b'.repeat(32),
  runId: 'a'.repeat(32),
  eventType: 'plan_saved',
  payload: { planVersion: 2 },
  createdAt: '2026-08-14T00:00:02Z',
})

describe('openAgentEventStream', () => {
  beforeEach(() => {
    FakeEventSource.instances = []
    vi.mocked(buildBackendEventStreamUrl).mockReset()
    vi.mocked(buildBackendEventStreamUrl).mockResolvedValue(
      'http://218.240.184.58/tos/desktop-api/api/agent/threads/thread/events',
    )
    vi.stubGlobal('EventSource', FakeEventSource)
    vi.stubGlobal('window', { location: { href: 'http://127.0.0.1:5174/#/agent' } })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('uses a remote encoded stream URL, appends a valid cursor, and registers every named event', async () => {
    const onEvent = vi.fn()
    await openAgentEventStream('thread/id', 7, { onEvent })

    expect(buildBackendEventStreamUrl).toHaveBeenCalledWith(
      '/api/agent/threads/thread%2Fid/events',
      'remote',
    )
    const source = FakeEventSource.instances[0]
    expect(source?.url).toBe(
      'http://218.240.184.58/tos/desktop-api/api/agent/threads/thread/events?after_event_id=7',
    )
    expect([...source!.listeners.keys()].sort()).toEqual([...agentEventTypes].sort())
    expect(source?.onmessage).toBeTypeOf('function')
  })

  it('parses named and unnamed compatibility events before handing them to the caller', async () => {
    const onEvent = vi.fn()
    await openAgentEventStream('thread', 0, { onEvent })
    const source = FakeEventSource.instances[0]!

    source.emitNamed('plan_saved', validEvent)
    source.onmessage?.(new MessageEvent<string>('message', { data: validEvent }))

    expect(onEvent).toHaveBeenCalledTimes(2)
    expect(onEvent).toHaveBeenNthCalledWith(1, expect.objectContaining({
      eventId: 8,
      eventType: 'plan_saved',
    }))
  })

  it('reports only fixed safe messages for malformed data and connection errors', async () => {
    const onError = vi.fn()
    await openAgentEventStream('thread', 0, { onEvent: vi.fn(), onError })
    const source = FakeEventSource.instances[0]!

    source.emitNamed('plan_saved', '<html>token=secret</html>')
    source.onerror?.(new Event('error'))

    expect(onError).toHaveBeenNthCalledWith(1, 'Agent 事件数据无效。')
    expect(onError).toHaveBeenNthCalledWith(
      2,
      'TOS Agent 事件连接暂时不可用，请稍后重试。',
    )
    expect(JSON.stringify(onError.mock.calls)).not.toContain('secret')
  })

  it('does not misreport a caller exception as malformed persisted data', async () => {
    const onError = vi.fn()
    const onEvent = vi.fn(() => { throw new Error('consumer failed') })
    await openAgentEventStream('thread', 0, { onEvent, onError })

    expect(() => FakeEventSource.instances[0]!.emitNamed('plan_saved', validEvent)).toThrow(
      'consumer failed',
    )
    expect(onError).not.toHaveBeenCalled()
  })

  it('rejects invalid cursors and URL builder failures before constructing EventSource', async () => {
    for (const cursor of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(
        openAgentEventStream('thread', cursor, { onEvent: vi.fn() }),
      ).rejects.toThrow('事件游标无效。')
    }
    expect(FakeEventSource.instances).toHaveLength(0)

    vi.mocked(buildBackendEventStreamUrl).mockRejectedValueOnce(new Error('builder failed'))
    await expect(
      openAgentEventStream('thread', 0, { onEvent: vi.fn() }),
    ).rejects.toThrow('TOS Agent 事件连接暂时不可用，请稍后重试。')
    expect(FakeEventSource.instances).toHaveLength(0)
  })

  it('returns an idempotent close function scoped to its own source', async () => {
    const closeFirst = await openAgentEventStream('thread-1', 0, { onEvent: vi.fn() })
    const closeSecond = await openAgentEventStream('thread-2', 0, { onEvent: vi.fn() })

    closeFirst()
    closeFirst()

    expect(FakeEventSource.instances[0]?.close).toHaveBeenCalledTimes(1)
    expect(FakeEventSource.instances[1]?.close).not.toHaveBeenCalled()
    closeSecond()
    expect(FakeEventSource.instances[1]?.close).toHaveBeenCalledTimes(1)
  })

  it('delivers no named, unnamed, error, or reconnect callback after close', async () => {
    const handlers = {
      onEvent: vi.fn(),
      onError: vi.fn(),
      onReconnect: vi.fn(),
    }
    const close = await openAgentEventStream('thread', 0, handlers)
    const source = FakeEventSource.instances[0]!

    close()
    close()
    source.emitNamed('plan_saved', validEvent)
    source.onmessage?.(new MessageEvent<string>('message', { data: validEvent }))
    source.onerror?.(new Event('error'))
    source.onopen?.(new Event('open'))

    expect(handlers.onEvent).not.toHaveBeenCalled()
    expect(handlers.onError).not.toHaveBeenCalled()
    expect(handlers.onReconnect).not.toHaveBeenCalled()
    expect(source.close).toHaveBeenCalledTimes(1)
  })
})
