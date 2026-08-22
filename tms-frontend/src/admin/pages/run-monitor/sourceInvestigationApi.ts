import { requestBackendJson } from '../../../shared/api/backendClient'

import type {
  SourceInvestigationDetail,
  SourceInvestigationEvent,
  SourceInvestigationJob,
  SourceInvestigationListResponse,
  SourceInvestigationProjectionResponse,
  SourceInvestigationQuery,
  SourceInvestigationResult,
  SourceInvestigationReviewStatus,
  SourceInvestigationStatus,
} from './sourceInvestigationTypes'

const basePath = '/api/admin/run-observer/source-investigations'

export async function fetchSourceInvestigations(
  query: SourceInvestigationQuery,
): Promise<SourceInvestigationListResponse> {
  const search = new URLSearchParams()
  Object.entries(query).forEach(([key, value]) => {
    if (value !== undefined && value !== null && String(value).trim()) search.set(key, String(value))
  })
  const payload = await requestBackendJson<Record<string, unknown>>({
    path: `${basePath}?${search.toString()}`,
    backendTarget: 'local',
  })
  const items = array(payload.items).map(normalizeJob)
  return {
    ok: payload.ok !== false,
    items,
    total: number(payload.total, items.length),
    page: number(payload.page, query.page || 1),
    pageSize: number(payload.pageSize, query.pageSize || 20),
  }
}

export async function fetchSourceInvestigationDetail(jobId: string): Promise<SourceInvestigationDetail> {
  const payload = await requestBackendJson<Record<string, unknown>>({
    path: `${basePath}/${encodeURIComponent(jobId)}`,
    backendTarget: 'local',
  })
  return {
    ok: payload.ok !== false,
    job: normalizeJob(payload.job),
    events: array(payload.events).map(normalizeEvent),
  }
}

export async function cancelSourceInvestigation(jobId: string): Promise<SourceInvestigationJob> {
  return mutate(jobId, 'cancel')
}

export async function retrySourceInvestigation(jobId: string): Promise<SourceInvestigationJob> {
  return mutate(jobId, 'retry')
}

export async function reviewSourceInvestigation(
  jobId: string,
  decision: 'approve_change' | 'dismiss',
  note = '',
): Promise<SourceInvestigationJob> {
  const payload = await requestBackendJson<Record<string, unknown>>({
    method: 'POST',
    path: `${basePath}/${encodeURIComponent(jobId)}/review`,
    body: { decision, note },
    backendTarget: 'local',
  })
  return normalizeJob(payload.job)
}

export async function projectRunSourceInvestigation(
  canonicalRunKey: string,
  analysisId = '',
): Promise<SourceInvestigationProjectionResponse> {
  return project(`project-run/${encodeURIComponent(canonicalRunKey)}`, analysisId)
}

async function project(path: string, analysisId: string): Promise<SourceInvestigationProjectionResponse> {
  const payload = await requestBackendJson<Record<string, unknown>>({
    method: 'POST',
    path: `${basePath}/${path}`,
    body: { analysisId },
    backendTarget: 'local',
  })
  return {
    ok: payload.ok !== false,
    created: payload.created === true,
    job: normalizeJob(payload.job),
  }
}

async function mutate(jobId: string, action: 'cancel' | 'retry'): Promise<SourceInvestigationJob> {
  const payload = await requestBackendJson<Record<string, unknown>>({
    method: 'POST',
    path: `${basePath}/${encodeURIComponent(jobId)}/${action}`,
    body: {},
    backendTarget: 'local',
  })
  return normalizeJob(payload.job)
}

export function normalizeSourceInvestigationJob(value: unknown): SourceInvestigationJob {
  return normalizeJob(value)
}

