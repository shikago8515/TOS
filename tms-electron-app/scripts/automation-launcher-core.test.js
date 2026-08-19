const assert = require('assert')
const crypto = require('crypto')
const { EventEmitter } = require('events')
const fs = require('fs')
const http = require('http')
const { execFileSync, spawn } = require('child_process')
const net = require('net')
const os = require('os')
const path = require('path')
const test = require('node:test')

const {
  cancelAutomationRun,
  DEFAULT_AUTOMATION_MODULE_MANIFEST_URL,
  getAutomationAppById,
  getAutomationAppIdentityConflict,
  getAutomationApps,
  isAutomationAppHealthForApp,
  isRunningAutomationAppOutdated,
  isValidPackageSha256,
  launchAutomationApp,
  resolvePlaywrightHost,
  resolveTrustedAutomationModuleManifestUrl,
  shouldAutoStopUnmanagedAutomationApp,
  shouldReuseRunningAutomationApp,
  stopAutomationApp,
  syncAutomationModules,
} = require('../automation-launcher/core')

test('automation launcher defaults module hot update to the reachable public API', () => {
  assert.equal(
    DEFAULT_AUTOMATION_MODULE_MANIFEST_URL,
    'https://ai.tomwell.net:56130/tos/desktop-api/api/system/config/automation-modules',
  )
})

test('automation launcher accepts only trusted TOS module manifest endpoints from pages', () => {
  const trustedUrls = [
    ['https://ai.tomwell.net:56130/api/system/config/automation-modules', 'https://ai.tomwell.net:56130/tos/desktop-api/api/system/config/automation-modules'],
    ['https://ai.tomwell.net:56130/tos/desktop-api/api/system/config/automation-modules', 'https://ai.tomwell.net:56130/tos/desktop-api/api/system/config/automation-modules'],
    ['http://218.240.184.58/api/system/config/automation-modules', 'http://218.240.184.58/tos/desktop-api/api/system/config/automation-modules'],
    ['http://218.240.184.58/tos/desktop-api/api/system/config/automation-modules', 'http://218.240.184.58/tos/desktop-api/api/system/config/automation-modules'],
    ['http://172.16.48.208/api/system/config/automation-modules', 'http://172.16.48.208/tos/desktop-api/api/system/config/automation-modules'],
    ['http://172.16.48.208/tos/desktop-api/api/system/config/automation-modules', 'http://172.16.48.208/tos/desktop-api/api/system/config/automation-modules'],
    ['http://172.16.8.13/api/system/config/automation-modules', 'http://172.16.8.13/tos/desktop-api/api/system/config/automation-modules'],
    ['http://172.16.8.13/tos/desktop-api/api/system/config/automation-modules', 'http://172.16.8.13/tos/desktop-api/api/system/config/automation-modules'],
  ]

  for (const [trustedUrl, expectedUrl] of trustedUrls) {
    assert.equal(resolveTrustedAutomationModuleManifestUrl(trustedUrl), expectedUrl)
    assert.equal(resolveTrustedAutomationModuleManifestUrl(`${trustedUrl}/?cache=old#fragment`), expectedUrl)
  }

  const rejectedUrls = [
    'https://example.com/api/system/config/automation-modules',
    'https://example.com/tos/desktop-api/api/system/config/automation-modules',
    'http://218.240.184.58/api/system/config/installer-versions',
    'http://218.240.184.58/tos/desktop-api/api/system/config/installer-versions',
    'http://218.240.184.58/other/api/system/config/automation-modules',
    'http://user:secret@218.240.184.58/api/system/config/automation-modules',
    'https://218.240.184.58/api/system/config/automation-modules',
    'https://218.240.184.58/tos/desktop-api/api/system/config/automation-modules',
    'file:///C:/tmp/automation-modules.json',
    'not-a-url',
  ]

  for (const rejectedUrl of rejectedUrls) {
    assert.equal(resolveTrustedAutomationModuleManifestUrl(rejectedUrl), '')
  }
})

test('automation launcher validates remote package SHA-256 checksums', () => {
  assert.equal(isValidPackageSha256('a'.repeat(64)), true)
  assert.equal(isValidPackageSha256('A'.repeat(64)), true)
  assert.equal(isValidPackageSha256(''), false)
  assert.equal(isValidPackageSha256('a'.repeat(63)), false)
  assert.equal(isValidPackageSha256('g'.repeat(64)), false)
})

