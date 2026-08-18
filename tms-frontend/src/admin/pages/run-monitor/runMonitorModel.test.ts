import { describe, expect, it } from 'vitest'

import {
  buildBeijingDayRange,
  buildHourlyIncidentBuckets,
  buildHourlyRunBuckets,
  canAnalyzeRun,
  collectInteractiveHistory,
  collectRunArtifacts,
  runResultLabelKey,
  todayInBeijing,
} from './runMonitorModel'
import type { RunObserverDetailResponse, RunObserverIncident, RunObserverRun } from './runMonitorTypes'

function createRun(input: Partial<RunObserverRun> = {}): RunObserverRun {
  return {
    sourceSystem: 'tos',
    environment: 'desktop',
    instanceId: 'device-1',
    runId: 'run-1',
    attemptId: 'attempt-1',
    moduleId: 'shipping',
    batchId: '',
    tenantId: 'tenant-1',
    organizationId: 'org-1',
    ownerUserId: 'user-1',
    ownerName: 'Operator',
    sequence: 1,
    status: 'success',
    message: '',
    progressPercent: 100,
    currentStepId: '',
    currentStepName: '',
    startedAt: '2026-08-12T16:30:00Z',
    finishedAt: '2026-08-12T16:31:00Z',
    lastEventAt: '2026-08-12T16:31:00Z',
    lastHeartbeatAt: '2026-08-12T16:31:00Z',
    errorFingerprint: '',
    outcomeCategory: 'success',
    completionReason: 'completed',
    failureDomain: 'none',
    initiator: 'system',
    analysisPolicy: 'skip',
    analysisReason: 'run_succeeded',
    completedCount: null,
    missingCount: null,
    totalCount: null,
    businessStatus: 'not_applicable',
    businessNote: '',
    businessReviewedBy: '',
    businessReviewedByName: '',
    businessReviewedAt: '',
    ...input,
  }
}

describe('run monitor model', () => {
  it('builds a half-open Beijing day range across a month boundary', () => {
    expect(buildBeijingDayRange('2026-08-31')).toEqual({
      dateFrom: '2026-08-31T00:00:00+08:00',
      dateTo: '2026-09-01T00:00:00+08:00',
    })
    expect(todayInBeijing(new Date('2026-08-12T16:00:00Z'))).toBe('2026-08-13')
  })

  it('assigns UTC events to the correct Beijing date and hour', () => {
    const buckets = buildHourlyRunBuckets([
      createRun(),
      createRun({ runId: 'run-2', status: 'failed', startedAt: '2026-08-12T16:45:00Z' }),
      createRun({ runId: 'run-3', status: 'running', startedAt: '2026-08-13T00:10:00+08:00' }),
    ], '2026-08-13')

    expect(buckets[0]).toMatchObject({ total: 3, success: 1, issues: 1, running: 1, tone: 'mixed' })
    expect(buckets.slice(1).every((bucket) => bucket.total === 0)).toBe(true)
  })

  it('builds a visible incident fallback from the selected-day list', () => {
    const incidents = [
      { incidentId: 'one', lastSeenAt: '2026-08-13T12:50:00Z' },
      { incidentId: 'two', lastSeenAt: '2026-08-13T09:10:00Z' },
      { incidentId: 'outside', lastSeenAt: '2026-08-13T16:00:00Z' },
    ] as RunObserverIncident[]

    const buckets = buildHourlyIncidentBuckets(incidents, '2026-08-13')

    expect(buckets[20]).toEqual({ hour: 20, total: 1 })
    expect(buckets[17]).toEqual({ hour: 17, total: 1 })
    expect(buckets.reduce((sum, bucket) => sum + bucket.total, 0)).toBe(2)
  })

  it('deduplicates registered and event-backed artifacts', () => {
    const detail: RunObserverDetailResponse = {
      ok: true,
      run: createRun(),
      diagnostics: [{
        bundleId: 'bundle-1',
        capturedAt: '',
        trigger: 'failed',
        helperVersion: '1',
        truncated: false,
        source: { system: 'tos', instanceId: 'device-1', environment: 'desktop' },
        steps: [],
        logs: [],
        error: {},
        context: {},
        artifacts: [{ fileId: 'file-1', name: 'result.xlsx', size: 100, sha256: 'abc', role: 'result', downloadPath: '' }],
      }],
      events: [{
        eventId: 'event-1',
        sequence: 2,
        type: 'run.artifact',
        occurredAt: '',
        source: { system: 'tos', instanceId: 'device-1', environment: 'desktop' },
        run: { runId: 'run-1', moduleId: 'shipping', attemptId: 'attempt-1' },
        payload: { fileId: 'file-1', name: 'result.xlsx', size: 100, sha256: 'abc', role: 'result' },
      }],
      analyses: [],
      businessFollowUpEvents: [],
      agentTraces: [],
    }

    expect(collectRunArtifacts(detail)).toHaveLength(1)
  })

  it('keeps interactive answers in chronological order', () => {
    const history = collectInteractiveHistory([
      { analysisId: '2', provider: '', severity: '', category: 'interactive', confidence: null, fingerprint: '', summary: '', suggestions: [], safeToRetry: null, evidence: [], evidenceReferences: [], question: 'later', answer: 'B', createdAt: '2026-08-13T01:00:00Z' },
      { analysisId: '1', provider: '', severity: '', category: 'interactive', confidence: null, fingerprint: '', summary: '', suggestions: [], safeToRetry: null, evidence: [], evidenceReferences: [], question: 'first', answer: 'A', createdAt: '2026-08-13T00:00:00Z' },
    ])

    expect(history.map((item) => item.analysisId)).toEqual(['1', '2'])
  })

  it('uses the server policy instead of the raw status for AI access', () => {
    expect(canAnalyzeRun(createRun({ status: 'failed', outcomeCategory: 'technical_failure', analysisPolicy: 'automatic' }))).toBe(true)
    expect(canAnalyzeRun(createRun({ status: 'partial', outcomeCategory: 'needs_review', analysisPolicy: 'automatic' }))).toBe(true)
    expect(canAnalyzeRun(createRun({ status: 'failed', outcomeCategory: 'business_incomplete', analysisPolicy: 'skip' }))).toBe(false)
    expect(canAnalyzeRun(createRun({ status: 'canceled', outcomeCategory: 'user_stopped', analysisPolicy: 'skip' }))).toBe(false)
    expect(runResultLabelKey(createRun({ status: 'failed', outcomeCategory: 'business_incomplete' }))).toBe('runMonitor.businessIncomplete')
  })
})
