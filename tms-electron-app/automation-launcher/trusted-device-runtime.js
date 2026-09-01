const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const {
  createTrustedDeviceIdentityManager,
  resolveDevicePairingVerificationUrl,
} = require('../trusted-device-identity')
const { attachBindingLogBoundaries } = require('./binding-log-boundaries')
const { resolveTrustedLogSourceContext } = require('./trusted-log-sources')
const { createWindowsDpapiSafeStorage } = require('./windows-dpapi-safe-storage')

const DEFAULT_IDENTITY_API_URL = 'https://ai.tomwell.net:56130/tos/identity-api'
const DEFAULT_BACKEND_API_URL = 'https://ai.tomwell.net:56130/tos/desktop-api'
const DEFAULT_WEB_APP_URL = 'https://ai.tomwell.net:56130/tos/'
// Helper -> backend 的 evidence response 可包含 20 MiB 脱敏附件及 JSON
// envelope；backend -> Helper 的注册/轮询响应不应接近该体积。
const MAX_BACKEND_REQUEST_BYTES = 22 * 1024 * 1024
const MAX_BACKEND_RESPONSE_BYTES = 3 * 1024 * 1024
const BINDING_SESSION_SOURCE_ID = 'helper.runtime'
const BINDING_SESSION_COMPONENT = 'helper-runtime'

