import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildCloudreveBootstrapDocument,
  CloudreveSsoBridge,
  CloudreveSsoError,
  deriveCloudrevePassword,
  TOS_CLOUD_SSO_SECRET_HEADER,
  TOS_MANAGED_IDENTITY_SYNC_HEADER,
  TOS_CLOUDREVE_BOOTSTRAP_VERSION_KEY,
  TOS_PORTAL_URL_KEY,
} from './cloudreve-sso-bridge.mjs'

const SERVICE_SECRET = 'service-secret-that-is-at-least-32-characters'
const ACCOUNT_SECRET = 'account-secret-that-is-at-least-32-characters'
const TICKET = 'a'.repeat(43)

test('derives a stable per-subject password without embedding the subject', () => {
  const first = deriveCloudrevePassword('tos-user-1', ACCOUNT_SECRET)
  const second = deriveCloudrevePassword('tos-user-1', ACCOUNT_SECRET)
  const another = deriveCloudrevePassword('tos-user-2', ACCOUNT_SECRET)

  assert.equal(first, second)
  assert.notEqual(first, another)
  assert.equal(first.includes('tos-user-1'), false)
  assert.ok(first.length >= 32)
})

test('exchanges the TOS ticket, provisions the missing account and returns a Cloudreve session', async () => {
  const calls = []
  let loginAttempts = 0
  const loginResponse = {
    user: { id: 'cloud-user-1', nickname: 'old name' },
    token: {
      access_token: 'access-token-value',
      refresh_token: 'refresh-token-value',
      access_expires: '2099-01-01T00:00:00Z',
      refresh_expires: '2099-02-01T00:00:00Z',
    },
  }
  const fetchImpl = async (url, options) => {
    calls.push({
      url,
      options,
      body: typeof options.body === 'string' ? JSON.parse(options.body) : options.body,
    })
    if (url.endsWith('/api/v1/internal/cloud-drive/sso/exchange')) {
      return jsonResponse({ subject: 'tos-user-1', email: 'user@example.test', displayName: '工厂用户' })
    }
    if (url.endsWith('/api/v4/session/token')) {
      loginAttempts += 1
      return jsonResponse(loginAttempts === 1 ? { code: 401, msg: 'invalid' } : { code: 0, data: loginResponse })
    }
    if (url.endsWith('/api/v4/user')) return jsonResponse({ code: 0, data: { id: 'cloud-user-1' } })
    if (url.endsWith('/api/v1/internal/cloud-drive/sso/link')) return new Response(null, { status: 204 })
    if (url.endsWith('/api/v4/user/setting')) return jsonResponse({ code: 0, data: null })
    if (url.endsWith('/api/v1/internal/cloud-drive/sso/avatar/tos-user-1')) {
      return new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { 'content-type': 'image/png', 'content-length': '3' },
      })
    }
    if (url.endsWith('/api/v4/user/setting/avatar')) return jsonResponse({ code: 0, data: null })
    throw new Error(`Unexpected URL: ${url}`)
  }
  const bridge = bridgeWith(fetchImpl)

  const session = await bridge.createBrowserSession(TICKET)
  await new Promise((resolve) => setImmediate(resolve))

  assert.equal(session.user.id, 'cloud-user-1')
  assert.equal(session.user.avatar, 'file')
  assert.match(session.user.avatar_updated_at, /^\d{4}-\d{2}-\d{2}T/)
  assert.equal(session.user.nickname, '工厂用户')
  assert.equal(loginAttempts, 2)
  assert.equal(calls[0].options.headers['X-TOS-Cloud-Sso-Secret'], SERVICE_SECRET)
  const credentialBodies = calls
    .filter((call) => call.url.endsWith('/api/v4/session/token') || call.url.endsWith('/api/v4/user'))
    .map((call) => call.body.password)
  assert.equal(new Set(credentialBodies).size, 1)
  const nicknameSync = calls.find((call) => call.url.endsWith('/api/v4/user/setting'))
  const avatarSync = calls.find((call) => call.url.endsWith('/api/v4/user/setting/avatar'))
  assert.match(nicknameSync.options.headers.Authorization, /^Bearer /)
  assert.equal(nicknameSync.options.headers[TOS_MANAGED_IDENTITY_SYNC_HEADER], '1')
  assert.equal(nicknameSync.options.headers[TOS_CLOUD_SSO_SECRET_HEADER], SERVICE_SECRET)
  assert.equal(avatarSync.options.headers[TOS_MANAGED_IDENTITY_SYNC_HEADER], '1')
  assert.equal(avatarSync.options.headers[TOS_CLOUD_SSO_SECRET_HEADER], SERVICE_SECRET)
  assert.deepEqual([...avatarSync.body], [1, 2, 3])
})

test('fails closed when the Cloudreve email is already owned by another account', async () => {
  const bridge = bridgeWith(async (url) => {
    if (url.endsWith('/exchange')) {
      return jsonResponse({ subject: 'tos-user-1', email: 'user@example.test', displayName: 'User' })
    }
    if (url.endsWith('/session/token')) return jsonResponse({ code: 401 })
    if (url.endsWith('/api/v4/user')) return jsonResponse({ code: 40032, msg: 'exists' })
    throw new Error(`Unexpected URL: ${url}`)
  })

  await assert.rejects(
    bridge.createBrowserSession(TICKET),
    (error) => error instanceof CloudreveSsoError
      && error.status === 409
      && error.code === 'CLOUD_DRIVE_ACCOUNT_CONFLICT',
  )
})

