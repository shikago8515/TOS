const DEFAULT_TIMEOUT_MS = 20_000
const MAX_TIMEOUT_MS = 60_000
const MAX_REQUEST_BYTES = 256 * 1024
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024
const MAX_AVATAR_BYTES = 3 * 1024 * 1024
const MAX_SSE_BUFFER_BYTES = 64 * 1024
const ALLOWED_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])
const ALLOWED_PATH_PREFIXES = [
  '/api/v1/auth/',
  '/api/v1/admin/',
  '/api/v1/navigation/',
]
const PROFILE_ROOT_PATH = '/api/v1/profile'
const HOME_INSIGHT_PATH = '/api/v1/insights/home'
const PROFILE_SESSIONS_PATH = `${PROFILE_ROOT_PATH}/sessions`
const PROFILE_ACTIVITIES_PATH = `${PROFILE_ROOT_PATH}/activities`
const PROFILE_AVATAR_PATH = `${PROFILE_ROOT_PATH}/avatar`
const PROFILE_NOTIFICATION_PREFERENCES_PATH = `${PROFILE_ROOT_PATH}/notification-preferences`
const PROFILE_DEVICES_PATH = `${PROFILE_ROOT_PATH}/devices`
const PROFILE_DEVICE_REVOKE_PATH = new RegExp(
  `^${PROFILE_DEVICES_PATH}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/revoke$`,
  'i',
)
const PROFILE_REVOKE_OTHERS_PATH = `${PROFILE_SESSIONS_PATH}/revoke-others`
const PROFILE_SESSION_REVOKE_PATH = new RegExp(
  `^${PROFILE_SESSIONS_PATH}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/revoke$`,
  'i',
)
const NOTIFICATION_ROOT_PATH = '/api/v1/notifications'
const NOTIFICATION_STREAM_PATH = `${NOTIFICATION_ROOT_PATH}/stream`
const NOTIFICATION_READ_ALL_PATH = `${NOTIFICATION_ROOT_PATH}/read-all`
const NOTIFICATION_READ_PATH = new RegExp(
  `^${NOTIFICATION_ROOT_PATH}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/read$`,
  'i',
)
const DEVICE_PAIRING_AUTHORIZATION_PATH = '/api/v1/device-pairings/authorization'
const DEVICE_PAIRING_APPROVE_PATH = '/api/v1/device-pairings/approve'
const DEVICE_PAIRING_REJECT_PATH = '/api/v1/device-pairings/reject'
const EXPOSED_RESPONSE_HEADERS = [
  'content-type',
  'cache-control',
  'content-length',
  'etag',
  'last-modified',
  'retry-after',
  'x-csrf-token',
  'x-xsrf-token',
]
const PUBLIC_AUTH_PATHS = new Set([
  '/api/v1/auth/csrf',
  '/api/v1/auth/login',
  '/api/v1/auth/registration/code',
  '/api/v1/auth/register',
  '/api/v1/auth/password-reset/code',
  '/api/v1/auth/password-reset/confirm',
])

class IdentityTransportError extends Error {
  constructor(code, message, options = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'IdentityTransportError'
    this.code = code
  }
}

function normalizeIdentityBaseUrl(value) {
  const rawValue = typeof value === 'string' ? value.trim() : ''
  if (!rawValue) {
    throw new IdentityTransportError(
      'IDENTITY_API_NOT_CONFIGURED',
      'TOS identity service URL is not configured.',
    )
  }

  let parsedUrl
  try {
    parsedUrl = new URL(rawValue)
  } catch (error) {
    throw new IdentityTransportError(
      'IDENTITY_API_URL_INVALID',
      'TOS identity service URL is invalid.',
      { cause: error },
    )
  }

  if (parsedUrl.username || parsedUrl.password || parsedUrl.search || parsedUrl.hash) {
    throw new IdentityTransportError(
      'IDENTITY_API_URL_INVALID',
      'TOS identity service URL must not contain credentials, a query, or a fragment.',
    )
  }

  const loopback = isLoopbackHostname(parsedUrl.hostname)
  if (parsedUrl.protocol !== 'https:' && !(parsedUrl.protocol === 'http:' && loopback)) {
    throw new IdentityTransportError(
      'IDENTITY_API_HTTPS_REQUIRED',
      'A non-loopback TOS identity service must use HTTPS.',
    )
  }

  parsedUrl.pathname = parsedUrl.pathname.replace(/\/+$/, '')
  return parsedUrl.toString().replace(/\/$/, '')
}

