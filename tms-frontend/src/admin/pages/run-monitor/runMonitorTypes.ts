export type RunObserverStatus =
  | 'running'
  | 'success'
  | 'partial'
  | 'failed'
  | 'interrupted'
  | 'canceled'
  | 'unknown'

export type RunOutcomeCategory =
  | 'running'
  | 'success'
  | 'user_stopped'
  | 'business_incomplete'
  | 'technical_failure'
  | 'needs_review'
  | 'unknown'

export type RunAnalysisPolicy = 'skip' | 'manual' | 'automatic'
export type RunBusinessStatus = 'not_applicable' | 'pending' | 'acknowledged' | 'resolved'

export interface RunObserverRunRef {
  sourceSystem: string
  environment: string
  runId: string
  canonicalRunKey?: string
  scopeKind?: 'tenant' | 'owner' | 'instance' | 'legacy' | ''
  scopeId?: string
}

export interface RunObserverRun extends RunObserverRunRef {
  instanceId: string
  deviceId?: string
  workspaceId?: string
  instanceMetadata?: Record<string, unknown>
  attemptId: string
  moduleId: string
  batchId: string
  tenantId: string
  organizationId: string
  ownerUserId: string
  ownerName: string
  sequence: number
  status: RunObserverStatus
  message: string
  progressPercent: number | null
  currentStepId: string
  currentStepName: string
  startedAt: string
  finishedAt: string
  lastEventAt: string
  lastHeartbeatAt: string
  errorFingerprint: string
  outcomeCategory: RunOutcomeCategory
  completionReason: string
  failureDomain: 'none' | 'business' | 'technical' | 'unknown'
  initiator: 'user' | 'system' | 'scheduler' | 'unknown'
  analysisPolicy: RunAnalysisPolicy
  analysisReason: string
  completedCount: number | null
  missingCount: number | null
  totalCount: number | null
  businessStatus: RunBusinessStatus
  businessNote: string
  businessReviewedBy: string
  businessReviewedByName: string
  businessReviewedAt: string
}

export interface RunObserverListResponse {
  ok: boolean
  items: RunObserverRun[]
  total: number
  page: number
  pageSize: number
}

export interface RunObserverEvent {
  eventId: string
  sequence: number
  type: string
  occurredAt: string
  source: {
    system: string
    instanceId: string
    environment: string
    version?: string
  }
  run: {
    runId: string
    moduleId: string
    attemptId: string
    batchId?: string
    trigger?: string
  }
  payload: Record<string, unknown>
}

export interface RunBusinessFollowUpEvent {
  eventId: string
  canonicalRunKey: string
  fromStatus: RunBusinessStatus
  toStatus: RunBusinessStatus
  actorId: string
  actorName: string
  note: string
  createdAt: string
}

export interface RunObserverDiagnosticStep {
  stepId: string
  name: string
  status: string
  startedAt: string
  finishedAt: string
  message: string
}

export interface RunObserverDiagnosticLog {
  occurredAt: string
  level: string
  message: string
  stepId: string
}

export interface RunObserverArtifact {
  fileId: string
  name: string
  size: number
  sha256: string
  role: string
  downloadPath: string
}

export interface RunObserverDiagnosticBundle {
  bundleId: string
  capturedAt: string
  trigger: string
  helperVersion: string
  truncated: boolean
  source: {
    system: string
    instanceId: string
    environment: string
  }
  steps: RunObserverDiagnosticStep[]
  logs: RunObserverDiagnosticLog[]
  artifacts: RunObserverArtifact[]
  error: Record<string, unknown>
  context: Record<string, unknown>
}

export interface RunObserverAnalysis {
  analysisId: string
  provider: string
  severity: string
  category: string
  confidence: number | null
  fingerprint: string
  summary: string
  suggestions: string[]
  safeToRetry: boolean | null
  evidence: string[]
  evidenceReferences: string[]
  question: string
  answer: string
  createdAt: string
}

