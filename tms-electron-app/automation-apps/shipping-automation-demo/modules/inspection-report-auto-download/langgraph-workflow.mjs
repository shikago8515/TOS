import {
  resolveInspectionReportDownloadConcurrency,
  runInspectionReportAutoDownloadWorkflow,
} from "./tradebeyond-workflow.mjs";

const GRAPH_NAME = "inspection-report-auto-download";
const TERMINAL_STATUSES = new Set(["success", "partial", "failed", "interrupted"]);

export async function runInspectionReportAutoDownloadLangGraphWorkflow(options, dependencies = {}) {
  const downloadConcurrency = resolveInspectionReportDownloadConcurrency(options);
  const startedAt = new Date().toISOString();
  const runWorkflow = dependencies.runWorkflow || runInspectionReportAutoDownloadWorkflow;
  let result;
  try {
    result = await runWorkflow({
      ...options,
      downloadConcurrency,
    });
  } catch (error) {
    const finishedAt = new Date().toISOString();
    const checkpointGroupResults = Array.isArray(error?.inspectionReportCheckpoint?.groupResults)
      ? error.inspectionReportCheckpoint.groupResults
      : [];
    const checkpointAllGroups = Array.isArray(error?.inspectionReportCheckpoint?.allGroups)
      ? error.inspectionReportCheckpoint.allGroups
      : [];
    const failureResult = {
      ok: false,
      status: error?.status,
      checkpointStatus: error?.checkpointStatus,
      message: error instanceof Error ? error.message : String(error || ""),
      groupResults: checkpointGroupResults,
      totalGroupCount: checkpointAllGroups.length,
      downloadedInspectionReportCount: checkpointGroupResults.filter((item) => item?.ok).length,
      failedInspectionReportCount: checkpointGroupResults.filter((item) => !item?.ok).length,
      currentPoNumber: error?.currentPoNumber || options?.activeRun?.progress?.currentPoNumber || "",
      currentReportNumber: error?.currentReportNumber || options?.activeRun?.progress?.currentReportNumber || "",
      workerIndex: error?.workerIndex,
      browserRestartCount: error?.browserRestartCount || 0,
      browserSessionCount: error?.browserSessionCount || 0,
      recoverableBrowserDisconnect: Boolean(error?.recoverableBrowserDisconnect),
    };
    const terminalStatus = resolveInspectionReportLangGraphStatus(failureResult);
    const langGraph = buildInspectionReportLangGraphSummary({
      downloadConcurrency,
      finishedAt,
      options,
      result: failureResult,
      startedAt,
      terminalStatus,
    });
    if (error && typeof error === "object") {
      error.langGraph = langGraph;
    }
    throw error;
  }
  const finishedAt = new Date().toISOString();
  const terminalStatus = resolveInspectionReportLangGraphStatus(result);

  return {
    ...result,
    langGraph: buildInspectionReportLangGraphSummary({
      downloadConcurrency,
      finishedAt,
      options,
      result,
      startedAt,
      terminalStatus,
    }),
  };
}

export function resolveInspectionReportLangGraphStatus(result = {}) {
  const checkpointStatus = normalizeTerminalStatus(result.checkpointStatus);
  if (checkpointStatus) return checkpointStatus;

  const resultStatus = normalizeTerminalStatus(result.status);
  if (["interrupted", "failed", "partial"].includes(resultStatus)) {
    return resultStatus;
  }
  if (resultStatus === "success" && result.ok !== false) {
    return "success";
  }
  if (result.ok === true) {
    return "success";
  }
  return readCompletedInspectionReportCount(result) > 0 ? "partial" : "failed";
}

function buildInspectionReportLangGraphSummary({
  downloadConcurrency,
  finishedAt,
  options,
  result,
  startedAt,
  terminalStatus,
}) {
  const currentNode = terminalStatus === "interrupted"
    ? "handle-interruption"
    : "process-groups-concurrently";
  const durationMs = Math.max(
    0,
    new Date(finishedAt).getTime() - new Date(startedAt).getTime(),
  );
  return {
    enabled: true,
    graph: GRAPH_NAME,
    mode: "concurrent-worker-pool",
    status: terminalStatus,
    currentNode,
    startedAt,
    finishedAt,
    durationMs,
    nodeCount: 1,
    processedGroupCount: Array.isArray(result.groupResults) ? result.groupResults.length : 0,
    downloadConcurrency,
    checkpointEnabled: Boolean(options?.checkpoint?.enabled),
    events: [{
      graph: GRAPH_NAME,
      node: currentNode,
      status: terminalStatus,
      message: result.message || `TradeBeyond PO worker pool completed with concurrency ${downloadConcurrency}.`,
      detail: {
        totalGroupCount: result.totalGroupCount || 0,
        downloadedInspectionReportCount: result.downloadedInspectionReportCount || 0,
        failedInspectionReportCount: result.failedInspectionReportCount || 0,
        downloadConcurrency,
        currentPoNumber: result.currentPoNumber || "",
        currentReportNumber: result.currentReportNumber || "",
        workerIndex: result.workerIndex,
        browserRestartCount: result.browserRestartCount || 0,
        browserSessionCount: result.browserSessionCount || 0,
        recoverableBrowserDisconnect: Boolean(result.recoverableBrowserDisconnect),
      },
      startedAt,
      finishedAt,
      durationMs,
    }],
  };
}

function normalizeTerminalStatus(value) {
  const normalized = String(value || "").trim().toLowerCase();
  return TERMINAL_STATUSES.has(normalized) ? normalized : "";
}

function readCompletedInspectionReportCount(result) {
  const directCount = Number(
    result.downloadedInspectionReportCount
      ?? result.completedInspectionReportCount
      ?? result.downloadedPoCount
      ?? result.completedPoCount,
  );
  if (Number.isFinite(directCount) && directCount > 0) {
    return Math.floor(directCount);
  }
  return Array.isArray(result.groupResults)
    ? result.groupResults.filter((item) => item?.ok).length
    : 0;
}