function deriveIdentityBaseUrl(remoteBackendUrl) {
  let parsedUrl
  try {
    parsedUrl = new URL(String(remoteBackendUrl || '').trim())
  } catch (_error) {
    return ''
  }

  if (parsedUrl.protocol !== 'https:' || parsedUrl.username || parsedUrl.password) {
    return ''
  }

  const normalizedPath = parsedUrl.pathname.replace(/\/+$/, '')
  if (!normalizedPath.endsWith('/desktop-api')) {
    return ''
  }

  parsedUrl.pathname = `${normalizedPath.slice(0, -'/desktop-api'.length)}/identity-api`
  parsedUrl.search = ''
  parsedUrl.hash = ''
  return parsedUrl.toString().replace(/\/$/, '')
}

function createIdentityTransport({
  baseUrl,
  fetchImpl,
  isTrustedSender = () => true,
  onSessionAuthenticated = () => undefined,
  onSessionCleared = () => undefined,
}) {
  const normalizedBaseUrl = normalizeIdentityBaseUrl(baseUrl)
  if (typeof fetchImpl !== 'function') {
    throw new TypeError('fetchImpl must be a function')
  }
  if (typeof isTrustedSender !== 'function') {
    throw new TypeError('isTrustedSender must be a function')
  }
  if (typeof onSessionAuthenticated !== 'function' || typeof onSessionCleared !== 'function') {
    throw new TypeError('identity session callbacks must be functions')
  }

  let bearerToken = ''
  let csrfToken = ''

  function clearSession() {
    const sessionWasPresent = Boolean(bearerToken || csrfToken)
    bearerToken = ''
    csrfToken = ''
    if (sessionWasPresent) invokeSessionCallback(onSessionCleared)
  }

  return {
    baseUrl: normalizedBaseUrl,
    clearSession,
    getAuthorizationHeader() {
      return bearerToken ? `Bearer ${bearerToken}` : ''
    },
    async handle(event, request) {
      if (!isTrustedSender(event)) {
        throw new IdentityTransportError(
          'IDENTITY_IPC_SENDER_DENIED',
          'The identity request did not originate from the TOS main window.',
        )
      }
      return execute(request)
    },
    async subscribeNotifications(event, { signal, onSignal }) {
      if (!isTrustedSender(event)) {
        throw new IdentityTransportError(
          'IDENTITY_IPC_SENDER_DENIED',
          'The notification stream did not originate from the TOS main window.',
        )
      }
      if (typeof onSignal !== 'function') {
        throw new IdentityTransportError(
          'IDENTITY_REQUEST_INVALID',
          'The notification stream callback is required.',
        )
      }
      return subscribeToNotificationStream({ signal, onSignal })
    },
  }

  async function subscribeToNotificationStream({ signal, onSignal }) {
    const headers = {
      Accept: 'text/event-stream',
      'Cache-Control': 'no-cache',
      'X-TOS-Client': 'ELECTRON',
    }
    if (bearerToken) {
      headers.Authorization = `Bearer ${bearerToken}`
    }

    let response
    try {
      response = await fetchImpl(`${normalizedBaseUrl}${NOTIFICATION_STREAM_PATH}`, {
        method: 'GET',
        headers,
        credentials: 'include',
        redirect: 'error',
        signal,
      })
    } catch (error) {
      if (signal?.aborted || error?.name === 'AbortError') throw error
      throw new IdentityTransportError(
        'IDENTITY_NOTIFICATION_STREAM_UNAVAILABLE',
        'The TOS notification stream is unavailable.',
        { cause: error },
      )
    }

    if (response.status === 401) {
      clearSession()
    }
    if (!response.ok) {
      throw new IdentityTransportError(
        response.status === 401 ? 'IDENTITY_SESSION_EXPIRED' : 'IDENTITY_NOTIFICATION_STREAM_FAILED',
        `The TOS notification stream returned HTTP ${response.status}.`,
      )
    }
    const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase()
    if (!contentType.includes('text/event-stream') || !response.body?.getReader) {
      throw new IdentityTransportError(
        'IDENTITY_NOTIFICATION_STREAM_INVALID',
        'The TOS notification stream response is invalid.',
      )
    }

    await consumeNotificationSse(response.body.getReader(), onSignal)
  }

  async function execute(request) {
    const normalizedRequest = normalizeIdentityRequest(request, normalizedBaseUrl)
    const headers = {
      Accept: normalizedRequest.responseType === 'base64' ? 'image/*' : 'application/json',
      'X-TOS-Client': 'ELECTRON',
    }
    if (normalizedRequest.body !== undefined) {
      headers['Content-Type'] = normalizedRequest.contentType
    }
    if (bearerToken && !PUBLIC_AUTH_PATHS.has(normalizedRequest.pathname)) {
      headers.Authorization = `Bearer ${bearerToken}`
    } else if (normalizedRequest.isWrite && csrfToken) {
      headers['X-XSRF-TOKEN'] = csrfToken
    }

    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), normalizedRequest.timeoutMs)
    let response
    try {
      response = await fetchImpl(normalizedRequest.url, {
        method: normalizedRequest.method,
        headers,
        body: normalizedRequest.body,
        credentials: 'include',
        redirect: 'error',
        signal: controller.signal,
      })
    } catch (error) {
      if (error && error.name === 'AbortError') {
        throw new IdentityTransportError(
          'IDENTITY_API_TIMEOUT',
          'The TOS identity service request timed out.',
          { cause: error },
        )
      }
      throw new IdentityTransportError(
        'IDENTITY_API_UNAVAILABLE',
        'The TOS identity service is unavailable.',
        { cause: error },
      )
    } finally {
      clearTimeout(timeoutId)
    }

    if (response.status === 401) {
      clearSession()
    }

    const responseHeaders = selectResponseHeaders(response.headers)
    let bodyText = ''
    let bodyBase64
    if (response.ok && normalizedRequest.responseType === 'base64') {
      const bytes = await readLimitedResponseBytes(response, MAX_AVATAR_BYTES)
      bodyBase64 = Buffer.from(bytes).toString('base64')
    } else {
      bodyText = await readLimitedResponseText(response, MAX_RESPONSE_BYTES)
    }
    const jsonPayload = parseJsonPayload(bodyText, responseHeaders['content-type'])

    if (response.ok && jsonPayload && typeof jsonPayload === 'object' && !Array.isArray(jsonPayload)) {
      if (Object.prototype.hasOwnProperty.call(jsonPayload, 'accessToken')) {
        const nextBearerToken = readBearerToken(jsonPayload)
        bearerToken = nextBearerToken
        delete jsonPayload.accessToken
        bodyText = JSON.stringify(jsonPayload)
        if (nextBearerToken) {
          invokeSessionCallback(onSessionAuthenticated, {
            user: selectAuthenticatedUser(jsonPayload.user),
          })
        }
      }
      const nextCsrfToken = readCsrfToken(jsonPayload, responseHeaders)
      if (nextCsrfToken) {
        csrfToken = nextCsrfToken
      }
    }

    if (response.ok && isSessionRevokingPath(normalizedRequest.pathname)) {
      clearSession()
    }

    return {
      ok: Boolean(response.ok),
      status: Number(response.status),
      statusText: String(response.statusText || ''),
      headers: responseHeaders,
      bodyText,
      ...(bodyBase64 === undefined ? {} : { bodyBase64 }),
    }
  }
}

