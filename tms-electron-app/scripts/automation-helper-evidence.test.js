const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const test = require('node:test')

const {
  createRunObserverEvidenceBridge,
  isTrustedEvidenceOrigin,
} = require('../automation-launcher/run-observer-evidence')
const { componentForLogFilename } = require('../automation-launcher/trusted-log-sources')

test('standalone helper exposes only logical sources and reads bounded redacted evidence', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-helper-evidence-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const logsDir = path.join(root, 'logs')
  fs.mkdirSync(logsDir, { recursive: true })
  fs.writeFileSync(
    path.join(logsDir, 'automation-launcher.log'),
    '2026-08-14T10:00:00Z run-123 failed token=secret-value\n',
    'utf8',
  )
  const bridge = createRunObserverEvidenceBridge({
    userDataDir: root,
    automationAppRoot: path.join(root, 'apps'),
    helperRoot: path.join(__dirname, '..', 'run-observer-helper'),
    getAutomationEntries: () => [],
  })

  const sources = await bridge.listSources()
  assert.deepEqual(sources.map(item => item.sourceId), [
    'electron.diagnostics',
    'electron.backend',
    'tos.backend',
    'automation.launcher',
  ])
  assert.ok(sources.some((item) => item.component === 'automation-launcher'))
  assert.equal(
    sources.find((item) => item.sourceId === 'automation.launcher').capabilities
      .includes('full-log-attachment'),
    true,
  )
  assert.equal(
    sources.find((item) => item.sourceId === 'tos.backend').capabilities
      .includes('full-log-attachment'),
    false,
  )
  assert.equal(JSON.stringify(sources).includes(root), false)

  const response = await bridge.collect({
    requestId: 'request-123',
    leaseId: 'lease-123',
    instanceId: 'tos-browser-123',
    runId: 'run-123',
    component: 'automation-launcher',
    direction: 'both',
    maxLines: 100,
    maxBytes: 64 * 1024,
  })
  assert.equal(response.status, 'fulfilled')
  assert.equal(response.evidence.lines.length, 1)
  assert.match(response.evidence.lines[0].message, /\[redacted\]/)
  assert.doesNotMatch(response.evidence.lines[0].message, /secret-value/)
})

test('standalone helper publishes canonical business aliases for one package log', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-helper-evidence-alias-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const logsDir = path.join(root, 'logs')
  fs.mkdirSync(logsDir, { recursive: true })
  const logPath = path.join(logsDir, 'shipping-automation-demo.log')
  fs.writeFileSync(logPath, 'controlled-run browser source failure\n', 'utf8')
  const bridge = createRunObserverEvidenceBridge({
    userDataDir: root,
    helperRoot: path.join(__dirname, '..', 'run-observer-helper'),
    getAutomationEntries: () => [{
      id: 'shipping-automation-demo',
      name: 'Shipping automation',
      logPath,
      runObserverComponents: ['shipping-automation', 'xinlongtai-shipping-automation'],
    }],
  })

  const sources = await bridge.listSources()
  assert.deepEqual(
    sources.filter((item) => item.sourceId.startsWith('automation.shipping')).map((item) => item.component),
    ['shipping-automation-demo', 'shipping-automation'],
  )
  assert.ok(sources.some((item) => item.component === 'xinlongtai-shipping-automation'))
  const physicalSources = sources.filter((item) => (
    ['shipping-automation-demo', 'shipping-automation', 'xinlongtai-shipping-automation']
      .includes(item.component)
  ))
  assert.deepEqual(
    physicalSources.map((item) => item.capabilities.includes('full-log-attachment')),
    [true, false, false],
  )
  assert.equal(JSON.stringify(sources).includes(logPath), false)
})