test('automation launcher extracts hot-update packages from a short OS temp path', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '..', 'automation-launcher', 'core.js'),
    'utf8',
  )

  assert.match(source, /mkdtemp\(path\.join\(os\.tmpdir\(\), 'tos-am-'\)\)/)
  assert.doesNotMatch(source, /path\.join\(moduleDir, `\.tmp-/)
  assert.match(source, /moveDirectory\(extractedAppDir, finalAppDir\)/)
  assert.match(source, /execFileAsync\('tar\.exe'/)
  assert.match(source, /Expand-Archive -LiteralPath/)
})

test('automation launcher defaults executor host to loopback and honors explicit overrides', () => {
  assert.equal(resolvePlaywrightHost({}, {}), '127.0.0.1')
  assert.equal(resolvePlaywrightHost({}, { TMS_PLAYWRIGHT_HOST: '127.0.0.2' }), '127.0.0.2')
  assert.equal(resolvePlaywrightHost({
    baseEnv: { TMS_PLAYWRIGHT_HOST: '127.0.0.3' },
  }, {
    TMS_PLAYWRIGHT_HOST: '127.0.0.2',
  }), '127.0.0.3')
})

test('automation launcher detects an older executor occupying the selected app port', () => {
  const selected = {
    id: 'shipping-automation-demo',
    version: '1.0.0-beta.3.40',
    packageSha256: 'a'.repeat(64),
  }

  assert.equal(isRunningAutomationAppOutdated(selected, {
    ok: true,
    appId: 'shipping-automation-demo',
    moduleVersion: '1.0.0-beta.3.33',
  }), true)
  assert.equal(isRunningAutomationAppOutdated(selected, {
    ok: true,
    appId: 'shipping-automation-demo',
    moduleVersion: '1.0.0-beta.3.40',
    moduleSha256: 'a'.repeat(64),
  }), false)
  assert.equal(isRunningAutomationAppOutdated(selected, {
    ok: true,
    appId: 'shipping-automation-demo',
    moduleVersion: '1.0.0-beta.3.40',
    moduleSha256: 'b'.repeat(64),
  }), true)
})

test('automation launcher can reclaim an idle unmanaged Infor Nexus executor on fixed port 3003', () => {
  assert.equal(shouldAutoStopUnmanagedAutomationApp({
    id: 'shipping-automation-demo',
    defaultPort: 3003,
  }, {
    ok: true,
    owner: 'external-web-helper',
    port: 3003,
  }), true)

  assert.equal(shouldAutoStopUnmanagedAutomationApp({
    id: 'dispatch-automation',
    defaultPort: 3003,
  }, {
    ok: true,
    appId: 'shipping-automation-demo',
    port: 3003,
  }), true)
})

test('automation launcher does not reuse an unidentified process on fixed port 3003', () => {
  const selectedApp = {
    id: 'shipping-automation-demo',
    defaultPort: 3003,
    source: 'bundled',
  }

  assert.equal(shouldReuseRunningAutomationApp(selectedApp, {
    ok: true,
    owner: 'external-web-helper',
    port: 3003,
  }), false)

  assert.equal(shouldReuseRunningAutomationApp(selectedApp, {
    ok: true,
    appId: 'shipping-automation-demo',
    port: 3003,
  }), true)
})

test('automation launcher isolates apps that share fixed port 3003 by app id', () => {
  const dispatchApp = {
    id: 'dispatch-automation',
    defaultPort: 3003,
  }
  const shippingHealth = {
    ok: true,
    appId: 'shipping-automation-demo',
    port: 3003,
    busy: true,
    activeRunCount: 1,
    activeRun: {
      action: 'run-xinlongtai-shipping-file',
    },
  }

  assert.equal(isAutomationAppHealthForApp(dispatchApp, shippingHealth), false)
  assert.equal(isAutomationAppHealthForApp(dispatchApp, {
    ...shippingHealth,
    appId: 'dispatch-automation',
  }), true)
  assert.equal(isAutomationAppHealthForApp(dispatchApp, {
    ok: true,
    port: 3003,
  }), false)

  const conflict = getAutomationAppIdentityConflict(dispatchApp, shippingHealth)
  assert.equal(conflict.code, 'AUTOMATION_APP_PORT_BUSY')
  assert.equal(conflict.requestedAppId, 'dispatch-automation')
  assert.equal(conflict.runningAppId, 'shipping-automation-demo')
  assert.equal(conflict.port, 3003)
  assert.equal(conflict.busy, true)
  assert.equal(conflict.activeRun.action, 'run-xinlongtai-shipping-file')
})

test('automation launcher preserves unidentified health compatibility on non-shared ports', () => {
  assert.equal(isAutomationAppHealthForApp({
    id: 'other-helper',
    defaultPort: 3004,
  }, {
    ok: true,
    port: 3004,
  }), true)
})

test('automation launcher keeps existing reuse behavior unchanged on other ports', () => {
  assert.equal(shouldReuseRunningAutomationApp({
    id: 'other-helper',
    defaultPort: 3004,
    source: 'bundled',
  }, {
    ok: true,
    owner: 'external-web-helper',
    port: 3004,
  }), true)
})

test('automation launcher normal startup never reclaims unmanaged executors on other ports', () => {
  assert.equal(shouldAutoStopUnmanagedAutomationApp({
    id: 'shipping-automation-demo',
    defaultPort: 3004,
  }, {
    ok: true,
    owner: 'external-web-helper',
    port: 3004,
  }), false)

  assert.equal(shouldAutoStopUnmanagedAutomationApp({
    id: 'unrelated-automation',
    defaultPort: 3003,
  }, {
    ok: true,
    owner: 'external-web-helper',
    port: 3003,
  }), false)
})

test('automation launcher app info includes required helper version', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-launcher-app-info-'))
  const automationAppRoot = path.join(root, 'automation-apps')
  const appDir = path.join(automationAppRoot, 'demo-app')
  fs.mkdirSync(path.join(appDir, 'bin'), { recursive: true })
  fs.writeFileSync(path.join(appDir, 'bin', 'start.js'), '')
  fs.writeFileSync(
    path.join(automationAppRoot, 'registry.json'),
    JSON.stringify([
      {
        id: 'demo-app',
        name: 'Demo App',
        version: '0.9.8-beta.3.28',
        requiredHelperVersion: '0.9.8-beta.3.27',
        appDir: 'demo-app',
        entry: 'bin/start.js',
        defaultPort: 3999,
      },
    ], null, 2),
  )

  const apps = await getAutomationApps({
    automationAppRoot,
    processMap: new Map(),
  })

  assert.equal(apps.length, 1)
  assert.equal(apps[0].requiredHelperVersion, '0.9.8-beta.3.27')
})

test('automation launcher cancels an active automation run by run id', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-launcher-cancel-run-'))
  const automationAppRoot = path.join(root, 'automation-apps')
  const appDir = path.join(automationAppRoot, 'demo-app')
  const port = await getFreePort()
  let cancelBody = null

  fs.mkdirSync(path.join(appDir, 'bin'), { recursive: true })
  fs.writeFileSync(path.join(appDir, 'bin', 'start.js'), '')
  fs.writeFileSync(
    path.join(automationAppRoot, 'registry.json'),
    JSON.stringify([
      {
        id: 'demo-app',
        name: 'Demo App',
        version: '1.0.0',
        appDir: 'demo-app',
        entry: 'bin/start.js',
        defaultPort: port,
      },
    ], null, 2),
  )

  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true }))
      return
    }

    if (req.method === 'POST' && req.url === '/api/runs/run-123/cancel') {
      let body = ''
      req.setEncoding('utf8')
      req.on('data', (chunk) => {
        body += chunk
      })
      req.on('end', () => {
        cancelBody = JSON.parse(body)
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({
          ok: true,
          success: true,
          cancelRequested: true,
          runId: 'run-123',
        }))
      })
      return
    }

    res.writeHead(404)
    res.end()
  })

  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
  try {
    const result = await cancelAutomationRun('demo-app', 'run-123', {
      automationAppRoot,
    })

    assert.equal(result.success, true)
    assert.equal(result.ok, true)
    assert.equal(result.runId, 'run-123')
    assert.deepEqual(cancelBody, {
      reason: 'desktop-child-browser-stop',
      runId: 'run-123',
    })
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('automation launcher prefers cached automation module over bundled app', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-launcher-module-cache-'))
  const automationAppRoot = path.join(root, 'automation-apps')
  const userDataDir = path.join(root, 'user-data')
  const bundledAppDir = path.join(automationAppRoot, 'demo-app')
  const cachedAppDir = path.join(
    userDataDir,
    'automation-module-cache',
    'demo-app',
    '1.1.0',
    'app',
  )

  fs.mkdirSync(path.join(bundledAppDir, 'bin'), { recursive: true })
  fs.writeFileSync(path.join(bundledAppDir, 'bin', 'start.js'), '')
  fs.writeFileSync(
    path.join(automationAppRoot, 'registry.json'),
    JSON.stringify([
      {
        id: 'demo-app',
        name: 'Demo App',
        version: '1.0.0',
        appDir: 'demo-app',
        entry: 'bin/start.js',
        defaultPort: 3999,
      },
    ], null, 2),
  )

  fs.mkdirSync(path.join(cachedAppDir, 'bin'), { recursive: true })
  fs.writeFileSync(path.join(cachedAppDir, 'bin', 'start.js'), '')
  fs.writeFileSync(
    path.join(userDataDir, 'automation-module-cache', 'demo-app', 'current.json'),
    JSON.stringify({
      id: 'demo-app',
      name: 'Demo App',
      version: '1.1.0',
      entry: 'bin/start.js',
      defaultPort: 3999,
      versionSegment: '1.1.0',
      baseDir: path.join('1.1.0', 'app'),
      sha256: 'b'.repeat(64),
      installedAt: '2026-06-26T02:00:00.000Z',
    }, null, 2),
  )

  const options = {
    automationAppRoot,
    userDataDir,
    processMap: new Map(),
  }
  const apps = await getAutomationApps(options)
  const app = getAutomationAppById('demo-app', options)

  assert.equal(apps.length, 1)
  assert.equal(apps[0].version, '1.1.0')
  assert.equal(apps[0].moduleSource, 'remote-cache')
  assert.equal(app.version, '1.1.0')
  assert.equal(app.moduleSource, 'remote-cache')
  assert(app.entryPath.includes(path.join('automation-module-cache', 'demo-app', '1.1.0', 'app')))

  const bundledOptions = { ...options, preferBundled: true }
  const bundledApps = await getAutomationApps(bundledOptions)
  const bundledApp = getAutomationAppById('demo-app', bundledOptions)

  assert.equal(bundledApps[0].version, '1.0.0')
  assert.equal(bundledApps[0].moduleSource, 'bundled')
  assert.equal(bundledApp.version, '1.0.0')
  assert.equal(bundledApp.moduleSource, 'bundled')
  assert(bundledApp.entryPath.includes(path.join('automation-apps', 'demo-app')))
})

test('automation launcher injects helper version and Playwright host when starting an app', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-launcher-helper-env-'))
  const automationAppRoot = path.join(root, 'automation-apps')
  const userDataDir = path.join(root, 'user-data')
  const appDir = path.join(automationAppRoot, 'demo-app')
  const port = await getFreePort()
  const processMap = new Map()

  fs.mkdirSync(path.join(appDir, 'bin'), { recursive: true })
  fs.writeFileSync(
    path.join(appDir, 'bin', 'start.js'),
    [
      "const fs = require('fs')",
      "const http = require('http')",
      "const path = require('path')",
      "const dataDir = process.env.TMS_PLAYWRIGHT_DATA_DIR",
      "fs.mkdirSync(dataDir, { recursive: true })",
      "fs.writeFileSync(path.join(dataDir, 'helper-version.txt'), process.env.TOS_AUTOMATION_HELPER_VERSION || '')",
      "fs.writeFileSync(path.join(dataDir, 'playwright-host.txt'), process.env.TMS_PLAYWRIGHT_HOST || '')",
      "const server = http.createServer((req, res) => {",
      "  if (req.url === '/api/health') {",
      "    res.writeHead(200, { 'Content-Type': 'application/json' })",
      "    res.end(JSON.stringify({ ok: true }))",
      "    return",
      "  }",
      "  res.writeHead(404)",
      "  res.end()",
      "})",
      "server.listen(Number(process.env.TMS_PLAYWRIGHT_PORT), '127.0.0.1')",
      "process.on('SIGTERM', () => server.close(() => process.exit(0)))",
      "process.on('SIGINT', () => server.close(() => process.exit(0)))",
    ].join('\n'),
  )
  fs.writeFileSync(
    path.join(automationAppRoot, 'registry.json'),
    JSON.stringify([
      {
        id: 'demo-app',
        name: 'Demo App',
        version: '0.9.8-beta.3.28',
        appDir: 'demo-app',
        entry: 'bin/start.js',
        defaultPort: port,
      },
    ], null, 2),
  )

  try {
    const result = await launchAutomationApp('demo-app', {
      automationAppRoot,
      userDataDir,
      processMap,
      processExecPath: process.execPath,
      helperVersion: '0.9.8-beta.3.19',
      baseEnv: { TMS_PLAYWRIGHT_HOST: '127.0.0.2' },
    })

    assert.equal(result.success, true)
    assert.equal(
      fs.readFileSync(path.join(userDataDir, 'automation-apps', 'demo-app', 'helper-version.txt'), 'utf8'),
      '0.9.8-beta.3.19',
    )
    assert.equal(
      fs.readFileSync(path.join(userDataDir, 'automation-apps', 'demo-app', 'playwright-host.txt'), 'utf8'),
      '127.0.0.2',
    )
  } finally {
    await stopTestAutomationProcesses(processMap)
  }
})

test('automation launcher shares one readiness wait across concurrent starts', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-launcher-concurrent-start-'))
  const automationAppRoot = path.join(root, 'automation-apps')
  const userDataDir = path.join(root, 'user-data')
  const appDir = path.join(automationAppRoot, 'demo-app')
  const port = await getFreePort()
  const processMap = new Map()

  fs.mkdirSync(path.join(appDir, 'bin'), { recursive: true })
  fs.writeFileSync(
    path.join(appDir, 'bin', 'start.js'),
    [
      "const fs = require('fs')",
      "const http = require('http')",
      "const path = require('path')",
      "const marker = path.join(process.env.TMS_PLAYWRIGHT_DATA_DIR, 'starts.txt')",
      "fs.mkdirSync(path.dirname(marker), { recursive: true })",
      "fs.appendFileSync(marker, 'started\\n')",
      "const server = http.createServer((req, res) => {",
      "  if (req.url === '/api/health') {",
      "    res.writeHead(200, { 'Content-Type': 'application/json' })",
      "    res.end(JSON.stringify({ ok: true }))",
      "    return",
      "  }",
      "  res.writeHead(404)",
      "  res.end()",
      "})",
      "setTimeout(() => server.listen(Number(process.env.TMS_PLAYWRIGHT_PORT), '127.0.0.1'), 500)",
      "process.on('SIGTERM', () => server.close(() => process.exit(0)))",
      "process.on('SIGINT', () => server.close(() => process.exit(0)))",
    ].join('\n'),
  )
  fs.writeFileSync(
    path.join(automationAppRoot, 'registry.json'),
    JSON.stringify([
      {
        id: 'demo-app',
        name: 'Demo App',
        version: '1.0.0',
        appDir: 'demo-app',
        entry: 'bin/start.js',
        defaultPort: port,
      },
    ], null, 2),
  )

  const options = {
    automationAppRoot,
    userDataDir,
    processMap,
    processExecPath: process.execPath,
  }

  try {
    const first = launchAutomationApp('demo-app', options)
    const second = launchAutomationApp('demo-app', options)

    assert.equal(first, second)
    const [firstResult, secondResult] = await Promise.all([first, second])
    assert.equal(firstResult.success, true)
    assert.equal(secondResult.success, true)

    const starts = fs
      .readFileSync(path.join(userDataDir, 'automation-apps', 'demo-app', 'starts.txt'), 'utf8')
      .trim()
      .split(/\r?\n/)
    assert.equal(starts.length, 1)
  } finally {
    await stopTestAutomationProcesses(processMap)
  }
})

test('automation launcher skips remote manifest checks during normal fast start', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-launcher-fast-start-'))
  const automationAppRoot = path.join(root, 'automation-apps')
  const userDataDir = path.join(root, 'user-data')
  const appDir = path.join(automationAppRoot, 'demo-app')
  const port = await getFreePort()
  const processMap = new Map()

  fs.mkdirSync(path.join(appDir, 'bin'), { recursive: true })
  fs.writeFileSync(
    path.join(appDir, 'bin', 'start.js'),
    [
      "const http = require('http')",
      "const server = http.createServer((req, res) => {",
      "  if (req.url === '/api/health') {",
      "    res.writeHead(200, { 'Content-Type': 'application/json' })",
      "    res.end(JSON.stringify({ ok: true }))",
      "    return",
      "  }",
      "  res.writeHead(404)",
      "  res.end()",
      "})",
      "server.listen(Number(process.env.TMS_PLAYWRIGHT_PORT), '127.0.0.1')",
      "process.on('SIGTERM', () => server.close(() => process.exit(0)))",
      "process.on('SIGINT', () => server.close(() => process.exit(0)))",
    ].join('\n'),
  )
  fs.writeFileSync(
    path.join(automationAppRoot, 'registry.json'),
    JSON.stringify([
      {
        id: 'demo-app',
        name: 'Demo App',
        version: '1.0.0',
        appDir: 'demo-app',
        entry: 'bin/start.js',
        defaultPort: port,
      },
    ], null, 2),
  )

  try {
    const result = await launchAutomationApp('demo-app', {
      automationAppRoot,
      userDataDir,
      processMap,
      processExecPath: process.execPath,
      automationModuleManifestUrl: 'http://127.0.0.1:9/manifest',
      moduleManifestTimeoutMs: 2000,
    })

    assert.equal(result.success, true)
    assert.equal(result.source, 'bundled')
  } finally {
    await stopTestAutomationProcesses(processMap)
  }
})

test('automation launcher rejects remote modules without a valid 64-character SHA-256', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-launcher-invalid-sha-'))
  const automationAppRoot = path.join(root, 'automation-apps')
  const userDataDir = path.join(root, 'user-data')
  const remoteAppDir = path.join(root, 'remote-app')
  const zipPath = path.join(root, 'demo-app.zip')
  const port = await getFreePort()
  const processMap = new Map()

  for (const appId of ['missing-sha-app', 'invalid-sha-app']) {
    const bundledAppDir = path.join(automationAppRoot, appId)
    fs.mkdirSync(path.join(bundledAppDir, 'bin'), { recursive: true })
    fs.writeFileSync(path.join(bundledAppDir, 'bin', 'start.js'), '')
  }
  fs.writeFileSync(
    path.join(automationAppRoot, 'registry.json'),
    JSON.stringify([
      {
        id: 'missing-sha-app',
        name: 'Missing SHA App',
        version: '1.0.0',
        appDir: 'missing-sha-app',
        entry: 'bin/start.js',
        defaultPort: port,
      },
      {
        id: 'invalid-sha-app',
        name: 'Invalid SHA App',
        version: '1.0.0',
        appDir: 'invalid-sha-app',
        entry: 'bin/start.js',
        defaultPort: port,
      },
    ], null, 2),
  )

  fs.mkdirSync(path.join(remoteAppDir, 'bin'), { recursive: true })
  fs.writeFileSync(path.join(remoteAppDir, 'bin', 'start.js'), '')
  createZipFromDir(remoteAppDir, zipPath)
  const server = await startAutomationModuleServer({
    manifest: {
      ok: true,
      modules: [
        {
          id: 'missing-sha-app',
          version: '1.1.0',
          appDir: 'missing-sha-app',
          entry: 'bin/start.js',
          defaultPort: port,
          downloadPath: '/demo-app.zip',
        },
        {
          id: 'invalid-sha-app',
          version: '1.1.0',
          appDir: 'invalid-sha-app',
          entry: 'bin/start.js',
          defaultPort: port,
          downloadPath: '/demo-app.zip',
          sha256: 'g'.repeat(64),
        },
      ],
    },
    zipPath,
  })

  try {
    const result = await syncAutomationModules({
      automationAppRoot,
      userDataDir,
      processMap,
      automationModuleManifestUrl: `${server.url}/manifest`,
      helperVersion: '9.9.9',
    })

    assert.equal(result.ok, false)
    assert.equal(result.checked, 2)
    assert.equal(result.installed, 0)
    assert.equal(result.failed, 2)
    assert.deepEqual(result.modules.map((item) => item.status), ['failed', 'failed'])
    assert.match(result.error, /Automation module sync failed/)
    assert.match(result.error, /Missing SHA App/)
    assert.match(result.error, /valid 64-character SHA-256 checksum/)
    for (const moduleResult of result.modules) {
      assert.match(moduleResult.error, /valid 64-character SHA-256 checksum/)
    }
    assert.equal(fs.existsSync(path.join(userDataDir, 'automation-module-cache')), false)
  } finally {
    await stopTestAutomationProcesses(processMap)
    await server.close()
  }
})

test('automation launcher keeps two busy apps running and stops them independently', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-launcher-distinct-apps-'))
  const automationAppRoot = path.join(root, 'automation-apps')
  const userDataDir = path.join(root, 'user-data')
  const [ticketPort, autoAddPort] = await Promise.all([getFreePort(), getFreePort()])
  const processMap = new Map()
  const apps = [
    { id: 'ticket-owner-app', port: ticketPort },
    { id: 'infornexus-auto-add-app', port: autoAddPort },
  ]

  for (const automationApp of apps) {
    const appDir = path.join(automationAppRoot, automationApp.id)
    fs.mkdirSync(path.join(appDir, 'bin'), { recursive: true })
    fs.writeFileSync(
      path.join(appDir, 'bin', 'start.js'),
      [
        "const http = require('http')",
        "const appId = process.env.TOS_AUTOMATION_APP_ID",
        "const port = Number(process.env.TMS_PLAYWRIGHT_PORT)",
        "const server = http.createServer((req, res) => {",
        "  if (req.url === '/api/health') {",
        "    res.writeHead(200, { 'Content-Type': 'application/json' })",
        "    res.end(JSON.stringify({ ok: true, appId, port, busy: true, activeRunCount: 1 }))",
        "    return",
        "  }",
        "  res.writeHead(404)",
        "  res.end()",
        "})",
        "server.listen(port, '127.0.0.1')",
        "process.on('SIGTERM', () => server.close(() => process.exit(0)))",
        "process.on('SIGINT', () => server.close(() => process.exit(0)))",
      ].join('\n'),
    )
  }

  fs.writeFileSync(
    path.join(automationAppRoot, 'registry.json'),
    JSON.stringify(apps.map((automationApp) => ({
      id: automationApp.id,
      name: automationApp.id,
      version: '1.0.0',
      appDir: automationApp.id,
      entry: 'bin/start.js',
      defaultPort: automationApp.port,
    })), null, 2),
  )

  const options = {
    automationAppRoot,
    userDataDir,
    processMap,
    processExecPath: process.execPath,
  }

  try {
    const [ticketResult, autoAddResult] = await Promise.all([
      launchAutomationApp('ticket-owner-app', options),
      launchAutomationApp('infornexus-auto-add-app', options),
    ])

    assert.equal(ticketResult.success, true)
    assert.equal(autoAddResult.success, true)
    assert.notEqual(ticketResult.dataDir, autoAddResult.dataDir)
    assert.equal(processMap.size, 2)
    assert.equal(await requestHealthOk(`http://127.0.0.1:${ticketPort}/api/health`), true)
    assert.equal(await requestHealthOk(`http://127.0.0.1:${autoAddPort}/api/health`), true)

    const stopResult = stopAutomationApp('ticket-owner-app', options)
    assert.equal(stopResult.success, true)
    assert.equal(await waitForHealthToStop(`http://127.0.0.1:${ticketPort}/api/health`), true)
    assert.equal(await requestHealthOk(`http://127.0.0.1:${autoAddPort}/api/health`), true)
    assert.equal(processMap.has('ticket-owner-app'), false)
    assert.equal(processMap.has('infornexus-auto-add-app'), true)
  } finally {
    await stopTestAutomationProcesses(processMap)
  }
})

