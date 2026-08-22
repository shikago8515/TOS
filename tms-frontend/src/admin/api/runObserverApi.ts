import {
  buildBackendDownloadUrl,
  requestBackendJson,
} from '../../shared/api/backendClient'
import type {
  AgentTrace,
  AgentTraceAttempt,
  AgentTraceEvent,
  AgentTraceResult,
  AgentTraceScalar,
  RunObserverAnalysis,
  RunObserverArtifact,
  RunObserverAssistantAnswer,
  RunObserverDailyMetrics,
  RunObserverDailySummary,
  RunObserverDetailResponse,
  RunObserverDiagnosticBundle,
  RunObserverDiagnosticLog,
  RunObserverDiagnosticStep,
  RunObserverEvent,
  RunObserverIncident,
  RunObserverIncidentDetailResponse,
  RunObserverIncidentListResponse,
  RunObserverIncidentOccurrence,
  RunObserverIncidentQuery,
  RunObserverIncidentSeverity,
  RunObserverIncidentStatus,
  RunObserverListResponse,
  RunObserverQuery,
  RunObserverRun,
  RunObserverRunRef,
  RunObserverStatus,
  RunAnalysisPolicy,
  RunBusinessFollowUpEvent,
  RunBusinessStatus,
  RunOutcomeCategory,
} from '../pages/run-monitor/runMonitorTypes'

const runObserverBasePath = '/api/admin/run-observer'
const knownStatuses = new Set<RunObserverStatus>([
  'running', 'success', 'partial', 'failed', 'interrupted', 'canceled', 'unknown',
])

export async function fetchRunObserverRuns(
  query: RunObserverQuery = {},
): Promise<RunObserverListResponse> {
  const search = new URLSearchParams()
  setQuery(search, 'page', query.page)
  setQuery(search, 'pageSize', query.pageSize)
  setQuery(search, 'status', query.status)
  setQuery(search, 'sourceSystem', query.sourceSystem)
  setQuery(search, 'moduleId', query.moduleId)
  setQuery(search, 'outcomeCategory', query.outcomeCategory)
  setQuery(search, 'businessStatus', query.businessStatus)
  setQuery(search, 'keyword', query.keyword)
  setQuery(search, 'dateFrom', query.dateFrom)
  setQuery(search, 'dateTo', query.dateTo)
  const payload = await requestBackendJson<Record<string, unknown>>({
    path: `${runObserverBasePath}/runs?${search.toString()}`,
    backendTarget: 'local',
  })
  const items = readArray(payload.items).map(normalizeRun)
  return {
    ok: payload.ok !== false,
    items,
    total: readNumber(payload.total, items.length),
    page: readNumber(payload.page, query.page || 1),
    pageSize: readNumber(payload.pageSize, query.pageSize || 20),
  }
}

export async function fetchRunObserverDetail(
  run: RunObserverRunRef,
): Promise<RunObserverDetailResponse> {
  const payload = await requestBackendJson<Record<string, unknown>>({
    path: runResourcePath(run),
    backendTarget: 'local',
  })
  return {
    ok: payload.ok !== false,
    run: normalizeRun(readObject(payload.run)),
    events: readArray(payload.events).map(normalizeEvent),
    diagnostics: readArray(payload.diagnostics).map(normalizeDiagnostic),
    analyses: readArray(payload.analyses).map(normalizeAnalysis),
    businessFollowUpEvents: readArray(payload.businessFollowUpEvents).map(normalizeBusinessFollowUpEvent),
    agentTraces: readArray(payload.agentTraces).slice(0, 50).map(normalizeAgentTrace),
  }
}

export async function updateRunBusinessFollowUp(
  run: RunObserverRunRef,
  status: Exclude<RunBusinessStatus, 'not_applicable'>,
  note = '',
): Promise<RunObserverRun> {
  const payload = await requestBackendJson<Record<string, unknown>>({
    method: 'POST',
    path: `${runResourcePath(run)}/business-follow-up`,
    body: { status, note },
    backendTarget: 'local',
  })
  return normalizeRun(payload.run)
}

