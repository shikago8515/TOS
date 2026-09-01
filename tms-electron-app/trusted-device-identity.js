const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const DEVICE_IDENTITY_API = Object.freeze({
  pairingStart: '/api/v1/device-pairings',
  pairingToken: '/api/v1/device-pairings/token',
  enrollmentChallenge: '/api/v1/devices/enrollment-challenges',
  enroll: '/api/v1/devices/enroll',
  helperChallenge: '/api/v1/helper-auth/challenges',
  helperToken: '/api/v1/helper-auth/tokens',
  helperRecoveryChallenge: '/api/v1/helper-auth/recovery-challenges',
  helperRecoveryToken: '/api/v1/helper-auth/recovery-tokens',
})

const KEY_RECORD_VERSION = 1
const TOKEN_REFRESH_SKEW_MS = 60_000
const DEFAULT_REQUEST_TIMEOUT_MS = 20_000
const MAX_IDENTITY_RESPONSE_BYTES = 64 * 1024
const PAIRING_START_DOMAIN = 'tos-device-pairing-start-v1'
const PAIRING_TOKEN_DOMAIN = 'tos-device-pairing-token-v1'
const DEVICE_USER_CODE_PATTERN = /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/

class TrustedDeviceIdentityError extends Error {
  constructor(code, message, options = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'TrustedDeviceIdentityError'
    this.code = code
    this.status = Number(options.status) || 0
  }
}

