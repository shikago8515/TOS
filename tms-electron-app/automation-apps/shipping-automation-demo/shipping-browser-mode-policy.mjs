import {
  EMBEDDED_BROWSER_MODE,
  EMBEDDED_IF_AVAILABLE_BROWSER_MODE,
  LOCAL_BROWSER_MODE,
  normalizeBrowserMode,
} from "./shared/browser-mode.mjs";

export const LOCAL_BROWSER_EXTENSION_FALLBACK_REASON = "requires-local-browser-extension";

export function resolveLocalExtensionBrowserModePolicy(runContext = {}, options = {}) {
  const requiresLocalBrowserExtension = Boolean(options?.requiresLocalBrowserExtension);
  const requestedBrowserMode = normalizeBrowserMode(runContext?.browserMode);

  if (
    requiresLocalBrowserExtension
    && [EMBEDDED_BROWSER_MODE, EMBEDDED_IF_AVAILABLE_BROWSER_MODE].includes(requestedBrowserMode)
  ) {
    return {
      browserModeFallbackReason: LOCAL_BROWSER_EXTENSION_FALLBACK_REASON,
      requestedBrowserMode,
      runContext: {
        ...(runContext || {}),
        browserMode: LOCAL_BROWSER_MODE,
      },
    };
  }

  return {
    requestedBrowserMode,
    runContext: runContext || {},
  };
}

export function applyBrowserModeFallbackMetadata(target, policy = {}) {
  if (!target || typeof target !== "object" || !policy?.browserModeFallbackReason) {
    return target;
  }

  target.requestedBrowserMode = policy.requestedBrowserMode;
  target.browserModeFallbackReason = policy.browserModeFallbackReason;
  target.browserMode = LOCAL_BROWSER_MODE;
  target.effectiveBrowserMode = LOCAL_BROWSER_MODE;
  if (policy.runContext) {
    target.browserRunContext = policy.runContext;
  }
  return target;
}
