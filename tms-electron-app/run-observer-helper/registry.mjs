import path from 'node:path'

export function publicSourceRegistry(sources) {
  return sources.map((source) => ({
    sourceId: source.sourceId,
    kind: source.kind,
    component: source.component,
    label: source.label,
    capabilities: ['search', 'time-range', 'cursor-before', 'cursor-after'],
  }))
}

export function buildTosSourceRegistry(options) {
  const sources = [
    source('electron.diagnostics', 'jsonl', 'electron-main', 'TOS desktop diagnostics', options.diagnosticsLogPath),
    source('electron.backend', 'text', 'backend', 'TOS desktop backend', options.backendLogPath),
    source('tos.backend', 'text', 'tms-backend', 'TOS API backend', options.backendLogPath),
    source('automation.launcher', 'text', 'automation-launcher', 'Automation launcher', options.launcherLogPath),
  ]
  const registeredComponents = new Set(sources.map((item) => item.component))
  for (const entry of options.automationEntries || []) {
    const component = safeId(entry?.id)
    if (!component) continue
    const localPath = entry?.logPath || path.join(options.logsDir, `${component}.log`)
    const label = String(entry?.name || component).slice(0, 128)
    for (const logicalComponent of logicalComponents(entry, component)) {
      if (registeredComponents.has(logicalComponent)) continue
      registeredComponents.add(logicalComponent)
      sources.push(source(
        `automation.${logicalComponent}`,
        'text',
        logicalComponent,
        logicalComponent === component ? label : `${label} (${logicalComponent})`.slice(0, 128),
        localPath,
      ))
    }
  }
  return sources
}

function logicalComponents(entry, primaryComponent) {
  const aliases = Array.isArray(entry?.runObserverComponents)
    ? entry.runObserverComponents
    : []
  return [primaryComponent, ...aliases]
    .map(safeId)
    .filter(Boolean)
}

function source(sourceId, kind, component, label, localPath) {
  return { sourceId, kind, component, label, localPath: path.resolve(localPath) }
}

function safeId(value) {
  return String(value || '').replace(/[^A-Za-z0-9._-]/g, '').slice(0, 96)
}