function createTrustedDeviceIdentityManager(options) {
  if (!options || typeof options !== 'object') throw new TypeError('options are required')
  const now = typeof options.now === 'function' ? options.now : Date.now
  const setTimeoutImpl = options.setTimeoutImpl || setTimeout
  const clearTimeoutImpl = options.clearTimeoutImpl || clearTimeout
  const autoPairing = options.autoPairing !== false
  const keyStore = createDeviceKeyStore({
    directory: options.directory,
    safeStorage: options.safeStorage,
    fsImpl: options.fsImpl,
  })
  const api = createTrustedDeviceApi({
    baseUrl: options.identityBaseUrl,
    fetchImpl: options.fetchImpl,
    timeoutMs: options.requestTimeoutMs,
  })

  let stopped = true
  let activeUser = null
  let helperToken = null
  let pairing = null
  let pairingTimer = null
  let refreshPromise = null
  let bindingPromise = null
  let pairingPromise = null
  let recoveryPromise = null
  let recoveryRetryAt = 0
  let state = 'stopped'
  let subjectGeneration = 0

  return {
    start,
    stop,
    notifyAuthenticatedSession,
    notifySessionCleared,
    requestPairing,
    completePairing,
    getHelperAuthorizationHeader,
    getDeviceContext,
    getPairingContext,
    handleHelperUnauthorized,
    getState: () => state,
  }

  async function start() {
    if (!stopped) return
    stopped = false
    setState('starting')
    try {
      const record = keyStore.getOrCreate()
      if (record.activeBindingId) {
        setState('bound')
        await refreshHelperToken().catch(() => undefined)
      } else if (autoPairing) {
        await ensurePairing()
      } else {
        const recovered = await recoverExistingBinding(true)
        if (!recovered) setState('waiting-for-binding')
      }
    } catch (error) {
      setState(error?.code === 'DEVICE_ENCRYPTION_UNAVAILABLE' ? 'encryption-unavailable' : 'unavailable')
      options.onError?.(publicError(error))
    }
  }

  function stop() {
    stopped = true
    subjectGeneration += 1
    clearPairingTimer()
    helperToken = null
    refreshPromise = null
    bindingPromise = null
    pairingPromise = null
    recoveryPromise = null
    recoveryRetryAt = 0
    pairing = null
    activeUser = null
    setState('stopped')
  }

  async function notifyAuthenticatedSession(context) {
    const user = normalizeAuthenticatedUser(context)
    if (!user) return
    subjectGeneration += 1
    activeUser = user
    pairing = null
    clearPairingTimer()
    // Never let a token minted for an anonymous/previous binding cross an
    // authenticated-user boundary. It may be renewed only after this user is
    // matched to a locally recorded binding or completes enrollment.
    helperToken = null
    if (state === 'revoked') setState('waiting-for-binding')
    if (stopped) return

    const existing = keyStore.findBindingForUser(user.userId)
    if (existing) {
      keyStore.activateBinding(existing.bindingId)
      helperToken = null
      setState('bound')
      let token = await refreshHelperToken().catch((error) => {
        options.onError?.(publicError(error))
        return null
      })
      if (!token && activeUser?.userId === user.userId) {
        token = await refreshHelperToken().catch((error) => {
          options.onError?.(publicError(error))
          return null
        })
      }
      return
    }
    let binding = await bindAuthenticatedUser(user).catch((error) => {
      options.onError?.(publicError(error))
      return null
    })
    if (!binding && activeUser?.userId === user.userId) {
      binding = await bindAuthenticatedUser(user).catch((error) => {
        options.onError?.(publicError(error))
        return null
      })
    }
  }

  function notifySessionCleared() {
    subjectGeneration += 1
    activeUser = null
    helperToken = null
    if (!stopped && keyStore.getOrCreate().activeBindingId) setState('bound')
  }

  async function requestPairing() {
    if (stopped) {
      throw new TrustedDeviceIdentityError('DEVICE_IDENTITY_STOPPED', 'The trusted-device manager is not running.')
    }
    await ensurePairing()
    return getPairingContext()
  }

  async function completePairing() {
    if (stopped) {
      throw new TrustedDeviceIdentityError('DEVICE_IDENTITY_STOPPED', 'The trusted-device manager is not running.')
    }
    if (!pairing) return getDeviceContext()
    await pollPairing()
    return getDeviceContext()
  }

  async function getHelperAuthorizationHeader() {
    if (stopped) return ''
    if (activeUser && !keyStore.findBindingForUser(activeUser.userId)) return ''
    if (isUsableToken(helperToken, now())) return `Helper ${helperToken.accessToken}`
    try {
      const token = await refreshHelperToken()
      return token ? `Helper ${token.accessToken}` : ''
    } catch (error) {
      if (isBindingRevokedError(error)) {
        keyStore.deactivateBinding()
        helperToken = null
        setState('waiting-for-binding')
      }
      return ''
    }
  }

  function getDeviceContext() {
    const record = keyStore.getOrCreate()
    const binding = record.bindings.find((item) => item.bindingId === record.activeBindingId)
    return {
      installationId: record.installationId,
      bindingId: binding?.bindingId || '',
      deviceId: binding?.deviceId || '',
      userId: binding?.userId || '',
      // This is public binding metadata, not a credential. Evidence collection
      // uses it as the lower time boundary for the currently active binding.
      bindingIssuedAt: binding?.boundAt || '',
    }
  }

  function getPairingContext() {
    if (!pairing) return null
    return {
      verificationUri: pairing.verificationUri,
      userCode: pairing.userCode,
      expiresAt: pairing.expiresAt,
    }
  }

  async function handleHelperUnauthorized(status) {
    subjectGeneration += 1
    helperToken = null
    if (Number(status) === 403) {
      keyStore.deactivateBinding()
      setState('waiting-for-binding')
      if (autoPairing) {
        await ensurePairing().catch((error) => options.onError?.(publicError(error)))
      }
      return
    }
    if (!stopped) await refreshHelperToken().catch(() => undefined)
  }

  async function bindAuthenticatedUser(user) {
    if (bindingPromise) return bindingPromise
    bindingPromise = (async () => {
      const generation = subjectGeneration
      setState('binding')
      const record = keyStore.getOrCreate()
      const authorization = String(options.getAuthenticatedAuthorizationHeader?.() || '')
      if (!/^Bearer [A-Za-z0-9_-]{8,512}$/.test(authorization)) {
        throw new TrustedDeviceIdentityError('DEVICE_USER_SESSION_REQUIRED', 'A signed-in user is required to bind this device.')
      }
      const challenge = await api.post(DEVICE_IDENTITY_API.enrollmentChallenge, {
        publicKeySpki: record.publicKeySpki,
        deviceLabel: boundedString(options.deviceLabel, 96, 'TOS Helper'),
        platform: boundedString(options.platform, 32, process.platform),
        appVersion: optionalBoundedString(options.appVersion, 32),
        installationId: record.installationId,
      }, authorization)
      if (stopped || generation !== subjectGeneration || activeUser?.userId !== user.userId) return null
      const proof = requireSigningChallenge(challenge)
      const enrolled = await api.post(DEVICE_IDENTITY_API.enroll, {
        challengeId: proof.challengeId,
        nonce: proof.nonce,
        signature: keyStore.sign(proof.signingPayload),
      }, authorization)
      if (stopped || generation !== subjectGeneration || activeUser?.userId !== user.userId) return null
      const binding = normalizeBinding(enrolled, user.userId)
      keyStore.upsertBinding(binding, true)
      helperToken = null
      pairing = null
      clearPairingTimer()
      setState('bound')
      await refreshHelperToken()
      return binding
    })().finally(() => { bindingPromise = null })
    return bindingPromise
  }

  async function refreshHelperToken() {
    if (isUsableToken(helperToken, now())) return helperToken
    if (refreshPromise) return refreshPromise
    refreshPromise = (async () => {
      const record = keyStore.getOrCreate()
      const binding = record.bindings.find((item) => item.bindingId === record.activeBindingId)
      if (!binding) {
        if (autoPairing) {
          await ensurePairing()
        } else {
          const recovered = await recoverExistingBinding()
          if (recovered) return helperToken
          setState('waiting-for-binding')
        }
        return null
      }
      const generation = subjectGeneration
      const challenge = await api.post(DEVICE_IDENTITY_API.helperChallenge, {
        bindingId: binding.bindingId,
        appVersion: optionalBoundedString(options.appVersion, 32),
      })
      if (stopped || generation !== subjectGeneration || !isActiveBinding(binding.bindingId)) return null
      const proof = requireSigningChallenge(challenge)
      const payload = await api.post(DEVICE_IDENTITY_API.helperToken, {
        challengeId: proof.challengeId,
        nonce: proof.nonce,
        signature: keyStore.sign(proof.signingPayload),
      })
      if (stopped || generation !== subjectGeneration || !isActiveBinding(binding.bindingId)) return null
      helperToken = normalizeHelperToken(payload, binding, now())
      if (!binding.userId && helperToken.userId) {
        keyStore.upsertBinding({ ...binding, userId: helperToken.userId }, true)
      }
      setState('authorized')
      options.onTokenAvailable?.()
      return helperToken
    })().catch((error) => {
      if (isBindingRevokedError(error)) {
        keyStore.deactivateBinding()
        helperToken = null
        setState('waiting-for-binding')
      }
      throw error
    }).finally(() => { refreshPromise = null })
    return refreshPromise
  }

  async function recoverExistingBinding(force = false) {
    if (stopped || activeUser || pairing) return null
    if (!force && now() < recoveryRetryAt) return null
    if (recoveryPromise) return recoveryPromise
    recoveryRetryAt = now() + 30_000
    recoveryPromise = (async () => {
      const generation = subjectGeneration
      const record = keyStore.getOrCreate()
      setState('recovering-binding')
      const challenge = await api.post(DEVICE_IDENTITY_API.helperRecoveryChallenge, {
        publicKeySpki: record.publicKeySpki,
        installationId: record.installationId,
        appVersion: optionalBoundedString(options.appVersion, 32),
      })
      if (stopped || generation !== subjectGeneration || activeUser) return null
      const proof = requireSigningChallenge(challenge)
      const payload = await api.post(DEVICE_IDENTITY_API.helperRecoveryToken, {
        challengeId: proof.challengeId,
        nonce: proof.nonce,
        signature: keyStore.sign(proof.signingPayload),
      })
      if (stopped || generation !== subjectGeneration || activeUser) return null
      const binding = normalizeBinding(payload, payload?.userId)
      keyStore.upsertBinding(binding, true)
      helperToken = normalizeHelperToken(payload, binding, now())
      recoveryRetryAt = 0
      setState('authorized')
      options.onTokenAvailable?.()
      return binding
    })().catch((error) => {
      if (isRecoveryUnavailableError(error)) {
        setState('waiting-for-binding')
        return null
      }
      throw error
    }).finally(() => { recoveryPromise = null })
    return recoveryPromise
  }

  async function ensurePairing() {
    if (stopped || pairing) return getPairingContext()
    if (pairingPromise) return pairingPromise
    pairingPromise = (async () => {
      const generation = subjectGeneration
      const record = keyStore.getOrCreate()
      const proofNonce = crypto.randomBytes(24).toString('base64')
      const proofPayload = `${PAIRING_START_DOMAIN}\n${proofNonce}`
      const response = await api.post(DEVICE_IDENTITY_API.pairingStart, {
        publicKeySpki: record.publicKeySpki,
        proofNonce,
        proofSignature: keyStore.sign(proofPayload),
        deviceLabel: boundedString(options.deviceLabel, 96, 'TOS Helper'),
        platform: boundedString(options.platform, 32, process.platform),
        appVersion: optionalBoundedString(options.appVersion, 32),
        installationId: record.installationId,
      })
      if (stopped || generation !== subjectGeneration || activeUser) return
      pairing = normalizePairing(response, now())
      setState('pairing')
      options.onPairingRequired?.({
        verificationUri: pairing.verificationUri,
        userCode: pairing.userCode,
        expiresAt: pairing.expiresAt,
      })
      schedulePairingPoll(pairing.pollIntervalSeconds * 1000)
      return getPairingContext()
    })().catch((error) => {
      setState('waiting-for-pairing')
      if (autoPairing) schedulePairingPoll(30_000, ensurePairing)
      throw error
    }).finally(() => { pairingPromise = null })
    return pairingPromise
  }

  function schedulePairingPoll(delayMs, callback = pollPairing) {
    clearPairingTimer()
    if (stopped) return
    pairingTimer = setTimeoutImpl(() => {
      pairingTimer = null
      void callback().catch((error) => options.onError?.(publicError(error)))
    }, Math.max(1000, Math.min(30_000, Number(delayMs) || 5000)))
    pairingTimer?.unref?.()
  }

  async function pollPairing() {
    if (stopped || !pairing) return
    const pairingAttempt = pairing
    if (Date.parse(pairingAttempt.expiresAt) <= now()) {
      pairing = null
      setState('pairing-expired')
      if (autoPairing) await ensurePairing()
      return
    }
    const nonce = crypto.randomBytes(24).toString('base64')
    const signingPayload = `${PAIRING_TOKEN_DOMAIN}\n${pairingAttempt.deviceCode}\n${nonce}`
    let response
    try {
      response = await api.post(DEVICE_IDENTITY_API.pairingToken, {
        deviceCode: pairingAttempt.deviceCode,
        nonce,
        signature: keyStore.sign(signingPayload),
      })
    } catch (error) {
      if (error?.status === 429) {
        schedulePairingPoll(Math.max(pairingAttempt.pollIntervalSeconds + 5, 10) * 1000)
        return
      }
      if ([404, 410].includes(Number(error?.status))) {
        pairing = null
        setState('pairing-expired')
        if (autoPairing) await ensurePairing()
        return
      }
      schedulePairingPoll(15_000)
      throw error
    }
    if (stopped || pairing !== pairingAttempt) return
    const pairingStatus = String(response?.status || '').trim().toUpperCase()
    if (pairingStatus === 'PENDING') {
      const interval = Math.max(pairingAttempt.pollIntervalSeconds, Number(response.pollIntervalSeconds) || 0)
      schedulePairingPoll(interval * 1000)
      return
    }
    if (pairingStatus === 'REJECTED') {
      pairing = null
      setState('pairing-rejected')
      return
    }
    if (pairingStatus === 'EXPIRED') {
      pairing = null
      setState('pairing-expired')
      if (autoPairing) await ensurePairing()
      return
    }
    if (pairingStatus !== 'AUTHORIZED') {
      schedulePairingPoll(pairingAttempt.pollIntervalSeconds * 1000)
      return
    }
    const binding = normalizeBinding(response, response?.userId)
    keyStore.upsertBinding(binding, true)
    helperToken = normalizeHelperToken(response, binding, now())
    pairing = null
    clearPairingTimer()
    setState('authorized')
    options.onTokenAvailable?.()
  }

  function clearPairingTimer() {
    if (pairingTimer) clearTimeoutImpl(pairingTimer)
    pairingTimer = null
  }

  function isActiveBinding(bindingId) {
    return keyStore.getOrCreate().activeBindingId === bindingId
  }

  function setState(nextState) {
    if (state === nextState) return
    state = nextState
    options.onStateChange?.(nextState)
  }
}