test('automation launcher normal sync skips an equal-version bundled module without downloading it', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-launcher-same-version-skip-'))
  const automationAppRoot = path.join(root, 'automation-apps')
  const userDataDir = path.join(root, 'user-data')
  const bundledAppDir = path.join(automationAppRoot, 'demo-app')
  const remoteAppDir = path.join(root, 'remote-app')
  const zipPath = path.join(root, 'demo-app.zip')
  const port = await getFreePort()

  fs.mkdirSync(path.join(bundledAppDir, 'bin'), { recursive: true })
  fs.writeFileSync(path.join(bundledAppDir, 'bin', 'start.js'), '')
  fs.writeFileSync(
    path.join(automationAppRoot, 'registry.json'),
    JSON.stringify([{
      id: 'demo-app',
      name: 'Demo App',
      version: '1.0.0',
      appDir: 'demo-app',
      entry: 'bin/start.js',
      defaultPort: port,
    }], null, 2),
  )

  fs.mkdirSync(path.join(remoteAppDir, 'bin'), { recursive: true })
  fs.writeFileSync(path.join(remoteAppDir, 'bin', 'start.js'), 'remote')
  createZipFromDir(remoteAppDir, zipPath)
  const sha256 = hashFile(zipPath)
  const server = await startAutomationModuleServer({
    manifest: {
      ok: true,
      modules: [{
        id: 'demo-app',
        name: 'Demo App',
        version: '1.0.0',
        appDir: 'demo-app',
        entry: 'bin/start.js',
        defaultPort: port,
        downloadPath: '/demo-app.zip',
        sha256,
      }],
    },
    zipPath,
  })

  try {
    const result = await syncAutomationModules({
      automationAppRoot,
      userDataDir,
      automationModuleManifestUrl: `${server.url}/manifest`,
      helperVersion: '9.9.9',
      forceUpdate: false,
    })

    assert.equal(result.ok, true)
    assert.equal(result.checked, 1)
    assert.equal(result.installed, 0)
    assert.equal(result.upToDate, 1)
    assert.equal(server.getZipRequestCount(), 0)
    assert.equal(fs.existsSync(path.join(userDataDir, 'automation-module-cache')), false)
  } finally {
    await server.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('automation launcher installs a remote module on explicit force update when same version has a different package sha', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-launcher-same-version-sha-'))
  const automationAppRoot = path.join(root, 'automation-apps')
  const userDataDir = path.join(root, 'user-data')
  const bundledAppDir = path.join(automationAppRoot, 'demo-app')
  const remoteAppDir = path.join(root, 'remote-app')
  const zipPath = path.join(root, 'demo-app.zip')
  const port = await getFreePort()
  const processMap = new Map()

  fs.mkdirSync(path.join(bundledAppDir, 'bin'), { recursive: true })
  fs.writeFileSync(path.join(bundledAppDir, 'bin', 'start.js'), '')
  fs.writeFileSync(
    path.join(automationAppRoot, 'registry.json'),
    JSON.stringify([
      {
        id: 'demo-app',
        name: 'Demo App',
        version: '1.0.0',
        appDir: 'demo-app',
        entry: 'bin/start.js',
        defaultPort: port,
      },
    ], null, 2),
  )

  fs.mkdirSync(path.join(remoteAppDir, 'bin'), { recursive: true })
  fs.writeFileSync(
    path.join(remoteAppDir, 'bin', 'start.js'),
    [
      "const fs = require('fs')",
      "const http = require('http')",
      "const path = require('path')",
      "const dataDir = process.env.TMS_PLAYWRIGHT_DATA_DIR",
      "fs.mkdirSync(dataDir, { recursive: true })",
      "fs.writeFileSync(path.join(dataDir, 'started-module-source.txt'), process.env.TOS_AUTOMATION_MODULE_SOURCE || '')",
      "fs.writeFileSync(path.join(dataDir, 'started-module-sha.txt'), process.env.TOS_AUTOMATION_MODULE_SHA256 || '')",
      "const server = http.createServer((req, res) => {",
      "  if (req.url === '/api/health') {",
      "    res.writeHead(200, { 'Content-Type': 'application/json' })",
      "    res.end(JSON.stringify({ ok: true, moduleVersion: process.env.TOS_AUTOMATION_MODULE_VERSION || '', moduleSha256: process.env.TOS_AUTOMATION_MODULE_SHA256 || '' }))",
      "    return",
      "  }",
      "  res.writeHead(404)",
      "  res.end()",
      "})",
      "server.listen(Number(process.env.TMS_PLAYWRIGHT_PORT), '127.0.0.1')",
      "process.on('SIGTERM', () => server.close(() => process.exit(0)))",
      "process.on('SIGINT', () => server.close(() => process.exit(0)))",
    ].join('\n'),
  )
  createZipFromDir(remoteAppDir, zipPath)
  const sha256 = hashFile(zipPath)
  const server = await startAutomationModuleServer({
    manifest: {
      ok: true,
      modules: [
        {
          id: 'demo-app',
          name: 'Demo App',
          version: '1.0.0',
          appDir: 'demo-app',
          entry: 'bin/start.js',
          defaultPort: port,
          downloadPath: '/demo-app.zip',
          sha256,
        },
      ],
    },
    zipPath,
  })

  try {
    const result = await launchAutomationApp('demo-app', {
      automationAppRoot,
      userDataDir,
      processMap,
      processExecPath: process.execPath,
      automationModuleManifestUrl: `${server.url}/manifest`,
      helperVersion: '9.9.9',
      forceUpdate: true,
    })

    assert.equal(result.success, true)
    assert.equal(result.source, 'remote-cache')
    assert.equal(
      fs.readFileSync(path.join(userDataDir, 'automation-apps', 'demo-app', 'started-module-source.txt'), 'utf8'),
      'remote-cache',
    )
    assert.equal(
      fs.readFileSync(path.join(userDataDir, 'automation-apps', 'demo-app', 'started-module-sha.txt'), 'utf8'),
      sha256,
    )
  } finally {
    await stopTestAutomationProcesses(processMap)
    await server.close()
  }
})

test('automation launcher syncs remote modules without starting apps', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-launcher-sync-modules-'))
  const automationAppRoot = path.join(root, 'automation-apps')
  const userDataDir = path.join(root, 'user-data')
  const bundledAppDir = path.join(automationAppRoot, 'demo-app')
  const remoteAppDir = path.join(root, 'remote-app')
  const zipPath = path.join(root, 'demo-app.zip')
  const port = await getFreePort()
  const processMap = new Map()

  fs.mkdirSync(path.join(bundledAppDir, 'bin'), { recursive: true })
  fs.writeFileSync(path.join(bundledAppDir, 'bin', 'start.js'), '')
  fs.writeFileSync(
    path.join(automationAppRoot, 'registry.json'),
    JSON.stringify([
      {
        id: 'demo-app',
        name: 'Demo App',
        version: '1.0.0',
        appDir: 'demo-app',
        entry: 'bin/start.js',
        defaultPort: port,
      },
    ], null, 2),
  )

  fs.mkdirSync(path.join(remoteAppDir, 'bin'), { recursive: true })
  fs.writeFileSync(path.join(remoteAppDir, 'bin', 'start.js'), '')
  createZipFromDir(remoteAppDir, zipPath)
  const sha256 = hashFile(zipPath)
  const server = await startAutomationModuleServer({
    manifest: {
      ok: true,
      modules: [
        {
          id: 'demo-app',
          name: 'Demo App',
          version: '1.1.0',
          appDir: 'demo-app',
          entry: 'bin/start.js',
          defaultPort: port,
          downloadPath: '/demo-app.zip',
          sha256,
        },
      ],
    },
    zipPath,
  })

  try {
    const result = await syncAutomationModules({
      automationAppRoot,
      userDataDir,
      processMap,
      automationModuleManifestUrl: `${server.url}/manifest`,
      helperVersion: '9.9.9',
    })

    assert.equal(result.ok, true)
    assert.equal(result.checked, 1)
    assert.equal(result.installed, 1)
    assert.equal(result.pendingRestart, 0)

    const app = getAutomationAppById('demo-app', {
      automationAppRoot,
      userDataDir,
      processMap,
    })
    assert.equal(app.version, '1.1.0')
    assert.equal(app.moduleSource, 'remote-cache')
    assert.equal(app.packageSha256, sha256)
    assert(app.entryPath.includes(path.join('automation-module-cache', 'demo-app', '1.1.0', 'app')))
  } finally {
    await stopTestAutomationProcesses(processMap)
    await server.close()
  }
})

