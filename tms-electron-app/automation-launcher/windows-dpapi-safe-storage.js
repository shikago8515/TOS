const path = require('node:path')
const { spawnSync } = require('node:child_process')

const MAX_PLAINTEXT_BYTES = 16 * 1024
const MAX_PROTECTED_BYTES = 32 * 1024
const BRIDGE_TIMEOUT_MS = 10_000
const BRIDGE_FILENAME = 'TOS-Automation-Helper-Dpapi.exe'
const BRIDGE_PATH = path.resolve(__dirname, '..', BRIDGE_FILENAME)

function createWindowsDpapiSafeStorage(options = {}) {
  const platform = String(options.platform || process.platform)
  const runProcess = options.spawnSyncImpl || spawnSync
  const bridgePath = resolveBridgePath(
    options.bridgePath || process.env.TOS_AUTOMATION_HELPER_DPAPI_BRIDGE || BRIDGE_PATH,
  )

  return {
    isEncryptionAvailable: () => platform === 'win32',
    encryptString,
    decryptString,
  }

  function encryptString(value) {
    requireWindows()
    const plaintext = String(value == null ? '' : value)
    if (!plaintext || Buffer.byteLength(plaintext, 'utf8') > MAX_PLAINTEXT_BYTES || plaintext.includes('\0')) {
      throw new TypeError('DPAPI plaintext is invalid')
    }
    const protectedBase64 = runBridge('protect', plaintext)
    if (!isCanonicalBase64(protectedBase64, MAX_PROTECTED_BYTES * 2)) {
      throw new Error('DPAPI returned invalid protected data')
    }
    const protectedBytes = Buffer.from(protectedBase64, 'base64')
    if (!protectedBytes.length || protectedBytes.length > MAX_PROTECTED_BYTES) {
      throw new Error('DPAPI protected data is outside the allowed size')
    }
    return protectedBytes
  }

  function decryptString(value) {
    requireWindows()
    if (!Buffer.isBuffer(value) || !value.length || value.length > MAX_PROTECTED_BYTES) {
      throw new TypeError('DPAPI protected data is invalid')
    }
    const plaintext = runBridge('unprotect', value.toString('base64'))
    if (!plaintext || Buffer.byteLength(plaintext, 'utf8') > MAX_PLAINTEXT_BYTES || plaintext.includes('\0')) {
      throw new Error('DPAPI returned invalid plaintext')
    }
    return plaintext
  }

  function requireWindows() {
    if (platform !== 'win32') throw new Error('Windows DPAPI is unavailable on this platform')
  }

  function runBridge(operation, input) {
    const result = runProcess(bridgePath, [operation], {
      input,
      encoding: 'utf8',
      windowsHide: true,
      timeout: BRIDGE_TIMEOUT_MS,
      maxBuffer: 64 * 1024,
    })
    if (result?.error || Number(result?.status) !== 0) {
      throw new Error('Windows DPAPI operation failed')
    }
    return String(result.stdout || '').trim()
  }
}

function resolveBridgePath(value) {
  const resolved = path.resolve(String(value || ''))
  if (!resolved || path.basename(resolved).toLowerCase() !== BRIDGE_FILENAME.toLowerCase()) {
    throw new TypeError('DPAPI bridge path is invalid')
  }
  return resolved
}

function isCanonicalBase64(value, maximumLength) {
  const normalized = String(value || '').trim()
  return Boolean(normalized)
    && normalized.length <= maximumLength
    && /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(normalized)
}

module.exports = {
  BRIDGE_FILENAME,
  BRIDGE_PATH,
  createWindowsDpapiSafeStorage,
}
