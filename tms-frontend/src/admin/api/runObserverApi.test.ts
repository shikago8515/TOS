import { beforeEach, describe, expect, it, vi } from 'vitest'

const { requestBackendJsonMock, buildBackendDownloadUrlMock, buildBackendEventStreamUrlMock } = vi.hoisted(() => ({
  requestBackendJsonMock: vi.fn(),
  buildBackendDownloadUrlMock: vi.fn(),
  buildBackendEventStreamUrlMock: vi.fn(),
}))

vi.mock('../../shared/api/backendClient', () => ({
  requestBackendJson: requestBackendJsonMock,
  buildBackendDownloadUrl: buildBackendDownloadUrlMock,
  buildBackendEventStreamUrl: buildBackendEventStreamUrlMock,
}))

import {
  askMonitorConversation,
  askGlobalRunObserverAssistant,
  askRunObserverAssistant,
  buildRunObserverStreamUrl,
  buildMonitorConversationTurnRunStreamUrl,
  buildMonitorEvidenceErrorLogDownloadUrl,
  buildMonitorEvidenceLogFileDownloadUrl,
  fetchRunObserverDetail,
  fetchRunObserverDaily,
  fetchRunObserverIncidents,
  fetchRunObserverRuns,
  fetchMonitorAutomaticAnalysis,
  fetchMonitorConversations,
  retryRunObserverAnalysis,
  requestGlobalRunObserverEvidence,
  startMonitorConversationTurnRun,
  updateRunBusinessFollowUp,
} from './runObserverApi'

