export type AutomationBrowserDisplayMode = 'local' | 'embedded' | 'embedded_if_available'

interface AutomationBrowserSessionDescriptor {
  automationId?: string
  browserPartition?: string
  browserRunContext?: {
    automationId?: string
    browserMode?: AutomationBrowserDisplayMode
    embedded?: {
      automationId?: string
      cdpUrl?: string
      partition?: string
      runId?: string
      sessionId?: string
      tabId?: string
      url?: string
    }
    profile?: {
      mode?: string
      profileId?: string
    }
    runId?: string
  }
  browserSessionId?: string
  browserTabId?: string
  browserUrl?: string
  cdpUrl?: string
  embeddedBrowser?: {
    automationId?: string
    cdpUrl?: string
    partition?: string
    runId?: string
    sessionId?: string
    tabId?: string
    url?: string
  }
  runId?: string
}

interface AttachAutomationBrowserContextOptions {
  appId?: string
  automationId?: string
  browserMode?: unknown
  compatibility?: {
    requiresLocalBrowserExtension?: boolean
  }
  metadata?: Record<string, unknown>
  runId?: string
  title?: string
  url?: string
}

interface ElectronAutomationBrowserSession {
  automationId?: string
  cdpUrl?: string
  partition?: string
  profile?: {
    mode?: string
    profileId?: string
  }
  profileId?: string
  profileMode?: string
  runId?: string
  sessionId?: string
  tabId?: string
  title?: string
  url?: string
}

const AUTOMATION_BROWSER_DISPLAY_MODES = new Set<AutomationBrowserDisplayMode>([
  'local',
  'embedded',
  'embedded_if_available',
])
const EMBEDDED_BROWSER_SETTLE_MS = 350
const LOCAL_EXTENSION_FALLBACK_REASON = 'requires-local-browser-extension'

function text(value: unknown): string {
  return String(value ?? '').trim()
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => window.setTimeout(resolve, ms))
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[char] || char)
}