function normalizeJob(value: unknown): SourceInvestigationJob {
  const job = object(value)
  const subject = object(job.subjectRef)
  const analysis = object(job.cloudAnalysis)
  const failure = object(job.failureEvidence)
  const evidenceFiles = array(job.evidenceFiles)
  const reviewResult = Object.keys(object(job.reviewResult)).length ? normalizeResult(job.reviewResult) : null
  const result = Object.keys(object(job.result)).length ? normalizeResult(job.result) : null
  return {
    jobId: string(job.jobId),
    sourceSystem: string(job.sourceSystem),
    environment: string(job.environment),
    module: string(job.module),
    subjectRef: {
      kind: string(subject.kind),
      runId: string(subject.runId),
      canonicalRunKey: string(subject.canonicalRunKey),
      attemptId: string(subject.attemptId),
      fingerprint: string(subject.fingerprint),
      analysisId: string(subject.analysisId),
    },
    cloudAnalysis: {
      analysisId: string(analysis.analysisId),
      summary: string(analysis.summary),
      severity: string(analysis.severity),
      category: string(analysis.category),
      rootCause: string(analysis.rootCause),
      recommendations: strings(analysis.recommendations),
      confidence: nullableNumber(analysis.confidence),
    },
    failureEvidence: {
      errorType: string(failure.errorType),
      message: string(failure.message),
      normalizedStackSymbols: strings(failure.normalizedStackSymbols),
      failedStep: string(failure.failedStep),
      fingerprint: string(failure.fingerprint),
      correlationId: string(failure.correlationId),
      occurredAt: string(failure.occurredAt),
      diagnosticEvidence: strings(failure.diagnosticEvidence),
    },
    evidenceFiles: evidenceFiles.map((item) => {
      const file = object(item)
      return {
        fileId: string(file.fileId),
        fileName: string(file.fileName),
        role: string(file.role),
        contentType: string(file.contentType),
        size: Math.max(0, number(file.size)),
        sha256: string(file.sha256),
      }
    }).filter((file) => file.fileId),
    status: status(job.status),
    executionAuthorization: string(job.executionAuthorization) || 'review_only',
    reviewStatus: reviewStatus(job.reviewStatus),
    reviewedByName: string(job.reviewedByName),
    reviewNote: string(job.reviewNote),
    reviewedAt: string(job.reviewedAt),
    assignedAgentId: string(job.assignedAgentId),
    attemptCount: number(job.attemptCount),
    retryCount: number(job.retryCount),
    reviewResult,
    result,
    error: string(job.error),
    createdAt: string(job.createdAt),
    updatedAt: string(job.updatedAt),
    completedAt: string(job.completedAt),
  }
}

function normalizeResult(value: unknown): SourceInvestigationResult {
  const result = object(value)
  const proposal = object(result.proposal)
  return {
    summary: string(result.summary),
    confidence: nullableNumber(result.confidence),
    resultMode: string(result.resultMode) || 'review',
    executedByLocalAgent: result.executedByLocalAgent === true,
    executionStatus: string(result.executionStatus),
    changeSummary: string(result.changeSummary),
    verificationSummary: string(result.verificationSummary),
    verificationPassed: result.verificationPassed === true,
    proposal: {
      summary: string(proposal.summary),
      approvalRequired: true,
    },
    sourceRefs: array(result.sourceRefs).map((item) => {
      const ref = object(item)
      return {
        repoAlias: string(ref.repoAlias),
        relativePath: string(ref.relativePath),
        startLine: Math.max(1, number(ref.startLine, 1)),
        endLine: Math.max(1, number(ref.endLine, 1)),
        symbol: string(ref.symbol),
        contentHash: string(ref.contentHash),
      }
    }),
  }
}

function normalizeEvent(value: unknown): SourceInvestigationEvent {
  const event = object(value)
  const details = object(event.details)
  const progress = object(details.progress)
  return {
    eventId: string(event.eventId),
    sequence: number(event.sequence),
    type: string(event.type),
    occurredAt: string(event.occurredAt),
    details: {
      action: string(details.action),
      reason: string(details.reason),
      retryCount: number(details.retryCount),
      agentId: string(details.agentId),
      previousAgentId: string(details.previousAgentId),
      actorId: string(details.actorId),
      ...(Object.keys(progress).length ? {
        progress: {
          phase: string(progress.phase),
          title: string(progress.title),
          tool: string(progress.tool),
          status: string(progress.status),
        },
      } : {}),
    },
  }
}

function reviewStatus(value: unknown): SourceInvestigationReviewStatus {
  const candidate = string(value).toLowerCase() as SourceInvestigationReviewStatus
  return ['not_ready', 'pending', 'approved_for_change', 'dismissed'].includes(candidate)
    ? candidate
    : 'unknown'
}

function status(value: unknown): SourceInvestigationStatus {
  const candidate = string(value).toLowerCase() as SourceInvestigationStatus
  return ['queued', 'leased', 'completed', 'failed', 'cancelled'].includes(candidate)
    ? candidate
    : 'unknown'
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function array(value: unknown): unknown[] { return Array.isArray(value) ? value : [] }
function string(value: unknown): string { return typeof value === 'string' ? value : '' }
function strings(value: unknown): string[] { return array(value).map(string).filter(Boolean) }
function number(value: unknown, fallback = 0): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}
function nullableNumber(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}
