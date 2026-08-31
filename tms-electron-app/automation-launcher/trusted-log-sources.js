const fs = require('node:fs')
const crypto = require('node:crypto')
const path = require('node:path')

const STANDARD_APP_LOG_DIRECTORIES = Object.freeze([
  'TOS-Automation-Helper',
  'TOS',
  'tms-integration-tool',
])

function resolveTrustedLogSourceContext(options = {}) {
  const userDataDir = requireDirectory(options.userDataDir, 'trusted log user data directory')
  const logsDir = options.useInstalledHelperLogs === true
    ? installedHelperLogsDirectory(options.appDataDir)
    : path.join(userDataDir, 'logs')
  const logRoots = trustedLogRoots({
    logsDir,
    appDataDir: options.appDataDir,
  })
  const diagnosticsLogPath = resolveFixedLogPath({
    explicitPath: options.diagnosticsLogPath,
    fallbackPath: path.join(logsDir, 'diagnostics.jsonl'),
    fileName: 'diagnostics.jsonl',
    logRoots,
  })
  const backendLogPath = resolveFixedLogPath({
    explicitPath: options.backendLogPath,
    fallbackPath: path.join(logsDir, 'backend.log'),
    fileName: 'backend.log',
    logRoots,
  })
  const launcherLogPath = resolveFixedLogPath({
    explicitPath: options.launcherLogPath,
    fallbackPath: path.join(logsDir, 'automation-launcher.log'),
    fileName: 'automation-launcher.log',
    logRoots,
  })
  const automationEntries = resolveTrustedAutomationLogEntries(
    options.automationEntries,
    { logsDir, logRoots },
  )
  const claimedSourcePaths = new Set([
    diagnosticsLogPath,
    backendLogPath,
    launcherLogPath,
    ...automationEntries.map((entry) => entry.logPath),
  ].map(normalizePathKey))
  for (const entry of resolveTrustedAutomationLogEntries(
    discoverTrustedDirectoryLogEntries(logsDir),
    { logsDir, logRoots: [logsDir] },
  )) {
    const sourceKey = normalizePathKey(entry.logPath)
    if (claimedSourcePaths.has(sourceKey)) continue
    claimedSourcePaths.add(sourceKey)
    automationEntries.push(entry)
  }
  const allowedSourcePaths = uniquePaths([
    diagnosticsLogPath,
    backendLogPath,
    launcherLogPath,
    ...automationEntries.map((entry) => entry.logPath),
  ])
  const candidateSourcePaths = uniquePaths([
    ...logRoots.flatMap((root) => [
      path.join(root, 'diagnostics.jsonl'),
      path.join(root, 'backend.log'),
      path.join(root, 'automation-launcher.log'),
    ]),
    ...allowedSourcePaths,
    ...automationEntries.flatMap((entry) => logRoots.map(
      (root) => path.join(root, `${safeComponent(entry.id)}.log`),
    )),
  ])

  return {
    logsDir,
    logRoots,
    diagnosticsLogPath,
    backendLogPath,
    launcherLogPath,
    automationEntries,
    allowedSourcePaths,
    candidateSourcePaths,
  }
}

function installedHelperLogsDirectory(appDataDir) {
  const rawAppDataDir = String(appDataDir || process.env.APPDATA || '').trim()
  if (!rawAppDataDir) throw new TypeError('installed helper AppData directory is unavailable')
  const resolvedAppDataDir = requireDirectory(rawAppDataDir, 'installed helper AppData directory')
  // 本地开发只能切换到安装版小助手这一处固定目录，不接受调用方提供
  // 任意日志路径，Web/Observer 请求也无法改变该选择。
  return path.join(resolvedAppDataDir, 'TOS-Automation-Helper', 'logs')
}

function discoverTrustedDirectoryLogEntries(logsDir) {
  const trustedDirectory = requireDirectory(logsDir, 'trusted automation log directory')
  let entries
  try {
    entries = fs.readdirSync(trustedDirectory, { withFileTypes: true })
  } catch (_error) {
    return []
  }
  return entries
    .filter((entry) => entry.isFile() && /\.log$/i.test(entry.name))
    .sort((left, right) => left.name.localeCompare(right.name, 'en'))
    .map((entry) => ({
      id: componentForLogFilename(entry.name),
      name: entry.name,
      logPath: path.join(trustedDirectory, entry.name),
      discoveredLog: true,
    }))
}

