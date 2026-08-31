const assert = require('node:assert/strict')
const test = require('node:test')

const {
  IdentityTransportError,
  createIdentityTransport,
  deriveIdentityBaseUrl,
  normalizeIdentityBaseUrl,
  normalizeIdentityRequest,
  parseNotificationSseEvent,
} = require('../identity-transport')

test('accepts HTTPS identity bases and loopback HTTP only', () => {
  assert.equal(
    normalizeIdentityBaseUrl('https://tos.example.test/tos/identity-api/'),
    'https://tos.example.test/tos/identity-api',
  )
  assert.equal(normalizeIdentityBaseUrl('http://127.0.0.1:8080/'), 'http://127.0.0.1:8080')
  assert.throws(
    () => normalizeIdentityBaseUrl('http://tos.example.test/tos/identity-api'),
    (error) => error instanceof IdentityTransportError && error.code === 'IDENTITY_API_HTTPS_REQUIRED',
  )
  assert.throws(
    () => normalizeIdentityBaseUrl('https://user:password@tos.example.test/tos/identity-api'),
    (error) => error instanceof IdentityTransportError && error.code === 'IDENTITY_API_URL_INVALID',
  )
})

test('derives a same-server HTTPS identity base without accepting insecure remote backends', () => {
  assert.equal(
    deriveIdentityBaseUrl('https://tos.example.test/tos/desktop-api'),
    'https://tos.example.test/tos/identity-api',
  )
  assert.equal(deriveIdentityBaseUrl('http://tos.example.test/tos/desktop-api'), '')
  assert.equal(deriveIdentityBaseUrl('https://tos.example.test/api'), '')
})

test('keeps renderer requests on the fixed identity API and blocks SSRF-style paths', () => {
  assert.deepEqual(
    normalizeIdentityRequest(
      { method: 'GET', path: '/api/v1/admin/users?page=2' },
      'https://tos.example.test/tos/identity-api',
    ),
    {
      method: 'GET',
      pathname: '/api/v1/admin/users',
      url: 'https://tos.example.test/tos/identity-api/api/v1/admin/users?page=2',
      timeoutMs: 20_000,
      isWrite: false,
      body: undefined,
      contentType: 'application/json',
      responseType: 'text',
    },
  )
  for (const path of [
    '//evil.example.test/api/v1/auth/me',
    '/actuator/env',
    '/api/v1/auth/%2f..%2factuator/env',
    '/api/v1/auth/me#secret',
  ]) {
    assert.throws(
      () => normalizeIdentityRequest({ path }, 'https://tos.example.test/tos/identity-api'),
      (error) => error instanceof IdentityTransportError && error.code === 'IDENTITY_PATH_DENIED',
    )
  }
})

test('allows only GET for the exact home insight endpoint', () => {
  const baseUrl = 'https://tos.example.test/tos/identity-api'
  const normalized = normalizeIdentityRequest({
    method: 'GET',
    path: '/api/v1/insights/home?rangeDays=30&personId=jessica',
  }, baseUrl)

  assert.equal(normalized.pathname, '/api/v1/insights/home')
  assert.equal(
    normalized.url,
    'https://tos.example.test/tos/identity-api/api/v1/insights/home?rangeDays=30&personId=jessica',
  )
  for (const request of [
    { method: 'POST', path: '/api/v1/insights/home', body: {} },
    { method: 'GET', path: '/api/v1/insights/home/private' },
    { method: 'GET', path: '/api/v1/insights' },
  ]) {
    assert.throws(
      () => normalizeIdentityRequest(request, baseUrl),
      (error) => error instanceof IdentityTransportError && error.code === 'IDENTITY_PATH_DENIED',
    )
  }
})