function normalizeIdentityRequest(request, baseUrl) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new IdentityTransportError('IDENTITY_REQUEST_INVALID', 'Identity request must be an object.')
  }

  const method = String(request.method || 'GET').trim().toUpperCase()
  if (!ALLOWED_METHODS.has(method)) {
    throw new IdentityTransportError('IDENTITY_METHOD_DENIED', 'Identity request method is not allowed.')
  }

  const path = String(request.path || '').trim()
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\') || path.includes('#')) {
    throw new IdentityTransportError('IDENTITY_PATH_DENIED', 'Identity request path is not allowed.')
  }
  if (/%2f|%5c/i.test(path)) {
    throw new IdentityTransportError('IDENTITY_PATH_DENIED', 'Encoded path separators are not allowed.')
  }

  let requestUrl
  try {
    requestUrl = new URL(path, 'https://tos-identity-request.invalid')
  } catch (error) {
    throw new IdentityTransportError(
      'IDENTITY_PATH_DENIED',
      'Identity request path is invalid.',
      { cause: error },
    )
  }

  if (!isAllowedIdentityRequest(method, requestUrl.pathname)) {
    throw new IdentityTransportError('IDENTITY_PATH_DENIED', 'Identity request path is not allowed.')
  }

  const parsedUrl = new URL(`${baseUrl}${requestUrl.pathname}${requestUrl.search}`)

  const timeoutCandidate = Number(request.timeoutMs)
  const timeoutMs = Number.isFinite(timeoutCandidate)
    ? Math.min(Math.max(Math.trunc(timeoutCandidate), 1), MAX_TIMEOUT_MS)
    : DEFAULT_TIMEOUT_MS
  const isWrite = !['GET', 'HEAD'].includes(method)

  let body
  let contentType = 'application/json'
  const hasJsonBody = request.body !== undefined
  const hasBinaryBody = request.bodyBase64 !== undefined
  if (hasJsonBody && hasBinaryBody) {
    throw new IdentityTransportError('IDENTITY_REQUEST_INVALID', 'Identity request cannot contain two body formats.')
  }
  if (request.body !== undefined) {
    if (!isWrite) {
      throw new IdentityTransportError('IDENTITY_REQUEST_INVALID', 'GET identity requests cannot have a body.')
    }
    try {
      body = JSON.stringify(request.body)
    } catch (error) {
      throw new IdentityTransportError(
        'IDENTITY_REQUEST_INVALID',
        'Identity request body must be JSON serializable.',
        { cause: error },
      )
    }
    if (Buffer.byteLength(body, 'utf8') > MAX_REQUEST_BYTES) {
      throw new IdentityTransportError('IDENTITY_REQUEST_TOO_LARGE', 'Identity request body is too large.')
    }
  }

  if (hasBinaryBody) {
    if (method !== 'PUT' || requestUrl.pathname !== PROFILE_AVATAR_PATH) {
      throw new IdentityTransportError('IDENTITY_PATH_DENIED', 'Binary identity requests are limited to profile avatars.')
    }
    contentType = normalizeAvatarContentType(request.contentType)
    body = decodeBase64Body(request.bodyBase64, MAX_AVATAR_BYTES)
  } else if (request.contentType !== undefined) {
    throw new IdentityTransportError('IDENTITY_REQUEST_INVALID', 'A content type requires a binary request body.')
  }

  const responseType = request.responseType === undefined ? 'text' : String(request.responseType)
  if (responseType !== 'text' && responseType !== 'base64') {
    throw new IdentityTransportError('IDENTITY_REQUEST_INVALID', 'Identity response type is invalid.')
  }
  if (responseType === 'base64' && (method !== 'GET' || requestUrl.pathname !== PROFILE_AVATAR_PATH)) {
    throw new IdentityTransportError('IDENTITY_PATH_DENIED', 'Binary identity responses are limited to profile avatars.')
  }

  return {
    method,
    pathname: requestUrl.pathname,
    url: parsedUrl.toString(),
    timeoutMs,
    isWrite,
    body,
    contentType,
    responseType,
  }
}

