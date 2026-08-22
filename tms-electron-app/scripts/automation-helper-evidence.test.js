const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const test = require('node:test')

const {
  createRunObserverEvidenceBridge,
  isTrustedEvidenceOrigin,
} = require('../automation-launcher/run-observer-evidence')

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
  assert.deepEqual(sources.map(item => item.component), ['automation-launcher'])
  assert.equal(JSON.stringify(sources).includes(root), false)

  const response = await bridge.collect({
    requestId: 'request-123',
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
  assert.equal(JSON.stringify(sources).includes(logPath), false)
})

test('standalone evidence endpoints accept only trusted TOS or loopback origins', () => {
  assert.equal(isTrustedEvidenceOrigin('https://ai.tomwell.net:56130'), true)
  assert.equal(isTrustedEvidenceOrigin('http://218.240.184.58'), true)
  assert.equal(isTrustedEvidenceOrigin('http://127.0.0.1:5174'), true)
  assert.equal(isTrustedEvidenceOrigin('https://evil.example'), false)
  assert.equal(isTrustedEvidenceOrigin(''), false)
})
