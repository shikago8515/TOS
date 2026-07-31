import path from "node:path";
import { fileURLToPath } from "node:url";
import { persistGoodsDispatchApprovalArtifacts } from "./artifacts.mjs";
import { formatPackingListDispatchAutomationError } from "./errors.mjs";
import { persistGoodsDispatchCheckpoint } from "./goods-dispatch-workflow.mjs";
import { runPackingListDispatchAutomationLangGraphWorkflow } from "./langgraph-workflow.mjs";
import { validatePackingListWorkbookPayload } from "./workbook.mjs";

export const moduleDefinition = {
  id: "packing-list-dispatch-automation",
  title: "Dispatch 自动化",
  frontendEntryId: "packing-list-dispatch-automation",
  routePaths: ["/run-packing-list-dispatch-automation-file", "/api/run-packing-list-dispatch-automation-file"],
};

export function isPackingListDispatchAutomationRoute(requestPath) {
  return moduleDefinition.routePaths.includes(requestPath);
}

export function createPackingListDispatchAutomation(deps) {
  const {
    config,
    log,
    normalizeUploadFileName,
    recordCompletedRun,
    registerActiveRun,
    resolveCredentials,
    unregisterActiveRun,
  } = deps;

  async function handleRequest(body, requestContext = {}) {
    let inputFileName = "";
    let credentials = null;
    let workbook = null;
    try {
      inputFileName = normalizeUploadFileName(body);
      credentials = resolveCredentials(body);
      workbook = validatePackingListWorkbookPayload(body, deps);
      inputFileName = workbook.inputFileName;
    } catch (error) {
      const formatted = formatPackingListDispatchAutomationError(error);
      return {
        statusCode: formatted.statusCode,
        body: {
          ok: false,
          generatedAt: new Date().toISOString(),
          stage: formatted.stage,
          message: formatted.message,
          detail: formatted.detail,
          inputMode: "packing-list-dispatch-automation",
          inputFileName,
          automationImplemented: true,
        },
      };
    }

    const headless = resolveRunHeadless(body, config);
    const checkpoint = normalizeCheckpointConfig(body, requestContext);
    const activeRun = registerActiveRun({
      action: "run-packing-list-dispatch-automation-file",
      automationId: moduleDefinition.frontendEntryId,
      browser: config.browser,
      headless,
      inputFileName,
      inputMode: "packing-list-dispatch-automation",
      totalDispatchCount: workbook.groups.length,
      totalGroupCount: workbook.groups.length,
      totalPoCount: workbook.poNumbers.length,
      progress: {
        phase: "准备 Dispatch 自动化",
        message: `已读取 ${workbook.groups.length} 个单号、${workbook.poNumbers.length} 个 PO，准备进入 Dispatches。`,
        totalCount: workbook.groups.length,
        totalDispatchCount: workbook.groups.length,
        totalGroupCount: workbook.groups.length,
        totalPoCount: workbook.poNumbers.length,
        completedCount: 0,
        failedCount: 0,
        validateClickedCount: 0,
        approveClickedCount: 0,
        currentPackingListNumbers: [],
        currentPoNumbers: [],
        updatedAt: new Date().toISOString(),
      },
    });
    checkpoint.runId = checkpoint.runId || activeRun.runId;

    try {
      const result = await runPackingListDispatchAutomationLangGraphWorkflow({
        ...deps,
        activeRun,
        checkpoint,
        config,
        credentials,
        headless,
        inputFileName,
        resumeMode: normalizeResumeMode(body?.resumeMode),
        workbook,
      });
      const artifacts = await persistGoodsDispatchApprovalArtifacts({
        artifactsDir: resolveArtifactsDir(deps),
        result,
        runId: activeRun.runId,
        xlsx: deps.xlsx,
      });
      result.artifacts = artifacts;
      const checkpointArchive = await persistGoodsDispatchCheckpoint({
        ...deps,
        activeRun,
        checkpoint,
        resumeMode: normalizeResumeMode(body?.resumeMode),
      }, {
        allGroups: workbook.groups,
        files: artifacts.files,
        groupResults: result.groupResults,
        message: result.message,
        result,
        status: result.ok ? "success" : "partial",
      });
      result.artifacts = {
        ...artifacts,
        archivedByCheckpoint: checkpointArchive.ok && checkpointArchive.storedFiles.length >= 2,
        storedFiles: checkpointArchive.storedFiles,
      };
      result.checkpoint = checkpointArchive.batch?.checkpoint || null;
      result.checkpointArchive = checkpointArchive;

      recordCompletedRun({
        runId: activeRun.runId,
        startedAt: activeRun.startedAt,
        finishedAt: result.generatedAt,
        ok: result.ok,
        status: result.ok ? "success" : "partial",
        finalUrl: result.finalUrl,
        headless,
        inputFileName,
        inputMode: "packing-list-dispatch-automation",
        automationImplemented: true,
        workflowId: result.workflowId,
        workflowVersion: result.workflowVersion,
        homeOpened: result.homeOpened,
        dispatchesOpened: result.dispatchesOpened,
        dispatchNavClicked: result.dispatchNavClicked,
        authMethod: result.authMethod,
        totalDispatchCount: result.totalDispatchCount,
        completedDispatchCount: result.completedDispatchCount,
        failedDispatchCount: result.failedDispatchCount,
        foundDispatchCount: result.foundDispatchCount,
        notFoundDispatchCount: result.notFoundDispatchCount,
        validateClickedCount: result.validateClickedCount,
        approveClickedCount: result.approveClickedCount,
        groupResults: result.groupResults,
        artifacts: result.artifacts,
        progress: activeRun.progress || result.progress,
        checkpoint: result.checkpoint,
        resumeMode: result.resumeMode,
        langGraph: result.langGraph || null,
        message: result.message,
      });

      return {
        statusCode: result.statusCode,
        body: result,
      };
    } catch (error) {
      const formatted = formatPackingListDispatchAutomationError(error);
      const failedAt = new Date().toISOString();
      log("Goods Dispatch automation failed before response.", {
        runId: activeRun.runId,
        message: formatted.message,
        stage: formatted.stage,
      });
      await persistGoodsDispatchCheckpoint({
        ...deps,
        activeRun,
        checkpoint,
        resumeMode: normalizeResumeMode(body?.resumeMode),
      }, {
        allGroups: workbook.groups,
        groupResults: Array.isArray(activeRun.progress?.groupResults) ? activeRun.progress.groupResults : [],
        message: formatted.message,
        status: "interrupted",
      });
      recordCompletedRun({
        runId: activeRun.runId,
        startedAt: activeRun.startedAt,
        finishedAt: failedAt,
        ok: false,
        status: "failed",
        headless,
        inputFileName,
        inputMode: "packing-list-dispatch-automation",
        automationImplemented: true,
        stage: formatted.stage,
        message: formatted.message,
        detail: formatted.detail,
        progress: activeRun.progress || null,
        checkpoint,
        langGraph: error?.langGraph || activeRun.progress?.langGraph || null,
      });
      return {
        statusCode: formatted.statusCode,
        body: {
          ok: false,
          runId: activeRun.runId,
          generatedAt: failedAt,
          stage: formatted.stage,
          message: formatted.message,
          detail: formatted.detail,
          inputFileName,
          inputMode: "packing-list-dispatch-automation",
          automationImplemented: true,
          checkpoint,
          progress: activeRun.progress || null,
          langGraph: error?.langGraph || activeRun.progress?.langGraph || null,
        },
      };
    } finally {
      unregisterActiveRun(activeRun.runId);
    }
  }

  return {
    handleRequest,
    moduleDefinition,
  };
}