beforeEach(() => {
  requestBackendJsonMock.mockReset()
  buildBackendDownloadUrlMock.mockReset()
  buildBackendEventStreamUrlMock.mockReset()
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

  it('asks the global assistant with optional user, device, workspace, and date filters', async () => {
    const canonicalRunKey = 'a'.repeat(64)
    requestBackendJsonMock.mockResolvedValue({
      ok: true,
      answer: {
        text: 'Jane 最近共有 2 次运行，其中 1 次需要关注。',
        requiresDisambiguation: false,
        requester: { userId: 'admin-a', name: 'Admin' },
        subject: {
          userId: 'user-jane', name: 'Jane', latestRunAt: '2026-08-28T01:00:00Z',
          deviceIds: ['device-a'], workspaceIds: ['workspace-a'],
        },
        range: { start: '2026-08-21T00:00:00Z', end: '2026-08-28T00:00:00Z' },
        summary: {
          ok: true, tenantId: 'tenant-a', userId: 'user-jane', totalRuns: 2, failureRuns: 1,
          statusCounts: { success: 1, failed: 1 },
          topFailureModules: [{ moduleId: 'packing-list', count: 1 }],
          recentFailures: [],
        },
        runs: [{
          canonicalRunKey, sourceSystem: 'tos', environment: 'desktop', runId: 'run-1',
          ownerUserId: 'user-jane', ownerName: 'Jane', deviceId: 'device-a',
          workspaceId: 'workspace-a', moduleId: 'packing-list', status: 'failed',
        }],
        toolTrace: [
          { tool: 'resolve_user', status: 'succeeded', count: 1 },
          {
            tool: 'request_run_evidence', status: 'fulfilled', requestId: 'evidence-1',
            component: 'helper-runtime', canonicalRunKey, reason: '',
          },
          { tool: 'analyze_helper_evidence', status: 'succeeded', provider: 'rules' },
        ],
        dataSource: 'helper_log_evidence',
        evidenceRequest: {
          requestId: 'evidence-1', status: 'fulfilled', canonicalRunKey,
          runId: 'run-1', component: 'electron.diagnostics', logScope: 'errors_only',
          returnedBytes: 2048, hasMore: false,
          errorLogExport: {
            available: true, sourceId: 'electron.diagnostics', format: 'log',
            errorOnly: true, lineCount: 3, sha256: '', expiresAt: '',
          },
        },
        evidenceReferences: ['helper-runtime:12#sha256:abc'],
        logFiles: [{
          requestId: 'attachment-1', sourceId: 'automation.shipping-local-cache.err', status: 'fulfilled', reason: '',
          filename: 'tos-shipping-local-cache.err-attachme.log', contentType: 'text/plain; charset=utf-8',
          lineCount: 0, sizeBytes: 0,
          sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', truncated: false,
          redacted: true, expiresAt: '2099-08-30T08:10:00Z', authorizePath: '/ignored',
        }],
        analysis: {
          answerId: 'answer-1', provider: 'deepseek', model: 'deepseek-v4-flash',
          status: 'succeeded', durationMs: 842,
          usage: { promptTokens: 31, completionTokens: 4, totalTokens: 35 },
        },
      },
    })

    const answer = await askGlobalRunObserverAssistant({
      question: '  Jane 最近七天有什么错误  ',
      userId: ' user-jane ',
      deviceId: ' device-a ',
      workspaceId: ' workspace-a ',
      dateFrom: '2026-08-21T00:00:00.000Z',
      dateTo: '2026-08-28T23:59:59.999Z',
    })

    expect(requestBackendJsonMock).toHaveBeenCalledWith({
      method: 'POST',
      path: '/api/admin/run-observer/assistant',
      body: {
        question: 'Jane 最近七天有什么错误',
        userId: 'user-jane',
        deviceId: 'device-a',
        workspaceId: 'workspace-a',
        dateFrom: '2026-08-21T00:00:00.000Z',
        dateTo: '2026-08-28T23:59:59.999Z',
      },
      timeoutMs: 45_000,
      backendTarget: 'local',
    })
    expect(answer).toMatchObject({
      text: expect.stringContaining('Jane'),
      requiresDisambiguation: false,
      requester: { userId: 'admin-a', name: 'Admin' },
      subject: { userId: 'user-jane', deviceIds: ['device-a'] },
      summary: { ok: true, totalRuns: 2, failureRuns: 1, statusCounts: { failed: 1 } },
      runs: [{ canonicalRunKey, deviceId: 'device-a', workspaceId: 'workspace-a' }],
      toolTrace: [
        { tool: 'resolve_user', count: 1, failureRuns: null },
        {
          tool: 'request_run_evidence', count: null, failureRuns: null,
          requestId: 'evidence-1', component: 'helper-runtime', canonicalRunKey,
        },
        { tool: 'analyze_helper_evidence', count: null, failureRuns: null, provider: 'rules' },
      ],
      dataSource: 'helper_log_evidence',
      evidenceRequest: {
        requestId: 'evidence-1', component: 'electron.diagnostics', logScope: 'errors_only',
        returnedBytes: 2048, hasMore: false,
        errorLogExport: {
          available: true, sourceId: 'electron.diagnostics', format: 'log',
          errorOnly: true, lineCount: 3,
        },
      },
      evidenceReferences: ['helper-runtime:12#sha256:abc'],
      logFiles: [{
        requestId: 'attachment-1', sourceId: 'automation.shipping-local-cache.err', status: 'fulfilled',
        filename: 'tos-shipping-local-cache.err-attachme.log', lineCount: 0, sizeBytes: 0, redacted: true,
      }],
      analysis: {
        answerId: 'answer-1', provider: 'deepseek', model: 'deepseek-v4-flash',
        status: 'succeeded', durationMs: 842,
        usage: { promptTokens: 31, completionTokens: 4, totalTokens: 35 },
      },
    })
  })

  it('omits empty global filters and bounds explicit evidence requests', async () => {
    requestBackendJsonMock
      .mockResolvedValueOnce({ ok: true, answer: { text: '没有找到匹配账号。', candidates: [] } })
      .mockResolvedValueOnce({ ok: true, requestId: 'evidence-1', status: 'queued' })

    await askGlobalRunObserverAssistant({ question: 'Jane 的运行情况', userId: ' ' })
    await expect(requestGlobalRunObserverEvidence({
      canonicalRunKey: 'A'.repeat(64),
      userId: ' user-jane ',
      purpose: ' investigate timeout ',
      component: ' packing-list ',
      query: ' timeout ',
      maxLines: 5_000,
      maxBytes: 2_000_000,
    })).resolves.toEqual({ ok: true, requestId: 'evidence-1', status: 'queued', reason: '' })

    expect(requestBackendJsonMock.mock.calls[0][0].body).toEqual({ question: 'Jane 的运行情况' })
    expect(requestBackendJsonMock.mock.calls[1][0]).toEqual({
      method: 'POST',
      path: '/api/admin/run-observer/evidence-requests',
      body: {
        canonicalRunKey: 'a'.repeat(64),
        userId: 'user-jane',
        purpose: 'investigate timeout',
        component: 'packing-list',
        query: 'timeout',
        maxLines: 500,
        maxBytes: 262_144,
      },
      backendTarget: 'local',
    })
  })

  it('keeps monitor conversations scoped by immutable subject user id', async () => {
    requestBackendJsonMock.mockResolvedValue({
      ok: true,
      items: [{
        conversationId: 'conversation-1', title: 'Jane · 管理员诊断',
        subjectUserId: 'user-jane', status: 'active', turnCount: 2,
      }],
      total: 1,
    })

    const page = await fetchMonitorConversations({ subjectUserId: 'user-jane' })

    expect(page.items[0]).toMatchObject({
      conversationId: 'conversation-1', subjectUserId: 'user-jane', status: 'active',
    })
    expect(requestBackendJsonMock).toHaveBeenCalledWith({
      path: '/api/admin/run-observer/monitor/conversations?subjectUserId=user-jane&includeArchived=false&page=1&pageSize=50',
      backendTarget: 'local',
    })
  })

  it('converts local monitor dates to timezone-aware boundaries for analysis and chat', async () => {
    requestBackendJsonMock
      .mockResolvedValueOnce({
        ok: true, totalRuns: 3, failureRuns: 1,
        dailyTrend: [{ date: '2026-08-21', totalRuns: 3, failureRuns: 1 }],
        scannedRuns: 3, totalMatchingRuns: 3, truncated: false,
      })
      .mockResolvedValueOnce({
        ok: true,
        conversation: { conversationId: 'conversation-1', status: 'active' },
        userTurn: { turnId: 'turn-user', role: 'user', content: '最近错误', metadata: {} },
        assistantTurn: { turnId: 'turn-ai', role: 'assistant', content: '有 1 次错误', metadata: {} },
        answer: {
          text: '有 1 次错误',
          scope: { kind: 'all_users', tenantId: 'tenant-1' },
          topUsers: [{
            userId: 'user-jane', ownerName: 'Jane', totalRuns: 3, failureRuns: 1,
            lastRunAt: '2026-08-29T01:00:00Z',
          }],
          runs: [], toolTrace: [],
        },
      })
    const start = new Date(2026, 7, 21, 0, 0, 0, 0).toISOString()
    const end = new Date(2026, 7, 29, 23, 59, 59, 999).toISOString()

    await expect(fetchMonitorAutomaticAnalysis({
      subjectUserId: 'user-jane', dateFrom: '2026-08-21', dateTo: '2026-08-29',
    })).resolves.toMatchObject({
      totalRuns: 3, failureRuns: 1, scannedRuns: 3, totalMatchingRuns: 3, truncated: false,
    })
    const chat = await askMonitorConversation('conversation-1', {
      question: '最近错误', dateFrom: '2026-08-21', dateTo: '2026-08-29',
    })

    expect(requestBackendJsonMock.mock.calls[0][0].path).toContain(`dateFrom=${encodeURIComponent(start)}`)
    expect(requestBackendJsonMock.mock.calls[0][0].path).toContain(`dateTo=${encodeURIComponent(end)}`)
    expect(requestBackendJsonMock.mock.calls[1][0].body).toEqual({
      question: '最近错误', dateFrom: start, dateTo: end,
    })
    expect(chat.answer).toMatchObject({
      scope: { kind: 'all_users', tenantId: 'tenant-1' },
      topUsers: [{ userId: 'user-jane', failureRuns: 1 }],
    })
  })

  it('starts one durable monitor turn and builds the resumable SSE and error-log URLs', async () => {
    requestBackendJsonMock.mockResolvedValue({
      ok: true,
      turnRun: {
        turnRunId: 'turn-run-1', conversationId: 'conversation-1', status: 'queued',
        createdAt: '2026-08-30T01:00:00Z', updatedAt: '2026-08-30T01:00:00Z',
      },
    })
    buildBackendEventStreamUrlMock.mockResolvedValue('http://127.0.0.1:8000/turn-events')
    buildBackendDownloadUrlMock.mockResolvedValue('http://127.0.0.1:8000/error-log')

    await expect(startMonitorConversationTurnRun('conversation-1', {
      question: ' 获取错误日志 ', dateFrom: '2026-08-21', dateTo: '2026-08-29',
    })).resolves.toMatchObject({
      ok: true,
      turnRun: { turnRunId: 'turn-run-1', status: 'queued' },
    })
    await expect(buildMonitorConversationTurnRunStreamUrl(
      'conversation-1', 'turn-run-1', 12,
    )).resolves.toBe('http://127.0.0.1:8000/turn-events')
    await expect(buildMonitorEvidenceErrorLogDownloadUrl(
      'user-jane', 'evidence-1',
    )).resolves.toBe('http://127.0.0.1:8000/error-log')
    await expect(buildMonitorEvidenceLogFileDownloadUrl(
      'user-jane', 'attachment-1',
    )).resolves.toBe('http://127.0.0.1:8000/error-log')

    expect(requestBackendJsonMock).toHaveBeenCalledWith(expect.objectContaining({
      method: 'POST',
      path: '/api/admin/run-observer/monitor/conversations/conversation-1/turn-runs',
      body: expect.objectContaining({ question: '获取错误日志' }),
      backendTarget: 'local',
    }))
    expect(buildBackendEventStreamUrlMock).toHaveBeenCalledWith(
      '/api/admin/run-observer/monitor/conversations/conversation-1/turn-runs/turn-run-1/events?afterSeq=12',
      'local',
    )
    expect(buildBackendDownloadUrlMock).toHaveBeenCalledWith(
      '/api/admin/run-observer/monitor/users/user-jane/evidence-requests/evidence-1/error-log',
      'local',
    )
    expect(buildBackendDownloadUrlMock).toHaveBeenCalledWith(
      '/api/admin/run-observer/monitor/users/user-jane/evidence-requests/attachment-1/log-file',
      'local',
    )
  })

  it('preserves rejected evidence reasons instead of defaulting them to queued', async () => {
    requestBackendJsonMock.mockResolvedValue({ ok: false, reason: 'run_not_found' })

    await expect(requestGlobalRunObserverEvidence({
      canonicalRunKey: 'a'.repeat(64),
      purpose: 'investigate timeout',
      component: 'packing-list',
    })).resolves.toEqual({
      ok: false,
      requestId: '',
      status: 'rejected',
      reason: 'run_not_found',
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
