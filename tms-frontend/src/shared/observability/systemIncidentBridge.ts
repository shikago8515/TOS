import {
  backendIncidentEventName,
  requestBackendJson,
} from '../api/backendClient'


type IncidentSeverity = 'info' | 'warning' | 'error' | 'fatal'
type FailureDomain = 'unknown' | 'none' | 'business' | 'technical'
type IncidentInitiator = 'unknown' | 'user' | 'operator' | 'system' | 'scheduler'

export interface SystemIncidentInput {
  kind: string
  component: string
  severity?: IncidentSeverity
  summary: string
  error?: unknown
  reason?: string
  exitCode?: number
  initiator?: IncidentInitiator
  failureDomain?: FailureDomain
  completionReason?: string
}

const instanceStorageKey = 'tos.run-observer.instance-id'
const localDevelopmentInstanceId = 'tos-browser-local-development'
const fingerprintCooldownMs = 10_000
const maxIncidentsPerMinute = 60
const recentFingerprints = new Map<string, number>()
const recentUploads: number[] = []
let installed = false
let contextPromise: Promise<{ instanceId: string; helperVersion: string }> | null = null

export function installSystemIncidentBridge(): void {
  if (installed || typeof window === 'undefined') return
  installed = true
  window.addEventListener('error', handleWindowError)
  window.addEventListener('unhandledrejection', handleUnhandledRejection)
  window.addEventListener(backendIncidentEventName, handleBackendIncident as EventListener)
}

export function captureSystemIncident(input: SystemIncidentInput): void {
  if (typeof window === 'undefined' || shouldSkipSystemIncident(input)) return
  void buildAndUploadIncident(input).catch(() => undefined)
}

function handleWindowError(event: ErrorEvent): void {
  captureSystemIncident({
    kind: 'frontend.unhandled_error',
    component: 'renderer',
    severity: 'error',
    summary: event.message || 'Unhandled renderer error',
    error: event.error,
    reason: safeLocation(),
  })
}

function handleUnhandledRejection(event: PromiseRejectionEvent): void {
  if (isExpectedCancellation(event.reason)) return
  captureSystemIncident({
    kind: 'frontend.unhandled_rejection',
    component: 'renderer',
    severity: 'error',
    summary: errorMessage(event.reason) || 'Unhandled promise rejection',
    error: event.reason,
    reason: safeLocation(),
  })
}

