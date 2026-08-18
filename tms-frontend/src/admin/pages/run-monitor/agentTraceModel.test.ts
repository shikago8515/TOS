import { describe, expect, it } from 'vitest'

import { buildAgentTimeline } from './agentTraceModel'
import type { AgentTrace } from './runMonitorTypes'

function makeTrace(): AgentTrace {
  return {
    taskId: 'task-1', traceId: 'trace-1', correlationId: 'run-1', provider: 'model-a',
    status: 'succeeded', mode: 'analysis', question: '',
    createdAt: '2026-08-13T00:00:00.000Z', updatedAt: '2026-08-13T00:00:04.000Z',
    attempts: [{
      attempt: 1, provider: 'model-a', status: 'succeeded',
      startedAt: '2026-08-13T00:00:01.000Z', finishedAt: '2026-08-13T00:00:03.000Z',
      durationMs: 2000, errorCode: '', retryable: false,
    }],
    events: [
      { eventId: 1, type: 'task.queued', createdAt: '2026-08-13T00:00:00.000Z', details: {} },
      { eventId: 2, type: 'task.started', createdAt: '2026-08-13T00:00:00.500Z', details: {} },
      { eventId: 3, type: 'tool.started', createdAt: '2026-08-13T00:00:02.000Z', details: { tool: 'local_helper.search_evidence' } },
      { eventId: 4, type: 'tool.succeeded', createdAt: '2026-08-13T00:00:02.500Z', details: { tool: 'local_helper.search_evidence' } },
      { eventId: 5, type: 'task.succeeded', createdAt: '2026-08-13T00:00:04.000Z', details: {} },
    ],
    result: {
      attempts: 1,
      providerMetadata: { mode: 'model', toolAccess: true, localEvidencePages: 2, localEvidenceStatuses: ['ok'] },
      summary: 'done', category: 'automation', evidence: [],
    },
    error: null,
  }
}

describe('buildAgentTimeline', () => {
  it('shows a single ordered task, attempt, tool, and result chain', () => {
    expect(buildAgentTimeline(makeTrace()).map((event) => event.type)).toEqual([
      'task.queued',
      'task.started',
      'attempt.started',
      'tool.started',
      'tool.succeeded',
      'attempt.succeeded',
      'task.succeeded',
      'result.ready',
    ])
  })

  it('does not synthesize duplicate attempt events supplied by the backend', () => {
    const trace = makeTrace()
    trace.events.push({
      eventId: 6,
      type: 'attempt.started',
      createdAt: '2026-08-13T00:00:01.000Z',
      details: { attempt: 1 },
    })
    expect(buildAgentTimeline(trace).filter((event) => event.type === 'attempt.started')).toHaveLength(1)
  })

  it('preserves repeated tools and unknown events that share the same type', () => {
    const trace = makeTrace()
    trace.events.push(
      { eventId: 7, type: 'tool.started', createdAt: '2026-08-13T00:00:02.600Z', details: { tool: 'second.tool' } },
      { eventId: 8, type: 'provider.note', createdAt: '2026-08-13T00:00:02.700Z', details: {} },
      { eventId: 9, type: 'provider.note', createdAt: '2026-08-13T00:00:02.800Z', details: {} },
    )
    const timeline = buildAgentTimeline(trace)
    expect(timeline.filter((event) => event.type === 'tool.started')).toHaveLength(2)
    expect(timeline.filter((event) => event.type === 'provider.note')).toHaveLength(2)
  })
})
