import type {
  IncidentHourBucket,
  RunHourBucket,
  RunObserverAnalysis,
  RunObserverArtifact,
  RunObserverDetailResponse,
  RunObserverDiagnosticStep,
  RunObserverIncident,
  RunObserverRun,
  RunObserverStatus,
} from './runMonitorTypes'

const issueStatuses = new Set<RunObserverStatus>(['failed', 'partial', 'interrupted', 'canceled'])

export function todayInBeijing(now = new Date()): string {
  const shifted = new Date(now.getTime() + 8 * 60 * 60 * 1000)
  return shifted.toISOString().slice(0, 10)
}

export function buildBeijingDayRange(dateValue: string): { dateFrom: string; dateTo: string } {
  const normalizedDate = /^\d{4}-\d{2}-\d{2}$/.test(dateValue) ? dateValue : todayInBeijing()
  const nextDay = new Date(`${normalizedDate}T00:00:00Z`)
  nextDay.setUTCDate(nextDay.getUTCDate() + 1)
  return {
    dateFrom: `${normalizedDate}T00:00:00+08:00`,
    dateTo: `${nextDay.toISOString().slice(0, 10)}T00:00:00+08:00`,
  }
}

export function buildHourlyRunBuckets(runs: readonly RunObserverRun[], selectedDate: string): RunHourBucket[] {
  const buckets: RunHourBucket[] = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    total: 0,
    running: 0,
    success: 0,
    issues: 0,
    tone: 'idle',
  }))

  runs.forEach((run) => {
    const parts = readBeijingParts(run.startedAt || run.lastEventAt)
    if (!parts || parts.date !== selectedDate) return
    const bucket = buckets[parts.hour]
    if (!bucket) return
    bucket.total += 1
    if (run.status === 'running') bucket.running += 1
    else if (run.status === 'success') bucket.success += 1
    else if (run.outcomeCategory !== 'user_stopped' && issueStatuses.has(run.status)) bucket.issues += 1
  })

  return buckets.map((bucket) => ({ ...bucket, tone: readBucketTone(bucket) }))
}

/**
 * Build a resilient incident track from the incident list when the daily
 * summary endpoint is unavailable or still returns its legacy schema.
 *
 * Incident rows are fingerprint groups, so the fallback deliberately counts
 * visible groups at their latest occurrence hour. The daily endpoint remains
 * the authoritative source whenever it exposes the complete 24-hour track.
 */
export function buildHourlyIncidentBuckets(
  incidents: readonly RunObserverIncident[],
  selectedDate: string,
): IncidentHourBucket[] {
  const buckets: IncidentHourBucket[] = Array.from(
    { length: 24 },
    (_, hour) => ({ hour, total: 0 }),
  )

  incidents.forEach((incident) => {
    const parts = readBeijingParts(incident.lastSeenAt)
    if (!parts || parts.date !== selectedDate) return
    const bucket = buckets[parts.hour]
    if (bucket) bucket.total += 1
  })

  return buckets
}

export function collectStepChain(detail: RunObserverDetailResponse | null): RunObserverDiagnosticStep[] {
  if (!detail) return []
  const diagnosticSteps = detail.diagnostics.flatMap((bundle) => bundle.steps)
  if (diagnosticSteps.length > 0) return diagnosticSteps

  return detail.events
    .filter((event) => event.type === 'run.step.started' || event.type === 'run.step.finished')
    .map((event) => ({
      stepId: readString(event.payload.stepId),
      name: readString(event.payload.stepName) || readString(event.payload.name) || event.type,
      status: readString(event.payload.status)
        || (event.type === 'run.step.finished' ? 'success' : 'running'),
      startedAt: event.type === 'run.step.started' ? event.occurredAt : '',
      finishedAt: event.type === 'run.step.finished' ? event.occurredAt : '',
      message: readString(event.payload.message),
    }))
}

export function collectRunArtifacts(detail: RunObserverDetailResponse | null): RunObserverArtifact[] {
  if (!detail) return []
  const artifacts = detail.diagnostics.flatMap((bundle) => bundle.artifacts)
  const eventArtifacts = detail.events
    .filter((event) => event.type === 'run.artifact')
    .map((event) => ({
      fileId: readString(event.payload.fileId),
      name: readString(event.payload.displayName)
        || readString(event.payload.name)
        || readString(event.payload.fileName)
        || 'artifact',
      size: readNumber(event.payload.size),
      sha256: readString(event.payload.sha256),
      role: readString(event.payload.role) || 'result',
      downloadPath: readString(event.payload.downloadPath) || readString(event.payload.adminPath),
    }))

  const unique = new Map<string, RunObserverArtifact>()
  const allArtifacts = [...artifacts, ...eventArtifacts]
  allArtifacts.forEach((artifact) => {
    const key = artifact.fileId || `${artifact.role}:${artifact.name}:${artifact.sha256}`
    if (!unique.has(key)) unique.set(key, artifact)
  })
  return [...unique.values()]
}

export function collectInteractiveHistory(analyses: readonly RunObserverAnalysis[]): RunObserverAnalysis[] {
  return analyses
    .filter((analysis) => analysis.category === 'interactive' || Boolean(analysis.question || analysis.answer))
    .slice()
    .sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt))
}

export function canAnalyzeRun(run: RunObserverRun): boolean {
  return run.analysisPolicy === 'automatic' || run.analysisPolicy === 'manual'
}

export function runResultLabelKey(run: RunObserverRun): string {
  if (run.outcomeCategory === 'user_stopped') return 'runMonitor.userStopped'
  if (run.outcomeCategory === 'business_incomplete') return 'runMonitor.businessIncomplete'
  if (run.outcomeCategory === 'technical_failure') return 'runMonitor.systemException'
  if (run.outcomeCategory === 'needs_review') return 'runMonitor.needsReview'
  return `runMonitor.${run.status}`
}

export function runResultTone(
  run: RunObserverRun,
): 'success' | 'warning' | 'danger' | 'info' | 'primary' {
  if (run.outcomeCategory === 'success') return 'success'
  if (run.outcomeCategory === 'running') return 'primary'
  if (run.outcomeCategory === 'technical_failure') return 'danger'
  if (run.outcomeCategory === 'business_incomplete' || run.outcomeCategory === 'needs_review') {
    return 'warning'
  }
  return 'info'
}

function readBucketTone(bucket: RunHourBucket): RunHourBucket['tone'] {
  const populatedKinds = [bucket.running, bucket.success, bucket.issues].filter((count) => count > 0).length
  if (populatedKinds > 1) return 'mixed'
  if (bucket.issues > 0) return 'issue'
  if (bucket.running > 0) return 'running'
  if (bucket.success > 0) return 'success'
  return 'idle'
}

function readBeijingParts(value: string): { date: string; hour: number } | null {
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return null
  const shifted = new Date(timestamp + 8 * 60 * 60 * 1000)
  return { date: shifted.toISOString().slice(0, 10), hour: shifted.getUTCHours() }
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function readNumber(value: unknown): number {
  const numericValue = Number(value)
  return Number.isFinite(numericValue) && numericValue >= 0 ? numericValue : 0
}
