const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const test = require('node:test')

const bootstrapPath = path.join(__dirname, '..', 'automation-launcher', 'bootstrap.js')
const serverPath = path.join(__dirname, '..', 'automation-launcher', 'server.js')
const { extractProtocolUrl } = require(bootstrapPath)

test('automation helper extracts only an explicit or direct tos protocol URL', () => {
  assert.equal(
    extractProtocolUrl(['--protocol', 'tos://automation/modules/sync-all']),
    'tos://automation/modules/sync-all',
  )
  assert.equal(
    extractProtocolUrl(['--silent', 'tos://automation/launcher/start']),
    'tos://automation/launcher/start',
  )
  assert.equal(extractProtocolUrl(['--silent']), '')
})

test('automation helper protocol sync is restricted to the fixed local module endpoint', () => {
  const source = fs.readFileSync(bootstrapPath, 'utf8')
  assert.match(source, /parsed\.hostname !== 'automation'/)
  assert.match(source, /parsed\.pathname !== '\/modules\/sync-all'/)
  assert.match(source, /path: '\/api\/modules\/sync-all'/)
  assert.match(source, /explorer\.exe/)
  assert.doesNotMatch(source, /parsed\.searchParams.*(?:url|command|path)/)
})

test('automation helper enables startup module synchronization unless explicitly disabled', () => {
  const source = fs.readFileSync(serverPath, 'utf8')
  assert.match(source, /TOS_AUTOMATION_MODULE_STARTUP_SYNC !== '0'/)
  assert.match(source, /runAutomationModuleSync\(\{ reason: 'startup' \}\)/)
  assert.match(source, /requestUrl\.pathname === '\/module-update'/)
  assert.ok(source.includes("? '\\\\n有 "))
  assert.ok(source.includes(": '\\\\n所有模块均已同步到可用状态。'"))
})

test('both helper installers forward tos protocol URLs to bootstrap', () => {
  for (const name of [
    'build-automation-helper-installer.ps1',
    'build-automation-helper-nsis-installer.ps1',
  ]) {
    const source = fs.readFileSync(path.join(__dirname, name), 'utf8')
    assert.match(source, /FindProtocolUrl\(args\)/)
    assert.match(source, /bootstrapArguments \+= " --protocol/)
    assert.match(source, /TOS_AUTOMATION_MODULE_STARTUP_SYNC/)
  }
})
