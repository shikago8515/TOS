const path = require('path')
const { fileURLToPath } = require('url')

function isTrustedRendererNavigation(candidateUrl, trustedEntryUrl) {
  let candidate
  let trusted
  try {
    candidate = new URL(String(candidateUrl || ''))
    trusted = new URL(String(trustedEntryUrl || ''))
  } catch (_error) {
    return false
  }

  if (candidate.username || candidate.password || candidate.search) return false

  if (trusted.protocol === 'http:') {
    if (!isDevelopmentLoopbackHostname(trusted.hostname)) return false
    return candidate.protocol === 'http:'
      && candidate.origin === trusted.origin
      && candidate.pathname === trusted.pathname
  }

  if (trusted.protocol === 'file:') {
    if (candidate.protocol !== 'file:' || candidate.host || trusted.host) return false
    try {
      return normalizeFilePath(fileURLToPath(candidate)) === normalizeFilePath(fileURLToPath(trusted))
    } catch (_error) {
      return false
    }
  }

  return false
}

function createMainWindowNavigationHandler({
  trustedEntryUrl,
  normalizeExternalUrl,
  openExternal,
  onExternalError = () => undefined,
} = {}) {
  if (typeof normalizeExternalUrl !== 'function') {
    throw new TypeError('normalizeExternalUrl must be a function')
  }
  if (typeof openExternal !== 'function') {
    throw new TypeError('openExternal must be a function')
  }

  return function handleMainWindowNavigation(event, targetUrl) {
    if (isTrustedRendererNavigation(targetUrl, trustedEntryUrl)) {
      return { action: 'allow', url: String(targetUrl || '') }
    }

    if (event && typeof event.preventDefault === 'function') {
      event.preventDefault()
    }
    const externalUrl = normalizeExternalUrl(targetUrl)
    if (!externalUrl) {
      return { action: 'deny', url: '' }
    }

    try {
      void Promise.resolve(openExternal(externalUrl)).catch(onExternalError)
    } catch (error) {
      onExternalError(error)
    }
    return { action: 'external', url: externalUrl }
  }
}

function isDevelopmentLoopbackHostname(hostname) {
  const normalized = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '')
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1'
}

function normalizeFilePath(filePath) {
  const normalized = path.resolve(String(filePath || ''))
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

module.exports = {
  createMainWindowNavigationHandler,
  isTrustedRendererNavigation,
}