export type AgentTraceScalar = string | number | boolean | string[]

export interface AgentTraceAttempt {
  attempt: number
  provider: string
  status: string
  startedAt: string
  finishedAt: string
  durationMs: number
  errorCode: string
  retryable: boolean
}

export interface AgentTraceEvent {
  eventId: number
  type: string
  createdAt: string
  details: Record<string, AgentTraceScalar>
}

export interface AgentTraceResult {
  attempts: number
  providerMetadata: {
    mode: string
    toolAccess: AgentTraceScalar
    localEvidencePages: number
    localEvidenceStatuses: string[]
  }
  summary: string
  category: string
  evidence: string[]
}

export interface AgentTraceError {
  code: string
  message: string
  errorType: string
  retryable: boolean
}

export interface AgentTrace {
  taskId: string
  traceId: string
  correlationId: string
  provider: string
  status: string
  mode: string
  question: string
  createdAt: string
  updatedAt: string
  attempts: AgentTraceAttempt[]
  events: AgentTraceEvent[]
  result: AgentTraceResult | null
  error: AgentTraceError | null
}

export interface RunObserverDetailResponse {
  ok: boolean
  run: RunObserverRun
  events: RunObserverEvent[]
  diagnostics: RunObserverDiagnosticBundle[]
  analyses: RunObserverAnalysis[]
  businessFollowUpEvents: RunBusinessFollowUpEvent[]
  agentTraces: AgentTrace[]
}

export interface RunObserverDailyMetrics {
  total: number
  counts: Partial<Record<RunObserverStatus, number>>
  successRate: number
  averageDurationSeconds: number
  topFailureModules: Array<{ moduleId: string; count: number }>
}

export interface RunObserverHourlyRunActivity {
  hour: number
  total: number
  running: number
  success: number
  issues: number
}

export interface RunObserverHourlyIncidentActivity {
  hour: number
  total: number
}

export interface RunObserverDailyActivity {
  runs: { total: number; hourly: RunObserverHourlyRunActivity[] }
  incidents: { total: number; hourly: RunObserverHourlyIncidentActivity[] }
}

export interface RunObserverDailySummary {
  schemaVersion: string
  date: string
  timezone: string
  rangeStart: string
  rangeEnd: string
  sourceSystem: string
  tenantId: string
  metrics: RunObserverDailyMetrics
  activity: RunObserverDailyActivity
  generatedAt: string
}

export interface RunObserverStreamSignal extends RunObserverRunRef {
  kind: string
  instanceId?: string
  attemptId?: string
  tenantId?: string
  status?: RunObserverStatus
  lastEventAt?: string
  analysisId?: string
}

export interface RunObserverAssistantAnswer {
  analysisId: string
  message: string
  answer: string
  evidenceReferences: string[]
  createdAt: string
}

export interface GlobalRunAssistantRequest {
  question: string
  userId?: string
  deviceId?: string
  workspaceId?: string
  dateFrom?: string
  dateTo?: string
}

export interface GlobalRunAssistantCandidate {
  userId: string
  name: string
  latestRunAt: string
  deviceIds: string[]
  workspaceIds: string[]
}

export interface GlobalRunAssistantRange {
  start: string
  end: string
}

export interface GlobalRunAssistantSummary {
  ok: boolean
  tenantId: string
  userId: string
  range: GlobalRunAssistantRange | null
  totalRuns: number
  failureRuns: number
  statusCounts: Record<string, number>
  topFailureModules: Array<{ moduleId: string; count: number }>
  topFingerprints: Array<{ fingerprint: string; count: number }>
  recentFailures: RunObserverRun[]
}

export interface GlobalRunAssistantToolTrace {
  tool: string
  status: string
  count: number | null
  failureRuns: number | null
  reason?: string
  requestId?: string
  component?: string
  canonicalRunKey?: string
  provider?: string
  details?: Record<string, string | number | boolean | null>
}

