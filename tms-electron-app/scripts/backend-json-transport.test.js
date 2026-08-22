const assert = require('node:assert/strict')
const test = require('node:test')

const {
  BackendJsonTransportError,
  createBackendJsonTransport,
  normalizeBackendJsonRequest,
  normalizeRemoteBackendBaseUrl,
} = require('../backend-json-transport')

test('pins the backend transport to the HTTPS /tos/desktop-api base', () => {
  assert.equal(
    normalizeRemoteBackendBaseUrl('https://tos.example.test/tos/desktop-api/'),
    'https://tos.example.test/tos/desktop-api',
  )
  for (const value of [
    'http://tos.example.test/tos/desktop-api',
    'https://user:secret@tos.example.test/tos/desktop-api',
    'https://tos.example.test/tos/desktop-api?target=evil',
    'https://tos.example.test/api',
  ]) {
    assert.throws(
      () => normalizeRemoteBackendBaseUrl(value),
      (error) => error instanceof BackendJsonTransportError && error.code === 'BACKEND_API_URL_INVALID',
    )
  }
})

test('builds only fixed-origin /api requests and rejects SSRF-style paths', () => {
  assert.deepEqual(normalizeBackendJsonRequest({
    method: 'GET',
    path: '/api/process-history/records?page=2',
    timeoutMs: 1234,
  }, 'https://tos.example.test/tos/desktop-api'), {
    method: 'GET',
    pathname: '/api/process-history/records',
    url: 'https://tos.example.test/tos/desktop-api/api/process-history/records?page=2',
    timeoutMs: 1234,
    body: undefined,
  })

  for (const path of [
    '//evil.example.test/api/users',
    'https://evil.example.test/api/users',
    '/actuator/env',
    '/api/%2e%2e/actuator/env',
    '/api/users%2f..%2factuator',
    '/api/users#fragment',
  ]) {
    assert.throws(
      () => normalizeBackendJsonRequest({ path }, 'https://tos.example.test/tos/desktop-api'),
      (error) => error instanceof BackendJsonTransportError && error.code === 'BACKEND_PATH_DENIED',
    )
  }
})

test('reuses the main-process bearer without exposing it in the renderer response', async () => {
  const requests = []
  const transport = createBackendJsonTransport({
    baseUrl: 'https://tos.example.test/tos/desktop-api',
    fetchImpl: async (url, options) => {
      requests.push({ url, options })
      return jsonResponse({ records: [{ id: 1 }] })
    },
    getAuthorizationHeader: () => 'Bearer main-process-only',
  })

  const response = await transport.handle({}, {
    method: 'POST',
    path: '/api/process-history/records',
    body: { moduleId: 'jane' },
  })

  assert.equal(requests[0].url, 'https://tos.example.test/tos/desktop-api/api/process-history/records')
  assert.equal(requests[0].options.headers.Authorization, 'Bearer main-process-only')
  assert.equal(requests[0].options.credentials, 'omit')
  assert.equal(requests[0].options.redirect, 'error')
  assert.equal(JSON.stringify(response).includes('main-process-only'), false)
})

test('forwards only a positive knowledge revision as If-Match', async () => {
  const requests = []
  const transport = createBackendJsonTransport({
    baseUrl: 'https://tos.example.test/tos/desktop-api',
    fetchImpl: async (url, options) => {
      requests.push({ url, options })
      return jsonResponse({ ok: true })
    },
  })

  await transport.execute({
    method: 'POST',
    path: '/api/admin/run-observer/knowledge/knowledge-1/review',
    body: { decision: 'approve', reason: 'checked' },
    ifMatch: '7',
  })
  assert.equal(requests[0].options.headers['If-Match'], '7')
  assert.throws(
    () => normalizeBackendJsonRequest({ path: '/api/users', ifMatch: '7,8' }, 'https://tos.example.test/tos/desktop-api'),
    (error) => error instanceof BackendJsonTransportError && error.code === 'BACKEND_REQUEST_INVALID',
  )
})

test('clears the shared identity session on 401 before the next backend request', async () => {
  let authorizationHeader = 'Bearer expired-main-token'
  let clearCount = 0
  const requests = []
  const responses = [
    jsonResponse({ detail: 'Unauthorized' }, 401),
    jsonResponse({ detail: 'Unauthorized' }, 401),
  ]
  const transport = createBackendJsonTransport({
    baseUrl: 'https://tos.example.test/tos/desktop-api',
    fetchImpl: async (url, options) => {
      requests.push({ url, options })
      return responses.shift()
    },
    getAuthorizationHeader: () => authorizationHeader,
    clearSession: () => {
      authorizationHeader = ''
      clearCount += 1
    },
  })

  await transport.handle({}, { path: '/api/users' })
  await transport.handle({}, { path: '/api/users' })

  assert.equal(requests[0].options.headers.Authorization, 'Bearer expired-main-token')
  assert.equal(requests[1].options.headers.Authorization, undefined)
  assert.equal(clearCount, 2)
})

test('rejects non-main-window IPC senders without making a network request', async () => {
  let called = false
  const transport = createBackendJsonTransport({
    baseUrl: 'https://tos.example.test/tos/desktop-api',
    fetchImpl: async () => {
      called = true
      return jsonResponse({})
    },
    isTrustedSender: (event) => event?.sender === 'main-window',
  })

  await assert.rejects(
    () => transport.handle({ sender: 'other-window' }, { path: '/api/users' }),
    (error) => error instanceof BackendJsonTransportError && error.code === 'BACKEND_IPC_SENDER_DENIED',
  )
  assert.equal(called, false)
})

test('allows the Electron main process to execute an internal outbox request without a renderer event', async () => {
  const requests = []
  const transport = createBackendJsonTransport({
    baseUrl: 'https://tos.example.test/tos/desktop-api',
    fetchImpl: async (url, options) => {
      requests.push({ url, options })
      return jsonResponse({ accepted: true })
    },
    isTrustedSender: () => false,
  })

  const response = await transport.execute({
    method: 'POST',
    path: '/api/run-observer/incidents',
    body: { incidentId: 'incident-1234' },
  })

  assert.equal(response.ok, true)
  assert.equal(requests[0].url, 'https://tos.example.test/tos/desktop-api/api/run-observer/incidents')
})

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}