function isAllowedIdentityRequest(method, pathname) {
  if (ALLOWED_PATH_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
    return true
  }

  if (pathname === HOME_INSIGHT_PATH) {
    return method === 'GET'
  }
  if (pathname === PROFILE_ROOT_PATH) {
    return method === 'GET' || method === 'PATCH'
  }
  if (pathname === PROFILE_AVATAR_PATH) {
    return method === 'GET' || method === 'PUT' || method === 'DELETE'
  }
  if (pathname === PROFILE_NOTIFICATION_PREFERENCES_PATH) {
    return method === 'GET' || method === 'PUT'
  }
  if (pathname === PROFILE_DEVICES_PATH) {
    return method === 'GET'
  }
  if (PROFILE_DEVICE_REVOKE_PATH.test(pathname)) {
    return method === 'POST'
  }
  if (pathname === PROFILE_SESSIONS_PATH || pathname === PROFILE_ACTIVITIES_PATH) {
    return method === 'GET'
  }
  if (pathname === PROFILE_REVOKE_OTHERS_PATH || PROFILE_SESSION_REVOKE_PATH.test(pathname)) {
    return method === 'POST'
  }
  if (pathname === NOTIFICATION_ROOT_PATH) {
    return method === 'GET'
  }
  if (pathname === NOTIFICATION_READ_ALL_PATH || NOTIFICATION_READ_PATH.test(pathname)) {
    return method === 'POST'
  }
  if (pathname === DEVICE_PAIRING_AUTHORIZATION_PATH) {
    return method === 'GET'
  }
  if (pathname === DEVICE_PAIRING_APPROVE_PATH || pathname === DEVICE_PAIRING_REJECT_PATH) {
    return method === 'POST'
  }
  return false
}

