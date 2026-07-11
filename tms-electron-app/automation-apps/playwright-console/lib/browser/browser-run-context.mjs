import { LOCAL_BROWSER_MODE, normalizeBrowserMode } from "./browser-mode.mjs";

export function toBoolean(value, fallback = false) {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  const text = String(value ?? "").trim().toLowerCase();
  if (["1", "true", "yes", "y", "on"].includes(text)) return true;
  if (["0", "false", "no", "n", "off"].includes(text)) return false;
  return Boolean(fallback);
}

function text(value, fallback = "") {
  const normalized = String(value ?? "").trim();
  return normalized || String(fallback || "");
}

function objectValue(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function positiveNumber(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function resolveBrowserRunId(body = {}, fallback = "", options = {}) {
  const source = objectValue(body);
  const explicitRunContext = objectValue(
    source.browserRunContext || source.browser_run_context || options.browserRunContext || options.browser_run_context
  );
  const embedded = objectValue(
    explicitRunContext.embedded || explicitRunContext.embeddedBrowser || source.embeddedBrowser || source.embedded || options.embedded
  );

  return text(
    source.runId
      || source.run_id
      || source.backendRunId
      || source.backend_run_id
      || source.browserRunId
      || source.browser_run_id
      || explicitRunContext.runId
      || explicitRunContext.run_id
      || embedded.runId
      || embedded.run_id
      || options.runId
      || options.run_id,
    fallback
  );
}

export function createBrowserRunContext(body = {}, options = {}) {
  const explicitRunContext = objectValue(
    body.browserRunContext || body.browser_run_context || options.browserRunContext || options.browser_run_context
  );
  const embedded = objectValue(
    explicitRunContext.embedded || explicitRunContext.embeddedBrowser || body.embeddedBrowser || body.embedded || options.embedded
  );
  const profile = objectValue(
    explicitRunContext.profile || explicitRunContext.browserProfile || body.browserProfile || body.profile || options.profile
  );
  const browserMode = normalizeBrowserMode(
    explicitRunContext.browserMode ?? explicitRunContext.browser_mode ?? body.browserMode ?? body.browser_mode ?? options.browserMode,
    options.defaultBrowserMode || LOCAL_BROWSER_MODE
  );

  return {
    runId: text(options.runId || resolveBrowserRunId(body, "", options)),
    automationId: text(options.automationId || body.automationId || body.automation_id || explicitRunContext.automationId || explicitRunContext.automation_id),
    browserMode,
    headless: toBoolean(options.headless ?? body.headless ?? explicitRunContext.headless, options.config?.headless ?? false),
    embedded: {
      sessionId: text(embedded.sessionId || embedded.session_id || body.browserSessionId),
      tabId: text(embedded.tabId || embedded.tab_id || body.browserTabId),
      partition: text(embedded.partition || body.browserPartition),
      cdpUrl: text(embedded.cdpUrl || embedded.cdp_url || body.cdpUrl),
      targetSelectionTimeoutMs: positiveNumber(
        embedded.targetSelectionTimeoutMs || embedded.target_selection_timeout_ms || body.browserTargetSelectionTimeoutMs,
      ),
      url: text(embedded.url || body.browserUrl || body.url),
    },
    profile: {
      mode: text(profile.mode || body.profileMode, "ephemeral"),
      profileId: text(profile.profileId || profile.profile_id || body.profileId),
    },
  };
}

export function browserMetadataFromRunContext(runContext = {}) {
  const context = createBrowserRunContext({}, runContext);

  return {
    browserMode: context.browserMode,
    browserSessionId: context.embedded.sessionId,
    browserTabId: context.embedded.tabId,
    browserPartition: context.embedded.partition,
    browserUrl: context.embedded.url,
    browserProfileMode: context.profile.mode,
    browserProfileId: context.profile.profileId,
  };
}

export function browserQueueMetadataFromBody(body = {}, metadata = {}) {
  const runContext = createBrowserRunContext(body);
  const publicMetadata = {
    ...(metadata && typeof metadata === "object" ? metadata : {}),
    runId: runContext.runId,
    ...browserMetadataFromRunContext(runContext),
  };

  return Object.fromEntries(
    Object.entries(publicMetadata).filter(([, value]) => text(value))
  );
}

export function browserMetadataFromActiveRun(activeRun = {}) {
  const run = activeRun && typeof activeRun === "object" ? activeRun : {};
  const metadata = {
    ...browserMetadataFromRunContext(run.browserRunContext || run.runContext || run),
  };
  const passthroughKeys = [
    "runId",
    "browserMode",
    "effectiveBrowserMode",
    "browserSessionId",
    "browserTabId",
    "browserPartition",
    "browserUrl",
    "browserProfileMode",
    "browserProfileId",
    "requestedBrowserMode",
    "browserModeFallbackReason",
  ];

  for (const key of passthroughKeys) {
    const value = text(run[key]);
    if (value) {
      metadata[key] = value;
    }
  }

  return Object.fromEntries(
    Object.entries(metadata).filter(([, value]) => text(value))
  );
}

export function attachBrowserMetadata(run, runContext = {}) {
  return {
    ...(run || {}),
    ...browserMetadataFromRunContext(runContext),
  };
}

export function attachActiveRunMetadata(result, activeRun = {}) {
  return {
    ...(result || {}),
    ...browserMetadataFromActiveRun(activeRun),
  };
}