function createTrustedDeviceRuntime(options = {}) {
  const userDataDir = path.resolve(String(options.userDataDir || ''))
  const automationAppRoot = path.resolve(String(options.automationAppRoot || ''))
  if (isFilesystemRoot(userDataDir) || isFilesystemRoot(automationAppRoot)) {
    throw new TypeError('trusted-device runtime directories are invalid')
  }

  const fetchImpl = options.fetchImpl || globalThis.fetch
  if (typeof fetchImpl !== 'function') throw new TypeError('fetch is unavailable')
  const identityBaseUrl = String(
    options.identityBaseUrl || process.env.TOS_IDENTITY_API_URL || DEFAULT_IDENTITY_API_URL,
  ).trim()
  const backendBaseUrl = normalizeBackendBaseUrl(
    options.backendBaseUrl || process.env.TOS_REMOTE_BACKEND_URL || DEFAULT_BACKEND_API_URL,
  )
  const webAppBaseUrl = normalizeWebAppBaseUrl(
    options.webAppBaseUrl || process.env.TOS_WEB_APP_URL || DEFAULT_WEB_APP_URL,
  )
  const readAutomationEntries = typeof options.getAutomationEntries === 'function'
    ? options.getAutomationEntries
    : () => []
  const getEvidenceSourceContext = () => resolveTrustedLogSourceContext({
    userDataDir,
    appDataDir: options.appDataDir,
    useInstalledHelperLogs: options.useInstalledHelperLogs === true,
    diagnosticsLogPath: options.diagnosticsLogPath,
    backendLogPath: options.backendLogPath,
    launcherLogPath: options.launcherLogPath,
    automationEntries: readAutomationEntries(),
  })
  const initialSourceContext = getEvidenceSourceContext()
  const logsDir = initialSourceContext.logsDir
  const diagnosticsLogPath = initialSourceContext.diagnosticsLogPath
  const runObserverDir = path.join(userDataDir, 'run-observer')
  // This identifier is not a credential. It is the stable public rendezvous key
  // used by the evidence poller and lets the Web portal attribute a run to the
  // same helper registration without exposing the helper authorization token.
  const runObserverInstanceId = getOrCreateInstanceId(runObserverDir)
  const deviceLabel = `${os.hostname()} TOS 自动化小助手`.slice(0, 96)
  const platform = process.platform
  const appVersion = String(options.helperVersion || '').slice(0, 32)
  const safeStorage = options.safeStorage || createWindowsDpapiSafeStorage(options.dpapiOptions)
  const requestBackend = createRunObserverBackendRequest({ fetchImpl, backendBaseUrl })
  const managerFactory = options.identityManagerFactory || createTrustedDeviceIdentityManager
  let manager
  manager = managerFactory({
    directory: path.join(runObserverDir, 'trusted-device'),
    safeStorage,
    fetchImpl,
    identityBaseUrl,
    autoPairing: false,
    deviceLabel,
    platform,
    appVersion,
    onPairingRequired: (signal) => {
      options.onPairingRequired?.(toPublicPairing(signal))
    },
    onStateChange: (nextState) => {
      appendBindingRuntimeEvent('identity_state_changed', { state: nextState })
      options.onStateChange?.(nextState)
    },
    onTokenAvailable: () => {
      appendBindingRuntimeEvent('helper_authorization_available')
      if (started) restartEvidencePolling()
      options.onTokenAvailable?.()
    },
    onError: (error) => {
      appendBindingRuntimeEvent('identity_error', { code: error?.code || 'UNAVAILABLE' })
      options.onError?.(error)
    },
  })

  let started = false
  let evidenceController = null
  let evidenceStartPromise = null
  let evidenceConnected = false

  return {
    getStatus,
    requestPairing,
    completePairing,
    start,
    stop,
  }

  async function start() {
    if (started) return getStatus()
    started = true
    await manager.start()
    appendBindingRuntimeEvent('helper_runtime_started', { state: manager.getState() })
    await startEvidencePolling()
    return getStatus()
  }

  function stop() {
    appendBindingRuntimeEvent('helper_runtime_stopped', { state: manager.getState() })
    started = false
    evidenceConnected = false
    evidenceController?.stop()
    evidenceController = null
    evidenceStartPromise = null
    manager.stop()
  }

  async function requestPairing() {
    if (!started) throw statusError(503, 'HELPER_IDENTITY_NOT_READY', '本机小助手身份服务尚未启动。')
    const pairing = await manager.requestPairing()
    return {
      ...getStatus(),
      pairing: toPublicPairing(pairing),
    }
  }

  async function completePairing() {
    if (!started) throw statusError(503, 'HELPER_IDENTITY_NOT_READY', '本机小助手身份服务尚未启动。')
    await manager.completePairing()
    return getStatus()
  }

  function getStatus() {
    const device = manager.getDeviceContext()
    const pairing = manager.getPairingContext()
    return {
      ok: true,
      available: !['encryption-unavailable', 'unavailable'].includes(manager.getState()),
      state: manager.getState(),
      bound: Boolean(device.bindingId && device.deviceId),
      installationId: device.installationId || '',
      bindingId: device.bindingId || '',
      deviceId: device.deviceId || '',
      boundUserId: device.userId || '',
      bindingIssuedAt: device.bindingIssuedAt || '',
      device: device.deviceId ? { deviceId: device.deviceId, deviceLabel, platform, appVersion } : null,
      evidenceConnected: Boolean(evidenceConnected && device.bindingId),
      runObserverInstanceId,
      pairing: pairing ? toPublicPairing(pairing) : null,
    }
  }

  function toPublicPairing(pairing) {
    if (!pairing) return null
    return {
      userCode: String(pairing.userCode || ''),
      verificationUrl: resolvePairingVerificationUrl(
        pairing.verificationUri,
        pairing.userCode,
        webAppBaseUrl,
        [backendBaseUrl.toString(), identityBaseUrl],
      ),
      expiresAt: String(pairing.expiresAt || ''),
    }
  }

  function restartEvidencePolling() {
    evidenceConnected = false
    evidenceController?.stop()
    evidenceController = null
    evidenceStartPromise = null
    void startEvidencePolling()
  }

  async function startEvidencePolling() {
    if (!started || evidenceController) return
    if (evidenceStartPromise) return evidenceStartPromise
    evidenceStartPromise = (async () => {
      const helperRoot = path.resolve(options.helperRoot || path.join(__dirname, '..', 'run-observer-helper'))
      const helper = options.evidenceHelper || await import(pathToFileURL(path.join(helperRoot, 'index.mjs')).href)
      if (!started || evidenceController) return
      const device = manager.getDeviceContext()
      const bindingSession = resolveBindingSession(runObserverDir, device)
      evidenceController = helper.createTosEvidenceHelper({
        instanceId: runObserverInstanceId,
        helperVersion: String(options.helperVersion || ''),
        // A response queued for an old account binding must never be replayed
        // after this installation is paired to a different account.
        outboxDir: path.join(
          runObserverDir,
          'evidence-outbox',
          bindingSession?.storageKey || 'unbound',
        ),
        logsDir,
        diagnosticsLogPath,
        backendLogPath: initialSourceContext.backendLogPath,
        launcherLogPath: initialSourceContext.launcherLogPath,
        allowedRoots: [
          ...initialSourceContext.allowedSourcePaths,
          ...(bindingSession ? [bindingSession.logPath] : []),
        ],
        getEvidenceSourceContext: () => {
          const current = getEvidenceSourceContext()
          const currentBinding = resolveBindingSession(
            runObserverDir,
            manager.getDeviceContext(),
          )
          const scoped = attachBindingLogBoundaries({
            runObserverDir,
            bindingSession: currentBinding,
            sourceContext: current,
          })
          return {
            ...scoped,
            // Every readable source is an exact process-resolved file. The
            // remote request can select only a logical source id and can never
            // widen this list to a directory or arbitrary path.
            allowedRoots: [
              ...scoped.allowedSourcePaths,
              ...(currentBinding ? [currentBinding.logPath] : []),
            ],
          }
        },
        getAutomationEntries: () => getEvidenceSourceContext().automationEntries,
        getBindingSession: () => resolveBindingSession(runObserverDir, manager.getDeviceContext()),
        getAuthorizationHeader: () => manager.getHelperAuthorizationHeader(),
        getDeviceContext: () => manager.getDeviceContext(),
        onUnauthorized: (status) => manager.handleHelperUnauthorized(status),
        onConnectionStateChange: (connected) => {
          evidenceConnected = Boolean(connected)
          appendBindingRuntimeEvent('evidence_connection_changed', {
            connected: evidenceConnected,
          })
        },
        request: requestBackend,
      })
      evidenceController.start()
    })().catch((error) => {
      options.onError?.({ code: 'HELPER_EVIDENCE_START_FAILED', status: 0 })
      throw error
    }).finally(() => { evidenceStartPromise = null })
    return evidenceStartPromise
  }

  function appendBindingRuntimeEvent(event, fields = {}) {
    const session = resolveBindingSession(runObserverDir, manager?.getDeviceContext?.())
    if (!session) return
    const record = {
      timestamp: new Date().toISOString(),
      bindingSession: 'current',
      event: safeRuntimeLogValue(event, 64),
      helperVersion: safeRuntimeLogValue(appVersion, 32),
    }
    for (const [key, value] of Object.entries(fields)) {
      if (!/^[A-Za-z][A-Za-z0-9]{0,31}$/.test(key)) continue
      if (typeof value === 'boolean') record[key] = value
      else record[key] = safeRuntimeLogValue(value, 96)
    }
    try {
      fs.mkdirSync(path.dirname(session.logPath), { recursive: true })
      fs.appendFileSync(session.logPath, `${JSON.stringify(record)}${os.EOL}`, {
        encoding: 'utf8',
        mode: 0o600,
      })
    } catch (_error) {
      // Identity and automation remain available even if optional diagnostics
      // cannot be written. Do not recurse through the public error callback.
    }
  }
}

