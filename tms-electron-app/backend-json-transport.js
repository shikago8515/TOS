const DEFAULT_TIMEOUT_MS = 20_000
const MAX_TIMEOUT_MS = 60_000
const MAX_REQUEST_BYTES = 1024 * 1024
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024
const ALLOWED_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])
const EXPOSED_RESPONSE_HEADERS = ['content-type', 'retry-after', 'x-request-id']

class BackendJsonTransportError extends Error {
  constructor(code, message, options = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'BackendJsonTransportError'
    this.code = code
  }
}

function createBackendJsonTransport({
  baseUrl,
  fetchImpl,
  isTrustedSender = () => true,
  getAuthorizationHeader = () => '',
  clearSession = () => undefined,
}) {
  const normalizedBaseUrl = normalizeRemoteBackendBaseUrl(baseUrl)
  if (typeof fetchImpl !== 'function') throw new TypeError('fetchImpl must be a function')
  if (typeof isTrustedSender !== 'function') throw new TypeError('isTrustedSender must be a function')
  if (typeof getAuthorizationHeader !== 'function') {
    throw new TypeError('getAuthorizationHeader must be a function')
  }
  if (typeof clearSession !== 'function') throw new TypeError('clearSession must be a function')

  return {
    baseUrl: normalizedBaseUrl,
    execute,
    async handle(event, request) {
      if (!isTrustedSender(event)) {
        throw new BackendJsonTransportError(
          'BACKEND_IPC_SENDER_DENIED',
          'The backend request did not originate from the TOS main window.',
        )
      }
      return execute(request)
    },
  }

  async function execute(request) {
    const normalizedRequest = normalizeBackendJsonRequest(request, normalizedBaseUrl)
    const headers = {
      Accept: 'application/json',
      'X-TOS-Client': 'ELECTRON',
    }
    if (normalizedRequest.body !== undefined) {
      headers['Content-Type'] = 'application/json'
    }
    if (normalizedRequest.ifMatch) {
      headers['If-Match'] = normalizedRequest.ifMatch
    }
    const authorizationHeader = String(getAuthorizationHeader() || '').trim()
    if (authorizationHeader) {
      headers.Authorization = authorizationHeader
    }

    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), normalizedRequest.timeoutMs)
    let response
    try {
      response = await fetchImpl(normalizedRequest.url, {
        method: normalizedRequest.method,
        headers,
        body: normalizedRequest.body,
        credentials: 'omit',
        redirect: 'error',
        signal: controller.signal,
      })
    } catch (error) {
      if (error && error.name === 'AbortError') {
        throw new BackendJsonTransportError(
          'BACKEND_API_TIMEOUT',
          'The remote TOS backend request timed out.',
          { cause: error },
        )
      }
      throw new BackendJsonTransportError(
        'BACKEND_API_UNAVAILABLE',
        'The remote TOS backend is unavailable.',
        { cause: error },
      )
    } finally {
      clearTimeout(timeoutId)
    }

    if (response.status === 401) {
      clearSession()
    }

    return {
      ok: Boolean(response.ok),
      status: Number(response.status),
      statusText: String(response.statusText || ''),
      headers: selectResponseHeaders(response.headers),
      bodyText: await readLimitedResponseText(response, MAX_RESPONSE_BYTES),
    }
  }
}