function selectAuthenticatedUser(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const userId = typeof value.id === 'string'
    ? value.id.trim()
    : typeof value.userId === 'string'
      ? value.userId.trim()
      : ''
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId)) {
    return null
  }
  return { id: userId.toLowerCase() }
}

function invokeSessionCallback(callback, payload) {
  try {
    const result = callback(payload)
    result?.catch?.(() => undefined)
  } catch {
    // Session bookkeeping must never break the primary identity request.
  }
}

async function consumeNotificationSse(reader, onSignal) {
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true }).replaceAll('\r', '')
      if (Buffer.byteLength(buffer, 'utf8') > MAX_SSE_BUFFER_BYTES) {
        throw new IdentityTransportError(
          'IDENTITY_NOTIFICATION_STREAM_INVALID',
          'The TOS notification stream event is too large.',
        )
      }
      buffer = dispatchCompleteSseEvents(buffer, onSignal)
    }
    buffer += decoder.decode().replaceAll('\r', '')
    dispatchCompleteSseEvents(`${buffer}\n\n`, onSignal)
  } finally {
    reader.releaseLock()
  }
}

function dispatchCompleteSseEvents(buffer, onSignal) {
  let pending = buffer
  while (true) {
    const separatorIndex = pending.indexOf('\n\n')
    if (separatorIndex < 0) return pending
    const block = pending.slice(0, separatorIndex)
    pending = pending.slice(separatorIndex + 2)
    const signal = parseNotificationSseEvent(block)
    if (signal) onSignal(signal)
  }
}

function parseNotificationSseEvent(block) {
  let eventName = 'message'
  const dataLines = []
  for (const line of String(block || '').split('\n')) {
    if (!line || line.startsWith(':')) continue
    const separatorIndex = line.indexOf(':')
    const field = separatorIndex < 0 ? line : line.slice(0, separatorIndex)
    const value = separatorIndex < 0
      ? ''
      : line.slice(separatorIndex + 1).replace(/^ /, '')
    if (field === 'event') eventName = value
    if (field === 'data') dataLines.push(value)
  }
  if (eventName !== 'notification') return null

  let payload
  try {
    payload = JSON.parse(dataLines.join('\n'))
  } catch (error) {
    throw new IdentityTransportError(
      'IDENTITY_NOTIFICATION_STREAM_INVALID',
      'The TOS notification stream contains invalid JSON.',
      { cause: error },
    )
  }
  const notificationId = typeof payload?.notificationId === 'string'
    ? payload.notificationId.trim().toLowerCase()
    : ''
  const occurredAt = typeof payload?.occurredAt === 'string' ? payload.occurredAt.trim() : ''
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(notificationId)
      || !occurredAt
      || Number.isNaN(Date.parse(occurredAt))) {
    throw new IdentityTransportError(
      'IDENTITY_NOTIFICATION_STREAM_INVALID',
      'The TOS notification stream signal is invalid.',
    )
  }
  return { notificationId, occurredAt }
}

