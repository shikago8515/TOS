import { requestBackendJson } from '../api/backendClient'
import { getRunObserverContext } from './runObserverBridge'

const launcherBaseUrl = 'http://127.0.0.1:3210'
const registrationRefreshMs = 5 * 60 * 1000
const offlineRetryMs = 10_000
const evidenceConcurrency = 4

interface LocalEvidenceSource {
  sourceId: string
  kind: string
  component: string
  label: string
  capabilities: string[]
}

interface EvidenceRequest {
  requestId: string
  instanceId: string
  [key: string]: unknown
}

interface LocalSourcesResponse {
  ok?: boolean
  helperVersion?: string
  sources?: LocalEvidenceSource[]
}

interface EvidencePollResponse {
  requests?: EvidenceRequest[]
}

interface EvidenceRegistrationResponse {
  enabled?: boolean
}

interface LocalCollectResponse {
  ok?: boolean
  response?: Record<string, unknown>
}

let installed = false
let stopped = false

export function installWebEvidenceRelay(isActive: () => boolean): () => void {
  if (installed || typeof window === 'undefined' || window.electronAPI?.getRunObserverContext) {
    return () => undefined
  }
  installed = true
  stopped = false
  void runRelay(isActive)
  return () => { stopped = true }
}

async function runRelay(isActive: () => boolean): Promise<void> {
  let registeredAt = 0
  let registeredSourceSignature = ''
  while (!stopped) {
    if (!isActive()) {
      registeredAt = 0
      registeredSourceSignature = ''
      await delay(offlineRetryMs)
      continue
    }
    try {
      const context = await getRunObserverContext()
      const local = await requestLocal<LocalSourcesResponse>('/api/run-observer/evidence/sources')
      const sources = normalizeSources(local.sources)
      if (!local.ok || sources.length === 0) throw new Error('local_evidence_sources_unavailable')
      const sourceSignature = JSON.stringify(sources)

      if (
        sourceSignature !== registeredSourceSignature
        || Date.now() - registeredAt >= registrationRefreshMs
      ) {
        const registration = await requestBackendJson<EvidenceRegistrationResponse>({
          method: 'POST',
          path: '/api/run-observer/helpers/register',
          body: {
            instanceId: context.instanceId,
            helperVersion: String(local.helperVersion || context.helperVersion || '').slice(0, 64),
            capabilities: { browserRelay: true, paginatedEvidence: true },
            logicalSources: sources,
          },
          suppressIncidentReporting: true,
          timeoutMs: 10_000,
        })
        registeredAt = Date.now()
        registeredSourceSignature = sourceSignature
        if (registration.enabled === false) {
          await delay(registrationRefreshMs)
          continue
        }
      }

      const batch = await requestBackendJson<EvidencePollResponse>({
        method: 'GET',
        path: `/api/run-observer/evidence-requests/poll?instanceId=${encodeURIComponent(context.instanceId)}&waitSeconds=25`,
        suppressIncidentReporting: true,
        timeoutMs: 35_000,
      })
      const requests = (Array.isArray(batch.requests) ? batch.requests : [])
        .filter(request => Boolean(
          request
          && request.instanceId === context.instanceId
          && request.requestId,
        ))
        .slice(0, 20)
      for (let index = 0; index < requests.length; index += evidenceConcurrency) {
        await Promise.all(requests
          .slice(index, index + evidenceConcurrency)
          .map(request => relayEvidenceRequest(request)))
      }
    } catch {
      registeredAt = 0
      registeredSourceSignature = ''
      await delay(offlineRetryMs)
    }
  }
}

async function relayEvidenceRequest(request: EvidenceRequest): Promise<void> {
  let response: Record<string, unknown>
  try {
    const local = await requestLocal<LocalCollectResponse>('/api/run-observer/evidence/collect', request)
    response = local.ok && local.response
      ? local.response
      : unavailableResponse(request.requestId, 'local_helper_unavailable')
  } catch {
    response = unavailableResponse(request.requestId, 'local_helper_unavailable')
  }
  await requestBackendJson({
    method: 'POST',
    path: '/api/run-observer/evidence-responses',
    body: response,
    suppressIncidentReporting: true,
    timeoutMs: 20_000,
  })
}

async function requestLocal<T>(path: string, body?: unknown): Promise<T> {
  const controller = new AbortController()
  const timeoutId = window.setTimeout(() => controller.abort(), 12_000)
  try {
    const response = await fetch(`${launcherBaseUrl}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
      redirect: 'error',
      signal: controller.signal,
    })
    if (!response.ok) throw new Error(`local_helper_http_${response.status}`)
    return await response.json() as T
  } finally {
    window.clearTimeout(timeoutId)
  }
}

function normalizeSources(value: unknown): LocalEvidenceSource[] {
  if (!Array.isArray(value)) return []
  return value.filter((source): source is LocalEvidenceSource => (
    Boolean(source)
    && typeof source.sourceId === 'string'
    && typeof source.kind === 'string'
    && typeof source.component === 'string'
    && typeof source.label === 'string'
    && Array.isArray(source.capabilities)
  )).slice(0, 128)
}

function unavailableResponse(requestId: string, reason: string): Record<string, unknown> {
  return {
    requestId,
    status: 'unavailable',
    reason,
    nextCursor: '',
    previousCursor: '',
    hasMore: false,
    returnedBytes: 0,
  }
}

function delay(milliseconds: number): Promise<void> {
  return new Promise(resolve => window.setTimeout(resolve, milliseconds))
}
