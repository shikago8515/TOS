import { beforeEach, describe, expect, it, vi } from 'vitest'

const { requestBackendJsonMock, buildBackendDownloadUrlMock } = vi.hoisted(() => ({
  requestBackendJsonMock: vi.fn(),
  buildBackendDownloadUrlMock: vi.fn(),
}))

vi.mock('../../shared/api/backendClient', () => ({
  requestBackendJson: requestBackendJsonMock,
  buildBackendDownloadUrl: buildBackendDownloadUrlMock,
}))

import {
  askRunObserverAssistant,
  buildRunObserverStreamUrl,
  fetchRunObserverDetail,
  fetchRunObserverDaily,
  fetchRunObserverIncidents,
  fetchRunObserverRuns,
  retryRunObserverAnalysis,
  updateRunBusinessFollowUp,
} from './runObserverApi'

beforeEach(() => {
  requestBackendJsonMock.mockReset()
  buildBackendDownloadUrlMock.mockReset()
})

describe('administrator run observer bridge client', () => {
  it('automatically analyzes legacy partial runs without an explicit policy', async () => {
    requestBackendJsonMock.mockResolvedValue({
      ok: true,
      items: [{
        sourceSystem: 'tos', environment: 'desktop', runId: 'partial-1',
        status: 'partial',
      }],
      total: 1,
      page: 1,
      pageSize: 20,
    })

    const response = await fetchRunObserverRuns({ page: 1, pageSize: 20 })

    expect(response.items[0]).toMatchObject({
      outcomeCategory: 'needs_review',
      analysisPolicy: 'automatic',
    })
  })

  it('sends filters only through the TOS backend bridge', async () => {
    requestBackendJsonMock.mockResolvedValue({ ok: true, items: [], total: 0, page: 2, pageSize: 50 })

    await fetchRunObserverRuns({
      page: 2,
      pageSize: 50,
      status: 'failed',
      sourceSystem: 'tos desktop',
      moduleId: 'shipping',
      outcomeCategory: 'business_incomplete',
      businessStatus: 'pending',
      keyword: 'operator 1',
      dateFrom: '2026-08-13T00:00:00+08:00',
      dateTo: '2026-08-14T00:00:00+08:00',
    })

    expect(requestBackendJsonMock).toHaveBeenCalledWith({
      path: '/api/admin/run-observer/runs?page=2&pageSize=50&status=failed&sourceSystem=tos+desktop&moduleId=shipping&outcomeCategory=business_incomplete&businessStatus=pending&keyword=operator+1&dateFrom=2026-08-13T00%3A00%3A00%2B08%3A00&dateTo=2026-08-14T00%3A00%3A00%2B08%3A00',
      backendTarget: 'local',
    })
  })

  it('normalizes nested assistant answers and evidence', async () => {
    requestBackendJsonMock.mockResolvedValue({
      ok: true,
      answer: {
        answerId: 'answer-1',
        answer: 'The browser was closed.',
        evidence: ['log:12', 'event:run.failed'],
        createdAt: '2026-08-13T01:02:03Z',
      },
    })

    await expect(askRunObserverAssistant({
      sourceSystem: 'tos', environment: 'desktop', runId: 'run/1',
    }, 'Why?')).resolves.toMatchObject({
      analysisId: 'answer-1',
      answer: 'The browser was closed.',
      evidenceReferences: ['log:12', 'event:run.failed'],
    })
  })

  it('prefers the canonical by-key paths for detail, retry, and assistant', async () => {
    const canonicalRunKey = 'a'.repeat(64)
    requestBackendJsonMock.mockResolvedValue({
      ok: true,
      run: {
        canonicalRunKey,
        scopeKind: 'tenant',
        scopeId: 'tenant-a',
        sourceSystem: 'tos',
        environment: 'desktop',
        runId: 'shared-run-id',
      },
      events: [], diagnostics: [], analyses: [], agentTraces: [],
      analysis: { analysisId: 'analysis-1' },
      answer: { answer: 'done' },
    })
    const run = { sourceSystem: 'tos', environment: 'desktop', runId: 'shared-run-id', canonicalRunKey }

    const detail = await fetchRunObserverDetail(run)
    await retryRunObserverAnalysis(run)
    await askRunObserverAssistant(run, 'Why?')

    expect(detail.run).toMatchObject({ canonicalRunKey, scopeKind: 'tenant', scopeId: 'tenant-a' })
    expect(requestBackendJsonMock.mock.calls.map(([options]) => options.path)).toEqual([
      `/api/admin/run-observer/runs/by-key/${canonicalRunKey}`,
      `/api/admin/run-observer/runs/by-key/${canonicalRunKey}/analysis-retry`,
      `/api/admin/run-observer/runs/by-key/${canonicalRunKey}/assistant`,
    ])
  })

  it('keeps the legacy composite path for records without a canonical key', async () => {
    requestBackendJsonMock.mockResolvedValue({
      ok: true,
      run: { sourceSystem: 'tos desktop', environment: 'local/dev', runId: 'run/1' },
      events: [], diagnostics: [], analyses: [], agentTraces: [],
    })
    await fetchRunObserverDetail({ sourceSystem: 'tos desktop', environment: 'local/dev', runId: 'run/1' })
    expect(requestBackendJsonMock).toHaveBeenCalledWith({
      path: '/api/admin/run-observer/runs/tos%20desktop/local%2Fdev/run%2F1',
      backendTarget: 'local',
    })
  })

  it('updates business follow-up without an assignee and normalizes its history', async () => {
    const canonicalRunKey = 'a'.repeat(64)
    requestBackendJsonMock.mockResolvedValue({
      ok: true,
      run: {
        canonicalRunKey,
        sourceSystem: 'tos', environment: 'desktop', runId: 'business-run',
        status: 'partial', outcomeCategory: 'business_incomplete', businessStatus: 'acknowledged',
      },
      events: [], diagnostics: [], analyses: [], agentTraces: [],
      businessFollowUpEvents: [{
        eventId: 'event-1', canonicalRunKey, fromStatus: 'pending', toStatus: 'acknowledged',
        actorId: 'admin-1', actorName: 'Admin', note: 'reviewed', createdAt: '2026-08-14T00:00:00Z',
      }],
    })
    const run = { sourceSystem: 'tos', environment: 'desktop', runId: 'business-run', canonicalRunKey }

    await expect(updateRunBusinessFollowUp(run, 'acknowledged', 'reviewed')).resolves.toMatchObject({
      businessStatus: 'acknowledged',
    })
    const detail = await fetchRunObserverDetail(run)

    expect(requestBackendJsonMock.mock.calls[0][0]).toEqual({
      method: 'POST',
      path: `/api/admin/run-observer/runs/by-key/${canonicalRunKey}/business-follow-up`,
      body: { status: 'acknowledged', note: 'reviewed' },
      backendTarget: 'local',
    })
    expect(requestBackendJsonMock.mock.calls[0][0].body).not.toHaveProperty('assignee')
    expect(detail.businessFollowUpEvents[0]).toMatchObject({ toStatus: 'acknowledged', actorName: 'Admin' })
  })

  it('supports the optional system incident contract without direct observer access', async () => {
    requestBackendJsonMock.mockResolvedValue({
      ok: true,
      items: [{
        incidentId: 'incident-1',
        sourceSystem: 'tos',
        environment: 'server',
        component: 'identity',
        severity: 'HIGH',
        status: 'OPEN',
        count: 3,
        runRef: { runId: 'run-1' },
      }],
      total: 1,
    })

    const response = await fetchRunObserverIncidents({ status: 'open', severity: 'high', component: 'identity' })

    expect(requestBackendJsonMock).toHaveBeenCalledWith({
      path: '/api/admin/run-observer/incidents?status=open&component=identity&severity=high',
      backendTarget: 'local',
    })
    expect(response.items[0]).toMatchObject({
      severity: 'high', status: 'open', runRef: { sourceSystem: 'tos', environment: 'server', runId: 'run-1' },
    })
  })

  it('normalizes the daily run and incident distributions to 24 hours', async () => {
    requestBackendJsonMock.mockResolvedValue({
      ok: true,
      summary: {
        schemaVersion: '2.0',
        date: '2026-08-13',
        metrics: { total: 1, counts: { success: 1 } },
        activity: {
          runs: { total: 1, hourly: [{ hour: 9, total: 1, success: 1 }] },
          incidents: { total: 2, hourly: [{ hour: 9, total: 2 }] },
        },
      },
    })

    const summary = await fetchRunObserverDaily('2026-08-13')

    expect(summary.activity.runs.hourly).toHaveLength(24)
    expect(summary.activity.runs.hourly[9]).toMatchObject({ total: 1, success: 1 })
    expect(summary.activity.incidents).toMatchObject({ total: 2 })
    expect(summary.activity.incidents.hourly[9]).toEqual({ hour: 9, total: 2 })
    expect(summary.activity.incidents.hourly[8]).toEqual({ hour: 8, total: 0 })
  })

  it('builds the SSE URL through the same backend target', async () => {
    buildBackendDownloadUrlMock.mockResolvedValue('/tos/desktop-api/api/admin/run-observer/stream')
    await buildRunObserverStreamUrl('tos')
    expect(buildBackendDownloadUrlMock).toHaveBeenCalledWith(
      '/api/admin/run-observer/stream?sourceSystem=tos',
      'local',
    )
  })

  it('normalizes Agent traces through an explicit safe-field contract', async () => {
    requestBackendJsonMock.mockResolvedValue({
      ok: true,
      run: { sourceSystem: 'tos', environment: 'desktop', runId: 'run-1' },
      events: [], diagnostics: [], analyses: [],
      agentTraces: [{
        taskId: 'task-1', traceId: 'trace-1', provider: 'compatible', status: 'SUCCEEDED',
        mode: 'assistant', question: 'Why?', createdAt: '2026-08-13T01:00:00Z',
        attempts: [{ attempt: 1, status: 'SUCCEEDED', durationMs: 24, secret: 'not-allowed' }],
        events: [{
          eventId: 2, type: 'tool.succeeded', createdAt: '2026-08-13T01:00:01Z',
          details: {
            tool: 'read_local_evidence', argumentKeys: ['page'], durationMs: 12,
            apiKey: 'must-not-pass', arguments: { page: 1 },
          },
        }],
        result: {
          attempts: 1,
          providerMetadata: { localEvidencePages: 2, privateMetadata: 'must-not-pass' },
          summary: 'Evidence read.', evidence: ['page:1'], rawOutput: 'must-not-pass',
        },
      }],
    })

    const detail = await fetchRunObserverDetail({
      sourceSystem: 'tos', environment: 'desktop', runId: 'run-1',
    })

    expect(detail.agentTraces[0]).toMatchObject({
      taskId: 'task-1', status: 'succeeded', mode: 'assistant',
      attempts: [{ attempt: 1, status: 'succeeded', durationMs: 24 }],
      events: [{ details: { tool: 'read_local_evidence', argumentKeys: ['page'], durationMs: 12 } }],
      result: { attempts: 1, providerMetadata: { localEvidencePages: 2 }, summary: 'Evidence read.' },
    })
    expect(JSON.stringify(detail.agentTraces)).not.toContain('must-not-pass')
    expect(detail.agentTraces[0].events[0].details).not.toHaveProperty('apiKey')
    expect(detail.agentTraces[0].events[0].details).not.toHaveProperty('arguments')
  })
})
