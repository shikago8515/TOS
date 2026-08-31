import type {
  RunDiagnosticCollectionInput,
  RunDiagnosticCollectionResult,
} from '../../types/electronApi'
import { requestBackendJson } from '../api/backendClient'
import { fetchLocalTrustedDeviceStatus } from '../api/trustedDeviceHelperClient'


const browserInstanceStorageKey = 'tos.run-observer.instance-id'
const localDevelopmentInstanceId = 'tos-browser-local-development'
const downloadCenterAdminPath = '/admin/download-center?view=files'
interface ObserverContext {
  instanceId: string
  helperVersion: string
  deviceId: string
}

let contextPromise: Promise<ObserverContext> | null = null
let flushPromise: Promise<void> | null = null
const runEventQueues = new Map<string, Promise<void>>()

export interface ObserverRunRecord {
  runId: string
  moduleId?: string
  automationId?: string
  startedAt?: string
  finishedAt?: string
}

export interface ObserverResultFile {
  id?: number | string
  fileName?: string
  originalFilename?: string
  fileRole?: string
  contentType?: string
  fileSize?: number
  sha256?: string
}

export function recordRunStartedFailOpen(
  run: ObserverRunRecord,
  options: { backendBaseUrl?: string } = {},
): Promise<void> {
  if (!canUseObserverBridge()) return Promise.resolve()
  return enqueueRunEventWork(run.runId, async () => {
    await flushPendingDiagnosticsFailOpen(options)
    const context = await resolveObserverContext()
    await requestBackendJson({
      method: 'POST',
      path: '/api/run-observer/events',
      baseUrl: options.backendBaseUrl,
      body: {
        eventId: createId(),
        runId: run.runId,
        moduleId: run.moduleId || run.automationId || 'automation',
        attemptId: run.runId,
        instanceId: context.instanceId,
        deviceId: context.deviceId,
        sequence: 0,
        type: 'run.started',
        occurredAt: run.startedAt || new Date().toISOString(),
        payload: { message: 'started' },
        trigger: 'manual',
      },
    })
  })
}

export function recordRunFinishedFailOpen(input: {
  run: ObserverRunRecord
  status: string
  message: string
  result: unknown
  resultFiles?: ObserverResultFile[]
  backendBaseUrl?: string
}): Promise<void> {
  if (!canUseObserverBridge()) return Promise.resolve()
  return enqueueRunEventWork(input.run.runId, async () => {
    const context = await resolveObserverContext()
    const attemptId = readAttemptId(input.result) || input.run.runId
    const terminalEvidence = buildTerminalEvidence(input.status, input.message, input.result)
    const normalizedStatus = normalizeTerminalStatus(input.status, terminalEvidence)
    const occurredAt = input.run.finishedAt || new Date().toISOString()
    const artifacts = normalizeStoredArtifacts(input.resultFiles || [])

    for (const [index, artifact] of artifacts.entries()) {
      await requestBackendJson({
        method: 'POST',
        path: '/api/run-observer/events',
        baseUrl: input.backendBaseUrl,
        body: {
          eventId: createId(),
          runId: input.run.runId,
          moduleId: input.run.moduleId || input.run.automationId || readModuleId(input.result) || 'automation',
          attemptId,
          instanceId: context.instanceId,
          deviceId: context.deviceId,
          sequence: index + 1,
          type: 'run.artifact',
          occurredAt,
          payload: artifact,
          trigger: 'manual',
        },
      }).catch(() => undefined)
    }

    // Persist the local failure evidence before the terminal event. The
    // Observer analyzes on terminal ingestion, so this ordering lets the
    // first analysis see the matching helper logs instead of racing them.
    if (
      ['failed', 'partial', 'interrupted'].includes(normalizedStatus)
      && !['business', 'none'].includes(String(terminalEvidence.failureDomain || ''))
    ) {
      await collectAndUploadFailureBundle({
        run: input.run,
        status: normalizedStatus as 'failed' | 'partial' | 'interrupted',
        message: input.message,
        result: input.result,
        resultFiles: input.resultFiles || [],
        attemptId,
        backendBaseUrl: input.backendBaseUrl,
      })
    }

    await requestBackendJson({
      method: 'POST',
      path: '/api/run-observer/events',
      baseUrl: input.backendBaseUrl,
      body: {
        eventId: createId(),
        runId: input.run.runId,
        moduleId: input.run.moduleId || input.run.automationId || readModuleId(input.result) || 'automation',
        attemptId,
        instanceId: context.instanceId,
        deviceId: context.deviceId,
        sequence: artifacts.length + 1,
        type: terminalEventType(normalizedStatus),
        occurredAt,
        payload: terminalEvidence,
        trigger: 'manual',
      },
    }).catch(() => undefined)

    await flushPendingDiagnosticsFailOpen({ backendBaseUrl: input.backendBaseUrl })
  })
}

