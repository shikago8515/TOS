import { describe, expect, it } from 'vitest'

import {
  applyMonitorConversationStreamEvent,
  cancelMonitorConversationStreamState,
  createMonitorConversationStreamState,
  orderedMonitorConversationStreamTools,
  type MonitorConversationStreamEvent,
} from './monitorConversationStreamModel'

function event(
  id: string,
  type: MonitorConversationStreamEvent['type'],
  payload: Record<string, unknown> = {},
  overrides: Partial<MonitorConversationStreamEvent> = {},
): MonitorConversationStreamEvent {
  return {
    id,
    type,
    rawType: type,
    conversationId: 'conversation-1',
    turnId: 'turn-1',
    createdAt: `2026-08-30T01:00:0${id}.000Z`,
    payload,
    ...overrides,
  }
}

describe('monitor conversation stream reducer', () => {
  it('updates a tool in place from started to completed and preserves sibling identity', () => {
    const initial = createMonitorConversationStreamState('conversation-1', 'turn-1')
    const withFirst = applyMonitorConversationStreamEvent(initial, event('1', 'tool.started', {
      callId: 'call-1', tool: 'helper.read_log_file', summary: '读取运行日志', input: { component: 'shipping' },
    }))
    const withSecond = applyMonitorConversationStreamEvent(withFirst, event('2', 'tool.started', {
      callId: 'call-2', tool: 'diagnostic.analyze',
    }))
    const sibling = withSecond.toolsById['call-2']
    const completed = applyMonitorConversationStreamEvent(withSecond, event('3', 'tool.completed', {
      callId: 'call-1', tool: 'helper.read_log_file', summary: '已读取日志文件', output: { returnedBytes: 2048 },
    }))

    expect(completed.toolOrder).toEqual(['call-1', 'call-2'])
    expect(completed.toolsById['call-1']).toMatchObject({
      callId: 'call-1', status: 'completed', summary: '已读取日志文件', startedAt: '2026-08-30T01:00:01.000Z',
    })
    expect(completed.toolsById['call-1']?.input).toEqual({ component: 'shipping' })
    expect(completed.toolsById['call-2']).toBe(sibling)
    expect(orderedMonitorConversationStreamTools(completed).map((tool) => tool.callId)).toEqual(['call-1', 'call-2'])
  })

  it('projects tool failure without adding a duplicate row and ignores replayed events', () => {
    const initial = createMonitorConversationStreamState('conversation-1', 'turn-1')
    const started = applyMonitorConversationStreamEvent(initial, event('1', 'tool.started', {
      toolCallId: 'call-1', toolName: 'helper.read_log_file',
    }))
    const failedEvent = event('2', 'tool.failed', {
      toolCallId: 'call-1', errorMessage: '小助手当前离线', errorCode: 'helper_offline',
    })
    const failed = applyMonitorConversationStreamEvent(started, failedEvent)

    expect(failed.toolOrder).toEqual(['call-1'])
    expect(failed.toolsById['call-1']).toMatchObject({
      status: 'failed', summary: '小助手当前离线', error: '小助手当前离线',
    })
    expect(applyMonitorConversationStreamEvent(failed, failedEvent)).toBe(failed)
  })

  it('stores the completed assistant projection and settles the turn', () => {
    let state = createMonitorConversationStreamState('conversation-1', 'turn-1')
    state = applyMonitorConversationStreamEvent(state, event('0', 'turn.queued'))
    expect(state.status).toBe('queued')
    state = applyMonitorConversationStreamEvent(state, event('1', 'turn.started'))
    state = applyMonitorConversationStreamEvent(state, event('2', 'assistant.completed', {
      content: '已定位到日志文件中的超时错误。',
      assistantTurn: { turnId: 'assistant-1' },
      answer: { dataSource: 'helper_log_evidence' },
    }))
    state = applyMonitorConversationStreamEvent(state, event('3', 'turn.completed'))

    expect(state.status).toBe('completed')
    expect(state.assistant).toMatchObject({
      content: '已定位到日志文件中的超时错误。',
      turn: { turnId: 'assistant-1' },
      answer: { dataSource: 'helper_log_evidence' },
    })
    expect(state.lastEventId).toBe('3')
  })

  it('updates one real model invocation in place and keeps optional usage truthful', () => {
    let state = createMonitorConversationStreamState('conversation-1', 'turn-1')
    state = applyMonitorConversationStreamEvent(state, event('1', 'model.started', {
      phase: 'conversation', provider: 'deepseek', model: 'deepseek-v4-flash', status: 'running',
    }))

    expect(state.model).toMatchObject({
      provider: 'deepseek', model: 'deepseek-v4-flash', phase: 'conversation', status: 'running',
      startedAt: '2026-08-30T01:00:01.000Z', totalTokens: null,
    })

    state = applyMonitorConversationStreamEvent(state, event('2', 'model.completed', {
      phase: 'conversation', provider: 'deepseek', model: 'deepseek-v4-flash', status: 'succeeded',
      durationMs: 842.5,
      usage: { promptTokens: 31, completionTokens: 4, totalTokens: 35 },
    }))

    expect(state.model).toMatchObject({
      provider: 'deepseek', model: 'deepseek-v4-flash', status: 'succeeded', durationMs: 842.5,
      promptTokens: 31, completionTokens: 4, totalTokens: 35,
      startedAt: '2026-08-30T01:00:01.000Z', completedAt: '2026-08-30T01:00:02.000Z',
    })
  })

  it('does not invent usage and preserves explicit model unavailable state', () => {
    let state = createMonitorConversationStreamState('conversation-1', 'turn-1')
    state = applyMonitorConversationStreamEvent(state, event('1', 'model.started', {
      provider: 'deepseek', model: 'deepseek-v4-flash', status: 'running',
    }))
    state = applyMonitorConversationStreamEvent(state, event('2', 'model.completed', {
      provider: 'deepseek', model: 'deepseek-v4-flash', status: 'unavailable', reason: 'model_unavailable',
    }))

    expect(state.model).toMatchObject({
      status: 'unavailable', reason: 'model_unavailable', durationMs: null,
      promptTokens: null, completionTokens: null, totalTokens: null,
    })
  })

  it('keeps failed, cancelled, unknown, and cross-conversation states distinct', () => {
    const initial = createMonitorConversationStreamState('conversation-1', 'turn-1')
    const foreign = applyMonitorConversationStreamEvent(initial, event('1', 'turn.started', {}, {
      conversationId: 'conversation-2',
    }))
    expect(foreign).toBe(initial)

    const unknown = applyMonitorConversationStreamEvent(initial, event('2', 'unknown', { future: true }, {
      rawType: 'future.event',
    }))
    expect(unknown.unknownEvents).toHaveLength(1)

    const failed = applyMonitorConversationStreamEvent(unknown, event('3', 'turn.failed', {
      reason: '日志读取超时',
    }))
    expect(failed).toMatchObject({ status: 'failed', error: '日志读取超时' })
    expect(cancelMonitorConversationStreamState(failed)).toBe(failed)

    const cancelled = cancelMonitorConversationStreamState(initial, '2026-08-30T01:10:00Z')
    expect(cancelled).toMatchObject({ status: 'cancelled', completedAt: '2026-08-30T01:10:00Z', error: '' })
  })

  it('projects the safe nested failure code from a terminal Run Observer frame', () => {
    const state = applyMonitorConversationStreamEvent(
      createMonitorConversationStreamState('conversation-1', 'turn-1'),
      event('8', 'turn.failed', {
        error: { code: 'helper_offline', message: 'helper_offline' },
      }),
    )
    expect(state).toMatchObject({ status: 'failed', error: 'helper_offline' })
  })
})
