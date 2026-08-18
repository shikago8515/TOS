const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const {
  ENDPOINT_CONFIG_FILE_NAME,
  MAX_ENDPOINT_CONFIG_BYTES,
  EndpointConfigurationError,
  normalizeIdentityApiBaseUrl,
  normalizeRemoteBackendBaseUrl,
  readRestrictedEndpointConfigFile,
  resolveDesktopBackendMode,
  resolveEndpointConfiguration,
} = require('../endpoint-config')

test('reads the one fixed packaged endpoint file and derives the identity endpoint', (t) => {
  const directory = createTemporaryDirectory(t)
  const filePath = path.join(directory, ENDPOINT_CONFIG_FILE_NAME)
  fs.writeFileSync(filePath, JSON.stringify({
    remoteBackendUrl: 'https://tos.example.test/tos/desktop-api/',
  }))

  assert.deepEqual(resolveEndpointConfiguration({
    env: {},
    isPackaged: true,
    resourcesPath: directory,
  }), {
    identityApiUrl: 'https://tos.example.test/tos/identity-api',
    remoteBackendUrl: 'https://tos.example.test/tos/desktop-api',
    configFilePath: filePath,
    configFileLoaded: true,
  })
})

test('environment variables take precedence over the packaged read-only file', (t) => {
  const directory = createTemporaryDirectory(t)
  fs.writeFileSync(path.join(directory, ENDPOINT_CONFIG_FILE_NAME), JSON.stringify({
    identityApiUrl: 'https://file.example.test/tos/identity-api',
    remoteBackendUrl: 'https://file.example.test/tos/desktop-api',
  }))

  const configuration = resolveEndpointConfiguration({
    env: {
      TOS_IDENTITY_API_URL: 'https://env.example.test/tos/identity-api',
      TOS_REMOTE_BACKEND_URL: 'https://env.example.test/tos/desktop-api',
    },
    isPackaged: true,
    resourcesPath: directory,
  })

  assert.equal(configuration.identityApiUrl, 'https://env.example.test/tos/identity-api')
  assert.equal(configuration.remoteBackendUrl, 'https://env.example.test/tos/desktop-api')
})

test('requires HTTPS remote endpoints without credentials, query, fragment, or alternate paths', () => {
  assert.equal(
    normalizeRemoteBackendBaseUrl('https://tos.example.test/tos/desktop-api/'),
    'https://tos.example.test/tos/desktop-api',
  )
  assert.equal(
    normalizeIdentityApiBaseUrl('http://127.0.0.1:8080'),
    'http://127.0.0.1:8080',
  )

  for (const value of [
    'http://tos.example.test/tos/desktop-api',
    'https://user:secret@tos.example.test/tos/desktop-api',
    'https://tos.example.test/tos/desktop-api?next=evil',
    'https://tos.example.test/api',
  ]) {
    assert.throws(
      () => normalizeRemoteBackendBaseUrl(value),
      (error) => error instanceof EndpointConfigurationError,
    )
  }
})

test('rejects unknown keys and oversized endpoint files', (t) => {
  const directory = createTemporaryDirectory(t)
  const filePath = path.join(directory, ENDPOINT_CONFIG_FILE_NAME)
  fs.writeFileSync(filePath, JSON.stringify({ remoteBackendUrl: 'https://tos.example.test/tos/desktop-api', typo: true }))
  assert.throws(
    () => readRestrictedEndpointConfigFile(filePath),
    (error) => error.code === 'ENDPOINT_CONFIG_SCHEMA_INVALID',
  )

  fs.writeFileSync(filePath, 'x'.repeat(MAX_ENDPOINT_CONFIG_BYTES + 1))
  assert.throws(
    () => readRestrictedEndpointConfigFile(filePath),
    (error) => error.code === 'ENDPOINT_CONFIG_FILE_TOO_LARGE',
  )
})

test('rejects symbolic-link endpoint configuration before opening it', () => {
  const fakeFs = {
    existsSync: () => true,
    lstatSync: () => ({ isSymbolicLink: () => true, isFile: () => true, size: 10 }),
  }
  assert.throws(
    () => readRestrictedEndpointConfigFile('fixed-config-path', fakeFs),
    (error) => error.code === 'ENDPOINT_CONFIG_FILE_DENIED',
  )
})

test('uses the loopback identity service in development without reading packaged configuration', (t) => {
  const directory = createTemporaryDirectory(t)
  fs.writeFileSync(path.join(directory, ENDPOINT_CONFIG_FILE_NAME), JSON.stringify({
    identityApiUrl: 'https://ignored.example.test/tos/identity-api',
  }))

  const configuration = resolveEndpointConfiguration({
    env: {},
    isPackaged: false,
    resourcesPath: directory,
  })
  assert.equal(configuration.identityApiUrl, 'http://127.0.0.1:8080')
  assert.equal(configuration.remoteBackendUrl, '')
  assert.equal(configuration.configFileLoaded, false)
})

test('fails closed instead of falling back to localhost when remote desktop mode lacks a valid URL', () => {
  assert.deepEqual(resolveDesktopBackendMode({
    remoteModeRequested: true,
    remoteBackendUrl: '',
    localBackendUrl: 'http://127.0.0.1:8000',
    configurationErrorCode: 'REMOTE_BACKEND_HTTPS_REQUIRED',
  }), {
    useRemoteBackend: false,
    activeBackendUrl: '',
    errorCode: 'REMOTE_BACKEND_HTTPS_REQUIRED',
    errorMessage: 'Remote backend mode requires a valid HTTPS /tos/desktop-api endpoint configuration.',
  })
})

test('keeps localhost only for explicit non-remote desktop mode', () => {
  assert.deepEqual(resolveDesktopBackendMode({
    remoteModeRequested: false,
    remoteBackendUrl: '',
    localBackendUrl: 'http://127.0.0.1:8000',
  }), {
    useRemoteBackend: false,
    activeBackendUrl: 'http://127.0.0.1:8000',
    errorCode: '',
    errorMessage: '',
  })
})

test('packages only the endpoint example as an external resource, never a live configuration', () => {
  const packageConfiguration = require('../package.json')
  const buildFiles = packageConfiguration.build.files
  const extraResources = packageConfiguration.build.extraResources

  assert(buildFiles.includes('!tos-endpoints.json'))
  assert(buildFiles.includes('!tos-endpoints.example.json'))
  assert(extraResources.some((entry) => (
    entry.from === 'tos-endpoints.example.json'
    && entry.to === 'tos-endpoints.example.json'
  )))
  assert.equal(extraResources.some((entry) => entry.from === 'tos-endpoints.json'), false)
})

function createTemporaryDirectory(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-endpoint-config-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  return directory
}