export async function fetchRunObserverDaily(
  summaryDate: string,
  sourceSystem = '',
  force = false,
): Promise<RunObserverDailySummary> {
  const search = new URLSearchParams()
  setQuery(search, 'sourceSystem', sourceSystem)
  if (force) search.set('force', 'true')
  const payload = await requestBackendJson<Record<string, unknown>>({
    path: `${runObserverBasePath}/daily/${encodePart(summaryDate)}?${search.toString()}`,
    backendTarget: 'local',
  })
  return normalizeDaily(readObject(payload.summary))
}

export async function retryRunObserverAnalysis(
  run: RunObserverRunRef,
): Promise<RunObserverAnalysis> {
  const payload = await requestBackendJson<Record<string, unknown>>({
    method: 'POST',
    path: `${runResourcePath(run)}/analysis-retry`,
    body: {},
    backendTarget: 'local',
  })
  return normalizeAnalysis(readObject(payload.analysis))
}

export async function askRunObserverAssistant(
  run: RunObserverRunRef,
  question: string,
): Promise<RunObserverAssistantAnswer> {
  const payload = await requestBackendJson<Record<string, unknown>>({
    method: 'POST',
    path: `${runResourcePath(run)}/assistant`,
    body: { question },
    timeoutMs: 45_000,
    backendTarget: 'local',
  })
  return normalizeAssistantAnswer(payload)
}

export async function fetchRunObserverIncidents(
  query: RunObserverIncidentQuery = {},
): Promise<RunObserverIncidentListResponse> {
  const search = new URLSearchParams()
  setQuery(search, 'page', query.page)
  setQuery(search, 'pageSize', query.pageSize)
  setQuery(search, 'status', query.status)
  setQuery(search, 'sourceSystem', query.sourceSystem)
  setQuery(search, 'component', query.component)
  setQuery(search, 'severity', query.severity)
  setQuery(search, 'keyword', query.keyword)
  setQuery(search, 'dateFrom', query.dateFrom)
  setQuery(search, 'dateTo', query.dateTo)
  const payload = await requestBackendJson<Record<string, unknown>>({
    path: `${runObserverBasePath}/incidents?${search.toString()}`,
    backendTarget: 'local',
  })
  const items = readArray(payload.items).map(normalizeIncident)
  return {
    ok: payload.ok !== false,
    items,
    total: readNumber(payload.total, items.length),
    page: readNumber(payload.page, query.page || 1),
    pageSize: readNumber(payload.pageSize, query.pageSize || 20),
  }
}

export async function fetchRunObserverIncidentDetail(
  incidentId: string,
): Promise<RunObserverIncidentDetailResponse> {
  const payload = await requestBackendJson<Record<string, unknown>>({
    path: `${runObserverBasePath}/incidents/${encodePart(incidentId)}`,
    backendTarget: 'local',
  })
  return {
    ok: payload.ok !== false,
    incident: normalizeIncident(payload.incident),
    occurrences: readArray(payload.occurrences).map(normalizeIncidentOccurrence),
    analyses: readArray(payload.analyses).map(normalizeAnalysis),
    agentTraces: readArray(payload.agentTraces).slice(0, 50).map(normalizeAgentTrace),
  }
}

export async function reanalyzeRunObserverIncident(
  incidentId: string,
): Promise<RunObserverAnalysis> {
  const payload = await requestBackendJson<Record<string, unknown>>({
    method: 'POST',
    path: `${runObserverBasePath}/incidents/${encodePart(incidentId)}/reanalyze`,
    body: {},
    backendTarget: 'local',
  })
  return normalizeAnalysis(payload.analysis)
}

export async function askRunObserverIncidentAssistant(
  incidentId: string,
  question: string,
): Promise<RunObserverAssistantAnswer> {
  const payload = await requestBackendJson<Record<string, unknown>>({
    method: 'POST',
    path: `${runObserverBasePath}/incidents/${encodePart(incidentId)}/assistant`,
    body: { question },
    timeoutMs: 45_000,
    backendTarget: 'local',
  })
  return normalizeAssistantAnswer(payload)
}