test('standalone helper dynamically exports an unlisted direct-child log with its safe original filename', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-helper-evidence-dynamic-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const logsDir = path.join(root, 'logs')
  const nestedDir = path.join(logsDir, 'nested')
  fs.mkdirSync(nestedDir, { recursive: true })
  const filename = '未注册 模块.log'
  const logPath = path.join(logsDir, filename)
  fs.writeFileSync(logPath, 'existing failure token=must-not-leak\n', 'utf8')
  fs.writeFileSync(path.join(nestedDir, 'nested.log'), 'must stay unregistered\n', 'utf8')
  const bridge = createRunObserverEvidenceBridge({
    userDataDir: root,
    helperRoot: path.join(__dirname, '..', 'run-observer-helper'),
    getAutomationEntries: () => [],
  })
  const component = componentForLogFilename(filename)
  const sourceId = `automation.${component}`

  const sources = await bridge.listSources()
  const source = sources.find((item) => item.sourceId === sourceId)
  assert.equal(source.component, component)
  assert.equal(source.label, filename)
  assert.equal(source.capabilities.includes('full-log-attachment'), true)
  assert.equal(sources.some((item) => item.label === 'nested.log'), false)
  assert.equal(JSON.stringify(sources).includes(root), false)

  const response = await bridge.collect({
    requestId: 'request-dynamic-log',
    leaseId: 'lease-dynamic-log',
    instanceId: 'tos-browser-dynamic',
    component: sourceId,
    direction: 'after',
    maxLines: 10,
    maxBytes: 4096,
    query: 'does-not-match-preview',
    attachment: { format: 'text', maxBytes: 4096 },
  })
  assert.equal(response.status, 'fulfilled')
  assert.deepEqual(response.evidence.lines, [])
  assert.equal(response.evidence.attachment.filename, filename)
  assert.match(response.evidence.attachment.content, /existing failure \[redacted\]/)
  assert.doesNotMatch(response.evidence.attachment.content, /must-not-leak/)
  assert.equal(JSON.stringify(response).includes(logPath), false)
})

test('local bridge opt-in exports every installed Helper log instead of isolated binding data logs', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-local-helper-evidence-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const userDataDir = path.join(root, 'isolated-binding-data')
  const appDataDir = path.join(root, 'roaming')
  const installedLogsDir = path.join(appDataDir, 'TOS-Automation-Helper', 'logs')
  const installedLogNames = [
    'automation-launcher.log',
    'dispatch-automation.log',
    'microsoft-login-n8n-demo.log',
    'shipping-automation-demo.log',
    'shipping-automation-demo-local-cache.err.log',
    'shipping-automation-demo-local-cache.out.log',
  ]
  fs.mkdirSync(path.join(userDataDir, 'logs'), { recursive: true })
  fs.mkdirSync(installedLogsDir, { recursive: true })
  fs.writeFileSync(path.join(userDataDir, 'logs', 'isolated-only.log'), 'must not be exported\n')
  for (const filename of installedLogNames) {
    fs.writeFileSync(path.join(installedLogsDir, filename), `${filename}\n`)
  }
  const bridge = createRunObserverEvidenceBridge({
    userDataDir,
    appDataDir,
    useInstalledHelperLogs: true,
    helperRoot: path.join(__dirname, '..', 'run-observer-helper'),
    getAutomationEntries: () => [],
  })

  const sources = await bridge.listSources()
  const attachmentSources = sources.filter((item) => item.capabilities.includes('full-log-attachment'))
  assert.equal(attachmentSources.length, installedLogNames.length)
  assert.equal(attachmentSources.some((item) => item.sourceId === 'automation.launcher'), true)
  assert.deepEqual(
    new Set(attachmentSources.filter((item) => item.sourceId !== 'automation.launcher').map((item) => item.label)),
    new Set(installedLogNames.filter((filename) => filename !== 'automation-launcher.log')),
  )
  assert.equal(sources.some((item) => item.label === 'isolated-only.log'), false)
  assert.equal(sources.find((item) => item.sourceId === 'electron.backend').capabilities
    .includes('full-log-attachment'), false)
})

test('standalone evidence endpoints accept only trusted TOS or loopback origins', () => {
  assert.equal(isTrustedEvidenceOrigin('https://ai.tomwell.net:56130'), true)
  assert.equal(isTrustedEvidenceOrigin('http://218.240.184.58'), true)
  assert.equal(isTrustedEvidenceOrigin('http://127.0.0.1:5174'), true)
  assert.equal(isTrustedEvidenceOrigin('https://evil.example'), false)
  assert.equal(isTrustedEvidenceOrigin(''), false)
})