function enqueueRunEventWork(runId: string, work: () => Promise<void>): Promise<void> {
  const key = String(runId || '').trim()
  const previous = runEventQueues.get(key) || Promise.resolve()
  const queued = previous
    .catch(() => undefined)
    .then(work)
    .catch(() => undefined)
  runEventQueues.set(key, queued)
  void queued.finally(() => {
    if (runEventQueues.get(key) === queued) runEventQueues.delete(key)
  })
  return queued
}

function normalizeStoredArtifacts(files: ObserverResultFile[]): Array<Record<string, unknown>> {
  const byFileId = new Map<string, Record<string, unknown>>()
  for (const file of files) {
    const fileId = String(file.id ?? '').trim()
    if (!/^[1-9]\d{0,18}$/.test(fileId)) continue
    const rawName = String(file.originalFilename || file.fileName || 'artifact')
    const displayName = (rawName.split(/[\\/]/).pop() || 'artifact').slice(0, 255)
    const contentType = String(file.contentType || 'application/octet-stream').slice(0, 128)
    if (isPdfEvidenceFile(file)) {
      continue
    }
    const rawRole = String(file.fileRole || 'result').trim().toLowerCase()
    const role = /^[a-z0-9][a-z0-9_-]{0,63}$/.test(rawRole) ? rawRole : 'result'
    const rawSize = Number(file.fileSize || 0)
    const size = Number.isFinite(rawSize) ? Math.max(0, Math.trunc(rawSize)) : 0
    const rawSha256 = String(file.sha256 || '').trim().toLowerCase()
    byFileId.set(fileId, {
      fileId,
      artifactRef: `tos-download-center:file:${fileId}`,
      displayName,
      role,
      contentType,
      size,
      sha256: /^[a-f0-9]{64}$/.test(rawSha256) ? rawSha256 : '',
      adminPath: downloadCenterAdminPath,
    })
  }
  return [...byFileId.entries()]
    .sort(([left], [right]) => left.localeCompare(right, undefined, { numeric: true }))
    .map(([, artifact]) => artifact)
}

export function flushPendingDiagnosticsFailOpen(
  options: { backendBaseUrl?: string } = {},
): Promise<void> {
  if (!canUseObserverBridge() || !window.electronAPI?.listPendingRunDiagnostics) {
    return Promise.resolve()
  }
  if (flushPromise) return flushPromise
  flushPromise = (async () => {
    const pending = await window.electronAPI?.listPendingRunDiagnostics?.(5) || []
    for (const bundle of pending) {
      const bundleId = String(bundle.bundleId || '')
      if (!bundleId) continue
      try {
        await requestBackendJson({
          method: 'POST',
          path: '/api/run-observer/diagnostic-bundles',
          body: bundle,
          baseUrl: options.backendBaseUrl,
          timeoutMs: 15_000,
        })
        await window.electronAPI?.acknowledgeRunDiagnostic?.(bundleId)
      } catch {
        break
      }
    }
  })().catch(() => undefined).finally(() => { flushPromise = null })
  return flushPromise
}