function profileIdPart(value: unknown): string {
  return text(value)
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function automationBrowserProfileId(options: AttachAutomationBrowserContextOptions): string {
  return (
    profileIdPart(options.automationId) ||
    profileIdPart(options.appId) ||
    'tos-automation'
  )
}

function automationStartUrl(options: AttachAutomationBrowserContextOptions): string {
  const marker = [
    text(options.automationId) || 'tos-automation',
    text(options.runId) || 'pending-run',
    String(Date.now()),
    Math.random().toString(36).slice(2, 10),
  ].join(':')
  const title = text(options.title) || 'TOS Automation Browser'
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body data-hermes-automation="${escapeHtml(marker)}"></body></html>`
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
}

export function normalizeAutomationBrowserDisplayMode(
  value: unknown,
  fallback: AutomationBrowserDisplayMode = 'local',
): AutomationBrowserDisplayMode {
  const normalized = text(value).toLowerCase().replace(/-/g, '_') as AutomationBrowserDisplayMode
  return AUTOMATION_BROWSER_DISPLAY_MODES.has(normalized) ? normalized : fallback
}

async function readAutomationBrowserDisplayMode(): Promise<AutomationBrowserDisplayMode> {
  const getter = window.electronAPI?.getAutomationBrowserMode
  if (!getter) return 'local'

  try {
    return normalizeAutomationBrowserDisplayMode(await getter(), 'local')
  } catch (error) {
    console.warn('[automation-browser] failed to read display mode', error)
    return 'local'
  }
}

function isEmbeddedDisplayMode(mode: AutomationBrowserDisplayMode): boolean {
  return mode === 'embedded' || mode === 'embedded_if_available'
}

export function resolveCompatibleAutomationBrowserMode(
  requestedMode: AutomationBrowserDisplayMode,
  options: AttachAutomationBrowserContextOptions = {},
): {
  browserMode: AutomationBrowserDisplayMode
  browserModeFallbackReason?: string
  requestedBrowserMode?: AutomationBrowserDisplayMode
} {
  if (options.compatibility?.requiresLocalBrowserExtension && isEmbeddedDisplayMode(requestedMode)) {
    return {
      browserMode: 'local',
      browserModeFallbackReason: LOCAL_EXTENSION_FALLBACK_REASON,
      requestedBrowserMode: requestedMode,
    }
  }

  return { browserMode: requestedMode }
}

function browserSessionDescriptor(
  session: ElectronAutomationBrowserSession,
  options: AttachAutomationBrowserContextOptions,
  browserMode: AutomationBrowserDisplayMode,
): AutomationBrowserSessionDescriptor {
  const runId = text(session.runId) || text(options.runId)
  const automationId = text(session.automationId) || text(options.automationId)
  const embedded = {
    automationId,
    cdpUrl: text(session.cdpUrl),
    partition: text(session.partition),
    runId,
    sessionId: text(session.sessionId),
    tabId: text(session.tabId),
    url: text(session.url),
  }
  const profile = {
    mode: text(session.profile?.mode || session.profileMode) || 'ephemeral',
    profileId: text(session.profile?.profileId || session.profileId),
  }

  return {
    automationId,
    browserPartition: text(session.partition),
    browserRunContext: {
      automationId,
      browserMode,
      embedded,
      profile,
      runId,
    },
    browserSessionId: text(session.sessionId),
    browserTabId: text(session.tabId),
    browserUrl: text(session.url),
    cdpUrl: text(session.cdpUrl),
    embeddedBrowser: embedded,
    runId,
  }
}

async function createEmbeddedBrowserDescriptor(
  options: AttachAutomationBrowserContextOptions,
  browserMode: AutomationBrowserDisplayMode,
): Promise<AutomationBrowserSessionDescriptor | null> {
  const createAutomationBrowser = window.electronAPI?.createAutomationBrowser
  if (!createAutomationBrowser) return null

  try {
    const session = await createAutomationBrowser({
      automationId: text(options.automationId) || undefined,
      metadata: {
        ...(options.metadata || {}),
        appId: text(options.appId) || undefined,
        automationId: text(options.automationId) || undefined,
        runId: text(options.runId) || undefined,
      },
      profile: {
        mode: 'persistent',
        profileId: automationBrowserProfileId(options),
      },
      runId: text(options.runId) || undefined,
      title: text(options.title) || undefined,
      url: text(options.url) || automationStartUrl(options),
    })
    await delay(EMBEDDED_BROWSER_SETTLE_MS)
    return browserSessionDescriptor(session, options, browserMode)
  } catch (error) {
    console.warn('[automation-browser] failed to create embedded browser session', error)
    return null
  }
}

export async function attachAutomationBrowserContext<T extends Record<string, unknown>>(
  body: T,
  options: AttachAutomationBrowserContextOptions = {},
): Promise<T & Partial<AutomationBrowserSessionDescriptor> & {
  browserMode: AutomationBrowserDisplayMode
  browserModeFallbackReason?: string
  requestedBrowserMode?: AutomationBrowserDisplayMode
}> {
  const requestedMode = normalizeAutomationBrowserDisplayMode(
    options.browserMode ?? body.browserMode ?? await readAutomationBrowserDisplayMode(),
    'local',
  )
  const compatibility = resolveCompatibleAutomationBrowserMode(requestedMode, options)
  const nextBody = {
    ...body,
    ...('requestedBrowserMode' in compatibility ? { requestedBrowserMode: compatibility.requestedBrowserMode } : {}),
    ...('browserModeFallbackReason' in compatibility ? { browserModeFallbackReason: compatibility.browserModeFallbackReason } : {}),
    browserMode: compatibility.browserMode,
  }

  if (compatibility.browserMode === 'local' || body.embeddedBrowser) {
    return nextBody
  }

  const descriptor = await createEmbeddedBrowserDescriptor({
    ...options,
    automationId: options.automationId || text(body.automationId),
    runId: options.runId || text(body.runId) || text(body.backendRunId),
  }, compatibility.browserMode)

  return descriptor ? { ...nextBody, ...descriptor } : nextBody
}
