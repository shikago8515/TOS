export function createEvidenceTransport(options) {
  const helperInstanceId = requireInstanceId(options.instanceId)
  return { poll, register, respond }

  async function register(payload) {
    if (String(payload?.instanceId || '') !== helperInstanceId) throw new TypeError('instanceId_mismatch')
    return isSuccessful(await authenticatedRequest({
      method: 'POST',
      path: '/api/run-observer/helpers/register',
      body: payload,
      timeoutMs: 10_000,
    }))
  }

  async function poll(instanceId) {
    if (String(instanceId || '') !== helperInstanceId) throw new TypeError('instanceId_mismatch')
    const response = await authenticatedRequest({
      method: 'GET',
      path: `/api/run-observer/evidence-requests/poll?instanceId=${encodeURIComponent(helperInstanceId)}&waitSeconds=25`,
      timeoutMs: 35_000,
    })
    if (!isSuccessful(response)) {
      return {
        requests: null,
        registrationLost: Number(response?.status) === 409,
        authenticationLost: [401, 403].includes(Number(response?.status)),
      }
    }
    try {
      const payload = JSON.parse(response.bodyText || '{}')
      const requests = Array.isArray(payload) ? payload
        : Array.isArray(payload.requests) ? payload.requests
          : payload.request ? [payload.request] : []
      return {
        requests: requests.slice(0, 20)
          .filter((item) => item && typeof item === 'object' && !Array.isArray(item)),
        registrationLost: false,
        authenticationLost: false,
      }
    } catch { return { requests: [], registrationLost: false, authenticationLost: false } }
  }

  async function respond(response) {
    const result = await authenticatedRequest({
      method: 'POST',
      path: `/api/run-observer/evidence-responses?instanceId=${encodeURIComponent(helperInstanceId)}`,
      body: response,
      timeoutMs: 60_000,
    })
    if (isSuccessful(result)) return 'accepted'
    // A TOS restart loses its in-memory request lease. Replaying that stale
    // response can never succeed, and retaining it at the head of the outbox
    // would block every newer evidence page for this helper.
    if ([400, 409, 413, 422].includes(Number(result?.status))) return 'discard'
    return 'retry'
  }

  async function authenticatedRequest(request) {
    const authorization = String(await options.getAuthorizationHeader?.() || '')
    if (!/^Helper [A-Za-z0-9._~-]{16,2048}$/.test(authorization)) {
      return { ok: false, status: 0, statusText: 'helper authorization unavailable', bodyText: '' }
    }
    const response = await options.request(request, { authorization })
    if ([401, 403].includes(Number(response?.status))) {
      await options.onUnauthorized?.(Number(response.status))
    }
    return response
  }
}

function isSuccessful(response) { return Boolean(response?.ok) }

function requireInstanceId(value) {
  const normalized = String(value || '').trim()
  if (!normalized || normalized.length > 128 || /[\r\n]/.test(normalized)) throw new TypeError('instanceId_invalid')
  return normalized
}
