import { describe, expect, it } from 'vitest'

import type {
  AgentEvent,
  AgentTaskRun,
  AgentThread,
  AgentThreadSummary,
  ConfirmationCredential,
} from './tosAgentModel'
import {
  applyAgentEvent,
  applyAgentThreadSnapshot,
  clearConfirmation,
  consumeConfirmation,
  createInitialTosAgentPageState,
  parseAgentEvent,
  parseAgentThreadSummaries,
  rememberConfirmation,
} from './tosAgentModel'

const runId = 'a'.repeat(32)
const threadId = 'b'.repeat(32)
const messageId = 'c'.repeat(32)

function runFixture(overrides: Partial<AgentTaskRun> = {}): AgentTaskRun {
  return {
    runId,
    threadId,
    messageId,
    goal: '核对发票',
    attachmentIds: [],
    status: 'awaiting_confirmation',
    planVersion: 2,
    plan: {
      planVersion: 2,
      toolName: 'execute_jessca_invoice_check',
      attachmentIds: [],
      normalizedArguments: {},
      steps: ['检查输入'],
      expectedArtifacts: ['核对结果'],
      warnings: [],
    },
    toolCalls: [],
    artifacts: [],
    createdAt: '2026-08-14T00:00:00Z',
    updatedAt: '2026-08-14T00:00:01Z',
    ...overrides,
  }
}

function eventFixture(eventId = 7): AgentEvent {
  return {
    eventId,
    threadId,
    runId,
    eventType: 'analysis_started',
    payload: { phase: 'classification', indices: [1, 2] },
    createdAt: '2026-08-14T00:00:02Z',
  }
}

function threadFixture(runs: readonly AgentTaskRun[]): AgentThread {
  return {
    threadId,
    title: '发票核对',
    messages: [],
    attachments: [],
    runs,
    createdAt: '2026-08-14T00:00:00Z',
    updatedAt: '2026-08-14T00:00:02Z',
  }
}

function validSummary(index = 0): Record<string, unknown> {
  return {
    threadId: index.toString(16).padStart(32, '0'),
    title: `会话 ${index}`,
    updatedAt: '2026-08-17T10:00:00+08:00',
    latestRunStatus: null,
  }
}