export async function buildRunObserverStreamUrl(sourceSystem = ''): Promise<string> {
  const search = new URLSearchParams()
  setQuery(search, 'sourceSystem', sourceSystem)
  return buildBackendDownloadUrl(
    `${runObserverBasePath}/stream?${search.toString()}`,
    'local',
  )
}

export function normalizeRun(value: unknown): RunObserverRun {
  const run = readObject(value)
  const status = normalizeStatus(run.status)
  return {
    canonicalRunKey: readString(run.canonicalRunKey),
    scopeKind: normalizeRunScopeKind(run.scopeKind),
    scopeId: readString(run.scopeId),
    sourceSystem: readString(run.sourceSystem),
    environment: readString(run.environment),
    instanceId: readString(run.instanceId),
    runId: readString(run.runId),
    attemptId: readString(run.attemptId),
    moduleId: readString(run.moduleId),
    batchId: readString(run.batchId),
    tenantId: readString(run.tenantId),
    organizationId: readString(run.organizationId),
    ownerUserId: readString(run.ownerUserId),
    ownerName: readString(run.ownerName),
    sequence: readNumber(run.sequence),
    status,
    message: readString(run.message),
    progressPercent: readNullableNumber(run.progressPercent),
    currentStepId: readString(run.currentStepId),
    currentStepName: readString(run.currentStepName),
    startedAt: readString(run.startedAt),
    finishedAt: readString(run.finishedAt),
    lastEventAt: readString(run.lastEventAt),
    lastHeartbeatAt: readString(run.lastHeartbeatAt),
    errorFingerprint: readString(run.errorFingerprint),
    outcomeCategory: normalizeOutcomeCategory(run.outcomeCategory, status),
    completionReason: readString(run.completionReason),
    failureDomain: normalizeFailureDomain(run.failureDomain),
    initiator: normalizeInitiator(run.initiator),
    analysisPolicy: normalizeAnalysisPolicy(run.analysisPolicy, status),
    analysisReason: readString(run.analysisReason),
    completedCount: readNullableNumber(run.completedCount),
    missingCount: readNullableNumber(run.missingCount),
    totalCount: readNullableNumber(run.totalCount),
    businessStatus: normalizeBusinessStatus(run.businessStatus),
    businessNote: readString(run.businessNote),
    businessReviewedBy: readString(run.businessReviewedBy),
    businessReviewedByName: readString(run.businessReviewedByName),
    businessReviewedAt: readString(run.businessReviewedAt),
  }
}

function normalizeBusinessFollowUpEvent(value: unknown): RunBusinessFollowUpEvent {
  const event = readObject(value)
  return {
    eventId: readString(event.eventId),
    canonicalRunKey: readString(event.canonicalRunKey),
    fromStatus: normalizeBusinessStatus(event.fromStatus),
    toStatus: normalizeBusinessStatus(event.toStatus),
    actorId: readString(event.actorId),
    actorName: readString(event.actorName),
    note: readString(event.note),
    createdAt: readString(event.createdAt),
  }
}

function normalizeEvent(value: unknown): RunObserverEvent {
  const event = readObject(value)
  const source = readObject(event.source)
  const run = readObject(event.run)
  return {
    eventId: readString(event.eventId),
    sequence: readNumber(event.sequence),
    type: readString(event.type),
    occurredAt: readString(event.occurredAt),
    source: {
      system: readString(source.system),
      instanceId: readString(source.instanceId),
      environment: readString(source.environment),
      version: readString(source.version),
    },
    run: {
      runId: readString(run.runId),
      moduleId: readString(run.moduleId),
      attemptId: readString(run.attemptId),
      batchId: readString(run.batchId),
      trigger: readString(run.trigger),
    },
    payload: readObject(event.payload),
  }
}

function normalizeDiagnostic(value: unknown): RunObserverDiagnosticBundle {
  const bundle = readObject(value)
  const source = readObject(bundle.source)
  return {
    bundleId: readString(bundle.bundleId),
    capturedAt: readString(bundle.capturedAt),
    trigger: readString(bundle.trigger),
    helperVersion: readString(bundle.helperVersion),
    truncated: bundle.truncated === true,
    source: {
      system: readString(source.system),
      instanceId: readString(source.instanceId),
      environment: readString(source.environment),
    },
    steps: readArray(bundle.steps).map(normalizeStep),
    logs: readArray(bundle.logs).map(normalizeLog),
    artifacts: readArray(bundle.artifacts).map(normalizeArtifact),
    error: readObject(bundle.error),
    context: readObject(bundle.context),
  }
}