function selectResponseHeaders(headers) {
  const selected = {}
  for (const name of EXPOSED_RESPONSE_HEADERS) {
    const value = headers && typeof headers.get === 'function' ? headers.get(name) : null
    if (value) {
      selected[name] = String(value)
    }
  }
  return selected
}

async function readLimitedResponseText(response, maximumBytes) {
  const bytes = await readLimitedResponseBytes(response, maximumBytes)
  return new TextDecoder().decode(bytes)
}

async function readLimitedResponseBytes(response, maximumBytes) {
  const declaredLength = Number(response.headers && response.headers.get('content-length'))
  if (Number.isFinite(declaredLength) && declaredLength > maximumBytes) {
    throw new IdentityTransportError('IDENTITY_RESPONSE_TOO_LARGE', 'Identity response is too large.')
  }

  if (!response.body || typeof response.body.getReader !== 'function') {
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.byteLength > maximumBytes) {
      throw new IdentityTransportError('IDENTITY_RESPONSE_TOO_LARGE', 'Identity response is too large.')
    }
    return bytes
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
        throw new IdentityTransportError('IDENTITY_RESPONSE_TOO_LARGE', 'Identity response is too large.')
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
  return bytes
}

function normalizeAvatarContentType(value) {
  const contentType = String(value || '').split(';', 1)[0].trim().toLowerCase()
  if (contentType === 'image/jpg') return 'image/jpeg'
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(contentType)) {
    throw new IdentityTransportError('IDENTITY_REQUEST_INVALID', 'Profile avatar content type is not allowed.')
  }
  return contentType
}

function decodeBase64Body(value, maximumBytes) {
  const base64 = typeof value === 'string' ? value.trim() : ''
  if (!base64 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64)) {
    throw new IdentityTransportError('IDENTITY_REQUEST_INVALID', 'Binary identity request body is invalid.')
  }
  if (base64.length > Math.ceil(maximumBytes / 3) * 4 + 4) {
    throw new IdentityTransportError('IDENTITY_REQUEST_TOO_LARGE', 'Profile avatar is too large.')
  }
  const bytes = Buffer.from(base64, 'base64')
  if (bytes.byteLength > maximumBytes) {
    throw new IdentityTransportError('IDENTITY_REQUEST_TOO_LARGE', 'Profile avatar is too large.')
  }
  return bytes
}

function parseJsonPayload(bodyText, contentType) {
  if (!bodyText || !String(contentType || '').toLowerCase().includes('json')) {
    return null
  }
  try {
    return JSON.parse(bodyText)
  } catch (_error) {
    return null
  }
}

function readBearerToken(payload) {
  const token = typeof payload.accessToken === 'string' ? payload.accessToken.trim() : ''
  if (!token || token.length > 512 || !/^[A-Za-z0-9_-]+$/.test(token)) return ''
  return token
}

function readCsrfToken(payload, headers) {
  const token = typeof payload.token === 'string'
    ? payload.token
    : typeof payload.csrfToken === 'string'
      ? payload.csrfToken
      : headers['x-xsrf-token'] || headers['x-csrf-token'] || ''
  const normalized = String(token).trim()
  return normalized.length <= 512 ? normalized : ''
}

function isSessionRevokingPath(pathname) {
  return pathname === '/api/v1/auth/logout'
    || pathname === '/api/v1/auth/password-reset/confirm'
}

function isLoopbackHostname(hostname) {
  const normalized = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '')
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1'
}

module.exports = {
  IdentityTransportError,
  createIdentityTransport,
  deriveIdentityBaseUrl,
  normalizeIdentityBaseUrl,
  normalizeIdentityRequest,
  parseNotificationSseEvent,
}
