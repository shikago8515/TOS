import { createEvidencePoller } from './poller.mjs'
import { buildTosSourceRegistry } from './registry.mjs'

export function createTosEvidenceHelper(options) {
  const getSources = () => buildTosSourceRegistry({
    diagnosticsLogPath: options.diagnosticsLogPath,
    backendLogPath: options.backendLogPath,
    launcherLogPath: options.launcherLogPath,
    logsDir: options.logsDir,
    automationEntries: options.getAutomationEntries(),
  })
  return createEvidencePoller({ ...options, getSources })
}

export { collectEvidencePage, validateEvidenceRequest } from './collector.mjs'
export { buildTosSourceRegistry, publicSourceRegistry } from './registry.mjs'
