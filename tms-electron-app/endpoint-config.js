const fs = require('fs')
const path = require('path')

const ENDPOINT_CONFIG_FILE_NAME = 'tos-endpoints.json'
const MAX_ENDPOINT_CONFIG_BYTES = 16 * 1024
const ALLOWED_CONFIG_KEYS = new Set(['identityApiUrl', 'remoteBackendUrl'])

class EndpointConfigurationError extends Error {
  constructor(code, message, options = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'EndpointConfigurationError'
    this.code = code
  }
}

function resolveEndpointConfiguration({
  env = process.env,
  isPackaged = false,
  resourcesPath = process.resourcesPath,
  configFilePath,
  fsImpl = fs,
} = {}) {
  const resolvedConfigFilePath = configFilePath
    || path.join(String(resourcesPath || ''), ENDPOINT_CONFIG_FILE_NAME)
  const fileConfiguration = isPackaged
    ? readRestrictedEndpointConfigFile(resolvedConfigFilePath, fsImpl)
    : {}

  const configuredRemoteBackendUrl = readPreferredString(
    env.TOS_REMOTE_BACKEND_URL,
    fileConfiguration.remoteBackendUrl,
  )
  const remoteBackendUrl = configuredRemoteBackendUrl
    ? normalizeRemoteBackendBaseUrl(configuredRemoteBackendUrl)
    : ''

  const configuredIdentityApiUrl = readPreferredString(
    env.TOS_IDENTITY_API_URL,
    fileConfiguration.identityApiUrl,
  )
  const identityApiUrl = configuredIdentityApiUrl
    ? normalizeIdentityApiBaseUrl(configuredIdentityApiUrl)
    : remoteBackendUrl
      ? deriveIdentityApiBaseUrl(remoteBackendUrl)
      : isPackaged
        ? ''
        : 'http://127.0.0.1:8080'

  return {
    identityApiUrl,
    remoteBackendUrl,
    configFilePath: resolvedConfigFilePath,
    configFileLoaded: Object.keys(fileConfiguration).length > 0,
  }
}

function resolveDesktopBackendMode({
  remoteModeRequested,
  remoteBackendUrl,
  localBackendUrl,
  configurationErrorCode = '',
} = {}) {
  if (!remoteModeRequested) {
    return {
      useRemoteBackend: false,
      activeBackendUrl: String(localBackendUrl || '').trim(),
      errorCode: '',
      errorMessage: '',
    }
  }

  const normalizedRemoteBackendUrl = String(remoteBackendUrl || '').trim()
  if (!normalizedRemoteBackendUrl) {
    return {
      useRemoteBackend: false,
      activeBackendUrl: '',
      errorCode: String(configurationErrorCode || 'REMOTE_BACKEND_NOT_CONFIGURED'),
      errorMessage: 'Remote backend mode requires a valid HTTPS /tos/desktop-api endpoint configuration.',
    }
  }

  return {
    useRemoteBackend: true,
    activeBackendUrl: normalizedRemoteBackendUrl,
    errorCode: '',
    errorMessage: '',
  }
}

function readRestrictedEndpointConfigFile(filePath, fsImpl = fs) {
  if (!filePath || !fsImpl.existsSync(filePath)) {
    return {}
  }

  let descriptor
  try {
    const linkStat = fsImpl.lstatSync(filePath)
    if (linkStat.isSymbolicLink() || !linkStat.isFile()) {
      throw new EndpointConfigurationError(
        'ENDPOINT_CONFIG_FILE_DENIED',
        'TOS endpoint configuration must be a regular file and must not be a symbolic link.',
      )
    }
    if (linkStat.size > MAX_ENDPOINT_CONFIG_BYTES) {
      throw new EndpointConfigurationError(
        'ENDPOINT_CONFIG_FILE_TOO_LARGE',
        'TOS endpoint configuration is larger than the allowed limit.',
      )
    }

    const noFollowFlag = Number.isInteger(fs.constants.O_NOFOLLOW) ? fs.constants.O_NOFOLLOW : 0
    descriptor = fsImpl.openSync(filePath, fs.constants.O_RDONLY | noFollowFlag)
    const openStat = fsImpl.fstatSync(descriptor)
    const fileChangedDuringOpen = Number.isFinite(linkStat.dev)
      && Number.isFinite(linkStat.ino)
      && Number.isFinite(openStat.dev)
      && Number.isFinite(openStat.ino)
      && (linkStat.dev !== openStat.dev || linkStat.ino !== openStat.ino)
    if (!openStat.isFile() || fileChangedDuringOpen || openStat.size > MAX_ENDPOINT_CONFIG_BYTES) {
      throw new EndpointConfigurationError(
        openStat.size > MAX_ENDPOINT_CONFIG_BYTES
          ? 'ENDPOINT_CONFIG_FILE_TOO_LARGE'
          : 'ENDPOINT_CONFIG_FILE_DENIED',
        'TOS endpoint configuration is not an allowed regular file.',
      )
    }

    const rawContent = fsImpl.readFileSync(descriptor, { encoding: 'utf8' })
    if (Buffer.byteLength(rawContent, 'utf8') > MAX_ENDPOINT_CONFIG_BYTES) {
      throw new EndpointConfigurationError(
        'ENDPOINT_CONFIG_FILE_TOO_LARGE',
        'TOS endpoint configuration is larger than the allowed limit.',
      )
    }
    return parseEndpointConfiguration(rawContent)
  } catch (error) {
    if (error instanceof EndpointConfigurationError) {
      throw error
    }
    throw new EndpointConfigurationError(
      'ENDPOINT_CONFIG_FILE_INVALID',
      'TOS endpoint configuration could not be read.',
      { cause: error },
    )
  } finally {
    if (descriptor !== undefined) {
      try {
        fsImpl.closeSync(descriptor)
      } catch (_error) {
        // The read result remains valid even if closing the descriptor reports an OS error.
      }
    }
  }
}