function componentForLogFilename(filename) {
  // 文件名可以包含空格、Unicode，且清洗/Unicode 归一化后可能相同。
  // 对原始 basename 使用完整 SHA-256，避免两个真实目录项映射到同一逻辑 ID。
  const digest = crypto.createHash('sha256').update(String(filename || ''), 'utf8').digest('hex')
  return `local-log-${digest}`
}

function resolveTrustedAutomationLogEntries(entries, context) {
  const logsDir = requireDirectory(context?.logsDir, 'trusted automation log directory')
  const logRoots = uniquePaths(context?.logRoots || [logsDir])
  return (Array.isArray(entries) ? entries : [])
    .filter((entry) => entry && typeof entry === 'object' && !Array.isArray(entry))
    .map((entry) => {
      const component = safeComponent(entry.id)
      if (!component) return null
      const declaredPath = trustedDeclaredLogPath(entry.logPath, logRoots)
      const discoveredPath = newestExistingFile(
        logRoots.map((root) => path.join(root, `${component}.log`)),
      )
      return {
        ...entry,
        logPath: declaredPath || discoveredPath || path.join(logsDir, `${component}.log`),
      }
    })
    .filter(Boolean)
}

function trustedLogRoots(options = {}) {
  const logsDir = requireDirectory(options.logsDir, 'trusted log directory')
  const appDataDir = String(options.appDataDir || process.env.APPDATA || '').trim()
  const appDataRoots = appDataDir
    ? STANDARD_APP_LOG_DIRECTORIES.map((name) => path.join(path.resolve(appDataDir), name, 'logs'))
    : []
  return uniquePaths([logsDir, ...appDataRoots])
}

function resolveFixedLogPath({ explicitPath, fallbackPath, fileName, logRoots }) {
  const explicit = String(explicitPath || '').trim()
  if (explicit) {
    const resolved = path.resolve(explicit)
    if (isFilesystemRoot(resolved)) throw new TypeError('trusted log path is invalid')
    return resolved
  }
  return newestExistingFile(logRoots.map((root) => path.join(root, fileName)))
    || path.resolve(fallbackPath)
}

function newestExistingFile(candidates) {
  let selected = null
  for (const candidate of uniquePaths(candidates)) {
    try {
      const info = fs.statSync(candidate)
      if (!info.isFile()) continue
      if (!selected || info.mtimeMs > selected.modifiedAtMs) {
        selected = { filePath: candidate, modifiedAtMs: info.mtimeMs }
      }
    } catch (_error) {
      // Optional historical log roots are expected to be absent on some installs.
    }
  }
  return selected?.filePath || ''
}

function trustedDeclaredLogPath(value, logRoots) {
  const raw = String(value || '').trim()
  if (!raw) return ''
  const candidate = path.resolve(raw)
  if (isFilesystemRoot(candidate)) return ''
  return logRoots.some((root) => isPathInside(candidate, root)) ? candidate : ''
}

function isPathInside(candidate, root) {
  const relative = path.relative(path.resolve(root), path.resolve(candidate))
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

function uniquePaths(values) {
  const output = []
  const seen = new Set()
  for (const value of values || []) {
    const raw = String(value || '').trim()
    if (!raw) continue
    const resolved = path.resolve(raw)
    if (isFilesystemRoot(resolved)) continue
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved
    if (seen.has(key)) continue
    seen.add(key)
    output.push(resolved)
  }
  return output
}

function normalizePathKey(value) {
  const resolved = path.resolve(String(value || ''))
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function safeComponent(value) {
  return String(value || '').replace(/[^A-Za-z0-9._-]/g, '').slice(0, 96)
}

function requireDirectory(value, label) {
  const resolved = path.resolve(String(value || ''))
  if (isFilesystemRoot(resolved)) throw new TypeError(`${label} is invalid`)
  return resolved
}

function isFilesystemRoot(value) {
  return !value || value === path.parse(value).root
}

module.exports = {
  STANDARD_APP_LOG_DIRECTORIES,
  resolveTrustedAutomationLogEntries,
  resolveTrustedLogSourceContext,
  trustedLogRoots,
  discoverTrustedDirectoryLogEntries,
  componentForLogFilename,
}