test('allows only the exact personal profile paths and methods', () => {
  const baseUrl = 'https://tos.example.test/tos/identity-api'
  const sessionId = '123e4567-e89b-12d3-a456-426614174000'

  assert.equal(
    normalizeIdentityRequest({ method: 'GET', path: '/api/v1/profile' }, baseUrl).pathname,
    '/api/v1/profile',
  )
  assert.equal(
    normalizeIdentityRequest({
      method: 'PATCH',
      path: '/api/v1/profile',
      body: { displayName: 'Jessica' },
    }, baseUrl).pathname,
    '/api/v1/profile',
  )
  assert.equal(
    normalizeIdentityRequest({
      method: 'GET',
      path: '/api/v1/profile/activities?limit=20',
    }, baseUrl).pathname,
    '/api/v1/profile/activities',
  )
  assert.equal(
    normalizeIdentityRequest({
      method: 'POST',
      path: `/api/v1/profile/sessions/${sessionId}/revoke`,
    }, baseUrl).pathname,
    `/api/v1/profile/sessions/${sessionId}/revoke`,
  )
  assert.equal(
    normalizeIdentityRequest({
      method: 'POST',
      path: '/api/v1/profile/sessions/revoke-others',
    }, baseUrl).pathname,
    '/api/v1/profile/sessions/revoke-others',
  )

  for (const request of [
    { method: 'DELETE', path: '/api/v1/profile' },
    { method: 'POST', path: '/api/v1/profile/activities' },
    { method: 'GET', path: '/api/v1/profile/private' },
    { method: 'POST', path: '/api/v1/profile/sessions/not-a-uuid/revoke' },
    { method: 'GET', path: '/api/v1/profile-extended' },
  ]) {
    assert.throws(
      () => normalizeIdentityRequest(request, baseUrl),
      (error) => error instanceof IdentityTransportError && error.code === 'IDENTITY_PATH_DENIED',
    )
  }
})

test('allows bounded avatar binary traffic only on the exact profile avatar path', async () => {
  const baseUrl = 'https://tos.example.test/tos/identity-api'
  const imageBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47])
  const normalized = normalizeIdentityRequest({
    method: 'PUT',
    path: '/api/v1/profile/avatar',
    bodyBase64: imageBytes.toString('base64'),
    contentType: 'image/png',
  }, baseUrl)

  assert.equal(normalized.pathname, '/api/v1/profile/avatar')
  assert.equal(normalized.contentType, 'image/png')
  assert.deepEqual(normalized.body, imageBytes)

  assert.throws(
    () => normalizeIdentityRequest({
      method: 'PUT',
      path: '/api/v1/admin/users',
      bodyBase64: imageBytes.toString('base64'),
      contentType: 'image/png',
    }, baseUrl),
    (error) => error instanceof IdentityTransportError && error.code === 'IDENTITY_PATH_DENIED',
  )
  assert.throws(
    () => normalizeIdentityRequest({
      method: 'PUT',
      path: '/api/v1/profile/avatar',
      bodyBase64: imageBytes.toString('base64'),
      contentType: 'image/svg+xml',
    }, baseUrl),
    (error) => error instanceof IdentityTransportError && error.code === 'IDENTITY_REQUEST_INVALID',
  )

  const requests = []
  const transport = createIdentityTransport({
    baseUrl,
    fetchImpl: async (url, options) => {
      requests.push({ url, options })
      return requests.length === 1
        ? new Response(null, { status: 204 })
        : new Response(imageBytes, { headers: { 'content-type': 'image/png', etag: 'avatar-etag' } })
    },
  })

  await transport.handle({}, {
    method: 'PUT',
    path: '/api/v1/profile/avatar',
    bodyBase64: imageBytes.toString('base64'),
    contentType: 'image/png',
  })
  const response = await transport.handle({}, {
    method: 'GET',
    path: '/api/v1/profile/avatar',
    responseType: 'base64',
  })

  assert.equal(requests[0].options.headers['Content-Type'], 'image/png')
  assert.deepEqual(requests[0].options.body, imageBytes)
  assert.equal(response.bodyBase64, imageBytes.toString('base64'))
  assert.equal(response.headers.etag, 'avatar-etag')
  assert.equal(response.bodyText, '')
})

