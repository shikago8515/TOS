import { requestBackendJson } from '../../shared/api/backendClient'
import type {
  KnowledgeAuditEvent,
  KnowledgeDetailResponse,
  KnowledgeEvidence,
  KnowledgeFilters,
  KnowledgeItem,
  KnowledgeListResponse,
  KnowledgeScopeKind,
  KnowledgeScopeSelector,
  KnowledgeStatus,
  KnowledgeVerificationStatus,
} from '../pages/run-monitor/knowledgeTypes'

const basePath = '/api/admin/run-observer/knowledge'

export async function fetchKnowledgeItems(
  filters: KnowledgeFilters,
  page = 1,
  pageSize = 20,
): Promise<KnowledgeListResponse> {
  const search = buildScopeSearch(filters)
  setQuery(search, 'page', page)
  setQuery(search, 'pageSize', pageSize)
  setQuery(search, 'status', filters.status)
  setQuery(search, 'component', filters.component)
  setQuery(search, 'incidentKind', filters.incidentKind)
  setQuery(search, 'sourceVersion', filters.sourceVersion)
  const payload = await requestBackendJson<Record<string, unknown>>({
    path: `${basePath}?${search.toString()}`,
    backendTarget: 'local',
  })
  const items = readArray(payload.items).map(normalizeKnowledgeItem)
  return {
    ok: payload.ok !== false,
    items,
    total: readNumber(payload.total, items.length),
    page: readNumber(payload.page, page),
    pageSize: readNumber(payload.pageSize, pageSize),
  }
}

export async function searchKnowledgeItems(input: {
  scope: KnowledgeScopeSelector
  fingerprint?: string
  component?: string
  incidentKind?: string
  sourceVersion?: string
  limit?: number
}): Promise<{ ok: boolean; items: KnowledgeItem[]; degraded: boolean }> {
  const payload = await requestBackendJson<Record<string, unknown>>({
    method: 'POST',
    path: `${basePath}/search`,
    body: {
      ...input.scope,
      fingerprint: input.fingerprint || '',
      component: input.component || '',
      incidentKind: input.incidentKind || '',
      sourceVersion: input.sourceVersion || '',
      limit: input.limit || 10,
    },
    backendTarget: 'local',
  })
  return {
    ok: payload.ok !== false,
    items: readArray(payload.items).map(normalizeKnowledgeItem),
    degraded: payload.degraded === true,
  }
}

export async function fetchKnowledgeDetail(
  item: KnowledgeItem,
): Promise<KnowledgeDetailResponse> {
  const payload = await requestBackendJson<Record<string, unknown>>({
    path: `${knowledgeItemPath(item)}?${buildScopeSearch(item).toString()}`,
    backendTarget: 'local',
  })
  return {
    ok: payload.ok !== false,
    item: normalizeKnowledgeItem(payload.item),
    evidence: readArray(payload.evidence).map(normalizeKnowledgeEvidence),
    events: readArray(payload.events).map(normalizeKnowledgeEvent),
  }
}

export async function reviewKnowledge(
  item: KnowledgeItem,
  decision: 'approve' | 'reject',
  reason: string,
): Promise<KnowledgeItem> {
  return transition(item, 'review', { decision, reason })
}

export async function verifyKnowledge(
  item: KnowledgeItem,
  result: 'passed' | 'failed',
  reason: string,
  runReference = '',
): Promise<KnowledgeItem> {
  return transition(item, 'verify', { result, reason, runReference })
}

export async function promoteKnowledge(
  item: KnowledgeItem,
  reason: string,
): Promise<KnowledgeItem> {
  return transition(item, 'promote', { reason })
}

export async function invalidateKnowledge(
  item: KnowledgeItem,
  targetStatus: 'stale' | 'superseded',
  reason: string,
  supersededByItemId = '',
): Promise<KnowledgeItem> {
  return transition(item, 'invalidate', { targetStatus, reason, supersededByItemId })
}

async function transition(
  item: KnowledgeItem,
  action: 'review' | 'verify' | 'promote' | 'invalidate',
  body: Record<string, unknown>,
): Promise<KnowledgeItem> {
  const payload = await requestBackendJson<Record<string, unknown>>({
    method: 'POST',
    path: `${knowledgeItemPath(item)}/${action}?${buildScopeSearch(item).toString()}`,
    body,
    ifMatch: String(item.revision),
    backendTarget: 'local',
  })
  return normalizeKnowledgeItem(payload.item)
}

