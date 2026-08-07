import { browserMetadataFromRunContext } from "./browser-run-context.mjs";

const ACTIVE_RUN_BROWSER_HANDLES_KEY = "__tosActiveRunBrowserHandles";

function setHiddenValue(target, key, value) {
  Object.defineProperty(target, key, {
    configurable: true,
    enumerable: false,
    value,
    writable: true,
  });
}

function getHandles(activeRun) {
  if (!activeRun || typeof activeRun !== "object") {
    return null;
  }
  return activeRun[ACTIVE_RUN_BROWSER_HANDLES_KEY] || null;
}

export function attachActiveRunBrowserSession(activeRun, handles = {}) {
  if (!activeRun || typeof activeRun !== "object") {
    return null;
  }

  const current = getHandles(activeRun) || {};
  const next = {
    ...current,
    attachedAt: current.attachedAt || new Date().toISOString(),
    browser: handles.browser || current.browser || null,
    browserSession: handles.browserSession || current.browserSession || null,
    context: handles.context || current.context || null,
    page: handles.page || current.page || null,
  };

  setHiddenValue(activeRun, ACTIVE_RUN_BROWSER_HANDLES_KEY, next);
  if (handles.browserSession?.runContext) {
    Object.assign(activeRun, browserMetadataFromRunContext(handles.browserSession.runContext));
    if (handles.browserSession.runContext.effectiveBrowserMode) {
      activeRun.effectiveBrowserMode = String(handles.browserSession.runContext.effectiveBrowserMode);
    }
  }
  activeRun.cancelable = true;

  if (activeRun.cancelRequested) {
    queueMicrotask(() => {
      cancelActiveRunBrowserSession(activeRun, activeRun.cancelReason || "cancel-requested-before-browser-ready")
        .catch(() => {});
    });
  }

  return next;
}

export function hasActiveRunBrowserSession(activeRun) {
  const handles = getHandles(activeRun);
  return Boolean(handles?.browserSession || handles?.page || handles?.context || handles?.browser);
}

export function updateActiveRunInPlace(activeRun, patch = {}) {
  if (!activeRun || typeof activeRun !== "object" || !patch || typeof patch !== "object") {
    return null;
  }

  const nextProgress = patch.progress && typeof patch.progress === "object"
    ? {
        ...(activeRun.progress && typeof activeRun.progress === "object" ? activeRun.progress : {}),
        ...patch.progress,
        updatedAt: new Date().toISOString(),
      }
    : activeRun.progress;

  // Browser handles are deliberately stored as a non-enumerable property.
  // Replacing the run with an object spread silently drops those handles and
  // makes an otherwise active browser impossible to cancel. Keep the registry
  // object stable and merge public progress into it instead.
  Object.assign(activeRun, patch);
  if (nextProgress) {
    activeRun.progress = nextProgress;
  }
  return activeRun;
}

export function markActiveRunCancelRequested(activeRun, reason = "user-requested") {
  if (!activeRun || typeof activeRun !== "object") {
    return null;
  }

  activeRun.cancelRequested = true;
  activeRun.cancelReason = String(reason || "user-requested");
  activeRun.cancelRequestedAt = activeRun.cancelRequestedAt || new Date().toISOString();
  activeRun.status = "cancelling";
  activeRun.progress = {
    ...(activeRun.progress || {}),
    cancelRequested: true,
    cancelReason: activeRun.cancelReason,
    phase: "cancelling",
  };
  return activeRun;
}

async function closeHandle(handle, methodName = "close") {
  if (!handle || typeof handle[methodName] !== "function") {
    return null;
  }
  await handle[methodName]();
  return true;
}

export async function cancelActiveRunBrowserSession(activeRun, reason = "user-requested") {
  if (!activeRun || typeof activeRun !== "object") {
    return {
      ok: false,
      success: false,
      message: "Automation run is not active.",
    };
  }

  markActiveRunCancelRequested(activeRun, reason);
  const handles = getHandles(activeRun);
  if (!handles) {
    return {
      ok: true,
      success: true,
      cancelRequested: true,
      closedBrowser: false,
      message: "Cancellation requested; browser session is not ready yet.",
      runId: activeRun.runId || "",
    };
  }

  const errors = [];
  let closedBrowser = false;

  try {
    closedBrowser = Boolean(await closeHandle(handles.browserSession));
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }

  if (!closedBrowser) {
    for (const handle of [handles.page, handles.context, handles.browser]) {
      try {
        closedBrowser = Boolean(await closeHandle(handle)) || closedBrowser;
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
  }

  activeRun.cancelledAt = new Date().toISOString();
  activeRun.canceledAt = activeRun.cancelledAt;
  activeRun.closedByCancel = closedBrowser;
  activeRun.status = errors.length ? "cancel-error" : "cancelled";
  activeRun.progress = {
    ...(activeRun.progress || {}),
    cancelRequested: true,
    cancelReason: activeRun.cancelReason,
    closedBrowser,
    phase: activeRun.status,
  };

  return {
    ok: errors.length === 0,
    success: errors.length === 0,
    cancelRequested: true,
    closedBrowser,
    errors,
    message: errors.length
      ? `Cancellation requested, but browser close reported ${errors.length} error(s).`
      : "Automation run cancellation requested.",
    runId: activeRun.runId || "",
  };
}
