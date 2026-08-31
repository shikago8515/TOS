const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const {
  BRIDGE_FILENAME,
  BRIDGE_PATH,
  createWindowsDpapiSafeStorage,
} = require('../automation-launcher/windows-dpapi-safe-storage')

test('passes secrets through stdin and exposes an Electron-safeStorage compatible DPAPI shape', () => {
  const calls = []
  const safeStorage = createWindowsDpapiSafeStorage({
    platform: 'win32',
    spawnSyncImpl: (executable, args, options) => {
      calls.push({ executable, args, options })
      if (args[0] === 'protect') {
        return { status: 0, stdout: Buffer.from(options.input, 'utf8').toString('base64') }
      }
      return { status: 0, stdout: Buffer.from(options.input, 'base64').toString('utf8') }
    },
  })

  const secret = 'private-key-material-that-must-not-be-an-argument'
  const encrypted = safeStorage.encryptString(secret)
  assert.equal(safeStorage.decryptString(encrypted), secret)
  assert.equal(safeStorage.isEncryptionAvailable(), true)
  assert.equal(calls.length, 2)
  assert.equal(path.basename(calls[0].executable), BRIDGE_FILENAME)
  assert.equal(calls[0].executable, BRIDGE_PATH)
  assert.deepEqual(calls.map((call) => call.args), [['protect'], ['unprotect']])
  assert.equal(calls.every((call) => call.args.every((arg) => !String(arg).includes(secret))), true)
  assert.equal(calls.every((call) => !String(call.executable).toLowerCase().includes('powershell')), true)
  assert.equal(calls[0].options.input, secret)
  assert.equal(calls[0].options.windowsHide, true)
  assert.equal(calls[0].options.timeout, 10_000)
})

test('native bridge uses CurrentUser DPAPI and never receives secrets on its command line', () => {
  const source = fs.readFileSync(
    path.join(__dirname, 'automation-helper-dpapi-bridge.cs'),
    'utf8',
  )
  const adapterSource = fs.readFileSync(
    path.join(__dirname, '..', 'automation-launcher', 'windows-dpapi-safe-storage.js'),
    'utf8',
  )

  assert.match(source, /ProtectedData\.Protect\(plaintext, Entropy, DataProtectionScope\.CurrentUser\)/)
  assert.match(source, /ProtectedData\.Unprotect\(protectedBytes, Entropy, DataProtectionScope\.CurrentUser\)/)
  assert.match(source, /Console\.OpenStandardInput\(\)/)
  assert.doesNotMatch(adapterSource, /powershell|ExecutionPolicy/i)
})

test('local source mode can use the installed native bridge without copying it into the repository', () => {
  const calls = []
  const installedBridge = path.join('D:\\TOS\\TOS-Automation-Helper', BRIDGE_FILENAME)
  const safeStorage = createWindowsDpapiSafeStorage({
    platform: 'win32',
    bridgePath: installedBridge,
    spawnSyncImpl: (executable, args, options) => {
      calls.push({ executable, args })
      return { status: 0, stdout: Buffer.from(options.input, 'utf8').toString('base64') }
    },
  })

  safeStorage.encryptString('local-source-mode-secret')
  assert.equal(calls[0].executable, path.resolve(installedBridge))
  assert.deepEqual(calls[0].args, ['protect'])
  assert.throws(
    () => createWindowsDpapiSafeStorage({ platform: 'win32', bridgePath: 'D:\\temp\\other.exe' }),
    /bridge path is invalid/,
  )
})

test('fails closed outside Windows', () => {
  const safeStorage = createWindowsDpapiSafeStorage({ platform: 'linux' })
  assert.equal(safeStorage.isEncryptionAvailable(), false)
  assert.throws(() => safeStorage.encryptString('secret'), /unavailable/)
})