test('allows only the personal notification and preference endpoints required by the renderer', () => {
  const baseUrl = 'https://tos.example.test/tos/identity-api'
  const notificationId = '33333333-3333-4333-8333-333333333333'
  for (const request of [
    { method: 'GET', path: '/api/v1/profile/notification-preferences' },
    { method: 'PUT', path: '/api/v1/profile/notification-preferences', body: { factoryTenantIds: [], emailEnabled: false } },
    { method: 'GET', path: '/api/v1/notifications?limit=12' },
    { method: 'POST', path: `/api/v1/notifications/${notificationId}/read` },
    { method: 'POST', path: '/api/v1/notifications/read-all' },
  ]) {
    assert.doesNotThrow(() => normalizeIdentityRequest(request, baseUrl))
  }
  for (const request of [
    { method: 'POST', path: '/api/v1/profile/notification-preferences', body: {} },
    { method: 'DELETE', path: '/api/v1/notifications' },
    { method: 'POST', path: '/api/v1/notifications/not-a-uuid/read' },
    { method: 'GET', path: '/api/v1/notifications/private' },
  ]) {
    assert.throws(
      () => normalizeIdentityRequest(request, baseUrl),
      (error) => error instanceof IdentityTransportError && error.code === 'IDENTITY_PATH_DENIED',
    )
  }
})

test('allows only the signed-in Web device-pairing approval and personal device-management paths', () => {
  const baseUrl = 'https://tos.example.test/tos/identity-api'
  const bindingId = '11111111-1111-4111-8111-111111111111'
  for (const request of [
    { method: 'GET', path: '/api/v1/device-pairings/authorization?userCode=ABCD-EFGH' },
    { method: 'POST', path: '/api/v1/device-pairings/approve', body: { userCode: 'ABCD-EFGH' } },
    { method: 'POST', path: '/api/v1/device-pairings/reject', body: { userCode: 'ABCD-EFGH' } },
    { method: 'GET', path: '/api/v1/profile/devices' },
    { method: 'POST', path: `/api/v1/profile/devices/${bindingId}/revoke` },
  ]) {
    assert.doesNotThrow(() => normalizeIdentityRequest(request, baseUrl))
  }
  for (const request of [
    { method: 'POST', path: '/api/v1/device-pairings/authorization', body: {} },
    { method: 'GET', path: '/api/v1/device-pairings/approve' },
    { method: 'DELETE', path: '/api/v1/profile/devices' },
    { method: 'POST', path: '/api/v1/profile/devices/not-a-uuid/revoke' },
  ]) {
    assert.throws(
      () => normalizeIdentityRequest(request, baseUrl),
      (error) => error instanceof IdentityTransportError && error.code === 'IDENTITY_PATH_DENIED',
    )
  }
})

test('parses only bounded notification SSE events', () => {
  const notificationId = '33333333-3333-4333-8333-333333333333'
  assert.deepEqual(
    parseNotificationSseEvent(
      `event: notification\ndata: {"notificationId":"${notificationId}","occurredAt":"2026-08-12T01:02:03Z"}`,
    ),
    { notificationId, occurredAt: '2026-08-12T01:02:03Z' },
  )
  assert.equal(parseNotificationSseEvent('event: heartbeat\ndata: {"at":"2026-08-12T01:02:03Z"}'), null)
  assert.throws(
    () => parseNotificationSseEvent('event: notification\ndata: {"notificationId":"bad"}'),
    (error) => error instanceof IdentityTransportError
      && error.code === 'IDENTITY_NOTIFICATION_STREAM_INVALID',
  )
})

test('keeps notification stream authorization in the main process and emits only opaque wake-up signals', async () => {
  const notificationId = '33333333-3333-4333-8333-333333333333'
  const requests = []
  const transport = createIdentityTransport({
    baseUrl: 'https://tos.example.test/tos/identity-api',
    fetchImpl: async (url, options) => {
      requests.push({ url, options })
      if (requests.length === 1) {
        return jsonResponse({ accessToken: 'opaque-session-token', user: { id: 'user-1' } })
      }
      return new Response(
        `event: ready\ndata: {"connected":true}\n\nevent: notification\ndata: {"notificationId":"${notificationId}","occurredAt":"2026-08-12T01:02:03Z"}\n\n`,
        { headers: { 'content-type': 'text/event-stream' } },
      )
    },
  })
  await transport.handle({}, {
    method: 'POST',
    path: '/api/v1/auth/login',
    body: { username: 'jessica', password: 'secret' },
  })
  const signals = []
  await transport.subscribeNotifications({}, {
    onSignal: (signal) => signals.push(signal),
  })

  assert.equal(requests[1].options.headers.Authorization, 'Bearer opaque-session-token')
  assert.equal(requests[1].url.endsWith('/api/v1/notifications/stream'), true)
  assert.deepEqual(signals, [{ notificationId, occurredAt: '2026-08-12T01:02:03Z' }])
})