async function collectAndUploadFailureBundle(input: {
  run: ObserverRunRecord
  status: 'failed' | 'partial' | 'interrupted'
  message: string
  result: unknown
  resultFiles: ObserverResultFile[]
  attemptId: string
  backendBaseUrl?: string
}): Promise<void> {
  const collect = window.electronAPI?.collectRunDiagnostic
  if (!collect) return
  const collectionInput: RunDiagnosticCollectionInput = {
    runId: input.run.runId,
    attemptId: input.attemptId,
    moduleId: input.run.moduleId || input.run.automationId || readModuleId(input.result) || 'automation',
    trigger: input.status,
    steps: extractSteps(input.result),
    artifacts: input.resultFiles.filter((file) => !isPdfEvidenceFile(file)).slice(0, 100).map((file) => ({
      fileId: String(file.id ?? ''),
      name: file.originalFilename || file.fileName || 'artifact',
      size: Number(file.fileSize || 0),
      sha256: String(file.sha256 || ''),
      role: String(file.fileRole || 'result'),
    })),
    error: extractError(input.message, input.result),
    context: {
      status: input.status,
      moduleId: input.run.moduleId || input.run.automationId || '',
    },
  }
  let result: RunDiagnosticCollectionResult
  try {
    result = await collect(collectionInput)
  } catch {
    return
  }
  if (!result.success || !result.bundle) return
  try {
    await requestBackendJson({
      method: 'POST',
      path: '/api/run-observer/diagnostic-bundles',
      body: result.bundle,
      baseUrl: input.backendBaseUrl,
      timeoutMs: 15_000,
    })
    const bundleId = String(result.bundle.bundleId || '')
    if (bundleId) await window.electronAPI?.acknowledgeRunDiagnostic?.(bundleId)
  } catch {
    // The Electron collector already persisted the bundle in its local outbox.
  }
}

function isPdfEvidenceFile(file: ObserverResultFile): boolean {
  const name = String(file.originalFilename || file.fileName || '').trim().toLowerCase()
  const contentType = String(file.contentType || '').trim().toLowerCase()
  return name.endsWith('.pdf') || contentType === 'application/pdf'
}

async function resolveObserverContext(): Promise<ObserverContext> {
  contextPromise ??= (async () => {
    const result = await window.electronAPI?.getRunObserverContext?.().catch(() => undefined)
    if (result?.success && result.instanceId) {
      return { instanceId: result.instanceId, helperVersion: result.helperVersion || '', deviceId: '' }
    }
    try {
      // Loopback discovery is public status only: no browser credentials are sent,
      // and the backend still verifies this hint against the current user's active
      // authenticated helper registration before accepting the device binding.
      const status = await fetchLocalTrustedDeviceStatus({ timeoutMs: 350 })
      const deviceId = String(status.device?.deviceId || '').trim()
      if (
        status.bound
        && status.evidenceConnected
        && deviceId
        && status.runObserverInstanceId
      ) {
        return {
          instanceId: status.runObserverInstanceId,
          helperVersion: String(status.device?.appVersion || ''),
          deviceId,
        }
      }
    } catch {
      // An absent, old, or temporarily busy helper must never block Web automation.
    }
    return { instanceId: readBrowserInstanceId(), helperVersion: '', deviceId: '' }
  })()
  return contextPromise
}

export async function getRunObserverContext(): Promise<ObserverContext> {
  return resolveObserverContext()
}

function canUseObserverBridge(): boolean {
  if (typeof window === 'undefined') return false
  if (window.electronAPI?.getRunObserverContext) return true
  if (String(import.meta.env.VITE_RUN_OBSERVER_ENABLED || '') === '1') return true
  return String(window.location?.pathname || '').startsWith('/tos')
}

function readBrowserInstanceId(): string {
  if (isLoopbackDevelopment()) {
    try { localStorage.setItem(browserInstanceStorageKey, localDevelopmentInstanceId) } catch { /* optional */ }
    return localDevelopmentInstanceId
  }
  try {
    const existing = localStorage.getItem(browserInstanceStorageKey)
    if (existing) return existing
    const created = `tos-browser-${createId()}`
    localStorage.setItem(browserInstanceStorageKey, created)
    return created
  } catch {
    return `tos-browser-${createId()}`
  }
}