test('automation launcher restarts an old running app when cached module is newer', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-launcher-restart-old-app-'))
  const automationAppRoot = path.join(root, 'automation-apps')
  const userDataDir = path.join(root, 'user-data')
  const bundledAppDir = path.join(automationAppRoot, 'demo-app')
  const cachedAppDir = path.join(
    userDataDir,
    'automation-module-cache',
    'demo-app',
    '1.1.0',
    'app',
  )
  const port = await getFreePort()
  const processMap = new Map()
  const oldLogFd = fs.openSync(path.join(root, 'old-app.log'), 'a')

  fs.mkdirSync(path.join(bundledAppDir, 'bin'), { recursive: true })
  fs.writeFileSync(path.join(bundledAppDir, 'bin', 'start.js'), '')
  fs.writeFileSync(
    path.join(automationAppRoot, 'registry.json'),
    JSON.stringify([
      {
        id: 'demo-app',
        name: 'Demo App',
        version: '1.0.0',
        appDir: 'demo-app',
        entry: 'bin/start.js',
        defaultPort: port,
      },
    ], null, 2),
  )

  fs.mkdirSync(path.join(cachedAppDir, 'bin'), { recursive: true })
  fs.writeFileSync(
    path.join(cachedAppDir, 'bin', 'start.js'),
    [
      "const fs = require('fs')",
      "const http = require('http')",
      "const path = require('path')",
      "const dataDir = process.env.TMS_PLAYWRIGHT_DATA_DIR",
      "fs.mkdirSync(dataDir, { recursive: true })",
      "fs.writeFileSync(path.join(dataDir, 'started-module-version.txt'), process.env.TOS_AUTOMATION_MODULE_VERSION || '')",
      "const server = http.createServer((req, res) => {",
      "  if (req.url === '/api/health') {",
      "    res.writeHead(200, { 'Content-Type': 'application/json' })",
      "    res.end(JSON.stringify({ ok: true, moduleVersion: process.env.TOS_AUTOMATION_MODULE_VERSION || '' }))",
      "    return",
      "  }",
      "  res.writeHead(404)",
      "  res.end()",
      "})",
      "server.listen(Number(process.env.TMS_PLAYWRIGHT_PORT), '127.0.0.1')",
      "process.on('SIGTERM', () => server.close(() => process.exit(0)))",
      "process.on('SIGINT', () => server.close(() => process.exit(0)))",
    ].join('\n'),
  )
  fs.writeFileSync(
    path.join(userDataDir, 'automation-module-cache', 'demo-app', 'current.json'),
    JSON.stringify({
      id: 'demo-app',
      name: 'Demo App',
      version: '1.1.0',
      entry: 'bin/start.js',
      defaultPort: port,
      versionSegment: '1.1.0',
      baseDir: path.join('1.1.0', 'app'),
      sha256: 'c'.repeat(64),
      installedAt: '2026-06-26T02:00:00.000Z',
    }, null, 2),
  )

  const oldScriptPath = path.join(root, 'old-app.js')
  fs.writeFileSync(
    oldScriptPath,
    [
      "const http = require('http')",
      "const server = http.createServer((req, res) => {",
      "  if (req.url === '/api/health') {",
      "    res.writeHead(200, { 'Content-Type': 'application/json' })",
      "    res.end(JSON.stringify({ ok: true }))",
      "    return",
      "  }",
      "  res.writeHead(404)",
      "  res.end()",
      "})",
      "server.listen(Number(process.env.TMS_PLAYWRIGHT_PORT), '127.0.0.1')",
      "process.on('SIGTERM', () => server.close(() => process.exit(0)))",
    ].join('\n'),
  )
  const oldChild = spawn(process.execPath, [oldScriptPath], {
    env: { ...process.env, TMS_PLAYWRIGHT_PORT: String(port) },
    stdio: ['ignore', oldLogFd, oldLogFd],
  })
  processMap.set('demo-app', { child: oldChild, logFd: oldLogFd, logPath: path.join(root, 'old-app.log') })

  try {
    assert.equal(await waitForHealth(`http://127.0.0.1:${port}/api/health`), true)
    const result = await launchAutomationApp('demo-app', {
      automationAppRoot,
      userDataDir,
      processMap,
      processExecPath: process.execPath,
      enableModuleUpdates: false,
    })

    assert.equal(result.success, true)
    assert.notEqual(result.alreadyRunning, true)
    assert.equal(
      fs.readFileSync(path.join(userDataDir, 'automation-apps', 'demo-app', 'started-module-version.txt'), 'utf8'),
      '1.1.0',
    )
  } finally {
    await stopTestAutomationProcesses(processMap, [{ child: oldChild, logFd: oldLogFd }])
  }
})