describe('tosAgentModel', () => {
  it('parses, copies and deeply freezes safe thread summaries', () => {
    const source = {
      ...validSummary(10),
      title: '核对发票',
      latestRunStatus: 'awaiting_confirmation',
    }

    const parsed = parseAgentThreadSummaries([source])
    source.title = '后续篡改'

    expect(parsed).toEqual([{
      threadId: 'a'.padStart(32, '0'),
      title: '核对发票',
      updatedAt: '2026-08-17T10:00:00+08:00',
      latestRunStatus: 'awaiting_confirmation',
    } satisfies AgentThreadSummary])
    expect(Object.isFrozen(parsed)).toBe(true)
    expect(Object.isFrozen(parsed[0])).toBe(true)
  })

  it.each([
    [{ ...validSummary(1), messages: [] }],
    [{ ...validSummary(1), threadId: 'bad' }],
    [{ ...validSummary(1), title: '   ' }],
    [{ ...validSummary(1), updatedAt: '' }],
    [{ ...validSummary(1), latestRunStatus: 'unknown' }],
    Array.from({ length: 51 }, (_, index) => validSummary(index)),
    null,
  ])('rejects unsafe thread summary payload %#', (payload) => {
    expect(() => parseAgentThreadSummaries(payload)).toThrow('历史对话数据无效。')
  })

  it('parses a valid persisted event and rejects malformed event boundaries', () => {
    const serialized = JSON.stringify(eventFixture())
    expect(parseAgentEvent(serialized)).toEqual(eventFixture())

    const invalidEvents: unknown[] = [
      { ...eventFixture(), eventType: 'model_secret' },
      { ...eventFixture(), eventId: 0 },
      { ...eventFixture(), eventId: -1 },
      { ...eventFixture(), eventId: Number.NaN },
      { ...eventFixture(), threadId: 12 },
      { ...eventFixture(), runId: {} },
      { ...eventFixture(), createdAt: null },
      { ...eventFixture(), payload: 'not-an-object' },
      { ...eventFixture(), payload: { invalid: Number.NaN } },
      { ...eventFixture(), payload: { confirmationToken: 'must-not-enter-state' } },
      [],
      null,
      '<html>token=secret</html>',
    ]

    for (const invalidEvent of invalidEvents) {
      expect(() => parseAgentEvent(invalidEvent)).toThrow('Agent 事件数据无效。')
    }
  })

  it('copies and deeply freezes parsed JSON so later source mutation cannot alter timeline state', () => {
    const nested = { label: '已验证' }
    const entries = [nested]
    const payload: Record<string, unknown> = { nested, entries }
    const source = {
      ...eventFixture(),
      payload,
    }

    const parsed = parseAgentEvent(source)
    const state = applyAgentEvent(createInitialTosAgentPageState(), parsed)
    nested.label = '已篡改'
    entries.push({ label: '后注入' })
    payload.confirmationToken = 'late-secret'

    expect(parsed.payload).toEqual({
      nested: { label: '已验证' },
      entries: [{ label: '已验证' }],
    })
    expect(state.timeline[0]).toBe(parsed)
    expect(JSON.stringify(state)).not.toContain('late-secret')
    expect(Object.isFrozen(parsed)).toBe(true)
    expect(Object.isFrozen(parsed.payload)).toBe(true)
    expect(Object.isFrozen(parsed.payload.nested)).toBe(true)
    expect(Object.isFrozen(parsed.payload.entries)).toBe(true)
  })

  it('accepts null-prototype JSON payloads while rejecting circular JSON graphs', () => {
    const nullPrototypePayload = Object.create(null) as Record<string, unknown>
    nullPrototypePayload.status = 'safe'
    expect(parseAgentEvent({ ...eventFixture(), payload: nullPrototypePayload }).payload).toEqual({
      status: 'safe',
    })

    const circularPayload: Record<string, unknown> = {}
    circularPayload.self = circularPayload
    expect(() => parseAgentEvent({ ...eventFixture(), payload: circularPayload })).toThrow(
      'Agent 事件数据无效。',
    )
  })

  it('preserves prototype-like JSON keys as frozen own data without creating inherited values', () => {
    const sourcePayload = JSON.parse(
      '{"__proto__":{"phase":"inherited-phase"},"constructor":{"safe":true},"prototype":{"x":1},"safe":true}',
    ) as Record<string, unknown>
    const parsed = parseAgentEvent({ ...eventFixture(), payload: sourcePayload })

    expect(Object.getPrototypeOf(parsed.payload)).toBeNull()
    expect(Object.hasOwn(parsed.payload, '__proto__')).toBe(true)
    expect(Object.hasOwn(parsed.payload, 'constructor')).toBe(true)
    expect(Object.hasOwn(parsed.payload, 'prototype')).toBe(true)
    expect(Object.hasOwn(parsed.payload, 'phase')).toBe(false)
    expect(parsed.payload.phase).toBeUndefined()
    expect(JSON.stringify(parsed.payload)).toBe(
      '{"__proto__":{"phase":"inherited-phase"},"constructor":{"safe":true},"prototype":{"x":1},"safe":true}',
    )
    expect(Object.isFrozen(parsed.payload)).toBe(true)
    expect(Object.isFrozen(parsed.payload.__proto__)).toBe(true)
    expect(Object.getPrototypeOf(parsed.payload.__proto__ as object)).toBeNull()

    const sourcePrototype = sourcePayload.__proto__ as Record<string, unknown>
    sourcePrototype.phase = 'changed-after-parse'
    sourcePayload.safe = false
    expect(JSON.stringify(parsed.payload)).toBe(
      '{"__proto__":{"phase":"inherited-phase"},"constructor":{"safe":true},"prototype":{"x":1},"safe":true}',
    )
  })

  it('deduplicates replayed and out-of-order events while preserving the original state reference', () => {
    const initial = createInitialTosAgentPageState()
    const once = applyAgentEvent(initial, eventFixture())

    expect(once.timeline).toEqual([eventFixture()])
    expect(once.lastEventId).toBe(7)
    expect(applyAgentEvent(once, eventFixture())).toBe(once)
    expect(applyAgentEvent(once, eventFixture(6))).toBe(once)
  })

  it('applies a thread snapshot without changing the persisted event cursor', () => {
    const firstRun = runFixture({ runId: 'd'.repeat(32), status: 'succeeded' })
    const latestRun = runFixture()
    const withEvent = applyAgentEvent(createInitialTosAgentPageState(), eventFixture())
    const next = applyAgentThreadSnapshot(withEvent, threadFixture([firstRun, latestRun]))

    expect(next.thread?.threadId).toBe(threadId)
    expect(next.currentRun).toBe(latestRun)
    expect(next.timeline).toBe(withEvent.timeline)
    expect(next.lastEventId).toBe(7)
  })

  it('invalidates an old Run credential when a new snapshot replaces its object', () => {
    const oldRun = runFixture()
    rememberConfirmation(oldRun, {
      runId,
      planVersion: 2,
      confirmationToken: 'old-token',
    })

    applyAgentThreadSnapshot(
      { ...createInitialTosAgentPageState(), currentRun: oldRun },
      threadFixture([{ ...oldRun }]),
    )

    expect(consumeConfirmation(oldRun)).toBeNull()
  })

  it('keeps matching confirmation credentials private and consumes them only once', () => {
    const run = runFixture()
    const credential: ConfirmationCredential = {
      runId,
      planVersion: 2,
      confirmationToken: 'one-time-secret',
    }

    expect(rememberConfirmation(run, credential)).toBe(run)
    expect(JSON.stringify(run)).not.toContain('one-time-secret')
    expect({ ...run }).not.toHaveProperty('confirmationToken')
    expect(consumeConfirmation(run)).toEqual(credential)
    expect(consumeConfirmation(run)).toBeNull()
  })

  it('rejects stale credentials and never transfers a credential to another Run object', () => {
    const run = runFixture()
    expect(() => rememberConfirmation(run, {
      runId: 'e'.repeat(32),
      planVersion: 2,
      confirmationToken: 'wrong-run',
    })).toThrow('当前状态或确认信息已失效。')
    expect(() => rememberConfirmation(run, {
      runId,
      planVersion: 3,
      confirmationToken: 'wrong-version',
    })).toThrow('当前状态或确认信息已失效。')
    expect(() => rememberConfirmation(runFixture({ status: 'needs_input' }), {
      runId,
      planVersion: 2,
      confirmationToken: 'wrong-status',
    })).toThrow('当前状态或确认信息已失效。')

    rememberConfirmation(run, {
      runId,
      planVersion: 2,
      confirmationToken: 'private-token',
    })
    expect(consumeConfirmation({ ...run })).toBeNull()
    clearConfirmation(run)
    expect(consumeConfirmation(run)).toBeNull()
  })
})
