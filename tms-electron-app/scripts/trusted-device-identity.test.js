const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const {
  PAIRING_START_DOMAIN,
  PAIRING_TOKEN_DOMAIN,
  createDeviceKeyStore,
  createTrustedDeviceIdentityManager,
  resolveDevicePairingVerificationUrl,
} = require('../trusted-device-identity')

const BINDING_A = '11111111-1111-4111-8111-111111111111'
const BINDING_B = '22222222-2222-4222-8222-222222222222'
const DEVICE_A = '33333333-3333-4333-8333-333333333333'
const DEVICE_B = '44444444-4444-4444-8444-444444444444'
const CHALLENGE_A = '55555555-5555-4555-8555-555555555555'
const CHALLENGE_B = '66666666-6666-4666-8666-666666666666'
const PAIRING_ID = '77777777-7777-4777-8777-777777777777'
const USER_A = '88888888-8888-4888-8888-888888888888'
const USER_B = '99999999-9999-4999-8999-999999999999'

test('persists one Ed25519 key only through OS-backed encrypted storage and reloads it', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-device-key-'))
  try {
    const safeStorage = createSafeStorageMock()
    const firstStore = createDeviceKeyStore({ directory, safeStorage })
    const first = firstStore.getOrCreate()
    const signature = firstStore.sign('tos-device-signature-test')
    const publicKey = crypto.createPublicKey({
      key: Buffer.from(first.publicKeySpki, 'base64'),
      format: 'der',
      type: 'spki',
    })
    assert.equal(
      crypto.verify(null, Buffer.from('tos-device-signature-test'), publicKey, Buffer.from(signature, 'base64')),
      true,
    )

    const storedText = fs.readFileSync(path.join(directory, 'device-identity.json'), 'utf8')
    assert.equal(storedText.includes('privateKeyPkcs8'), false)
    assert.equal(storedText.includes('accessToken'), false)
    const stored = JSON.parse(storedText)
    assert.equal(typeof stored.encryptedPrivateKey, 'string')

    const secondStore = createDeviceKeyStore({ directory, safeStorage })
    const second = secondStore.getOrCreate()
    assert.equal(second.installationId, first.installationId)
    assert.equal(second.publicKeySpki, first.publicKeySpki)
    assert.equal(secondStore.sign('same-key-check').length > 32, true)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('fails closed when Electron safeStorage cannot use DPAPI/keychain encryption', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-device-key-unavailable-'))
  try {
    const keyStore = createDeviceKeyStore({
      directory,
      safeStorage: {
        isEncryptionAvailable: () => false,
        encryptString: () => Buffer.alloc(0),
        decryptString: () => '',
      },
    })
    assert.throws(() => keyStore.getOrCreate(), (error) => error.code === 'DEVICE_ENCRYPTION_UNAVAILABLE')
    assert.equal(fs.existsSync(path.join(directory, 'device-identity.json')), false)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('builds the exact Web hash route and replaces any stale pairing query code', () => {
  assert.equal(
    resolveDevicePairingVerificationUrl(
      '/#/settings/devices/pair',
      'ABCD-2345',
      ['https://tos.example.test/tos/desktop-api'],
    ),
    'https://tos.example.test/#/settings/devices/pair?userCode=ABCD-2345',
  )
  assert.equal(
    resolveDevicePairingVerificationUrl(
      '/#/settings/devices/pair?source=helper&userCode=JKLM-6789',
      'ABCD-2345',
      ['https://tos.example.test/tos/desktop-api'],
    ),
    'https://tos.example.test/#/settings/devices/pair?source=helper&userCode=ABCD-2345',
  )
  assert.equal(resolveDevicePairingVerificationUrl(
    'https://other.example.test/#/settings/devices/pair',
    'ABCD-2345',
    ['https://tos.example.test'],
  ), '')
  assert.equal(resolveDevicePairingVerificationUrl(
    '/#/settings/devices/pair',
    'PAIR-AGAIN',
    ['https://tos.example.test'],
  ), '')
})

test('keeps optional binding idle until the user explicitly requests a pairing code', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-device-pairing-optional-'))
  const timers = []
  let pairingCalls = 0
  let recoveryCalls = 0
  try {
    const manager = createTrustedDeviceIdentityManager({
      directory,
      safeStorage: createSafeStorageMock(),
      identityBaseUrl: 'https://tos.example.test/tos/identity-api',
      deviceLabel: 'Optional Helper',
      platform: 'win32',
      appVersion: '1.2.3',
      autoPairing: false,
      setTimeoutImpl: (callback, delay) => {
        const timer = { callback, delay, unref() {} }
        timers.push(timer)
        return timer
      },
      clearTimeoutImpl: () => undefined,
      fetchImpl: async (url) => {
        if (url.endsWith('/api/v1/helper-auth/recovery-challenges')) {
          recoveryCalls += 1
          return jsonResponse({ errorCode: 'HELPER_TOKEN_INVALID' }, 400)
        }
        pairingCalls += 1
        assert.equal(url.endsWith('/api/v1/device-pairings'), true)
        return new Response(JSON.stringify({
          pairingId: PAIRING_ID,
          deviceCode: 'optional-device-code-123456789',
          userCode: 'ABCD-2345',
          verificationUri: '/#/settings/devices/pair',
          expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
          pollIntervalSeconds: 5,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      },
    })

    await manager.start()
    assert.equal(manager.getState(), 'waiting-for-binding')
    assert.equal(pairingCalls, 0)
    assert.equal(recoveryCalls, 1)
    assert.equal(timers.length, 0)

    const pairing = await manager.requestPairing()
    assert.equal(pairing.userCode, 'ABCD-2345')
    assert.equal(manager.getPairingContext().userCode, 'ABCD-2345')
    assert.equal(pairingCalls, 1)
    assert.equal(timers.length, 1)
    manager.stop()
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('recovers and persists an existing server binding when local binding metadata is missing', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-device-binding-recovery-'))
  const safeStorage = createSafeStorageMock()
  const boundAt = '2026-08-29T18:20:45.000Z'
  let recoveryCalls = 0
  let renewalCalls = 0
  let publicKey
  try {
    const firstManager = createTrustedDeviceIdentityManager({
      directory,
      safeStorage,
      identityBaseUrl: 'https://tos.example.test/tos/identity-api',
      deviceLabel: 'Recovered Helper',
      platform: 'win32',
      appVersion: '1.0.0-beta.4.22',
      autoPairing: false,
      fetchImpl: async (url, request) => {
        const body = JSON.parse(request.body)
        if (url.endsWith('/api/v1/helper-auth/recovery-challenges')) {
          recoveryCalls += 1
          publicKey = crypto.createPublicKey({
            key: Buffer.from(body.publicKeySpki, 'base64'),
            format: 'der',
            type: 'spki',
          })
          const nonce = 'binding-recovery-nonce-1234567890'
          return jsonResponse({
            challengeId: CHALLENGE_A,
            nonce,
            signingPayload: `tos-helper-binding-recovery-v1\n${CHALLENGE_A}\n${nonce}\n${body.installationId}\n1.0.0-beta.4.22`,
            expiresAt: new Date(Date.now() + 120_000).toISOString(),
          }, 201)
        }
        assert.equal(url.endsWith('/api/v1/helper-auth/recovery-tokens'), true)
        assert.equal(
          crypto.verify(
            null,
            Buffer.from(`tos-helper-binding-recovery-v1\n${CHALLENGE_A}\nbinding-recovery-nonce-1234567890\n${JSON.parse(fs.readFileSync(path.join(directory, 'device-identity.json'), 'utf8')).installationId}\n1.0.0-beta.4.22`),
            publicKey,
            Buffer.from(body.signature, 'base64'),
          ),
          true,
        )
        return jsonResponse({
          accessToken: 'recovered-helper-token-value-1234567890',
          tokenType: 'Helper',
          expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
          bindingId: BINDING_A,
          deviceId: DEVICE_A,
          userId: USER_A,
          boundAt,
          scopes: ['run.monitor.helper.poll', 'run.monitor.evidence.submit'],
        }, 201)
      },
    })

    await firstManager.start()
    assert.equal(firstManager.getState(), 'authorized')
    assert.deepEqual(firstManager.getDeviceContext(), {
      installationId: JSON.parse(fs.readFileSync(path.join(directory, 'device-identity.json'), 'utf8')).installationId,
      bindingId: BINDING_A,
      deviceId: DEVICE_A,
      userId: USER_A,
      bindingIssuedAt: boundAt,
    })
    assert.match(await firstManager.getHelperAuthorizationHeader(), /^Helper recovered-helper-token-value-/)
    const persisted = fs.readFileSync(path.join(directory, 'device-identity.json'), 'utf8')
    assert.equal(persisted.includes('recovered-helper-token-value'), false)
    assert.equal(JSON.parse(persisted).activeBindingId, BINDING_A)
    firstManager.stop()

    const secondManager = createTrustedDeviceIdentityManager({
      directory,
      safeStorage,
      identityBaseUrl: 'https://tos.example.test/tos/identity-api',
      appVersion: '1.0.0-beta.4.22',
      autoPairing: false,
      fetchImpl: async (url, request) => {
        const body = JSON.parse(request.body)
        if (url.endsWith('/api/v1/helper-auth/challenges')) {
          renewalCalls += 1
          return jsonResponse({
            challengeId: CHALLENGE_B,
            nonce: 'normal-renewal-nonce-1234567890',
            signingPayload: `tos-helper-token-v2\n${CHALLENGE_B}\nnormal-renewal-nonce-1234567890\n1.0.0-beta.4.22`,
            expiresAt: new Date(Date.now() + 120_000).toISOString(),
          }, 201)
        }
        assert.equal(url.endsWith('/api/v1/helper-auth/tokens'), true)
        assert.equal(typeof body.signature, 'string')
        return jsonResponse({
          accessToken: 'renewed-helper-token-value-1234567890',
          tokenType: 'Helper',
          expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
          bindingId: BINDING_A,
          deviceId: DEVICE_A,
          scopes: ['run.monitor.helper.poll', 'run.monitor.evidence.submit'],
        }, 201)
      },
    })

    await secondManager.start()
    assert.equal(secondManager.getState(), 'authorized')
    assert.equal(recoveryCalls, 1)
    assert.equal(renewalCalls, 1)
    secondManager.stop()
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('clears a revoked server binding after the challenge endpoint returns HELPER_TOKEN_INVALID', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-device-revoked-binding-'))
  try {
    const safeStorage = createSafeStorageMock()
    const keyStore = createDeviceKeyStore({ directory, safeStorage })
    keyStore.getOrCreate()
    keyStore.upsertBinding({
      bindingId: BINDING_A,
      deviceId: DEVICE_A,
      userId: USER_A,
    }, true)
    const manager = createTrustedDeviceIdentityManager({
      directory,
      safeStorage,
      identityBaseUrl: 'https://tos.example.test/tos/identity-api',
      deviceLabel: 'Revoked Helper',
      platform: 'win32',
      appVersion: '1.0.0-beta.4.21',
      autoPairing: false,
      fetchImpl: async (url) => {
        assert.equal(url.endsWith('/api/v1/helper-auth/challenges'), true)
        return jsonResponse({
          errorCode: 'HELPER_TOKEN_INVALID',
          detail: 'Helper device proof is invalid or the binding was revoked.',
        }, 400)
      },
    })

    await manager.start()

    assert.equal(manager.getState(), 'waiting-for-binding')
    assert.equal(manager.getDeviceContext().bindingId, '')
    assert.equal(await manager.getHelperAuthorizationHeader(), '')
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('completes Web-first pairing with self-signed proofs and never persists pairing or Helper secrets', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-device-pairing-'))
  const bindingIssuedAt = '2026-08-30T01:02:03.000Z'
  const timers = []
  const pairingSignals = []
  let publicKey
  try {
    const manager = createTrustedDeviceIdentityManager({
      directory,
      safeStorage: createSafeStorageMock(),
      identityBaseUrl: 'https://tos.example.test/tos/identity-api',
      deviceLabel: 'QA Helper',
      platform: 'win32',
      appVersion: '1.2.3',
      setTimeoutImpl: (callback, delay) => {
        const timer = { callback, delay, unref() {} }
        timers.push(timer)
        return timer
      },
      clearTimeoutImpl: () => undefined,
      onPairingRequired: (signal) => pairingSignals.push(signal),
      fetchImpl: async (url, request) => {
        const body = JSON.parse(request.body)
        if (url.endsWith('/api/v1/device-pairings')) {
          publicKey = crypto.createPublicKey({ key: Buffer.from(body.publicKeySpki, 'base64'), format: 'der', type: 'spki' })
          assert.equal(
            crypto.verify(
              null,
              Buffer.from(`${PAIRING_START_DOMAIN}\n${body.proofNonce}`),
              publicKey,
              Buffer.from(body.proofSignature, 'base64'),
            ),
            true,
          )
          return jsonResponse({
            pairingId: PAIRING_ID,
            deviceCode: 'device-code-secret-123456',
            userCode: 'ABCD-EFGH',
            verificationUri: '/#/settings/devices/pair',
            expiresAt: futureTimestamp(10),
            pollIntervalSeconds: 2,
          })
        }
        assert.equal(url.endsWith('/api/v1/device-pairings/token'), true)
        assert.equal(
          crypto.verify(
            null,
            Buffer.from(`${PAIRING_TOKEN_DOMAIN}\n${body.deviceCode}\n${body.nonce}`),
            publicKey,
            Buffer.from(body.signature, 'base64'),
          ),
          true,
        )
        return jsonResponse({
          status: 'AUTHORIZED',
          accessToken: 'paired-helper-token-secret-123456',
          tokenType: 'Helper',
          expiresAt: futureTimestamp(15),
          bindingId: BINDING_A,
          deviceId: DEVICE_A,
          userId: USER_A,
          boundAt: bindingIssuedAt,
          scopes: ['run.monitor.helper.poll', 'run.monitor.evidence.submit'],
        })
      },
    })
    await manager.start()
    assert.equal(pairingSignals.length, 1)
    assert.equal(pairingSignals[0].userCode, 'ABCD-EFGH')
    await manager.completePairing()
    assert.equal(manager.getState(), 'authorized')
    assert.equal(await manager.getHelperAuthorizationHeader(), 'Helper paired-helper-token-secret-123456')
    assert.deepEqual(manager.getDeviceContext(), {
      installationId: manager.getDeviceContext().installationId,
      bindingId: BINDING_A,
      deviceId: DEVICE_A,
      userId: USER_A,
      bindingIssuedAt,
    })
    const storedText = fs.readFileSync(path.join(directory, 'device-identity.json'), 'utf8')
    assert.equal(storedText.includes('paired-helper-token-secret'), false)
    assert.equal(storedText.includes('device-code-secret'), false)
    assert.equal(storedText.includes('ABCD-EFGH'), false)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('deduplicates concurrent Helper token refresh and returns a revoked binding to Web pairing', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-device-refresh-'))
  try {
    const safeStorage = createSafeStorageMock()
    const keyStore = createDeviceKeyStore({ directory, safeStorage })
    const record = keyStore.getOrCreate()
    const publicKey = crypto.createPublicKey({
      key: Buffer.from(record.publicKeySpki, 'base64'),
      format: 'der',
      type: 'spki',
    })
    keyStore.upsertBinding({ bindingId: BINDING_A, deviceId: DEVICE_A, userId: USER_A, boundAt: new Date().toISOString() }, true)

    let releaseChallenge
    const challengeGate = new Promise((resolve) => { releaseChallenge = resolve })
    let challengeCalls = 0
    let tokenCalls = 0
    let pairingCalls = 0
    const challengeBodies = []
    const manager = createTrustedDeviceIdentityManager({
      directory,
      safeStorage,
      identityBaseUrl: 'https://tos.example.test/tos/identity-api',
      deviceLabel: 'QA Helper',
      platform: 'win32',
      appVersion: '1.0.0-beta.4.21',
      fetchImpl: async (url, request) => {
        if (url.endsWith('/api/v1/device-pairings')) {
          pairingCalls += 1
          return jsonResponse({
            pairingId: PAIRING_ID,
            deviceCode: 'replacement-device-code-123456',
            userCode: 'JKLM-6789',
            verificationUri: '/#/settings/devices/pair',
            expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
            pollIntervalSeconds: 5,
          })
        }
        if (url.endsWith('/api/v1/helper-auth/challenges')) {
          challengeCalls += 1
          challengeBodies.push(JSON.parse(request.body))
          await challengeGate
          return jsonResponse(signingChallenge(
            CHALLENGE_A,
            `tos-helper-token-v2\n${CHALLENGE_A}\nnonce\n1.0.0-beta.4.21`,
          ))
        }
        tokenCalls += 1
        const body = JSON.parse(request.body)
        assert.equal(
          crypto.verify(
            null,
            Buffer.from(`tos-helper-token-v2\n${CHALLENGE_A}\nnonce\n1.0.0-beta.4.21`),
            publicKey,
            Buffer.from(body.signature, 'base64'),
          ),
          true,
        )
        return jsonResponse(helperToken('deduped-helper-token-12345678', BINDING_A, DEVICE_A))
      },
    })
    const starting = manager.start()
    await waitFor(() => challengeCalls === 1)
    const headers = Promise.all([
      manager.getHelperAuthorizationHeader(),
      manager.getHelperAuthorizationHeader(),
      manager.getHelperAuthorizationHeader(),
    ])
    releaseChallenge()
    await starting
    assert.deepEqual(await headers, Array(3).fill('Helper deduped-helper-token-12345678'))
    assert.equal(challengeCalls, 1)
    assert.equal(tokenCalls, 1)
    assert.deepEqual(challengeBodies[0], {
      bindingId: BINDING_A,
      appVersion: '1.0.0-beta.4.21',
    })

    await manager.handleHelperUnauthorized(401)
    assert.equal(await manager.getHelperAuthorizationHeader(), 'Helper deduped-helper-token-12345678')
    assert.equal(challengeCalls, 2)
    assert.equal(tokenCalls, 2)
    assert.deepEqual(challengeBodies[1], {
      bindingId: BINDING_A,
      appVersion: '1.0.0-beta.4.21',
    })

    await manager.handleHelperUnauthorized(403)
    assert.equal(await manager.getHelperAuthorizationHeader(), '')
    assert.equal(manager.getState(), 'pairing')
    assert.equal(pairingCalls, 1)
    assert.equal(manager.getDeviceContext().bindingId, '')
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('an authenticated Web session can complete the compatible challenge enrollment without exposing its bearer', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-device-enroll-'))
  const timers = []
  let publicKey
  try {
    const manager = createTrustedDeviceIdentityManager({
      directory,
      safeStorage: createSafeStorageMock(),
      identityBaseUrl: 'https://tos.example.test/tos/identity-api',
      deviceLabel: 'QA Helper',
      platform: 'win32',
      appVersion: '1.2.3',
      getAuthenticatedAuthorizationHeader: () => 'Bearer authenticated-main-session',
      setTimeoutImpl: (callback) => {
        const timer = { callback, unref() {} }
        timers.push(timer)
        return timer
      },
      clearTimeoutImpl: () => undefined,
      fetchImpl: async (url, request) => {
        const body = JSON.parse(request.body)
        if (url.endsWith('/api/v1/device-pairings')) {
          publicKey = crypto.createPublicKey({ key: Buffer.from(body.publicKeySpki, 'base64'), format: 'der', type: 'spki' })
          return jsonResponse({
            pairingId: PAIRING_ID,
            deviceCode: 'pending-device-code-123456',
            userCode: 'ABCD-EFGH',
            verificationUri: '/#/settings/devices/pair',
            expiresAt: futureTimestamp(10),
            pollIntervalSeconds: 5,
          })
        }
        if (url.endsWith('/api/v1/devices/enrollment-challenges')) {
          assert.equal(request.headers.Authorization, 'Bearer authenticated-main-session')
          return jsonResponse(signingChallenge(
            CHALLENGE_A,
            `tos-device-enroll-v1\n${CHALLENGE_A}\nenroll-nonce`,
          ))
        }
        if (url.endsWith('/api/v1/devices/enroll')) {
          assert.equal(request.headers.Authorization, 'Bearer authenticated-main-session')
          assert.equal(
            crypto.verify(
              null,
              Buffer.from(`tos-device-enroll-v1\n${CHALLENGE_A}\nenroll-nonce`),
              publicKey,
              Buffer.from(body.signature, 'base64'),
            ),
            true,
          )
          return jsonResponse({
            bindingId: BINDING_A,
            deviceId: DEVICE_A,
            boundAt: new Date().toISOString(),
          })
        }
        if (url.endsWith('/api/v1/helper-auth/challenges')) {
          return jsonResponse(signingChallenge(
            CHALLENGE_B,
            `tos-helper-token-v1\n${CHALLENGE_B}\nhelper-nonce`,
          ))
        }
        assert.equal(url.endsWith('/api/v1/helper-auth/tokens'), true)
        assert.equal(
          crypto.verify(
            null,
            Buffer.from(`tos-helper-token-v1\n${CHALLENGE_B}\nhelper-nonce`),
            publicKey,
            Buffer.from(body.signature, 'base64'),
          ),
          true,
        )
        return jsonResponse(helperToken('enrolled-helper-token-123456789', BINDING_A, DEVICE_A))
      },
    })
    await manager.start()
    await manager.notifyAuthenticatedSession({ user: { id: USER_A } })
    assert.equal(await manager.getHelperAuthorizationHeader(), 'Helper enrolled-helper-token-123456789')
    assert.equal(manager.getDeviceContext().bindingId, BINDING_A)
    assert.equal(
      fs.readFileSync(path.join(directory, 'device-identity.json'), 'utf8').includes('authenticated-main-session'),
      false,
    )
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('reports only bounded error metadata when the identity service response contains secrets', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-device-redaction-'))
  const errors = []
  try {
    const manager = createTrustedDeviceIdentityManager({
      directory,
      safeStorage: createSafeStorageMock(),
      identityBaseUrl: 'https://tos.example.test/tos/identity-api',
      deviceLabel: 'QA Helper',
      platform: 'win32',
      setTimeoutImpl: () => ({ unref() {} }),
      clearTimeoutImpl: () => undefined,
      onError: (error) => errors.push(error),
      fetchImpl: async () => jsonResponse({
        errorCode: 'PAIRING_TEMPORARILY_UNAVAILABLE',
        detail: 'Bearer must-never-appear-in-diagnostics',
      }, 503),
    })
    await manager.start()
    assert.deepEqual(errors, [{ code: 'PAIRING_TEMPORARILY_UNAVAILABLE', status: 503 }])
    assert.equal(JSON.stringify(errors).includes('must-never-appear'), false)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('switching signed-in users clears the previous Helper token and activates only the new binding', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-device-switch-'))
  try {
    const safeStorage = createSafeStorageMock()
    const keyStore = createDeviceKeyStore({ directory, safeStorage })
    keyStore.getOrCreate()
    keyStore.upsertBinding({ bindingId: BINDING_A, deviceId: DEVICE_A, userId: USER_A, boundAt: new Date().toISOString() }, true)
    keyStore.upsertBinding({ bindingId: BINDING_B, deviceId: DEVICE_B, userId: USER_B, boundAt: new Date().toISOString() }, false)
    const requestedBindings = []
    let helperTokenNumber = 0
    const manager = createTrustedDeviceIdentityManager({
      directory,
      safeStorage,
      identityBaseUrl: 'https://tos.example.test/tos/identity-api',
      deviceLabel: 'QA Helper',
      platform: 'win32',
      fetchImpl: async (url, request) => {
        const body = JSON.parse(request.body)
        if (url.endsWith('/api/v1/helper-auth/challenges')) {
          assert.equal(Object.hasOwn(body, 'appVersion'), false)
          requestedBindings.push(body.bindingId)
          return jsonResponse(signingChallenge(
            body.bindingId === BINDING_A ? CHALLENGE_A : CHALLENGE_B,
            `tos-helper-token-v1\n${body.bindingId}\nnonce`,
          ))
        }
        helperTokenNumber += 1
        const bindingId = requestedBindings.at(-1)
        return jsonResponse(helperToken(
          `switched-helper-token-${helperTokenNumber}-123456789`,
          bindingId,
          bindingId === BINDING_A ? DEVICE_A : DEVICE_B,
        ))
      },
    })
    await manager.start()
    assert.equal(await manager.getHelperAuthorizationHeader(), 'Helper switched-helper-token-1-123456789')
    await manager.notifyAuthenticatedSession({ user: { id: USER_B } })
    assert.equal(await manager.getHelperAuthorizationHeader(), 'Helper switched-helper-token-2-123456789')
    assert.deepEqual(requestedBindings, [BINDING_A, BINDING_B])
    assert.equal(manager.getDeviceContext().bindingId, BINDING_B)

    manager.notifySessionCleared()
    assert.equal(manager.getState(), 'bound')
    assert.equal((await manager.getHelperAuthorizationHeader()).startsWith('Helper switched-helper-token-3-'), true)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('an anonymously paired token cannot be reused while an authenticated user is being bound', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-device-anonymous-switch-'))
  try {
    const safeStorage = createSafeStorageMock()
    const keyStore = createDeviceKeyStore({ directory, safeStorage })
    keyStore.getOrCreate()
    keyStore.upsertBinding({
      bindingId: BINDING_A,
      deviceId: DEVICE_A,
      userId: '',
      boundAt: new Date().toISOString(),
    }, true)

    let helperBinding = BINDING_A
    let releaseEnrollment
    let enrollmentStarted = false
    const enrollmentGate = new Promise((resolve) => { releaseEnrollment = resolve })
    const manager = createTrustedDeviceIdentityManager({
      directory,
      safeStorage,
      identityBaseUrl: 'https://tos.example.test/tos/identity-api',
      deviceLabel: 'QA Helper',
      platform: 'win32',
      getAuthenticatedAuthorizationHeader: () => 'Bearer authenticated-main-session-123456',
      fetchImpl: async (url, request) => {
        const body = JSON.parse(request.body)
        if (url.endsWith('/api/v1/devices/enrollment-challenges')) {
          enrollmentStarted = true
          await enrollmentGate
          return jsonResponse(signingChallenge(CHALLENGE_B, `tos-device-enroll-v1\n${CHALLENGE_B}\nnonce`))
        }
        if (url.endsWith('/api/v1/devices/enroll')) {
          return jsonResponse({ bindingId: BINDING_B, deviceId: DEVICE_B, boundAt: new Date().toISOString() })
        }
        if (url.endsWith('/api/v1/helper-auth/challenges')) {
          helperBinding = body.bindingId
          const challengeId = helperBinding === BINDING_A ? CHALLENGE_A : CHALLENGE_B
          return jsonResponse(signingChallenge(challengeId, `tos-helper-token-v1\n${challengeId}\nnonce`))
        }
        return jsonResponse(helperToken(
          helperBinding === BINDING_A ? 'anonymous-helper-token-123456789' : 'authenticated-helper-token-123456',
          helperBinding,
          helperBinding === BINDING_A ? DEVICE_A : DEVICE_B,
        ))
      },
    })

    await manager.start()
    assert.equal(await manager.getHelperAuthorizationHeader(), 'Helper anonymous-helper-token-123456789')
    const binding = manager.notifyAuthenticatedSession({ user: { id: USER_A } })
    await waitFor(() => enrollmentStarted)
    assert.equal(await manager.getHelperAuthorizationHeader(), '')
    releaseEnrollment()
    await binding
    assert.equal(await manager.getHelperAuthorizationHeader(), 'Helper authenticated-helper-token-123456')
    assert.equal(manager.getDeviceContext().bindingId, BINDING_B)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('an in-flight token refresh for user A is discarded when user B becomes active', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-device-switch-race-'))
  try {
    const safeStorage = createSafeStorageMock()
    const keyStore = createDeviceKeyStore({ directory, safeStorage })
    keyStore.getOrCreate()
    keyStore.upsertBinding({ bindingId: BINDING_A, deviceId: DEVICE_A, userId: USER_A, boundAt: new Date().toISOString() }, true)
    keyStore.upsertBinding({ bindingId: BINDING_B, deviceId: DEVICE_B, userId: USER_B, boundAt: new Date().toISOString() }, false)
    let releaseUserA
    const userAGate = new Promise((resolve) => { releaseUserA = resolve })
    const challengeBindings = []
    const tokenBindings = []
    const manager = createTrustedDeviceIdentityManager({
      directory,
      safeStorage,
      identityBaseUrl: 'https://tos.example.test/tos/identity-api',
      deviceLabel: 'QA Helper',
      platform: 'win32',
      fetchImpl: async (url, request) => {
        const body = JSON.parse(request.body)
        if (url.endsWith('/api/v1/helper-auth/challenges')) {
          challengeBindings.push(body.bindingId)
          if (body.bindingId === BINDING_A) await userAGate
          return jsonResponse(signingChallenge(
            body.bindingId === BINDING_A ? CHALLENGE_A : CHALLENGE_B,
            `tos-helper-token-v1\n${body.bindingId}\nrace-nonce`,
          ))
        }
        const bindingId = manager.getDeviceContext().bindingId
        tokenBindings.push(bindingId)
        return jsonResponse(helperToken('race-helper-token-user-b-123456', bindingId, DEVICE_B))
      },
    })

    const starting = manager.start()
    await waitFor(() => challengeBindings.length === 1)
    const switching = manager.notifyAuthenticatedSession({ user: { id: USER_B } })
    releaseUserA()
    await Promise.all([starting, switching])
    assert.deepEqual(challengeBindings, [BINDING_A, BINDING_B])
    assert.deepEqual(tokenBindings, [BINDING_B])
    assert.equal(await manager.getHelperAuthorizationHeader(), 'Helper race-helper-token-user-b-123456')
    assert.equal(manager.getDeviceContext().bindingId, BINDING_B)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

function createSafeStorageMock() {
  const mask = 0x5a
  return {
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from(value, 'utf8').map((byte) => byte ^ mask),
    decryptString: (value) => Buffer.from(value).map((byte) => byte ^ mask).toString('utf8'),
  }
}

function signingChallenge(challengeId, signingPayload) {
  return {
    challengeId,
    nonce: crypto.randomBytes(24).toString('base64url'),
    signingPayload,
    expiresAt: futureTimestamp(5),
  }
}

function helperToken(accessToken, bindingId, deviceId) {
  return {
    accessToken,
    tokenType: 'Helper',
    expiresAt: futureTimestamp(15),
    bindingId,
    deviceId,
    scopes: ['run.monitor.helper.poll', 'run.monitor.evidence.submit'],
  }
}

function futureTimestamp(minutes) {
  return new Date(Date.now() + minutes * 60_000).toISOString()
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

async function waitFor(predicate) {
  for (let index = 0; index < 100; index += 1) {
    if (predicate()) return
    await new Promise((resolve) => setImmediate(resolve))
  }
  throw new Error('condition_not_reached')
}
