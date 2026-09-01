const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const {
  createRunObserverBackendRequest,
  createTrustedDeviceRuntime,
  resolveDesktopDiagnosticsLogPath,
  resolveBindingSession,
  resolvePairingVerificationUrl,
} = require('../automation-launcher/trusted-device-runtime')
const {
  attachBindingLogBoundaries,
  normalizePathKey,
} = require('../automation-launcher/binding-log-boundaries')
const {
  componentForLogFilename,
  resolveTrustedLogSourceContext,
} = require('../automation-launcher/trusted-log-sources')

test('keeps the Web pairing route under the deployed /tos prefix', () => {
  assert.equal(
    resolvePairingVerificationUrl(
      '/#/settings/devices/pair',
      'ABCD-2345',
      new URL('https://ai.tomwell.net:56130/tos/'),
      ['https://ai.tomwell.net:56130/tos/identity-api'],
    ),
    'https://ai.tomwell.net:56130/tos/#/settings/devices/pair?userCode=ABCD-2345',
  )
})

test('starts optional identity without blocking automation and requests pairing only on demand', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-helper-runtime-'))
  const controllerCalls = []
  let managerOptions
  let evidenceHelperOptions
  let state = 'stopped'
  let pairing = null
  const context = { installationId: 'install-1', bindingId: '', deviceId: '' }
  try {
    const runtime = createTrustedDeviceRuntime({
      userDataDir: directory,
      automationAppRoot: path.join(directory, 'automation-apps'),
      identityBaseUrl: 'https://tos.example.test/tos/identity-api',
      backendBaseUrl: 'https://tos.example.test/tos/desktop-api',
      webAppBaseUrl: 'https://tos.example.test/tos/',
      helperVersion: '1.0.0-beta.4.21',
      fetchImpl: async () => { throw new Error('network must not be used in this test') },
      identityManagerFactory: (options) => {
        managerOptions = options
        return {
          start: async () => { state = 'waiting-for-binding' },
          stop: () => { state = 'stopped' },
          getState: () => state,
          getDeviceContext: () => ({ ...context }),
          getPairingContext: () => pairing,
          requestPairing: async () => {
            pairing = {
              userCode: 'ABCD-2345',
              verificationUri: '/#/settings/devices/pair',
              expiresAt: '2026-08-29T23:59:59.000Z',
            }
            state = 'pairing'
            return pairing
          },
          completePairing: async () => {
            context.bindingId = 'binding-1'
            context.deviceId = 'device-1'
            context.userId = '4ee1235e-d97c-4be5-b751-6c093e343b2d'
            pairing = null
            state = 'authorized'
          },
          getHelperAuthorizationHeader: async () => '',
          handleHelperUnauthorized: async () => undefined,
        }
      },
      evidenceHelper: {
        createTosEvidenceHelper: (options) => {
          evidenceHelperOptions = options
          return ({
            start: () => controllerCalls.push('start'),
            stop: () => controllerCalls.push('stop'),
          })
        },
      },
    })

    const status = await runtime.start()
    assert.equal(managerOptions.autoPairing, false)
    assert.equal(managerOptions.appVersion, '1.0.0-beta.4.21')
    assert.equal(status.bound, false)
    assert.equal(status.state, 'waiting-for-binding')
    assert.match(status.runObserverInstanceId, /^tos-helper-[A-Za-z0-9-]{36}$/)
    assert.equal(evidenceHelperOptions.instanceId, status.runObserverInstanceId)
    assert.deepEqual(controllerCalls, ['start'])

    const requested = await runtime.requestPairing()
    assert.equal(requested.pairing.userCode, 'ABCD-2345')
    assert.equal(requested.pairing.verificationUrl, 'https://tos.example.test/tos/#/settings/devices/pair?userCode=ABCD-2345')
    const completed = await runtime.completePairing()
    assert.equal(completed.bound, true)
    assert.equal(completed.boundUserId, '4ee1235e-d97c-4be5-b751-6c093e343b2d')
    assert.equal(completed.state, 'authorized')
    runtime.stop()
    assert.deepEqual(controllerCalls, ['start', 'stop'])
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('reports evidence connectivity from the poller instead of controller existence', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-helper-evidence-state-'))
  let evidenceHelperOptions
  let state = 'stopped'
  const context = {
    installationId: 'install-bound',
    bindingId: 'binding-bound',
    deviceId: 'device-bound',
  }
  try {
    const runtime = createTrustedDeviceRuntime({
      userDataDir: directory,
      automationAppRoot: path.join(directory, 'automation-apps'),
      identityBaseUrl: 'https://tos.example.test/tos/identity-api',
      backendBaseUrl: 'https://tos.example.test/tos/desktop-api',
      webAppBaseUrl: 'https://tos.example.test/tos/',
      fetchImpl: async () => { throw new Error('network must not be used in this test') },
      identityManagerFactory: () => ({
        start: async () => { state = 'authorized' },
        stop: () => { state = 'stopped' },
        getState: () => state,
        getDeviceContext: () => ({ ...context }),
        getPairingContext: () => null,
        getHelperAuthorizationHeader: async () => 'Helper helper-token-1234567890',
        handleHelperUnauthorized: async () => undefined,
      }),
      evidenceHelper: {
        createTosEvidenceHelper: (options) => {
          evidenceHelperOptions = options
          return { start: () => undefined, stop: () => undefined }
        },
      },
    })

    const initial = await runtime.start()
    assert.equal(initial.bound, true)
    assert.equal(initial.evidenceConnected, false)

    evidenceHelperOptions.onConnectionStateChange(true)
    assert.equal(runtime.getStatus().evidenceConnected, true)
    evidenceHelperOptions.onConnectionStateChange(false)
    assert.equal(runtime.getStatus().evidenceConnected, false)

    evidenceHelperOptions.onConnectionStateChange(true)
    runtime.stop()
    assert.equal(runtime.getStatus().evidenceConnected, false)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('isolates helper runtime evidence and queued responses by the current account binding', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-helper-binding-session-'))
  const managerOptionsHolder = { value: null }
  const helperOptions = []
  let state = 'authorized'
  const context = {
    installationId: 'install-binding-session',
    bindingId: '11111111-1111-4111-8111-111111111111',
    deviceId: '33333333-3333-4333-8333-333333333333',
    bindingIssuedAt: '2026-08-30T01:00:00.000Z',
  }
  try {
    const runtime = createTrustedDeviceRuntime({
      userDataDir: directory,
      automationAppRoot: path.join(directory, 'automation-apps'),
      identityBaseUrl: 'https://tos.example.test/tos/identity-api',
      backendBaseUrl: 'https://tos.example.test/tos/desktop-api',
      webAppBaseUrl: 'https://tos.example.test/tos/',
      helperVersion: '1.0.0-beta.4.22',
      fetchImpl: async () => { throw new Error('network must not be used in this test') },
      identityManagerFactory: (options) => {
        managerOptionsHolder.value = options
        return {
          start: async () => undefined,
          stop: () => { state = 'stopped' },
          getState: () => state,
          getDeviceContext: () => ({ ...context }),
          getPairingContext: () => null,
          getHelperAuthorizationHeader: async () => 'Helper helper-token-1234567890',
          handleHelperUnauthorized: async () => undefined,
        }
      },
      evidenceHelper: {
        createTosEvidenceHelper: (options) => {
          helperOptions.push(options)
          return { start: () => undefined, stop: () => undefined }
        },
      },
    })

    await runtime.start()
    assert.equal(helperOptions.length, 1)
    const firstSession = helperOptions[0].getBindingSession()
    assert.equal(firstSession.bindingId, context.bindingId)
    assert.equal(firstSession.bindingIssuedAt, context.bindingIssuedAt)
    assert.equal(path.basename(firstSession.logPath).includes(context.bindingId), false)

    context.bindingId = '22222222-2222-4222-8222-222222222222'
    context.deviceId = '44444444-4444-4444-8444-444444444444'
    context.bindingIssuedAt = '2026-08-30T02:00:00.000Z'
    managerOptionsHolder.value.onStateChange('authorized')
    managerOptionsHolder.value.onTokenAvailable()
    await waitForCondition(() => helperOptions.length === 2)

    const secondSession = helperOptions[1].getBindingSession()
    assert.notEqual(secondSession.logPath, firstSession.logPath)
    assert.notEqual(helperOptions[1].outboxDir, helperOptions[0].outboxDir)
    assert.equal(helperOptions[1].outboxDir.endsWith(secondSession.storageKey), true)

    const firstLog = fs.readFileSync(firstSession.logPath, 'utf8')
    const secondLog = fs.readFileSync(secondSession.logPath, 'utf8')
    assert.match(firstLog, /helper_runtime_started/)
    assert.doesNotMatch(firstLog, /helper_authorization_available/)
    assert.match(secondLog, /identity_state_changed/)
    assert.match(secondLog, /helper_authorization_available/)
    assert.equal(firstLog.includes(context.bindingId), false)
    assert.equal(secondLog.includes(context.bindingId), false)
    runtime.stop()
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('derives a different opaque session file for each binding', () => {
  const root = path.join(os.tmpdir(), 'tos-helper-session-descriptor')
  const first = resolveBindingSession(root, {
    installationId: 'installation-1',
    bindingId: '11111111-1111-4111-8111-111111111111',
    bindingIssuedAt: '2026-08-30T01:00:00.000Z',
  })
  const second = resolveBindingSession(root, {
    installationId: 'installation-1',
    bindingId: '22222222-2222-4222-8222-222222222222',
    bindingIssuedAt: '2026-08-30T02:00:00.000Z',
  })
  assert.notEqual(first.storageKey, second.storageKey)
  assert.notEqual(first.logPath, second.logPath)
  assert.equal(first.logPath.includes(first.bindingId), false)
  assert.equal(resolveBindingSession(root, { installationId: 'installation-1', bindingId: '' }), null)
})

test('selects only the fixed desktop diagnostics file and grants that exact source', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-helper-desktop-diagnostics-'))
  const appDataDir = path.join(directory, 'roaming')
  const desktopDiagnostics = path.join(
    appDataDir,
    'tms-integration-tool',
    'logs',
    'diagnostics.jsonl',
  )
  fs.mkdirSync(path.dirname(desktopDiagnostics), { recursive: true })
  fs.writeFileSync(desktopDiagnostics, '{"time":"2026-08-30T01:00:00.000Z","action":"failure"}\n')
  let evidenceHelperOptions
  try {
    const runtime = createTrustedDeviceRuntime({
      userDataDir: path.join(directory, 'helper-data'),
      automationAppRoot: path.join(directory, 'automation-apps'),
      appDataDir,
      identityBaseUrl: 'https://tos.example.test/tos/identity-api',
      backendBaseUrl: 'https://tos.example.test/tos/desktop-api',
      webAppBaseUrl: 'https://tos.example.test/tos/',
      fetchImpl: async () => { throw new Error('network must not be used in this test') },
      identityManagerFactory: () => ({
        start: async () => undefined,
        stop: () => undefined,
        getState: () => 'authorized',
        getDeviceContext: () => ({
          installationId: 'install-diagnostics',
          bindingId: '11111111-1111-4111-8111-111111111111',
          deviceId: '33333333-3333-4333-8333-333333333333',
          bindingIssuedAt: '2026-08-30T00:00:00.000Z',
        }),
        getPairingContext: () => null,
        getHelperAuthorizationHeader: async () => 'Helper helper-token-1234567890',
        handleHelperUnauthorized: async () => undefined,
      }),
      evidenceHelper: {
        createTosEvidenceHelper: (options) => {
          evidenceHelperOptions = options
          return { start: () => undefined, stop: () => undefined }
        },
      },
    })

    await runtime.start()
    assert.equal(evidenceHelperOptions.diagnosticsLogPath, desktopDiagnostics)
    assert.equal(evidenceHelperOptions.allowedRoots.includes(desktopDiagnostics), true)
    assert.equal(evidenceHelperOptions.allowedRoots.includes(path.dirname(desktopDiagnostics)), false)
    const liveSourceContext = evidenceHelperOptions.getEvidenceSourceContext()
    const diagnosticsBoundary = liveSourceContext.sourceBoundaries.get(
      normalizePathKey(desktopDiagnostics),
    )
    assert.equal(diagnosticsBoundary.existed, true)
    assert.equal(diagnosticsBoundary.startOffset, fs.statSync(desktopDiagnostics).size)
    runtime.stop()
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('falls back to the helper-owned diagnostics file when desktop diagnostics is absent', () => {
  const userDataDir = path.join(os.tmpdir(), 'tos-helper-diagnostics-fallback')
  assert.equal(
    resolveDesktopDiagnosticsLogPath({
      userDataDir,
      appDataDir: path.join(os.tmpdir(), 'tos-missing-desktop-appdata'),
    }),
    path.join(userDataDir, 'logs', 'diagnostics.jsonl'),
  )
})

test('maps the fixed helper and automation sources to the newest trusted AppData log files', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-helper-log-layout-'))
  const appDataDir = path.join(directory, 'roaming')
  const userDataDir = path.join(directory, 'isolated-helper-data')
  const helperLogs = path.join(appDataDir, 'TOS-Automation-Helper', 'logs')
  const legacyLogs = path.join(appDataDir, 'tms-integration-tool', 'logs')
  fs.mkdirSync(helperLogs, { recursive: true })
  fs.mkdirSync(legacyLogs, { recursive: true })
  try {
    const oldLauncher = path.join(legacyLogs, 'automation-launcher.log')
    const currentLauncher = path.join(helperLogs, 'automation-launcher.log')
    const diagnostics = path.join(legacyLogs, 'diagnostics.jsonl')
    const backend = path.join(legacyLogs, 'backend.log')
    const shipping = path.join(helperLogs, 'shipping-automation-demo.log')
    const microsoft = path.join(helperLogs, 'microsoft-login-n8n-demo.log')
    const dispatch = path.join(helperLogs, 'dispatch-automation.log')
    for (const filePath of [oldLauncher, currentLauncher, diagnostics, backend, shipping, microsoft, dispatch]) {
      fs.writeFileSync(filePath, '2026-08-30T03:30:00.000Z helper log\n')
    }
    fs.utimesSync(oldLauncher, new Date('2026-08-29T00:00:00.000Z'), new Date('2026-08-29T00:00:00.000Z'))
    fs.utimesSync(currentLauncher, new Date('2026-08-30T00:00:00.000Z'), new Date('2026-08-30T00:00:00.000Z'))

    const context = resolveTrustedLogSourceContext({
      userDataDir,
      appDataDir,
      automationEntries: [
        { id: 'shipping-automation-demo', name: 'Shipping' },
        { id: 'microsoft-login-n8n-demo', name: 'Microsoft Login' },
        { id: 'dispatch-automation', name: 'Dispatch' },
      ],
    })

    assert.equal(context.launcherLogPath, currentLauncher)
    assert.equal(context.diagnosticsLogPath, diagnostics)
    assert.equal(context.backendLogPath, backend)
    assert.deepEqual(
      context.automationEntries.map((entry) => entry.logPath),
      [shipping, microsoft, dispatch],
    )
    assert.equal(context.allowedSourcePaths.includes(helperLogs), false)
    assert.equal(context.allowedSourcePaths.includes(legacyLogs), false)
    assert.equal(context.allowedSourcePaths.every((filePath) => path.isAbsolute(filePath)), true)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('local opt-in reads the installed Helper fixed logs while the default keeps isolated data', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-local-installed-helper-logs-'))
  const appDataDir = path.join(directory, 'roaming')
  const userDataDir = path.join(directory, 'isolated-helper-data')
  const installedLogsDir = path.join(appDataDir, 'TOS-Automation-Helper', 'logs')
  const ignoredCallerDirectory = path.join(directory, 'caller-shaped-logs')
  const logNames = [
    'automation-launcher.log',
    'dispatch-automation.log',
    'microsoft-login-n8n-demo.log',
    'shipping-automation-demo.log',
    'shipping-automation-demo-local-cache.err.log',
    'shipping-automation-demo-local-cache.out.log',
  ]
  fs.mkdirSync(installedLogsDir, { recursive: true })
  fs.mkdirSync(ignoredCallerDirectory, { recursive: true })
  try {
    for (const filename of logNames) fs.writeFileSync(path.join(installedLogsDir, filename), `${filename}\n`)
    fs.writeFileSync(path.join(ignoredCallerDirectory, 'attacker.log'), 'must stay outside the source context\n')

    const defaultContext = resolveTrustedLogSourceContext({
      userDataDir,
      appDataDir,
      logsDir: ignoredCallerDirectory,
      automationEntries: [],
    })
    assert.equal(defaultContext.logsDir, path.join(userDataDir, 'logs'))

    const localContext = resolveTrustedLogSourceContext({
      userDataDir,
      appDataDir,
      logsDir: ignoredCallerDirectory,
      useInstalledHelperLogs: true,
      automationEntries: [],
    })
    assert.equal(localContext.logsDir, installedLogsDir)
    assert.deepEqual(
      new Set(localContext.allowedSourcePaths
        .filter((filePath) => fs.existsSync(filePath))
        .map((filePath) => path.basename(filePath))),
      new Set(logNames),
    )
    assert.equal(
      localContext.allowedSourcePaths.every((filePath) => path.dirname(filePath) === installedLogsDir),
      true,
    )
    assert.equal(localContext.allowedSourcePaths.some((filePath) => filePath.includes('caller-shaped-logs')), false)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('enumerates every ordinary direct-child log with collision-resistant logical ids', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-helper-dynamic-logs-'))
  const logsDir = path.join(directory, 'logs')
  const nestedDir = path.join(logsDir, 'nested')
  fs.mkdirSync(nestedDir, { recursive: true })
  const directLogNames = ['a b.log', 'ab.log', '运行日志.log', 'UPPER.LOG']
  try {
    for (const filename of directLogNames) {
      fs.writeFileSync(path.join(logsDir, filename), `${filename}\n`)
    }
    fs.writeFileSync(path.join(logsDir, 'not-a-log.txt'), 'ignored\n')
    fs.writeFileSync(path.join(nestedDir, 'nested.log'), 'ignored\n')
    fs.mkdirSync(path.join(logsDir, 'directory.log'))

    const context = resolveTrustedLogSourceContext({
      userDataDir: directory,
      appDataDir: path.join(directory, 'unused-appdata'),
      automationEntries: [],
    })
    const discovered = context.automationEntries.filter((entry) => entry.discoveredLog)

    assert.deepEqual(
      new Set(discovered.map((entry) => path.basename(entry.logPath))),
      new Set(directLogNames),
    )
    assert.equal(discovered.every((entry) => path.dirname(entry.logPath) === logsDir), true)
    assert.equal(discovered.every((entry) => /^local-log-[a-f0-9]{64}$/.test(entry.id)), true)
    assert.equal(new Set(discovered.map((entry) => entry.id)).size, directLogNames.length)
    assert.notEqual(componentForLogFilename('a b.log'), componentForLogFilename('ab.log'))
    assert.notEqual(componentForLogFilename('\u00e9.log'), componentForLogFilename('e\u0301.log'))
    assert.equal(context.allowedSourcePaths.includes(logsDir), false)
    assert.equal(context.allowedSourcePaths.some((entry) => entry.endsWith('nested.log')), false)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('allows 22 MiB outbound evidence requests while retaining a 3 MiB inbound response cap', async () => {
  const mebibyte = 1024 * 1024
  const authorizationContext = { authorization: `Helper ${'a'.repeat(16)}` }
  const fetchCalls = []
  let responseFactory = () => responseStub('{}')
  const requestBackend = createRunObserverBackendRequest({
    backendBaseUrl: new URL('https://tos.example.test/tos/desktop-api'),
    fetchImpl: async (target, options) => {
      fetchCalls.push({ target: target.toString(), options })
      return responseFactory()
    },
  })

  const accepted = await requestBackend({
    method: 'POST',
    path: '/api/run-observer/evidence-responses?instanceId=helper-1',
    body: { content: 'x'.repeat(4 * mebibyte) },
  }, authorizationContext)
  assert.equal(accepted.ok, true)
  assert.equal(fetchCalls.length, 1)
  assert.ok(Buffer.byteLength(fetchCalls[0].options.body, 'utf8') > 3 * mebibyte)

  const rejectedOutbound = await requestBackend({
    method: 'POST',
    path: '/api/run-observer/evidence-responses?instanceId=helper-1',
    body: { content: 'x'.repeat(22 * mebibyte) },
  }, authorizationContext)
  assert.equal(rejectedOutbound, null)
  assert.equal(fetchCalls.length, 1)

  let largeBodyRead = false
  responseFactory = () => responseStub('', {
    contentLength: String(3 * mebibyte + 1),
    onText: () => { largeBodyRead = true },
  })
  assert.equal(await requestBackend({
    method: 'GET',
    path: '/api/run-observer/evidence-requests/poll?instanceId=helper-1',
  }, authorizationContext), null)
  assert.equal(largeBodyRead, false)

  responseFactory = () => responseStub('x'.repeat(3 * mebibyte + 1))
  assert.equal(await requestBackend({
    method: 'GET',
    path: '/api/run-observer/evidence-requests/poll?instanceId=helper-1',
  }, authorizationContext), null)
})

function responseStub(bodyText, options = {}) {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    headers: {
      get: (name) => name.toLowerCase() === 'content-length'
        ? (options.contentLength ?? null)
        : null,
    },
    text: async () => {
      options.onText?.()
      return bodyText
    },
  }
}

test('persists one immutable source offset per account binding without storing local paths', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-helper-binding-boundary-'))
  const runObserverDir = path.join(directory, 'run-observer')
  const logPath = path.join(directory, 'logs', 'automation-launcher.log')
  fs.mkdirSync(path.dirname(logPath), { recursive: true })
  fs.writeFileSync(logPath, 'historical line\n')
  try {
    const options = {
      runObserverDir,
      bindingSession: { storageKey: 'a'.repeat(32) },
      sourceContext: {
        allowedSourcePaths: [logPath],
        candidateSourcePaths: [logPath],
      },
    }
    const first = attachBindingLogBoundaries(options)
    const firstBoundary = first.sourceBoundaries.get(normalizePathKey(logPath))
    fs.appendFileSync(logPath, 'new line\n')
    const second = attachBindingLogBoundaries(options)
    const secondBoundary = second.sourceBoundaries.get(normalizePathKey(logPath))
    const laterLogPath = path.join(directory, 'logs', 'later-module.log')
    fs.writeFileSync(laterLogPath, 'later module baseline\n')
    const expanded = attachBindingLogBoundaries({
      ...options,
      sourceContext: {
        allowedSourcePaths: [logPath, laterLogPath],
        candidateSourcePaths: [logPath, laterLogPath],
      },
    })

    assert.equal(firstBoundary.startOffset, Buffer.byteLength('historical line\n'))
    assert.deepEqual(secondBoundary, firstBoundary)
    assert.equal(
      expanded.sourceBoundaries.get(normalizePathKey(laterLogPath)).startOffset,
      Buffer.byteLength('later module baseline\n'),
    )
    const descriptorPath = path.join(
      runObserverDir,
      'binding-sessions',
      `${options.bindingSession.storageKey}.sources.json`,
    )
    const descriptor = fs.readFileSync(descriptorPath, 'utf8')
    assert.equal(descriptor.includes(directory), false)
    assert.equal(descriptor.includes(logPath), false)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

async function waitForCondition(predicate) {
  const deadline = Date.now() + 2000
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('condition was not reached')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

test('helper-only package explicitly carries and starts the trusted identity runtime', () => {
  const electronRoot = path.resolve(__dirname, '..')
  const mainSource = fs.readFileSync(path.join(electronRoot, 'main-simple.js'), 'utf8')
  const serverSource = fs.readFileSync(path.join(electronRoot, 'automation-launcher', 'server.js'), 'utf8')
  const nsisBuilder = fs.readFileSync(path.join(electronRoot, 'scripts', 'build-automation-helper-nsis-installer.ps1'), 'utf8')
  const portableBuilder = fs.readFileSync(path.join(electronRoot, 'scripts', 'build-automation-helper-installer.ps1'), 'utf8')
  assert.match(serverSource, /createTrustedDeviceRuntime/)
  assert.match(serverSource, /trustedDeviceRuntime\.start\(\)/)
  assert.match(serverSource, /\/api\/trusted-device\/pairing/)
  assert.match(serverSource, /\/api\/trusted-device\/pairing\/complete/)
  assert.match(mainSource, /appVersion:\s*readAutomationHelperVersion\(\)\s*\|\|\s*app\.getVersion\(\)/)
  for (const builder of [nsisBuilder, portableBuilder]) {
    assert.match(builder, /trusted-device-identity\.js/)
    assert.match(builder, /\$DpapiBridgeSourcePath = Join-Path \$PSScriptRoot "automation-helper-dpapi-bridge\.cs"/)
    assert.match(builder, /\$DpapiBridgeExePath = Join-Path \$PayloadRoot "TOS-Automation-Helper-Dpapi\.exe"/)
    assert.match(builder, /& \$Csc \/nologo \/target:exe \/platform:anycpu \/reference:System\.Security\.dll \/out:\$DpapiBridgeExePath \$DpapiBridgeSourcePath/)
    assert.match(builder, /Require-Path \$DpapiBridgeExePath "automation helper DPAPI bridge exe"/)
    assert.match(builder, /automation-launcher\\server\.js/)
    assert.match(builder, /packaged automation launcher server/)
    assert.match(builder, /packaged automation helper DPAPI adapter/)
    assert.match(builder, /automation-helper-startup\.log/)
    assert.match(builder, /ShouldNotify\(args\)/)
  }
})
