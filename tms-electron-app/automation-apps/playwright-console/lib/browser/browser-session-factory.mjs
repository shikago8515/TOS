import {
  EMBEDDED_BROWSER_MODE,
  EMBEDDED_IF_AVAILABLE_BROWSER_MODE,
  normalizeBrowserMode,
} from "./browser-mode.mjs";
import { createBrowserRunContext } from "./browser-run-context.mjs";

const DEFAULT_TARGET_SELECTION_TIMEOUT_MS = 30000;

function resolveBrowserEngine(browserEngines, browserName) {
  return browserEngines?.[browserName] || browserEngines?.chromium;
}

function objectValue(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function safePageUrl(page) {
  try {
    return String(page?.url?.() || "");
  } catch {
    return "";
  }
}

function safeUrlPreview(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  try {
    const parsed = new URL(raw);
    parsed.username = "";
    parsed.password = "";
    const text = parsed.toString();
    return text.length > 180 ? `${text.slice(0, 177)}...` : text;
  } catch {
    return raw.length > 180 ? `${raw.slice(0, 177)}...` : raw;
  }
}

function automationMarkerFromUrl(value) {
  const raw = String(value || "");
  const match = raw.match(/(?:[?#&])hermesAutomation=([^&#]+)/);
  if (!match) return "";

  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

function pageMatchesExpectedUrl(pageUrl, expectedUrl, expectedMarker) {
  if (pageUrl === expectedUrl) {
    return true;
  }
  if (!expectedMarker) {
    return false;
  }

  const encodedMarker = encodeURIComponent(expectedMarker);
  return pageUrl.includes(`hermesAutomation=${encodedMarker}`)
    || pageUrl.includes(`hermesAutomation=${expectedMarker}`);
}

function collectCdpPages(browser) {
  const contexts = typeof browser?.contexts === "function" ? browser.contexts() : [];
  const pages = [];

  for (const context of contexts) {
    const contextPages = typeof context?.pages === "function" ? context.pages() : [];
    for (const page of contextPages) {
      pages.push({
        context,
        page,
        url: safePageUrl(page),
      });
    }
  }

  return pages;
}

export async function selectEmbeddedCdpPage({
  browser,
  contextOptions,
  pollIntervalMs = 100,
  targetSelectionTimeoutMs = DEFAULT_TARGET_SELECTION_TIMEOUT_MS,
  targetUrl,
} = {}) {
  const expectedUrl = String(targetUrl || "").trim();
  const expectedMarker = automationMarkerFromUrl(expectedUrl);
  const startedAt = Date.now();

  while (true) {
    const pages = collectCdpPages(browser);

    if (expectedUrl) {
      const exactMatch = pages.find(item => pageMatchesExpectedUrl(item.url, expectedUrl, expectedMarker));
      if (exactMatch) {
        return {
          context: exactMatch.context,
          page: exactMatch.page,
        };
      }
    } else if (pages.length === 1) {
      return {
        context: pages[0].context,
        page: pages[0].page,
      };
    }

    if (Date.now() - startedAt >= targetSelectionTimeoutMs) {
      if (!expectedUrl && pages.length === 0) {
        const context = browser.contexts()[0] || await browser.newContext(contextOptions);
        return {
          context,
          page: await context.newPage(),
        };
      }

      const observedUrls = pages.map(item => safeUrlPreview(item.url)).filter(Boolean);
      throw new Error(
        expectedUrl
          ? `Embedded browser CDP target not found for URL ${safeUrlPreview(expectedUrl)}. Observed targets: ${observedUrls.join(" | ") || "none"}.`
          : `Embedded browser CDP target is ambiguous. Observed targets: ${observedUrls.join(" | ") || "none"}.`,
      );
    }

    await sleep(pollIntervalMs);
  }
}

async function createLocalBrowserSession({
  browserEngines,
  buildVisibleBrowserLaunchOptions,
  config,
  contextOptions: requestedContextOptions,
  launchOptions: requestedLaunchOptions,
  persistentProfileDir,
  runContext,
}) {
  const browserName = String(config?.browser || "chromium");
  const engine = resolveBrowserEngine(browserEngines, browserName);
  if (!engine) {
    throw new Error(`Playwright browser engine is unavailable: ${browserName}`);
  }

  const launchOptions = {
    headless: runContext.headless,
    slowMo: Number(config?.slowMo ?? 0),
    ...objectValue(config?.launchOptions),
    ...objectValue(requestedLaunchOptions),
  };
  const browserLaunchOptions = typeof buildVisibleBrowserLaunchOptions === "function"
    ? buildVisibleBrowserLaunchOptions(launchOptions, browserName)
    : launchOptions;
  const contextOptions = {
    acceptDownloads: true,
    viewport: null,
    ...objectValue(requestedContextOptions),
  };

  if (persistentProfileDir) {
    const context = await engine.launchPersistentContext(String(persistentProfileDir), {
      ...browserLaunchOptions,
      ...contextOptions,
    });
    const browser = context.browser();
    const page = context.pages()[0] || await context.newPage();

  return {
    browser,
    canCreatePages: true,
    context,
    page,
    runContext: {
      ...runContext,
      effectiveBrowserMode: "local",
      singlePage: false,
    },
    singlePage: false,
    async close() {
      await context.close().catch(() => undefined);
    },
  };
  }

  const browser = await engine.launch(browserLaunchOptions);
  const context = await browser.newContext(contextOptions);
  const page = await context.newPage();

  return {
    browser,
    canCreatePages: true,
    context,
    page,
    runContext: {
      ...runContext,
      effectiveBrowserMode: "local",
      singlePage: false,
    },
    singlePage: false,
    async close() {
      await context.close().catch(() => undefined);
      await browser.close().catch(() => undefined);
    },
  };
}

async function createEmbeddedCdpBrowserSession({ browserEngines, contextOptions: requestedContextOptions, runContext }) {
  const cdpUrl = String(runContext?.embedded?.cdpUrl || "").trim();
  if (!cdpUrl) {
    throw new Error("Embedded browser mode requires an embedded CDP URL.");
  }

  const engine = browserEngines?.chromium;
  if (!engine || typeof engine.connectOverCDP !== "function") {
    throw new Error("Playwright chromium.connectOverCDP is required for embedded browser mode.");
  }

  const browser = await engine.connectOverCDP(cdpUrl);
  const contextOptions = {
    acceptDownloads: true,
    viewport: null,
    ...objectValue(requestedContextOptions),
  };
  const targetUrl = String(runContext?.embedded?.url || "").trim();
  let selected;
  try {
    selected = await selectEmbeddedCdpPage({
      browser,
      contextOptions,
      targetSelectionTimeoutMs: Number(runContext?.embedded?.targetSelectionTimeoutMs || DEFAULT_TARGET_SELECTION_TIMEOUT_MS),
      targetUrl,
    });
  } catch (error) {
    await browser.close().catch(() => undefined);
    throw error;
  }
  const context = selected.context;
  const page = selected.page;

  return {
    browser,
    canCreatePages: false,
    context,
    page,
    runContext: {
      ...runContext,
      effectiveBrowserMode: "embedded",
      singlePage: true,
    },
    singlePage: true,
    async close() {
      await browser.close().catch(() => undefined);
    },
  };
}

export async function createBrowserSession({
  browserEngines,
  buildVisibleBrowserLaunchOptions,
  config,
  contextOptions,
  launchOptions,
  log,
  persistentProfileDir,
  purpose = "",
  runContext,
} = {}) {
  const normalizedRunContext = createBrowserRunContext({}, {
    ...(runContext || {}),
    config,
  });
  const requestedMode = normalizeBrowserMode(normalizedRunContext.browserMode);
  const canUseEmbedded = requestedMode === EMBEDDED_BROWSER_MODE
    || requestedMode === EMBEDDED_IF_AVAILABLE_BROWSER_MODE;

  if (canUseEmbedded && normalizedRunContext.embedded.cdpUrl) {
    try {
      return await createEmbeddedCdpBrowserSession({
        browserEngines,
        contextOptions,
        runContext: normalizedRunContext,
      });
    } catch (error) {
      if (requestedMode === EMBEDDED_BROWSER_MODE) {
        throw error;
      }

      if (typeof log === "function") {
        log("Embedded browser mode could not attach to the requested CDP target; using local browser fallback.", {
          error: error instanceof Error ? error.message : String(error),
          purpose,
          runId: normalizedRunContext.runId,
        });
      }
    }
  }

  if (canUseEmbedded && requestedMode === EMBEDDED_BROWSER_MODE) {
    throw new Error("Embedded browser mode requires an embedded CDP descriptor.");
  }

  if (canUseEmbedded && typeof log === "function") {
    log("Embedded browser mode requested without CDP descriptor; using local browser fallback.", {
      purpose,
      runId: normalizedRunContext.runId,
    });
  }

  return createLocalBrowserSession({
    browserEngines,
    buildVisibleBrowserLaunchOptions,
    config,
    contextOptions,
    launchOptions,
    persistentProfileDir,
    runContext: normalizedRunContext,
  });
}