function createDeviceKeyStore(options) {
  const fsApi = options.fsImpl || fs
  const directory = path.resolve(String(options.directory || ''))
  if (!directory || directory === path.parse(directory).root) throw new TypeError('device identity directory is invalid')
  const recordPath = path.join(directory, 'device-identity.json')
  const safeStorage = options.safeStorage
  let cachedRecord = null

  return {
    getOrCreate,
    sign,
    findBindingForUser,
    upsertBinding,
    activateBinding,
    deactivateBinding,
  }

  function getOrCreate() {
    if (cachedRecord) return clonePublicRecord(cachedRecord)
    requireSafeStorage(safeStorage)
    try {
      cachedRecord = validateStoredRecord(JSON.parse(fsApi.readFileSync(recordPath, 'utf8')))
      verifyKeyPair(cachedRecord)
      return clonePublicRecord(cachedRecord)
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        throw error instanceof TrustedDeviceIdentityError
          ? error
          : new TrustedDeviceIdentityError('DEVICE_IDENTITY_CORRUPT', 'The encrypted device identity cannot be loaded.', { cause: error })
      }
    }

    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519')
    const publicKeySpki = publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
    const privateKeyPkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')
    let encryptedPrivateKey
    try {
      encryptedPrivateKey = safeStorage.encryptString(privateKeyPkcs8).toString('base64')
    } finally {
      // JavaScript strings cannot be reliably zeroed; the plaintext private key is
      // deliberately kept out of the record and falls out of scope immediately.
    }
    cachedRecord = {
      version: KEY_RECORD_VERSION,
      installationId: crypto.randomUUID(),
      algorithm: 'Ed25519',
      publicKeySpki,
      encryptedPrivateKey,
      activeBindingId: '',
      bindings: [],
    }
    persist()
    return clonePublicRecord(cachedRecord)
  }

  function sign(signingPayload) {
    getOrCreate()
    const payload = String(signingPayload || '')
    if (!payload || payload.length > 16 * 1024 || /\0/.test(payload)) {
      throw new TrustedDeviceIdentityError('DEVICE_SIGNING_PAYLOAD_INVALID', 'The device signing payload is invalid.')
    }
    let privateKeyBase64
    try {
      privateKeyBase64 = safeStorage.decryptString(Buffer.from(cachedRecord.encryptedPrivateKey, 'base64'))
      const privateKey = crypto.createPrivateKey({
        key: Buffer.from(privateKeyBase64, 'base64'),
        format: 'der',
        type: 'pkcs8',
      })
      return crypto.sign(null, Buffer.from(payload, 'utf8'), privateKey).toString('base64')
    } catch (error) {
      throw new TrustedDeviceIdentityError('DEVICE_PRIVATE_KEY_UNAVAILABLE', 'The encrypted device key cannot be used.', { cause: error })
    } finally {
      privateKeyBase64 = ''
    }
  }

  function findBindingForUser(userId) {
    getOrCreate()
    const binding = cachedRecord.bindings.find((item) => item.userId && item.userId === userId)
    return binding ? { ...binding } : null
  }

  function upsertBinding(binding, activate) {
    getOrCreate()
    const index = cachedRecord.bindings.findIndex((item) => item.bindingId === binding.bindingId)
    if (index >= 0) cachedRecord.bindings[index] = { ...cachedRecord.bindings[index], ...binding }
    else cachedRecord.bindings.push(binding)
    cachedRecord.bindings = cachedRecord.bindings.slice(-16)
    if (activate) cachedRecord.activeBindingId = binding.bindingId
    persist()
  }

  function activateBinding(bindingId) {
    getOrCreate()
    if (!cachedRecord.bindings.some((item) => item.bindingId === bindingId)) {
      throw new TrustedDeviceIdentityError('DEVICE_BINDING_UNKNOWN', 'The device binding is not available locally.')
    }
    cachedRecord.activeBindingId = bindingId
    persist()
  }

  function deactivateBinding() {
    getOrCreate()
    cachedRecord.activeBindingId = ''
    persist()
  }

  function verifyKeyPair(record) {
    const payload = Buffer.from('tos-device-key-check-v1', 'utf8')
    const privateKeyBase64 = safeStorage.decryptString(Buffer.from(record.encryptedPrivateKey, 'base64'))
    const privateKey = crypto.createPrivateKey({ key: Buffer.from(privateKeyBase64, 'base64'), format: 'der', type: 'pkcs8' })
    const publicKey = crypto.createPublicKey({ key: Buffer.from(record.publicKeySpki, 'base64'), format: 'der', type: 'spki' })
    if (!crypto.verify(null, payload, publicKey, crypto.sign(null, payload, privateKey))) {
      throw new TrustedDeviceIdentityError('DEVICE_IDENTITY_CORRUPT', 'The encrypted device key does not match its public key.')
    }
  }

  function persist() {
    fsApi.mkdirSync(directory, { recursive: true })
    const temporaryPath = path.join(directory, `.device-identity.${process.pid}.${crypto.randomUUID()}.tmp`)
    const content = JSON.stringify(cachedRecord)
    try {
      fsApi.writeFileSync(temporaryPath, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
      fsApi.renameSync(temporaryPath, recordPath)
    } finally {
      try { fsApi.unlinkSync(temporaryPath) } catch { /* already renamed */ }
    }
  }
}