export interface GlobalRunAssistantTopUser {
  userId: string
  ownerName: string
  totalRuns: number
  failureRuns: number
  lastRunAt: string
}

export interface MonitorErrorLogExport {
  available: boolean
  sourceId: string
  format: string
  errorOnly: boolean
  lineCount: number
  sha256: string
  expiresAt: string
}

export interface GlobalRunAssistantEvidenceRequest {
  requestId: string
  status: string
  reason: string
  canonicalRunKey: string
  runId: string
  component: string
  logScope: string
  returnedBytes: number | null
  hasMore: boolean
  errorLogExport?: MonitorErrorLogExport | null
}

export interface MonitorLogFileAttachment {
  requestId: string
  sourceId: string
  status: 'pending' | 'fulfilled' | 'unavailable' | 'denied' | 'failed' | string
  reason: string
  filename: string
  contentType: string
  lineCount: number
  sizeBytes: number
  sha256: string
  truncated: boolean
  redacted: boolean
  expiresAt: string
}

export interface GlobalRunAssistantModelAnalysis {
  answerId: string
  provider: string
  model: string
  status: string
  durationMs: number | null
  usage: {
    promptTokens: number | null
    completionTokens: number | null
    totalTokens: number | null
  }
}

export interface GlobalRunAssistantAnswer {
  text: string
  requiresDisambiguation: boolean
  candidates: GlobalRunAssistantCandidate[]
  requester: { userId: string; name: string } | null
  subject: GlobalRunAssistantCandidate | null
  scope?: { kind: string; tenantId: string } | null
  range: GlobalRunAssistantRange | null
  summary: GlobalRunAssistantSummary | null
  topUsers?: GlobalRunAssistantTopUser[]
  runs: RunObserverRun[]
  toolTrace: GlobalRunAssistantToolTrace[]
  dataSource?: string
  evidenceReferences?: string[]
  evidenceRequest?: GlobalRunAssistantEvidenceRequest | null
  logFiles?: MonitorLogFileAttachment[]
  analysis?: GlobalRunAssistantModelAnalysis | null
}

export interface GlobalRunEvidenceRequest {
  canonicalRunKey: string
  userId?: string
  purpose: string
  component: string
  query?: string
  maxLines?: number
  maxBytes?: number
}

export interface GlobalRunEvidenceReceipt {
  ok: boolean
  requestId: string
  status: 'queued' | string
  reason: string
}

export type MonitorConversationStatus = 'active' | 'archived'

export interface MonitorConversation {
  conversationId: string
  title: string
  subjectUserId: string | null
  status: MonitorConversationStatus
  turnCount: number
  createdAt: string
  updatedAt: string
  lastTurnAt: string
}

export interface MonitorConversationPage {
  ok: boolean
  items: MonitorConversation[]
  total: number
  page: number
  pageSize: number
}

export interface MonitorConversationTurn {
  turnId: string
  role: 'user' | 'assistant'
  content: string
  metadata: Record<string, unknown>
  createdAt: string
}

export interface MonitorConversationTurnPage {
  ok: boolean
  conversation: MonitorConversation
  items: MonitorConversationTurn[]
  total: number
  page: number
  pageSize: number
}

export interface MonitorConversationAskRequest {
  question: string
  deviceId?: string
  workspaceId?: string
  dateFrom?: string
  dateTo?: string
}

export interface MonitorConversationAskResponse {
  ok: boolean
  conversation: MonitorConversation
  userTurn: MonitorConversationTurn
  assistantTurn: MonitorConversationTurn
  answer: GlobalRunAssistantAnswer
}

export interface MonitorConversationTurnRun {
  turnRunId: string
  conversationId: string
  status: 'queued' | 'running' | 'completed' | 'failed'
  createdAt: string
  updatedAt: string
}

export interface MonitorConversationTurnRunStartResponse {
  ok: boolean
  turnRun: MonitorConversationTurnRun
}

