import { describe, expect, it } from 'vitest'

import { buildAgentFlow, buildAgentTraceToolRows, buildSourceToolRows } from './runMonitorWorkbenchModel'
import type { AgentTrace } from './runMonitorTypes'
import type { SourceInvestigationDetail } from './sourceInvestigationTypes'

function createTrace(input: Partial<AgentTrace> = {}): AgentTrace {
  return {
    taskId: 'task-1',
    traceId: 'trace-1',
    correlationId: 'run-1',
    provider: 'run-observer-analyzer',
    status: 'succeeded',
    mode: 'assistant',
    question: '为什么失败？',
    createdAt: '2026-08-14T03:00:00Z',
    updatedAt: '2026-08-14T03:00:01Z',
    attempts: [{
      attempt: 1,
      provider: 'run-observer-analyzer',
      status: 'succeeded',
      startedAt: '2026-08-14T03:00:00Z',
      finishedAt: '2026-08-14T03:00:01Z',
      durationMs: 950,
      errorCode: '',
      retryable: false,
    }],
    events: [
      { eventId: 1, type: 'task.queued', createdAt: '2026-08-14T03:00:00Z', details: {} },
      { eventId: 2, type: 'task.started', createdAt: '2026-08-14T03:00:00Z', details: { provider: 'run-observer-analyzer' } },
      { eventId: 3, type: 'tool.started', createdAt: '2026-08-14T03:00:00Z', details: { attempt: 1, tool: 'local_helper.search_evidence', argumentKeys: ['runId', 'component'] } },
      { eventId: 4, type: 'tool.succeeded', createdAt: '2026-08-14T03:00:00Z', details: { attempt: 1, tool: 'local_helper.search_evidence', durationMs: 23.4 } },
      { eventId: 5, type: 'task.succeeded', createdAt: '2026-08-14T03:00:01Z', details: { attempt: 1 } },
    ],
    result: {
      attempts: 1,
      providerMetadata: { mode: 'assistant', toolAccess: 'read-only-scoped', localEvidencePages: 1, localEvidenceStatuses: ['fulfilled'] },
      summary: '已完成分析',
      category: 'interactive',
      evidence: [],
    },
    error: null,
    ...input,
  }
}

describe('run monitor Harness-style Agent flow', () => {
  it('pairs one tool start and result into a stable expandable row', () => {
    const rows = buildAgentTraceToolRows(createTrace())

    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      id: 'trace-1:1:local_helper.search_evidence:1',
      title: '读取本机证据',
      state: 'ok',
      tool: 'local_helper.search_evidence',
      input: '参数字段：runId、component',
      output: '状态：已完成\n耗时：23 ms',
    })
  })

  it('keeps lifecycle events in the Think disclosure instead of faking tool calls', () => {
    const flow = buildAgentFlow(createTrace())

    expect(flow.state).toBe('ok')
    expect(flow.summary).toContain('已完成本轮分析')
    expect(flow.details.some((item) => item.includes('分析任务已排队'))).toBe(true)
    expect(flow.tools).toHaveLength(1)
  })

  it('shows a genuine running Think state before the first trace arrives', () => {
    expect(buildAgentFlow(null, true)).toMatchObject({
      state: 'running',
      summary: '正在结合当前记录深入分析…',
      tools: [],
    })
  })

  it('groups LuenThai progress updates by real tool phase', () => {
    const detail = {
      events: [
        { eventId: '1', sequence: 1, type: 'progress', occurredAt: '2026-08-14T03:00:00Z', details: { action: '', reason: '', retryCount: 0, agentId: 'agent-1', previousAgentId: '', actorId: '', progress: { phase: 'source-search', title: '正在搜索源码', tool: 'source.search', status: 'running' } } },
        { eventId: '2', sequence: 2, type: 'progress', occurredAt: '2026-08-14T03:00:01Z', details: { action: '', reason: '', retryCount: 0, agentId: 'agent-1', previousAgentId: '', actorId: '', progress: { phase: 'source-search', title: '源码搜索完成', tool: 'source.search', status: 'completed' } } },
        { eventId: '3', sequence: 3, type: 'completed', occurredAt: '2026-08-14T03:00:02Z', details: { action: 'done', reason: '', retryCount: 0, agentId: 'agent-1', previousAgentId: '', actorId: '' } },
      ],
    } as SourceInvestigationDetail

    const rows = buildSourceToolRows(detail)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ tool: 'source.search', state: 'ok', output: '源码搜索完成' })
  })
})
