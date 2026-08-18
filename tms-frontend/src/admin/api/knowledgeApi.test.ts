import { beforeEach, describe, expect, it, vi } from 'vitest'

const { requestBackendJsonMock } = vi.hoisted(() => ({ requestBackendJsonMock: vi.fn() }))
vi.mock('../../shared/api/backendClient', () => ({ requestBackendJson: requestBackendJsonMock }))

import {
  fetchKnowledgeDetail,
  fetchKnowledgeItems,
  normalizeKnowledgeItem,
  reviewKnowledge,
  verifyKnowledge,
} from './knowledgeApi'
import type { KnowledgeFilters, KnowledgeItem } from '../pages/run-monitor/knowledgeTypes'

const filters: KnowledgeFilters = {
  sourceSystem: 'tos', environment: 'prod', scopeKind: 'tenant', scopeId: 'tenant-1',
  status: 'candidate', component: 'identity-api', incidentKind: 'http.503', sourceVersion: '1.2.3',
}

const rawItem = {
  itemId: 'knowledge-1', revision: 7, sourceSystem: 'tos', environment: 'prod',
  scopeKind: 'tenant', scopeId: 'tenant-1', fingerprint: 'a'.repeat(64),
  component: 'identity-api', incidentKind: 'http.503', sourceVersion: '1.2.3',
  status: 'candidate', verificationStatus: 'pending', title: 'Storage unavailable',
  diagnosis: 'Storage is unreachable.', remediation: ['Check storage health.'], confidence: 0.9,
  originAnalysisId: 'analysis-1', reviewedBy: '', reviewedAt: null, verifiedBy: '',
  verifiedAt: null, supersededByItemId: null, createdAt: '2026-08-13T00:00:00Z',
  changedAt: '2026-08-13T00:00:00Z', secret: 'must-not-survive',
}

beforeEach(() => requestBackendJsonMock.mockReset())

describe('failure knowledge API', () => {
  it('sends explicit list filters through the stable admin endpoint', async () => {
    requestBackendJsonMock.mockResolvedValue({ items: [rawItem], total: 1, page: 2, pageSize: 10 })
    const response = await fetchKnowledgeItems(filters, 2, 10)

    expect(response.items[0]).not.toHaveProperty('secret')
    expect(requestBackendJsonMock).toHaveBeenCalledWith(expect.objectContaining({
      path: expect.stringContaining('/api/admin/run-observer/knowledge?'),
      backendTarget: 'local',
    }))
    const path = requestBackendJsonMock.mock.calls[0][0].path as string
    expect(path).toContain('scopeId=tenant-1')
    expect(path).toContain('status=candidate')
    expect(path).toContain('page=2')
  })

  it('normalizes detail evidence and audit without retaining unknown fields', async () => {
    requestBackendJsonMock.mockResolvedValue({
      item: rawItem,
      evidence: [{ evidenceId: 'e-1', revision: 1, evidenceType: 'run_analysis',
        referenceId: 'run-1', claim: 'Scoped analysis.', createdAt: 'now', rawLog: 'secret' }],
      events: [{ eventId: 'v-1', revision: 1, eventType: 'candidate.created',
        actor: 'agent', reason: 'created', createdAt: 'now', databaseId: 12 }],
    })
    const detail = await fetchKnowledgeDetail(normalizeKnowledgeItem(rawItem))

    expect(detail.evidence[0]).toEqual({ evidenceId: 'e-1', revision: 1,
      evidenceType: 'run_analysis', referenceId: 'run-1', claim: 'Scoped analysis.', createdAt: 'now' })
    expect(detail.events[0]).not.toHaveProperty('databaseId')
  })

  it('uses the current revision as If-Match for every controlled transition', async () => {
    requestBackendJsonMock.mockResolvedValue({ item: { ...rawItem, revision: 8, status: 'reviewed' } })
    const item = normalizeKnowledgeItem(rawItem)
    await reviewKnowledge(item, 'approve', 'Evidence checked.')

    expect(requestBackendJsonMock).toHaveBeenLastCalledWith(expect.objectContaining({
      method: 'POST',
      path: expect.stringContaining('/knowledge-1/review?'),
      body: { decision: 'approve', reason: 'Evidence checked.' },
      ifMatch: '7',
    }))
  })

  it('requires the caller to supply the verification run reference', async () => {
    requestBackendJsonMock.mockResolvedValue({ item: { ...rawItem, revision: 8 } })
    const item = normalizeKnowledgeItem(rawItem) as KnowledgeItem
    await verifyKnowledge(item, 'passed', 'Reproduced.', 'b'.repeat(64))

    expect(requestBackendJsonMock).toHaveBeenLastCalledWith(expect.objectContaining({
      body: { result: 'passed', reason: 'Reproduced.', runReference: 'b'.repeat(64) },
      ifMatch: '7',
    }))
  })
})
