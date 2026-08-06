export function createDirectRouteHandler(deps, options) {
  assertDeps(deps);
  assertOptions(options);

  return async function handleDirectRun(req, res) {
    const body = await deps.readJsonBody(req);
    deps.authorize(req, body);

    const runOptions = deps.normalizeRunOptions(body);
    const startedAt = new Date().toISOString();
    const moduleId = options.moduleDefinition.id;
    const runId = typeof deps.createRunId === "function"
      ? deps.createRunId(moduleId)
      : `${moduleId}-${Date.now().toString(36)}`;
    const activeRun = registerRun(deps, {
      runId,
      startedAt,
      browser: runOptions.browser,
      browserMode: runOptions.browserMode,
      inputMode: "browser-export",
      moduleId,
      requestBody: body,
      progress: buildStartingProgress(),
    });

    try {
      const result = await options.runWorkflow({
        activeRun,
        body,
        runOptions,
        startedAt,
        reportProgress: (progress) => {
          updateRun(deps, activeRun.runId, {
            progress: normalizeProgress(progress),
          });
        },
      });
      result.runId = activeRun.runId;
      result.moduleId = moduleId;
      result.inputMode = "browser-export";
      if (typeof deps.attachActiveRunMetadata === "function") {
        Object.assign(result, deps.attachActiveRunMetadata(result, activeRun));
      }

      let lastRun = options.buildLastRun({
        result,
        startedAt,
      });
      if (typeof deps.attachActiveRunMetadata === "function") {
        lastRun = deps.attachActiveRunMetadata(lastRun, activeRun);
      }
      deps.setLastRun(lastRun);

      deps.sendJson(res, result.ok ? 200 : 500, result);
    } finally {
      unregisterRun(deps, activeRun.runId);
    }
  };
}

function registerRun(deps, run) {
  const activeRun = typeof deps.registerActiveRun === "function"
    ? deps.registerActiveRun(run)
    : deps.setActiveRun(run);
  if (!activeRun) {
    throw new Error("Failed to register automation run.");
  }
  return activeRun;
}

function unregisterRun(deps, runId) {
  if (typeof deps.unregisterActiveRun === "function") {
    deps.unregisterActiveRun(runId);
    return;
  }
  if (typeof deps.clearActiveRun === "function") {
    deps.clearActiveRun(runId);
    return;
  }
  deps.setActiveRun(null);
}

function updateRun(deps, runId, patch) {
  if (typeof deps.updateActiveRun !== "function") {
    return;
  }
  deps.updateActiveRun(runId, patch);
}

function buildStartingProgress() {
  return {
    phase: "starting",
    message: "正在启动自动化执行器",
    percent: 2,
    totalCount: 0,
    completedCount: 0,
    successCount: 0,
    failedCount: 0,
    attemptedCount: 0,
    diagnosticFailedCount: 0,
    activeCount: 0,
    pendingCount: 0,
    currentTickets: [],
    updatedAt: new Date().toISOString(),
  };
}

function assertDeps(deps) {
  const required = [
    "authorize",
    "normalizeRunOptions",
    "readJsonBody",
    "sendJson",
    "setActiveRun",
    "setLastRun",
  ];

  for (const name of required) {
    if (typeof deps?.[name] !== "function") {
      throw new Error(`direct route dependency is missing: ${name}`);
    }
  }
}

function normalizeProgress(progress) {
  const input = progress && typeof progress === "object" ? progress : {};
  return {
    phase: String(input.phase || "running"),
    message: String(input.message || "正在执行"),
    percent: clampPercent(input.percent),
    totalCount: toNonNegativeInteger(input.totalCount),
    completedCount: toNonNegativeInteger(input.completedCount),
    overallTotalCount: toNonNegativeInteger(input.overallTotalCount),
    overallCompletedCount: toNonNegativeInteger(input.overallCompletedCount),
    successCount: toNonNegativeInteger(input.successCount),
    failedCount: toNonNegativeInteger(input.failedCount),
    attemptedCount: toNonNegativeInteger(input.attemptedCount),
    diagnosticFailedCount: toNonNegativeInteger(input.diagnosticFailedCount),
    activeCount: toNonNegativeInteger(input.activeCount),
    pendingCount: toNonNegativeInteger(input.pendingCount),
    filteredTotalCount: toNonNegativeInteger(input.filteredTotalCount),
    taskCenterTotalCount: toNonNegativeInteger(input.taskCenterTotalCount),
    discoveredTaskCount: toNonNegativeInteger(input.discoveredTaskCount),
    plannedCount: toNonNegativeInteger(input.plannedCount),
    skippedCount: toNonNegativeInteger(input.skippedCount),
    concurrencyCount: toNonNegativeInteger(input.concurrencyCount),
    currentTickets: Array.isArray(input.currentTickets)
      ? input.currentTickets.map((item) => String(item || "").trim()).filter(Boolean).slice(0, 6)
      : [],
    updatedAt: new Date().toISOString(),
  };
}

function clampPercent(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return 0;
  }
  return Math.max(0, Math.min(100, Math.round(parsed)));
}

function toNonNegativeInteger(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
}

function assertOptions(options) {
  if (!options?.moduleDefinition?.id) {
    throw new Error("direct route requires a module definition id.");
  }
  if (typeof options.runWorkflow !== "function") {
    throw new Error("direct route requires a runWorkflow function.");
  }
  if (typeof options.buildLastRun !== "function") {
    throw new Error("direct route requires a buildLastRun function.");
  }
}