function normalizeStep(value: unknown): RunObserverDiagnosticStep {
  const step = readObject(value)
  return {
    stepId: readString(step.stepId),
    name: readString(step.name),
    status: readString(step.status),
    startedAt: readString(step.startedAt),
    finishedAt: readString(step.finishedAt),
    message: readString(step.message),
  }
}

function normalizeLog(value: unknown): RunObserverDiagnosticLog {
  const log = readObject(value)
  return {
    occurredAt: readString(log.occurredAt),
    level: readString(log.level) || 'info',
    message: readString(log.message),
    stepId: readString(log.stepId),
  }
}

function normalizeArtifact(value: unknown): RunObserverArtifact {
  const artifact = readObject(value)
  return {
    fileId: readString(artifact.fileId),
    name: readString(artifact.name),
    size: readNumber(artifact.size),
    sha256: readString(artifact.sha256),
    role: readString(artifact.role),
    downloadPath: readString(artifact.downloadPath),
  }
}

function normalizeAnalysis(value: unknown): RunObserverAnalysis {
  const analysis = readObject(value)
  return {
    analysisId: readString(analysis.analysisId),
    provider: readString(analysis.provider),
    severity: readString(analysis.severity),
    category: readString(analysis.category),
    confidence: readNullableNumber(analysis.confidence),
    fingerprint: readString(analysis.fingerprint),
    summary: readString(analysis.summary),
    suggestions: readStringArray(analysis.suggestions),
    safeToRetry: typeof analysis.safeToRetry === 'boolean' ? analysis.safeToRetry : null,
    evidence: readStringArray(analysis.evidence),
    evidenceReferences: readStringArray(analysis.evidenceReferences),
    question: readString(analysis.question),
    answer: readString(analysis.answer) || readString(analysis.message),
    createdAt: readString(analysis.createdAt),
  }
}

const agentEventDetailKeys = new Set([
  'attempt', 'tool', 'reason', 'errorType', 'durationMs', 'missingCapabilities',
  'argumentKeys', 'retryable', 'delayMs', 'provider',
  'delaySeconds',
])

export function normalizeAgentTrace(value: unknown): AgentTrace {
  const trace = readObject(value)
  return {
    taskId: readString(trace.taskId),
    traceId: readString(trace.traceId),
    correlationId: readString(trace.correlationId),
    provider: readString(trace.provider),
    status: readString(trace.status).toLowerCase() || 'unknown',
    mode: readString(trace.mode) || 'analysis',
    question: readString(trace.question),
    createdAt: readString(trace.createdAt),
    updatedAt: readString(trace.updatedAt),
    attempts: readArray(trace.attempts).slice(0, 20).map(normalizeAgentTraceAttempt),
    events: readArray(trace.events).slice(0, 500).map(normalizeAgentTraceEvent),
    result: Object.keys(readObject(trace.result)).length > 0
      ? normalizeAgentTraceResult(trace.result)
      : null,
    error: Object.keys(readObject(trace.error)).length > 0
      ? {
          code: readString(readObject(trace.error).code),
          message: readString(readObject(trace.error).message),
          errorType: readString(readObject(trace.error).errorType),
          retryable: readObject(trace.error).retryable === true,
        }
      : null,
  }
}

function normalizeAgentTraceAttempt(value: unknown): AgentTraceAttempt {
  const attempt = readObject(value)
  return {
    attempt: readNumber(attempt.attempt),
    provider: readString(attempt.provider),
    status: readString(attempt.status).toLowerCase() || 'unknown',
    startedAt: readString(attempt.startedAt),
    finishedAt: readString(attempt.finishedAt),
    durationMs: Math.max(0, readNumber(attempt.durationMs)),
    errorCode: readString(attempt.errorCode),
    retryable: attempt.retryable === true,
  }
}