test('automation launcher force update restarts same-version cached module when running health lacks sha', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-launcher-force-update-same-version-'))
  const automationAppRoot = path.join(root, 'automation-apps')
  const userDataDir = path.join(root, 'user-data')
  const bundledAppDir = path.join(automationAppRoot, 'demo-app')
  const cachedAppDir = path.join(
    userDataDir,
    'automation-module-cache',
    'demo-app',
    '1.0.0',
    'app',
  )
  const port = await getFreePort()
  const processMap = new Map()
  const oldLogFd = fs.openSync(path.join(root, 'old-app.log'), 'a')

  fs.mkdirSync(path.join(bundledAppDir, 'bin'), { recursive: true })
  fs.writeFileSync(path.join(bundledAppDir, 'bin', 'start.js'), '')
  fs.writeFileSync(
    path.join(automationAppRoot, 'registry.json'),
    JSON.stringify([
      {
        id: 'demo-app',
        name: 'Demo App',
        version: '1.0.0',
        appDir: 'demo-app',
        entry: 'bin/start.js',
        defaultPort: port,
      },
    ], null, 2),
  )

  fs.mkdirSync(path.join(cachedAppDir, 'bin'), { recursive: true })
  fs.writeFileSync(
    path.join(cachedAppDir, 'bin', 'start.js'),
    [
      "const fs = require('fs')",
      "const http = require('http')",
      "const path = require('path')",
      "const dataDir = process.env.TMS_PLAYWRIGHT_DATA_DIR",
      "fs.mkdirSync(dataDir, { recursive: true })",
      "fs.writeFileSync(path.join(dataDir, 'force-started-module-sha.txt'), process.env.TOS_AUTOMATION_MODULE_SHA256 || '')",
      "const server = http.createServer((req, res) => {",
      "  if (req.url === '/api/health') {",
      "    res.writeHead(200, { 'Content-Type': 'application/json' })",
      "    res.end(JSON.stringify({ ok: true, moduleVersion: process.env.TOS_AUTOMATION_MODULE_VERSION || '', moduleSha256: process.env.TOS_AUTOMATION_MODULE_SHA256 || '' }))",
      "    return",
      "  }",
      "  res.writeHead(404)",
      "  res.end()",
      "})",
      "server.listen(Number(process.env.TMS_PLAYWRIGHT_PORT), '127.0.0.1')",
      "process.on('SIGTERM', () => server.close(() => process.exit(0)))",
      "process.on('SIGINT', () => server.close(() => process.exit(0)))",
    ].join('\n'),
  )
  fs.writeFileSync(
    path.join(userDataDir, 'automation-module-cache', 'demo-app', 'current.json'),
    JSON.stringify({
      id: 'demo-app',
      name: 'Demo App',
      version: '1.0.0',
      entry: 'bin/start.js',
      defaultPort: port,
      versionSegment: '1.0.0',
      baseDir: path.join('1.0.0', 'app'),
      sha256: 'd'.repeat(64),
      installedAt: '2026-06-26T02:00:00.000Z',
    }, null, 2),
  )

  const oldScriptPath = path.join(root, 'old-app.js')
  fs.writeFileSync(
    oldScriptPath,
    [
      "const http = require('http')",
      "const server = http.createServer((req, res) => {",
      "  if (req.url === '/api/health') {",
      "    res.writeHead(200, { 'Content-Type': 'application/json' })",
      "    res.end(JSON.stringify({ ok: true, moduleVersion: '1.0.0' }))",
      "    return",
      "  }",
      "  res.writeHead(404)",
      "  res.end()",
      "})",
      "server.listen(Number(process.env.TMS_PLAYWRIGHT_PORT), '127.0.0.1')",
      "process.on('SIGTERM', () => server.close(() => process.exit(0)))",
    ].join('\n'),
  )
  const oldChild = spawn(process.execPath, [oldScriptPath], {
    env: { ...process.env, TMS_PLAYWRIGHT_PORT: String(port) },
    stdio: ['ignore', oldLogFd, oldLogFd],
  })
  processMap.set('demo-app', { child: oldChild, logFd: oldLogFd, logPath: path.join(root, 'old-app.log') })

  try {
    assert.equal(await waitForHealth(`http://127.0.0.1:${port}/api/health`), true)
    const result = await launchAutomationApp('demo-app', {
      automationAppRoot,
      userDataDir,
      processMap,
      processExecPath: process.execPath,
      enableModuleUpdates: false,
      forceUpdate: true,
    })

    assert.equal(result.success, true)
    assert.notEqual(result.alreadyRunning, true)
    assert.equal(
      fs.readFileSync(path.join(userDataDir, 'automation-apps', 'demo-app', 'force-started-module-sha.txt'), 'utf8'),
      'd'.repeat(64),
    )
  } finally {
    await stopTestAutomationProcesses(processMap, [{ child: oldChild, logFd: oldLogFd }])
  }
})