function createTrustedDeviceApi(options) {
  const baseUrl = normalizeIdentityBaseUrl(options.baseUrl)
  if (typeof options.fetchImpl !== 'function') throw new TypeError('fetchImpl must be a function')
  const allowedPaths = new Set(Object.values(DEVICE_IDENTITY_API))

  return { post }

  async function post(apiPath, body, authorization = '') {
    if (!allowedPaths.has(apiPath)) throw new TrustedDeviceIdentityError('DEVICE_API_PATH_DENIED', 'The device API path is not allowed.')
    const headers = { Accept: 'application/json', 'Content-Type': 'application/json', 'X-TOS-Client': 'ELECTRON_HELPER' }
    if (authorization) headers.Authorization = authorization
    const controller = new AbortController()
    const timeoutMs = Math.min(60_000, Math.max(1, Number(options.timeoutMs) || DEFAULT_REQUEST_TIMEOUT_MS))
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs)
    let response
    try {
      response = await options.fetchImpl(`${baseUrl}${apiPath}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        credentials: 'omit',
        redirect: 'error',
        signal: controller.signal,
      })
    } catch (error) {
      throw new TrustedDeviceIdentityError(
        error?.name === 'AbortError' ? 'DEVICE_API_TIMEOUT' : 'DEVICE_API_UNAVAILABLE',
        'The trusted-device service is unavailable.',
        { cause: error },
      )
    } finally {
      clearTimeout(timeoutId)
    }
    const text = await readBoundedResponse(response, MAX_IDENTITY_RESPONSE_BYTES)
    let payload = {}
    if (text) {
      try { payload = JSON.parse(text) } catch (error) {
        throw new TrustedDeviceIdentityError('DEVICE_API_RESPONSE_INVALID', 'The trusted-device service returned invalid JSON.', { cause: error, status: response.status })
      }
    }
    if (!response.ok) {
      throw new TrustedDeviceIdentityError(
        normalizeDeviceApiErrorCode(payload?.errorCode || payload?.code, response.status),
        'The trusted-device request was rejected.',
        { status: response.status },
      )
    }
    return payload
  }
}

async function readBoundedResponse(response, maximumBytes) {
  const contentLength = Number(response.headers?.get?.('content-length'))
  if (Number.isFinite(contentLength) && contentLength > maximumBytes) {
    throw new TrustedDeviceIdentityError('DEVICE_API_RESPONSE_TOO_LARGE', 'The trusted-device response is too large.')
  }
  const text = await response.text()
  if (Buffer.byteLength(text, 'utf8') > maximumBytes) {
    throw new TrustedDeviceIdentityError('DEVICE_API_RESPONSE_TOO_LARGE', 'The trusted-device response is too large.')
  }
  return text
}

function normalizeIdentityBaseUrl(value) {
  let parsed
  try { parsed = new URL(String(value || '').trim()) } catch (error) {
    throw new TrustedDeviceIdentityError('DEVICE_API_NOT_CONFIGURED', 'The trusted-device service URL is not configured.', { cause: error })
  }
  const loopback = ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase())
  if (parsed.username || parsed.password || parsed.search || parsed.hash
      || (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback))) {
    throw new TrustedDeviceIdentityError('DEVICE_API_URL_INVALID', 'The trusted-device service URL is invalid.')
  }
  parsed.pathname = parsed.pathname.replace(/\/+$/, '')
  return parsed.toString().replace(/\/$/, '')
}

function requireSafeStorage(safeStorage) {
  if (!safeStorage || typeof safeStorage.encryptString !== 'function' || typeof safeStorage.decryptString !== 'function'
      || safeStorage.isEncryptionAvailable?.() !== true) {
    throw new TrustedDeviceIdentityError('DEVICE_ENCRYPTION_UNAVAILABLE', 'OS-backed device-key encryption is unavailable.')
  }
}

function validateStoredRecord(value) {
  if (!value || value.version !== KEY_RECORD_VERSION || value.algorithm !== 'Ed25519') {
    throw new TrustedDeviceIdentityError('DEVICE_IDENTITY_CORRUPT', 'The encrypted device identity has an unsupported format.')
  }
  const installationId = requireUuid(value.installationId, 'installationId')
  const publicKeySpki = requireBase64(value.publicKeySpki, 256, 'publicKeySpki')
  const encryptedPrivateKey = requireBase64(value.encryptedPrivateKey, 4096, 'encryptedPrivateKey')
  const bindings = Array.isArray(value.bindings) ? value.bindings.slice(0, 16).map((item) => normalizeStoredBinding(item)) : []
  const activeBindingId = value.activeBindingId ? requireUuid(value.activeBindingId, 'activeBindingId') : ''
  if (activeBindingId && !bindings.some((item) => item.bindingId === activeBindingId)) {
    throw new TrustedDeviceIdentityError('DEVICE_IDENTITY_CORRUPT', 'The active device binding is invalid.')
  }
  return { version: KEY_RECORD_VERSION, installationId, algorithm: 'Ed25519', publicKeySpki, encryptedPrivateKey, bindings, activeBindingId }
}

function normalizeStoredBinding(value) {
  return {
    bindingId: requireUuid(value?.bindingId, 'bindingId'),
    deviceId: requireUuid(value?.deviceId, 'deviceId'),
    userId: value?.userId ? requireUuid(value.userId, 'userId') : '',
    boundAt: normalizeIsoTimestamp(value?.boundAt || new Date().toISOString(), 'boundAt'),
  }
}

function normalizeBinding(value, userId) {
  return {
    bindingId: requireUuid(value?.bindingId, 'bindingId'),
    deviceId: requireUuid(value?.deviceId, 'deviceId'),
    userId: userId ? requireUuid(userId, 'userId') : '',
    boundAt: normalizeIsoTimestamp(value?.boundAt || new Date().toISOString(), 'boundAt'),
  }
}

function requireSigningChallenge(value) {
  return {
    challengeId: requireUuid(value?.challengeId, 'challengeId'),
    nonce: requireChallengeNonce(value?.nonce),
    signingPayload: requireSigningPayload(value?.signingPayload),
  }
}

function normalizePairing(value, nowMs) {
  const expiresAt = normalizeIsoTimestamp(value?.expiresAt, 'expiresAt')
  if (Date.parse(expiresAt) <= nowMs) throw new TrustedDeviceIdentityError('DEVICE_PAIRING_EXPIRED', 'The device pairing request has already expired.')
  const userCode = String(value?.userCode || '').trim().toUpperCase()
  if (!DEVICE_USER_CODE_PATTERN.test(userCode)) throw new TrustedDeviceIdentityError('DEVICE_PAIRING_RESPONSE_INVALID', 'The device pairing user code is invalid.')
  return {
    pairingId: requireUuid(value?.pairingId, 'pairingId'),
    deviceCode: requireOpaqueSecret(value?.deviceCode, 2048, 'deviceCode'),
    userCode,
    verificationUri: boundedString(value?.verificationUri, 2048, ''),
    expiresAt,
    pollIntervalSeconds: Math.max(2, Math.min(30, Math.trunc(Number(value?.pollIntervalSeconds) || 5))),
  }
}

function resolveDevicePairingVerificationUrl(verificationUri, userCode, candidateBaseUrls = []) {
  const rawUri = String(verificationUri || '').trim()
  const normalizedUserCode = String(userCode || '').trim().toUpperCase()
  if (!rawUri || rawUri.length > 2048 || !DEVICE_USER_CODE_PATTERN.test(normalizedUserCode)) return ''

  const candidateBases = []
  for (const value of candidateBaseUrls) {
    try {
      const parsed = new URL(String(value || ''))
      if (parsed.origin !== 'null' && ['https:', 'http:'].includes(parsed.protocol)) {
        candidateBases.push(`${parsed.origin}/`)
      }
    } catch { /* optional endpoint */ }
  }
  let parsed
  try {
    parsed = new URL(rawUri, candidateBases[0] || undefined)
  } catch {
    return ''
  }
  const allowedOrigins = new Set(candidateBases.map((value) => new URL(value).origin))
  const loopback = ['127.0.0.1', 'localhost', '::1'].includes(parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase())
  if (!allowedOrigins.has(parsed.origin)
      || (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback))) return ''

  const hash = parsed.hash || ''
  const queryOffset = hash.indexOf('?')
  const routeHash = queryOffset >= 0 ? hash.slice(0, queryOffset) : hash
  if (!routeHash.startsWith('#/')) return ''
  const query = new URLSearchParams(queryOffset >= 0 ? hash.slice(queryOffset + 1) : '')
  query.set('userCode', normalizedUserCode)
  parsed.hash = `${routeHash}?${query.toString()}`
  return parsed.toString()
}

function normalizeHelperToken(value, binding, nowMs = Date.now()) {
  const accessToken = requireOpaqueSecret(value?.accessToken, 2048, 'accessToken')
  const expiresAt = normalizeIsoTimestamp(value?.expiresAt, 'expiresAt')
  if (Date.parse(expiresAt) <= nowMs) throw new TrustedDeviceIdentityError('DEVICE_HELPER_TOKEN_EXPIRED', 'The helper token has already expired.')
  if (value?.tokenType && String(value.tokenType) !== 'Helper') {
    throw new TrustedDeviceIdentityError('DEVICE_HELPER_TOKEN_INVALID', 'The helper token type is invalid.')
  }
  if (value?.bindingId && requireUuid(value.bindingId, 'bindingId') !== binding.bindingId) {
    throw new TrustedDeviceIdentityError('DEVICE_HELPER_TOKEN_SCOPE_MISMATCH', 'The helper token binding does not match the active device.')
  }
  if (value?.deviceId && requireUuid(value.deviceId, 'deviceId') !== binding.deviceId) {
    throw new TrustedDeviceIdentityError('DEVICE_HELPER_TOKEN_SCOPE_MISMATCH', 'The helper token device does not match the active device.')
  }
  const userId = value?.userId ? requireUuid(value.userId, 'userId') : binding.userId || ''
  return { accessToken, expiresAt, bindingId: binding.bindingId, deviceId: binding.deviceId, userId }
}

function normalizeAuthenticatedUser(context) {
  const source = context?.user || context
  const candidate = source?.id || source?.userId
  try {
    return { userId: requireUuid(candidate, 'userId') }
  } catch { return null }
}

function isUsableToken(token, nowMs) {
  return Boolean(token?.accessToken && Date.parse(token.expiresAt) - TOKEN_REFRESH_SKEW_MS > nowMs)
}

function isBindingRevokedError(error) {
  return ['DEVICE_BINDING_REVOKED', 'DEVICE_BINDING_NOT_FOUND', 'HELPER_TOKEN_INVALID'].includes(error?.code)
    || [403, 404, 410].includes(Number(error?.status))
}

function isRecoveryUnavailableError(error) {
  return ['HELPER_TOKEN_INVALID', 'DEVICE_BINDING_REVOKED', 'DEVICE_BINDING_NOT_FOUND'].includes(error?.code)
    || [403, 404, 410].includes(Number(error?.status))
}

function normalizeDeviceApiErrorCode(value, status) {
  const code = String(value || '').trim().toUpperCase()
  if (/^[A-Z0-9_]{3,64}$/.test(code)) return code
  if ([403, 404, 410].includes(Number(status))) return 'DEVICE_BINDING_REVOKED'
  if (Number(status) === 401) return 'DEVICE_AUTHORIZATION_FAILED'
  return 'DEVICE_API_REJECTED'
}

function requireUuid(value, fieldName) {
  const normalized = String(value || '').trim().toLowerCase()
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(normalized)) {
    throw new TrustedDeviceIdentityError('DEVICE_RESPONSE_INVALID', `${fieldName} is invalid.`)
  }
  return normalized
}

function requireBase64(value, maximumLength, fieldName) {
  const normalized = String(value || '').trim()
  if (!normalized || normalized.length > maximumLength || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(normalized)) {
    throw new TrustedDeviceIdentityError('DEVICE_RESPONSE_INVALID', `${fieldName} is invalid.`)
  }
  return normalized
}

function requireOpaqueSecret(value, maximumLength, fieldName) {
  const normalized = String(value || '').trim()
  if (normalized.length < 16 || normalized.length > maximumLength || !/^[A-Za-z0-9._~-]+$/.test(normalized)) {
    throw new TrustedDeviceIdentityError('DEVICE_RESPONSE_INVALID', `${fieldName} is invalid.`)
  }
  return normalized
}

function requireChallengeNonce(value) {
  const normalized = String(value || '').trim()
  if (normalized.length < 16 || normalized.length > 256 || !/^[A-Za-z0-9_+/=-]+$/.test(normalized)) {
    throw new TrustedDeviceIdentityError('DEVICE_RESPONSE_INVALID', 'nonce is invalid.')
  }
  return normalized
}

function requireSigningPayload(value) {
  const normalized = String(value || '')
  if (!normalized || normalized.length > 16 * 1024 || /[\0-\x09\x0b-\x1f\x7f]/.test(normalized)) {
    throw new TrustedDeviceIdentityError('DEVICE_RESPONSE_INVALID', 'signingPayload is invalid.')
  }
  return normalized
}

function normalizeIsoTimestamp(value, fieldName) {
  const normalized = String(value || '').trim()
  if (!normalized || normalized.length > 64 || !Number.isFinite(Date.parse(normalized))) {
    throw new TrustedDeviceIdentityError('DEVICE_RESPONSE_INVALID', `${fieldName} is invalid.`)
  }
  return new Date(normalized).toISOString()
}

function boundedString(value, maximumLength, fallback) {
  const normalized = String(value == null ? fallback : value).trim()
  if (!normalized || normalized.length > maximumLength || /[\0\r\n]/.test(normalized)) {
    throw new TrustedDeviceIdentityError('DEVICE_REQUEST_INVALID', 'A trusted-device field is invalid.')
  }
  return normalized
}

function optionalBoundedString(value, maximumLength) {
  const normalized = String(value == null ? '' : value).trim()
  if (!normalized) return undefined
  if (normalized.length > maximumLength || /[\0\r\n]/.test(normalized)) {
    throw new TrustedDeviceIdentityError('DEVICE_REQUEST_INVALID', 'A trusted-device field is invalid.')
  }
  return normalized
}

function clonePublicRecord(record) {
  return {
    version: record.version,
    installationId: record.installationId,
    algorithm: record.algorithm,
    publicKeySpki: record.publicKeySpki,
    activeBindingId: record.activeBindingId,
    bindings: record.bindings.map((item) => ({ ...item })),
  }
}

function publicError(error) {
  return {
    code: String(error?.code || 'DEVICE_IDENTITY_UNAVAILABLE').slice(0, 64),
    status: Number(error?.status) || 0,
  }
}

module.exports = {
  DEVICE_IDENTITY_API,
  PAIRING_START_DOMAIN,
  PAIRING_TOKEN_DOMAIN,
  DEVICE_USER_CODE_PATTERN,
  TrustedDeviceIdentityError,
  createDeviceKeyStore,
  createTrustedDeviceApi,
  createTrustedDeviceIdentityManager,
  resolveDevicePairingVerificationUrl,
}