function knowledgeItemPath(item: Pick<KnowledgeItem, 'itemId'>): string {
  return `${basePath}/${encodeURIComponent(item.itemId)}`
}

function buildScopeSearch(scope: KnowledgeScopeSelector): URLSearchParams {
  const search = new URLSearchParams()
  setQuery(search, 'sourceSystem', scope.sourceSystem)
  setQuery(search, 'environment', scope.environment)
  setQuery(search, 'scopeKind', scope.scopeKind)
  setQuery(search, 'scopeId', scope.scopeId)
  return search
}

export function normalizeKnowledgeItem(value: unknown): KnowledgeItem {
  const item = readObject(value)
  return {
    itemId: readString(item.itemId),
    revision: Math.max(0, readNumber(item.revision)),
    sourceSystem: readString(item.sourceSystem),
    environment: readString(item.environment),
    scopeKind: normalizeScopeKind(item.scopeKind),
    scopeId: readString(item.scopeId),
    fingerprint: readString(item.fingerprint),
    component: readString(item.component),
    incidentKind: readString(item.incidentKind),
    sourceVersion: readString(item.sourceVersion),
    status: normalizeStatus(item.status),
    verificationStatus: normalizeVerificationStatus(item.verificationStatus),
    title: readString(item.title),
    diagnosis: readString(item.diagnosis),
    remediation: readStringArray(item.remediation).slice(0, 20),
    confidence: readNullableNumber(item.confidence),
    originAnalysisId: readString(item.originAnalysisId),
    reviewedBy: readString(item.reviewedBy),
    reviewedAt: readNullableString(item.reviewedAt),
    verifiedBy: readString(item.verifiedBy),
    verifiedAt: readNullableString(item.verifiedAt),
    supersededByItemId: readNullableString(item.supersededByItemId),
    createdAt: readString(item.createdAt),
    changedAt: readString(item.changedAt),
  }
}

function normalizeKnowledgeEvidence(value: unknown): KnowledgeEvidence {
  const evidence = readObject(value)
  return {
    evidenceId: readString(evidence.evidenceId),
    revision: Math.max(0, readNumber(evidence.revision)),
    evidenceType: readString(evidence.evidenceType),
    referenceId: readString(evidence.referenceId),
    claim: readString(evidence.claim),
    createdAt: readString(evidence.createdAt),
  }
}

function normalizeKnowledgeEvent(value: unknown): KnowledgeAuditEvent {
  const event = readObject(value)
  return {
    eventId: readString(event.eventId),
    revision: Math.max(0, readNumber(event.revision)),
    eventType: readString(event.eventType),
    actor: readString(event.actor),
    reason: readString(event.reason),
    createdAt: readString(event.createdAt),
  }
}

function normalizeStatus(value: unknown): KnowledgeStatus {
  const status = readString(value) as KnowledgeStatus
  return ['candidate', 'reviewed', 'active', 'rejected', 'stale', 'superseded'].includes(status)
    ? status
    : 'candidate'
}

function normalizeVerificationStatus(value: unknown): KnowledgeVerificationStatus {
  const status = readString(value) as KnowledgeVerificationStatus
  return ['pending', 'passed', 'failed'].includes(status) ? status : 'pending'
}

function normalizeScopeKind(value: unknown): KnowledgeScopeKind {
  const scope = readString(value) as KnowledgeScopeKind
  return ['tenant', 'owner', 'instance'].includes(scope) ? scope : 'tenant'
}

function setQuery(search: URLSearchParams, key: string, value: unknown): void {
  if (value === undefined || value === null || String(value).trim() === '') return
  search.set(key, String(value))
}

function readObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function readArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function readNullableString(value: unknown): string | null {
  const text = readString(value)
  return text || null
}

function readStringArray(value: unknown): string[] {
  return readArray(value).map(readString).filter(Boolean)
}

function readNumber(value: unknown, fallback = 0): number {
  const numeric = Number(value)
  return Number.isFinite(numeric) ? numeric : fallback
}

function readNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const numeric = Number(value)
  return Number.isFinite(numeric) ? numeric : null
}