test('automation launcher force update can reclaim an unmanaged executor for the same app', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-launcher-reclaim-unmanaged-'))
  const automationAppRoot = path.join(root, 'automation-apps')
  const userDataDir = path.join(root, 'user-data')
  const bundledAppDir = path.join(automationAppRoot, 'demo-app')
  const cachedAppDir = path.join(
    userDataDir,
    'automation-module-cache',
    'demo-app',
    '1.2.0',
    'app',
  )
  const port = await getFreePort()
  const processMap = new Map()
  const oldLogFd = fs.openSync(path.join(root, 'old-unmanaged-app.log'), 'a')

  fs.mkdirSync(path.join(bundledAppDir, 'bin'), { recursive: true })
  fs.writeFileSync(path.join(bundledAppDir, 'bin', 'start.js'), '')
  fs.writeFileSync(
    path.join(automationAppRoot, 'registry.json'),
    JSON.stringify([
      {
        id: 'demo-app',
        name: 'Demo App',
        version: '1.0.0',
        appDir: 'demo-app',
        entry: 'bin/start.js',
        defaultPort: port,
      },
    ], null, 2),
  )

  fs.mkdirSync(path.join(cachedAppDir, 'bin'), { recursive: true })
  fs.writeFileSync(
    path.join(cachedAppDir, 'bin', 'start.js'),
    [
      "const fs = require('fs')",
      "const http = require('http')",
      "const path = require('path')",
      "const dataDir = process.env.TMS_PLAYWRIGHT_DATA_DIR",
      "fs.mkdirSync(dataDir, { recursive: true })",
      "fs.writeFileSync(path.join(dataDir, 'reclaimed-module-version.txt'), process.env.TOS_AUTOMATION_MODULE_VERSION || '')",
      "const server = http.createServer((req, res) => {",
      "  if (req.url === '/api/health') {",
      "    res.writeHead(200, { 'Content-Type': 'application/json' })",
      "    res.end(JSON.stringify({ ok: true, appId: process.env.TOS_AUTOMATION_APP_ID || '', port: Number(process.env.TMS_PLAYWRIGHT_PORT), moduleVersion: process.env.TOS_AUTOMATION_MODULE_VERSION || '' }))",
      "    return",
      "  }",
      "  res.writeHead(404)",
      "  res.end()",
      "})",
      "server.listen(Number(process.env.TMS_PLAYWRIGHT_PORT), '127.0.0.1')",
      "process.on('SIGTERM', () => server.close(() => process.exit(0)))",
      "process.on('SIGINT', () => server.close(() => process.exit(0)))",
    ].join('\n'),
  )
  fs.writeFileSync(
    path.join(userDataDir, 'automation-module-cache', 'demo-app', 'current.json'),
    JSON.stringify({
      id: 'demo-app',
      name: 'Demo App',
      version: '1.2.0',
      entry: 'bin/start.js',
      defaultPort: port,
      versionSegment: '1.2.0',
      baseDir: path.join('1.2.0', 'app'),
      sha256: 'e'.repeat(64),
      installedAt: '2026-06-30T02:00:00.000Z',
    }, null, 2),
  )

  const oldScriptPath = path.join(root, 'old-unmanaged-app.js')
  fs.writeFileSync(
    oldScriptPath,
    [
      "const http = require('http')",
      "const server = http.createServer((req, res) => {",
      "  if (req.url === '/api/health') {",
      "    res.writeHead(200, { 'Content-Type': 'application/json' })",
      `    res.end(JSON.stringify({ ok: true, appId: 'demo-app', port: ${port}, moduleVersion: '1.0.0', moduleSource: 'remote-cache' }))`,
      "    return",
      "  }",
      "  res.writeHead(404)",
      "  res.end()",
      "})",
      "server.listen(Number(process.env.TMS_PLAYWRIGHT_PORT), '127.0.0.1')",
      "process.on('SIGTERM', () => server.close(() => process.exit(0)))",
    ].join('\n'),
  )
  const oldChild = spawn(process.execPath, [oldScriptPath], {
    env: { ...process.env, TMS_PLAYWRIGHT_PORT: String(port) },
    stdio: ['ignore', oldLogFd, oldLogFd],
  })

  try {
    assert.equal(await waitForHealth(`http://127.0.0.1:${port}/api/health`), true)
    const result = await launchAutomationApp('demo-app', {
      automationAppRoot,
      userDataDir,
      processMap,
      processExecPath: process.execPath,
      enableModuleUpdates: false,
      forceUpdate: true,
    })

    assert.equal(result.success, true)
    assert.notEqual(result.alreadyRunning, true)
    assert.equal(
      fs.readFileSync(path.join(userDataDir, 'automation-apps', 'demo-app', 'reclaimed-module-version.txt'), 'utf8'),
      '1.2.0',
    )
  } finally {
    await stopTestAutomationProcesses(processMap, [{ child: oldChild, logFd: oldLogFd }])
  }
})

