import { lstatSync } from 'node:fs'
import path from 'node:path'

const BASE_SOURCE_CAPABILITIES = Object.freeze([
  'search',
  'time-range',
  'cursor-before',
  'cursor-after',
  'level-filter',
])
export const FULL_LOG_ATTACHMENT_CAPABILITY = 'full-log-attachment'

export function publicSourceRegistry(sources) {
  return sources.map((source) => ({
    sourceId: source.sourceId,
    kind: source.kind,
    component: source.component,
    label: source.label,
    capabilities: publicCapabilities(source.capabilities),
  }))
}

export function buildTosSourceRegistry(options) {
  const sources = []
  const claimedAttachmentPaths = new Set()
  const bindingSession = normalizeBindingSession(options.bindingSession)
  const currentBindingScope = bindingSession
    ? {
        bindingId: bindingSession.bindingId,
        bindingIssuedAt: bindingSession.bindingIssuedAt,
      }
    : {}
  if (bindingSession) {
    sources.push(source(
      'helper.runtime',
      'jsonl',
      'helper-runtime',
      'TOS Helper current binding runtime',
      bindingSession.logPath,
      {
        bindingId: bindingSession.bindingId,
        bindingIssuedAt: bindingSession.bindingIssuedAt,
      },
    ))
  }
  sources.push(
    // diagnostics.jsonl is the one bounded error/diagnostic source used by
    // administrator conversations. Binding it to the active account session
    // prevents a request leased before re-pairing from reading the next
    // account's local evidence.
    source(
      'electron.diagnostics',
      'jsonl',
      'electron-main',
      'TOS desktop error diagnostics',
      options.diagnosticsLogPath,
      currentBindingScope,
    ),
    source(
      'electron.backend',
      'text',
      'backend',
      'TOS desktop backend',
      options.backendLogPath,
      currentBindingScope,
      claimFullLogAttachment(options.backendLogPath, options.logsDir, claimedAttachmentPaths),
    ),
    // tos.backend is a search alias for the same physical backend.log. Only
    // the canonical electron.backend source may publish a file attachment.
    source('tos.backend', 'text', 'tms-backend', 'TOS API backend', options.backendLogPath, currentBindingScope),
    source(
      'automation.launcher',
      'text',
      'automation-launcher',
      'Automation launcher',
      options.launcherLogPath,
      currentBindingScope,
      claimFullLogAttachment(options.launcherLogPath, options.logsDir, claimedAttachmentPaths),
    ),
  )
  const registeredComponents = new Set(sources.map((item) => item.component))
  const automationSources = []
  for (const entry of options.automationEntries || []) {
    const component = safeId(entry?.id)
    if (!component) continue
    const localPath = entry?.logPath || path.join(options.logsDir, `${component}.log`)
    const label = String(entry?.name || component).slice(0, 128)
    automationSources.push({ component, entry, label, localPath })
  }
  // 先注册每个物理文件的 primary source，避免前一条目的业务 alias 抢占
  // 后一条目的 canonical component，导致真实日志文件完全不可见。
  for (const item of automationSources) {
    if (registeredComponents.has(item.component)) continue
    registeredComponents.add(item.component)
    sources.push(source(
      `automation.${item.component}`,
      'text',
      item.component,
      item.label,
      item.localPath,
      currentBindingScope,
      claimFullLogAttachment(item.localPath, options.logsDir, claimedAttachmentPaths),
    ))
  }
  // Alias 仅用于检索同一物理文件，永远不拥有整份文件导出能力。
  for (const item of automationSources) {
    for (const logicalComponent of logicalAliases(item.entry, item.component)) {
      if (registeredComponents.has(logicalComponent)) continue
      registeredComponents.add(logicalComponent)
      sources.push(source(
        `automation.${logicalComponent}`,
        'text',
        logicalComponent,
        `${item.label} (${logicalComponent})`.slice(0, 128),
        item.localPath,
        currentBindingScope,
      ))
    }
  }
  return sources
}

function logicalAliases(entry, primaryComponent) {
  const aliases = Array.isArray(entry?.runObserverComponents)
    ? entry.runObserverComponents
    : []
  return aliases
    .map(safeId)
    .filter((value) => value && value !== primaryComponent)
}

function source(sourceId, kind, component, label, localPath, scope = {}, extraCapabilities = []) {
  return {
    sourceId,
    kind,
    component,
    label,
    localPath: path.resolve(localPath),
    ...scope,
    capabilities: publicCapabilities([...BASE_SOURCE_CAPABILITIES, ...extraCapabilities]),
  }
}

function claimFullLogAttachment(localPath, logsDir, claimedPaths) {
  const rawPath = String(localPath || '').trim()
  const rawLogsDir = String(logsDir || '').trim()
  if (!rawPath || !rawLogsDir) return []
  const resolved = path.resolve(rawPath)
  const trustedDirectory = path.resolve(rawLogsDir)
  if (path.extname(resolved).toLowerCase() !== '.log'
      || normalizePathKey(path.dirname(resolved)) !== normalizePathKey(trustedDirectory)) {
    return []
  }
  try {
    // 附件能力只授予固定日志目录中当前真实存在的普通文件。声明但尚未
    // 生成的日志、目录和符号链接仍可作为只读检索源注册，但不能导出整份文件。
    if (!lstatSync(resolved).isFile()) return []
  } catch {
    return []
  }
  const sourceKey = normalizePathKey(resolved)
  if (claimedPaths.has(sourceKey)) return []
  claimedPaths.add(sourceKey)
  return [FULL_LOG_ATTACHMENT_CAPABILITY]
}

function publicCapabilities(values) {
  return [...new Set(
    (Array.isArray(values) ? values : BASE_SOURCE_CAPABILITIES)
      .map((value) => String(value || '').trim())
      .filter((value) => /^[A-Za-z][A-Za-z0-9._-]{0,63}$/.test(value)),
  )]
}

function normalizePathKey(value) {
  const resolved = path.resolve(String(value || ''))
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function normalizeBindingSession(value) {
  const bindingId = String(value?.bindingId || '').trim().toLowerCase()
  const logPath = String(value?.logPath || '').trim()
  if (!bindingId || !logPath) return null
  const bindingIssuedAt = String(value?.bindingIssuedAt || '').trim()
  return {
    bindingId,
    bindingIssuedAt: Number.isFinite(Date.parse(bindingIssuedAt)) ? bindingIssuedAt : '',
    logPath,
  }
}

function safeId(value) {
  return String(value || '').replace(/[^A-Za-z0-9._-]/g, '').slice(0, 96)
}