function resolveArtifactsDir(deps) {
  const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
  const appRoot = path.resolve(moduleDirectory, "../..");
  const runtimeDataRoot = process.env.TMS_PLAYWRIGHT_DATA_DIR
    ? path.resolve(process.env.TMS_PLAYWRIGHT_DATA_DIR)
    : appRoot;
  const artifactsRoot = deps.artifactsDir
    ? path.resolve(deps.artifactsDir)
    : path.join(runtimeDataRoot, "run-artifacts");
  return path.join(artifactsRoot, moduleDefinition.id);
}

function resolveRunHeadless(body, config) {
  const value = body?.headless;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["1", "true", "yes", "y", "on"].includes(normalized)) return true;
    if (["0", "false", "no", "n", "off"].includes(normalized)) return false;
  }
  return Boolean(config.headless);
}

function normalizeResumeMode(value) {
  const mode = String(value || "").trim().toLowerCase();
  return ["new", "restart", "continue", "retry-failed"].includes(mode) ? mode : "new";
}

export function normalizeCheckpointConfig(body, requestContext = {}) {
  const checkpoint = body?.checkpoint && typeof body.checkpoint === "object" ? body.checkpoint : null;
  const batchId = String(body?.batchId || checkpoint?.batchId || "").trim();
  const backendBaseUrl = resolveCheckpointBackendBaseUrl(
    body?.backendBaseUrl || checkpoint?.backendBaseUrl,
    requestContext,
  );
  if (!batchId || !backendBaseUrl) {
    return {
      enabled: false,
      batchId,
      backendBaseUrl,
      runId: String(body?.backendRunId || checkpoint?.runId || "").trim(),
    };
  }
  return {
    enabled: body?.checkpointEnabled !== false && checkpoint?.enabled !== false,
    backendBaseUrl,
    batchId,
    attemptId: String(body?.attemptId || checkpoint?.attemptId || "").trim(),
    runId: String(body?.backendRunId || checkpoint?.runId || "").trim(),
    mode: normalizeResumeMode(body?.resumeMode || checkpoint?.mode),
    snapshot: checkpoint?.snapshot && typeof checkpoint.snapshot === "object" ? checkpoint.snapshot : null,
  };
}

export function resolveCheckpointBackendBaseUrl(value, requestContext = {}) {
  const candidate = String(value || "").trim();
  if (!candidate) return "";
  try {
    return new URL(candidate).toString().replace(/\/+$/, "");
  } catch {
    const requestOrigin = resolveRequestOrigin(requestContext);
    if (!requestOrigin) return candidate.replace(/\/+$/, "");
    try {
      return new URL(candidate, requestOrigin).toString().replace(/\/+$/, "");
    } catch {
      return candidate.replace(/\/+$/, "");
    }
  }
}

function resolveRequestOrigin(requestContext = {}) {
  for (const candidate of [requestContext.origin, requestContext.referer]) {
    try {
      return new URL(String(candidate || "")).origin;
    } catch {
      // Try the next request hint.
    }
  }
  return "";
}