test('keeps the opaque bearer token in main-process memory and never returns it to renderer', async () => {
  const requests = []
  const responses = [
    jsonResponse({ token: 'csrf-main-only' }),
    jsonResponse({
      accessToken: 'opaque-session-token',
      tokenType: 'Bearer',
      user: { id: 'user-1', username: 'jessica' },
    }),
    jsonResponse({ id: 'user-1', username: 'jessica' }),
  ]
  const transport = createIdentityTransport({
    baseUrl: 'https://tos.example.test/tos/identity-api',
    fetchImpl: async (url, options) => {
      requests.push({ url, options })
      return responses.shift()
    },
    isTrustedSender: (event) => event?.sender === 'main-window',
  })

  await transport.handle({ sender: 'main-window' }, {
    method: 'GET',
    path: '/api/v1/auth/csrf',
  })
  const loginResponse = await transport.handle({ sender: 'main-window' }, {
    method: 'POST',
    path: '/api/v1/auth/login',
    body: { username: 'jessica', password: 'not-written-to-any-log' },
  })
  await transport.handle({ sender: 'main-window' }, {
    method: 'GET',
    path: '/api/v1/auth/me',
  })

  assert.equal(requests[1].options.headers['X-XSRF-TOKEN'], 'csrf-main-only')
  assert.equal(requests[1].options.headers.Authorization, undefined)
  assert.equal(requests[2].options.headers.Authorization, 'Bearer opaque-session-token')
  assert.equal(transport.getAuthorizationHeader(), 'Bearer opaque-session-token')
  assert.equal(loginResponse.bodyText.includes('opaque-session-token'), false)
  assert.deepEqual(JSON.parse(loginResponse.bodyText), {
    tokenType: 'Bearer',
    user: { id: 'user-1', username: 'jessica' },
  })
})

test('notifies the trusted-device host of user binding and session clearing without exposing the bearer', async () => {
  const authenticated = []
  let cleared = 0
  const userId = '11111111-1111-4111-8111-111111111111'
  const transport = createIdentityTransport({
    baseUrl: 'https://tos.example.test/tos/identity-api',
    fetchImpl: async (_url, request) => request.method === 'POST'
      ? jsonResponse({ accessToken: 'main-only-bearer-token', user: { id: userId, username: 'jessica' } })
      : jsonResponse({ errorCode: 'SESSION_EXPIRED' }, {}, 401),
    onSessionAuthenticated: (context) => authenticated.push(context),
    onSessionCleared: () => { cleared += 1 },
  })

  await transport.handle({}, {
    method: 'POST',
    path: '/api/v1/auth/login',
    body: { username: 'jessica', password: 'not-forwarded-to-callback' },
  })
  assert.deepEqual(authenticated, [{ user: { id: userId } }])
  assert.equal(JSON.stringify(authenticated).includes('main-only-bearer-token'), false)
  await transport.handle({}, { method: 'GET', path: '/api/v1/auth/me' })
  assert.equal(cleared, 1)
})

test('clears the in-memory bearer after logout and does not expose Set-Cookie', async () => {
  const requests = []
  const responses = [
    jsonResponse({ accessToken: 'opaque-session-token', user: { id: 'user-1' } }, {
      'set-cookie': 'TOS_SESSION=must-not-reach-renderer; HttpOnly; Secure',
    }),
    new Response(null, { status: 204 }),
    jsonResponse({ title: 'Unauthorized' }, {}, 401),
  ]
  const transport = createIdentityTransport({
    baseUrl: 'http://127.0.0.1:8080',
    fetchImpl: async (url, options) => {
      requests.push({ url, options })
      return responses.shift()
    },
  })

  const loginResponse = await transport.handle({}, {
    method: 'POST',
    path: '/api/v1/auth/login',
    body: { username: 'jessica', password: 'secret' },
  })
  await transport.handle({}, { method: 'POST', path: '/api/v1/auth/logout' })
  await transport.handle({}, { method: 'GET', path: '/api/v1/auth/me' })

  assert.equal(loginResponse.headers['set-cookie'], undefined)
  assert.equal(requests[1].options.headers.Authorization, 'Bearer opaque-session-token')
  assert.equal(requests[2].options.headers.Authorization, undefined)
  assert.equal(transport.getAuthorizationHeader(), '')
})

