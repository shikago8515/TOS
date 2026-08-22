import { describe, expect, it } from 'vitest'

import { buildIncidentAnalysisProcess, buildIncidentToolCalls } from './incidentAnalysisModel'
import type { AgentTrace, RunObserverAnalysis, RunObserverIncidentOccurrence } from './runMonitorTypes'

function trace(createdAt: string, mode = 'incident-analysis'): AgentTrace {
  return {
    taskId: createdAt, traceId: createdAt, correlationId: 'incident', provider: 'model-a',
    status: 'succeeded', mode, question: '', createdAt, updatedAt: plus(createdAt, 4_000),
    attempts: [],
    events: [
      { eventId: 1, type: 'task.started', createdAt, details: {} },
      { eventId: 2, type: 'tool.started', createdAt: plus(createdAt, 1_000), details: { tool: 'evidence.search', attempt: 1 } },
      { eventId: 3, type: 'tool.succeeded', createdAt: plus(createdAt, 2_000), details: { tool: 'evidence.search', durationMs: 1_000 } },
      { eventId: 4, type: 'task.succeeded', createdAt: plus(createdAt, 4_000), details: {} },
    ],
    result: {
      attempts: 1,
      providerMetadata: { mode, toolAccess: true, localEvidencePages: 1, localEvidenceStatuses: ['ok'] },
      summary: 'done', category: 'backend', evidence: [],
    },
    error: null,
  }
}

function occurrence(occurredAt: string): RunObserverIncidentOccurrence {
  return { occurrenceId: occurredAt, occurredAt, message: 'error', instanceId: 'local', eventType: 'error', evidence: [], runRef: null }
}

function analysis(createdAt: string): RunObserverAnalysis {
  return {
    analysisId: createdAt, provider: 'model-a', severity: 'high', category: 'backend', confidence: .9,
    fingerprint: 'fp', summary: 'summary', suggestions: [], safeToRetry: false, evidence: [],
    evidenceReferences: [], question: '', answer: '', createdAt,
  }
}

describe('buildIncidentAnalysisProcess', () => {
  it('uses the newest automatic analysis after the latest occurrence', () => {
    const process = buildIncidentAnalysisProcess(
      [occurrence('2026-08-13T10:00:00.000Z')],
      [trace('2026-08-13T09:00:00.000Z'), trace('2026-08-13T10:00:01.000Z'), trace('2026-08-13T10:00:02.000Z', 'assistant')],
      [analysis('2026-08-13T09:00:04.000Z'), analysis('2026-08-13T10:00:05.000Z')],
    )
    expect(process.trace?.createdAt).toBe('2026-08-13T10:00:01.000Z')
    expect(process.analysis?.createdAt).toBe('2026-08-13T10:00:05.000Z')
    expect(process.toolCalls).toHaveLength(1)
    expect(process.durationMs).toBe(4_000)
  })

  it('does not present a stale trace as analysis of a newer occurrence', () => {
    const process = buildIncidentAnalysisProcess(
      [occurrence('2026-08-13T10:00:00.000Z')],
      [trace('2026-08-13T09:00:00.000Z')],
      [analysis('2026-08-13T09:00:04.000Z')],
    )
    expect(process.trace).toBeNull()
    expect(process.analysis).toBeNull()
  })

  it('links a persisted analysis saved just before the trace timestamp when it belongs to the same run', () => {
    const process = buildIncidentAnalysisProcess(
      [occurrence('2026-08-13T10:00:00.000Z')],
      [trace('2026-08-13T10:00:02.000Z')],
      [analysis('2026-08-13T10:00:01.900Z')],
    )
    expect(process.analysis?.createdAt).toBe('2026-08-13T10:00:01.900Z')
  })
})

describe('buildIncidentToolCalls', () => {
  it('pairs repeated tool starts with their terminal events without exposing arguments', () => {
    const calls = buildIncidentToolCalls([
      { eventId: 1, type: 'tool.started', createdAt: '2026-08-13T10:00:00.000Z', details: { tool: 'search' } },
      { eventId: 2, type: 'tool.started', createdAt: '2026-08-13T10:00:01.000Z', details: { tool: 'search' } },
      { eventId: 3, type: 'tool.succeeded', createdAt: '2026-08-13T10:00:02.000Z', details: { tool: 'search' } },
      { eventId: 4, type: 'tool.failed', createdAt: '2026-08-13T10:00:03.000Z', details: { tool: 'search', errorType: 'TimeoutError' } },
    ])
    expect(calls.map((item) => item.status)).toEqual(['succeeded', 'failed'])
    expect(calls[1]?.errorType).toBe('TimeoutError')
  })
})

function plus(value: string, milliseconds: number): string {
  return new Date(Date.parse(value) + milliseconds).toISOString()
}