function normalizeAgentTraceEvent(value: unknown): AgentTraceEvent {
  const event = readObject(value)
  const details = readObject(event.details)
  const safeDetails: Record<string, AgentTraceScalar> = {}
  agentEventDetailKeys.forEach((key) => {
    const scalar = readAgentTraceScalar(details[key])
    if (scalar !== null) safeDetails[key] = scalar
  })
  return {
    eventId: readNumber(event.eventId),
    type: readString(event.type),
    createdAt: readString(event.createdAt),
    details: safeDetails,
  }
}

function normalizeAgentTraceResult(value: unknown): AgentTraceResult {
  const result = readObject(value)
  const metadata = readObject(result.providerMetadata)
  return {
    attempts: readNumber(result.attempts),
    providerMetadata: {
      mode: readString(metadata.mode),
      toolAccess: readAgentTraceScalar(metadata.toolAccess) ?? '',
      localEvidencePages: Math.max(0, readNumber(metadata.localEvidencePages)),
      localEvidenceStatuses: readStringArray(metadata.localEvidenceStatuses),
    },
    summary: readString(result.summary),
    category: readString(result.category),
    evidence: readStringArray(result.evidence),
  }
}

function readAgentTraceScalar(value: unknown): AgentTraceScalar | null {
  if (typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (Array.isArray(value)) return value.map(readString).filter(Boolean).slice(0, 32)
  return null
}

function normalizeIncident(value: unknown): RunObserverIncident {
  const incident = readObject(value)
  const source = readObject(incident.source)
  const runRef = readObject(incident.runRef)
  const latestAnalysis = readObject(incident.latestAnalysis)
  return {
    incidentId: readString(incident.incidentId) || readString(incident.latestIncidentId),
    sourceSystem: readString(incident.sourceSystem) || readString(source.system),
    environment: readString(incident.environment) || readString(source.environment),
    instanceId: readString(incident.instanceId) || readString(source.instanceId),
    component: readString(incident.component),
    kind: readString(incident.kind) || readString(incident.type),
    severity: normalizeIncidentSeverity(incident.severity),
    status: normalizeIncidentStatus(incident.status),
    fingerprint: readString(incident.fingerprint),
    summary: readString(incident.summary) || readString(incident.message),
    count: readNumber(incident.count, readNumber(incident.occurrenceCount)),
    firstSeenAt: readString(incident.firstSeenAt),
    lastSeenAt: readString(incident.lastSeenAt),
    runRef: readString(runRef.runId)
      ? {
          sourceSystem: readString(runRef.sourceSystem) || readString(incident.sourceSystem),
          environment: readString(runRef.environment) || readString(incident.environment),
          runId: readString(runRef.runId),
          canonicalRunKey: readString(runRef.canonicalRunKey),
          scopeKind: normalizeRunScopeKind(runRef.scopeKind),
          scopeId: readString(runRef.scopeId),
        }
      : null,
    latestAnalysis: Object.keys(latestAnalysis).length > 0 ? normalizeAnalysis(latestAnalysis) : null,
    outcomeCategory: normalizeOutcomeCategory(incident.outcomeCategory, 'failed'),
    analysisPolicy: normalizeAnalysisPolicy(incident.analysisPolicy, 'failed'),
    analysisReason: readString(incident.analysisReason),
    completionReason: readString(incident.completionReason),
    failureDomain: normalizeFailureDomain(incident.failureDomain),
    initiator: normalizeInitiator(incident.initiator),
  }
}

function normalizeIncidentOccurrence(value: unknown): RunObserverIncidentOccurrence {
  const occurrence = readObject(value)
  const source = readObject(occurrence.source)
  const runRef = readObject(occurrence.runRef)
  return {
    occurrenceId: readString(occurrence.occurrenceId) || readString(occurrence.eventId),
    occurredAt: readString(occurrence.occurredAt) || readString(occurrence.capturedAt),
    message: readString(occurrence.message) || readString(occurrence.summary),
    instanceId: readString(occurrence.instanceId) || readString(source.instanceId),
    eventType: readString(occurrence.eventType) || readString(occurrence.type),
    evidence: readStringArray(occurrence.evidence),
    runRef: readString(runRef.runId)
      ? {
          sourceSystem: readString(runRef.sourceSystem),
          environment: readString(runRef.environment),
          runId: readString(runRef.runId),
          canonicalRunKey: readString(runRef.canonicalRunKey),
          scopeKind: normalizeRunScopeKind(runRef.scopeKind),
          scopeId: readString(runRef.scopeId),
        }
      : null,
  }
}

function normalizeAssistantAnswer(payload: Record<string, unknown>): RunObserverAssistantAnswer {
  const nestedAnswer = readObject(payload.answer)
  const answerValue = typeof payload.answer === 'string'
    ? payload.answer
    : readString(nestedAnswer.answer) || readString(nestedAnswer.message)
  return {
    analysisId: readString(payload.analysisId)
      || readString(nestedAnswer.analysisId)
      || readString(nestedAnswer.answerId),
    message: readString(payload.message) || readString(nestedAnswer.message),
    answer: answerValue,
    evidenceReferences: readStringArray(payload.evidenceReferences).length > 0
      ? readStringArray(payload.evidenceReferences)
      : readStringArray(nestedAnswer.evidenceReferences).length > 0
        ? readStringArray(nestedAnswer.evidenceReferences)
        : readStringArray(nestedAnswer.evidence),
    createdAt: readString(payload.createdAt) || readString(nestedAnswer.createdAt) || new Date().toISOString(),
  }
}

function normalizeDaily(value: unknown): RunObserverDailySummary {
  const summary = readObject(value)
  const metrics = readObject(summary.metrics)
  const activity = readObject(summary.activity)
  const runActivity = readObject(activity.runs)
  const incidentActivity = readObject(activity.incidents)
  const rawCounts = readObject(metrics.counts)
  const counts: RunObserverDailyMetrics['counts'] = {}
  knownStatuses.forEach((status) => {
    if (rawCounts[status] !== undefined) counts[status] = readNumber(rawCounts[status])
  })
  return {
    schemaVersion: readString(summary.schemaVersion) || '1.0',
    date: readString(summary.date),
    timezone: readString(summary.timezone) || 'Asia/Shanghai',
    rangeStart: readString(summary.rangeStart),
    rangeEnd: readString(summary.rangeEnd),
    sourceSystem: readString(summary.sourceSystem),
    tenantId: readString(summary.tenantId),
    metrics: {
      total: readNumber(metrics.total),
      counts,
      successRate: readNumber(metrics.successRate),
      averageDurationSeconds: readNumber(metrics.averageDurationSeconds),
      topFailureModules: readArray(metrics.topFailureModules).map((item) => {
        const row = readObject(item)
        return { moduleId: readString(row.moduleId), count: readNumber(row.count) }
      }),
    },
    activity: {
      runs: {
        total: readNumber(runActivity.total, readNumber(metrics.total)),
        hourly: normalizeHourlyActivity(runActivity.hourly, (hour, row) => ({
          hour,
          total: readNumber(row.total),
          running: readNumber(row.running),
          success: readNumber(row.success),
          issues: readNumber(row.issues),
        })),
      },
      incidents: {
        total: readNumber(incidentActivity.total),
        hourly: normalizeHourlyActivity(incidentActivity.hourly, (hour, row) => ({
          hour,
          total: readNumber(row.total),
        })),
      },
    },
    generatedAt: readString(summary.generatedAt),
  }
}

function normalizeHourlyActivity<T>(
  value: unknown,
  normalize: (hour: number, row: Record<string, unknown>) => T,
): T[] {
  const byHour = new Map<number, Record<string, unknown>>()
  readArray(value).forEach((item) => {
    const row = readObject(item)
    const hour = readNumber(row.hour, -1)
    if (Number.isInteger(hour) && hour >= 0 && hour < 24) byHour.set(hour, row)
  })
  return Array.from({ length: 24 }, (_, hour) => normalize(hour, byHour.get(hour) || {}))
}

function setQuery(search: URLSearchParams, key: string, value: unknown): void {
  if (value === undefined || value === null || String(value).trim() === '') return
  search.set(key, String(value))
}

function encodePart(value: string): string {
  return encodeURIComponent(String(value || '').trim())
}

function runResourcePath(run: RunObserverRunRef): string {
  const canonicalRunKey = String(run.canonicalRunKey || '').trim().toLowerCase()
  if (/^[a-f0-9]{64}$/.test(canonicalRunKey)) {
    return `${runObserverBasePath}/runs/by-key/${canonicalRunKey}`
  }
  return `${runObserverBasePath}/runs/${encodePart(run.sourceSystem)}/${encodePart(run.environment)}/${encodePart(run.runId)}`
}

function normalizeRunScopeKind(value: unknown): RunObserverRun['scopeKind'] {
  const scopeKind = readString(value).toLowerCase()
  return ['tenant', 'owner', 'instance', 'legacy'].includes(scopeKind)
    ? scopeKind as RunObserverRun['scopeKind']
    : ''
}

function normalizeStatus(value: unknown): RunObserverStatus {
  const status = readString(value).toLowerCase() as RunObserverStatus
  return knownStatuses.has(status) ? status : 'unknown'
}

function normalizeOutcomeCategory(
  value: unknown,
  status: RunObserverStatus,
): RunOutcomeCategory {
  const category = readString(value).toLowerCase() as RunOutcomeCategory
  if (['running', 'success', 'user_stopped', 'business_incomplete', 'technical_failure', 'needs_review'].includes(category)) {
    return category
  }
  if (status === 'success') return 'success'
  if (status === 'canceled') return 'user_stopped'
  if (status === 'failed' || status === 'interrupted') return 'technical_failure'
  if (status === 'partial') return 'needs_review'
  if (status === 'running') return 'running'
  return 'unknown'
}

function normalizeBusinessStatus(value: unknown): RunBusinessStatus {
  const status = readString(value).toLowerCase() as RunBusinessStatus
  return ['not_applicable', 'pending', 'acknowledged', 'resolved'].includes(status)
    ? status
    : 'not_applicable'
}

function normalizeAnalysisPolicy(
  value: unknown,
  status: RunObserverStatus,
): RunAnalysisPolicy {
  const policy = readString(value).toLowerCase()
  if (policy === 'skip' || policy === 'manual' || policy === 'automatic') return policy
  if (status === 'failed' || status === 'interrupted') return 'automatic'
  if (status === 'partial') return 'automatic'
  return 'skip'
}

function normalizeFailureDomain(value: unknown): RunObserverRun['failureDomain'] {
  const domain = readString(value).toLowerCase()
  return ['none', 'business', 'technical'].includes(domain)
    ? domain as RunObserverRun['failureDomain']
    : 'unknown'
}

function normalizeInitiator(value: unknown): RunObserverRun['initiator'] {
  const initiator = readString(value).toLowerCase()
  if (initiator === 'operator') return 'user'
  return ['user', 'system', 'scheduler'].includes(initiator)
    ? initiator as RunObserverRun['initiator']
    : 'unknown'
}

function normalizeIncidentSeverity(value: unknown): RunObserverIncidentSeverity {
  const rawSeverity = readString(value).toLowerCase()
  const severityAliases: Record<string, RunObserverIncidentSeverity> = {
    fatal: 'critical',
    error: 'high',
    warning: 'medium',
    warn: 'medium',
  }
  const severity = (severityAliases[rawSeverity] || rawSeverity) as RunObserverIncidentSeverity
  return ['critical', 'high', 'medium', 'low', 'info'].includes(severity) ? severity : 'unknown'
}

function normalizeIncidentStatus(value: unknown): RunObserverIncidentStatus {
  const rawStatus = readString(value).toLowerCase()
  if (!rawStatus) return 'open'
  const statusAliases: Record<string, RunObserverIncidentStatus> = {
    active: 'open',
    new: 'open',
    triggered: 'open',
    analyzing: 'investigating',
    closed: 'resolved',
  }
  const status = (statusAliases[rawStatus] || rawStatus) as RunObserverIncidentStatus
  return ['open', 'investigating', 'resolved', 'ignored'].includes(status) ? status : 'unknown'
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

function readStringArray(value: unknown): string[] {
  return readArray(value).map((item) => readString(item)).filter(Boolean)
}

function readNumber(value: unknown, fallback = 0): number {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

function readNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}