function parseEndpointConfiguration(rawContent) {
  let parsed
  try {
    parsed = JSON.parse(String(rawContent || '').replace(/^\uFEFF/, ''))
  } catch (error) {
    throw new EndpointConfigurationError(
      'ENDPOINT_CONFIG_JSON_INVALID',
      'TOS endpoint configuration must contain valid JSON.',
      { cause: error },
    )
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new EndpointConfigurationError(
      'ENDPOINT_CONFIG_SCHEMA_INVALID',
      'TOS endpoint configuration must be a JSON object.',
    )
  }

  for (const key of Object.keys(parsed)) {
    if (!ALLOWED_CONFIG_KEYS.has(key)) {
      throw new EndpointConfigurationError(
        'ENDPOINT_CONFIG_SCHEMA_INVALID',
        `Unsupported TOS endpoint configuration key: ${key}`,
      )
    }
  }

  const configuration = {}
  for (const key of ALLOWED_CONFIG_KEYS) {
    if (parsed[key] === undefined) continue
    if (typeof parsed[key] !== 'string' || !parsed[key].trim()) {
      throw new EndpointConfigurationError(
        'ENDPOINT_CONFIG_SCHEMA_INVALID',
        `${key} must be a non-empty string.`,
      )
    }
    configuration[key] = parsed[key].trim()
  }
  return configuration
}

function normalizeRemoteBackendBaseUrl(value) {
  const parsedUrl = parseAbsoluteEndpointUrl(value, 'REMOTE_BACKEND_URL_INVALID')
  if (parsedUrl.protocol !== 'https:') {
    throw new EndpointConfigurationError(
      'REMOTE_BACKEND_HTTPS_REQUIRED',
      'The remote TOS backend must use HTTPS.',
    )
  }
  if (normalizePathname(parsedUrl.pathname) !== '/tos/desktop-api') {
    throw new EndpointConfigurationError(
      'REMOTE_BACKEND_PATH_INVALID',
      'The remote TOS backend must use the /tos/desktop-api base path.',
    )
  }
  parsedUrl.pathname = '/tos/desktop-api'
  return parsedUrl.toString().replace(/\/$/, '')
}

function normalizeIdentityApiBaseUrl(value) {
  const parsedUrl = parseAbsoluteEndpointUrl(value, 'IDENTITY_API_URL_INVALID')
  const loopback = isLoopbackHostname(parsedUrl.hostname)
  if (parsedUrl.protocol !== 'https:' && !(parsedUrl.protocol === 'http:' && loopback)) {
    throw new EndpointConfigurationError(
      'IDENTITY_API_HTTPS_REQUIRED',
      'A non-loopback TOS identity service must use HTTPS.',
    )
  }
  if (normalizePathname(parsedUrl.pathname) !== '/tos/identity-api' && !loopback) {
    throw new EndpointConfigurationError(
      'IDENTITY_API_PATH_INVALID',
      'The remote TOS identity service must use the /tos/identity-api base path.',
    )
  }
  parsedUrl.pathname = normalizePathname(parsedUrl.pathname)
  return parsedUrl.toString().replace(/\/$/, '')
}

function deriveIdentityApiBaseUrl(remoteBackendUrl) {
  const parsedUrl = new URL(normalizeRemoteBackendBaseUrl(remoteBackendUrl))
  parsedUrl.pathname = '/tos/identity-api'
  return parsedUrl.toString().replace(/\/$/, '')
}

function parseAbsoluteEndpointUrl(value, errorCode) {
  let parsedUrl
  try {
    parsedUrl = new URL(String(value || '').trim())
  } catch (error) {
    throw new EndpointConfigurationError(errorCode, 'TOS endpoint URL is invalid.', { cause: error })
  }
  if (parsedUrl.username || parsedUrl.password || parsedUrl.search || parsedUrl.hash) {
    throw new EndpointConfigurationError(
      errorCode,
      'TOS endpoint URLs must not contain credentials, a query, or a fragment.',
    )
  }
  return parsedUrl
}

function readPreferredString(primary, fallback) {
  const primaryValue = typeof primary === 'string' ? primary.trim() : ''
  if (primaryValue) return primaryValue
  return typeof fallback === 'string' ? fallback.trim() : ''
}

function normalizePathname(pathname) {
  const normalized = String(pathname || '/').replace(/\/+$/, '')
  return normalized || '/'
}

function isLoopbackHostname(hostname) {
  const normalized = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '')
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1'
}

module.exports = {
  ENDPOINT_CONFIG_FILE_NAME,
  MAX_ENDPOINT_CONFIG_BYTES,
  EndpointConfigurationError,
  deriveIdentityApiBaseUrl,
  normalizeIdentityApiBaseUrl,
  normalizeRemoteBackendBaseUrl,
  parseEndpointConfiguration,
  readRestrictedEndpointConfigFile,
  resolveDesktopBackendMode,
  resolveEndpointConfiguration,
}
