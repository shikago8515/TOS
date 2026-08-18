export function createEvidenceTransport(options) {
  return { poll, register, respond }

  async function register(payload) {
    return isSuccessful(await options.request({
      method: 'POST',
      path: '/api/run-observer/helpers/register',
      body: payload,
      timeoutMs: 10_000,
    }))
  }

  async function poll(instanceId) {
    const response = await options.request({
      method: 'GET',
      path: `/api/run-observer/evidence-requests/poll?instanceId=${encodeURIComponent(instanceId)}&waitSeconds=25`,
      timeoutMs: 35_000,
    })
    if (!isSuccessful(response)) {
      return {
        requests: null,
        registrationLost: Number(response?.status) === 409,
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
      }
    } catch { return { requests: [], registrationLost: false } }
  }

  async function respond(response) {
    const result = await options.request({
      method: 'POST',
      path: '/api/run-observer/evidence-responses',
      body: response,
      timeoutMs: 20_000,
    })
    if (isSuccessful(result)) return 'accepted'
    // A TOS restart loses its in-memory request lease. Replaying that stale
    // response can never succeed, and retaining it at the head of the outbox
    // would block every newer evidence page for this helper.
    if ([400, 409, 413, 422].includes(Number(result?.status))) return 'discard'
    return 'retry'
  }
}

function isSuccessful(response) { return Boolean(response?.ok) }
