const path = require('path')
const { pathToFileURL } = require('url')
const { resolveTrustedLogSourceContext } = require('./trusted-log-sources')

const DEFAULT_TRUSTED_ORIGINS = new Set([
  'https://ai.tomwell.net:56130',
  'https://cloud.ai.tomwell.net',
  'http://218.240.184.58',
  'http://172.16.48.208',
  'http://172.16.8.13',
])

function createRunObserverEvidenceBridge(options = {}) {
  const userDataDir = path.resolve(options.userDataDir || '')
  const helperRoot = path.resolve(
    options.helperRoot || path.join(__dirname, '..', 'run-observer-helper'),
  )
  const trustedOrigins = readTrustedOrigins(options.trustedOrigins)
  let modulesPromise = null

  return {
    collect,
    isTrustedOrigin: (origin) => isTrustedEvidenceOrigin(origin, trustedOrigins),
    listSources,
  }

  async function listSources() {
    const { registry } = await loadModules()
    return registry.publicSourceRegistry(buildSources(registry, getSourceContext()))
  }

  async function collect(request) {
    const { collector, registry } = await loadModules()
    const sourceContext = getSourceContext()
    return collector.collectEvidencePage(request, {
      instanceId: String(request?.instanceId || ''),
      sources: buildSources(registry, sourceContext),
      allowedRoots: sourceContext.allowedSourcePaths,
    })
  }

  function getSourceContext() {
    const entries = typeof options.getAutomationEntries === 'function'
      ? options.getAutomationEntries()
      : []
    return resolveTrustedLogSourceContext({
      userDataDir,
      appDataDir: options.appDataDir,
      useInstalledHelperLogs: options.useInstalledHelperLogs === true,
      diagnosticsLogPath: options.diagnosticsLogPath,
      backendLogPath: options.backendLogPath,
      launcherLogPath: options.launcherLogPath,
      automationEntries: entries,
    })
  }

  function buildSources(registry, sourceContext) {
    return registry.buildTosSourceRegistry({
      diagnosticsLogPath: sourceContext.diagnosticsLogPath,
      backendLogPath: sourceContext.backendLogPath,
      launcherLogPath: sourceContext.launcherLogPath,
      logsDir: sourceContext.logsDir,
      automationEntries: sourceContext.automationEntries,
    })
  }

  function loadModules() {
    modulesPromise ||= Promise.all([
      import(pathToFileURL(path.join(helperRoot, 'collector.mjs')).href),
      import(pathToFileURL(path.join(helperRoot, 'registry.mjs')).href),
    ]).then(([collector, registry]) => ({ collector, registry }))
    return modulesPromise
  }
}

function readTrustedOrigins(explicitOrigins) {
  const configured = Array.isArray(explicitOrigins)
    ? explicitOrigins
    : String(process.env.TOS_TRUSTED_WEB_ORIGINS || '').split(',')
  const normalized = configured.map(normalizeOrigin).filter(Boolean)
  return new Set([...DEFAULT_TRUSTED_ORIGINS, ...normalized])
}

function isTrustedEvidenceOrigin(rawOrigin, trustedOrigins = DEFAULT_TRUSTED_ORIGINS) {
  const origin = normalizeOrigin(rawOrigin)
  if (!origin) return false
  if (trustedOrigins.has(origin)) return true
  try {
    const parsed = new URL(origin)
    return parsed.protocol === 'http:'
      && ['127.0.0.1', 'localhost'].includes(parsed.hostname.toLowerCase())
  } catch (_error) {
    return false
  }
}

function normalizeOrigin(value) {
  const raw = String(value || '').trim()
  if (!raw) return ''
  try {
    const parsed = new URL(raw)
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return ''
    if (parsed.pathname !== '/' || parsed.search || parsed.hash) return ''
    return parsed.origin
  } catch (_error) {
    return ''
  }
}

module.exports = {
  createRunObserverEvidenceBridge,
  isTrustedEvidenceOrigin,
}