function normalizeBackendJsonRequest(request, baseUrl) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new BackendJsonTransportError('BACKEND_REQUEST_INVALID', 'Backend request must be an object.')
  }

  const method = String(request.method || 'GET').trim().toUpperCase()
  if (!ALLOWED_METHODS.has(method)) {
    throw new BackendJsonTransportError('BACKEND_METHOD_DENIED', 'Backend request method is not allowed.')
  }

  const path = String(request.path || '').trim()
  if (
    path.length > 8192
    || !path.startsWith('/api/')
    || path.startsWith('//')
    || path.includes('\\')
    || path.includes('#')
    || /%(?:2f|5c|2e)/i.test(path)
  ) {
    throw new BackendJsonTransportError('BACKEND_PATH_DENIED', 'Backend request path is not allowed.')
  }

  let requestUrl
  try {
    requestUrl = new URL(path, 'https://tos-backend-request.invalid')
  } catch (error) {
    throw new BackendJsonTransportError(
      'BACKEND_PATH_DENIED',
      'Backend request path is invalid.',
      { cause: error },
    )
  }
  if (!requestUrl.pathname.startsWith('/api/')) {
    throw new BackendJsonTransportError('BACKEND_PATH_DENIED', 'Backend request path is not allowed.')
  }

  const normalizedBaseUrl = normalizeRemoteBackendBaseUrl(baseUrl)
  const targetUrl = new URL(`${normalizedBaseUrl}${requestUrl.pathname}${requestUrl.search}`)
  const timeoutCandidate = Number(request.timeoutMs)
  const timeoutMs = Number.isFinite(timeoutCandidate)
    ? Math.min(Math.max(Math.trunc(timeoutCandidate), 1), MAX_TIMEOUT_MS)
    : DEFAULT_TIMEOUT_MS

  let body
  if (request.body !== undefined) {
    if (method === 'GET') {
      throw new BackendJsonTransportError('BACKEND_REQUEST_INVALID', 'GET backend requests cannot have a body.')
    }
    try {
      body = JSON.stringify(request.body)
    } catch (error) {
      throw new BackendJsonTransportError(
        'BACKEND_REQUEST_INVALID',
        'Backend request body must be JSON serializable.',
        { cause: error },
      )
    }
    if (Buffer.byteLength(body, 'utf8') > MAX_REQUEST_BYTES) {
      throw new BackendJsonTransportError('BACKEND_REQUEST_TOO_LARGE', 'Backend request body is too large.')
    }
  }

  const ifMatch = String(request.ifMatch || '').trim()
  if (ifMatch && !/^[1-9]\d*$/.test(ifMatch)) {
    throw new BackendJsonTransportError(
      'BACKEND_REQUEST_INVALID',
      'If-Match must contain a positive knowledge revision.',
    )
  }

  const normalized = {
    method,
    pathname: requestUrl.pathname,
    url: targetUrl.toString(),
    timeoutMs,
    body,
  }
  if (ifMatch) normalized.ifMatch = ifMatch
  return normalized
}

function normalizeRemoteBackendBaseUrl(value) {
  let parsedUrl
  try {
    parsedUrl = new URL(String(value || '').trim())
  } catch (error) {
    throw new BackendJsonTransportError(
      'BACKEND_API_URL_INVALID',
      'The remote TOS backend URL is invalid.',
      { cause: error },
    )
  }
  if (
    parsedUrl.protocol !== 'https:'
    || parsedUrl.username
    || parsedUrl.password
    || parsedUrl.search
    || parsedUrl.hash
    || parsedUrl.pathname.replace(/\/+$/, '') !== '/tos/desktop-api'
  ) {
    throw new BackendJsonTransportError(
      'BACKEND_API_URL_INVALID',
      'The remote TOS backend must be the HTTPS /tos/desktop-api base without credentials, query, or fragment.',
    )
  }
  parsedUrl.pathname = '/tos/desktop-api'
  return parsedUrl.toString().replace(/\/$/, '')
}

function selectResponseHeaders(headers) {
  const selected = {}
  for (const name of EXPOSED_RESPONSE_HEADERS) {
    const value = headers && typeof headers.get === 'function' ? headers.get(name) : null
    if (value) selected[name] = String(value)
  }
  return selected
}

async function readLimitedResponseText(response, maximumBytes) {
  const declaredLength = Number(response.headers && response.headers.get('content-length'))
  if (Number.isFinite(declaredLength) && declaredLength > maximumBytes) {
    throw new BackendJsonTransportError('BACKEND_RESPONSE_TOO_LARGE', 'Backend response is too large.')
  }

  if (!response.body || typeof response.body.getReader !== 'function') {
    const text = await response.text()
    if (Buffer.byteLength(text, 'utf8') > maximumBytes) {
      throw new BackendJsonTransportError('BACKEND_RESPONSE_TOO_LARGE', 'Backend response is too large.')
    }
    return text
  }

  const reader = response.body.getReader()
  const chunks = []
  let byteLength = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      byteLength += value.byteLength
      if (byteLength > maximumBytes) {
        await reader.cancel()
        throw new BackendJsonTransportError('BACKEND_RESPONSE_TOO_LARGE', 'Backend response is too large.')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }

  const bytes = new Uint8Array(byteLength)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}

module.exports = {
  BackendJsonTransportError,
  createBackendJsonTransport,
  normalizeBackendJsonRequest,
  normalizeRemoteBackendBaseUrl,
}