function resolveBindingSession(runObserverDir, device) {
  const installationId = String(device?.installationId || '').trim()
  const bindingId = String(device?.bindingId || '').trim().toLowerCase()
  if (!installationId || !bindingId) return null
  const storageKey = crypto.createHash('sha256')
    .update(`${installationId}\0${bindingId}`)
    .digest('hex')
    .slice(0, 32)
  return {
    sourceId: BINDING_SESSION_SOURCE_ID,
    component: BINDING_SESSION_COMPONENT,
    bindingId,
    bindingIssuedAt: String(device?.bindingIssuedAt || ''),
    storageKey,
    logPath: path.join(runObserverDir, 'binding-sessions', `${storageKey}.jsonl`),
  }
}

function safeRuntimeLogValue(value, maximumLength) {
  return String(value ?? '')
    .replace(/[\r\n\0]/g, ' ')
    .slice(0, maximumLength)
}

function resolveDesktopDiagnosticsLogPath(options = {}) {
  return resolveTrustedLogSourceContext({
    userDataDir: options.userDataDir,
    appDataDir: options.appDataDir,
    useInstalledHelperLogs: options.useInstalledHelperLogs === true,
    diagnosticsLogPath: options.explicitPath,
    automationEntries: [],
  }).diagnosticsLogPath
}