test('automation launcher test cleanup waits for spawned processes to exit before returning', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-launcher-cleanup-waits-'))
  const childScriptPath = path.join(root, 'child.js')
  const readyPath = path.join(root, 'ready.txt')
  const exitedPath = path.join(root, 'exited.txt')
  const logFd = fs.openSync(path.join(root, 'child.log'), 'a')
  const processMap = new Map()

  fs.writeFileSync(
    childScriptPath,
    [
      "const fs = require('fs')",
      "process.on('SIGTERM', () => {",
      `  fs.writeFileSync(${JSON.stringify(exitedPath)}, 'exited')`,
      "  process.exit(0)",
      "})",
      `fs.writeFileSync(${JSON.stringify(readyPath)}, 'ready')`,
      "setInterval(() => {}, 1000)",
    ].join('\n'),
  )

  const child = spawn(process.execPath, [childScriptPath], {
    stdio: ['ignore', logFd, logFd],
  })
  processMap.set('demo-app', { child, logFd, logPath: path.join(root, 'child.log') })

  let cleanupFinished = false
  try {
    const startedAt = Date.now()
    while (!fs.existsSync(readyPath) && Date.now() - startedAt < 5000) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(fs.existsSync(readyPath), true)

    await stopTestAutomationProcesses(processMap)
    cleanupFinished = true

    assert.equal(processMap.size, 0)
    if (process.platform !== 'win32') {
      assert.equal(fs.readFileSync(exitedPath, 'utf8'), 'exited')
    }
    assert.equal(child.exitCode !== null || child.signalCode !== null, true)
  } finally {
    if (!cleanupFinished) {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill()
      }
      try {
        fs.closeSync(logFd)
      } catch (_error) {
        // Ignore cleanup close failures.
      }
    }
  }
})

