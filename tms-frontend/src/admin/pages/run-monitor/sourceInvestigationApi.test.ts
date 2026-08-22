import { beforeEach, describe, expect, it, vi } from 'vitest'

const { requestBackendJsonMock } = vi.hoisted(() => ({ requestBackendJsonMock: vi.fn() }))

vi.mock('../../../shared/api/backendClient', () => ({
  requestBackendJson: requestBackendJsonMock,
}))

import {
  fetchSourceInvestigationDetail,
  fetchSourceInvestigations,
  projectRunSourceInvestigation,
  reviewSourceInvestigation,
  retrySourceInvestigation,
} from './sourceInvestigationApi'

beforeEach(() => requestBackendJsonMock.mockReset())

describe('source investigation TOS bridge client', () => {
  it('filters by the selected run without sending scope or a local path', async () => {
    requestBackendJsonMock.mockResolvedValue({ ok: true, items: [], total: 0 })
    await fetchSourceInvestigations({
      sourceSystem: 'tos desktop', environment: 'local/dev', module: 'shipping',
      subjectKind: 'run', runId: 'run 1', canonicalRunKey: 'a'.repeat(64),
    })
    const options = requestBackendJsonMock.mock.calls[0][0]
    expect(options.path).toBe(
      `/api/admin/run-observer/source-investigations?sourceSystem=tos+desktop&environment=local%2Fdev&module=shipping&subjectKind=run&runId=run+1&canonicalRunKey=${'a'.repeat(64)}`,
    )
    expect(options.path).not.toMatch(/scope|tenant|localPath/i)
  })

  it('normalizes only relative source references and safe progress metadata', async () => {
    requestBackendJsonMock.mockResolvedValue({
      job: {
        jobId: 'job-1', status: 'completed', subjectRef: {}, cloudAnalysis: {},
        failureEvidence: {
          errorType: 'SelectorError', message: 'button not found',
          normalizedStackSymbols: ['Flow.submit'], diagnosticEvidence: ['error upload failed'],
          absolutePath: 'must-not-pass',
        },
        evidenceFiles: [{
          fileId: '17', fileName: 'input.xlsx', role: 'source_excel',
          contentType: 'application/vnd.ms-excel', size: 2048, sha256: 'b'.repeat(64),
          bucket: 'must-not-pass',
        }],
        reviewStatus: 'pending',
        result: {
          summary: 'found it', proposal: { summary: 'change it' },
          sourceRefs: [{
            repoAlias: 'tos', relativePath: 'modules/a.py', startLine: 4, endLine: 8,
            symbol: 'run', contentHash: 'a'.repeat(64), localPath: 'must-not-pass',
          }],
        },
      },
      events: [{
        eventId: 'e-1', type: 'progress', details: {
          progress: { phase: 'source-search', title: 'Searching', tool: 'source.search', status: 'running', query: 'secret' },
          localPath: 'must-not-pass',
        },
      }],
    })
    const detail = await fetchSourceInvestigationDetail('job-1')
    expect(detail.job.result?.sourceRefs[0]).toEqual({
      repoAlias: 'tos', relativePath: 'modules/a.py', startLine: 4, endLine: 8,
      symbol: 'run', contentHash: 'a'.repeat(64),
    })
    expect(detail.events[0].details.progress).toEqual({
      phase: 'source-search', title: 'Searching', tool: 'source.search', status: 'running',
    })
    expect(detail.job.failureEvidence).toMatchObject({
      errorType: 'SelectorError', message: 'button not found',
      normalizedStackSymbols: ['Flow.submit'],
      diagnosticEvidence: ['error upload failed'],
    })
    expect(detail.job.evidenceFiles[0]).toEqual({
      fileId: '17', fileName: 'input.xlsx', role: 'source_excel',
      contentType: 'application/vnd.ms-excel', size: 2048, sha256: 'b'.repeat(64),
    })
    expect(detail.job.reviewStatus).toBe('pending')
    expect(JSON.stringify(detail)).not.toContain('must-not-pass')
    expect(JSON.stringify(detail)).not.toContain('secret')
  })

  it('sends the opaque incident id so TOS can derive trusted scope', async () => {
    requestBackendJsonMock.mockResolvedValue({ ok: true, items: [], total: 0 })
    await fetchSourceInvestigations({
      sourceSystem: 'untrusted',
      environment: 'untrusted',
      module: 'untrusted',
      subjectKind: 'incident',
      incidentId: 'signed.incident-id',
      fingerprint: 'b'.repeat(64),
    })
    expect(requestBackendJsonMock.mock.calls[0][0].path).toContain(
      'subjectKind=incident&incidentId=signed.incident-id&fingerprint=',
    )
    expect(requestBackendJsonMock.mock.calls[0][0].path).not.toMatch(/scopeKind|scopeId/)
  })

  it('uses the approval-neutral retry endpoint only', async () => {
    requestBackendJsonMock.mockResolvedValue({ job: { jobId: 'job/1', subjectRef: {}, cloudAnalysis: {} } })
    await retrySourceInvestigation('job/1')
    expect(requestBackendJsonMock).toHaveBeenCalledWith({
      method: 'POST',
      path: '/api/admin/run-observer/source-investigations/job%2F1/retry',
      body: {},
      backendTarget: 'local',
    })
  })

  it('records approval without starting source modification', async () => {
    requestBackendJsonMock.mockResolvedValue({
      job: { jobId: 'job-1', subjectRef: {}, cloudAnalysis: {}, failureEvidence: {} },
    })
    await reviewSourceInvestigation('job-1', 'approve_change')
    expect(requestBackendJsonMock).toHaveBeenCalledWith({
      method: 'POST',
      path: '/api/admin/run-observer/source-investigations/job-1/review',
      body: { decision: 'approve_change', note: '' },
      backendTarget: 'local',
    })
  })

  it('projects only from trusted opaque resource identifiers', async () => {
    requestBackendJsonMock.mockResolvedValue({
      ok: true, created: true,
      job: { jobId: 'job-1', subjectRef: {}, cloudAnalysis: {}, failureEvidence: {} },
    })

    await projectRunSourceInvestigation('a'.repeat(64), 'analysis-1')

    expect(requestBackendJsonMock.mock.calls[0][0]).toEqual({
      method: 'POST',
      path: `/api/admin/run-observer/source-investigations/project-run/${'a'.repeat(64)}`,
      body: { analysisId: 'analysis-1' },
      backendTarget: 'local',
    })
    expect(JSON.stringify(requestBackendJsonMock.mock.calls)).not.toMatch(/scopeKind|scopeId|localPath/)
  })
})