export interface MonitorDailyTrendItem {
  date: string
  totalRuns: number
  failureRuns: number
}

export interface MonitorUserTelemetrySummary {
  userId: string
  totalRuns: number
  failureRuns: number
  lastRunAt: string
  lastStatus: string
  deviceIds: string[]
  workspaceIds: string[]
}

export interface MonitorAutomaticAnalysis {
  ok: boolean
  tenantId: string
  subjectUserId: string | null
  range: GlobalRunAssistantRange | null
  totalRuns: number
  failureRuns: number
  statusCounts: Record<string, number>
  topFailureModules: Array<{ moduleId: string; count: number }>
  topFingerprints: Array<{ fingerprint: string; count: number }>
  recentFailures: RunObserverRun[]
  dailyTrend: MonitorDailyTrendItem[]
  userSummaries: MonitorUserTelemetrySummary[]
  scannedRuns: number
  totalMatchingRuns: number
  truncated: boolean
  generatedAt: string
  dataSource: 'structured_run_telemetry' | string
}

export type RunObserverIncidentSeverity =
  | 'critical'
  | 'high'
  | 'medium'
  | 'low'
  | 'info'
  | 'unknown'

export type RunObserverIncidentStatus =
  | 'open'
  | 'investigating'
  | 'resolved'
  | 'ignored'
  | 'unknown'

export interface RunObserverIncident {
  incidentId: string
  sourceSystem: string
  environment: string
  instanceId: string
  component: string
  kind: string
  severity: RunObserverIncidentSeverity
  status: RunObserverIncidentStatus
  fingerprint: string
  summary: string
  count: number
  firstSeenAt: string
  lastSeenAt: string
  runRef: RunObserverRunRef | null
  latestAnalysis: RunObserverAnalysis | null
  outcomeCategory: RunOutcomeCategory
  analysisPolicy: RunAnalysisPolicy
  analysisReason: string
  completionReason: string
  failureDomain: 'none' | 'business' | 'technical' | 'unknown'
  initiator: 'user' | 'system' | 'scheduler' | 'unknown'
}

export interface RunObserverIncidentOccurrence {
  occurrenceId: string
  occurredAt: string
  message: string
  instanceId: string
  eventType: string
  evidence: string[]
  runRef: RunObserverRunRef | null
}

export interface RunObserverIncidentListResponse {
  ok: boolean
  items: RunObserverIncident[]
  total: number
  page: number
  pageSize: number
}

export interface RunObserverIncidentDetailResponse {
  ok: boolean
  incident: RunObserverIncident
  occurrences: RunObserverIncidentOccurrence[]
  analyses: RunObserverAnalysis[]
  agentTraces: AgentTrace[]
}

export interface RunObserverIncidentQuery {
  page?: number
  pageSize?: number
  status?: string
  sourceSystem?: string
  component?: string
  severity?: string
  keyword?: string
  dateFrom?: string
  dateTo?: string
}

export interface RunObserverQuery {
  page?: number
  pageSize?: number
  status?: string
  sourceSystem?: string
  moduleId?: string
  outcomeCategory?: RunOutcomeCategory | ''
  businessStatus?: RunBusinessStatus | ''
  keyword?: string
  dateFrom?: string
  dateTo?: string
}

export interface RunHourBucket {
  hour: number
  total: number
  running: number
  success: number
  issues: number
  tone: 'idle' | 'running' | 'success' | 'issue' | 'mixed'
}

export interface IncidentHourBucket {
  hour: number
  total: number
}

export type RunObserverConnectionState = 'connecting' | 'connected' | 'fallback' | 'unavailable'

export interface RunMonitorFilters {
  sourceSystem: string
  status: string
  moduleId: string
  keyword: string
}

export interface RunIncidentFilters {
  sourceSystem: string
  status: string
  severity: string
  component: string
  keyword: string
}
