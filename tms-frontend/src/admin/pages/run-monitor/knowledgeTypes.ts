export type KnowledgeStatus =
  | 'candidate'
  | 'reviewed'
  | 'active'
  | 'rejected'
  | 'stale'
  | 'superseded'

export type KnowledgeVerificationStatus = 'pending' | 'passed' | 'failed'
export type KnowledgeScopeKind = 'tenant' | 'owner' | 'instance'

export interface KnowledgeScopeSelector {
  sourceSystem: string
  environment: string
  scopeKind: KnowledgeScopeKind
  scopeId: string
}

export interface KnowledgeItem extends KnowledgeScopeSelector {
  itemId: string
  revision: number
  fingerprint: string
  component: string
  incidentKind: string
  sourceVersion: string
  status: KnowledgeStatus
  verificationStatus: KnowledgeVerificationStatus
  title: string
  diagnosis: string
  remediation: string[]
  confidence: number | null
  originAnalysisId: string
  reviewedBy: string
  reviewedAt: string | null
  verifiedBy: string
  verifiedAt: string | null
  supersededByItemId: string | null
  createdAt: string
  changedAt: string
}

export interface KnowledgeEvidence {
  evidenceId: string
  revision: number
  evidenceType: string
  referenceId: string
  claim: string
  createdAt: string
}

export interface KnowledgeAuditEvent {
  eventId: string
  revision: number
  eventType: string
  actor: string
  reason: string
  createdAt: string
}

export interface KnowledgeListResponse {
  ok: boolean
  items: KnowledgeItem[]
  total: number
  page: number
  pageSize: number
}

export interface KnowledgeDetailResponse {
  ok: boolean
  item: KnowledgeItem
  evidence: KnowledgeEvidence[]
  events: KnowledgeAuditEvent[]
}

export interface KnowledgeFilters extends KnowledgeScopeSelector {
  status: '' | KnowledgeStatus
  component: string
  incidentKind: string
  sourceVersion: string
}

export type KnowledgeActionKind =
  | 'approve'
  | 'reject'
  | 'verify-passed'
  | 'verify-failed'
  | 'promote'
  | 'stale'
  | 'supersede'

export interface KnowledgeActionInput {
  kind: KnowledgeActionKind
  reason: string
  runReference?: string
  supersededByItemId?: string
}
