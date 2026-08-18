export type SourceInvestigationStatus =
  | 'queued'
  | 'leased'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'unknown'

export type SourceInvestigationReviewStatus =
  | 'not_ready'
  | 'pending'
  | 'approved_for_change'
  | 'dismissed'
  | 'unknown'

export interface SourceInvestigationEvidenceFile {
  fileId: string
  fileName: string
  role: string
  contentType: string
  size: number
  sha256: string
}

export interface SourceInvestigationSubject {
  kind: 'run' | 'incident' | string
  runId: string
  canonicalRunKey: string
  attemptId: string
  fingerprint: string
  analysisId: string
}

export interface SourceInvestigationCloudAnalysis {
  analysisId: string
  summary: string
  severity: string
  category: string
  rootCause: string
  recommendations: string[]
  confidence: number | null
}

export interface SourceInvestigationFailureEvidence {
  errorType: string
  message: string
  normalizedStackSymbols: string[]
  failedStep: string
  fingerprint: string
  correlationId: string
  occurredAt: string
  diagnosticEvidence: string[]
}

export interface SourceInvestigationSourceRef {
  repoAlias: string
  relativePath: string
  startLine: number
  endLine: number
  symbol: string
  contentHash: string
}

export interface SourceInvestigationResult {
  summary: string
  confidence: number | null
  resultMode: 'review' | 'execution' | string
  executedByLocalAgent: boolean
  executionStatus: 'review_only' | 'changed' | 'no_change' | string
  changeSummary: string
  verificationSummary: string
  verificationPassed: boolean
  proposal: {
    summary: string
    approvalRequired: true
  }
  sourceRefs: SourceInvestigationSourceRef[]
}

export interface SourceInvestigationJob {
  jobId: string
  sourceSystem: string
  environment: string
  module: string
  subjectRef: SourceInvestigationSubject
  cloudAnalysis: SourceInvestigationCloudAnalysis
  failureEvidence: SourceInvestigationFailureEvidence
  evidenceFiles: SourceInvestigationEvidenceFile[]
  status: SourceInvestigationStatus
  executionAuthorization: 'review_only' | 'approved_change' | string
  reviewStatus: SourceInvestigationReviewStatus
  reviewedByName: string
  reviewNote: string
  reviewedAt: string
  assignedAgentId: string
  attemptCount: number
  retryCount: number
  reviewResult: SourceInvestigationResult | null
  result: SourceInvestigationResult | null
  error: string
  createdAt: string
  updatedAt: string
  completedAt: string
}

export interface SourceInvestigationProgress {
  phase: string
  title: string
  tool: '' | 'agent.run' | 'source.search' | 'source.read' | 'source.symbols' | 'source.modify' | 'source.verify' | string
  status: 'started' | 'running' | 'completed' | 'failed' | string
}

export interface SourceInvestigationEvent {
  eventId: string
  sequence: number
  type: string
  occurredAt: string
  details: {
    action: string
    reason: string
    retryCount: number
    agentId: string
    previousAgentId: string
    actorId: string
    progress?: SourceInvestigationProgress
  }
}

export interface SourceInvestigationDetail {
  ok: boolean
  job: SourceInvestigationJob
  events: SourceInvestigationEvent[]
}

export interface SourceInvestigationListResponse {
  ok: boolean
  items: SourceInvestigationJob[]
  total: number
  page: number
  pageSize: number
}

export interface SourceInvestigationProjectionResponse {
  ok: boolean
  created: boolean
  job: SourceInvestigationJob
}

export interface SourceInvestigationQuery {
  page?: number
  pageSize?: number
  sourceSystem?: string
  environment?: string
  module?: string
  status?: string
  reviewStatus?: string
  subjectKind?: 'run' | 'incident'
  runId?: string
  canonicalRunKey?: string
  incidentId?: string
  fingerprint?: string
  dateFrom?: string
  dateTo?: string
}
