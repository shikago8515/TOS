import path from 'node:path'

import { createEvidencePoller } from './poller.mjs'
import { buildTosSourceRegistry } from './registry.mjs'

export function createTosEvidenceHelper(options) {
  const getSourceContext = () => {
    const dynamic = typeof options.getEvidenceSourceContext === 'function'
      ? options.getEvidenceSourceContext() || {}
      : {}
    return {
      diagnosticsLogPath: dynamic.diagnosticsLogPath || options.diagnosticsLogPath,
      backendLogPath: dynamic.backendLogPath || options.backendLogPath,
      launcherLogPath: dynamic.launcherLogPath || options.launcherLogPath,
      logsDir: dynamic.logsDir || options.logsDir,
      automationEntries: Array.isArray(dynamic.automationEntries)
        ? dynamic.automationEntries
        : options.getAutomationEntries(),
      allowedRoots: Array.isArray(dynamic.allowedRoots)
        ? dynamic.allowedRoots
        : options.allowedRoots,
      sourceBoundaries: dynamic.sourceBoundaries instanceof Map
        ? dynamic.sourceBoundaries
        : new Map(),
    }
  }
  const getSources = () => {
    const context = getSourceContext()
    return buildTosSourceRegistry({
      ...context,
      bindingSession: options.getBindingSession?.() || null,
    }).map((source) => {
      const boundary = context.sourceBoundaries.get(normalizePathKey(source.localPath))
      return boundary ? { ...source, bindingBoundary: boundary } : source
    })
  }
  const getAllowedRoots = () => getSourceContext().allowedRoots
  return createEvidencePoller({ ...options, getAllowedRoots, getSources })
}

function normalizePathKey(value) {
  const resolved = path.resolve(String(value || ''))
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

export { collectEvidencePage, validateEvidenceRequest } from './collector.mjs'
export { buildTosSourceRegistry, publicSourceRegistry } from './registry.mjs'