function handleBackendIncident(event: CustomEvent<Record<string, unknown>>): void {
  const detail = event.detail || {}
  const status = Number(detail.status || 0)
  const method = String(detail.method || 'GET').slice(0, 12)
  const path = String(detail.path || '').split(/[?#]/, 1)[0].slice(0, 512)
  captureSystemIncident({
    kind: String(detail.kind || 'frontend.backend_error').slice(0, 96),
    component: 'frontend-api-client',
    severity: status >= 500 ? 'error' : 'warning',
    summary: status > 0
      ? `${method} ${path} returned ${status}`
      : `${method} ${path} could not reach the backend`,
    reason: `status=${status}; route=${safeLocation()}`,
  })
}

async function buildAndUploadIncident(input: SystemIncidentInput): Promise<void> {
  const normalized = normalizeIncident(input)
  const fingerprint = await sha256Hex([
    normalized.component,
    normalized.kind,
    normalized.summary,
    normalized.details.name,
    firstStackFrame(normalized.details.stack),
  ].join('|'))
  const now = Date.now()
  const lastSentAt = recentFingerprints.get(fingerprint) || 0
  if (now - lastSentAt < fingerprintCooldownMs || !consumeGlobalBudget(now)) return
  recentFingerprints.set(fingerprint, now)
  pruneFingerprints(now)

  const context = await resolveObserverContext()
  await requestBackendJson({
    method: 'POST',
    path: '/api/run-observer/incidents',
    timeoutMs: 4_000,
    suppressIncidentReporting: true,
    body: {
      schemaVersion: '1.0',
      incidentId: createId(),
      source: {
        system: 'tos',
        instanceId: context.instanceId,
        environment: 'local',
        version: context.helperVersion,
      },
      occurredAt: new Date(now).toISOString(),
      type: normalized.kind,
      component: normalized.component,
      severity: normalized.severity,
      initiator: normalized.initiator,
      failureDomain: normalized.failureDomain,
      completionReason: normalized.completionReason,
      fingerprint,
      summary: normalized.summary,
      details: normalized.details,
    },
  })
}

function normalizeIncident(input: SystemIncidentInput): {
  kind: string
  component: string
  severity: IncidentSeverity
  initiator: IncidentInitiator
  failureDomain: FailureDomain
  completionReason: string
  summary: string
  details: { name: string; message: string; stack: string; reason: string; exitCode: number }
} {
  const error = normalizeError(input.error)
  return {
    kind: safeText(input.kind, 96) || 'frontend.unknown_error',
    component: safeText(input.component, 96) || 'renderer',
    severity: input.severity || 'error',
    initiator: input.initiator || 'system',
    failureDomain: input.failureDomain || 'technical',
    completionReason: stableReason(input.completionReason),
    summary: safeText(input.summary || error.message, 2_000) || 'TOS system error',
    details: {
      name: safeText(error.name, 256),
      message: safeText(error.message || input.summary, 2_000),
      stack: safeText(error.stack, 16_000),
      reason: safeText(input.reason || '', 2_000),
      exitCode: Number.isFinite(input.exitCode) ? Number(input.exitCode) : 0,
    },
  }
}

export function shouldSkipSystemIncident(input: SystemIncidentInput): boolean {
  if (input.failureDomain === 'business') return true
  const reason = stableReason(input.completionReason)
  if (['business_data_missing', 'business_incomplete', 'business_rule_not_met', 'source_item_not_found'].includes(reason)) {
    return true
  }
  if (['user_stopped', 'user_canceled', 'user_cancelled', 'manual_stop'].includes(reason)) {
    return true
  }
  return (input.initiator === 'user' || input.initiator === 'operator') && isExpectedCancellation(input.error)
}

function isExpectedCancellation(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  const name = String(record.name || '')
  const code = String(record.code || '')
  return name === 'AbortError'
    || name === 'CanceledError'
    || name === 'CancelledError'
    || code === 'ERR_CANCELED'
    || code === 'ABORT_ERR'
}

function stableReason(value: unknown): string {
  return String(value || '').trim().toLowerCase().replace(/[- ]/g, '_').replace(/[^a-z0-9_]/g, '').slice(0, 64)
}

function normalizeError(value: unknown): { name: string; message: string; stack: string } {
  if (value instanceof Error) {
    return { name: value.name, message: value.message, stack: value.stack || '' }
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return {
      name: String(record.name || ''),
      message: String(record.message || record.reason || ''),
      stack: String(record.stack || ''),
    }
  }
  return { name: '', message: String(value || ''), stack: '' }
}

function errorMessage(value: unknown): string {
  return normalizeError(value).message
}

function safeText(value: unknown, limit: number): string {
  const printable = Array.from(String(value || ''))
    .filter((character) => {
      const code = character.charCodeAt(0)
      return code === 9 || code === 10 || code === 13 || code >= 32
    })
    .join('')

  return printable
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [redacted]')
    .replace(/(password|token|secret|cookie|authorization|api[_-]?key)\s*[=:]\s*[^\s,;]+/gi, '$1=[redacted]')
    .slice(0, limit)
}

function firstStackFrame(stack: string): string {
  return stack.split(/\r?\n/).find((line) => /\bat\b|@/.test(line))?.trim().slice(0, 500) || ''
}

function consumeGlobalBudget(now: number): boolean {
  while (recentUploads.length && now - recentUploads[0] > 60_000) recentUploads.shift()
  if (recentUploads.length >= maxIncidentsPerMinute) return false
  recentUploads.push(now)
  return true
}

function pruneFingerprints(now: number): void {
  if (recentFingerprints.size < 1_000) return
  for (const [fingerprint, sentAt] of recentFingerprints) {
    if (now - sentAt > 60 * 60_000) recentFingerprints.delete(fingerprint)
  }
}

async function resolveObserverContext(): Promise<{ instanceId: string; helperVersion: string }> {
  contextPromise ??= (async () => {
    const context = await window.electronAPI?.getRunObserverContext?.().catch(() => undefined)
    if (context?.success && context.instanceId) {
      return { instanceId: context.instanceId, helperVersion: context.helperVersion || '' }
    }
    let instanceId = ''
    const hostname = String(window.location?.hostname || '').toLowerCase()
    if (import.meta.env.DEV && ['127.0.0.1', 'localhost'].includes(hostname)) {
      try { localStorage.setItem(instanceStorageKey, localDevelopmentInstanceId) } catch { /* optional */ }
      return { instanceId: localDevelopmentInstanceId, helperVersion: 'local-development' }
    }
    try {
      instanceId = localStorage.getItem(instanceStorageKey) || ''
      if (!instanceId) {
        instanceId = `tos-browser-${createId()}`
        localStorage.setItem(instanceStorageKey, instanceId)
      }
    } catch {
      instanceId = `tos-browser-${createId()}`
    }
    return { instanceId, helperVersion: '' }
  })()
  return contextPromise
}

function safeLocation(): string {
  return String(window.location?.pathname || '/').slice(0, 512)
}

function createId(): string {
  return typeof crypto?.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`
}

async function sha256Hex(value: string): Promise<string> {
  if (crypto?.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
    return [...new Uint8Array(digest)].map((item) => item.toString(16).padStart(2, '0')).join('')
  }
  let hash = 2166136261
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return Math.abs(hash >>> 0).toString(16).padStart(8, '0').repeat(8).slice(0, 64)
}
