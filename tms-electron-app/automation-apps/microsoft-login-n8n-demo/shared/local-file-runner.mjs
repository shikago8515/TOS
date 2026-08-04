export function createLocalWorkbookRouteHandler(deps, options) {
  assertDeps(deps);
  assertOptions(options);

  return async function handleLocalWorkbookRun(req, res) {
    const body = await deps.readJsonBody(req);
    deps.authorize(req, body);

    const rows = deps.extractRowsFromWorkbookPayload(body);
    const runOptions = deps.normalizeRunOptions(body);
    const inputFileName = deps.normalizeUploadFileName(body);
    const startedAt = new Date().toISOString();
    const moduleId = options.moduleDefinition.id;
    const runId = typeof deps.createRunId === "function"
      ? deps.createRunId(moduleId)
      : `${moduleId}-${Date.now().toString(36)}`;
    const activeRun = registerRun(deps, {
      runId,
      startedAt,
      totalRows: rows.length,
      browser: runOptions.browser,
      browserMode: runOptions.browserMode,
      inputFileName,
      inputMode: "local-file",
      moduleId,
      requestBody: body,
    });

    try {
      const result = await options.runWorkflow({
        body,
        inputFileName,
        rows,
        runOptions,
        startedAt,
        activeRun,
      });
      result.runId = activeRun.runId;
      result.moduleId = moduleId;
      result.inputFileName = inputFileName;
      result.inputMode = "local-file";
      if (typeof deps.attachActiveRunMetadata === "function") {
        Object.assign(result, deps.attachActiveRunMetadata(result, activeRun));
      }

      const artifactRows = typeof options.buildArtifactRows === "function"
        ? options.buildArtifactRows({ result, rows })
        : rows;
      result.artifacts = await deps.persistRunArtifacts(result, artifactRows, activeRun.runId, {
        fileBase64: body?.fileBase64 || body?.fileContentBase64 || "",
        fileName: inputFileName,
        sheetName: rows?.sourceSheetName || body?.sheetName || "",
      });

      let lastRun = options.buildLastRun({
        result,
        rows,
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

function assertDeps(deps) {
  const required = [
    "authorize",
    "extractRowsFromWorkbookPayload",
    "normalizeRunOptions",
    "normalizeUploadFileName",
    "persistRunArtifacts",
    "readJsonBody",
    "sendJson",
    "setActiveRun",
    "setLastRun",
  ];

  for (const name of required) {
    if (typeof deps?.[name] !== "function") {
      throw new Error(`local workbook route dependency is missing: ${name}`);
    }
  }
}

function assertOptions(options) {
  if (!options?.moduleDefinition?.id) {
    throw new Error("local workbook route requires a module definition id.");
  }
  if (typeof options.runWorkflow !== "function") {
    throw new Error("local workbook route requires a runWorkflow function.");
  }
  if (typeof options.buildLastRun !== "function") {
    throw new Error("local workbook route requires a buildLastRun function.");
  }
}