function isLoopbackDevelopment(): boolean {
  const hostname = String(window.location?.hostname || '').toLowerCase()
  return Boolean(import.meta.env.DEV && ['127.0.0.1', 'localhost'].includes(hostname))
}

function createId(): string {
  return typeof crypto?.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function normalizeTerminalStatus(
  value: string,
  evidence: Record<string, unknown>,
): string {
  if (evidence.initiator === 'user' && evidence.completionReason === 'user_stopped') {
    return 'canceled'
  }
  const normalized = String(value || '').toLowerCase()
  if (['success', 'partial', 'failed', 'interrupted', 'canceled'].includes(normalized)) return normalized
  return normalized === 'completed' ? 'success' : 'failed'
}

function terminalEventType(status: string): string {
  return status === 'success' ? 'run.succeeded'
    : status === 'partial' ? 'run.partial'
      : status === 'interrupted' ? 'run.interrupted'
        : status === 'canceled' ? 'run.canceled'
          : 'run.failed'
}

export function buildTerminalEvidence(
  status: string,
  message: string,
  result: unknown,
): Record<string, unknown> {
  const record = asRecord(result)
  const summary = asRecord(record?.summary)
  const checkpoint = asRecord(record?.checkpoint)
  const terminalMessage = String(message || record?.message || '').slice(0, 2000)
  const explicitReason = stableOutcomeCode(
    record?.completionReason ?? summary?.completionReason ?? checkpoint?.completionReason,
  )
  const explicitDomain = stableOutcomeCode(
    record?.failureDomain ?? summary?.failureDomain ?? checkpoint?.failureDomain,
  )
  const manualStop = isUserStopped(record, checkpoint, terminalMessage, explicitReason)
  const completedCount = numberValue(
    record?.completedCount
      ?? record?.successCount
      ?? record?.completedPoCount
      ?? record?.completedPackingListCount
      ?? record?.downloadedPackingListCount
      ?? record?.completedInspectionReportCount
      ?? record?.downloadedInspectionReportCount
      ?? record?.completedDispatchCount
      ?? summary?.completedCount
      ?? summary?.successCount,
  )
  const missingCount = numberValue(
    record?.missingCount
      ?? record?.incompleteCount
      ?? record?.notFoundCount
      ?? record?.notFoundDispatchCount
      ?? record?.missingBusinessCount
      ?? summary?.missingCount
      ?? summary?.incompleteCount
      ?? summary?.notFoundCount,
  )
  const totalCount = numberValue(
    record?.totalCount
      ?? record?.totalGroupCount
      ?? record?.totalPackingListCount
      ?? record?.totalInspectionReportCount
      ?? record?.totalDispatchCount
      ?? summary?.totalCount,
  )
  const errorCode = scalar(record?.errorCode)
  const errorType = scalar(record?.errorType)
  const normalizedStatus = String(status || '').toLowerCase()
  const businessIncomplete = !errorCode && !errorType && (
    explicitDomain === 'business'
    || isBusinessReason(explicitReason)
  )
  const failureDomain = manualStop
    ? 'none'
    : businessIncomplete
      ? 'business'
      : explicitDomain === 'technical' || ['failed', 'interrupted'].includes(normalizedStatus)
        ? 'technical'
        : 'unknown'
  const completionReason = manualStop
    ? 'user_stopped'
    : businessIncomplete
      ? explicitReason || 'business_data_missing'
      : explicitReason || (failureDomain === 'technical' ? 'technical_error' : '')

  return compactRecord({
    message: terminalMessage,
    initiator: manualStop ? 'user' : normalizeInitiator(record),
    failureDomain,
    completionReason,
    errorCode,
    errorType,
    failedCount: numberValue(record?.failedCount ?? summary?.failedCount),
    completedCount,
    missingCount,
    totalCount: totalCount ?? (
      completedCount !== null && missingCount !== null
        ? completedCount + missingCount
        : null
    ),
    stepId: scalar(record?.stepId ?? record?.failedStepId),
  })
}

function isUserStopped(
  record: Record<string, unknown> | null,
  checkpoint: Record<string, unknown> | null,
  message: string,
  reason: string,
): boolean {
  if (['user_stopped', 'user_canceled', 'user_cancelled', 'manual_stop'].includes(reason)) return true
  const stoppedBy = stableOutcomeCode(
    record?.initiator
      ?? record?.stoppedBy
      ?? record?.canceledBy
      ?? record?.cancelledBy
      ?? checkpoint?.initiator
      ?? checkpoint?.stoppedBy,
  )
  if (['user', 'operator', 'human'].includes(stoppedBy)) return true
  if (
    record?.userStopped === true
    || record?.canceled === true
    || record?.cancelled === true
    || checkpoint?.userStopped === true
    || checkpoint?.stopRequested === true
  ) return true
  return /(?:用户|人工|手动).{0,12}(?:停止|取消|终止)|\b(?:stopped|cancelled|canceled|aborted)\s+by\s+(?:user|operator)\b/i.test(message)
}

function isBusinessReason(value: string): boolean {
  return [
    'allowed_partial',
    'business_data_missing',
    'business_incomplete',
    'business_rule_not_met',
    'required_item_missing',
    'source_item_not_found',
  ].includes(value)
}

function normalizeInitiator(record: Record<string, unknown> | null): string {
  const value = stableOutcomeCode(record?.initiator)
  if (value === 'scheduler') return 'scheduler'
  if (value === 'user' || value === 'operator' || value === 'human') return 'user'
  return 'system'
}

function stableOutcomeCode(value: unknown): string {
  return String(value || '').trim().toLowerCase().replace(/[- ]/g, '_').replace(/[^a-z0-9_]/g, '').slice(0, 64)
}

function compactRecord(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => (
    item !== null && item !== undefined && item !== ''
  )))
}