test('clears expired state on 401 and never attaches stale bearer to a new login', async () => {
  const requests = []
  const responses = [
    jsonResponse({ token: 'csrf-before-login' }),
    jsonResponse({ accessToken: 'expired-opaque-token', user: { id: 'user-1' } }),
    jsonResponse({ errorCode: 'SESSION_EXPIRED' }, {}, 401),
    jsonResponse({ token: 'csrf-after-401' }),
    jsonResponse({ accessToken: 'fresh-opaque-token', user: { id: 'user-2' } }),
  ]
  const transport = createIdentityTransport({
    baseUrl: 'https://tos.example.test/tos/identity-api',
    fetchImpl: async (url, options) => {
      requests.push({ url, options })
      return responses.shift()
    },
  })

  await transport.handle({}, { method: 'GET', path: '/api/v1/auth/csrf' })
  await transport.handle({}, {
    method: 'POST',
    path: '/api/v1/auth/login',
    body: { username: 'first-user', password: 'first-password' },
  })
  await transport.handle({}, { method: 'GET', path: '/api/v1/auth/me' })
  await transport.handle({}, { method: 'GET', path: '/api/v1/auth/csrf' })
  await transport.handle({}, {
    method: 'POST',
    path: '/api/v1/auth/login',
    body: { username: 'second-user', password: 'second-password' },
  })

  assert.equal(requests[1].options.headers.Authorization, undefined)
  assert.equal(requests[1].options.headers['X-XSRF-TOKEN'], 'csrf-before-login')
  assert.equal(requests[2].options.headers.Authorization, 'Bearer expired-opaque-token')
  assert.equal(requests[3].options.headers.Authorization, undefined)
  assert.equal(requests[4].options.headers.Authorization, undefined)
  assert.equal(requests[4].options.headers['X-XSRF-TOKEN'], 'csrf-after-401')
})

test('rejects untrusted IPC senders before making a network request', async () => {
  let called = false
  const transport = createIdentityTransport({
    baseUrl: 'https://tos.example.test/tos/identity-api',
    fetchImpl: async () => {
      called = true
      return jsonResponse({})
    },
    isTrustedSender: () => false,
  })

  await assert.rejects(
    () => transport.handle({}, { method: 'GET', path: '/api/v1/auth/me' }),
    (error) => error instanceof IdentityTransportError && error.code === 'IDENTITY_IPC_SENDER_DENIED',
  )
  assert.equal(called, false)
})

test('does not retain a malformed bearer value returned by the identity service', async () => {
  const requests = []
  const responses = [
    jsonResponse({ accessToken: 'valid-main-token', user: { id: 'user-0' } }),
    jsonResponse({ accessToken: 'unsafe\r\nheader', user: { id: 'user-1' } }),
    jsonResponse({ id: 'user-1' }),
  ]
  const transport = createIdentityTransport({
    baseUrl: 'https://tos.example.test/tos/identity-api',
    fetchImpl: async (url, options) => {
      requests.push({ url, options })
      return responses.shift()
    },
  })

  await transport.handle({}, {
    method: 'POST',
    path: '/api/v1/auth/login',
    body: { username: 'first-user', password: 'secret' },
  })
  assert.equal(transport.getAuthorizationHeader(), 'Bearer valid-main-token')

  const malformedLoginResponse = await transport.handle({}, {
    method: 'POST',
    path: '/api/v1/auth/login',
    body: { username: 'jessica', password: 'secret' },
  })
  await transport.handle({}, { method: 'GET', path: '/api/v1/auth/me' })

  assert.equal(transport.getAuthorizationHeader(), '')
  assert.equal(requests[1].options.headers.Authorization, undefined)
  assert.equal(requests[2].options.headers.Authorization, undefined)
  assert.equal(malformedLoginResponse.bodyText.includes('accessToken'), false)
  assert.deepEqual(JSON.parse(malformedLoginResponse.bodyText), { user: { id: 'user-1' } })
})

function jsonResponse(payload, headers = {}, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/json',
      ...headers,
    },
  })
}