test('automation launcher test cleanup waits for child close after exit', async () => {
  const child = new EventEmitter()
  child.exitCode = null
  child.signalCode = null
  child.killed = false
  child.kill = () => {
    child.killed = true
    queueMicrotask(() => child.emit('exit', 0, 'SIGTERM'))
    return true
  }
  const processMap = new Map([
    ['demo-app', { child }],
  ])

  let settled = false
  const cleanupPromise = stopTestAutomationProcesses(processMap).then(() => {
    settled = true
  })

  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(settled, false)

  child.exitCode = 0
  child.signalCode = 'SIGTERM'
  child.emit('close', 0, 'SIGTERM')
  await cleanupPromise

  assert.equal(processMap.size, 0)
})

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => resolve(port))
    })
    server.on('error', reject)
  })
}

async function stopTestAutomationProcesses(processMap, extraProcesses = []) {
  const trackedProcesses = new Map()
  for (const tracked of processMap.values()) {
    if (tracked && tracked.child) {
      trackedProcesses.set(tracked.child, tracked)
    }
  }
  for (const processEntry of extraProcesses) {
    const tracked = processEntry && processEntry.child ? processEntry : { child: processEntry }
    if (tracked.child && !trackedProcesses.has(tracked.child)) {
      trackedProcesses.set(tracked.child, tracked)
    }
  }

  processMap.clear()
  await Promise.all([...trackedProcesses.values()].map(stopTrackedProcessForTest))
}

function stopTrackedProcessForTest(tracked, timeoutMs = 5000) {
  const child = tracked.child
  if (!child) {
    closeTrackedLogForTest(tracked)
    return Promise.resolve()
  }

  if (child.exitCode !== null || child.signalCode !== null) {
    closeTrackedLogForTest(tracked)
    return Promise.resolve()
  }

  return new Promise((resolve) => {
    let finished = false
    let forceTimer = null
    const finish = () => {
      if (finished) {
        return
      }
      finished = true
      clearTimeout(termTimer)
      if (forceTimer) {
        clearTimeout(forceTimer)
      }
      child.off('close', finish)
      child.off('error', finish)
      closeTrackedLogForTest(tracked)
      resolve()
    }

    const termTimer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill('SIGKILL')
        } catch (_error) {
          // Ignore cleanup kill failures.
        }
      }
      forceTimer = setTimeout(finish, 1000)
    }, timeoutMs)

    child.once('close', finish)
    child.once('error', finish)

    if (!child.killed) {
      try {
        child.kill('SIGTERM')
      } catch (_error) {
        finish()
      }
    }
  })
}

function closeTrackedLogForTest(tracked) {
  if (!tracked || tracked.logFd === undefined || tracked.logFd === null) {
    return
  }
  try {
    fs.closeSync(tracked.logFd)
  } catch (_error) {
    // Ignore cleanup close failures.
  }
}

async function waitForHealth(url, timeoutMs = 15000) {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeoutMs) {
    if (await requestHealthOk(url)) {
      return true
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return false
}

async function waitForHealthToStop(url, timeoutMs = 5000) {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeoutMs) {
    if (!await requestHealthOk(url)) {
      return true
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return false
}

function requestHealthOk(url, timeoutMs = 1000) {
  return new Promise((resolve) => {
    let settled = false
    const finish = (value) => {
      if (!settled) {
        settled = true
        resolve(value)
      }
    }

    const request = http.get(url, { timeout: timeoutMs }, (response) => {
      const ok = response.statusCode >= 200 && response.statusCode < 300
      response.resume()
      finish(ok)
    })
    request.on('timeout', () => {
      request.destroy()
      finish(false)
    })
    request.on('error', () => finish(false))
  })
}

function createZipFromDir(sourceDir, zipPath) {
  if (process.platform === 'win32') {
    execFileSync('powershell.exe', [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      '& { param($sourceDir, $zipPath) Compress-Archive -Path (Join-Path $sourceDir "*") -DestinationPath $zipPath -Force }',
      sourceDir,
      zipPath,
    ], { windowsHide: true })
    return
  }

  execFileSync('zip', ['-qr', zipPath, '.'], { cwd: sourceDir })
}

function hashFile(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')
}

function startAutomationModuleServer({ manifest, zipPath }) {
  return new Promise((resolve, reject) => {
    let zipRequestCount = 0
    const server = http.createServer((req, res) => {
      if (req.url === '/manifest') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(manifest))
        return
      }

      if (req.url === '/demo-app.zip') {
        zipRequestCount += 1
        res.writeHead(200, { 'Content-Type': 'application/zip' })
        fs.createReadStream(zipPath).pipe(res)
        return
      }

      res.writeHead(404)
      res.end()
    })
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      resolve({
        url: `http://127.0.0.1:${port}`,
        getZipRequestCount: () => zipRequestCount,
        close: () => new Promise((closeResolve) => server.close(closeResolve)),
      })
    })
  })
}