function extractError(message: string, result: unknown): Record<string, unknown> {
  const record = asRecord(result)
  return {
    message: String(message || record?.message || record?.error || '').slice(0, 2000),
    error: scalar(record?.error),
    errorCode: scalar(record?.errorCode),
    errorType: scalar(record?.errorType),
    stepId: scalar(record?.stepId ?? record?.failedStepId),
  }
}

function extractSteps(result: unknown): Array<Record<string, unknown>> {
  const collected: Array<Record<string, unknown>> = []
  const visited = new Set<unknown>()
  const visit = (value: unknown, depth: number): void => {
    if (depth > 4 || collected.length >= 200 || !value || typeof value !== 'object' || visited.has(value)) return
    visited.add(value)
    if (Array.isArray(value)) {
      for (const item of value.slice(-200)) visit(item, depth + 1)
      return
    }
    const record = value as Record<string, unknown>
    const status = String(record.status || '').toLowerCase()
    const name = scalar(record.stepName ?? record.name ?? record.label)
    if (name && ['pending', 'running', 'success', 'partial', 'failed', 'skipped'].includes(status)) {
      collected.push({
        stepId: scalar(record.stepId ?? record.id),
        name,
        status,
        startedAt: scalar(record.startedAt),
        finishedAt: scalar(record.finishedAt),
        message: scalar(record.message ?? record.error),
      })
    }
    for (const key of ['steps', 'items', 'results', 'workflowResult', 'checkpoint', 'summary']) {
      visit(record[key], depth + 1)
    }
  }
  visit(result, 0)
  return collected
}

function readAttemptId(result: unknown): string {
  const record = asRecord(result)
  return scalar(record?.attemptId ?? asRecord(record?.checkpoint)?.attemptId)
}

function readModuleId(result: unknown): string {
  return scalar(asRecord(result)?.moduleId)
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function scalar(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? String(value).slice(0, 2000)
    : ''
}

function numberValue(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= 0 ? Math.trunc(parsed) : null
}