test('uses the trusted local provisioner while public Cloudreve registration stays disabled', async () => {
  let loginAttempts = 0
  let provisionedAccount
  const loginResponse = {
    user: { id: 'cloud-user-2', nickname: 'User' },
    token: {
      access_token: 'access-token-value',
      refresh_token: 'refresh-token-value',
      access_expires: '2099-01-01T00:00:00Z',
      refresh_expires: '2099-02-01T00:00:00Z',
    },
  }
  const fetchImpl = async (url) => {
    if (url.endsWith('/exchange')) {
      return jsonResponse({ subject: 'tos-user-2', email: 'user2@example.test', displayName: 'User 2' })
    }
    if (url.endsWith('/session/token')) {
      loginAttempts += 1
      return jsonResponse(loginAttempts === 1 ? { code: 401 } : { code: 0, data: loginResponse })
    }
    if (url.endsWith('/api/v1/internal/cloud-drive/sso/link')) return new Response(null, { status: 204 })
    if (url.endsWith('/user/setting')) return jsonResponse({ code: 0 })
    throw new Error(`Unexpected URL: ${url}`)
  }
  const bridge = bridgeWith(fetchImpl, {
    provisionUser: async (account) => {
      provisionedAccount = account
      return { status: 'created' }
    },
  })

  const session = await bridge.createBrowserSession(TICKET)

  assert.equal(session.user.id, 'cloud-user-2')
  assert.equal(provisionedAccount.email, 'user2@example.test')
  assert.ok(provisionedAccount.password.length >= 32)
  assert.equal(loginAttempts, 2)
})

test('reports disabled public registration as missing provisioning configuration', async () => {
  const bridge = bridgeWith(async (url) => {
    if (url.endsWith('/exchange')) {
      return jsonResponse({ subject: 'tos-user-3', email: 'user3@example.test', displayName: 'User 3' })
    }
    if (url.endsWith('/session/token')) return jsonResponse({ code: 401 })
    if (url.endsWith('/api/v4/user')) return jsonResponse({ code: 40019, msg: 'disabled' })
    throw new Error(`Unexpected URL: ${url}`)
  })

  await assert.rejects(
    bridge.createBrowserSession(TICKET),
    (error) => error instanceof CloudreveSsoError
      && error.status === 503
      && error.code === 'CLOUD_DRIVE_PROVISIONING_NOT_CONFIGURED',
  )
})

test('waits for the avatar write but not for non-critical managed synchronization', async () => {
  let releaseBackgroundSync
  const backgroundSyncGate = new Promise((resolve) => {
    releaseBackgroundSync = resolve
  })
  const loginResponse = {
    user: { id: 'cloud-user-fast', nickname: 'Old name' },
    token: {
      access_token: 'access-token-value',
      refresh_token: 'refresh-token-value',
      access_expires: '2099-01-01T00:00:00Z',
      refresh_expires: '2099-02-01T00:00:00Z',
    },
  }
  const fetchImpl = async (url) => {
    if (url.endsWith('/exchange')) {
      return jsonResponse({ subject: 'tos-user-fast', email: 'fast@example.test', displayName: '快速用户' })
    }
    if (url.endsWith('/session/token')) return jsonResponse({ code: 0, data: loginResponse })
    if (url.endsWith('/sso/link')) return new Response(null, { status: 204 })
    if (url.endsWith('/avatar/tos-user-fast')) return new Response(null, { status: 404 })
    if (url.endsWith('/user/setting/avatar')) return jsonResponse({ code: 0, data: null })
    await backgroundSyncGate
    return jsonResponse({ code: 0, data: null })
  }

  const session = await Promise.race([
    bridgeWith(fetchImpl).createBrowserSession(TICKET),
    new Promise((_, reject) => setTimeout(() => reject(new Error('browser session was blocked')), 100)),
  ])

  assert.equal(session.user.nickname, '快速用户')
  assert.equal(session.user.avatar, '')
  assert.match(session.user.avatar_updated_at, /^\d{4}-\d{2}-\d{2}T/)
  releaseBackgroundSync()
  await new Promise((resolve) => setImmediate(resolve))
})

test('builds a no-credential-in-plaintext bootstrap that restores Cloudreve local storage', () => {
  const session = {
    user: { id: 'cloud-user-1', nickname: 'User' },
    token: {
      access_token: 'plain-access-secret',
      refresh_token: 'plain-refresh-secret',
      access_expires: '2099-01-01T00:00:00Z',
      refresh_expires: '2099-02-01T00:00:00Z',
    },
  }

  const { body, nonce } = buildCloudreveBootstrapDocument(
    session,
    'fixed-nonce',
    'https://tos.example.test/tos/',
  )

  assert.equal(nonce, 'fixed-nonce')
  assert.match(body, /cloudreve_session/)
  assert.match(body, /\/tos\/cloudreve\/home/)
  assert.match(body, /\/tos\/cloudreve-sso/)
  assert.match(body, /navigator\.serviceWorker\.getRegistrations/)
  assert.match(body, /registration => registration\.unregister\(\)/)
  assert.match(body, new RegExp(TOS_CLOUDREVE_BOOTSTRAP_VERSION_KEY))
  assert.match(body, new RegExp(TOS_PORTAL_URL_KEY))
  assert.match(body, /https:\/\/tos\.example\.test\/tos\//)
  assert.equal(body.includes('plain-access-secret'), false)
  assert.equal(body.includes('plain-refresh-secret'), false)
})

function bridgeWith(fetchImpl, overrides = {}) {
  return new CloudreveSsoBridge({
    identityBaseUrl: 'http://identity.test',
    serviceSecret: SERVICE_SECRET,
    accountSecret: ACCOUNT_SECRET,
    cloudreveBaseUrl: 'http://cloudreve.test',
    fetchImpl,
    ...overrides,
  })
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}