function createRunObserverBackendRequest({ fetchImpl, backendBaseUrl }) {
  return async function requestBackend(request, authorizationContext = {}) {
    const authorization = String(authorizationContext.authorization || '')
    if (!/^Helper [A-Za-z0-9._~-]{16,2048}$/.test(authorization)) return null
    const method = String(request?.method || 'GET').trim().toUpperCase()
    const requestPath = String(request?.path || '')
    if (!['GET', 'POST'].includes(method)
        || !requestPath.startsWith('/api/run-observer/')
        || requestPath.startsWith('//') || requestPath.includes('\\') || requestPath.includes('#')
        || /%2f|%5c/i.test(requestPath)) return null

    let body
    if (request.body !== undefined) {
      body = JSON.stringify(request.body)
      if (Buffer.byteLength(body, 'utf8') > MAX_BACKEND_REQUEST_BYTES) return null
    }
    const target = new URL(backendBaseUrl.toString())
    const parsedPath = new URL(requestPath, 'https://tos-helper.invalid')
    target.pathname = `${target.pathname.replace(/\/+$/, '')}${parsedPath.pathname}`
    target.search = parsedPath.search
    const controller = new AbortController()
    const timeout = setTimeout(
      () => controller.abort(),
      Math.min(60_000, Math.max(1, Number(request.timeoutMs) || 20_000)),
    )
    try {
      const response = await fetchImpl(target, {
        method,
        headers: {
          Accept: 'application/json',
          Authorization: authorization,
          'Content-Type': 'application/json',
          'X-TOS-Client': 'AUTOMATION_HELPER',
        },
        body,
        credentials: 'omit',
        redirect: 'error',
        signal: controller.signal,
      })
      const contentLength = Number(response.headers?.get?.('content-length'))
      if (Number.isFinite(contentLength) && contentLength > MAX_BACKEND_RESPONSE_BYTES) return null
      const bodyText = await response.text()
      if (Buffer.byteLength(bodyText, 'utf8') > MAX_BACKEND_RESPONSE_BYTES) return null
      return { ok: response.ok, status: response.status, statusText: response.statusText, bodyText }
    } catch (_error) {
      return null
    } finally {
      clearTimeout(timeout)
    }
  }
}

function normalizeBackendBaseUrl(value) {
  let parsed
  try { parsed = new URL(String(value || '').trim()) } catch { throw new TypeError('backend URL is invalid') }
  const loopback = isLoopback(parsed.hostname)
  if (parsed.username || parsed.password || parsed.search || parsed.hash
      || (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback))) {
    throw new TypeError('backend URL is not trusted')
  }
  parsed.pathname = parsed.pathname.replace(/\/+$/, '')
  if (!loopback && parsed.pathname !== '/tos/desktop-api') throw new TypeError('backend URL path is invalid')
  return parsed
}

function normalizeWebAppBaseUrl(value) {
  let parsed
  try { parsed = new URL(String(value || '').trim()) } catch { throw new TypeError('Web URL is invalid') }
  const loopback = isLoopback(parsed.hostname)
  if (parsed.username || parsed.password || parsed.search || parsed.hash
      || (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback))) {
    throw new TypeError('Web URL is not trusted')
  }
  return parsed
}

function resolvePairingVerificationUrl(verificationUri, userCode, webAppBaseUrl, extraBases = []) {
  let candidate = String(verificationUri || '').trim()
  const webBase = new URL(webAppBaseUrl.toString())
  if (candidate.startsWith('/#/') && webBase.pathname !== '/') {
    candidate = `${webBase.pathname.replace(/\/+$/, '')}${candidate}`
  }
  return resolveDevicePairingVerificationUrl(candidate, userCode, [
    webBase.toString(),
    ...extraBases,
  ])
}

function getOrCreateInstanceId(runObserverDir) {
  const instancePath = path.join(runObserverDir, 'instance-id')
  try {
    const existing = fs.readFileSync(instancePath, 'utf8').trim()
    if (/^[A-Za-z0-9._:-]{8,128}$/.test(existing)) return existing
  } catch (_error) { /* create below */ }
  fs.mkdirSync(runObserverDir, { recursive: true })
  const instanceId = `tos-helper-${crypto.randomUUID()}`
  const temporaryPath = `${instancePath}.${process.pid}.${crypto.randomUUID()}.tmp`
  try {
    fs.writeFileSync(temporaryPath, instanceId, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    fs.renameSync(temporaryPath, instancePath)
    return instanceId
  } finally {
    try { fs.unlinkSync(temporaryPath) } catch { /* already renamed */ }
  }
}

function statusError(statusCode, code, message) {
  const error = new Error(message)
  error.statusCode = statusCode
  error.code = code
  return error
}

function isLoopback(hostname) {
  return ['127.0.0.1', 'localhost', '::1'].includes(String(hostname || '').replace(/^\[|\]$/g, '').toLowerCase())
}

function isFilesystemRoot(value) {
  return !value || value === path.parse(value).root
}

module.exports = {
  BINDING_SESSION_COMPONENT,
  BINDING_SESSION_SOURCE_ID,
  createRunObserverBackendRequest,
  createTrustedDeviceRuntime,
  getOrCreateInstanceId,
  resolveDesktopDiagnosticsLogPath,
  resolveBindingSession,
  resolvePairingVerificationUrl,
}
