import http from "node:http";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import {
  createSapBtpLoginHandler,
  moduleDefinition as sapBtpLoginModule,
} from "./modules/sap-btp-login/index.mjs";
import {
  fillCredentialFieldWithTransitionRecovery,
  GENERIC_EMAIL_SELECTORS,
  GENERIC_PASSWORD_SELECTORS,
  isGenericLoginFormRoute,
  LOGIN_FORM_ROUTES,
  MICROSOFT_EMAIL_SELECTORS,
  MICROSOFT_PASSWORD_SELECTORS,
  MICROSOFT_PRIMARY_SUBMIT_SELECTORS,
  resolveLoginFormRoute,
} from "./modules/sap-btp-login/login-form-routing.mjs";
import {
  STAY_SIGNED_IN_NO_SELECTORS,
  STAY_SIGNED_IN_PROMPT_SELECTORS,
  STAY_SIGNED_IN_YES_SELECTORS,
} from "./modules/sap-btp-login/stay-signed-in-routing.mjs";
import {
  normalizeSapBtpTaskWorkbookRows,
  scoreSapBtpTaskWorksheetHeaders,
  validateSapBtpCaseEntriesForTaskProfile,
} from "./modules/sap-btp-login/workbook.mjs";
import {
  executeProceedWithRequestCasesByApi,
  PROCEED_WITH_REQUEST_CONCURRENCY,
  PROCEED_WITH_REQUEST_EXECUTION_MODE,
  PROCEED_WITH_REQUEST_TASK_TYPE,
} from "./modules/sap-btp-login/proceed-with-request-api.mjs";
import { planProceedWithRequestApiProbe } from "./modules/sap-btp-login/proceed-with-request-probe-plan.mjs";
import {
  findProceedWithRequestUiSheetName,
  normalizeProceedWithRequestUiRows,
  PROCEED_WITH_REQUEST_UI_EXECUTION_MODE,
  PROCEED_WITH_REQUEST_UI_WORKFLOW_LABEL,
  PROCEED_WITH_REQUEST_UI_WORKFLOW_MODE,
  validateProceedWithRequestUiRows,
} from "./modules/sap-btp-login/proceed-with-request-ui-mode.mjs";
import {
  finalizeProvideFeedbackAcceptCase,
  processProvideFeedbackAcceptCase,
} from "./modules/sap-btp-login/provide-feedback-accept-workflow.mjs";
import {
  finalizeProvideFeedbackRejectCase,
  processProvideFeedbackRejectCase,
} from "./modules/sap-btp-login/provide-feedback-reject-workflow.mjs";
import {
  claimTaskCenterCaseRowIfAvailable,
  extractTaskCenterRowBindingKey,
  findTaskCenterOpenInAppMenuItem,
  findTaskCenterCaseActionControl,
} from "./modules/sap-btp-login/task-center-case-action.mjs";
import { openTaskCenterFromLaunchpad } from "./modules/sap-btp-login/task-center-launch.mjs";
import { summarizeTicketExecutionRows } from "./modules/sap-btp-login/batch-result-workbook.mjs";
import { writePoDecisionResultWorkbook } from "./modules/sap-btp-login/exceljs-result-workbook.mjs";
import {
  buildTaskCenterSearchFailureCaseResult,
  createTaskCenterSearchFailure,
  isTaskCenterSearchFailure,
  TASK_CENTER_SEARCH_FAILURE_CODES,
} from "./modules/sap-btp-login/task-center-search-failure.mjs";
import {
  createTicketOwnerStatisticsHandler,
  moduleDefinition as ticketOwnerStatisticsModule,
} from "./modules/ticket-owner-statistics/index.mjs";
import {
  attachActiveRunBrowserSession,
  cancelActiveRunBrowserSession,
  updateActiveRunInPlace,
} from "./shared/active-run-browser-session.mjs";
import {
  attachActiveRunMetadata,
  createBrowserRunContext,
} from "./shared/browser-run-context.mjs";
import {
  applyGoogleChromeBrowserMetadata,
  createGoogleChromeBrowserRunOptions,
  createGoogleChromeLaunchOptions,
  GOOGLE_CHROME_BROWSER_CHANNEL,
  GOOGLE_CHROME_BROWSER_MODE,
  GOOGLE_CHROME_BROWSER_NAME,
} from "./shared/google-chrome-browser-policy.mjs";
import { createBrowserSession } from "./shared/browser-session-factory.mjs";
import {
  isBrowserTargetClosedError,
  recoverAuthenticatedBrowserSession,
} from "./shared/browser-session-recovery.mjs";
import {
  buildPoDecisionTaskTypeSelectionPlan,
  PO_DECISION_EXCLUDED_TASK_TYPE,
} from "./shared/task-type-selection-policy.mjs";
import {
  evaluateTaskCenterCaseSearch,
  TASK_CENTER_CASE_SEARCH_MAX_ATTEMPTS,
  taskCenterRowMatchesCaseNumber,
} from "./shared/task-center-case-search-policy.mjs";
import {
  extractTaskCenterTaskType,
  normalizeTaskCenterTaskType,
  PO_DECISION_TASK_INTERACTION_MODES,
  resolvePoDecisionTaskActionProfile,
  resolvePoDecisionTaskProfile,
  resolvePoDecisionTaskUiValue,
} from "./shared/po-decision-task-profile.mjs";
import {
  createPoDecisionBatchFingerprint,
  createPoDecisionCaseSignature,
  createPoDecisionCheckpointState,
  groupPoDecisionEntries,
  isPoDecisionCheckpointStateValid,
  markPoDecisionCaseCheckpointComplete,
} from "./shared/po-decision-batch-checkpoint.mjs";
import {
  createPoDecisionViewportBatches,
  createPoDecisionViewportBatchState,
  isPoDecisionViewportBatchComplete,
  listPoDecisionViewportRetryEntries,
  markPoDecisionViewportEntryProcessing,
  PO_DECISION_VIEWPORT_BATCH_SIZE,
  PO_DECISION_VIEWPORT_MAX_ATTEMPTS,
  recordPoDecisionViewportEntryResult,
  resolvePoDecisionUiValue,
  summarizePoDecisionViewportBatch,
  summarizePoDecisionViewportExpansion,
} from "./shared/po-decision-viewport-batch.mjs";

const PO_DECISION_READBACK_ATTEMPTS_PER_ROUND = 1;
const PO_DECISION_READBACK_ROW_LEVELS = Object.freeze(["1", "2"]);
const PROCEED_WITH_REQUEST_MAX_ATTEMPTS = 3;
const TASK_CENTER_RESULT_ROW_SELECTORS = Object.freeze([
  "tr[role='row'][aria-level='1']",
  "[id*='inboxTable'] tr[role='row']",
  "tbody tr[role='row']",
]);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appRoot = __dirname;
const automationAppRoot = process.env.TMS_AUTOMATION_APP_ROOT
  ? path.resolve(process.env.TMS_AUTOMATION_APP_ROOT)
  : path.resolve(appRoot, "..");
const runtimeDataRoot = process.env.TMS_PLAYWRIGHT_DATA_DIR
  ? path.resolve(process.env.TMS_PLAYWRIGHT_DATA_DIR)
  : appRoot;
const bundledConfigPath = path.join(appRoot, "executor.config.json");
const runtimeConfigPath = path.join(runtimeDataRoot, "executor.config.local.json");
const artifactsDir = path.join(runtimeDataRoot, "run-artifacts");
const uploadPagePath = path.join(appRoot, "demo-upload.html");

const sharedExecutorRoot = resolveSharedExecutorRoot();
const sharedPackageJson = path.join(sharedExecutorRoot, "package.json");
const localPackageJson = path.join(appRoot, "package.json");
const requireShared = createRequire(sharedPackageJson);
const requireLocal = createRequire(localPackageJson);
const { chromium, firefox, webkit } = requireExecutorDependency("playwright");
const xlsx = requireExecutorDependency("xlsx");
const exceljs = requireExecutorDependency("exceljs");

const browserEngines = { chromium, firefox, webkit };

function requireExecutorDependency(packageName) {
  try {
    return requireLocal(packageName);
  } catch (localError) {
    try {
      return requireShared(packageName);
    } catch (sharedError) {
      sharedError.cause = localError;
      throw sharedError;
    }
  }
}
const VISIBLE_CHROMIUM_WINDOW_ARGS = ["--start-maximized", "--window-position=0,0"];
let initialPoDecisionElementMapCaptured = false;
const AUTOMATION_OVERLAY_SELECTOR = [
  "#tos-browser-automation-status-badge",
  "[data-tos-browser-automation-badge='true']",
  "#tos-ticket-owner-progress",
].join(", ");
const DEFAULT_TASK_CENTER_LOAD_TIMEOUT_MS = 180000;
const TASK_CENTER_READY_SELECTORS = [
  "#application-taskcenter-display-component---worklist--taskDefinitionFilter-arrow",
  "#application-taskcenter-display-component---inboxTable--searchField-I",
  "[id$='taskDefinitionFilter-arrow']",
  "[id$='searchField-I']",
  "[id*='inboxTable']",
  "input[placeholder*='Task Title']",
  "input[aria-label*='Task Title']",
  "text=Adapt Filters",
  "xpath=//*[normalize-space()='Task Type' or normalize-space()='Task Type:']",
];
const TASK_TYPE_FILTER_ARROW_SELECTORS = [
  "#application-taskcenter-display-component---worklist--taskDefinitionFilter-arrow",
  "[id$='taskDefinitionFilter-arrow']",
  "[id*='taskDefinitionFilter-arrow']",
  "[id*='taskDefinitionFilter'] .sapMInputBaseIcon",
  "[role='combobox'][aria-label*='Task Type'] ~ .sapMInputBaseIcon",
  "xpath=//*[normalize-space()='Task Type' or normalize-space()='Task Type:']/following::*[contains(@id,'arrow') or contains(@class,'sapMInputBaseIcon')][1]",
];
const TASK_TYPE_FILTER_FIELD_SELECTORS = [
  "#application-taskcenter-display-component---worklist--taskDefinitionFilter",
  "#application-taskcenter-display-component---worklist--taskDefinitionFilter-inner",
  "[id$='taskDefinitionFilter']",
  "[id$='taskDefinitionFilter-inner']",
  "[id*='taskDefinitionFilter'] input[role='combobox']",
  "input[name='taskDefinition']",
  "[role='combobox'][aria-label*='Task Type']",
  "input[aria-label*='Task Type']",
  "xpath=//*[normalize-space()='Task Type' or normalize-space()='Task Type:']/following::*[@role='combobox' or self::input or contains(@class,'sapMInputBase')][1]",
];

function resolveSharedExecutorRoot() {
  const candidates = [
    process.env.TMS_AUTOMATION_SHARED_EXECUTOR_ROOT,
    process.env.TMS_AUTOMATION_APP_ROOT
      ? path.join(process.env.TMS_AUTOMATION_APP_ROOT, "playwright-console")
      : "",
    path.resolve(appRoot, "..", "playwright-console"),
  ];

  for (const candidate of candidates) {
    const normalized = String(candidate || "").trim();
    if (!normalized) {
      continue;
    }
    const packageJsonPath = path.join(path.resolve(normalized), "package.json");
    if (existsSync(packageJsonPath)) {
      return path.resolve(normalized);
    }
  }

  return path.resolve(appRoot, "..", "playwright-console");
}

await ensureRuntimeFiles();
const config = await loadConfig();

const activeRuns = new Map();
const retainedBrowserSessions = new Set();
let lastRun = null;

const moduleRouteHandlers = new Map();
const moduleDeps = {
  attachActiveRunMetadata,
  artifactsDir,
  authorize,
  createRunId,
  extractRowsFromWorkbookPayload,
  getActiveRun,
  listActiveRuns,
  normalizeRunOptions,
  normalizeUploadFileName,
  persistRunArtifacts,
  readJsonBody,
  registerActiveRun,
  runLogin,
  sendJson,
  setActiveRun,
  unregisterActiveRun,
  updateActiveRun,
  setLastRun: (run) => {
    lastRun = run;
  },
  xlsx,
};

registerModuleRoutes(sapBtpLoginModule, createSapBtpLoginHandler(moduleDeps));
registerModuleRoutes(ticketOwnerStatisticsModule, createTicketOwnerStatisticsHandler(moduleDeps));

const server = http.createServer(async (req, res) => {
  try {
    setCorsHeaders(res);
    const requestPath = String(req.url || "/").split("?")[0];

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === "GET" && (req.url === "/" || req.url === "/index.html")) {
      await sendFile(res, uploadPagePath, "text/html; charset=utf-8");
      return;
    }

    if (req.method === "GET" && (req.url === "/health" || req.url === "/api/health")) {
      sendJson(res, 200, buildHealthPayload());
      return;
    }

    if (req.method === "GET") {
      const artifact = resolveArtifactDownload(requestPath);
      if (artifact) {
        await sendDownload(res, artifact);
        return;
      }
    }

    if (req.method === "GET" && (requestPath === "/credentials" || requestPath === "/api/credentials")) {
      sendJson(res, 410, buildCredentialsPayload());
      return;
    }

    if (req.method === "PUT" && (requestPath === "/credentials" || requestPath === "/api/credentials")) {
      sendJson(res, 410, buildCredentialsPayload());
      return;
    }

    if (req.method === "DELETE" && (requestPath === "/credentials" || requestPath === "/api/credentials")) {
      sendJson(res, 410, buildCredentialsPayload());
      return;
    }

    const runCancelRouteMatch = requestPath.match(/^\/(?:api\/)?runs\/([^/]+)\/cancel$/);
    if (req.method === "POST" && runCancelRouteMatch) {
      const runId = decodeURIComponent(runCancelRouteMatch[1]);
      const body = await readJsonBody(req);
      const activeRun = getActiveRun(runId);
      if (!activeRun) {
        sendJson(res, 404, {
          ok: false,
          success: false,
          runId,
          message: "Automation run is not active.",
        });
        return;
      }

      const result = await cancelActiveRunBrowserSession(
        activeRun,
        String(body.reason || "user-requested")
      );
      sendJson(res, result.success ? 200 : 500, result);
      return;
    }

    const moduleHandler = moduleRouteHandlers.get(requestPath);
    if (req.method === "POST" && moduleHandler) {
      await moduleHandler(req, res);
      return;
    }

    if (req.method === "POST" && (req.url === "/run-login" || req.url === "/api/run-login")) {
      const body = await readJsonBody(req);
      authorize(req, body);

      const rows = normalizeRows(body);
      const runOptions = normalizeRunOptions(body);
      const activeRun = registerActiveRun({
        startedAt: new Date().toISOString(),
        totalRows: rows.length,
        browser: runOptions.browser,
        inputMode: "json",
        moduleId: "legacy-run-login",
      });

      try {
        const result = await runLogin(rows, { ...runOptions, activeRun });
        result.artifacts = await persistRunArtifacts(result, rows, activeRun.runId);
        lastRun = {
          startedAt: activeRun.startedAt,
          finishedAt: result.generatedAt,
          loginSuccess: result.loginSuccess,
          uploadedRowCount: result.uploadedRowCount,
          finalUrl: result.finalUrl,
          searchedCaseCount: result.taskCenter?.searchedCaseCount ?? 0,
        };
        sendJson(res, result.ok ? 200 : 500, result);
      } finally {
        unregisterActiveRun(activeRun.runId);
      }
      return;
    }

    sendJson(res, 404, {
      ok: false,
      message: "Not found",
      path: req.url,
      method: req.method,
    });
  } catch (error) {
    sendJson(res, error.statusCode ?? 500, {
      ok: false,
      message: error.message || "Unexpected executor error",
    });
  }
});

if (process.env.TMS_EXECUTOR_DISABLE_LISTEN !== "1") {
  server.listen(config.port, config.host, () => {
    log(`Microsoft login executor listening on http://${config.host}:${config.port}`);
    log(`Visible browser mode: ${config.headless ? "off" : "on"}`);
    log(`Browser policy: Google Chrome (${GOOGLE_CHROME_BROWSER_CHANNEL}, ${GOOGLE_CHROME_BROWSER_MODE})`);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

async function loadConfig() {
  const base = await readJsonIfExists(bundledConfigPath, {});
  const override = await readJsonIfExists(runtimeConfigPath, {});
  const merged = {
    ...base,
    ...override,
    launchOptions: {
      ...(base.launchOptions && typeof base.launchOptions === "object" ? base.launchOptions : {}),
      ...(override.launchOptions && typeof override.launchOptions === "object" ? override.launchOptions : {}),
    },
  };

  return {
    host: String(process.env.TMS_PLAYWRIGHT_HOST || merged.host || "127.0.0.1"),
    port: Number(process.env.TMS_PLAYWRIGHT_PORT || merged.port || 3002),
    token: String(merged.token || ""),
    loginUrl: String(merged.loginUrl || ""),
    browser: GOOGLE_CHROME_BROWSER_NAME,
    headless: Boolean(merged.headless),
    slowMo: Number(merged.slowMo ?? 120),
    navigationTimeoutMs: Number(merged.navigationTimeoutMs ?? 45000),
    taskCenterLoadTimeoutMs: normalizeTaskCenterLoadTimeoutMs(
      merged.taskCenterLoadTimeoutMs ?? DEFAULT_TASK_CENTER_LOAD_TIMEOUT_MS
    ),
    postLoginWaitMs: Number(merged.postLoginWaitMs ?? 1200),
    staySignedInAction: String(merged.staySignedInAction || "no"),
    keepBrowserOpenOnErrorMs: Number(merged.keepBrowserOpenOnErrorMs ?? 120000),
    launchOptions: createGoogleChromeLaunchOptions(merged.launchOptions),
  };
}

function setCorsHeaders(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Executor-Token");
  res.setHeader("Access-Control-Allow-Private-Network", "true");
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
  });
  res.end(JSON.stringify(payload, null, 2));
}

async function sendFile(res, filePath, contentType) {
  const fileBuffer = await readFile(filePath);
  res.writeHead(200, {
    "Content-Type": contentType,
  });
  res.end(fileBuffer);
}

async function sendDownload(res, artifact) {
  if (!existsSync(artifact.filePath)) {
    sendJson(res, 404, {
      ok: false,
      message: "Artifact file was not found.",
    });
    return;
  }

  const fileBuffer = await readFile(artifact.filePath);
  const downloadName = String(artifact.downloadName || "artifact").replace(/["\r\n]/g, "");
  const asciiFallback = downloadName.replace(/[^\x20-\x7E]/g, "_");
  res.writeHead(200, {
    "Content-Type": artifact.contentType,
    "Content-Disposition":
      `attachment; filename="${asciiFallback}"; ` +
      `filename*=UTF-8''${encodeURIComponent(downloadName)}`,
    "Cache-Control": "no-store",
  });
  res.end(fileBuffer);
}

function registerModuleRoutes(moduleDefinition, handler) {
  const routePaths = Array.isArray(moduleDefinition?.routePaths)
    ? moduleDefinition.routePaths
    : [];
  if (!routePaths.length) {
    throw new Error(`Automation module has no route paths: ${moduleDefinition?.id || "unknown"}`);
  }

  for (const routePath of routePaths) {
    moduleRouteHandlers.set(routePath, handler);
  }
}

function createRunId(moduleId = "run") {
  const safeModuleId = String(moduleId || "run")
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "run";
  return `${safeModuleId}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function listActiveRuns() {
  return Array.from(activeRuns.values());
}

function getActiveRun(runIdOrOptions) {
  if (typeof runIdOrOptions === "string" && runIdOrOptions) {
    return activeRuns.get(runIdOrOptions) || null;
  }

  const options = runIdOrOptions && typeof runIdOrOptions === "object" ? runIdOrOptions : {};
  const moduleId = String(options.moduleId || "").trim();
  if (moduleId) {
    return listActiveRuns().find((run) => run.moduleId === moduleId) || null;
  }

  return listActiveRuns()[0] || null;
}

function registerActiveRun(run = {}) {
  const moduleId = String(run.moduleId || "run").trim() || "run";
  const runId = String(run.runId || "").trim() || createRunId(moduleId);
  const activeRun = {
    runId,
    startedAt: new Date().toISOString(),
    ...run,
    runId,
    moduleId,
  };
  activeRuns.set(runId, activeRun);
  return activeRun;
}

function unregisterActiveRun(runId) {
  if (!runId) {
    return;
  }
  activeRuns.delete(runId);
}

function updateActiveRun(runIdOrPatch, maybePatch) {
  const hasExplicitRunId = typeof runIdOrPatch === "string";
  const runId = hasExplicitRunId ? runIdOrPatch : getActiveRun()?.runId;
  const patch = hasExplicitRunId ? maybePatch : runIdOrPatch;
  if (!runId || !patch || typeof patch !== "object") {
    return null;
  }

  const currentRun = activeRuns.get(runId);
  if (!currentRun) {
    return null;
  }

  return updateActiveRunInPlace(currentRun, patch);
}

function setActiveRun(run) {
  if (!run) {
    const currentRun = getActiveRun();
    if (currentRun?.runId) {
      unregisterActiveRun(currentRun.runId);
    }
    return null;
  }
  return registerActiveRun(run);
}

async function persistRunArtifacts(result, rows, runId = "", sourceWorkbook = {}) {
  if (Array.isArray(result?.taskCenter?.searchedCases)) {
    return persistPoDecisionRunArtifacts(result, rows, runId, sourceWorkbook);
  }
  return persistLegacyRunArtifacts(result, rows, runId, sourceWorkbook);
}

async function persistLegacyRunArtifacts(result, rows, runId = "", sourceWorkbook = {}) {
  await mkdir(artifactsDir, { recursive: true });

  const failedRows = extractFailedRowsForManualFollowUp(result, rows);
  const executionRows = buildExecutionRows(result, rows);
  result.batchSummary = buildBatchSummary(executionRows);
  result.executionRows = executionRows;
  const safeRunId = String(runId || createRunId("sap-btp-login")).replace(/[^A-Za-z0-9._-]+/g, "-");
  const latestResultPath = path.join(artifactsDir, `${safeRunId}-result.json`);
  const latestFailedJsonPath = path.join(artifactsDir, `${safeRunId}-failed-rows.json`);
  const latestFailedCsvPath = path.join(artifactsDir, `${safeRunId}-failed-rows.csv`);
  const latestFailedXlsxPath = path.join(artifactsDir, `${safeRunId}-failed-rows.xlsx`);
  const legacyResultPath = path.join(artifactsDir, "last-result.json");
  const legacyFailedJsonPath = path.join(artifactsDir, "last-failed-rows.json");
  const legacyFailedCsvPath = path.join(artifactsDir, "last-failed-rows.csv");
  const legacyFailedXlsxPath = path.join(artifactsDir, "last-failed-rows.xlsx");

  await writeFile(latestResultPath, JSON.stringify(result, null, 2), "utf8");
  await writeFile(latestFailedJsonPath, JSON.stringify(failedRows, null, 2), "utf8");
  await writeFile(latestFailedCsvPath, toCsv(failedRows), "utf8");
  await writeFile(legacyResultPath, JSON.stringify(result, null, 2), "utf8");
  await writeFile(legacyFailedJsonPath, JSON.stringify(failedRows, null, 2), "utf8");
  await writeFile(legacyFailedCsvPath, toCsv(failedRows), "utf8");

  let xlsxExportError = "";
  try {
    await exportFailedRowsToXlsx(failedRows, latestFailedXlsxPath, sourceWorkbook);
    await exportFailedRowsToXlsx(failedRows, legacyFailedXlsxPath, sourceWorkbook);
  } catch (error) {
    xlsxExportError = error.message || String(error);
    log("Failed rows XLSX export failed.", {
      latestFailedXlsxPath,
      error: xlsxExportError,
    });
  }

  return {
    runId: safeRunId,
    latestResultPath,
    latestFailedJsonPath,
    latestFailedCsvPath,
    latestFailedXlsxPath: xlsxExportError ? "" : latestFailedXlsxPath,
    failedRowCount: failedRows.length,
    xlsxExportError,
    downloadUrls: {
      resultJsonUrl: `/artifacts/${path.basename(latestResultPath)}`,
      failedRowsJsonUrl: `/artifacts/${path.basename(latestFailedJsonPath)}`,
      failedRowsCsvUrl: `/artifacts/${path.basename(latestFailedCsvPath)}`,
      failedRowsExcelUrl: xlsxExportError ? "" : `/artifacts/${path.basename(latestFailedXlsxPath)}`,
    },
  };
}

export async function persistPoDecisionRunArtifacts(result, rows, runId = "", sourceWorkbook = {}) {
  await mkdir(artifactsDir, { recursive: true });

  const failedRows = extractFailedRowsForManualFollowUp(result, rows);
  const executionRows = buildExecutionRows(result, rows);
  result.batchSummary = buildBatchSummary(executionRows);
  result.executionRows = executionRows;

  const safeRunId = String(runId || createRunId("sap-btp-login"))
    .replace(/[^A-Za-z0-9._-]+/g, "-");
  const generatedAt = new Date();
  const artifactNames = buildPoDecisionArtifactNames(executionRows, generatedAt);
  const resultExcelPath = path.join(artifactsDir, artifactNames.resultFileName);
  const failedRowsExcelPath = path.join(artifactsDir, artifactNames.failedFileName);

  let resultExcelError = "";
  try {
    await exportPoDecisionResultToXlsx(
      result,
      executionRows,
      resultExcelPath,
      {
        generatedAt,
        inputFileName: sourceWorkbook?.fileName || result?.inputFileName || "",
      }
    );
  } catch (error) {
    resultExcelError = error.message || String(error);
    log("PO Decision result XLSX export failed.", {
      resultExcelPath,
      error: resultExcelError,
    });
  }

  let failedRowsExcelError = "";
  if (failedRows.length > 0) {
    try {
      await exportFailedRowsToXlsx(failedRows, failedRowsExcelPath, sourceWorkbook);
    } catch (error) {
      failedRowsExcelError = error.message || String(error);
      log("PO Decision failed rows XLSX export failed.", {
        failedRowsExcelPath,
        error: failedRowsExcelError,
      });
    }
  } else {
    await unlink(failedRowsExcelPath).catch(() => {});
  }

  return {
    runId: safeRunId,
    generatedAt: generatedAt.toISOString(),
    resultFileName: artifactNames.resultFileName,
    resultExcelPath: resultExcelError ? "" : resultExcelPath,
    failedRowsFileName: failedRows.length > 0 ? artifactNames.failedFileName : "",
    latestFailedXlsxPath:
      failedRows.length > 0 && !failedRowsExcelError ? failedRowsExcelPath : "",
    failedRowCount: failedRows.length,
    resultExcelError,
    failedRowsExcelError,
    downloadUrls: {
      resultExcelUrl: resultExcelError
        ? ""
        : `/artifacts/${encodeURIComponent(artifactNames.resultFileName)}`,
      failedRowsExcelUrl:
        failedRows.length > 0 && !failedRowsExcelError
          ? `/artifacts/${encodeURIComponent(artifactNames.failedFileName)}`
          : "",
    },
  };
}

export function buildPoDecisionArtifactNames(executionRows, generatedAt = new Date()) {
  const caseNumbers = Array.from(new Set(
    (Array.isArray(executionRows) ? executionRows : [])
      .map((row) => String(row?.caseNumber || "").trim())
      .filter(Boolean)
  ));
  const caseLabel = caseNumbers.length === 1
    ? caseNumbers[0]
    : caseNumbers.length > 1
      ? `${caseNumbers[0]}-等${caseNumbers.length}个Case`
      : "未知Case";
  const safeCaseLabel = sanitizeArtifactFilePart(caseLabel, "未知Case");
  const dateStamp = formatBeijingDateStamp(generatedAt);
  return {
    resultFileName: `${dateStamp}-${safeCaseLabel}-结果.xlsx`,
    failedFileName: `${dateStamp}-${safeCaseLabel}-失败数据.xlsx`,
  };
}

function sanitizeArtifactFilePart(value, fallback) {
  const sanitized = String(value || "")
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, "-")
    .replace(/\s+/g, " ")
    .replace(/[. ]+$/g, "")
    .trim()
    .slice(0, 100);
  return sanitized || fallback;
}

function formatBeijingDateStamp(value) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(value instanceof Date ? value : new Date(value));
  const part = (type) => parts.find((item) => item.type === type)?.value || "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export async function exportPoDecisionResultToXlsx(
  _result,
  executionRows,
  outputXlsxPath,
  metadata = {}
) {
  await writePoDecisionResultWorkbook(
    exceljs,
    outputXlsxPath,
    executionRows,
    metadata
  );
}

export function resolveArtifactDownload(requestPath) {
  const normalizedPath = String(requestPath || "");
  const dynamicMatch = normalizedPath.match(/^\/(?:api\/)?artifacts\/([^/]+)$/);
  if (!dynamicMatch) {
    return null;
  }

  let downloadName = "";
  try {
    downloadName = decodeURIComponent(dynamicMatch[1]);
  } catch {
    return null;
  }
  if (
    downloadName !== path.basename(downloadName) ||
    !/^[^/\\]+\.(?:json|xlsx|csv|png)$/i.test(downloadName)
  ) {
    return null;
  }
  const artifactRoot = path.resolve(artifactsDir);
  const filePath = path.resolve(artifactRoot, downloadName);
  if (!filePath.startsWith(artifactRoot + path.sep)) {
    return null;
  }

  const ext = path.extname(downloadName).toLowerCase();
  const contentType = ext === ".xlsx"
    ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    : ext === ".csv"
      ? "text/csv; charset=utf-8"
      : ext === ".png"
        ? "image/png"
        : "application/json; charset=utf-8";

  return {
    filePath,
    contentType,
    downloadName,
  };
}

function buildCredentialsPayload() {
  return {
    ok: false,
    hasStoredCredentials: false,
    username: "",
    message: "Executor credential storage has moved to the TOS backend database.",
  };
}

function extractFailedRowsForManualFollowUp(result, rows) {
  const uploadedRows = Array.isArray(rows) ? rows : [];
  const uploadedCaseRows = normalizeSapBtpTaskWorkbookRows(uploadedRows);

  const resolvedMap = new Map();
  const failedRows = [];

  const searchedCases = Array.isArray(result?.taskCenter?.searchedCases)
    ? result.taskCenter.searchedCases
    : [];

  for (const searchedCase of searchedCases) {
    const rowResults = Array.isArray(searchedCase?.rowResults) ? searchedCase.rowResults : [];
    for (const rowResult of rowResults) {
      const key = Number(rowResult?.rowIndex);
      if (!Number.isFinite(key)) {
        continue;
      }

      resolvedMap.set(key, rowResult);
      if (!rowResult.ok) {
        const sourceRow = uploadedCaseRows.find((item) => item.rowIndex === key);
        failedRows.push({
          rowIndex: key,
          caseNumber: sourceRow?.caseNumber ?? searchedCase?.caseNumber ?? "",
          po: sourceRow?.po ?? rowResult?.po ?? "",
          decision: sourceRow?.decision ?? rowResult?.decision ?? "",
          reason: summarizeFailureReason(rowResult?.error || result?.message || "Automation failed."),
        });
      }
    }
  }

  for (const entry of uploadedCaseRows) {
    if (resolvedMap.has(entry.rowIndex)) {
      continue;
    }

    failedRows.push({
      rowIndex: entry.rowIndex,
      caseNumber: entry.caseNumber,
      po: entry.po,
      decision: entry.decision,
      reason: summarizeFailureReason(
        result?.message || "This row was not completed by the automation run."
      ),
    });
  }

  return failedRows.sort((left, right) => left.rowIndex - right.rowIndex);
}

function buildExecutionRows(result, rows) {
  const uploadedRows = Array.isArray(rows) ? rows : [];
  const resultByRowIndex = new Map();
  const searchedCases = Array.isArray(result?.taskCenter?.searchedCases)
    ? result.taskCenter.searchedCases
    : [];

  for (const searchedCase of searchedCases) {
    const rowResults = Array.isArray(searchedCase?.rowResults) ? searchedCase.rowResults : [];
    for (const rowResult of rowResults) {
      const rowIndex = Number(rowResult?.rowIndex);
      if (Number.isFinite(rowIndex)) {
        resultByRowIndex.set(rowIndex, { searchedCase, rowResult });
      }
    }
  }

  return uploadedRows.map((row, index) => {
    const rowIndex = resolveSourceRowIndex(row, index);
    const matched = resultByRowIndex.get(rowIndex);
    const rowResult = matched?.rowResult;
    const ok = rowResult?.ok === true;
    const resumedFromCheckpoint = Boolean(rowResult?.resumedFromCheckpoint);
    const requestedDecision = normalizeDecisionValue(row?.["Decision"] ?? rowResult?.decision);
    const preservesActualFeedbackValue = rowResult?.targetColumn === "Feedback";
    const selectedDecision = preservesActualFeedbackValue
      ? String(
          rowResult?.selectedUiValue ||
            rowResult?.selectedDecision ||
            rowResult?.poDecision?.decisionSelected ||
            ""
        ).trim()
      : resolvePoDecisionUiValue(
          rowResult?.selectedDecision || rowResult?.poDecision?.decisionSelected || ""
        );
    const preSaveObservedDecision = preservesActualFeedbackValue
      ? String(rowResult?.preSaveObservedDecision || "").trim()
      : resolvePoDecisionUiValue(rowResult?.preSaveObservedDecision || "");
    const saveVerified = matched?.searchedCase?.saveResult?.verified === true;
    return {
      rowIndex,
      caseNumber: String(row?.["Case Number"] ?? matched?.searchedCase?.caseNumber ?? "").trim(),
      taskType: String(
        rowResult?.taskType ||
          matched?.searchedCase?.taskType ||
          row?.["Task Type"] ||
          ""
      ).trim(),
      po: normalizePoValue(row?.["PO"] || row?.["PO Number"] || rowResult?.po),
      decision: requestedDecision,
      rejectionReason: String(
        row?.["Rejection Reason"] ?? rowResult?.rejectionReason ?? ""
      ).trim(),
      comment: String(row?.["Comment"] ?? rowResult?.comment ?? "").trim(),
      feedbackPodd: String(row?.["Feedback PODD"] ?? rowResult?.feedbackPodd ?? "").trim(),
      feedbackLpd: String(row?.["Feedback LPD"] ?? rowResult?.feedbackLpd ?? "").trim(),
      drcPoddVsPosdd: String(
        row?.["DRCs (PODD vs POSDD)"] ?? rowResult?.drcPoddVsPosdd ?? ""
      ).trim(),
      drcLpdVsFpd: String(
        row?.["DRCs (LPD Vs FPD)"] ?? rowResult?.drcLpdVsFpd ?? ""
      ).trim(),
      cost: String(row?.["Cost"] ?? rowResult?.cost ?? "").trim(),
      status: ok ? (resumedFromCheckpoint ? "skipped" : "success") : "failed",
      ok,
      selectedDecision,
      selectionVerified: rowResult?.selectionVerified === true || resumedFromCheckpoint,
      selectionVerificationMode: rowResult?.verificationMode || "",
      preSaveObservedDecision,
      preSaveReadbackVerified: rowResult?.preSaveReadbackVerified === true || resumedFromCheckpoint,
      preSaveVerificationMode: rowResult?.preSaveVerificationMode || "",
      preSaveDomIdentity: rowResult?.preSaveDomIdentity || null,
      preSaveReadbackAttempts: Number(rowResult?.preSaveReadbackAttempts || 0),
      preSaveRepairAttempts: Number(rowResult?.preSaveRepairAttempts || 0),
      saveVerified,
      saved: ok && (saveVerified || resumedFromCheckpoint),
      attemptCount: Number(rowResult?.attemptCount || 0),
      retryCount: Number(rowResult?.retryCount || 0),
      resumedFromCheckpoint,
      reason: ok
        ? (
            resumedFromCheckpoint
              ? "此前已保存，本次按检查点跳过。"
              : rowResult?.interactionMode ===
                  PO_DECISION_TASK_INTERACTION_MODES.PROVIDE_FEEDBACK_ACCEPT
                ? "Feedback 日期、DRC、Cost 和 Comment 已提交，Accept 弹窗已关闭。"
                : rowResult?.interactionMode ===
                  PO_DECISION_TASK_INTERACTION_MODES.PROVIDE_FEEDBACK_REJECT
                ? "Reject 原因和 Comment 已提交，弹窗已关闭。"
                : rowResult?.interactionMode ===
                    PO_DECISION_TASK_INTERACTION_MODES.PROCEED_WITH_REQUEST_CONFIRMATION
                  ? "Proceed with Request 已提交并完成确认。"
                  : "Save 前已从真实 SAP 页面逐条回读一致，并已确认 Save 成功。"
          )
        : summarizeFailureReason(rowResult?.error || result?.message || "This row was not completed."),
    };
  });
}

function buildBatchSummary(rows) {
  const executionRows = Array.isArray(rows) ? rows : [];
  const successRowCount = executionRows.filter((row) => row.status === "success").length;
  const skippedRowCount = executionRows.filter((row) => row.status === "skipped").length;
  const failedRowCount = executionRows.filter((row) => row.status === "failed").length;
  const ticketSummary = summarizeTicketExecutionRows(executionRows);
  return {
    totalRowCount: executionRows.length,
    successRowCount,
    skippedRowCount,
    failedRowCount,
    completedRowCount: successRowCount + skippedRowCount,
    pendingRowCount: Math.max(0, executionRows.length - successRowCount - skippedRowCount - failedRowCount),
    batchStatus: ticketSummary.batchStatus,
    totalTicketCount: ticketSummary.totalTicketCount,
    completedTicketCount: ticketSummary.completedTicketCount,
    incompleteTicketCount: ticketSummary.incompleteTicketCount,
  };
}

function resolveSourceRowIndex(row, index) {
  const worksheetRow = Number(row?.__rowNum__);
  return Number.isInteger(worksheetRow) && worksheetRow >= 0 ? worksheetRow + 1 : index + 2;
}

function toCsv(rows) {
  const headers = ["rowIndex", "caseNumber", "po", "decision", "reason"];
  const lines = [headers.join(",")];
  for (const row of rows) {
    const values = headers.map((header) => csvEscape(row?.[header] ?? ""));
    lines.push(values.join(","));
  }
  return lines.join("\n");
}

function csvEscape(value) {
  const text = String(value ?? "");
  if (/[",\n]/.test(text)) {
    return `"${text.replace(/"/g, "\"\"")}"`;
  }
  return text;
}

function summarizeFailureReason(reason) {
  const text = String(reason ?? "").trim();
  if (!text) {
    return "Automation failed.";
  }

  const withoutFailedRows = text.split(" Failed rows:")[0].split(". Failed rows:")[0].trim();
  const withoutPreview = withoutFailedRows.split(" Preview:")[0].split(". Preview:")[0].trim();
  const withoutRootError = withoutPreview.split(" Root error:")[0].trim();
  const concise = withoutRootError || withoutPreview || withoutFailedRows || text;
  if (concise.length <= 220) {
    return concise;
  }

  return `${concise.slice(0, 217)}...`;
}

export async function exportFailedRowsToXlsx(rows, outputXlsxPath, sourceWorkbook = {}) {
  const normalizedRows = Array.isArray(rows) ? rows : [];
  const sourceBase64 = String(sourceWorkbook?.fileBase64 || "")
    .replace(/^data:.*;base64,/, "")
    .trim();
  if (sourceBase64) {
    const workbook = xlsx.read(Buffer.from(sourceBase64, "base64"), {
      type: "buffer",
      cellStyles: true,
      cellNF: true,
      cellDates: true,
    });
    const sheetName = resolveWorksheetName(workbook, sourceWorkbook?.sheetName);
    const sourceSheet = sheetName ? workbook.Sheets[sheetName] : null;
    if (sourceSheet?.["!ref"]) {
      workbook.Sheets[sheetName] = buildFilteredWorksheet(sourceSheet, normalizedRows);
      xlsx.writeFile(workbook, outputXlsxPath, { cellStyles: true });
      return;
    }
  }
  const worksheet = xlsx.utils.json_to_sheet(normalizedRows);
  const workbook = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(workbook, worksheet, "Failed Rows");
  xlsx.writeFile(workbook, outputXlsxPath);
}

function buildFilteredWorksheet(sourceSheet, failedRows) {
  const sourceRange = xlsx.utils.decode_range(sourceSheet["!ref"]);
  const headerRow = sourceRange.s.r;
  const sourceRowNumbers = [
    headerRow,
    ...failedRows
      .map((row) => Number(row?.rowIndex) - 1)
      .filter((rowNumber) => Number.isInteger(rowNumber) && rowNumber > headerRow),
  ];
  const targetSheet = {};

  sourceRowNumbers.forEach((sourceRow, targetRow) => {
    for (let column = sourceRange.s.c; column <= sourceRange.e.c; column += 1) {
      const sourceAddress = xlsx.utils.encode_cell({ r: sourceRow, c: column });
      const sourceCell = sourceSheet[sourceAddress];
      if (!sourceCell) continue;
      const targetAddress = xlsx.utils.encode_cell({ r: targetRow, c: column });
      targetSheet[targetAddress] = cloneWorkbookValue(sourceCell);
    }
  });

  targetSheet["!ref"] = xlsx.utils.encode_range({
    s: { r: 0, c: sourceRange.s.c },
    e: { r: Math.max(0, sourceRowNumbers.length - 1), c: sourceRange.e.c },
  });
  if (sourceSheet["!cols"]) targetSheet["!cols"] = cloneWorkbookValue(sourceSheet["!cols"]);
  if (sourceSheet["!rows"]) {
    targetSheet["!rows"] = sourceRowNumbers.map((row) => cloneWorkbookValue(sourceSheet["!rows"][row] || {}));
  }
  if (sourceSheet["!autofilter"]) targetSheet["!autofilter"] = { ref: targetSheet["!ref"] };
  return targetSheet;
}

function cloneWorkbookValue(value) {
  if (value == null || typeof value !== "object") return value;
  return typeof structuredClone === "function"
    ? structuredClone(value)
    : JSON.parse(JSON.stringify(value));
}

function authorize(req, body) {
  if (!config.token) return;

  const header = req.headers["x-executor-token"];
  const tokenFromHeader = Array.isArray(header) ? header[0] : header;
  const tokenFromBody = body?.token;

  if (tokenFromHeader === config.token || tokenFromBody === config.token) {
    return;
  }

  const error = new Error("Unauthorized executor request.");
  error.statusCode = 401;
  throw error;
}

function normalizeRows(body) {
  if (Array.isArray(body?.rows) && body.rows.length > 0) {
    return body.rows;
  }

  const error = new Error("rows must be a non-empty array.");
  error.statusCode = 400;
  throw error;
}

function extractRowsFromWorkbookPayload(body) {
  const fileBase64 = String(body?.fileBase64 || body?.fileContentBase64 || "").trim();
  if (!fileBase64) {
    const error = new Error("fileBase64 must be a non-empty base64 string.");
    error.statusCode = 400;
    throw error;
  }

  const normalizedBase64 = fileBase64.replace(/^data:.*;base64,/, "");

  let workbookBuffer;
  try {
    workbookBuffer = Buffer.from(normalizedBase64, "base64");
  } catch {
    const error = new Error("fileBase64 is not valid base64 content.");
    error.statusCode = 400;
    throw error;
  }

  if (!workbookBuffer.length) {
    const error = new Error("Decoded workbook content is empty.");
    error.statusCode = 400;
    throw error;
  }

  let workbook;
  try {
    workbook = xlsx.read(workbookBuffer, { type: "buffer" });
  } catch (error) {
    const parseError = new Error(`Failed to parse uploaded workbook: ${error.message || error}`);
    parseError.statusCode = 400;
    throw parseError;
  }

  const sheetName = resolveWorksheetName(workbook, body?.sheetName);
  if (!sheetName) {
    const error = new Error("Uploaded workbook does not contain any worksheet.");
    error.statusCode = 400;
    throw error;
  }

  const worksheet = workbook.Sheets[sheetName];
  const rows = xlsx.utils.sheet_to_json(worksheet, {
    defval: "",
    raw: false,
  });

  if (!Array.isArray(rows) || rows.length === 0) {
    const error = new Error("Uploaded workbook does not contain any data rows.");
    error.statusCode = 400;
    throw error;
  }

  Object.defineProperty(rows, "sourceSheetName", {
    value: sheetName,
    enumerable: false,
    configurable: false,
  });

  return rows;
}

function resolveWorksheetName(workbook, preferredSheetName) {
  if (preferredSheetName && workbook?.SheetNames?.includes(preferredSheetName)) {
    return preferredSheetName;
  }

  const sheetNames = Array.isArray(workbook?.SheetNames) ? workbook.SheetNames : [];
  const proceedWithRequestSheetName = findProceedWithRequestUiSheetName(sheetNames);
  if (proceedWithRequestSheetName) {
    return proceedWithRequestSheetName;
  }
  let bestSheetName = "";
  let bestScore = -1;
  for (const sheetName of sheetNames) {
    const worksheet = workbook?.Sheets?.[sheetName];
    if (!worksheet) continue;
    const headerRows = xlsx.utils.sheet_to_json(worksheet, {
      header: 1,
      range: 0,
      blankrows: false,
      raw: false,
    });
    const headers = Array.isArray(headerRows?.[0]) ? headerRows[0] : [];
    const score = scoreSapBtpTaskWorksheetHeaders(headers);
    if (score > bestScore) {
      bestScore = score;
      bestSheetName = sheetName;
    }
  }
  return bestScore >= 0 ? bestSheetName : sheetNames[0] || "";
}

function normalizeUploadFileName(body) {
  return String(body?.fileName || body?.filename || "").trim();
}

function normalizeCredentialValue(value, fallback) {
  const trimmed = String(value ?? "").trim();
  return trimmed || String(fallback || "");
}

function normalizeRunOptions(body) {
  const username = normalizeCredentialValue(body?.username, "");
  const password = normalizeCredentialValue(body?.password, "");
  if (!username || !password) {
    const error = new Error("请提供当前网站登录账号密码。");
    error.statusCode = 400;
    throw error;
  }

  const normalized = {
    browser: GOOGLE_CHROME_BROWSER_NAME,
    loginUrl: String(body?.loginUrl || config.loginUrl),
    username,
    password,
    headless: toBoolean(body?.headless, config.headless),
    slowMo: toNumber(body?.slowMo, config.slowMo),
    navigationTimeoutMs: toNumber(body?.navigationTimeoutMs, config.navigationTimeoutMs),
    taskCenterLoadTimeoutMs: normalizeTaskCenterLoadTimeoutMs(
      body?.taskCenterLoadTimeoutMs ?? config.taskCenterLoadTimeoutMs
    ),
    postLoginWaitMs: toNumber(body?.postLoginWaitMs, config.postLoginWaitMs),
    staySignedInAction: String(body?.staySignedInAction || config.staySignedInAction),
    showBrowserProgressOverlay: body?.showBrowserProgressOverlay !== false,
    keepBrowserOpenOnErrorMs: toNumber(
      body?.keepBrowserOpenOnErrorMs,
      config.keepBrowserOpenOnErrorMs
    ),
    launchOptions: createGoogleChromeLaunchOptions({
      ...(config.launchOptions || {}),
      ...((body?.launchOptions && typeof body.launchOptions === "object")
        ? body.launchOptions
        : {}),
    }),
  };
  normalized.browserRunContext = createBrowserRunContext(body, {
    config: normalized,
    defaultBrowserMode: GOOGLE_CHROME_BROWSER_MODE,
  });
  return createGoogleChromeBrowserRunOptions(normalized);
}

async function runLogin(rows, options) {
  options = createGoogleChromeBrowserRunOptions(options);
  applyGoogleChromeBrowserMetadata(options.activeRun, options);
  const engine = browserEngines[options.browser] || chromium;
  const launchOptions = {
    headless: options.headless,
    slowMo: options.slowMo,
    ...options.launchOptions,
  };
  const browserLaunchOptions = buildVisibleBrowserLaunchOptions(launchOptions, options.browser);

  let browser;
  let context;
  let page;
  let browserSession;
  let authenticatedStorageState = null;
  let runFailed = false;
  const workflowMode = String(options.workflowMode || "task-center-po-decisions");
  const workflowTitle = String(options.workflowLabel || (
    workflowMode === "ticket-owner-statistics"
      ? "统计 ticket 归属 自动化"
      : workflowMode === "login-only"
        ? "SAP BTP 登录自动化"
        : workflowMode === PROCEED_WITH_REQUEST_UI_WORKFLOW_MODE
          ? PROCEED_WITH_REQUEST_UI_WORKFLOW_LABEL
        : "SAP BTP PO Decision 自动化"
  ));
  const showRunBadge = async (message, details = {}) => {
    if (options.showBrowserProgressOverlay === false) {
      await removeAutomationBadge(page);
      return;
    }
    await showAutomationBadge(page, {
      title: workflowTitle,
      message,
      details: {
        phase: "sap-btp-login",
        workflowMode,
        totalCount: Array.isArray(rows) ? rows.length : 0,
        ...details,
      },
    });
  };

  try {
    await closeRetainedBrowserSessions("next-run");
    browserSession = await createBrowserSession({
      browserEngines,
      buildVisibleBrowserLaunchOptions,
      config: options,
      contextOptions: { viewport: null },
      launchOptions,
      log,
      purpose: workflowMode,
      runContext: options.browserRunContext,
    });
    browser = browserSession.browser;
    context = browserSession.context;
    page = browserSession.page;
    attachActiveRunBrowserSession(options.activeRun, {
      browser,
      browserSession,
      context,
      page,
    });
    page.setDefaultTimeout(options.navigationTimeoutMs);
    page.setDefaultNavigationTimeout(options.navigationTimeoutMs);

    await showRunBadge("正在打开 Microsoft / SAP BTP 登录页", {
      phase: "open-login",
    });
    await page.goto(options.loginUrl, {
      waitUntil: "domcontentloaded",
      timeout: options.navigationTimeoutMs,
    });

    await showRunBadge("正在填写登录信息", {
      phase: "login",
    });
    await fillMicrosoftLogin(page, options.username, options.password, options);
    await showRunBadge("正在确认登录结果", {
      phase: "login-check",
    });

    if (options.postLoginWaitMs > 0) {
      const homeTileSelectors = [
        "#__tile32",
        "a[href*='taskcenter-display']",
        "text=Task Center",
      ];
      const homeTileReady = await waitForAny(
        page,
        homeTileSelectors,
        Math.min(options.postLoginWaitMs, 4000)
      ).then(() => true).catch(() => false);

      if (!homeTileReady) {
        await pageWait(page, options.postLoginWaitMs);
      }
    }

    const loginState = await capturePageState(page);
    const loginSuccess = detectLoginSuccess(loginState);
    if (loginSuccess) {
      authenticatedStorageState = await context.storageState().catch(() => null);
    }

    let taskCenter = null;
    let workflowResult = null;
    if (loginSuccess && typeof options.afterLogin === "function") {
      await showRunBadge(`登录完成，正在执行 ${workflowTitle}`, {
        phase: "workflow",
      });
      try {
        workflowResult = await options.afterLogin(page, options);
      } catch (error) {
        const canRecoverLocalSession = browserSession?.runContext?.effectiveBrowserMode === "local"
          && options.recoverBrowserSessionOnClose !== false;
        if (!canRecoverLocalSession || !isBrowserTargetClosedError(error)) {
          throw error;
        }
        log("The authenticated browser target closed unexpectedly. Recovering once.", {
          message: error.message || String(error),
          finalUrl: loginState.url,
        });
        const recovered = await recoverAuthenticatedBrowserSession({
          engine,
          browser,
          context,
          page,
          browserLaunchOptions,
          storageState: authenticatedStorageState,
          startUrl: loginState.url,
          navigationTimeoutMs: options.navigationTimeoutMs,
        });
        browser = recovered.browser;
        context = recovered.context;
        page = recovered.page;
        browserSession = createRecoveredLocalBrowserSession(browserSession, recovered);
        attachActiveRunBrowserSession(options.activeRun, {
          browser,
          browserSession,
          context,
          page,
        });
        await showRunBadge(`浏览器会话已恢复，正在重新执行 ${workflowTitle}`, {
          phase: "browser-recovery",
          recoveryMode: recovered.mode,
        });
        workflowResult = await options.afterLogin(page, {
          ...options,
          browserRecoveryAttempt: 1,
        });
      }
    } else if (
      loginSuccess &&
      workflowMode === PROCEED_WITH_REQUEST_UI_WORKFLOW_MODE
    ) {
      await showRunBadge("登录完成，正在执行 Proceed with Request", {
        phase: "task-center-proceed-with-request",
      });
      taskCenter = await runProceedWithRequestUiFlow(
        page,
        rows,
        options,
        showRunBadge
      );
    } else if (loginSuccess && workflowMode !== "login-only") {
      await showRunBadge("登录完成，正在执行 Task Center PO 处理", {
        phase: "task-center",
      });
      taskCenter = await runTaskCenterSearchFlow(page, rows, options, showRunBadge);
    } else if (!loginSuccess) {
      await showRunBadge("登录未到达确认成功状态，已记录页面状态", {
        phase: "failed",
      });
    }

    const finalState = await capturePageState(page);
    const workflowOk = workflowResult ? workflowResult.ok !== false : true;
    const taskCenterOk = !taskCenter || Number(taskCenter.failedRowCount || 0) === 0;
    const finalOk = loginSuccess && workflowOk && taskCenterOk;
    const taskCenterPartiallyCompleted = taskCenter?.batchStatus === "partial";
    runFailed = !finalOk;
    await showRunBadge(
      finalOk
        ? `${workflowTitle} 已完成`
        : taskCenterPartiallyCompleted
          ? `${workflowTitle} 部分完成，未完成 Ticket 已记录`
          : `${workflowTitle} 未完成，已记录状态`,
      {
        phase: finalOk ? "complete" : taskCenterPartiallyCompleted ? "partial" : "failed",
        completedCount: taskCenter?.completedRowCount || 0,
        failedCount: taskCenter?.failedRowCount || 0,
        totalCount: Array.isArray(rows) ? rows.length : 0,
      },
    );
    return {
      ok: finalOk,
      loginSuccess,
      uploadedRowCount: rows.length,
      generatedAt: new Date().toISOString(),
      finalUrl: finalState.url,
      title: finalState.title,
      pageTextSnippet: finalState.pageTextSnippet,
      visibleError: finalState.visibleError,
      rowsPreview: rows.slice(0, 3),
      taskCenter,
      workflowResult,
      workflowMode,
      workflowLabel: options.workflowLabel || "",
      effectiveBrowserMode: browserSession?.runContext?.effectiveBrowserMode || "",
      message: !loginSuccess
        ? loginFailureMessage(finalState)
        : !taskCenterOk
          ? taskCenterPartiallyCompleted
            ? `Task Center partially completed: ${taskCenter.completedRowCount} rows completed and ` +
              `${taskCenter.failedRowCount} rows were recorded as incomplete.`
            : `Task Center completed with ${taskCenter.failedRowCount} failed rows; successful Cases were checkpointed.`
          : options.successMessage || "Microsoft login completed successfully.",
    };
  } catch (error) {
    runFailed = true;
    const browserInterrupted = isBrowserTargetClosedError(error) || isPageClosed(page);
    await showRunBadge(`${workflowTitle} 执行失败，已记录错误信息`, {
      phase: "failed",
    });
    const finalState = await capturePageState(page);
    const loginSuccess = page ? detectLoginSuccess(finalState) : false;
    return {
      ok: false,
      loginSuccess,
      uploadedRowCount: rows.length,
      generatedAt: new Date().toISOString(),
      finalUrl: finalState.url,
      title: finalState.title,
      pageTextSnippet: finalState.pageTextSnippet,
      visibleError: finalState.visibleError,
      rowsPreview: rows.slice(0, 3),
      taskCenter: null,
      workflowResult: null,
      workflowMode: String(options.workflowMode || "task-center-po-decisions"),
      workflowLabel: options.workflowLabel || "",
      interrupted: browserInterrupted,
      interruptionReason: browserInterrupted ? (error.message || "Browser execution was interrupted.") : "",
      message: error.message || "Login run failed.",
    };
  } finally {
    let retained = false;
    if (runFailed) {
      const keepOpenMs = Math.max(0, Number(options.keepBrowserOpenOnErrorMs || 0));
      const isLocalBrowser = browserSession?.runContext?.effectiveBrowserMode === "local";
      if (keepOpenMs > 0 && isLocalBrowser && !isPageClosed(page) && isBrowserConnected(browser)) {
        await page.bringToFront().catch(() => {});
        retained = retainFailedBrowserSession({ browser, context, page });
        log("Browser retained after error until the user closes it or starts the next run.", {
          currentUrl: page?.url?.() || "",
          currentTitle: await safeTitle(page),
        });
      }
    }
    if (!retained) {
      if (browserSession) {
        await browserSession.close().catch(() => {});
      } else {
        await context?.close().catch(() => {});
        await browser?.close().catch(() => {});
      }
    }
  }
}

function createRecoveredLocalBrowserSession(previousSession, recovered) {
  return {
    ...(previousSession || {}),
    browser: recovered.browser,
    context: recovered.context,
    page: recovered.page,
    canCreatePages: true,
    singlePage: false,
    runContext: {
      ...(previousSession?.runContext || {}),
      effectiveBrowserMode: "local",
      singlePage: false,
    },
    async close() {
      await recovered.context?.close().catch(() => {});
      await recovered.browser?.close().catch(() => {});
    },
  };
}

function isBrowserConnected(browser) {
  try {
    return Boolean(browser?.isConnected?.());
  } catch {
    return false;
  }
}

function retainFailedBrowserSession({ browser, context, page }) {
  if (!browser || !context || isPageClosed(page)) {
    return false;
  }
  const retainedSession = {
    browser,
    context,
    page,
    async close() {
      await context.close().catch(() => {});
      await browser.close().catch(() => {});
    },
  };
  retainedBrowserSessions.add(retainedSession);
  browser.once?.("disconnected", () => {
    retainedBrowserSessions.delete(retainedSession);
  });
  return true;
}

async function closeRetainedBrowserSessions(reason) {
  const sessions = Array.from(retainedBrowserSessions);
  retainedBrowserSessions.clear();
  if (!sessions.length) {
    return;
  }
  log("Closing retained browser sessions.", { reason, count: sessions.length });
  await Promise.allSettled(sessions.map((session) => session.close?.()));
}

async function fillMicrosoftLogin(page, username, password, options) {
  const signedInSelectors = [
    "#__tile32",
    "a[href*='taskcenter-display']",
    "[id*='inboxTable']",
    "text=Task Center",
  ];
  const microsoftEmailSelectors = MICROSOFT_EMAIL_SELECTORS;
  const microsoftPasswordSelectors = MICROSOFT_PASSWORD_SELECTORS;
  const microsoftAccountPickerSelectors = [
    "#tilesHolder",
    "#otherTile",
    "text=Pick an account",
    "text=Use another account",
    "text=选择帐户",
    "text=选择账户",
    "text=使用其他帐户",
    "text=使用其他账户",
  ];
  const adidasEmailSelectors = GENERIC_EMAIL_SELECTORS;
  const adidasPasswordSelectors = GENERIC_PASSWORD_SELECTORS;
  const loginFormSelectors = {
    signedInSelectors,
    microsoftEmailSelectors,
    microsoftPasswordSelectors,
    emailSelectors: adidasEmailSelectors,
    passwordSelectors: adidasPasswordSelectors,
  };
  const readCurrentRoute = () => readLoginFormRoute(page, loginFormSelectors);

  await waitForAny(page, [
    ...microsoftEmailSelectors,
    ...microsoftPasswordSelectors,
    ...adidasEmailSelectors,
    ...adidasPasswordSelectors,
    "#idRichContext_DisplaySign",
    ...STAY_SIGNED_IN_PROMPT_SELECTORS,
    ...microsoftAccountPickerSelectors,
    ...signedInSelectors,
  ], options.navigationTimeoutMs);

  await selectMicrosoftAccountIfPresent(page, username, options);
  await handleStaySignedInPrompt(page, options);

  if (
    await anyVisible(page, signedInSelectors) &&
    !await anyVisible(page, [
      ...microsoftEmailSelectors,
      ...microsoftPasswordSelectors,
      ...adidasEmailSelectors,
      ...adidasPasswordSelectors,
    ])
  ) {
    return;
  }

  await fillAdidasLoginIfPresent(page, username, password, options, {
    ...loginFormSelectors,
  });

  if (await readCurrentRoute() === LOGIN_FORM_ROUTES.MICROSOFT_EMAIL) {
    const emailTarget = await firstVisibleTarget(page, microsoftEmailSelectors);
    if (emailTarget) {
      const fillResult = await fillCredentialFieldWithTransitionRecovery({
        locator: resolveMatchLocator(emailTarget),
        resolveLocator: () => resolveFirstVisibleLocator(page, microsoftEmailSelectors),
        value: username,
        expectedRoute: LOGIN_FORM_ROUTES.MICROSOFT_EMAIL,
        readCurrentRoute,
        timeoutMs: options.navigationTimeoutMs,
        waitForStability: () => pageWait(page, 200),
      });
      if (fillResult.filled) {
        await clickFirstVisible(page, MICROSOFT_PRIMARY_SUBMIT_SELECTORS);
        await retryTransientAccountLookup(page);
      } else {
        log("Microsoft login form changed before the email field could be filled; continuing.", {
          route: fillResult.route,
        });
      }
    }
  }

  await page.waitForLoadState("domcontentloaded").catch(() => {});
  await selectMicrosoftAccountIfPresent(page, username, options);
  await waitForAny(page, [
    ...microsoftPasswordSelectors,
    ...adidasPasswordSelectors,
    "#passwordError",
    "#usernameError",
    "#idRichContext_DisplaySign",
    ...STAY_SIGNED_IN_PROMPT_SELECTORS,
    ...signedInSelectors,
  ], options.navigationTimeoutMs);

  await handleStaySignedInPrompt(page, options);

  await fillAdidasLoginIfPresent(page, username, password, options, {
    ...loginFormSelectors,
  });

  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (await readCurrentRoute() !== LOGIN_FORM_ROUTES.MICROSOFT_PASSWORD) {
      break;
    }

    const passwordTarget = await firstVisibleTarget(page, [
      ...microsoftPasswordSelectors,
      ...adidasPasswordSelectors,
    ]);
    if (!passwordTarget) {
      await pageWait(page, 100);
      continue;
    }
    const fillResult = await fillCredentialFieldWithTransitionRecovery({
      locator: resolveMatchLocator(passwordTarget),
      resolveLocator: () => resolveFirstVisibleLocator(page, microsoftPasswordSelectors),
      value: password,
      expectedRoute: LOGIN_FORM_ROUTES.MICROSOFT_PASSWORD,
      readCurrentRoute,
      timeoutMs: options.navigationTimeoutMs,
      waitForStability: () => pageWait(page, 200),
    });
    if (!fillResult.filled) {
      log("Microsoft login form changed before the password field could be filled; continuing.", {
        route: fillResult.route,
      });
      await pageWait(page, 100);
      continue;
    }
    await clickFirstVisible(page, MICROSOFT_PRIMARY_SUBMIT_SELECTORS);
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    await pageWait(page, 400);

    const stillOnPasswordPage = await anyVisible(page, microsoftPasswordSelectors);
    const kmsiVisible = await anyVisible(page, STAY_SIGNED_IN_PROMPT_SELECTORS);
    if (!stillOnPasswordPage || kmsiVisible) {
      break;
    }
  }

  await handleStaySignedInPrompt(page, options);

  if (await isVisible(page, "input[name='otc']") || await isVisible(page, "#idTxtBx_SAOTCC_OTC")) {
    const error = new Error("Additional verification is required on this account.");
    error.statusCode = 409;
    throw error;
  }

  await waitFor(async () => {
    return (
      !page.url().includes("login.microsoftonline.com") ||
      (await anyVisible(page, [
        "#__tile32",
        "a[href*='taskcenter-display']",
        "text=Task Center",
      ]))
    );
  }, Math.min(options.navigationTimeoutMs, 12000), 250).catch(() => {});
}

async function selectMicrosoftAccountIfPresent(page, username, options) {
  const pickerVisible = await anyVisible(page, [
    "#tilesHolder",
    "#otherTile",
    "text=Pick an account",
    "text=Use another account",
    "text=选择帐户",
    "text=选择账户",
    "text=使用其他帐户",
    "text=使用其他账户",
  ]);
  if (!pickerVisible) {
    return false;
  }

  const accountText = page.getByText(username, { exact: false }).first();
  if (await accountText.isVisible().catch(() => false)) {
    const accountButton = accountText.locator("xpath=ancestor::*[@role='button'][1]");
    if (await accountButton.count().catch(() => 0)) {
      await accountButton.click();
    } else {
      await accountText.click();
    }
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    await pageWait(page, Math.min(options.navigationTimeoutMs, 800));
    return true;
  }

  let selectedOther = false;
  try {
    await clickFirstVisible(page, [
      "#otherTile",
      "[data-test-id='otherTile']",
      "text=Use another account",
      "text=使用其他帐户",
      "text=使用其他账户",
    ]);
    selectedOther = true;
  } catch {
    throw new Error("Microsoft 登录页正在等待选择账号，但当前账号档案不在可选列表中。请在右侧浏览器选择正确账号或更新 TOS 账号档案。");
  }
  if (selectedOther) {
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    await pageWait(page, Math.min(options.navigationTimeoutMs, 800));
  }
  return selectedOther;
}

function loginFailureMessage(pageState = {}) {
  const finalUrl = String(pageState.url || "");
  if (/\/oauth_error(?:[/?#]|$)/i.test(finalUrl)) {
    return "SAP BTP 拒绝了当前 Microsoft 账号的 OAuth 登录。请确认该账号已获 SAP BTP 访问权限，或在 TOS 账号档案中选择正确账号后重试。";
  }
  if (String(pageState.visibleError || "").trim()) {
    return `Microsoft / SAP 登录未完成：${String(pageState.visibleError).trim()}`;
  }
  return "Microsoft / SAP 登录未到达确认成功状态，请在右侧浏览器检查账号选择或验证提示。";
}

async function handleStaySignedInPrompt(page, options) {
  if (!await anyVisible(page, STAY_SIGNED_IN_PROMPT_SELECTORS)) {
    return false;
  }

  if (options.staySignedInAction === "yes") {
    await clickFirstVisible(page, STAY_SIGNED_IN_YES_SELECTORS);
  } else {
    await clickFirstVisible(page, STAY_SIGNED_IN_NO_SELECTORS);
  }
  await page.waitForLoadState("domcontentloaded").catch(() => {});
  await pageWait(page, 800);
  return true;
}

async function readLoginFormRoute(page, selectors = {}) {
  const signedInSelectors = selectors.signedInSelectors || [];
  const microsoftEmailSelectors = selectors.microsoftEmailSelectors || MICROSOFT_EMAIL_SELECTORS;
  const microsoftPasswordSelectors = selectors.microsoftPasswordSelectors || MICROSOFT_PASSWORD_SELECTORS;
  const emailSelectors = selectors.emailSelectors || GENERIC_EMAIL_SELECTORS;
  const passwordSelectors = selectors.passwordSelectors || GENERIC_PASSWORD_SELECTORS;
  const [
    signedInVisible,
    microsoftEmailVisible,
    microsoftPasswordVisible,
    genericEmailVisible,
    genericPasswordVisible,
  ] = await Promise.all([
    anyVisible(page, signedInSelectors),
    anyVisible(page, microsoftEmailSelectors),
    anyVisible(page, microsoftPasswordSelectors),
    anyVisible(page, emailSelectors),
    anyVisible(page, passwordSelectors),
  ]);

  return resolveLoginFormRoute({
    url: page?.url?.() || "",
    signedInVisible,
    microsoftEmailVisible,
    microsoftPasswordVisible,
    genericEmailVisible,
    genericPasswordVisible,
  });
}

async function fillAdidasLoginIfPresent(page, username, password, options, selectors) {
  const emailSelectors = selectors?.emailSelectors || [];
  const passwordSelectors = selectors?.passwordSelectors || [];
  const signedInSelectors = selectors?.signedInSelectors || [];
  const nextButtonSelectors = [
    "button:has-text(\"下一步\")",
    "button:has-text(\"Next\")",
    "input[type='submit']",
    "button[type='submit']",
  ];
  const submitButtonSelectors = [
    "button:has-text(\"登录\")",
    "button:has-text(\"Sign in\")",
    "button:has-text(\"Log in\")",
    "button:has-text(\"下一步\")",
    "button:has-text(\"Next\")",
    "input[type='submit']",
    "button[type='submit']",
  ];
  let handled = false;
  const readCurrentRoute = () => readLoginFormRoute(page, selectors);

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const currentRoute = await readCurrentRoute();
    if (currentRoute === LOGIN_FORM_ROUTES.SIGNED_IN) {
      return handled;
    }
    if (!isGenericLoginFormRoute(currentRoute)) {
      return handled;
    }

    const passwordRoute = currentRoute === LOGIN_FORM_ROUTES.GENERIC_PASSWORD;
    const target = await firstVisibleTarget(
      page,
      passwordRoute ? passwordSelectors : emailSelectors
    );
    if (!target) {
      await pageWait(page, 100);
      continue;
    }

    const fillResult = await fillCredentialFieldWithTransitionRecovery({
      locator: resolveMatchLocator(target),
      resolveLocator: () => resolveFirstVisibleLocator(
        page,
        passwordRoute ? passwordSelectors : emailSelectors
      ),
      value: passwordRoute ? password : username,
      expectedRoute: currentRoute,
      readCurrentRoute,
      timeoutMs: options.navigationTimeoutMs,
      waitForStability: () => pageWait(page, 200),
    });
    if (!fillResult.filled) {
      log("Login form changed while a credential field was being filled; continuing.", {
        previousRoute: currentRoute,
        route: fillResult.route,
      });
      await pageWait(page, 100);
      continue;
    }

    await clickFirstVisible(
      page,
      passwordRoute ? submitButtonSelectors : nextButtonSelectors
    ).catch(async () => {
      await page.keyboard.press("Enter").catch(() => {});
    });
    handled = true;
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    await pageWait(page, passwordRoute ? 1000 : 800);
  }

  if (handled) {
    await waitFor(async () => {
      return (
        await anyVisible(page, signedInSelectors) ||
        await anyVisible(page, ["input[name='loginfmt']", ...MICROSOFT_PASSWORD_SELECTORS]) ||
        !await anyVisible(page, [...emailSelectors, ...passwordSelectors])
      );
    }, Math.min(options.navigationTimeoutMs, 12000), 250).catch(() => {});
  }

  return handled;
}

async function retryTransientAccountLookup(page) {
  await page.waitForLoadState("domcontentloaded").catch(() => {});
  await pageWait(page, 350);

  if (await anyVisible(page, MICROSOFT_PASSWORD_SELECTORS)) {
    return;
  }

  const nextVisible = await isVisible(page, "#idSIButton9");
  const loginfmtVisible = await isVisible(page, "input[name='loginfmt']");
  const stillOnLoginDomain = page.url().includes("login.microsoftonline.com");

  if (nextVisible && loginfmtVisible && stillOnLoginDomain) {
    await page.locator("#idSIButton9").first().click();
    await page.waitForLoadState("domcontentloaded").catch(() => {});
  }
}

function detectLoginSuccess(pageState) {
  if (!pageState) return false;

  const loweredTitle = pageState.title.toLowerCase();
  const loweredSnippet = pageState.pageTextSnippet.toLowerCase();

  if (pageState.emailVisible || pageState.passwordVisible || pageState.mfaVisible) {
    return false;
  }

  if (
    loweredTitle.includes("error") ||
    loweredSnippet.includes("error") ||
    loweredSnippet.includes("something went wrong") ||
    loweredSnippet.includes("configuration error")
  ) {
    return false;
  }

  return !pageState.url.includes("login.microsoftonline.com");
}

async function runProceedWithRequestUiFlow(
  page,
  rows,
  options,
  showRunBadge = async () => {}
) {
  const validation = validateProceedWithRequestUiRows(rows);
  if (!validation.ok) {
    throw new Error(validation.error);
  }

  const caseEntries = normalizeProceedWithRequestUiRows(rows)
    .sort(compareCaseEntryExecutionOrder);
  const caseGroups = groupPoDecisionEntries(caseEntries);
  const checkpointContext = await loadPoDecisionBatchCheckpoint(caseEntries);
  const isCompletedInCheckpoint = (group) => {
    const signature = createPoDecisionCaseSignature(group, resolvePoDecisionUiValue);
    return checkpointContext.state.completedCases?.[group.caseNumber]?.signature === signature;
  };
  const pendingCaseGroups = caseGroups.filter((group) => !isCompletedInCheckpoint(group));
  const taskCenterLoadTimeoutMs = normalizeTaskCenterLoadTimeoutMs(
    options.taskCenterLoadTimeoutMs
  );
  let selectedTaskTypes = [];
  let taskCenterUrl = page.url();

  if (pendingCaseGroups.length > 0) {
    await showRunBadge("正在打开 Task Center", {
      phase: "open-task-center",
      executionMode: PROCEED_WITH_REQUEST_UI_EXECUTION_MODE,
      totalCount: caseEntries.length,
    });
    await openTaskCenter(page, taskCenterLoadTimeoutMs);
    selectedTaskTypes = await configureTaskCenterFilter(page, taskCenterLoadTimeoutMs);
    taskCenterUrl = page.url();
  }

  const searchedCases = [];
  let completedRowCount = 0;
  let failedRowCount = 0;
  let resumedCaseCount = 0;

  for (let index = 0; index < caseGroups.length; index += 1) {
    const group = caseGroups[index];
    const orderedEntries = sortCaseGroupEntriesForExecution(group.entries);
    if (isCompletedInCheckpoint(group)) {
      completedRowCount += orderedEntries.length;
      resumedCaseCount += 1;
      searchedCases.push({
        caseNumber: group.caseNumber,
        taskType: PROCEED_WITH_REQUEST_TASK_TYPE,
        executionMode: PROCEED_WITH_REQUEST_UI_EXECUTION_MODE,
        resumedFromCheckpoint: true,
        rowResults: orderedEntries.map((entry) => ({
          rowIndex: entry.rowIndex,
          caseNumber: entry.caseNumber,
          ok: true,
          resumedFromCheckpoint: true,
        })),
        saveResult: {
          clicked: false,
          skipped: true,
          verified: true,
          reason: "Case was already completed for the same Proceed with Request workbook.",
        },
      });
      continue;
    }

    await showRunBadge(`正在搜索 Case ${group.caseNumber}`, {
      phase: "case-search",
      caseNumber: group.caseNumber,
      executionMode: PROCEED_WITH_REQUEST_UI_EXECUTION_MODE,
      currentCount: index + 1,
      totalCount: caseGroups.length,
      progressCompletedCount: completedRowCount + failedRowCount,
      progressTotalCount: caseEntries.length,
    });

    let searchResult;
    try {
      searchResult = await searchCaseNumber(page, group.caseNumber, {
        selectedTaskTypes,
        showRunBadge,
        timeoutMs: taskCenterLoadTimeoutMs,
      });
    } catch (error) {
      if (isBrowserTargetClosedError(error) || isPageClosed(page)) throw error;
      failedRowCount += orderedEntries.length;
      const failureReason = error.message || `Case ${group.caseNumber} 搜索失败。`;
      searchedCases.push({
        caseNumber: group.caseNumber,
        taskType: "",
        executionMode: PROCEED_WITH_REQUEST_UI_EXECUTION_MODE,
        rowResults: orderedEntries.map((entry) => ({
          rowIndex: entry.rowIndex,
          caseNumber: entry.caseNumber,
          ok: false,
          skipped: true,
          error: failureReason,
        })),
        saveResult: {
          clicked: false,
          skipped: true,
          verified: false,
          error: failureReason,
        },
      });
      continue;
    }

    const actualTaskType = normalizeTaskCenterTaskType(searchResult.taskType);
    if (
      actualTaskType.toLocaleLowerCase("en-US") !==
      PROCEED_WITH_REQUEST_TASK_TYPE.toLocaleLowerCase("en-US")
    ) {
      const error =
        `Case ${group.caseNumber} 的 Task Type 是“${actualTaskType || "空"}”，` +
        `不是“${PROCEED_WITH_REQUEST_TASK_TYPE}”，本次不会打开或提交。`;
      failedRowCount += orderedEntries.length;
      searchedCases.push({
        ...searchResult,
        taskType: actualTaskType,
        executionMode: PROCEED_WITH_REQUEST_UI_EXECUTION_MODE,
        rowResults: orderedEntries.map((entry) => ({
          rowIndex: entry.rowIndex,
          caseNumber: entry.caseNumber,
          ok: false,
          skipped: true,
          error,
        })),
        saveResult: {
          clicked: false,
          skipped: true,
          verified: false,
          error,
        },
      });
      continue;
    }

    let openInAppRun = null;
    let caseResult = null;
    try {
      openInAppRun = await openInAppFromSearchResults(
        page,
        group.caseNumber,
        options.navigationTimeoutMs,
        searchResult,
        showRunBadge,
        {
          claimTaskCenter: false,
          claimDetail: false,
          translationSafeMenuOnly: true,
          badgeTitle: PROCEED_WITH_REQUEST_UI_WORKFLOW_LABEL,
        }
      );
      caseResult = await processProceedWithRequestCase(
        openInAppRun,
        group.caseNumber,
        orderedEntries,
        options.navigationTimeoutMs,
        {
          showRunBadge,
          completedRowCount,
          totalRowCount: caseEntries.length,
          badgeTitle: PROCEED_WITH_REQUEST_UI_WORKFLOW_LABEL,
        }
      );
    } catch (error) {
      if (isBrowserTargetClosedError(error) || isPageClosed(page)) throw error;
      const failureReason = error.message || `Case ${group.caseNumber} 页面操作失败。`;
      caseResult = {
        complete: false,
        rowResults: orderedEntries.map((entry) => ({
          rowIndex: entry.rowIndex,
          caseNumber: entry.caseNumber,
          ok: false,
          selectionVerified: false,
          error: failureReason,
        })),
        completionResult: {
          clicked: false,
          verified: false,
          verificationMode: "proceed-with-request-ui-not-confirmed",
          error: failureReason,
        },
      };
    }

    if (caseResult.complete) {
      completedRowCount += orderedEntries.length;
      await persistPoDecisionCaseCheckpoint(
        checkpointContext,
        group,
        caseResult.completionResult
      );
    } else {
      failedRowCount += orderedEntries.length;
    }
    searchedCases.push({
      ...searchResult,
      taskType: PROCEED_WITH_REQUEST_TASK_TYPE,
      interactionMode:
        PO_DECISION_TASK_INTERACTION_MODES.PROCEED_WITH_REQUEST_CONFIRMATION,
      executionMode: PROCEED_WITH_REQUEST_UI_EXECUTION_MODE,
      openInApp: openInAppRun?.summary || {
        opened: false,
        skipped: true,
      },
      rowResults: caseResult.rowResults,
      saveResult: caseResult.completionResult,
      actionResult: caseResult.actionResult || null,
    });

    const hasRemainingPendingCase = caseGroups
      .slice(index + 1)
      .some((candidate) => !isCompletedInCheckpoint(candidate));
    if (hasRemainingPendingCase && openInAppRun) {
      await restoreTaskCenterAfterOpen(
        page,
        openInAppRun,
        taskCenterUrl,
        taskCenterLoadTimeoutMs,
        PROCEED_WITH_REQUEST_UI_WORKFLOW_LABEL
      );
    }
  }

  const batchStatus = failedRowCount === 0
    ? "success"
    : completedRowCount > 0
      ? "partial"
      : "failed";
  if (failedRowCount === 0) {
    await clearPoDecisionBatchCheckpoint(checkpointContext);
  }
  await showRunBadge("Proceed with Request 处理已完成", {
    phase: batchStatus === "success" ? "complete" : batchStatus,
    executionMode: PROCEED_WITH_REQUEST_UI_EXECUTION_MODE,
    completedCount: completedRowCount,
    failedCount: failedRowCount,
    totalCount: caseEntries.length,
  });

  return {
    taskCenterOpened: pendingCaseGroups.length > 0,
    selectedTaskTypes,
    searchedCaseCount: caseEntries.length,
    searchedCaseGroupCount: caseGroups.length,
    completedRowCount,
    failedRowCount,
    resumedCaseCount,
    checkpointPath: checkpointContext.filePath,
    checkpointRetained: failedRowCount > 0,
    batchStatus,
    executionMode: PROCEED_WITH_REQUEST_UI_EXECUTION_MODE,
    searchedCases,
    finalTaskCenterUrl: page.url(),
  };
}

async function runTaskCenterSearchFlow(page, rows, options, showRunBadge = async () => {}) {
  const caseEntries = normalizeSapBtpTaskWorkbookRows(rows)
    .sort(compareCaseEntryExecutionOrder);

  if (caseEntries.length === 0) {
    throw new Error("No rows with 'Case Number' were found in the uploaded Excel data.");
  }

  const caseGroups = groupPoDecisionEntries(caseEntries);
  const checkpointContext = await loadPoDecisionBatchCheckpoint(caseEntries);
  const pendingCaseGroups = caseGroups.filter((group) => {
    const caseSignature = createPoDecisionCaseSignature(group, resolvePoDecisionUiValue);
    return checkpointContext.state.completedCases?.[group.caseNumber]?.signature !==
      caseSignature;
  });
  const proceedWithRequestProbePlan = planProceedWithRequestApiProbe(
    pendingCaseGroups.flatMap((group) => group.entries)
  );
  const proceedWithRequestApiBatch = proceedWithRequestProbePlan.required
    ? await executeProceedWithRequestCasesByApi(
        page,
        pendingCaseGroups,
        {
          concurrency: PROCEED_WITH_REQUEST_CONCURRENCY,
          onProgress: async (progress) => {
            await showRunBadge(progress.message, {
              ...progress,
              concurrencyCount: PROCEED_WITH_REQUEST_CONCURRENCY,
              caseNumberCompletedCount: progress.completedCount,
              caseNumberTotalCount: progress.matchedCount || 0,
              progressCompletedCount: progress.completedCount,
              progressTotalCount: progress.matchedCount || 0,
            });
          },
        }
      )
    : {
        executionMode: PROCEED_WITH_REQUEST_EXECUTION_MODE,
        concurrency: PROCEED_WITH_REQUEST_CONCURRENCY,
        matchedCaseNumbers: [],
        unmatchedCaseNumbers: pendingCaseGroups.map((group) => group.caseNumber),
        completedCount: 0,
        failedCount: 0,
        results: [],
        resultByCaseNumber: {},
      };
  const proceedWithRequestApiResults = new Map(
    proceedWithRequestApiBatch.results.map((result) => [result.caseNumber, result])
  );
  const taskCenterRequired = pendingCaseGroups.some(
    (group) => !proceedWithRequestApiResults.has(group.caseNumber)
  );
  const taskCenterLoadTimeoutMs = normalizeTaskCenterLoadTimeoutMs(
    options.taskCenterLoadTimeoutMs
  );
  let selectedTaskTypes = [];
  let taskCenterUrl = page.url();
  if (taskCenterRequired) {
    await showRunBadge("正在打开 Task Center", {
      phase: "open-task-center",
      totalCount: caseEntries.length,
    });
    await openTaskCenter(page, taskCenterLoadTimeoutMs);
    selectedTaskTypes = await configureTaskCenterFilter(page, taskCenterLoadTimeoutMs);
    await showRunBadge("Task Center 已就绪，正在准备搜索 Case", {
      phase: "task-center-ready",
      totalCount: caseEntries.length,
    });
    taskCenterUrl = page.url();
  }

  const searchedCases = [];
  let completedRowCount = 0;
  let failedRowCount = 0;
  let resumedCaseCount = 0;
  let abortRemainingCases = false;
  let runAbortReason = "";
  for (let index = 0; index < caseGroups.length; index += 1) {
    const group = caseGroups[index];
    const caseSignature = createPoDecisionCaseSignature(group, resolvePoDecisionUiValue);
    const completedCheckpoint = checkpointContext.state.completedCases?.[group.caseNumber];
    if (completedCheckpoint?.signature === caseSignature) {
      completedRowCount += group.entries.length;
      resumedCaseCount += 1;
      searchedCases.push({
        caseNumber: group.caseNumber,
        resumedFromCheckpoint: true,
        rowResults: group.entries.map((entry) => ({
          rowIndex: entry.rowIndex,
          po: entry.po,
          decision: entry.decision,
          ok: true,
          resumedFromCheckpoint: true,
        })),
        saveResult: {
          clicked: false,
          skipped: true,
          verified: true,
          reason: "Case was already saved in a previous attempt for the same workbook fingerprint.",
          completedAt: completedCheckpoint.completedAt,
        },
      });
      await showRunBadge(`已从检查点跳过 Case ${group.caseNumber}`, {
        phase: "case-resumed",
        caseNumber: group.caseNumber,
        currentCount: index + 1,
        totalCount: caseGroups.length,
        completedCount: completedRowCount,
        progressCompletedCount: completedRowCount,
        progressTotalCount: caseEntries.length,
      });
      continue;
    }
    const proceedWithRequestApiResult = proceedWithRequestApiResults.get(
      group.caseNumber
    );
    if (proceedWithRequestApiResult) {
      const directCaseResult = buildProceedWithRequestApiCaseResult(
        group,
        proceedWithRequestApiResult
      );
      if (proceedWithRequestApiResult.ok) {
        completedRowCount += group.entries.length;
        await persistPoDecisionCaseCheckpoint(
          checkpointContext,
          group,
          directCaseResult.saveResult
        );
      } else {
        failedRowCount += group.entries.length;
      }
      searchedCases.push(directCaseResult);
      await showRunBadge(
        proceedWithRequestApiResult.ok
          ? `Case ${group.caseNumber} 已通过模拟请求完成`
          : `Case ${group.caseNumber} 模拟请求失败`,
        {
          phase: proceedWithRequestApiResult.ok
            ? "proceed-request-api-case-complete"
            : "proceed-request-api-case-failed",
          caseNumber: group.caseNumber,
          taskType: PROCEED_WITH_REQUEST_TASK_TYPE,
          executionMode: PROCEED_WITH_REQUEST_EXECUTION_MODE,
          concurrencyCount: PROCEED_WITH_REQUEST_CONCURRENCY,
          completedCount: completedRowCount,
          failedCount: failedRowCount,
          totalCount: caseEntries.length,
          progressCompletedCount: completedRowCount + failedRowCount,
          progressTotalCount: caseEntries.length,
          error: proceedWithRequestApiResult.error || "",
        }
      );
      continue;
    }
    await showRunBadge(`正在搜索 Case ${group.caseNumber}`, {
      phase: "case-search",
      caseNumber: group.caseNumber,
      currentCount: index + 1,
      totalCount: caseGroups.length,
      progressCompletedCount: completedRowCount + failedRowCount,
      progressTotalCount: caseEntries.length,
    });
    let searchResult;
    try {
      searchResult = await searchCaseNumber(page, group.caseNumber, {
        maxAttempts: TASK_CENTER_CASE_SEARCH_MAX_ATTEMPTS,
        selectedTaskTypes,
        showRunBadge,
        timeoutMs: taskCenterLoadTimeoutMs,
      });
    } catch (error) {
      if (!isTaskCenterSearchFailure(error)) {
        throw error;
      }
      const orderedEntries = sortCaseGroupEntriesForExecution(group.entries);
      const failedCaseResult = buildTaskCenterSearchFailureCaseResult(
        { ...group, entries: orderedEntries },
        error
      );
      failedRowCount += orderedEntries.length;
      searchedCases.push({
        ...failedCaseResult,
        selectedTaskTypes,
      });
      log("Task Center Case search exhausted its bounded attempts; continuing with the next Case.", {
        caseNumber: group.caseNumber,
        failureCode: error.code,
        attemptCount: error.attemptCount,
        lastSearchError: error.lastSearchError,
        diagnosticPath: error.diagnosticPath,
      });
      await showRunBadge(
        `${failedCaseResult.failureReason} 已记录，继续处理下一个 Case。`,
        {
          phase: "case-search-not-found",
          caseNumber: group.caseNumber,
          failureCode: error.code,
          attempt: error.attemptCount,
          maxAttempts: error.attemptCount,
          completedCount: completedRowCount,
          failedCount: failedRowCount,
          totalCount: caseEntries.length,
          progressCompletedCount: completedRowCount + failedRowCount,
          progressTotalCount: caseEntries.length,
        }
      );
      continue;
    }
    const searchedTaskProfile = resolvePoDecisionTaskProfile(searchResult.taskType);
    if (
      searchedTaskProfile.interactionMode ===
      PO_DECISION_TASK_INTERACTION_MODES.PROCEED_WITH_REQUEST_CONFIRMATION
    ) {
      const error =
        `Case ${group.caseNumber} 已识别为 Proceed with Request，` +
        "但后台任务接口没有返回可安全提交的任务；系统不会打开子页面或回退到弹窗点击。";
      const orderedEntries = sortCaseGroupEntriesForExecution(group.entries);
      failedRowCount += orderedEntries.length;
      searchedCases.push({
        ...searchResult,
        taskType: PROCEED_WITH_REQUEST_TASK_TYPE,
        interactionMode:
          PO_DECISION_TASK_INTERACTION_MODES.PROCEED_WITH_REQUEST_CONFIRMATION,
        executionMode: PROCEED_WITH_REQUEST_EXECUTION_MODE,
        openInApp: {
          opened: false,
          skipped: true,
          reason: error,
        },
        rowResults: orderedEntries.map((entry) => ({
          rowIndex: entry.rowIndex,
          po: entry.po,
          decision: entry.decision,
          taskType: PROCEED_WITH_REQUEST_TASK_TYPE,
          interactionMode:
            PO_DECISION_TASK_INTERACTION_MODES.PROCEED_WITH_REQUEST_CONFIRMATION,
          executionMode: PROCEED_WITH_REQUEST_EXECUTION_MODE,
          ok: false,
          selectionVerified: false,
          skipped: true,
          attemptCount: 0,
          retryCount: 0,
          error,
        })),
        viewportBatchResults: [],
        saveResult: {
          clicked: false,
          skipped: true,
          submitted: false,
          verified: false,
          executionMode: PROCEED_WITH_REQUEST_EXECUTION_MODE,
          error,
        },
      });
      await showRunBadge(error, {
        phase: "proceed-request-api-task-unavailable",
        caseNumber: group.caseNumber,
        failedCount: failedRowCount,
        totalCount: caseEntries.length,
        progressCompletedCount: completedRowCount + failedRowCount,
        progressTotalCount: caseEntries.length,
      });
      continue;
    }
    let openInAppRun = await openInAppFromSearchResults(
      page,
      group.caseNumber,
      options.navigationTimeoutMs,
      searchResult,
      showRunBadge
    );
    await showRunBadge(`Case ${group.caseNumber} 已打开 Open in App`, {
      phase: "open-in-app",
      caseNumber: group.caseNumber,
      taskType: openInAppRun.taskType,
      interactionMode: openInAppRun.taskProfile?.interactionMode,
      currentCount: index + 1,
      totalCount: caseGroups.length,
      progressCompletedCount: completedRowCount,
      progressTotalCount: caseEntries.length,
    });
    const orderedEntries = sortCaseGroupEntriesForExecution(group.entries);
    const rowResults = [];
    const viewportBatchResults = [];
    const detectedTaskProfile = openInAppRun.taskProfile || resolvePoDecisionTaskProfile(
      openInAppRun.taskType || searchResult.taskType
    );
    const taskProfile = resolvePoDecisionTaskActionProfile(
      detectedTaskProfile,
      orderedEntries[0]?.decision
    );
    const handleRequestFeedbackFlow = taskProfile.interactionMode ===
      PO_DECISION_TASK_INTERACTION_MODES.HANDLE_REQUEST_FEEDBACK_PARENT_ROW;
    const provideFeedbackAcceptFlow = taskProfile.interactionMode ===
      PO_DECISION_TASK_INTERACTION_MODES.PROVIDE_FEEDBACK_ACCEPT;
    const provideFeedbackRejectFlow = taskProfile.interactionMode ===
      PO_DECISION_TASK_INTERACTION_MODES.PROVIDE_FEEDBACK_REJECT;
    const provideFeedbackCaseActionFlow = [
      PO_DECISION_TASK_INTERACTION_MODES.PROVIDE_FEEDBACK_CASE_ACTION,
      PO_DECISION_TASK_INTERACTION_MODES.PROVIDE_FEEDBACK_ACCEPT,
      PO_DECISION_TASK_INTERACTION_MODES.PROVIDE_FEEDBACK_REJECT,
    ].includes(taskProfile.interactionMode);
    const proceedWithRequestFlow = taskProfile.interactionMode ===
      PO_DECISION_TASK_INTERACTION_MODES.PROCEED_WITH_REQUEST_CONFIRMATION;
    const caseInputValidation = validateSapBtpCaseEntriesForTaskProfile(
      orderedEntries,
      taskProfile
    );
    let caseInputValidationError = "";
    let provideFeedbackAcceptResult = null;
    let provideFeedbackRejectResult = null;
    let proceedWithRequestResult = null;

    if (!caseInputValidation.ok) {
      caseInputValidationError = caseInputValidation.error;
      const validationDetails = {
        phase: "case-input-invalid",
        caseNumber: group.caseNumber,
        taskType: taskProfile.taskType,
        interactionMode: taskProfile.interactionMode,
        missingRows: caseInputValidation.missingRows,
        progressCompletedCount: completedRowCount,
        progressTotalCount: caseEntries.length,
      };
      rowResults.push(...orderedEntries.map((entry) => ({
        rowIndex: entry.rowIndex,
        po: entry.po,
        decision: entry.decision,
        taskType: taskProfile.taskType,
        interactionMode: taskProfile.interactionMode,
        targetColumn: taskProfile.columnRole,
        ok: false,
        selectionVerified: false,
        skipped: true,
        attemptCount: 0,
        retryCount: 0,
        error: caseInputValidationError,
      })));
      failedRowCount += orderedEntries.length;
      await showRunBadge(
        `Case ${group.caseNumber} 的 Excel 字段不完整，已跳过并继续下一个 Case`,
        validationDetails
      );
      await showAutomationBadge(openInAppRun.appPage, {
        title: "SAP BTP PO Decision 自动化",
        message: `Case ${group.caseNumber} 的 Excel 字段不完整，已跳过`,
        details: validationDetails,
      }).catch(() => {});
    } else if (provideFeedbackAcceptFlow) {
      provideFeedbackAcceptResult = await processProvideFeedbackAcceptCase(
        page,
        openInAppRun,
        group.caseNumber,
        orderedEntries,
        options.navigationTimeoutMs,
        {
          showRunBadge,
          showAutomationBadge,
          ensureOpenInAppRunActive,
          onLog: log,
          artifactsDir,
          maxAttempts: PO_DECISION_VIEWPORT_MAX_ATTEMPTS,
          completedRowCount,
          totalRowCount: caseEntries.length,
        }
      );
      openInAppRun = provideFeedbackAcceptResult.openInAppRun;
      rowResults.push(...provideFeedbackAcceptResult.rowResults);
      completedRowCount += provideFeedbackAcceptResult.completedCount;
      failedRowCount += provideFeedbackAcceptResult.failedCount;
    } else if (provideFeedbackRejectFlow) {
      provideFeedbackRejectResult = await processProvideFeedbackRejectCase(
        page,
        openInAppRun,
        group.caseNumber,
        orderedEntries,
        options.navigationTimeoutMs,
        {
          showRunBadge,
          showAutomationBadge,
          ensureOpenInAppRunActive,
          onLog: log,
          artifactsDir,
          maxAttempts: PO_DECISION_VIEWPORT_MAX_ATTEMPTS,
          completedRowCount,
          totalRowCount: caseEntries.length,
        }
      );
      openInAppRun = provideFeedbackRejectResult.openInAppRun;
      rowResults.push(...provideFeedbackRejectResult.rowResults);
      completedRowCount += provideFeedbackRejectResult.completedCount;
      failedRowCount += provideFeedbackRejectResult.failedCount;
    } else if (proceedWithRequestFlow) {
      caseInputValidationError =
        `Case ${group.caseNumber} 的 Proceed with Request 不允许回退到页面按钮；` +
        "本次未发送任何动作请求。";
      rowResults.push(...orderedEntries.map((entry) => ({
        rowIndex: entry.rowIndex,
        po: entry.po,
        decision: entry.decision,
        taskType: taskProfile.taskType,
        interactionMode: taskProfile.interactionMode,
        executionMode: PROCEED_WITH_REQUEST_EXECUTION_MODE,
        targetColumn: taskProfile.columnRole,
        ok: false,
        selectionVerified: false,
        skipped: true,
        attemptCount: 0,
        retryCount: 0,
        error: caseInputValidationError,
      })));
      failedRowCount += orderedEntries.length;
    } else if (handleRequestFeedbackFlow) {
      const handleRequestResult = await processHandleRequestFeedbackCase(
        page,
        openInAppRun,
        group.caseNumber,
        orderedEntries,
        options.navigationTimeoutMs,
        {
          showRunBadge,
          completedRowCount,
          totalRowCount: caseEntries.length,
        }
      );
      openInAppRun = handleRequestResult.openInAppRun;
      rowResults.push(...handleRequestResult.rowResults);
      viewportBatchResults.push(...handleRequestResult.viewportBatchResults);
      completedRowCount += handleRequestResult.completedCount;
      failedRowCount += handleRequestResult.failedCount;
      if (!handleRequestResult.complete) {
        runAbortReason = handleRequestResult.abortReason;
        abortRemainingCases = true;
      }
    } else {
      const viewportBatches = createPoDecisionViewportBatches(orderedEntries);
      for (let batchIndex = 0; batchIndex < viewportBatches.length; batchIndex += 1) {
      const batchEntries = viewportBatches[batchIndex];
      const batchState = createPoDecisionViewportBatchState(batchEntries, batchIndex);
      const processedByRowIndex = new Map();
      let viewportPreparation = null;
      let viewportPreparationError = null;

      await showRunBadge(
        `正在一次性展开本屏 ${batchEntries.length} 个 PO（第 ${batchIndex + 1}/${viewportBatches.length} 批）`,
        {
          phase: "viewport-batch-expanding",
          caseNumber: group.caseNumber,
          batchNumber: batchIndex + 1,
          batchCount: viewportBatches.length,
          batchTotalCount: batchEntries.length,
          totalCount: caseEntries.length,
          progressCompletedCount: completedRowCount,
          progressTotalCount: caseEntries.length,
        }
      );
      try {
        const prepared = await preparePoDecisionViewportBatchWithRecovery(
          page,
          openInAppRun,
          group.caseNumber,
          batchEntries,
          batchIndex,
          options.navigationTimeoutMs
        );
        openInAppRun = prepared.openInAppRun;
        viewportPreparation = prepared.preparation;
        await showAutomationBadge(openInAppRun.appPage, {
          title: "SAP BTP PO Decision 自动化",
          message: `本屏 ${batchEntries.length} 个 PO 已一次性展开，正在填写 Decision`,
          details: {
            phase: "viewport-batch-expanded",
            caseNumber: group.caseNumber,
            batchNumber: batchIndex + 1,
            batchCount: viewportBatches.length,
            expandedCount: viewportPreparation.expandedCount,
            batchTotalCount: batchEntries.length,
            progressCompletedCount: completedRowCount,
            progressTotalCount: caseEntries.length,
          },
        });
      } catch (error) {
        viewportPreparationError = error;
        for (const entry of batchEntries) {
          for (
            let attempt = 0;
            attempt < PO_DECISION_VIEWPORT_MAX_ATTEMPTS;
            attempt += 1
          ) {
            markPoDecisionViewportEntryProcessing(batchState, entry);
            recordPoDecisionViewportEntryResult(batchState, entry, {
              selectionVerified: false,
              error: error.message || "The current PO viewport batch could not be expanded.",
            });
          }
        }
        log("PO Decision viewport could not be expanded atomically after retries.", {
          caseNumber: group.caseNumber,
          batchNumber: batchIndex + 1,
          batchCount: viewportBatches.length,
          poCount: batchEntries.length,
          error: error.message || "viewport preparation failed",
        });
      }

      if (!viewportPreparationError) {
        const atomicSelection = await applyPoDecisionViewportBatchAtomically(
          openInAppRun.appPage,
          batchEntries,
          batchIndex
        );
        if (atomicSelection?.attempted) {
          for (const entry of batchEntries) {
            const outcome = (atomicSelection.outcomes || []).find((item) => {
              return Number(item.rowIndex) === Number(entry.rowIndex) &&
                normalizePoValue(item.po) === normalizePoValue(entry.po);
            });
            if (!outcome) continue;
            markPoDecisionViewportEntryProcessing(batchState, entry);
            const stateEntry = recordPoDecisionViewportEntryResult(batchState, entry, {
              selectedDecision: outcome.selectedDecision,
              availableOptions: ["Accept", "Reject"],
              selectionVerified: outcome.selectionVerified,
              verificationMode: outcome.verificationMode,
              error: outcome.error,
            });
            if (stateEntry.selectionVerified) {
              processedByRowIndex.set(Number(entry.rowIndex), {
                openInAppRun,
                recoveredVia: null,
                poDecision: {
                  po: entry.po,
                  decisionRequested: entry.decision,
                  decisionSelected: outcome.selectedDecision,
                  selectionVerified: true,
                  verificationMode: outcome.verificationMode,
                  availableOptions: ["Accept", "Reject"],
                  editorColumn: "Decision",
                  rowLevel: "2",
                  parentExpanded: true,
                  parentRetainedForViewportBatch: true,
                  atomicViewportSelection: true,
                  bindingContextPath: outcome.contextPath,
                  bindingProperty: outcome.decisionKey,
                },
              });
            }
          }

          const atomicSummary = summarizePoDecisionViewportBatch(batchState);
          await showAutomationBadge(openInAppRun.appPage, {
            title: "SAP BTP PO Decision 自动化",
            message: atomicSelection.complete
              ? `本屏 ${atomicSummary.verifiedCount} 个 PO 已一次性修改并回读`
              : `本屏一次性修改未全部通过，将只重试失败项`,
            details: {
              phase: atomicSelection.complete
                ? "viewport-batch-atomic-verified"
                : "viewport-batch-atomic-retry",
              caseNumber: group.caseNumber,
              batchNumber: batchIndex + 1,
              batchCount: viewportBatches.length,
              verifiedCount: atomicSummary.verifiedCount,
              failedCount: atomicSummary.failedCount,
              batchTotalCount: batchEntries.length,
              progressCompletedCount: completedRowCount + atomicSummary.verifiedCount,
              progressTotalCount: caseEntries.length,
            },
          });
        } else {
          log("PO Decision viewport UI5 ComboBox batch task was unavailable; using exact DOM fallback.", {
            caseNumber: group.caseNumber,
            batchNumber: batchIndex + 1,
            batchCount: viewportBatches.length,
            missingPos: atomicSelection?.missingPos || [],
            error: atomicSelection?.error || "",
          });
        }

        for (
          let batchAttempt = 1;
          batchAttempt <= PO_DECISION_VIEWPORT_MAX_ATTEMPTS;
          batchAttempt += 1
          ) {
            const attemptEntries = listPoDecisionViewportRetryEntries(
            batchState,
            batchEntries,
            PO_DECISION_VIEWPORT_MAX_ATTEMPTS
          );
          if (attemptEntries.length === 0) {
            break;
          }

          for (let entryOffset = 0; entryOffset < attemptEntries.length; entryOffset += 1) {
            const entry = attemptEntries[entryOffset];
            const stateEntry = markPoDecisionViewportEntryProcessing(batchState, entry);
            const beforeEntrySummary = summarizePoDecisionViewportBatch(batchState);
            const badgeDetails = {
              phase: batchAttempt > 1 ? "po-retry" : "po-processing",
              caseNumber: group.caseNumber,
              po: entry.po,
              decision: entry.decision,
              batchNumber: batchIndex + 1,
              batchCount: viewportBatches.length,
              batchAttempt,
              maxBatchAttempts: PO_DECISION_VIEWPORT_MAX_ATTEMPTS,
              batchVerifiedCount: beforeEntrySummary.verifiedCount,
              batchTotalCount: batchEntries.length,
              currentCount:
                completedRowCount +
                failedRowCount +
                beforeEntrySummary.verifiedCount +
                1,
              totalCount: caseEntries.length,
              progressCompletedCount: completedRowCount + beforeEntrySummary.verifiedCount,
              progressTotalCount: caseEntries.length,
            };
            const badgeMessage = batchAttempt > 1
              ? `正在自动重试 Case ${group.caseNumber} / PO ${entry.po}（第 ${batchAttempt}/${PO_DECISION_VIEWPORT_MAX_ATTEMPTS} 次）`
              : `正在处理 Case ${group.caseNumber} / PO ${entry.po}（本屏第 ${batchIndex + 1}/${viewportBatches.length} 批）`;

            await showRunBadge(badgeMessage, badgeDetails);
            await showAutomationBadge(openInAppRun.appPage, {
              title: "SAP BTP PO Decision 自动化",
              message: badgeMessage,
              details: badgeDetails,
            });

            try {
              const processed = await processPoEntryWithRecovery(
                page,
                openInAppRun,
                group.caseNumber,
                entry,
                options.navigationTimeoutMs,
                {
                  maxAttempts: 1,
                  restartAtTop:
                    batchIndex === 0 &&
                    batchAttempt === 1 &&
                    entryOffset === 0,
                  collapseParentAfterSelection: false,
                }
              );
              openInAppRun = processed.openInAppRun;
              const verifiedEntry = recordPoDecisionViewportEntryResult(batchState, entry, {
                selectedDecision: processed.poDecision.decisionSelected,
                availableOptions: processed.poDecision.availableOptions,
                selectionVerified: processed.poDecision.selectionVerified,
                verificationMode: processed.poDecision.verificationMode,
              });
              if (!verifiedEntry.selectionVerified) {
                throw new Error(verifiedEntry.error || `Decision did not echo for PO ${entry.po}.`);
              }
              processedByRowIndex.set(Number(entry.rowIndex), processed);
              const verifiedSummary = summarizePoDecisionViewportBatch(batchState);

              await showAutomationBadge(openInAppRun.appPage, {
                title: "SAP BTP PO Decision 自动化",
                message: `PO ${entry.po} 已选择并回显 ${verifiedEntry.selectedDecision}`,
                details: {
                  ...badgeDetails,
                  phase: "po-verified",
                  selectedDecision: verifiedEntry.selectedDecision,
                  selectionVerified: true,
                  batchVerifiedCount: verifiedSummary.verifiedCount,
                  currentCount: completedRowCount + verifiedSummary.verifiedCount,
                  progressCompletedCount: completedRowCount + verifiedSummary.verifiedCount,
                  progressTotalCount: caseEntries.length,
                },
              });
            } catch (error) {
              const failedEntry = recordPoDecisionViewportEntryResult(batchState, entry, {
                selectionVerified: false,
                error: error.message || "PO processing failed.",
              });
              const retryScheduled =
                failedEntry.attempts < PO_DECISION_VIEWPORT_MAX_ATTEMPTS;
              log("PO Decision viewport item attempt failed.", {
                caseNumber: group.caseNumber,
                po: entry.po,
                decision: entry.decision,
                batchNumber: batchIndex + 1,
                attempt: failedEntry.attempts,
                maxAttempts: PO_DECISION_VIEWPORT_MAX_ATTEMPTS,
                retryScheduled,
                error: failedEntry.error,
              });
              await showAutomationBadge(openInAppRun.appPage, {
                title: "SAP BTP PO Decision 自动化",
                message: retryScheduled
                  ? `PO ${entry.po} 本次失败，将自动重试`
                  : `PO ${entry.po} 已达到重试上限`,
                details: {
                  ...badgeDetails,
                  phase: retryScheduled ? "po-retry-scheduled" : "po-retry-exhausted",
                  attempt: failedEntry.attempts,
                  retryScheduled,
                  error: failedEntry.error,
                },
              }).catch(() => {});
            }
          }

          const attemptSummary = summarizePoDecisionViewportBatch(batchState);
          await showRunBadge(
            `Case ${group.caseNumber} 本屏批次 ${batchIndex + 1}/${viewportBatches.length}：` +
              `${attemptSummary.verifiedCount}/${attemptSummary.totalCount} 已确认`,
            {
              phase: attemptSummary.complete ? "viewport-batch-complete" : "viewport-batch-retry",
              caseNumber: group.caseNumber,
              batchNumber: batchIndex + 1,
              batchCount: viewportBatches.length,
              batchAttempt,
              ...attemptSummary,
              progressCompletedCount: completedRowCount + attemptSummary.verifiedCount,
              progressTotalCount: caseEntries.length,
            }
          );
          if (isPoDecisionViewportBatchComplete(batchState)) {
            break;
          }
        }
      }

      const collapseResult = await collapsePoDecisionViewportBatch(
        openInAppRun.appPage,
        batchEntries,
        Math.min(options.navigationTimeoutMs, 15000)
      ).catch((error) => ({
        collapsed: false,
        error: error.message || "viewport collapse failed",
      }));

      const selectionSummary = summarizePoDecisionViewportBatch(batchState);
      const expansionVerified = viewportPreparation?.expansionVerified === true;
      const batchSummary = {
        ...selectionSummary,
        selectionComplete: selectionSummary.complete,
        expansionVerified,
        complete: selectionSummary.complete && expansionVerified,
      };
      viewportBatchResults.push({
        ...batchSummary,
        status: batchSummary.complete ? "complete" : "retry-exhausted",
        preparation: viewportPreparation,
        preparationError: viewportPreparationError?.message || "",
        collapseResult,
        entries: batchState.entries.map((entry) => ({ ...entry })),
      });

      for (const entry of batchEntries) {
        const stateEntry = batchState.entries.find((item) => {
          return item.rowIndex === Number(entry.rowIndex);
        });
        const processed = processedByRowIndex.get(Number(entry.rowIndex));
        if (stateEntry?.selectionVerified && processed) {
          rowResults.push({
            rowIndex: entry.rowIndex,
            po: entry.po,
            decision: entry.decision,
            ok: true,
            selectionVerified: true,
            selectedDecision: stateEntry.selectedDecision,
            verificationMode: stateEntry.verificationMode,
            attemptCount: stateEntry.attempts,
            retryCount: Math.max(0, stateEntry.attempts - 1),
            poDecision: processed.poDecision,
            recoveredVia: processed.recoveredVia,
          });
          completedRowCount += 1;
        } else {
          rowResults.push({
            rowIndex: entry.rowIndex,
            po: entry.po,
            decision: entry.decision,
            ok: false,
            selectionVerified: false,
            attemptCount: stateEntry?.attempts || 0,
            retryCount: Math.max(0, (stateEntry?.attempts || 0) - 1),
            error:
              `${stateEntry?.error || "Decision was not verified."} ` +
              `Automatic retry limit: ${PO_DECISION_VIEWPORT_MAX_ATTEMPTS} attempts.`,
          });
          failedRowCount += 1;
        }
      }

      if (!batchSummary.complete) {
        const failedPos = batchState.entries
          .filter((entry) => !entry.selectionVerified)
          .map((entry) => entry.po);
        runAbortReason =
          `Case ${group.caseNumber} viewport batch ${batchIndex + 1}/${viewportBatches.length} ` +
          `did not complete after ${PO_DECISION_VIEWPORT_MAX_ATTEMPTS} automatic attempts. ` +
          `Failed POs: ${failedPos.join(", ") || "unknown"}.`;
        abortRemainingCases = true;
        log("PO Decision viewport batch exhausted automatic retries; aborting remaining work.", {
          caseNumber: group.caseNumber,
          batchNumber: batchIndex + 1,
          batchCount: viewportBatches.length,
          failedPos,
          error: runAbortReason,
        });
        const unprocessedCaseEntries = viewportBatches
          .slice(batchIndex + 1)
          .flat();
        for (const entry of unprocessedCaseEntries) {
          rowResults.push({
            rowIndex: entry.rowIndex,
            po: entry.po,
            decision: entry.decision,
            ok: false,
            selectionVerified: false,
            skipped: true,
            attemptCount: 0,
            retryCount: 0,
            error: `Not executed because ${runAbortReason}`,
          });
          failedRowCount += 1;
        }
        await showRunBadge(runAbortReason, {
          phase: "viewport-batch-retry-exhausted",
          caseNumber: group.caseNumber,
          batchNumber: batchIndex + 1,
          batchCount: viewportBatches.length,
          failedPos,
          ...batchSummary,
        });
        break;
      }
      }
    }

    let caseHasFailures = rowResults.some((rowResult) => !rowResult.ok);
    let caseFailureReason = caseHasFailures
      ? caseInputValidationError ||
        runAbortReason ||
        `Case Number ${group.caseNumber} has failed PO rows, so Save was skipped.`
      : "";
    let saveResult = {
      clicked: false,
      skipped: true,
      reason: caseHasFailures
        ? caseFailureReason
        : "No PO rows were processed for this Case Number.",
    };
    let preSaveReadback = {
      phase: "pre-save",
      caseNumber: group.caseNumber,
      complete: false,
      skipped: true,
      reason: caseHasFailures ? caseFailureReason : "Not started.",
      entries: [],
    };
    const preSaveRepairRounds = [];

    if (proceedWithRequestFlow && !caseHasFailures && proceedWithRequestResult?.complete) {
      try {
        preSaveReadback = {
          phase: "case-action-confirmed",
          caseNumber: group.caseNumber,
          complete: true,
          skipped: true,
          reason: "Proceed with Request finished after the final OK dialog was dismissed.",
          entries: rowResults.map((rowResult) => ({
            rowIndex: rowResult.rowIndex,
            po: rowResult.po,
            verified: rowResult.ok === true,
            interactionMode: taskProfile.interactionMode,
            actualUiValue: rowResult.selectedUiValue,
          })),
        };
        saveResult = {
          ...proceedWithRequestResult.completionResult,
          clicked: true,
          skipped: false,
          verified: true,
          preSaveReadbackVerified: true,
        };
        await persistPoDecisionCaseCheckpoint(checkpointContext, group, saveResult);
        await showRunBadge(
          index < caseGroups.length - 1
            ? `Case ${group.caseNumber} 已完成 Proceed with Request，正在进入下一个 Case`
            : `Case ${group.caseNumber} 已完成 Proceed with Request`,
          {
            phase: "case-complete",
            caseNumber: group.caseNumber,
            taskType: taskProfile.taskType,
            interactionMode: taskProfile.interactionMode,
            caseCompletedCount: rowResults.length,
            caseTotalCount: rowResults.length,
            caseNumberCompletedCount: index + 1,
            caseNumberTotalCount: caseGroups.length,
            completedCount: completedRowCount,
            failedCount: failedRowCount,
            totalCount: caseEntries.length,
            progressCompletedCount: completedRowCount,
            progressTotalCount: caseEntries.length,
          }
        );
        await showAutomationBadge(openInAppRun.appPage, {
          title: "SAP BTP PO Decision 自动化",
          message: `Case ${group.caseNumber} 已完成 Proceed with Request`,
          details: {
            phase: "case-complete",
            caseNumber: group.caseNumber,
            taskType: taskProfile.taskType,
            interactionMode: taskProfile.interactionMode,
            completedCount: completedRowCount,
            failedCount: failedRowCount,
            totalCount: caseEntries.length,
          },
        }).catch(() => {});
      } catch (error) {
        caseHasFailures = true;
        caseFailureReason = error.message ||
          `Case ${group.caseNumber} Proceed with Request checkpoint failed.`;
        saveResult = {
          ...saveResult,
          clicked: true,
          verified: false,
          error: caseFailureReason,
        };
      }
    }

    if (
      provideFeedbackAcceptFlow &&
      !caseHasFailures &&
      provideFeedbackAcceptResult?.complete
    ) {
      const finalization = await finalizeProvideFeedbackAcceptCase(
        {
          openInAppRun,
          group,
          rowResults,
          workflowResult: provideFeedbackAcceptResult,
          taskProfile,
          progress: {
            caseNumberCompletedCount: index + 1,
            caseNumberTotalCount: caseGroups.length,
            completedCount: completedRowCount,
            failedCount: failedRowCount,
            totalCount: caseEntries.length,
          },
        },
        {
          showRunBadge,
          showAutomationBadge,
          persistCheckpoint: (result) => {
            return persistPoDecisionCaseCheckpoint(checkpointContext, group, result);
          },
          closeOpenInAppRun,
        }
      );
      preSaveReadback = finalization.preSaveReadback;
      saveResult = finalization.saveResult;
      if (!finalization.ok) {
        caseHasFailures = true;
        caseFailureReason = finalization.error;
      }
    }

    if (
      provideFeedbackRejectFlow &&
      !caseHasFailures &&
      provideFeedbackRejectResult?.complete
    ) {
      const finalization = await finalizeProvideFeedbackRejectCase(
        {
          openInAppRun,
          group,
          rowResults,
          workflowResult: provideFeedbackRejectResult,
          taskProfile,
          progress: {
            caseNumberCompletedCount: index + 1,
            caseNumberTotalCount: caseGroups.length,
            completedCount: completedRowCount,
            failedCount: failedRowCount,
            totalCount: caseEntries.length,
          },
        },
        {
          showRunBadge,
          showAutomationBadge,
          persistCheckpoint: (result) => {
            return persistPoDecisionCaseCheckpoint(checkpointContext, group, result);
          },
          closeOpenInAppRun,
        }
      );
      preSaveReadback = finalization.preSaveReadback;
      saveResult = finalization.saveResult;
      if (!finalization.ok) {
        caseHasFailures = true;
        caseFailureReason = finalization.error;
      }
    }

    if (
      !proceedWithRequestFlow &&
      !provideFeedbackCaseActionFlow &&
      !caseHasFailures &&
      rowResults.length > 0
    ) {
      try {
        for (
          let verificationRound = 1;
          verificationRound <= PO_DECISION_VIEWPORT_MAX_ATTEMPTS;
          verificationRound += 1
        ) {
          preSaveReadback = handleRequestFeedbackFlow
            ? await verifyHandleRequestFeedbackCaseInBrowser(
                openInAppRun.appPage,
                group.caseNumber,
                orderedEntries,
                options.navigationTimeoutMs,
                "pre-save",
                showRunBadge,
                taskProfile
              )
            : await verifyPoDecisionCaseInBrowser(
                openInAppRun.appPage,
                group.caseNumber,
                orderedEntries,
                options.navigationTimeoutMs,
                "pre-save",
                showRunBadge
              );
          preSaveReadback.verificationRound = verificationRound;
          applyPoDecisionReadbackToRows(rowResults, preSaveReadback, "preSave");
          if (preSaveReadback.complete) break;
          if (verificationRound < PO_DECISION_VIEWPORT_MAX_ATTEMPTS) {
            const repair = handleRequestFeedbackFlow
              ? await repairHandleRequestFeedbackReadbackFailures(
                  openInAppRun.appPage,
                  group.caseNumber,
                  orderedEntries,
                  preSaveReadback,
                  options.navigationTimeoutMs,
                  "pre-save",
                  verificationRound,
                  showRunBadge,
                  taskProfile
                )
              : await repairPoDecisionReadbackFailures(
                  openInAppRun.appPage,
                  group.caseNumber,
                  orderedEntries,
                  preSaveReadback,
                  options.navigationTimeoutMs,
                  "pre-save",
                  verificationRound,
                  showRunBadge
                );
            preSaveRepairRounds.push(repair);
            applyPoDecisionRepairToRows(rowResults, repair, "preSave");
          }
        }
        preSaveReadback.repairRounds = preSaveRepairRounds;
        if (!preSaveReadback.complete) {
          throw new Error(
            `Case ${group.caseNumber} failed the pre-save browser DOM readback. ` +
            `Verified ${preSaveReadback.verifiedCount}/${preSaveReadback.totalCount}; ` +
            `failed POs: ${preSaveReadback.failedPos.join(", ") || "unknown"}.`
          );
        }
      } catch (error) {
        caseHasFailures = true;
        caseFailureReason = error.message ||
          `Case ${group.caseNumber} pre-save browser DOM readback failed.`;
        saveResult = {
          clicked: false,
          skipped: true,
          verified: false,
          reason: caseFailureReason,
        };
      }
    }

    if (
      !proceedWithRequestFlow &&
      !provideFeedbackCaseActionFlow &&
      !caseHasFailures &&
      rowResults.length > 0
    ) {
      await showAutomationBadge(openInAppRun.appPage, {
        title: "SAP BTP PO Decision 自动化",
        message: `Case ${group.caseNumber} 保存前已全部回读一致，正在 Save`,
        details: {
          phase: "save",
          caseNumber: group.caseNumber,
          preSaveReadbackVerified: true,
          completedCount: completedRowCount,
          failedCount: failedRowCount,
          totalCount: caseEntries.length,
        },
      });
      try {
        const verifiedSave = await saveOpenInAppChanges(
          openInAppRun.appPage,
          options.navigationTimeoutMs
        );
        if (!verifiedSave.verified) {
          throw new Error(`Case ${group.caseNumber} Save did not reach a verified state.`);
        }
        saveResult = {
          ...verifiedSave,
          saveAttemptCount: 1,
          preSaveReadbackVerified: true,
        };
        await persistPoDecisionCaseCheckpoint(checkpointContext, group, saveResult);
        log("PO Decision Case completed after pre-save DOM verification and verified Save.", {
          caseNumber: group.caseNumber,
          poCount: rowResults.length,
          saveVerificationMode: saveResult.verificationMode,
          nextCasePending: index < caseGroups.length - 1,
        });
      } catch (error) {
        caseHasFailures = true;
        caseFailureReason = error.message || `Case ${group.caseNumber} Save failed.`;
        saveResult = {
          ...saveResult,
          clicked: saveResult.clicked === true,
          verified: saveResult.verified === true,
          preSaveReadbackVerified: preSaveReadback.complete === true,
          error: caseFailureReason,
        };
      }
      if (!caseHasFailures) {
        await showAutomationBadge(openInAppRun.appPage, {
        title: "SAP BTP PO Decision 自动化",
        message: index < caseGroups.length - 1
          ? `Case ${group.caseNumber} 已 Save，${rowResults.length}/${rowResults.length} 个 PO 已完成，正在进入下一个 Case`
          : `Case ${group.caseNumber} 已 Save，${rowResults.length}/${rowResults.length} 个 PO 已完成`,
        details: {
          phase: "case-complete",
          caseNumber: group.caseNumber,
          preSaveReadbackVerified: true,
          saveVerified: true,
          caseCompletedCount: rowResults.length,
          caseTotalCount: rowResults.length,
          caseNumberCompletedCount: index + 1,
          caseNumberTotalCount: caseGroups.length,
          completedCount: completedRowCount,
          failedCount: failedRowCount,
          totalCount: caseEntries.length,
        },
        });
      }
    }

    if (caseHasFailures) {
      const uncommittedRows = rowResults.filter((rowResult) => rowResult.ok);
      for (const rowResult of uncommittedRows) {
        rowResult.selectionVerified = true;
        rowResult.ok = false;
        rowResult.error = caseFailureReason ||
          `Case Number ${group.caseNumber} was not saved because another PO row failed.`;
      }
      completedRowCount -= uncommittedRows.length;
      failedRowCount += uncommittedRows.length;
      log("Case was not durably saved; all rows in the Case are marked failed.", {
        caseNumber: group.caseNumber,
        error: caseFailureReason,
        affectedRowCount: rowResults.length,
      });
    }

    searchedCases.push({
      ...searchResult,
      taskType: taskProfile.taskType,
      interactionMode: taskProfile.interactionMode,
      openInApp: openInAppRun.summary,
      rowResults,
      viewportBatchResults,
      preSaveReadback,
      saveResult,
    });

    if (abortRemainingCases) {
      for (let remainingIndex = index + 1; remainingIndex < caseGroups.length; remainingIndex += 1) {
        const remainingGroup = caseGroups[remainingIndex];
        const remainingCheckpoint = checkpointContext.state.completedCases?.[
          remainingGroup.caseNumber
        ];
        const remainingSignature = createPoDecisionCaseSignature(
          remainingGroup,
          resolvePoDecisionUiValue
        );
        if (remainingCheckpoint?.signature === remainingSignature) {
          completedRowCount += remainingGroup.entries.length;
          resumedCaseCount += 1;
          searchedCases.push({
            caseNumber: remainingGroup.caseNumber,
            resumedFromCheckpoint: true,
            rowResults: remainingGroup.entries.map((entry) => ({
              rowIndex: entry.rowIndex,
              po: entry.po,
              decision: entry.decision,
              ok: true,
              resumedFromCheckpoint: true,
            })),
            saveResult: {
              clicked: false,
              skipped: true,
              verified: true,
              reason:
                "Case was already completed for the same workbook fingerprint.",
              completedAt: remainingCheckpoint.completedAt,
            },
          });
          continue;
        }
        const remainingApiResult = proceedWithRequestApiResults.get(
          remainingGroup.caseNumber
        );
        if (remainingApiResult) {
          const directCaseResult = buildProceedWithRequestApiCaseResult(
            remainingGroup,
            remainingApiResult
          );
          if (remainingApiResult.ok) {
            completedRowCount += remainingGroup.entries.length;
            await persistPoDecisionCaseCheckpoint(
              checkpointContext,
              remainingGroup,
              directCaseResult.saveResult
            );
          } else {
            failedRowCount += remainingGroup.entries.length;
          }
          searchedCases.push(directCaseResult);
          continue;
        }
        const remainingEntries = sortCaseGroupEntriesForExecution(remainingGroup.entries);
        failedRowCount += remainingEntries.length;
        searchedCases.push({
          caseNumber: remainingGroup.caseNumber,
          skippedDueToBatchFailure: true,
          rowResults: remainingEntries.map((entry) => ({
            rowIndex: entry.rowIndex,
            po: entry.po,
            decision: entry.decision,
            ok: false,
            selectionVerified: false,
            skipped: true,
            attemptCount: 0,
            retryCount: 0,
            error: `Not executed because ${runAbortReason}`,
          })),
          viewportBatchResults: [],
          saveResult: {
            clicked: false,
            skipped: true,
            reason: runAbortReason,
          },
        });
      }
      break;
    }

    const hasRemainingTaskCenterCase = caseGroups
      .slice(index + 1)
      .some((remainingGroup) => {
        const remainingSignature = createPoDecisionCaseSignature(
          remainingGroup,
          resolvePoDecisionUiValue
        );
        const completedCheckpoint = checkpointContext.state.completedCases?.[
          remainingGroup.caseNumber
        ];
        return completedCheckpoint?.signature !== remainingSignature &&
          !proceedWithRequestApiResults.has(remainingGroup.caseNumber);
      });
    if (hasRemainingTaskCenterCase) {
      await restoreTaskCenterAfterOpen(page, openInAppRun, taskCenterUrl, taskCenterLoadTimeoutMs);
    }
  }

  const batchStatus = failedRowCount === 0
    ? "success"
    : completedRowCount > 0
      ? "partial"
      : "failed";
  await showRunBadge("Task Center PO 处理已完成", {
    phase: batchStatus === "success" ? "complete" : batchStatus,
    completedCount: completedRowCount,
    failedCount: failedRowCount,
    currentCount: completedRowCount + failedRowCount,
    totalCount: caseEntries.length,
  });
  if (failedRowCount === 0) {
    await clearPoDecisionBatchCheckpoint(checkpointContext);
  }

  return {
    taskCenterOpened: taskCenterRequired,
    selectedTaskTypes,
    searchedCaseCount: caseEntries.length,
    searchedCaseGroupCount: caseGroups.length,
    completedRowCount,
    failedRowCount,
    resumedCaseCount,
    checkpointPath: checkpointContext.filePath,
    checkpointRetained: failedRowCount > 0,
    batchStatus,
    aborted: abortRemainingCases,
    abortReason: runAbortReason,
    searchedCases,
    finalTaskCenterUrl: page.url(),
  };
}

async function loadPoDecisionBatchCheckpoint(caseEntries) {
  const fingerprint = createPoDecisionBatchFingerprint(caseEntries, resolvePoDecisionUiValue);
  const filePath = path.join(
    artifactsDir,
    `sap-btp-po-decisions-checkpoint-${fingerprint.slice(0, 20)}.json`
  );
  const loaded = await readJsonIfExists(filePath, null).catch(() => null);
  const valid = isPoDecisionCheckpointStateValid(loaded, fingerprint);
  const state = valid
    ? loaded
    : createPoDecisionCheckpointState(caseEntries, resolvePoDecisionUiValue);
  return { filePath, fingerprint, state, resumed: Boolean(valid) };
}

async function persistPoDecisionCaseCheckpoint(context, group, saveResult) {
  markPoDecisionCaseCheckpointComplete(
    context.state,
    group,
    saveResult.verificationMode,
    resolvePoDecisionUiValue
  );
  await mkdir(path.dirname(context.filePath), { recursive: true });
  const temporaryPath = `${context.filePath}.tmp-${process.pid}`;
  await writeFile(temporaryPath, JSON.stringify(context.state, null, 2), "utf8");
  await rename(temporaryPath, context.filePath);
  log("Persisted PO decision Case checkpoint.", {
    caseNumber: group.caseNumber,
    completedCaseCount: Object.keys(context.state.completedCases).length,
    checkpointPath: context.filePath,
  });
}

function buildProceedWithRequestApiCaseResult(group, apiResult) {
  const entries = sortCaseGroupEntriesForExecution(group.entries);
  const ok = apiResult?.ok === true;
  const error = String(apiResult?.error || "");
  return {
    caseNumber: group.caseNumber,
    found: true,
    source: "task-center-api",
    taskType: PROCEED_WITH_REQUEST_TASK_TYPE,
    interactionMode:
      PO_DECISION_TASK_INTERACTION_MODES.PROCEED_WITH_REQUEST_CONFIRMATION,
    executionMode: PROCEED_WITH_REQUEST_EXECUTION_MODE,
    taskId: apiResult?.taskId || "",
    requestId: apiResult?.requestId || "",
    openInApp: {
      opened: false,
      skipped: true,
      reason: "Proceed with Request was submitted directly through the SAP OData action.",
    },
    rowResults: entries.map((entry) => ({
      rowIndex: entry.rowIndex,
      po: entry.po,
      decision: entry.decision,
      taskType: PROCEED_WITH_REQUEST_TASK_TYPE,
      interactionMode:
        PO_DECISION_TASK_INTERACTION_MODES.PROCEED_WITH_REQUEST_CONFIRMATION,
      executionMode: PROCEED_WITH_REQUEST_EXECUTION_MODE,
      targetColumn: "Case Action",
      ok,
      selectionVerified: ok,
      skipped: false,
      attemptCount: apiResult?.attemptCount || 0,
      retryCount: apiResult?.retryCount || 0,
      error,
    })),
    viewportBatchResults: [],
    preSaveReadback: {
      phase: "proceed-request-api-verification",
      caseNumber: group.caseNumber,
      complete: ok,
      skipped: true,
      reason: ok
        ? "The workflow task status changed after the OData action."
        : error,
      entries: [],
    },
    saveResult: {
      clicked: false,
      skipped: false,
      submitted: apiResult?.accepted === true,
      verified: ok,
      verificationMode: apiResult?.verificationMode ||
        "proceed-with-request-odata-action",
      executionMode: PROCEED_WITH_REQUEST_EXECUTION_MODE,
      httpStatus: apiResult?.httpStatus || 0,
      finalTaskStatus: apiResult?.finalTaskStatus || "",
      error,
    },
    apiResult,
  };
}

async function clearPoDecisionBatchCheckpoint(context) {
  await unlink(context.filePath).catch((error) => {
    if (error?.code !== "ENOENT") {
      throw error;
    }
  });
}

async function openTaskCenter(page, timeoutMs) {
  if (page.url().includes("taskcenter-display")) {
    await waitForTaskCenterReady(page, timeoutMs);
    return;
  }

  const launchResult = await openTaskCenterFromLaunchpad(page);
  log("Task Center launchpad navigation completed.", launchResult);

  await waitFor(async () => {
    return page.url().includes("taskcenter-display") || await anyVisible(page, [
      "#application-taskcenter-display-component---worklist--taskDefinitionFilter-arrow",
      "#application-taskcenter-display-component---inboxTable--searchField-I",
      "[id$='taskDefinitionFilter-arrow']",
      "[id$='searchField-I']",
    ]);
  }, timeoutMs, 200);
  await waitForTaskCenterReady(page, timeoutMs);
}

async function configureTaskCenterFilter(page, timeoutMs) {
  const searchInputSelectors = [
    "#application-taskcenter-display-component---inboxTable--searchField-I",
    "[id$='searchField-I']",
    "[id*='inboxTable--searchField-I']",
    "input[type='search'][placeholder*='Task Title']",
    "input[type='search'][aria-label*='Task Title']",
    "input[placeholder*='Task Title']",
    "input[aria-label*='Task Title']",
  ];
  const goButtonSelectors = [
    "#application-taskcenter-display-component---worklist--filterBar-btnGo",
    "[id$='filterBar-btnGo']",
    "button:has-text(\"Go\")",
  ];

  try {
    await waitForTaskCenterControls(
      page,
      [...TASK_TYPE_FILTER_ARROW_SELECTORS, ...TASK_TYPE_FILTER_FIELD_SELECTORS],
      timeoutMs
    );
  } catch (error) {
    const debugInfo = await collectTaskCenterDebug(page);
    error.message = `${error.message}. Debug: ${JSON.stringify(debugInfo)}`;
    throw error;
  }

  if (await anyVisible(page, TASK_TYPE_FILTER_ARROW_SELECTORS)) {
    await clickFirstVisible(page, TASK_TYPE_FILTER_ARROW_SELECTORS);
  } else if (await anyVisible(page, TASK_TYPE_FILTER_FIELD_SELECTORS)) {
    const filterFieldTarget = await firstVisibleTarget(page, TASK_TYPE_FILTER_FIELD_SELECTORS);
    await resolveMatchLocator(filterFieldTarget).click();
    await page.keyboard.press("Alt+ArrowDown").catch(() => {});
  } else {
    const debugInfo = await collectTaskCenterDebug(page);
    throw new Error(`Task definition filter field did not become visible. Debug: ${JSON.stringify(debugInfo)}`);
  }

  const selectedTaskTypes = await selectTaskTypeOptions(page, timeoutMs);

  await page.keyboard.press("Escape").catch(() => {});
  if (await anyVisible(page, goButtonSelectors)) {
    await clickFirstVisible(page, goButtonSelectors);
    await pageWait(page, 450);
  }

  const searchInputTarget = await firstVisibleTarget(page, searchInputSelectors);
  if (searchInputTarget) {
    await resolveMatchLocator(searchInputTarget).click();
  }
  await pageWait(page, 250);
  return selectedTaskTypes;
}

async function selectTaskTypeOptions(page, timeoutMs) {
  const popupListSelectors = [
    "#application-taskcenter-display-component---worklist--taskDefinitionFilter-popup-list-listUl",
    "[id$='taskDefinitionFilter-popup-list-listUl']",
    "ul[role='listbox'][aria-multiselectable='true'].sapMListUl",
  ];

  await openTaskTypePopup(page, popupListSelectors, timeoutMs);
  const optionTexts = await collectVisibleTaskTypeOptionTexts(page);
  const selectionPlan = buildPoDecisionTaskTypeSelectionPlan(optionTexts);
  if (!selectionPlan.select.length || !selectionPlan.deselect.length) {
    const debugInfo = await collectTaskTypeDebug(page);
    throw new Error(
      `Task Type options did not include the expected selection set and excluded type ` +
      `${PO_DECISION_EXCLUDED_TASK_TYPE}. Plan: ${JSON.stringify(selectionPlan)}. ` +
      `Debug: ${JSON.stringify(debugInfo)}`
    );
  }

  for (const optionText of selectionPlan.select) {
    await setTaskTypeOptionSelectedByText(page, optionText, true, timeoutMs);
  }
  for (const optionText of selectionPlan.deselect) {
    await setTaskTypeOptionSelectedByText(page, optionText, false, timeoutMs);
  }

  const verification = [];
  for (const optionText of [...selectionPlan.select, ...selectionPlan.deselect]) {
    const expectedSelected = selectionPlan.select.includes(optionText);
    const selected = await isTaskTypeOptionSelectedByText(page, optionText);
    verification.push({ optionText, expectedSelected, selected });
  }
  const mismatches = verification.filter(
    (item) => item.selected !== item.expectedSelected
  );
  if (mismatches.length > 0) {
    const debugInfo = await collectTaskTypeDebug(page);
    throw new Error(
      `Task Type selection verification failed. Mismatches: ${JSON.stringify(mismatches)}. ` +
      `Debug: ${JSON.stringify(debugInfo)}`
    );
  }

  log("Configured Task Type options except the excluded cancellation type.", {
    selectedTaskTypes: selectionPlan.select,
    excludedTaskTypes: selectionPlan.deselect,
    ignoredTaskTypes: selectionPlan.ignored,
  });
  return selectionPlan.select;
}

async function selectPreferredTaskTypeOption(page, optionTexts) {
  for (const optionText of optionTexts) {
    const selected = await ensureTaskTypeOptionSelectedByText(page, optionText).then(() => true).catch(() => false);
    if (selected) {
      return optionText;
    }
  }

  const debugInfo = await collectTaskTypeDebug(page);
  throw new Error(`None of the preferred Task Type options could be selected: ${optionTexts.join(", ")}. Debug: ${JSON.stringify(debugInfo)}`);
}

async function selectLastTaskTypeOptions(page, count) {
  const optionTexts = await collectVisibleTaskTypeOptionTexts(page);
  const fallbackTexts = optionTexts.slice(-count);

  if (fallbackTexts.length < count) {
    const debugInfo = await collectTaskTypeDebug(page);
    throw new Error(
      `Task Type selection verification failed. Mismatches: ${JSON.stringify(mismatches)}. ` +
      `Debug: ${JSON.stringify(debugInfo)}`
    );
  }

  log("Configured Task Type options except the excluded cancellation type.", {
    selectedTaskTypes: selectionPlan.select,
    excludedTaskTypes: selectionPlan.deselect,
  });
  return selectionPlan.select;
}

async function openInAppFromSearchResults(
  page,
  caseNumber,
  timeoutMs,
  searchResult = null,
  showRunBadge = null,
  navigationOptions = {}
) {
  const claimTaskCenter = navigationOptions.claimTaskCenter !== false;
  const claimDetail = navigationOptions.claimDetail !== false;
  const translationSafeMenuOnly = navigationOptions.translationSafeMenuOnly === true;
  const badgeTitle = String(
    navigationOptions.badgeTitle || "SAP BTP PO Decision 自动化"
  );
  const openInAppMenuItemSelectors = [
    "li.sapMMenuItem:has-text(\"Open in App\")",
    "[role='menuitem']:has-text(\"Open in App\")",
    ".sapMMenuItemText:text-is(\"Open in App\")",
    "li.sapMMenuItem:has-text(\"在应用中打开\")",
    "[role='menuitem']:has-text(\"在应用中打开\")",
    ".sapMMenuItemText:text-is(\"在应用中打开\")",
  ];

  if (searchResult?.pageMatchedCaseNumber !== true) {
    throw new Error(
      `Case Number ${caseNumber} was not verified in the Task Center result rows, ` +
      "so Open in App was not attempted."
    );
  }

  await waitForNoBlockingLayer(page, Math.min(timeoutMs, 12000));
  let matchedCaseRow = await findTaskCenterCaseRow(
    page,
    caseNumber,
    searchResult?.selectedTaskTypes
  );
  if (!matchedCaseRow) {
    const elementMapPath = await captureAndPersistTaskCenterCaseActionMap(
      page,
      caseNumber,
      "matched-case-row-disappeared"
    ).catch(() => "");
    throw new Error(
      `Case Number ${caseNumber} disappeared from the Task Center result rows before ` +
      `Open in App could be selected.` +
      `${elementMapPath ? ` Diagnostic element map: ${elementMapPath}.` : ""}`
    );
  }

  const taskType = matchedCaseRow.taskType || String(searchResult?.taskType || "").trim();
  if (!taskType) {
    const elementMapPath = await captureAndPersistTaskCenterCaseActionMap(
      page,
      caseNumber,
      "task-type-not-resolved-before-open-in-app"
    ).catch(() => "");
    throw new Error(
      `Case Number ${caseNumber} was found, but its Task Type was blank immediately ` +
        `before Open in App. The child-page flow was not started.` +
        `${elementMapPath ? ` Diagnostic element map: ${elementMapPath}.` : ""}`
    );
  }
  const taskProfile = resolvePoDecisionTaskProfile(taskType);
  log("Task Center Task Type resolved before Open in App.", {
    caseNumber,
    taskType,
    taskTypeResolvedBeforeOpenInApp: true,
    interactionMode: taskProfile.interactionMode,
    columnRole: taskProfile.columnRole,
    rowLevel: taskProfile.rowLevel,
    requiresParentExpansion: taskProfile.requiresParentExpansion,
  });

  await matchedCaseRow.row.scrollIntoViewIfNeeded().catch(() => {});
  await matchedCaseRow.row.hover().catch(() => {});

  const taskCenterClaimResult = claimTaskCenter
    ? await claimTaskCenterCaseRowIfAvailable(matchedCaseRow)
    : {
        clicked: false,
        skipped: true,
        reason: "Claim is disabled for the independent Proceed with Request UI flow.",
      };
  log("Task Center Case claim step completed.", {
    caseNumber,
    clicked: taskCenterClaimResult.clicked,
    label: taskCenterClaimResult.label || "",
    reason: taskCenterClaimResult.reason || "",
    scope: taskCenterClaimResult.scope || "",
  });
  if (typeof showRunBadge === "function") {
    await showRunBadge(
      taskCenterClaimResult.clicked
        ? `Case ${caseNumber} 已领取，正在打开子页面`
        : `Case ${caseNumber} 已定位，正在打开子页面`,
      {
        phase: taskCenterClaimResult.clicked ? "case-claimed" : "case-action-ready",
        caseNumber,
        taskType,
      }
    );
  }
  if (taskCenterClaimResult.clicked) {
    await pageWait(page, 900);
    await waitForNoBlockingLayer(page, Math.min(timeoutMs, 15000));
  }

  const refreshMatchedCaseRow = async () => {
    const refreshed = await findTaskCenterCaseRow(
      page,
      caseNumber,
      searchResult?.selectedTaskTypes
    );
    if (refreshed) {
      matchedCaseRow = refreshed;
    }
    return refreshed;
  };

  let actionMenuTarget = null;
  for (let attempt = 1; attempt <= 2 && !actionMenuTarget; attempt += 1) {
    await waitFor(async () => {
      const refreshedRow = await refreshMatchedCaseRow();
      if (!refreshedRow) return false;
      await refreshedRow.row.scrollIntoViewIfNeeded().catch(() => {});
      await refreshedRow.row.hover().catch(() => {});
      actionMenuTarget = await findTaskCenterCaseActionControl(refreshedRow, "menu");
      return Boolean(actionMenuTarget);
    }, Math.min(timeoutMs, 15000), 250).catch(() => {});
    if (!actionMenuTarget && attempt < 2) {
      await pageWait(page, 350);
    }
  }

  if (!actionMenuTarget) {
    const debugInfo = await collectOpenInAppMenuDebug(page, caseNumber);
    const elementMapPath = await captureAndPersistTaskCenterCaseActionMap(
      page,
      caseNumber,
      "case-action-menu-not-found"
    ).catch(() => "");
    log("Matched Task Center Case has no dedicated response action menu.", {
      caseNumber,
      debugInfo,
      elementMapPath,
    });
    throw new Error(
      `Case Number ${caseNumber} was found, but its dedicated task action menu was not ` +
      `available after 2 automatic attempts.` +
      `${elementMapPath ? ` Diagnostic element map: ${elementMapPath}.` : ""}`
    );
  }

  const context = page.context();
  const beforeUrl = page.url();
  const beforePages = context.pages().filter((candidate) => !candidate.isClosed());
  let openInAppTarget = null;
  let optionClicked = false;
  let lastMenuClickError = "";
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await waitForNoBlockingLayer(page, Math.min(timeoutMs, 12000));
    const refreshedRow = await refreshMatchedCaseRow();
    if (!refreshedRow) break;
    await refreshedRow.row.scrollIntoViewIfNeeded().catch(() => {});
    await refreshedRow.row.hover().catch(() => {});
    actionMenuTarget = await findTaskCenterCaseActionControl(refreshedRow, "menu");
    if (!actionMenuTarget) {
      lastMenuClickError = "current row menu control was not visible";
      await pageWait(page, 200);
      continue;
    }
    try {
      await actionMenuTarget.locator.click({ timeout: 4000 });
    } catch (error) {
      lastMenuClickError = String(error?.message || error);
      log("Task Center row menu changed before it could be opened; retrying with the current row.", {
        caseNumber,
        attempt,
        error: lastMenuClickError,
      });
      await pageWait(page, 200);
      continue;
    }
    await waitFor(async () => {
      openInAppTarget = await findTaskCenterOpenInAppMenuItem(refreshedRow);
      if (!openInAppTarget && !translationSafeMenuOnly) {
        openInAppTarget = await firstVisibleTarget(page, openInAppMenuItemSelectors);
      }
      return Boolean(openInAppTarget);
    }, 4000, 150).catch(() => {});
    if (!openInAppTarget) {
      lastMenuClickError = "Open in App menu item was not visible";
      await page.keyboard.press("Escape").catch(() => {});
      await pageWait(page, 200);
      continue;
    }

    try {
      const optionRoot = await resolveMenuItemRoot(
        openInAppTarget.target,
        openInAppTarget.selector,
        resolveMatchLocator(openInAppTarget)
      );
      await optionRoot.click({ timeout: 4000 });
      optionClicked = true;
      break;
    } catch (error) {
      lastMenuClickError = String(error?.message || error);
      log("Open in App menu item was re-rendered before click; retrying with a fresh item.", {
        caseNumber,
        attempt,
        error: lastMenuClickError,
      });
      if (typeof showRunBadge === "function") {
        await showRunBadge(
          `Case ${caseNumber} 的 SAP 菜单已刷新，正在快速重试 ${attempt}/3`,
          {
            phase: "open-in-app-menu-refresh",
            caseNumber,
            taskType,
            attempt,
          }
        );
      }
      openInAppTarget = null;
      await page.keyboard.press("Escape").catch(() => {});
      await pageWait(page, 200);
    }
  }

  if (!optionClicked) {
    const debugInfo = await collectOpenInAppMenuDebug(page, caseNumber);
    const elementMapPath = await captureAndPersistTaskCenterCaseActionMap(
      page,
      caseNumber,
      "open-in-app-menu-item-not-found"
    ).catch(() => "");
    log("Dedicated Case action menu did not expose Open in App.", {
      caseNumber,
      debugInfo,
      elementMapPath,
      lastMenuClickError,
    });
    throw new Error(
      `Case Number ${caseNumber} was found, but Open in App could not be clicked after ` +
      `3 fast DOM-refresh attempts.` +
      `${lastMenuClickError ? ` Last error: ${lastMenuClickError}.` : ""}` +
      `${elementMapPath ? ` Diagnostic element map: ${elementMapPath}.` : ""}`
    );
  }
  log("Clicking Open in App.", {
    caseNumber,
    taskType,
    taskTypeResolvedBeforeOpenInApp: true,
    beforeUrl,
    contextPages: beforePages.map((candidate) => candidate.url()),
  });
  const resolvedOpen = await waitForOpenInAppTarget(page, beforePages, beforeUrl, timeoutMs);
  log("Open in App target resolved.", {
    caseNumber,
    openedIn: resolvedOpen.openedIn,
    finalUrl: resolvedOpen.appPage.url(),
    contextPages: context.pages().filter((candidate) => !candidate.isClosed()).map((candidate) => candidate.url()),
  });

  await resolvedOpen.appPage.waitForLoadState("domcontentloaded", { timeout: timeoutMs }).catch(() => {});
  await waitForOpenInAppReady(resolvedOpen.appPage, timeoutMs);
  const claimResult = claimDetail
    ? await claimOpenInAppDetailTask(resolvedOpen, timeoutMs)
    : {
        clicked: false,
        skipped: true,
        reason: "Claim is disabled for the independent Proceed with Request UI flow.",
      };
  await showAutomationBadge(resolvedOpen.appPage, {
    title: badgeTitle,
    message: `Case ${caseNumber} 的 Open in App 页面已打开`,
    details: {
      phase: "open-in-app",
      caseNumber,
      taskType,
      interactionMode: taskProfile.interactionMode,
    },
  });

  if (resolvedOpen.openedIn === "popup") {
    const summary = {
      caseNumber,
      taskType,
      taskTypeResolvedBeforeOpenInApp: true,
      interactionMode: taskProfile.interactionMode,
      selectedAction: "Open in App",
      openedIn: "popup",
      finalUrl: resolvedOpen.appPage.url(),
      title: await safeTitle(resolvedOpen.appPage),
      pageTextSnippet: await readBodySnippet(resolvedOpen.appPage),
      claim: claimResult,
    };
    return {
      summary,
      appPage: resolvedOpen.appPage,
      openedIn: "popup",
      taskType,
      taskProfile,
    };
  }

  const openedIn = resolvedOpen.appPage.url() !== beforeUrl ? "same_page_navigation" : "same_page";
  const summary = {
    caseNumber,
    taskType,
    taskTypeResolvedBeforeOpenInApp: true,
    interactionMode: taskProfile.interactionMode,
    selectedAction: "Open in App",
    openedIn,
    finalUrl: resolvedOpen.appPage.url(),
    title: await safeTitle(resolvedOpen.appPage),
    pageTextSnippet: await readBodySnippet(resolvedOpen.appPage),
    claim: claimResult,
  };
  return {
    summary,
    appPage: resolvedOpen.appPage,
    openedIn,
    taskType,
    taskProfile,
  };
}

async function claimOpenInAppDetailTask(resolvedOpen, timeoutMs) {
  const claimResult = await claimTaskIfAvailable(resolvedOpen.appPage, timeoutMs);
  return claimResult;
}

async function claimTaskIfAvailable(page, timeoutMs) {
  const claimSelectors = [
    "button:has(bdi:text-is(\"Claim\"))",
    "button:has-text(\"Claim\")",
  ];
  const releaseSelectors = [
    "button:has(bdi:text-is(\"Release\"))",
    "button:has-text(\"Release\")",
  ];
  const footerReadySelectors = [
    "button:has(bdi:text-is(\"Save\"))",
    "button:has(bdi:text-is(\"Resolve\"))",
    "button:has(bdi:text-is(\"Reject\"))",
  ];
  let claimTarget = null;
  await waitFor(async () => {
    claimTarget = await findExactVisibleTextTarget(page, claimSelectors, "Claim");
    if (claimTarget) {
      return true;
    }
    return await anyVisible(page, releaseSelectors) || await anyVisible(page, footerReadySelectors);
  }, Math.min(timeoutMs, 15000), 250).catch(() => {});
  claimTarget = claimTarget || await findExactVisibleTextTarget(page, claimSelectors, "Claim");
  if (!claimTarget) {
    log("Claim button was not present after the task footer became ready.", { url: page.url() });
    return {
      clicked: false,
      reason: "Claim button was not visible; task is already claimed or does not require claiming.",
    };
  }

  const claimButton = resolveMatchLocator(claimTarget);
  if (!await claimButton.isEnabled().catch(() => true)) {
    throw new Error("Claim button is visible but disabled; PO decision editing cannot start.");
  }

  log("Claiming task before editing PO decisions.", { url: page.url() });
  await claimButton.click();
  await waitForNoBlockingLayer(page, Math.min(timeoutMs, 15000)).catch(() => {});
  const claimed = await waitFor(async () => {
    const stillVisible = Boolean(await findExactVisibleTextTarget(page, claimSelectors, "Claim"));
    return !stillVisible || await anyVisible(page, releaseSelectors);
  }, Math.min(timeoutMs, 15000), 250).then(() => true).catch(() => false);

  if (!claimed) {
    throw new Error("Claim click did not transition the task into an editable state.");
  }
  await pageWait(page, 600);
  log("Task claimed; PO decision editing is enabled.", { url: page.url() });
  return { clicked: true };
}

async function findExactVisibleTextTarget(page, selectors, expectedText) {
  const normalizedExpected = normalizeSnippet(expectedText, 120).toLowerCase();
  for (const target of listSearchTargets(page)) {
    for (const selector of selectors) {
      const candidates = target.locator(selector);
      const count = await candidates.count().catch(() => 0);
      for (let index = 0; index < Math.min(count, 40); index += 1) {
        const candidate = candidates.nth(index);
        if (!await candidate.isVisible().catch(() => false)) {
          continue;
        }
        const text = normalizeSnippet(await candidate.innerText().catch(() => ""), 120).toLowerCase();
        if (text === normalizedExpected) {
          return { target, selector, locator: candidate };
        }
      }
    }
  }
  return null;
}

async function waitForOpenInAppTarget(page, beforePages, beforeUrl, timeoutMs) {
  const context = page.context();
  const start = Date.now();
  while (Date.now() - start < Math.min(timeoutMs, 25000)) {
    const livePages = context.pages().filter((candidate) => !candidate.isClosed());
    const popupCandidate = livePages.find((candidate) => {
      if (candidate === page) {
        return false;
      }
      return !beforePages.includes(candidate) || candidate.url() !== "about:blank";
    });

    if (popupCandidate) {
      return {
        appPage: popupCandidate,
        openedIn: "popup",
      };
    }

    if (page.url() !== beforeUrl || await isPotentialOpenInAppSurface(page)) {
      return {
        appPage: page,
        openedIn: page.url() !== beforeUrl ? "same_page_navigation" : "same_page",
      };
    }

    await pageWait(page, 250);
  }

  return {
    appPage: page,
    openedIn: page.url() !== beforeUrl ? "same_page_navigation" : "same_page",
  };
}

async function collectOpenInAppMenuDebug(page, caseNumber = "") {
  const menuItemSelectors = [
    "li.sapMMenuItem",
    "[role='menuitem']",
  ];
  const visibleMenuTexts = [];
  const visibleActionButtons = [];

  for (const target of listSearchTargets(page)) {
    const items = target.locator(menuItemSelectors.join(", "));
    const count = await items.count().catch(() => 0);
    for (let index = 0; index < Math.min(count, 12); index += 1) {
      const item = items.nth(index);
      const visible = await item.isVisible().catch(() => false);
      if (!visible) {
        continue;
      }

      const text = normalizeSnippet(await item.innerText().catch(() => ""), 120);
      if (text && !visibleMenuTexts.includes(text)) {
        visibleMenuTexts.push(text);
      }
    }

    const actionButtons = target.locator(
      "[id*='responseOptionsButtonMenu'], " +
      "button[title='Open Menu'][aria-haspopup='menu'], " +
      "button[aria-label='Open Menu'][aria-haspopup='menu']"
    );
    const actionButtonCount = await actionButtons.count().catch(() => 0);
    for (let index = 0; index < Math.min(actionButtonCount, 12); index += 1) {
      const button = actionButtons.nth(index);
      if (!await button.isVisible().catch(() => false)) continue;
      visibleActionButtons.push({
        id: await button.getAttribute("id").catch(() => ""),
        title: await button.getAttribute("title").catch(() => ""),
        ariaLabel: await button.getAttribute("aria-label").catch(() => ""),
        text: normalizeSnippet(await button.innerText().catch(() => ""), 120),
        frameUrl: readTargetUrl(target),
      });
    }
  }

  const caseRowTexts = await collectTaskCenterRowTexts(page);
  return {
    url: page.url(),
    title: await safeTitle(page),
    caseNumber,
    caseRowMatched: caseRowTexts.some((rowText) => {
      return taskCenterRowMatchesCaseNumber(rowText, caseNumber);
    }),
    caseRowTexts,
    visibleActionButtons,
    visibleMenuTexts,
    allBodyTextSnippet: await readAllBodySnippet(page, 1200),
    bodyTextSnippet: await readBodySnippet(page),
  };
}

async function captureAndPersistTaskCenterCaseActionMap(page, caseNumber, reason) {
  const elementMap = {
    capturedAt: new Date().toISOString(),
    reason,
    caseNumber,
    pageUrl: page.url(),
    title: await safeTitle(page),
    targets: [],
  };

  for (const target of listSearchTargets(page)) {
    const targetMap = await target.evaluate(
      ({ expectedCaseNumber, rowSelectors }) => {
        const normalize = (value) => String(value ?? "")
          .replace(/\u00ad/g, "")
          .replace(/\s+/g, " ")
          .trim();
        const normalizedExpected = normalize(expectedCaseNumber).toUpperCase();
        const isVisible = (node) => {
          if (!node || !(node instanceof Element)) return false;
          const rect = node.getBoundingClientRect();
          const style = getComputedStyle(node);
          return node.isConnected &&
            node.getClientRects().length > 0 &&
            rect.width > 0 &&
            rect.height > 0 &&
            style.display !== "none" &&
            style.visibility !== "hidden";
        };
        const describe = (node) => ({
          tagName: node.tagName,
          id: node.id || "",
          className: typeof node.className === "string" ? node.className : "",
          role: node.getAttribute("role") || "",
          ariaLabel: node.getAttribute("aria-label") || "",
          title: node.getAttribute("title") || "",
          text: normalize(node.innerText || node.textContent).slice(0, 500),
          visible: isVisible(node),
          outerHTML: String(node.outerHTML || "").slice(0, 1800),
        });
        const unique = (nodes) => Array.from(new Set(nodes));
        const rows = unique(rowSelectors.flatMap((selector) => {
          return Array.from(document.querySelectorAll(selector));
        })).filter(isVisible);
        const describedRows = rows.map(describe);
        const matchingRows = describedRows.filter((row) => {
          return row.text.toUpperCase().includes(normalizedExpected);
        });
        const actionButtons = Array.from(document.querySelectorAll([
          "[id*='responseOptionsButtonMenu']",
          "button[title='Open Menu'][aria-haspopup='menu']",
          "button[aria-label='Open Menu'][aria-haspopup='menu']",
        ].join(", "))).filter(isVisible).map(describe);
        const menuItems = Array.from(document.querySelectorAll(
          "li.sapMMenuItem, [role='menuitem']"
        )).filter(isVisible).map(describe);
        const emptyStates = Array.from(document.querySelectorAll([
          ".sapMListNoData",
          ".sapMTableNoData",
          "[id*='noData']",
          "[id*='noItems']",
        ].join(", "))).filter(isVisible).map(describe);
        return {
          matchingRows,
          visibleRows: describedRows.slice(0, 20),
          actionButtons,
          menuItems,
          emptyStates,
          bodyTextSnippet: normalize(document.body?.innerText || "").slice(0, 1400),
        };
      },
      {
        expectedCaseNumber: caseNumber,
        rowSelectors: TASK_CENTER_RESULT_ROW_SELECTORS,
      }
    ).catch(() => ({
      matchingRows: [],
      visibleRows: [],
      actionButtons: [],
      menuItems: [],
      emptyStates: [],
      bodyTextSnippet: "",
    }));
    elementMap.targets.push({
      frameUrl: readTargetUrl(target),
      ...targetMap,
    });
  }

  await mkdir(artifactsDir, { recursive: true });
  const safeCaseNumber = String(caseNumber || "unknown")
    .replace(/[^A-Za-z0-9._-]+/g, "-");
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const filePath = path.join(
    artifactsDir,
    `${timestamp}-task-center-case-action-map-${safeCaseNumber}.json`
  );
  const latestPath = path.join(
    artifactsDir,
    "last-task-center-case-action-map.json"
  );
  const serialized = JSON.stringify(elementMap, null, 2);
  await writeFile(filePath, serialized, "utf8");
  await writeFile(latestPath, serialized, "utf8");
  log("Captured Task Center Case action element map.", {
    caseNumber,
    reason,
    filePath,
  });
  return filePath;
}

async function restoreTaskCenterAfterOpen(
  page,
  openInAppRun,
  taskCenterUrl,
  timeoutMs,
  badgeTitle = "SAP BTP PO Decision 自动化"
) {
  if (openInAppRun?.openedIn === "popup") {
    const popupPage = openInAppRun.appPage;
    if (popupPage && popupPage !== page) {
      await popupPage.close().catch(() => {});
    }
    await page.bringToFront().catch(() => {});
    await waitForTaskCenterReady(page, timeoutMs).catch(() => {});
    await showAutomationBadge(page, {
      title: badgeTitle,
      message: "已回到 Task Center，继续处理下一组 Case",
      details: {
        phase: "task-center-ready",
      },
    });
    return;
  }

  if (page.url().includes("taskcenter-display")) {
    await waitForTaskCenterReady(page, timeoutMs).catch(() => {});
    await showAutomationBadge(page, {
      title: badgeTitle,
      message: "Task Center 已就绪，继续处理下一组 Case",
      details: {
        phase: "task-center-ready",
      },
    });
    return;
  }

  await page.goto(taskCenterUrl, {
    waitUntil: "domcontentloaded",
    timeout: timeoutMs,
  });
  await waitForTaskCenterReady(page, timeoutMs);
  await configureTaskCenterFilter(page, timeoutMs);
  await showAutomationBadge(page, {
    title: badgeTitle,
    message: "已重新打开 Task Center，继续处理下一组 Case",
    details: {
      phase: "task-center-ready",
    },
  });
}

async function resolveMenuItemRoot(target, selector, locatorOverride = null) {
  const locator = locatorOverride || target.locator(selector).first();
  const tagName = await locator.evaluate((node) => node.tagName.toLowerCase()).catch(() => "");
  if (tagName === "li") {
    return locator;
  }

  return locator.locator("xpath=ancestor::li[@role='menuitem'][1]").first();
}

async function reloadOpenInAppPage(appPage, url, timeoutMs) {
  await appPage.goto(url, {
    waitUntil: "domcontentloaded",
    timeout: timeoutMs,
  });
  await waitForOpenInAppReady(appPage, timeoutMs);
  await showAutomationBadge(appPage, {
    title: "SAP BTP PO Decision 自动化",
    message: "Open in App 页面已恢复，继续处理",
    details: {
      phase: "open-in-app-reloaded",
    },
  });
}

async function ensureOpenInAppRunActive(page, openInAppRun, caseNumber, timeoutMs) {
  if (!openInAppRun || isPageClosed(openInAppRun.appPage)) {
    log("Reopening Open in App page for Case Number.", { caseNumber });
    return await openInAppFromSearchResults(page, caseNumber, timeoutMs);
  }

  return openInAppRun;
}

async function orderCaseGroupEntriesByVisiblePoSequence(appPage, entries) {
  const visiblePoSequence = await collectScrollablePoSequence(appPage, "1");
  if (visiblePoSequence.length === 0) {
    return entries;
  }

  const pageOrder = new Map();
  visiblePoSequence.forEach((po, index) => {
    if (!pageOrder.has(po)) {
      pageOrder.set(po, index);
    }
  });

  return [...entries].sort((left, right) => {
    const leftIndex = pageOrder.has(left.po) ? pageOrder.get(left.po) : Number.MAX_SAFE_INTEGER;
    const rightIndex = pageOrder.has(right.po) ? pageOrder.get(right.po) : Number.MAX_SAFE_INTEGER;
    if (leftIndex === rightIndex) {
      return left.rowIndex - right.rowIndex;
    }
    return leftIndex - rightIndex;
  });
}

async function saveOpenInAppChanges(appPage, timeoutMs) {
  const saveSelectors = [
    "button:has(bdi:text-is('Save'))",
    "button:has-text('Save')",
  ];

  let saveTarget = null;
  await waitFor(async () => {
    saveTarget = await findExactVisibleTextTarget(appPage, saveSelectors, "Save");
    return Boolean(saveTarget);
  }, Math.min(timeoutMs, 15000), 250);
  if (!saveTarget) {
    throw new Error("Save button did not become visible after processing the current Case Number.");
  }

  const saveButton = resolveMatchLocator(saveTarget);
  if (!await saveButton.isEnabled().catch(() => true)) {
    throw new Error("Save button is visible but disabled after processing the current Case Number.");
  }
  await waitForNoBlockingLayer(appPage, Math.min(timeoutMs, 15000));
  const mutationResponses = [];
  const onResponse = (response) => {
    const method = String(response.request()?.method?.() || "GET").toUpperCase();
    if (!["POST", "PUT", "PATCH", "MERGE", "DELETE"].includes(method)) {
      return;
    }
    const responseUrl = String(response.url?.() || "");
    if (/telemetry|logging|analytics|beacon/i.test(responseUrl)) {
      return;
    }
    let pathName = responseUrl;
    try {
      pathName = new URL(responseUrl).pathname;
    } catch {
      // Keep the original URL only when it cannot be parsed.
    }
    mutationResponses.push({
      method,
      status: Number(response.status?.() || 0),
      ok: Boolean(response.ok?.()),
      path: pathName.slice(0, 300),
    });
  };
  appPage.on("response", onResponse);
  try {
    await saveButton.click();
    await waitFor(() => mutationResponses.length > 0, Math.min(timeoutMs, 10000), 100).catch(() => {});
    await waitForNoBlockingLayer(appPage, Math.min(timeoutMs, 30000));
    await pageWait(appPage, 500);
  } finally {
    appPage.off("response", onResponse);
  }

  const failedMutations = mutationResponses.filter((response) => !response.ok || response.status >= 400);
  if (failedMutations.length > 0) {
    throw new Error(`Save returned failed mutation responses: ${JSON.stringify(failedMutations)}`);
  }
  const visibleMessage = await collectVisibleSaveMessage(appPage);
  if (visibleMessage.error) {
    throw new Error(`Save displayed an error: ${visibleMessage.error}`);
  }
  if (mutationResponses.length === 0 && !visibleMessage.success) {
    throw new Error("Save was clicked but no successful mutation response or success message was observed.");
  }

  return {
    clicked: true,
    verified: true,
    verificationMode: mutationResponses.length > 0 ? "network-mutation" : "visible-success-message",
    label: await saveButton.innerText().catch(() => "Save"),
    mutationResponses,
    successMessage: visibleMessage.success,
    pageUrlAfterSave: appPage.url(),
  };
}

async function collectVisibleSaveMessage(page) {
  const selectors = [
    ".sapMMessageToast",
    ".sapMMsgStrip",
    ".sapMDialog",
    "[role='alert']",
    "[role='status']",
  ];
  const messages = [];
  for (const target of listSearchTargets(page)) {
    const locators = target.locator(selectors.join(", "));
    const count = await locators.count().catch(() => 0);
    for (let index = 0; index < Math.min(count, 20); index += 1) {
      const locator = locators.nth(index);
      if (!await locator.isVisible().catch(() => false)) {
        continue;
      }
      const text = normalizeSnippet(await locator.innerText().catch(() => ""), 300);
      if (text && !messages.includes(text)) {
        messages.push(text);
      }
    }
  }
  const error = messages.find((message) => /error|failed|failure|unable|could not|cannot|失败|错误/i.test(message)) || "";
  const success = messages.find((message) => /saved|success|completed|updated|已保存|成功|完成/i.test(message)) || "";
  return { error, success, messages };
}

async function preparePoDecisionViewportBatchWithRecovery(
  page,
  openInAppRun,
  caseNumber,
  entries,
  batchIndex,
  timeoutMs
) {
  const actualEntries = (Array.isArray(entries) ? entries : []).filter((entry) => {
    return Boolean(normalizePoValue(entry?.po));
  });
  if (actualEntries.length === 0) {
    throw new Error("The current PO viewport batch is empty.");
  }

  const preparationTimeoutMs = Math.min(
    60000,
    Math.max(30000, Number(timeoutMs) || 45000)
  );
  let lastError = null;

  for (
    let attempt = 1;
    attempt <= PO_DECISION_VIEWPORT_MAX_ATTEMPTS;
    attempt += 1
  ) {
    try {
      openInAppRun = await ensureOpenInAppRunActive(
        page,
        openInAppRun,
        caseNumber,
        preparationTimeoutMs
      );
      await waitForPoTableData(openInAppRun.appPage, preparationTimeoutMs);
      const preparation = await expandPoDecisionViewportBatch(
        openInAppRun.appPage,
        actualEntries,
        batchIndex,
        preparationTimeoutMs
      );

      const expansionVerification = summarizePoDecisionViewportExpansion(
        preparation,
        actualEntries
      );
      preparation.attempt = attempt;
      preparation.expansionVerification = expansionVerification;
      preparation.expansionVerified = expansionVerification.complete;
      if (!expansionVerification.complete) {
        throw new Error(
          `Atomic PO expansion verification failed: ` +
          `${expansionVerification.verifiedCount}/${expansionVerification.expectedCount} ` +
          `PO rows have an exact click outcome; missing ` +
          `${expansionVerification.missingPos.join(", ") || "none"}; failed ` +
          `${expansionVerification.failedPos.join(", ") || "none"}.`
        );
      }

      log("PO Decision viewport parent rows expanded in one browser task.", {
        caseNumber,
        batchNumber: Number(batchIndex || 0) + 1,
        attempt,
        requestedCount: preparation.requestedCount,
        expandedCount: preparation.expandedCount,
        clickedCount: preparation.clickedCount,
        alreadyExpandedCount: preparation.alreadyExpandedCount,
        expansionVerified: preparation.expansionVerified,
        pos: preparation.expectedPos,
      });
      return { openInAppRun, preparation };
    } catch (error) {
      lastError = error;
      const retryScheduled = attempt < PO_DECISION_VIEWPORT_MAX_ATTEMPTS;
      log("PO Decision viewport atomic expansion attempt failed.", {
        caseNumber,
        batchNumber: Number(batchIndex || 0) + 1,
        actualCount: actualEntries.length,
        attempt,
        maxAttempts: PO_DECISION_VIEWPORT_MAX_ATTEMPTS,
        retryScheduled,
        error: error.message || "viewport expansion failed",
      });
      if (retryScheduled && openInAppRun?.appPage && !isPageClosed(openInAppRun.appPage)) {
        await closeOpenPoDecisionPopup(openInAppRun.appPage, null).catch(() => {});
        await collapseAllPoDecisionRows(openInAppRun.appPage).catch(() => {});
        await pageWait(openInAppRun.appPage, 750);
      }
    }
  }

  throw new Error(
    `Could not atomically expand the current ${actualEntries.length}-PO viewport batch ` +
    `after ${PO_DECISION_VIEWPORT_MAX_ATTEMPTS} attempts: ` +
    `${lastError?.message || "unknown error"}`
  );
}

async function applyPoDecisionViewportBatchAtomically(appPage, entries, batchIndex) {
  const requestedEntries = (Array.isArray(entries) ? entries : [])
    .map((entry) => ({
      rowIndex: Number(entry?.rowIndex || 0),
      po: normalizePoValue(entry?.po),
      decision: resolvePoDecisionUiValue(entry?.decision),
    }))
    .filter((entry) => entry.po && ["Accept", "Reject"].includes(entry.decision));
  if (requestedEntries.length === 0) {
    return {
      attempted: false,
      complete: false,
      reason: "empty-batch",
      outcomes: [],
    };
  }

  let bestResult = null;
  for (let probeAttempt = 1; probeAttempt <= 3; probeAttempt += 1) {
    for (const target of listSearchTargets(appPage)) {
      const result = await target.evaluate(async (requested) => {
        const normalizePo = (value) => {
          const normalized = String(value ?? "")
            .trim()
            .toUpperCase()
            .replace(/\s+/g, "")
            .replace(/^O/, "0");
          return /^\d+(\.0+)?$/.test(normalized)
            ? normalized.replace(/\.0+$/, "")
            : normalized;
        };
        const normalizeDecision = (value) => {
          const normalized = String(value ?? "").trim().toLowerCase();
          if (["accept", "resolve", "resolved"].includes(normalized)) return "Accept";
          if (normalized === "reject") return "Reject";
          return String(value ?? "").trim();
        };
        const normalizeText = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
        const waitForRender = async (delayMs = 90) => {
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        };
        const readPo = (row) => {
          const selectors = [
            "td[data-sap-ui-colid*='POContractNumber'] .sapUiCompSmartFieldValue",
            "td[data-sap-ui-colid*='POContractNumber'] input",
            "td[aria-colindex='2'] .sapUiCompSmartFieldValue",
            "td[aria-colindex='2'] input",
            "td[data-sap-ui-colid*='POContractNumber']",
            "td[aria-colindex='2']",
          ];
          for (const selector of selectors) {
            const node = row.querySelector(selector);
            const value = node && "value" in node ? node.value : node?.textContent;
            const po = normalizePo(value);
            if (po) return po;
          }
          return normalizePo(row.textContent);
        };
        const resolveCombo = (row, core) => {
          const decisionCell = row.querySelector([
            "td[data-sap-ui-colid*='decision_ID']",
            "td[data-sap-ui-colid*='decision']",
            "[role='gridcell'][data-sap-ui-colid*='decision_ID']",
            "[role='gridcell'][data-sap-ui-colid*='decision']",
          ].join(", "));
          if (!decisionCell) return null;
          const comboNode = decisionCell.querySelector(".sapMComboBox, .sapMComboBoxBase");
          const input = decisionCell.querySelector(
            "input[role='combobox'], input[aria-haspopup='dialog'], input[aria-haspopup='listbox']"
          );
          const comboId = comboNode?.id || String(input?.id || "").replace(/-inner$/, "");
          const combo = comboId && core?.byId ? core.byId(comboId) : null;
          return combo ? { combo, decisionCell, comboId } : null;
        };
        const commitCombo = async (combo, entry, core) => {
          const items = typeof combo.getItems === "function" ? combo.getItems() : [];
          const availableOptions = items
            .map((item) => normalizeText(item?.getText?.()))
            .filter(Boolean);
          const selectedItem = items.find((item) => {
            return normalizeDecision(item?.getText?.()) === entry.decision;
          });
          if (!selectedItem) {
            return {
              attempted: false,
              selectionVerified: false,
              error: `Exact UI5 option ${entry.decision} was not loaded.`,
              availableOptions,
            };
          }
          if (typeof combo.getEnabled === "function" && combo.getEnabled() === false) {
            return {
              attempted: false,
              selectionVerified: false,
              error: "Decision ComboBox is disabled.",
              availableOptions,
            };
          }

          const previousDecision = normalizeDecision(
            combo.getSelectedItem?.()?.getText?.() || combo.getValue?.()
          );
          if (typeof combo.setSelectedItem === "function") combo.setSelectedItem(selectedItem);
          if (typeof combo.setSelectedKey === "function" && typeof selectedItem.getKey === "function") {
            combo.setSelectedKey(selectedItem.getKey());
          }
          if (typeof combo.setValue === "function") combo.setValue(entry.decision);
          if (typeof combo.fireSelectionChange === "function") {
            combo.fireSelectionChange({ selectedItem });
          }
          if (typeof combo.fireChange === "function") {
            combo.fireChange({ value: entry.decision, itemPressed: true });
          }
          core?.applyChanges?.();
          await waitForRender(40);

          const controlValue = normalizeText(combo.getValue?.());
          const selectedItemText = normalizeText(combo.getSelectedItem?.()?.getText?.());
          const selectedKey = normalizeText(combo.getSelectedKey?.());
          const valueBinding = combo.getBinding?.("value");
          const selectedKeyBinding = combo.getBinding?.("selectedKey");
          const valueBindingValue = normalizeText(valueBinding?.getValue?.());
          const selectedKeyBindingValue = normalizeText(selectedKeyBinding?.getValue?.());
          const controlDecision = normalizeDecision(controlValue || selectedItemText);
          const selectedDecision = normalizeDecision(selectedItemText || controlValue);
          const bindingDecision = normalizeDecision(valueBindingValue);
          const bindingVerified = !["Accept", "Reject"].includes(bindingDecision) ||
            bindingDecision === entry.decision;
          const context = combo.getBindingContext?.();
          const selectionVerified = controlDecision === entry.decision &&
            selectedDecision === entry.decision &&
            bindingVerified;
          return {
            attempted: true,
            rowIndex: entry.rowIndex,
            po: entry.po,
            requestedDecision: entry.decision,
            previousDecision,
            selectedDecision,
            selectionVerified,
            verificationMode: "ui5-combobox-batch-readback",
            contextPath: String(context?.getPath?.() || ""),
            decisionKey: String(valueBinding?.getPath?.() || selectedKeyBinding?.getPath?.() || ""),
            controlValue,
            selectedItemText,
            selectedKey,
            valueBindingValue,
            selectedKeyBindingValue,
            availableOptions,
            error: selectionVerified
              ? ""
              : `UI5 batch readback returned ${selectedDecision || controlValue || "blank"}.`,
          };
        };
        const requestedByPo = new Map(requested.map((entry) => [entry.po, entry]));
        const core = globalThis.sap?.ui?.getCore?.();
        const tableNodes = Array.from(document.querySelectorAll(
          "[id$='--table'].sapUiTable, .sapUiTable"
        )).filter((tableNode) => {
          return Boolean(tableNode.querySelector(
            "[data-sap-ui-colid*='decision_ID'], [data-sap-ui-colid*='decision'], [id*='decision_ID']"
          ));
        });
        for (const tableNode of tableNodes) {
          const table = tableNode.id && core?.byId ? core.byId(tableNode.id) : null;
          const binding = table && typeof table.getBinding === "function"
            ? table.getBinding("rows")
            : null;
          if (
            !table ||
            !binding ||
            typeof table.setFirstVisibleRow !== "function" ||
            typeof table.getFirstVisibleRow !== "function"
          ) continue;

          const bindingLength = Math.max(0, Number(binding.getLength?.()) || 0);
          const visibleRowCount = Math.max(1, Number(table.getVisibleRowCount?.()) || 10);
          const initialFirstVisibleRow = Math.max(0, Number(table.getFirstVisibleRow()) || 0);
          const scanLimit = Math.min(
            1500,
            Math.max(
              bindingLength + visibleRowCount,
              initialFirstVisibleRow + requested.length * 2 + visibleRowCount + 2
            )
          );
          const scanStep = Math.max(1, visibleRowCount - 1);
          const requestedPositions = [initialFirstVisibleRow];
          for (
            let position = initialFirstVisibleRow + scanStep;
            position <= scanLimit;
            position += scanStep
          ) {
            requestedPositions.push(position);
          }
          for (
            let position = Math.max(0, initialFirstVisibleRow - scanStep);
            position >= 0;
            position -= scanStep
          ) {
            requestedPositions.push(position);
            if (position === 0) break;
          }
          requestedPositions.push(0, scanLimit);

          const outcomesByPo = new Map();
          const latestErrorsByPo = new Map();
          const visitedFirstRows = new Set();
          const appliedScanPositions = [];
          for (const requestedPosition of requestedPositions) {
            if (outcomesByPo.size === requested.length) break;
            table.setFirstVisibleRow(Math.max(0, requestedPosition));
            core?.applyChanges?.();
            await waitForRender();
            const appliedFirstRow = Math.max(0, Number(table.getFirstVisibleRow()) || 0);
            if (visitedFirstRows.has(appliedFirstRow)) continue;
            visitedFirstRows.add(appliedFirstRow);
            appliedScanPositions.push(appliedFirstRow);

            const visibleChildRows = Array.from(
              tableNode.querySelectorAll("tr[role='row'][aria-level='2']")
            );
            for (const row of visibleChildRows) {
              const po = readPo(row);
              const entry = requestedByPo.get(po);
              if (!entry || outcomesByPo.has(po)) continue;
              const resolved = resolveCombo(row, core);
              if (!resolved) {
                latestErrorsByPo.set(po, "Visible child row has no UI5 Decision ComboBox.");
                continue;
              }
              try {
                const outcome = await commitCombo(resolved.combo, entry, core);
                if (outcome.selectionVerified) {
                  outcomesByPo.set(po, outcome);
                } else {
                  latestErrorsByPo.set(po, outcome.error || "UI5 batch selection failed.");
                }
              } catch (error) {
                latestErrorsByPo.set(
                  po,
                  String(error?.message || error || "UI5 batch selection failed.")
                );
              }
            }
          }

          const outcomes = requested.map((entry) => {
            return outcomesByPo.get(entry.po) || {
              attempted: false,
              rowIndex: entry.rowIndex,
              po: entry.po,
              requestedDecision: entry.decision,
              selectedDecision: "",
              selectionVerified: false,
              verificationMode: "ui5-combobox-batch-readback",
              contextPath: "",
              decisionKey: "",
              error: latestErrorsByPo.get(entry.po) ||
                "PO child Decision ComboBox was not found during the batch viewport scan.",
            };
          });
          const complete = outcomes.every((outcome) => outcome.selectionVerified);
          const attempted = outcomes.some((outcome) => outcome.attempted === true);
          return {
            supported: true,
            ready: outcomesByPo.size > 0,
            attempted,
            complete,
            rolledBack: false,
            tableId: tableNode.id,
            bindingLength,
            visibleRowCount,
            initialFirstVisibleRow,
            appliedScanPositions,
            missingPos: outcomes
              .filter((outcome) => !outcome.selectionVerified)
              .map((outcome) => outcome.po),
            outcomes,
          };
        }
        return {
          supported: false,
          ready: false,
          attempted: false,
          complete: false,
          missingPos: requested.map((entry) => entry.po),
          outcomes: [],
        };
      }, requestedEntries).catch((error) => ({
        supported: false,
        ready: false,
        attempted: false,
        complete: false,
        error: error.message || "atomic UI5 batch selection failed",
        missingPos: requestedEntries.map((entry) => entry.po),
        outcomes: [],
      }));

      if (!bestResult || (result?.outcomes?.length || 0) > (bestResult?.outcomes?.length || 0)) {
        bestResult = result;
      }
      if (result?.attempted || result?.complete) {
        log("PO Decision viewport values were set in one UI5 ComboBox batch task.", {
          batchNumber: Number(batchIndex || 0) + 1,
          actualCount: requestedEntries.length,
          complete: result.complete === true,
          verifiedCount: result.outcomes.filter((item) => item.selectionVerified).length,
          rolledBack: result.rolledBack === true,
          tableId: result.tableId || "",
          appliedScanPositions: result.appliedScanPositions || [],
        });
        return result;
      }
    }
    if (probeAttempt < 3) {
      await pageWait(appPage, 350);
    }
  }

  return bestResult || {
    attempted: false,
    complete: false,
    reason: "ui5-combobox-batch-unavailable",
    missingPos: requestedEntries.map((entry) => entry.po),
    outcomes: [],
  };
}

async function expandPoDecisionViewportBatch(appPage, entries, batchIndex, timeoutMs) {
  const expectedPos = Array.from(new Set(
    (Array.isArray(entries) ? entries : [])
      .map((entry) => normalizePoValue(entry?.po))
      .filter(Boolean)
  ));
  if (expectedPos.length === 0) {
    throw new Error("No valid PO parent rows were supplied for viewport expansion.");
  }
  if (expectedPos.length > PO_DECISION_VIEWPORT_BATCH_SIZE) {
    throw new Error(
      `Viewport expansion received ${expectedPos.length} POs; maximum is ` +
      `${PO_DECISION_VIEWPORT_BATCH_SIZE}.`
    );
  }

  const collapseBefore = await collapseAllPoDecisionRows(appPage);
  const requestedFirstVisibleRow = Math.max(
    0,
    Number(batchIndex || 0) * PO_DECISION_VIEWPORT_BATCH_SIZE
  );
  let position = await positionPoDecisionTableViewport(
    appPage,
    requestedFirstVisibleRow
  );
  await pageWait(appPage, 500);

  let located = null;
  const locateTimeoutMs = Math.min(Math.max(Number(timeoutMs) || 30000, 10000), 30000);
  const locatedTogether = await waitFor(async () => {
    located = await locateVisiblePoDecisionBatch(appPage, expectedPos);
    return Boolean(located?.target && located.snapshot.missingPos.length === 0);
  }, locateTimeoutMs, 250).then(() => true).catch(() => false);

  if (!locatedTogether) {
    const fullSequence = await collectScrollablePoSequence(appPage, "1").catch(() => []);
    const expectedIndexes = expectedPos.map((po) => fullSequence.indexOf(po));
    if (expectedIndexes.every((index) => index >= 0)) {
      const firstExpectedIndex = Math.min(...expectedIndexes);
      const lastExpectedIndex = Math.max(...expectedIndexes);
      const visibleRowCount = Math.max(
        1,
        Number(position?.visibleRowCount) || PO_DECISION_VIEWPORT_BATCH_SIZE
      );
      if (lastExpectedIndex - firstExpectedIndex < visibleRowCount) {
        position = await positionPoDecisionTableViewport(appPage, firstExpectedIndex);
        await pageWait(appPage, 500);
        located = await locateVisiblePoDecisionBatch(appPage, expectedPos);
      }
    }
  }

  if (!located?.target || located.snapshot.missingPos.length > 0) {
    throw new Error(
      `The current viewport did not expose all ${expectedPos.length} expected PO rows together. ` +
      `Missing: ${located?.snapshot?.missingPos?.join(", ") || expectedPos.join(", ")}. ` +
      `Visible: ${located?.snapshot?.visiblePos?.join(", ") || "none"}.`
    );
  }

  const atomicResult = await located.target.evaluate((requestedPos) => {
    const normalize = (value) => {
      const normalized = String(value ?? "")
        .trim()
        .toUpperCase()
        .replace(/\s+/g, "")
        .replace(/^O/, "0");
      return /^\d+(\.0+)?$/.test(normalized)
        ? normalized.replace(/\.0+$/, "")
        : normalized;
    };
    const isVisible = (node) => {
      if (!node || !(node instanceof Element)) return false;
      const style = getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      return style.display !== "none" &&
        style.visibility !== "hidden" &&
        rect.width > 0 &&
        rect.height > 0;
    };
    const readPo = (row) => {
      const selectors = [
        "td[data-sap-ui-colid*='POContractNumber'] .sapUiCompSmartFieldValue",
        "td[data-sap-ui-colid*='POContractNumber'] input",
        "td[aria-colindex='2'] .sapUiCompSmartFieldValue",
        "td[aria-colindex='2'] input",
        "td[data-sap-ui-colid*='POContractNumber']",
        "td[aria-colindex='2']",
      ];
      for (const selector of selectors) {
        const node = row.querySelector(selector);
        const value = node && "value" in node ? node.value : node?.textContent;
        const normalized = normalize(value);
        if (normalized) return normalized;
      }
      const normalizedRow = normalize(row.textContent);
      return requestedPos.find((po) => normalizedRow.includes(po)) || normalizedRow;
    };

    const rows = Array.from(document.querySelectorAll("tr[role='row'][aria-level='1']"))
      .filter(isVisible);
    const core = globalThis.sap?.ui?.getCore?.();
    const plans = [];
    for (const row of rows) {
      const po = readPo(row);
      if (!requestedPos.includes(po)) continue;
      const icon = row.querySelector("span.sapUiTableTreeIcon[role='button']");
      const rowControl = row.id && core?.byId ? core.byId(row.id) : null;
      const rowIndex = Number(rowControl?.getIndex?.());
      plans.push({
        po,
        row,
        icon,
        rowIndex: Number.isFinite(rowIndex) ? rowIndex : -1,
        alreadyExpanded: row.getAttribute("aria-expanded") === "true",
      });
    }

    const missingPos = requestedPos.filter((po) => !plans.some((plan) => plan.po === po));
    if (missingPos.length > 0) {
      return {
        requestedCount: requestedPos.length,
        clickedCount: 0,
        alreadyExpandedCount: 0,
        handledCount: 0,
        missingPos,
        failedPos: [],
        outcomes: [],
      };
    }

    const tableNode = plans[0]?.row?.closest(".sapUiTable") ||
      document.querySelector("#__xmlview3--table, .sapUiTable");
    const table = tableNode?.id && core?.byId ? core.byId(tableNode.id) : null;
    const outcomes = [];
    const orderedPlans = plans.slice().sort((left, right) => right.rowIndex - left.rowIndex);
    for (const plan of orderedPlans) {
      if (plan.alreadyExpanded) {
        outcomes.push({ po: plan.po, clicked: false, alreadyExpanded: true, method: "already-expanded" });
        continue;
      }
      try {
        if (table && typeof table.expand === "function" && plan.rowIndex >= 0) {
          table.expand(plan.rowIndex);
          outcomes.push({ po: plan.po, clicked: true, alreadyExpanded: false, method: "ui5-expand" });
        } else if (plan.icon && typeof plan.icon.click === "function") {
          plan.icon.click();
          outcomes.push({ po: plan.po, clicked: true, alreadyExpanded: false, method: "tree-icon-click" });
        } else {
          outcomes.push({ po: plan.po, clicked: false, alreadyExpanded: false, method: "missing-tree-control", failed: true });
        }
      } catch (error) {
        outcomes.push({
          po: plan.po,
          clicked: false,
          alreadyExpanded: false,
          method: "expand-error",
          failed: true,
          error: String(error?.message || error || "expand failed"),
        });
      }
    }

    const failedPos = outcomes.filter((item) => item.failed).map((item) => item.po);
    const clickedCount = outcomes.filter((item) => item.clicked).length;
    const alreadyExpandedCount = outcomes.filter((item) => item.alreadyExpanded).length;
    return {
      requestedCount: requestedPos.length,
      clickedCount,
      alreadyExpandedCount,
      handledCount: clickedCount + alreadyExpandedCount,
      missingPos: [],
      failedPos,
      outcomes: requestedPos.map((po) => outcomes.find((item) => item.po === po)),
    };
  }, expectedPos);

  if (
    atomicResult.missingPos.length > 0 ||
    atomicResult.failedPos.length > 0 ||
    atomicResult.handledCount !== expectedPos.length
  ) {
    throw new Error(
      `Atomic PO expansion did not handle every actual row. ` +
      `Handled ${atomicResult.handledCount}/${expectedPos.length}; ` +
      `missing ${atomicResult.missingPos.join(", ") || "none"}; ` +
      `failed ${atomicResult.failedPos.join(", ") || "none"}.`
    );
  }

  if (atomicResult.clickedCount > 0) {
    const childRowsAppeared = await waitFor(async () => {
      return (await countVisibleRowsByLevel(appPage, "2")) > 0;
    }, Math.min(Math.max(Number(timeoutMs) || 30000, 10000), 30000), 150)
      .then(() => true)
      .catch(() => false);
    if (!childRowsAppeared) {
      throw new Error(
        `All ${expectedPos.length} expansion calls were issued, but no PO child row appeared.`
      );
    }
  }

  return {
    requestedCount: expectedPos.length,
    expandedCount: atomicResult.handledCount,
    clickedCount: atomicResult.clickedCount,
    alreadyExpandedCount: atomicResult.alreadyExpandedCount,
    expectedPos,
    clickOutcomes: atomicResult.outcomes,
    position,
    collapseBefore,
    atomicBrowserTask: true,
  };
}

async function positionPoDecisionTableViewport(appPage, requestedFirstVisibleRow) {
  const requested = Math.max(0, Number(requestedFirstVisibleRow) || 0);
  for (const target of listSearchTargets(appPage)) {
    const result = await target.evaluate((requestedRow) => {
      const tableNodes = Array.from(document.querySelectorAll(
        "#__xmlview3--table, [id$='--table'].sapUiTable, .sapUiTable"
      ));
      const core = globalThis.sap?.ui?.getCore?.();
      for (const tableNode of tableNodes) {
        const table = tableNode.id && core?.byId ? core.byId(tableNode.id) : null;
        if (!table || typeof table.setFirstVisibleRow !== "function") continue;
        const binding = typeof table.getBinding === "function" ? table.getBinding("rows") : null;
        const totalRowCount = Math.max(0, Number(binding?.getLength?.()) || 0);
        const visibleRowCount = Math.max(1, Number(table.getVisibleRowCount?.()) || 1);
        const maxFirstVisibleRow = totalRowCount > 0
          ? Math.max(0, totalRowCount - visibleRowCount)
          : requestedRow;
        const appliedFirstVisibleRow = Math.min(requestedRow, maxFirstVisibleRow);
        table.setFirstVisibleRow(appliedFirstVisibleRow);
        return {
          positioned: true,
          method: "ui5-setFirstVisibleRow",
          tableId: tableNode.id,
          requestedFirstVisibleRow: requestedRow,
          appliedFirstVisibleRow,
          totalRowCount,
          visibleRowCount,
        };
      }
      return null;
    }, requested).catch(() => null);
    if (result?.positioned) {
      return result;
    }
  }

  if (requested === 0) {
    const positioned = await scrollTableToTop(appPage, "1").catch(() => false);
    if (positioned) {
      return {
        positioned: true,
        method: "scroll-to-top-fallback",
        requestedFirstVisibleRow: requested,
        appliedFirstVisibleRow: 0,
        totalRowCount: 0,
        visibleRowCount: PO_DECISION_VIEWPORT_BATCH_SIZE,
      };
    }
  }
  throw new Error(`SAP UI5 PO table could not be positioned at parent row ${requested}.`);
}

async function locateVisiblePoDecisionBatch(appPage, expectedPos) {
  const expected = Array.from(new Set(
    (Array.isArray(expectedPos) ? expectedPos : []).map(normalizePoValue).filter(Boolean)
  ));
  let best = {
    target: null,
    snapshot: {
      visiblePos: [],
      matchedPos: [],
      missingPos: [...expected],
    },
  };

  for (const target of listSearchTargets(appPage)) {
    const rows = target.locator("tr[role='row'][aria-level='1']");
    const rowCount = await rows.count().catch(() => 0);
    const visiblePos = [];
    for (let index = 0; index < Math.min(rowCount, 40); index += 1) {
      const row = rows.nth(index);
      if (!await row.isVisible().catch(() => false)) continue;
      const po = normalizePoValue(await readPoValueFromRow(row));
      if (po && !visiblePos.includes(po)) visiblePos.push(po);
    }
    const matchedPos = expected.filter((po) => visiblePos.includes(po));
    const missingPos = expected.filter((po) => !visiblePos.includes(po));
    if (matchedPos.length > best.snapshot.matchedPos.length) {
      best = {
        target,
        snapshot: { visiblePos, matchedPos, missingPos },
      };
    }
    if (missingPos.length === 0) {
      return {
        target,
        snapshot: { visiblePos, matchedPos, missingPos },
      };
    }
  }
  return best;
}

async function collapseAllPoDecisionRows(appPage) {
  if (!appPage || isPageClosed(appPage)) {
    return { collapsed: false, reason: "page-closed" };
  }

  for (const target of listSearchTargets(appPage)) {
    const result = await target.evaluate(() => {
      const tableNodes = Array.from(document.querySelectorAll(
        "#__xmlview3--table, [id$='--table'].sapUiTable, .sapUiTable"
      ));
      const core = globalThis.sap?.ui?.getCore?.();
      for (const tableNode of tableNodes) {
        const table = tableNode.id && core?.byId ? core.byId(tableNode.id) : null;
        if (!table || typeof table.collapseAll !== "function") continue;
        const expandedVisibleCount = document.querySelectorAll(
          "tr[role='row'][aria-level='1'][aria-expanded='true']"
        ).length;
        table.collapseAll();
        return {
          collapsed: true,
          method: "ui5-collapseAll",
          tableId: tableNode.id,
          expandedVisibleCount,
        };
      }
      return null;
    }).catch(() => null);
    if (result?.collapsed) {
      await pageWait(appPage, 400);
      return result;
    }
  }

  let clickedCount = 0;
  for (const target of listSearchTargets(appPage)) {
    clickedCount += await target.evaluate(() => {
      const rows = Array.from(document.querySelectorAll(
        "tr[role='row'][aria-level='1'][aria-expanded='true']"
      ));
      const icons = rows
        .map((row) => row.querySelector("span.sapUiTableTreeIcon[role='button']"))
        .filter(Boolean)
        .reverse();
      for (const icon of icons) icon.click();
      return icons.length;
    }).catch(() => 0);
  }
  await pageWait(appPage, 400);
  return {
    collapsed: clickedCount > 0,
    method: "visible-tree-icon-fallback",
    clickedCount,
  };
}

async function collapsePoDecisionViewportBatch(appPage, entries, timeoutMs) {
  const expectedPos = Array.from(new Set(
    (Array.isArray(entries) ? entries : [])
      .map((entry) => normalizePoValue(entry?.po))
      .filter(Boolean)
  ));
  const collapseResult = await collapseAllPoDecisionRows(appPage);
  if (!collapseResult.collapsed) {
    for (const po of expectedPos) {
      const parentRow = await findPoRowByLevel(appPage, po, "1", {
        allowScroll: true,
        restartAtTop: true,
      });
      if (parentRow) {
        await collapsePoDecisionParentRow(parentRow, Math.min(Number(timeoutMs) || 6000, 6000));
      }
    }
  }
  await scrollTableToTop(appPage, "1").catch(() => {});
  return {
    ...collapseResult,
    collapsed: true,
    actualCount: expectedPos.length,
  };
}

async function processPoEntryWithRecovery(page, openInAppRun, caseNumber, entry, timeoutMs, options = {}) {
  const configuredAttempts = [
    { mode: "current", restartAtTop: options.restartAtTop !== false },
    { mode: "current", restartAtTop: true },
  ];
  const maxAttempts = Math.max(
    1,
    Math.min(configuredAttempts.length, Number(options.maxAttempts) || configuredAttempts.length)
  );
  const attempts = configuredAttempts.slice(0, maxAttempts);

  let lastError = null;
  for (const attempt of attempts) {
    try {
      openInAppRun = await ensureOpenInAppRunActive(
        page,
        openInAppRun,
        caseNumber,
        timeoutMs
      );

      await waitForPoTableData(openInAppRun.appPage, Math.min(timeoutMs, 25000));
      const poDecision = await applyPoDecisionInApp(
        openInAppRun.appPage,
        entry,
        timeoutMs,
        {
          restartAtTop: attempt.restartAtTop,
          collapseParentAfterSelection: options.collapseParentAfterSelection !== false,
        }
      );

      return {
        openInAppRun,
        poDecision,
        recoveredVia: attempt.mode === "current" ? null : attempt.mode,
      };
    } catch (error) {
      lastError = error;
      log("PO processing attempt failed.", {
        caseNumber,
        po: entry.po,
        decision: entry.decision,
        attemptMode: attempt.mode,
        restartAtTop: attempt.restartAtTop,
        error: error.message || "PO processing failed.",
      });
    }
  }

  throw lastError ?? new Error(`PO processing failed for ${entry.po}.`);
}

async function processProceedWithRequestCase(
  openInAppRun,
  caseNumber,
  entries,
  timeoutMs,
  options = {}
) {
  const taskProfile = options.taskProfile || openInAppRun.taskProfile ||
    resolvePoDecisionTaskProfile(openInAppRun.taskType);
  const actionSteps = Array.isArray(taskProfile.actionSteps)
    ? taskProfile.actionSteps
    : [];
  const showRunBadge = typeof options.showRunBadge === "function"
    ? options.showRunBadge
    : async () => {};
  const badgeTitle = String(options.badgeTitle || "SAP BTP PO Decision 自动化");
  const normalizedEntries = Array.isArray(entries) ? entries : [];
  const attemptErrors = [];

  if (
    taskProfile.interactionMode !==
      PO_DECISION_TASK_INTERACTION_MODES.PROCEED_WITH_REQUEST_CONFIRMATION ||
    actionSteps.length !== 3
  ) {
    const error = new Error(
      `Task Type ${taskProfile.taskType || openInAppRun.taskType || "unknown"} ` +
        "does not define the required Proceed with Request action sequence."
    );
    return buildProceedWithRequestCaseFailure(
      openInAppRun,
      caseNumber,
      normalizedEntries,
      taskProfile,
      [error.message]
    );
  }

  for (
    let attempt = 1;
    attempt <= PROCEED_WITH_REQUEST_MAX_ATTEMPTS;
    attempt += 1
  ) {
    try {
      const actionSequence = await executeProceedWithRequestActionSequence(
        openInAppRun.appPage,
        caseNumber,
        taskProfile,
        actionSteps,
        timeoutMs,
        {
          attempt,
          showRunBadge,
          completedRowCount: Number(options.completedRowCount || 0),
          totalRowCount: Number(options.totalRowCount || normalizedEntries.length),
          badgeTitle,
        }
      );
      const rowResults = normalizedEntries.map((entry) => ({
        rowIndex: entry.rowIndex,
        po: entry.po,
        decision: entry.decision,
        taskType: taskProfile.taskType,
        interactionMode: taskProfile.interactionMode,
        targetColumn: taskProfile.columnRole,
        ok: true,
        selectionVerified: true,
        selectedDecision: "Proceed with Request",
        selectedUiValue: "OK",
        actualUiValue: "OK",
        verificationMode: actionSequence.verificationMode,
        attemptCount: attempt,
        retryCount: Math.max(0, attempt - 1),
      }));
      return {
        complete: true,
        openInAppRun,
        rowResults,
        completedCount: rowResults.length,
        failedCount: 0,
        completionResult: {
          clicked: true,
          verified: true,
          verificationMode: actionSequence.verificationMode,
          actionSequence: actionSequence.completedSteps,
          attemptCount: attempt,
        },
        actionResult: {
          status: "complete",
          taskType: taskProfile.taskType,
          interactionMode: taskProfile.interactionMode,
          targetColumn: taskProfile.columnRole,
          parentExpansionRequired: false,
          attemptCount: attempt,
          maxAttempts: PROCEED_WITH_REQUEST_MAX_ATTEMPTS,
          completedSteps: actionSequence.completedSteps,
          finalDialogDismissed: true,
          entries: rowResults.map((row) => ({
            rowIndex: row.rowIndex,
            po: row.po,
            verified: true,
          })),
        },
      };
    } catch (error) {
      const errorMessage = error.message || "Proceed with Request action failed.";
      attemptErrors.push(errorMessage);
      const submissionMayHaveOccurred = error.submissionMayHaveOccurred === true;
      const retryScheduled =
        !submissionMayHaveOccurred &&
        attempt < PROCEED_WITH_REQUEST_MAX_ATTEMPTS;
      log("Proceed with Request action attempt failed.", {
        caseNumber,
        taskType: taskProfile.taskType,
        attempt,
        maxAttempts: PROCEED_WITH_REQUEST_MAX_ATTEMPTS,
        retryScheduled,
        submissionMayHaveOccurred,
        error: errorMessage,
      });
      const retryMessage = retryScheduled
        ? `Case ${caseNumber} 的 Proceed with Request 第 ${attempt} 次失败，将自动重试`
        : `Case ${caseNumber} 的 Proceed with Request 已达到重试上限`;
      const retryDetails = {
        phase: retryScheduled
          ? "proceed-with-request-retry-scheduled"
          : "proceed-with-request-retry-exhausted",
        caseNumber,
        taskType: taskProfile.taskType,
        interactionMode: taskProfile.interactionMode,
        attempt,
        maxAttempts: PROCEED_WITH_REQUEST_MAX_ATTEMPTS,
        retryScheduled,
        submissionMayHaveOccurred,
        error: errorMessage,
        progressCompletedCount: Number(options.completedRowCount || 0),
        progressTotalCount: Number(options.totalRowCount || normalizedEntries.length),
      };
      await showRunBadge(retryMessage, retryDetails).catch(() => {});
      await showAutomationBadge(openInAppRun.appPage, {
        title: badgeTitle,
        message: retryMessage,
        details: retryDetails,
      }).catch(() => {});
      if (retryScheduled) {
        await pageWait(openInAppRun.appPage, 800);
      } else if (submissionMayHaveOccurred) {
        break;
      }
    }
  }

  return buildProceedWithRequestCaseFailure(
    openInAppRun,
    caseNumber,
    normalizedEntries,
    taskProfile,
    attemptErrors
  );
}

async function executeProceedWithRequestActionSequence(
  appPage,
  caseNumber,
  taskProfile,
  actionSteps,
  timeoutMs,
  options = {}
) {
  const showRunBadge = typeof options.showRunBadge === "function"
    ? options.showRunBadge
    : async () => {};
  const badgeTitle = String(options.badgeTitle || "SAP BTP PO Decision 自动化");
  const initialWaitMs = Math.max(
    Number(actionSteps[0]?.waitTimeoutMs || 0),
    Math.min(Math.max(Number(timeoutMs) || 0, 30000), 120000)
  );
  const visibleStep = await waitForVisibleTaskProfileActionStep(
    appPage,
    actionSteps,
    initialWaitMs
  );
  const completedSteps = actionSteps
    .slice(0, visibleStep.stepIndex)
    .map((step) => ({
      id: step.id,
      text: step.text,
      resumed: true,
    }));

  for (
    let stepIndex = visibleStep.stepIndex;
    stepIndex < actionSteps.length;
    stepIndex += 1
  ) {
    const step = actionSteps[stepIndex];
    const stepWaitMs = Math.max(
      10000,
      Math.min(Number(step.waitTimeoutMs || timeoutMs || 45000), 120000)
    );
    const match = stepIndex === visibleStep.stepIndex
      ? visibleStep.match
      : await waitForExactTaskProfileActionStep(appPage, step, stepWaitMs);
    const message = step.progressMessage ||
      `正在执行 ${taskProfile.taskType}：${step.text}`;
    const progressDetails = {
      phase: `proceed-with-request-${step.id}`,
      caseNumber,
      taskType: taskProfile.taskType,
      interactionMode: taskProfile.interactionMode,
      actionStep: step.id,
      actionStepNumber: stepIndex + 1,
      actionStepCount: actionSteps.length,
      attempt: Number(options.attempt || 1),
      maxAttempts: PROCEED_WITH_REQUEST_MAX_ATTEMPTS,
      progressCompletedCount: Number(options.completedRowCount || 0),
      progressTotalCount: Number(options.totalRowCount || 0),
    };
    await showRunBadge(message, progressDetails).catch(() => {});
    await showAutomationBadge(appPage, {
      title: badgeTitle,
      message,
      details: progressDetails,
    });
    try {
      await match.locator.click({ timeout: Math.min(stepWaitMs, 30000) });
    } catch (error) {
      if (step.id === "confirm-request") {
        error.submissionMayHaveOccurred = true;
      }
      throw error;
    }
    completedSteps.push({
      id: step.id,
      text: step.text,
      selector: match.selector,
      targetUrl: readTargetUrl(match.target),
    });

    const nextStep = actionSteps[stepIndex + 1];
    if (nextStep) {
      try {
        await waitForExactTaskProfileActionStep(
          appPage,
          nextStep,
          Math.max(10000, Math.min(Number(nextStep.waitTimeoutMs || timeoutMs), 120000))
        );
      } catch (error) {
        if (step.id === "confirm-request") {
          error.submissionMayHaveOccurred = true;
        }
        throw error;
      }
    } else {
      await waitForTaskProfileActionStepHidden(appPage, step, 30000);
    }
  }

  return {
    completed: true,
    completedSteps,
    finalDialogDismissed: true,
    verificationMode: "proceed-with-request-final-ok-dismissed",
  };
}

async function waitForVisibleTaskProfileActionStep(appPage, actionSteps, timeoutMs) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (isPageClosed(appPage)) {
      throw new Error("Proceed with Request page was closed before the action completed.");
    }
    for (let index = actionSteps.length - 1; index >= 0; index -= 1) {
      const step = actionSteps[index];
      const match = await findVisibleTaskProfileActionStep(appPage, step);
      if (match) {
        return { stepIndex: index, step, match };
      }
    }
    await pageWait(appPage, 250);
  }
  throw new Error(
    `Timed out waiting for Proceed with Request action steps: ` +
      `${actionSteps.map((step) => step.text).join(" -> ")}.`
  );
}

async function waitForExactTaskProfileActionStep(appPage, step, timeoutMs) {
  const result = await waitForVisibleTaskProfileActionStep(
    appPage,
    [step],
    timeoutMs
  );
  return result.match;
}

async function waitForTaskProfileActionStepHidden(appPage, step, timeoutMs) {
  await waitFor(async () => {
    if (isPageClosed(appPage)) {
      return true;
    }
    return !(await findVisibleTaskProfileActionStep(appPage, step));
  }, timeoutMs, 250);
}

async function findVisibleTaskProfileActionStep(appPage, step) {
  if (step?.matchStrategy === "selector-only") {
    const match = await firstVisibleTarget(appPage, step.selectors || []);
    if (!match || !Array.isArray(step.requiredUi5TextTokens)) {
      return match;
    }
    const dialogText = await readOriginalUi5DialogText(match.locator);
    const normalizedDialogText = dialogText.toLocaleLowerCase("en-US");
    const requiredTokensPresent = step.requiredUi5TextTokens.every((token) => {
      return normalizedDialogText.includes(
        String(token || "").toLocaleLowerCase("en-US")
      );
    });
    return requiredTokensPresent ? { ...match, originalUi5DialogText: dialogText } : null;
  }
  return await findExactVisibleTextTarget(
    appPage,
    step?.selectors || [],
    step?.text || ""
  );
}

async function readOriginalUi5DialogText(locator) {
  return await locator.evaluate((node) => {
    const dialogNode = node.closest(".sapMDialog[role='dialog'], .sapMDialog");
    if (!dialogNode) return "";
    const core = window.sap?.ui?.getCore?.();
    const dialogId = dialogNode.getAttribute("data-sap-ui") || dialogNode.id;
    const rootControl = core?.byId?.(dialogId);
    const values = [];
    const visited = new Set();
    const normalize = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
    const visit = (control, depth = 0) => {
      if (!control || depth > 5 || visited.has(control)) return;
      visited.add(control);
      for (const getterName of ["getText", "getTitle", "getDescription"]) {
        if (typeof control[getterName] !== "function") continue;
        const value = normalize(control[getterName]());
        if (value) values.push(value);
      }
      for (const collectionName of ["getContent", "getItems", "getButtons"]) {
        if (typeof control[collectionName] !== "function") continue;
        const children = control[collectionName]();
        for (const child of Array.isArray(children) ? children : [children]) {
          visit(child, depth + 1);
        }
      }
    };
    visit(rootControl);
    return values.join(" ") || normalize(dialogNode.textContent);
  }).catch(() => "");
}

function buildProceedWithRequestCaseFailure(
  openInAppRun,
  caseNumber,
  entries,
  taskProfile,
  attemptErrors
) {
  const errorMessage =
    attemptErrors[attemptErrors.length - 1] ||
    `Case ${caseNumber} Proceed with Request failed.`;
  const rowResults = entries.map((entry) => ({
    rowIndex: entry.rowIndex,
    po: entry.po,
    decision: entry.decision,
    taskType: taskProfile.taskType,
    interactionMode: taskProfile.interactionMode,
    targetColumn: taskProfile.columnRole,
    ok: false,
    selectionVerified: false,
    attemptCount: attemptErrors.length,
    retryCount: Math.max(0, attemptErrors.length - 1),
    error:
      `${errorMessage} Automatic retry limit: ` +
      `${PROCEED_WITH_REQUEST_MAX_ATTEMPTS} attempts.`,
  }));
  return {
    complete: false,
    openInAppRun,
    rowResults,
    completedCount: 0,
    failedCount: rowResults.length,
    completionResult: {
      clicked: false,
      verified: false,
      verificationMode: "proceed-with-request-not-confirmed",
      attemptCount: attemptErrors.length,
      errors: [...attemptErrors],
    },
    actionResult: {
      status: "retry-exhausted",
      taskType: taskProfile.taskType,
      interactionMode: taskProfile.interactionMode,
      targetColumn: taskProfile.columnRole,
      parentExpansionRequired: false,
      attemptCount: attemptErrors.length,
      maxAttempts: PROCEED_WITH_REQUEST_MAX_ATTEMPTS,
      errors: [...attemptErrors],
      entries: rowResults.map((row) => ({
        rowIndex: row.rowIndex,
        po: row.po,
        verified: false,
        error: row.error,
      })),
    },
  };
}

async function processHandleRequestFeedbackCase(
  page,
  openInAppRun,
  caseNumber,
  entries,
  timeoutMs,
  options = {}
) {
  const showRunBadge = typeof options.showRunBadge === "function"
    ? options.showRunBadge
    : async () => {};
  const sourceEntries = Array.isArray(entries) ? entries : [];
  const viewportBatches = createPoDecisionViewportBatches(sourceEntries);
  const rowResults = [];
  const viewportBatchResults = [];
  let completedCount = 0;
  let failedCount = 0;
  let abortReason = "";

  for (let batchIndex = 0; batchIndex < viewportBatches.length; batchIndex += 1) {
    const batchEntries = viewportBatches[batchIndex];
    const batchState = createPoDecisionViewportBatchState(batchEntries, batchIndex);
    const processedByRowIndex = new Map();

    for (
      let batchAttempt = 1;
      batchAttempt <= PO_DECISION_VIEWPORT_MAX_ATTEMPTS;
      batchAttempt += 1
    ) {
      const attemptEntries = listPoDecisionViewportRetryEntries(
        batchState,
        batchEntries,
        PO_DECISION_VIEWPORT_MAX_ATTEMPTS
      );
      if (attemptEntries.length === 0) break;

      for (let entryOffset = 0; entryOffset < attemptEntries.length; entryOffset += 1) {
        const entry = attemptEntries[entryOffset];
        const stateEntry = markPoDecisionViewportEntryProcessing(batchState, entry);
        const expectedFeedback = resolvePoDecisionTaskUiValue(
          openInAppRun.taskType,
          entry.decision
        );
        const progressBefore = summarizePoDecisionViewportBatch(batchState);
        const badgeMessage = batchAttempt > 1
          ? `正在重试 Handle Request / PO ${entry.po} 的 Feedback（${batchAttempt}/${PO_DECISION_VIEWPORT_MAX_ATTEMPTS}）`
          : `正在处理 Handle Request / PO ${entry.po} 的 Feedback`;
        const badgeDetails = {
          phase: batchAttempt > 1
            ? "handle-request-feedback-retry"
            : "handle-request-feedback-processing",
          caseNumber,
          taskType: openInAppRun.taskType,
          interactionMode:
            PO_DECISION_TASK_INTERACTION_MODES.HANDLE_REQUEST_FEEDBACK_PARENT_ROW,
          po: entry.po,
          requestedDecision: entry.decision,
          expectedFeedback,
          batchNumber: batchIndex + 1,
          batchCount: viewportBatches.length,
          batchAttempt,
          maxBatchAttempts: PO_DECISION_VIEWPORT_MAX_ATTEMPTS,
          batchVerifiedCount: progressBefore.verifiedCount,
          batchTotalCount: batchEntries.length,
          progressCompletedCount:
            Number(options.completedRowCount || 0) + completedCount + progressBefore.verifiedCount,
          progressTotalCount: Number(options.totalRowCount || sourceEntries.length),
        };
        await showRunBadge(badgeMessage, badgeDetails);
        await showAutomationBadge(openInAppRun.appPage, {
          title: "SAP BTP PO Decision 自动化",
          message: badgeMessage,
          details: badgeDetails,
        });

        try {
          const processed = await processHandleRequestFeedbackEntryWithRecovery(
            page,
            openInAppRun,
            caseNumber,
            entry,
            timeoutMs,
            {
              taskType: openInAppRun.taskType,
              maxAttempts: 1,
              restartAtTop:
                batchIndex === 0 && batchAttempt === 1 && entryOffset === 0,
            }
          );
          openInAppRun = processed.openInAppRun;
          const verifiedEntry = recordPoDecisionViewportEntryResult(batchState, entry, {
            selectedDecision: processed.poDecision.decisionSelected,
            availableOptions: processed.poDecision.availableOptions,
            selectionVerified: processed.poDecision.selectionVerified,
            verificationMode: processed.poDecision.verificationMode,
          });
          if (!verifiedEntry.selectionVerified) {
            throw new Error(
              verifiedEntry.error ||
                `Feedback did not echo ${expectedFeedback} for PO ${entry.po}.`
            );
          }
          processedByRowIndex.set(Number(entry.rowIndex), processed);
          const verifiedSummary = summarizePoDecisionViewportBatch(batchState);
          await showAutomationBadge(openInAppRun.appPage, {
            title: "SAP BTP PO Decision 自动化",
            message: `PO ${entry.po} 的 Feedback 已选择并回显 ${processed.poDecision.decisionSelected}`,
            details: {
              ...badgeDetails,
              phase: "handle-request-feedback-verified",
              selectedFeedback: processed.poDecision.decisionSelected,
              selectionVerified: true,
              batchVerifiedCount: verifiedSummary.verifiedCount,
              progressCompletedCount:
                Number(options.completedRowCount || 0) + completedCount + verifiedSummary.verifiedCount,
            },
          });
        } catch (error) {
          const failedEntry = recordPoDecisionViewportEntryResult(batchState, entry, {
            selectionVerified: false,
            error: error.message || "Handle Request Feedback processing failed.",
          });
          const retryScheduled = failedEntry.attempts < PO_DECISION_VIEWPORT_MAX_ATTEMPTS;
          log("Handle Request Feedback item attempt failed.", {
            caseNumber,
            po: entry.po,
            requestedDecision: entry.decision,
            expectedFeedback,
            attempt: failedEntry.attempts,
            maxAttempts: PO_DECISION_VIEWPORT_MAX_ATTEMPTS,
            retryScheduled,
            error: failedEntry.error,
          });
          await showAutomationBadge(openInAppRun.appPage, {
            title: "SAP BTP PO Decision 自动化",
            message: retryScheduled
              ? `PO ${entry.po} 的 Feedback 本次失败，将自动重试`
              : `PO ${entry.po} 的 Feedback 已达到重试上限`,
            details: {
              ...badgeDetails,
              phase: retryScheduled
                ? "handle-request-feedback-retry-scheduled"
                : "handle-request-feedback-retry-exhausted",
              retryScheduled,
              error: failedEntry.error,
            },
          }).catch(() => {});
        }
      }

      const attemptSummary = summarizePoDecisionViewportBatch(batchState);
      await showRunBadge(
        `Handle Request Case ${caseNumber}：本批 ${attemptSummary.verifiedCount}/${attemptSummary.totalCount} 已确认`,
        {
          phase: attemptSummary.complete
            ? "handle-request-feedback-batch-complete"
            : "handle-request-feedback-batch-retry",
          caseNumber,
          taskType: openInAppRun.taskType,
          batchAttempt,
          ...attemptSummary,
          progressCompletedCount:
            Number(options.completedRowCount || 0) + completedCount + attemptSummary.verifiedCount,
          progressTotalCount: Number(options.totalRowCount || sourceEntries.length),
        }
      );
      if (isPoDecisionViewportBatchComplete(batchState)) break;
    }

    const batchSummary = summarizePoDecisionViewportBatch(batchState);
    viewportBatchResults.push({
      ...batchSummary,
      status: batchSummary.complete ? "complete" : "retry-exhausted",
      taskType: openInAppRun.taskType,
      interactionMode:
        PO_DECISION_TASK_INTERACTION_MODES.HANDLE_REQUEST_FEEDBACK_PARENT_ROW,
      targetColumn: "Feedback",
      rowLevel: "1",
      parentExpansionRequired: false,
      entries: batchState.entries.map((entry) => ({ ...entry })),
    });

    for (const entry of batchEntries) {
      const stateEntry = batchState.entries.find((item) => {
        return item.rowIndex === Number(entry.rowIndex);
      });
      const processed = processedByRowIndex.get(Number(entry.rowIndex));
      if (stateEntry?.selectionVerified && processed) {
        rowResults.push({
          rowIndex: entry.rowIndex,
          po: entry.po,
          decision: entry.decision,
          taskType: openInAppRun.taskType,
          interactionMode:
            PO_DECISION_TASK_INTERACTION_MODES.HANDLE_REQUEST_FEEDBACK_PARENT_ROW,
          targetColumn: "Feedback",
          ok: true,
          selectionVerified: true,
          selectedDecision: processed.poDecision.decisionSelected,
          selectedUiValue: processed.poDecision.decisionSelected,
          verificationMode: processed.poDecision.verificationMode,
          attemptCount: stateEntry.attempts,
          retryCount: Math.max(0, stateEntry.attempts - 1),
          poDecision: processed.poDecision,
          recoveredVia: processed.recoveredVia,
        });
        completedCount += 1;
      } else {
        rowResults.push({
          rowIndex: entry.rowIndex,
          po: entry.po,
          decision: entry.decision,
          taskType: openInAppRun.taskType,
          interactionMode:
            PO_DECISION_TASK_INTERACTION_MODES.HANDLE_REQUEST_FEEDBACK_PARENT_ROW,
          targetColumn: "Feedback",
          ok: false,
          selectionVerified: false,
          attemptCount: stateEntry?.attempts || 0,
          retryCount: Math.max(0, (stateEntry?.attempts || 0) - 1),
          error:
            `${stateEntry?.error || "Feedback was not verified."} ` +
            `Automatic retry limit: ${PO_DECISION_VIEWPORT_MAX_ATTEMPTS} attempts.`,
        });
        failedCount += 1;
      }
    }

    if (!batchSummary.complete) {
      const failedPos = batchState.entries
        .filter((entry) => !entry.selectionVerified)
        .map((entry) => entry.po);
      abortReason =
        `Handle Request Case ${caseNumber} Feedback batch ${batchIndex + 1}/${viewportBatches.length} ` +
        `did not complete after ${PO_DECISION_VIEWPORT_MAX_ATTEMPTS} automatic attempts. ` +
        `Failed POs: ${failedPos.join(", ") || "unknown"}.`;
      const remainingEntries = viewportBatches.slice(batchIndex + 1).flat();
      for (const entry of remainingEntries) {
        rowResults.push({
          rowIndex: entry.rowIndex,
          po: entry.po,
          decision: entry.decision,
          taskType: openInAppRun.taskType,
          interactionMode:
            PO_DECISION_TASK_INTERACTION_MODES.HANDLE_REQUEST_FEEDBACK_PARENT_ROW,
          targetColumn: "Feedback",
          ok: false,
          selectionVerified: false,
          skipped: true,
          attemptCount: 0,
          retryCount: 0,
          error: `Not executed because ${abortReason}`,
        });
        failedCount += 1;
      }
      await showRunBadge(abortReason, {
        phase: "handle-request-feedback-retry-exhausted",
        caseNumber,
        failedPos,
        ...batchSummary,
      });
      break;
    }
  }

  return {
    openInAppRun,
    rowResults,
    viewportBatchResults,
    completedCount,
    failedCount,
    complete: !abortReason && rowResults.length === sourceEntries.length &&
      rowResults.every((rowResult) => rowResult.ok),
    abortReason,
  };
}

async function processHandleRequestFeedbackEntryWithRecovery(
  page,
  openInAppRun,
  caseNumber,
  entry,
  timeoutMs,
  options = {}
) {
  const configuredAttempts = [
    { restartAtTop: options.restartAtTop !== false },
    { restartAtTop: true },
  ];
  const maxAttempts = Math.max(
    1,
    Math.min(configuredAttempts.length, Number(options.maxAttempts) || configuredAttempts.length)
  );
  let lastError = null;

  for (const attempt of configuredAttempts.slice(0, maxAttempts)) {
    try {
      openInAppRun = await ensureOpenInAppRunActive(
        page,
        openInAppRun,
        caseNumber,
        timeoutMs
      );
      openInAppRun.taskType = openInAppRun.taskType || options.taskType;
      openInAppRun.taskProfile = openInAppRun.taskProfile ||
        resolvePoDecisionTaskProfile(openInAppRun.taskType);
      await waitForPoTableData(openInAppRun.appPage, Math.min(timeoutMs, 25000));
      const poDecision = await applyHandleRequestFeedbackInApp(
        openInAppRun.appPage,
        entry,
        timeoutMs,
        {
          taskType: openInAppRun.taskType,
          restartAtTop: attempt.restartAtTop,
        }
      );
      return { openInAppRun, poDecision, recoveredVia: null };
    } catch (error) {
      lastError = error;
      log("Handle Request Feedback processing attempt failed.", {
        caseNumber,
        po: entry.po,
        requestedDecision: entry.decision,
        taskType: options.taskType,
        restartAtTop: attempt.restartAtTop,
        error: error.message || "Handle Request Feedback processing failed.",
      });
    }
  }

  throw lastError ?? new Error(`Handle Request Feedback processing failed for ${entry.po}.`);
}

async function applyHandleRequestFeedbackInApp(appPage, entry, timeoutMs, options = {}) {
  const po = normalizePoValue(entry?.po);
  const decision = entry?.decision;
  const taskType = String(options.taskType || "Handle Request").trim();
  const feedbackValue = resolvePoDecisionTaskUiValue(taskType, decision);
  if (!po || !["Reject", "Resolved"].includes(feedbackValue)) {
    throw new Error(
      `Handle Request requires PO plus Feedback Reject/Resolved; received PO ${po || "blank"} ` +
        `and Decision ${String(decision || "blank")}.`
    );
  }

  await waitFor(async () => {
    return (await countVisibleRowsByLevel(appPage, "1")) > 0;
  }, Math.min(timeoutMs, 30000), 250);
  const parentRow = await findPoRowByLevel(appPage, po, "1", {
    allowScroll: true,
    restartAtTop: options.restartAtTop !== false,
  });
  if (!parentRow) {
    const preview = await collectAppTablePreview(appPage);
    throw new Error(
      `Handle Request parent PO row was not found for ${po}. Preview: ${JSON.stringify(preview)}`
    );
  }

  let editor = await findHandleRequestFeedbackEditor(appPage, po);
  if (!editor) {
    const elementMapPath = await captureAndPersistPoDecisionElementMap(
      appPage,
      po,
      "handle-request-feedback-editor-not-found"
    ).catch(() => "");
    throw new Error(
      `No enabled Feedback editor was found on the Handle Request parent row for PO ${po}. ` +
        `Element map: ${elementMapPath || "not written"}.`
    );
  }

  let activeInput = editor.decisionInput;
  try {
    let ui5Commit = null;
    for (let directAttempt = 1; directAttempt <= 3; directAttempt += 1) {
      ui5Commit = await commitPoDecisionUi5Selection(activeInput, feedbackValue, po);
      if (ui5Commit.verified) break;
      await pageWait(appPage, 100);
      const refreshedEditor = await findHandleRequestFeedbackEditor(appPage, po);
      if (!refreshedEditor) continue;
      editor = refreshedEditor;
      activeInput = editor.decisionInput;
    }

    let optionResult = {
      selected: ui5Commit?.selectedItemText || ui5Commit?.controlValue || feedbackValue,
      availableOptions: ui5Commit?.availableOptions || [],
    };
    let confirmation = ui5Commit?.verified
      ? {
          verified: true,
          observedValue:
            ui5Commit.selectedItemText || ui5Commit.controlValue || feedbackValue,
          verificationMode: "ui5-feedback-combobox-direct-readback",
          ui5ControlState: ui5Commit,
        }
      : null;

    if (!confirmation) {
      if (await editor.decisionArrow.isVisible().catch(() => false)) {
        await editor.decisionArrow.click({ timeout: 2500 });
      } else if (await activeInput.isVisible().catch(() => false)) {
        await activeInput.click({ timeout: 2500 });
        await activeInput.press("Alt+ArrowDown").catch(() => {});
      } else {
        throw new Error(`Feedback editor for PO ${po} has no visible dropdown trigger.`);
      }
      optionResult = await selectExactPoDecisionOption(editor, feedbackValue, 6000);
      ui5Commit = await commitPoDecisionUi5Selection(activeInput, feedbackValue, po);
      await pageWait(appPage, 200);
      confirmation = await confirmDecisionValue(
        activeInput,
        editor.decisionCell,
        feedbackValue,
        5000
      );
    }
    if (!confirmation.verified) {
      throw new Error(
        `Feedback value ${feedbackValue} did not commit for PO ${po}; observed ` +
          `${confirmation.observedValue || "blank"}.`
      );
    }

    const actualFeedback = String(confirmation.observedValue || feedbackValue).trim();
    log("Handle Request Feedback selected and echoed from the parent PO row.", {
      po,
      taskType,
      decisionRequested: decision,
      feedbackRequested: feedbackValue,
      feedbackSelected: actualFeedback,
      editorColumn: editor.columnRole,
      rowLevel: editor.rowLevel,
      verificationMode: confirmation.verificationMode,
    });
    return {
      po,
      taskType,
      decisionRequested: decision,
      requestedUiValue: feedbackValue,
      decisionSelected: actualFeedback,
      selectedFeedback: actualFeedback,
      selectionVerified: true,
      verificationMode: confirmation.verificationMode,
      availableOptions: optionResult.availableOptions,
      editorColumn: editor.columnRole,
      ui5Commit,
      rowLevel: editor.rowLevel,
      parentExpanded: false,
      parentExpansionRequired: false,
    };
  } finally {
    await closeOpenPoDecisionPopup(appPage, activeInput).catch(() => {});
  }
}

async function findHandleRequestFeedbackEditor(appPage, po) {
  const normalizedPo = normalizePoValue(po);
  for (const target of listSearchTargets(appPage)) {
    const snapshot = await target.evaluate((expectedPo) => {
      const normalizePo = (value) => {
        const normalized = String(value ?? "")
          .trim()
          .toUpperCase()
          .replace(/\s+/g, "")
          .replace(/^O/, "0");
        return /^\d+(\.0+)?$/.test(normalized)
          ? normalized.replace(/\.0+$/, "")
          : normalized;
      };
      const isVisible = (node) => {
        if (!(node instanceof Element)) return false;
        const rect = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        return node.isConnected && node.getClientRects().length > 0 &&
          rect.width > 0 && rect.height > 0 &&
          style.display !== "none" && style.visibility !== "hidden";
      };
      const readPo = (row) => {
        const node = row.querySelector(
          "td[data-sap-ui-colid*='POContractNumber'] .sapUiCompSmartFieldValue, " +
          "td[data-sap-ui-colid*='POContractNumber'] input, " +
          "td[aria-colindex='2'] .sapUiCompSmartFieldValue, " +
          "td[aria-colindex='2'] input"
        );
        return normalizePo(node && "value" in node ? node.value : node?.textContent);
      };
      const rows = Array.from(document.querySelectorAll("tr[role='row'][aria-level='1']"));
      for (const row of rows) {
        if (!row.id || !isVisible(row) || readPo(row) !== expectedPo) continue;
        const feedbackCell = row.querySelector([
          "td[data-sap-ui-colid*='feedback_ID']",
          "td[data-sap-ui-colid*='feedback']",
          "[role='gridcell'][data-sap-ui-colid*='feedback_ID']",
          "[role='gridcell'][data-sap-ui-colid*='feedback']",
        ].join(", "));
        if (!feedbackCell?.id || !isVisible(feedbackCell)) continue;
        const feedbackInput = feedbackCell.querySelector(
          "input[role='combobox'][aria-labelledby*='feedback_ID'], " +
          "input[role='combobox'][aria-haspopup='dialog'], " +
          "input[role='combobox'][aria-haspopup='listbox']"
        );
        const feedbackArrow = feedbackCell.querySelector(
          "span[role='button'][aria-label='Select Options'], " +
          "button[aria-label='Select Options'], " +
          ".sapMInputBaseIcon[role='button']"
        );
        const columnId = feedbackCell.getAttribute("data-sap-ui-colid") || "";
        const labelledBy = feedbackInput?.getAttribute("aria-labelledby") || "";
        const semanticFeedback = /feedback/i.test(`${columnId} ${labelledBy}`);
        const inputUsable = feedbackInput && isVisible(feedbackInput) &&
          !feedbackInput.disabled && feedbackInput.getAttribute("aria-disabled") !== "true";
        const arrowUsable = feedbackArrow && isVisible(feedbackArrow) &&
          feedbackArrow.getAttribute("aria-disabled") !== "true";
        if (!semanticFeedback || (!inputUsable && !arrowUsable)) continue;
        return {
          rowId: row.id,
          rowLevel: row.getAttribute("aria-level") || "",
          feedbackCellId: feedbackCell.id,
          feedbackInputId: feedbackInput?.id || "",
          feedbackArrowId: feedbackArrow?.id || "",
          feedbackColumnId: columnId,
          observedPo: readPo(row),
        };
      }
      return null;
    }, normalizedPo).catch(() => null);
    if (!snapshot) continue;

    const exactIdSelector = (id) => {
      const escaped = String(id || "")
        .replace(/\\/g, "\\\\")
        .replace(/"/g, '\\"');
      return `[id="${escaped}"]`;
    };
    const row = target.locator(exactIdSelector(snapshot.rowId)).first();
    const decisionCell = target.locator(
      exactIdSelector(snapshot.feedbackCellId)
    ).first();
    const decisionInput = snapshot.feedbackInputId
      ? target.locator(exactIdSelector(snapshot.feedbackInputId)).first()
      : decisionCell.locator("input[role='combobox']").first();
    const decisionArrow = snapshot.feedbackArrowId
      ? target.locator(exactIdSelector(snapshot.feedbackArrowId)).first()
      : decisionCell.locator(
          "span[role='button'][aria-label='Select Options'], button[aria-label='Select Options']"
        ).first();
    return {
      target,
      row,
      decisionCell,
      decisionInput,
      decisionArrow,
      columnRole: "Feedback",
      decisionColumnId: snapshot.feedbackColumnId,
      observedPo: snapshot.observedPo,
      rowLevel: snapshot.rowLevel,
      atomicDomSnapshot: true,
    };
  }
  return null;
}

async function closeOpenInAppRun(openInAppRun) {
  if (!openInAppRun?.appPage || isPageClosed(openInAppRun.appPage)) {
    return;
  }

  await openInAppRun.appPage.close().catch(() => {});
}

async function waitForPoTableData(page, timeoutMs) {
  const ready = await waitFor(async () => {
    for (const target of listSearchTargets(page)) {
      const rowCount = await target
        .locator("tr[role='row'][aria-level='1']")
        .count()
        .catch(() => 0);
      if (rowCount > 0) {
        return true;
      }

      const hasTableDataSignal = await target
        .locator("#__xmlview3--table-vsb, [id$='table-vsb'], .sapUiTableVSb")
        .evaluateAll((nodes) => {
          return nodes.some((node) => {
            const scrollHeight = Number(node.scrollHeight || 0);
            const clientHeight = Number(node.clientHeight || 0);
            return scrollHeight > 0 && clientHeight >= 0;
          });
        })
        .catch(() => false);

      if (hasTableDataSignal) {
        return true;
      }
    }

    return false;
  }, timeoutMs, 250).then(() => true).catch(() => false);

  if (!ready) {
    const preview = await collectAppTablePreview(page);
    throw new Error(`Open in App PO table data did not become ready. Preview: ${JSON.stringify(preview)}`);
  }
}

async function applyPoDecisionInApp(appPage, entry, timeoutMs, options = {}) {
  const po = entry.po;
  const decision = entry.decision;
  const uiDecision = resolvePoDecisionUiValue(decision);
  const tableSelectors = [
    "tr[role='row'][aria-level='1']",
    "[id*='table-rows-row0']",
    "tbody tr[role='row']",
  ];

  log("Processing PO decision.", {
    po,
    decision,
    restartAtTop: options.restartAtTop !== false,
  });

  try {
    await waitForAny(appPage, tableSelectors, Math.min(timeoutMs, 30000));
    await waitFor(async () => {
      return (await countVisibleRowsByLevel(appPage, "1")) > 0;
    }, Math.min(timeoutMs, 30000), 300);
  } catch (error) {
    const preview = await collectAppTablePreview(appPage);
    throw new Error(`Open in App page did not expose the PO table for PO ${po}. Preview: ${JSON.stringify(preview)}. Root error: ${error.message || error}`);
  }

  const parentRow = await findPoRowByLevel(appPage, po, "1", {
    allowScroll: true,
    restartAtTop: options.restartAtTop !== false,
  });
  if (!parentRow) {
    const preview = await collectAppTablePreview(appPage);
    throw new Error(`PO row was not found for PO ${po}. Preview: ${JSON.stringify(preview)}`);
  }

  const treeIcon = parentRow.locator("span.sapUiTableTreeIcon[role='button']").first();
  let activeDecisionInput = null;
  let processingError = null;
  try {
    const expanded = await parentRow.getAttribute("aria-expanded").catch(() => "");
    if (expanded !== "true") {
      await treeIcon.click();
    }

    await waitFor(async () => {
      const attr = await parentRow.getAttribute("aria-expanded").catch(() => "");
      return attr === "true";
    }, 10000, 250);
    await pageWait(appPage, 250);
    await ensurePoDecisionChildEditorInViewport(parentRow, appPage, po);

    if (!initialPoDecisionElementMapCaptured) {
      await captureAndPersistPoDecisionElementMap(appPage, po, "initial").catch(() => {});
      initialPoDecisionElementMapCaptured = true;
    }

    let editor = await waitForPoDecisionEditor(appPage, po, 3500);
    if (!editor) {
      const elementMapPath = await captureAndPersistPoDecisionElementMap(appPage, po, "editor-not-found").catch(() => "");
      const preview = await collectAppTablePreview(appPage);
      throw new Error(
        `No enabled Decision editor was found in any visible row for PO ${po}. ` +
        `Element map: ${elementMapPath || "not written"}. Preview: ${JSON.stringify(preview)}`
      );
    }

    let decisionRow = editor.row;
    let decisionCell = editor.decisionCell;
    let decisionInput = editor.decisionInput;
    let decisionArrow = editor.decisionArrow;
    activeDecisionInput = decisionInput;
    let ui5Commit = null;
    for (let directAttempt = 1; directAttempt <= 3; directAttempt += 1) {
      ui5Commit = await commitPoDecisionUi5Selection(decisionInput, uiDecision, po);
      if (ui5Commit.verified) break;
      await pageWait(appPage, 100);
      const refreshedEditor = await waitForPoDecisionEditor(appPage, po, 1500);
      if (!refreshedEditor) continue;
      editor = refreshedEditor;
      decisionRow = editor.row;
      decisionCell = editor.decisionCell;
      decisionInput = editor.decisionInput;
      decisionArrow = editor.decisionArrow;
      activeDecisionInput = decisionInput;
    }

    let optionResult = {
      selected: ui5Commit?.selectedItemText || ui5Commit?.controlValue || uiDecision,
      availableOptions: ui5Commit?.availableOptions || [],
    };
    let confirmation = ui5Commit?.verified
      ? {
          verified: true,
          observedValue:
            ui5Commit.selectedItemText || ui5Commit.controlValue || uiDecision,
          verificationMode: "ui5-combobox-direct-readback",
          ui5ControlState: ui5Commit,
        }
      : null;

    if (!confirmation) {
      if (await decisionArrow.isVisible().catch(() => false)) {
        await decisionArrow.click({ timeout: 2500 });
      } else if (await decisionInput.isVisible().catch(() => false)) {
        await decisionInput.click({ timeout: 2500 });
        await decisionInput.press("Alt+ArrowDown").catch(() => {});
      } else {
        throw new Error(`Decision editor for PO ${po} has no visible input or dropdown trigger.`);
      }

      optionResult = await selectExactPoDecisionOption(editor, uiDecision, 6000);
      ui5Commit = await commitPoDecisionUi5Selection(decisionInput, uiDecision, po);
      await pageWait(appPage, 250);
      confirmation = await confirmDecisionValue(
        decisionInput,
        decisionCell,
        uiDecision,
        5000
      );
    }
    if (!confirmation.verified) {
      throw new Error(
        `Decision value ${uiDecision} did not commit for PO ${po}; ` +
        `the Decision input still shows ${confirmation.observedValue || "blank"}.`
      );
    }

    log("PO decision selected and echoed by the Decision control.", {
      po,
      decisionRequested: decision,
      decisionSelected: confirmation.observedValue,
      editorColumn: editor.columnRole,
      verificationMode: confirmation.verificationMode,
    });

    return {
      po,
      decisionRequested: decision,
      decisionSelected: confirmation.observedValue,
      selectionVerified: true,
      verificationMode: confirmation.verificationMode,
      availableOptions: optionResult.availableOptions,
      editorColumn: editor.columnRole,
      ui5Commit,
      rowLevel: editor.rowLevel || await decisionRow.getAttribute("aria-level").catch(() => ""),
      parentExpanded: true,
      parentRetainedForViewportBatch: options.collapseParentAfterSelection === false,
    };
  } catch (error) {
    processingError = error;
    throw error;
  } finally {
    await closeOpenPoDecisionPopup(appPage, activeDecisionInput).catch(() => {});
    if (options.collapseParentAfterSelection !== false) {
      try {
        await collapsePoDecisionParentRow(parentRow, 6000);
      } catch (collapseError) {
        if (!processingError) {
          throw collapseError;
        }
        log("PO parent row could not be collapsed after a failed selection attempt.", {
          po,
          error: collapseError.message || "collapse failed",
        });
      }
    }
  }
}

async function ensurePoDecisionChildEditorInViewport(parentRow, appPage, po) {
  const positioning = await parentRow.evaluate((row) => {
    const core = globalThis.sap?.ui?.getCore?.();
    const tableNode = row.closest(".sapUiTable");
    const table = tableNode?.id && core?.byId ? core.byId(tableNode.id) : null;
    const rowControl = row.id && core?.byId ? core.byId(row.id) : null;
    const rowIndex = Number(rowControl?.getIndex?.());
    if (
      !table ||
      typeof table.getFirstVisibleRow !== "function" ||
      typeof table.getVisibleRowCount !== "function" ||
      typeof table.setFirstVisibleRow !== "function" ||
      !Number.isFinite(rowIndex)
    ) {
      return { positioned: false, reason: "ui5-table-api-unavailable" };
    }

    const firstVisibleRow = Math.max(0, Number(table.getFirstVisibleRow()) || 0);
    const visibleRowCount = Math.max(1, Number(table.getVisibleRowCount()) || 1);
    const lastVisibleRow = firstVisibleRow + visibleRowCount - 1;
    if (rowIndex + 1 <= lastVisibleRow) {
      return {
        positioned: false,
        reason: "child-slot-already-visible",
        rowIndex,
        firstVisibleRow,
        visibleRowCount,
      };
    }

    const nextFirstVisibleRow = Math.max(0, rowIndex - visibleRowCount + 2);
    table.setFirstVisibleRow(nextFirstVisibleRow);
    return {
      positioned: true,
      method: "ui5-child-slot-position",
      rowIndex,
      firstVisibleRow,
      nextFirstVisibleRow,
      visibleRowCount,
    };
  }).catch(() => ({ positioned: false, reason: "position-evaluation-failed" }));

  if (positioning.positioned) {
    await pageWait(appPage, 300);
    log("PO Decision child row moved into the visible editor viewport.", {
      po,
      rowIndex: positioning.rowIndex,
      from: positioning.firstVisibleRow,
      to: positioning.nextFirstVisibleRow,
    });
  }
  return positioning;
}

async function waitForPoDecisionEditor(appPage, po, timeoutMs, options = {}) {
  let editor = null;
  const found = await waitFor(async () => {
    editor = await findPoDecisionEditor(appPage, po, options);
    return Boolean(editor);
  }, timeoutMs, 250).then(() => true).catch(() => false);
  return found ? editor : null;
}

async function findPoDecisionEditor(appPage, po, options = {}) {
  const normalizedPo = normalizePoValue(po);
  for (const target of listSearchTargets(appPage)) {
    const snapshot = await target.evaluate(
      ({ expectedPo, allowDisabled, allowTextOnly, requiredRowLevel }) => {
        const normalizePo = (value) => {
          const normalized = String(value ?? "")
            .trim()
            .toUpperCase()
            .replace(/\s+/g, "")
            .replace(/^O/, "0");
          return /^\d+(\.0+)?$/.test(normalized)
            ? normalized.replace(/\.0+$/, "")
            : normalized;
        };
        const normalizeText = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
        const isVisible = (node) => {
          if (!(node instanceof Element)) return false;
          const rect = node.getBoundingClientRect();
          const style = getComputedStyle(node);
          return rect.width > 0 && rect.height > 0 &&
            style.display !== "none" && style.visibility !== "hidden";
        };
        const readPo = (row) => {
          const selectors = [
            "td[data-sap-ui-colid*='POContractNumber'] .sapUiCompSmartFieldValue",
            "td[data-sap-ui-colid*='POContractNumber'] input",
            "td[aria-colindex='2'] .sapUiCompSmartFieldValue",
            "td[aria-colindex='2'] input",
          ];
          for (const selector of selectors) {
            const node = row.querySelector(selector);
            const value = node && "value" in node ? node.value : node?.textContent;
            const normalized = normalizePo(value);
            if (normalized) return normalized;
          }
          return normalizePo(row.textContent);
        };
        const rows = Array.from(document.querySelectorAll("tr[role='row']"));
        for (const row of rows) {
          if (!row.id || !isVisible(row) || readPo(row) !== expectedPo) continue;
          const rowLevel = row.getAttribute("aria-level") || "";
          if (requiredRowLevel && rowLevel !== requiredRowLevel) continue;
          const semanticCells = Array.from(row.querySelectorAll([
            "td[data-sap-ui-colid*='decision_ID']",
            "td[data-sap-ui-colid*='decision']",
            "[role='gridcell'][data-sap-ui-colid*='decision_ID']",
            "[role='gridcell'][data-sap-ui-colid*='decision']",
          ].join(", ")));
          const cells = semanticCells.length > 0
            ? semanticCells
            : Array.from(row.querySelectorAll("td, [role='gridcell']"));
          for (const decisionCell of cells) {
            if (!decisionCell.id || !isVisible(decisionCell)) continue;
            const decisionInput = decisionCell.querySelector(
              "input[role='combobox'], input[aria-haspopup='dialog'], input[aria-haspopup='listbox']"
            );
            const decisionArrow = decisionCell.querySelector([
              "span[role='button'][aria-label='Select Options']",
              "button[aria-label='Select Options']",
              ".sapMInputBaseIcon[role='button']",
            ].join(", "));
            const inputUsable = decisionInput && isVisible(decisionInput) && (
              allowDisabled || (
                !decisionInput.disabled &&
                decisionInput.getAttribute("aria-disabled") !== "true"
              )
            );
            const arrowUsable = decisionArrow && isVisible(decisionArrow) && (
              allowDisabled || decisionArrow.getAttribute("aria-disabled") !== "true"
            );
            const columnId = decisionCell.getAttribute("data-sap-ui-colid") || "";
            const labelledBy = decisionInput?.getAttribute("aria-labelledby") || "";
            const semanticText = `${columnId} ${labelledBy}`.toLowerCase();
            const cellText = normalizeText(decisionCell.innerText || decisionCell.textContent);
            const textOnlyDecision = allowTextOnly && /^(accept|reject)$/i.test(cellText);
            if (!inputUsable && !arrowUsable && !textOnlyDecision) continue;
            return {
              rowId: row.id,
              rowLevel,
              decisionCellId: decisionCell.id,
              decisionInputId: decisionInput?.id || "",
              decisionArrowId: decisionArrow?.id || "",
              decisionColumnId: columnId,
              columnRole: semanticText.includes("decision") ? "Decision" : "PO row combobox",
              observedPo: readPo(row),
            };
          }
        }
        return null;
      },
      {
        expectedPo: normalizedPo,
        allowDisabled: options.allowDisabled === true,
        allowTextOnly: options.allowTextOnly === true,
        requiredRowLevel: String(options.requiredRowLevel || ""),
      }
    ).catch(() => null);
    if (!snapshot) continue;

    const exactIdSelector = (id) => {
      const escaped = String(id || "")
        .replace(/\\/g, "\\\\")
        .replace(/"/g, '\\"');
      return `[id="${escaped}"]`;
    };
    const row = target.locator(exactIdSelector(snapshot.rowId)).first();
    const decisionCell = target.locator(exactIdSelector(snapshot.decisionCellId)).first();
    const decisionInput = snapshot.decisionInputId
      ? target.locator(exactIdSelector(snapshot.decisionInputId)).first()
      : decisionCell.locator("input[role='combobox'], input[aria-haspopup]").first();
    const decisionArrow = snapshot.decisionArrowId
      ? target.locator(exactIdSelector(snapshot.decisionArrowId)).first()
      : decisionCell.locator(
          "span[role='button'][aria-label='Select Options'], button[aria-label='Select Options']"
        ).first();
    return {
      target,
      row,
      decisionCell,
      decisionInput,
      decisionArrow,
      columnRole: snapshot.columnRole,
      decisionColumnId: snapshot.decisionColumnId,
      atomicDomSnapshot: true,
      observedPo: snapshot.observedPo,
      rowLevel: snapshot.rowLevel,
    };
  }
  return null;
}

async function selectExactPoDecisionOption(editor, desiredValue, timeoutMs) {
  const { target, decisionInput } = editor;
  const comboBoxId = await decisionInput.evaluate((node) => {
    return node.closest(".sapMComboBox, .sapMComboBoxBase")?.id ||
      String(node.id || "").replace(/-inner$/, "");
  }).catch(() => "");
  const expectedPopupId = comboBoxId ? `${comboBoxId}-popup-list-listUl` : "";
  let popup = null;
  await waitFor(async () => {
    const popupSelector = expectedPopupId
      ? `[id="${expectedPopupId}"][role='listbox']`
      : "ul[role='listbox'][aria-multiselectable='false']";
    const candidates = target.locator(popupSelector);
    const count = await candidates.count().catch(() => 0);
    for (let index = 0; index < count; index += 1) {
      const candidate = candidates.nth(index);
      if (await candidate.isVisible().catch(() => false)) {
        popup = candidate;
        return true;
      }
    }
    return false;
  }, timeoutMs, 100);

  const options = popup.locator("li[role='option']");
  const optionCount = await options.count().catch(() => 0);
  const availableOptions = [];
  let exactOption = null;
  for (let index = 0; index < optionCount; index += 1) {
    const option = options.nth(index);
    if (!await option.isVisible().catch(() => false)) {
      continue;
    }
    const optionText = normalizeSnippet(await option.innerText().catch(() => ""), 120);
    if (optionText) {
      availableOptions.push(optionText);
    }
    if (optionTextsEqualIgnoreCase(optionText, desiredValue)) {
      exactOption = option;
    }
  }
  if (!exactOption) {
    throw new Error(
      `Decision option ${desiredValue} was not found. ` +
      `Available options: ${availableOptions.join(", ") || "none"}.`
    );
  }
  await exactOption.scrollIntoViewIfNeeded().catch(() => {});
  await exactOption.click();

  let observedValue = "";
  const committed = await waitFor(async () => {
    observedValue = normalizeSnippet(await decisionInput.inputValue().catch(() => ""), 120);
    return resolvePoDecisionUiValue(observedValue) === resolvePoDecisionUiValue(desiredValue);
  }, timeoutMs, 100).then(() => true).catch(() => false);
  if (!committed) {
    throw new Error(
      `Decision option ${desiredValue} was clicked but did not commit. ` +
      `Observed Decision value: ${observedValue || "blank"}. ` +
      `Available options: ${availableOptions.join(", ") || "none"}.`
    );
  }

  return { selected: observedValue, availableOptions };
}

async function commitPoDecisionUi5Selection(decisionInput, desiredValue, expectedPo = "") {
  if (!decisionInput) {
    return { supported: false, verified: false, reason: "missing-input" };
  }
  return await decisionInput.evaluate((node, payload) => {
    const expected = payload.expected;
    const normalize = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
    const normalizePo = (value) => {
      const normalized = String(value ?? "")
        .trim()
        .toUpperCase()
        .replace(/\s+/g, "")
        .replace(/^O/, "0");
      return /^\d+(\.0+)?$/.test(normalized)
        ? normalized.replace(/\.0+$/, "")
        : normalized;
    };
    const normalizeDecision = (value) => {
      const normalized = normalize(value).toLowerCase();
      if (["accept", "resolve", "resolved"].includes(normalized)) return "Accept";
      if (normalized === "reject") return "Reject";
      return normalize(value);
    };
    const row = node.closest("tr[role='row']");
    const poNode = row?.querySelector(
      "td[data-sap-ui-colid*='POContractNumber'], td[aria-colindex='2']"
    );
    const observedPo = normalizePo(
      poNode && "value" in poNode ? poNode.value : poNode?.textContent
    );
    const normalizedExpectedPo = normalizePo(payload.expectedPo);
    if (normalizedExpectedPo && observedPo !== normalizedExpectedPo) {
      return {
        supported: false,
        verified: false,
        reason: "virtual-row-po-mismatch",
        observedPo,
        expectedPo: normalizedExpectedPo,
      };
    }
    const core = globalThis.sap?.ui?.getCore?.();
    const comboNode = node.closest(".sapMComboBox, .sapMComboBoxBase");
    const combo = comboNode?.id && core?.byId ? core.byId(comboNode.id) : null;
    if (!combo) {
      return { supported: false, verified: false, reason: "ui5-combobox-not-found" };
    }
    const items = typeof combo.getItems === "function" ? combo.getItems() : [];
    const selectedItem = items.find((item) => {
      return normalizeDecision(item?.getText?.()) === normalizeDecision(expected);
    });
    if (!selectedItem) {
      return {
        supported: true,
        verified: false,
        reason: "exact-ui5-item-not-found",
        availableOptions: items.map((item) => normalize(item?.getText?.())).filter(Boolean),
      };
    }

    if (typeof combo.setSelectedItem === "function") combo.setSelectedItem(selectedItem);
    if (typeof combo.setSelectedKey === "function" && typeof selectedItem.getKey === "function") {
      combo.setSelectedKey(selectedItem.getKey());
    }
    if (typeof combo.setValue === "function") combo.setValue(normalize(expected));
    if (typeof combo.fireSelectionChange === "function") {
      combo.fireSelectionChange({ selectedItem });
    }
    if (typeof combo.fireChange === "function") {
      combo.fireChange({ value: normalize(expected), itemPressed: true });
    }
    core?.applyChanges?.();

    const controlValue = normalize(combo.getValue?.());
    const selectedItemText = normalize(combo.getSelectedItem?.()?.getText?.());
    const valueBinding = combo.getBinding?.("value");
    const valueBindingValue = normalize(valueBinding?.getValue?.());
    const expectedDecision = normalizeDecision(expected);
    const controlDecision = normalizeDecision(controlValue || selectedItemText);
    const selectedDecision = normalizeDecision(selectedItemText || controlValue);
    const bindingDecision = normalizeDecision(valueBindingValue);
    const bindingVerified = !["Accept", "Reject"].includes(bindingDecision) ||
      bindingDecision === expectedDecision;
    return {
      supported: true,
      verified: controlDecision === expectedDecision &&
        selectedDecision === expectedDecision &&
        bindingVerified,
      controlValue,
      selectedItemText,
      selectedKey: normalize(combo.getSelectedKey?.()),
      valueBindingValue,
      observedPo,
      availableOptions: items.map((item) => normalize(item?.getText?.())).filter(Boolean),
    };
  }, { expected: desiredValue, expectedPo }).catch((error) => ({
    supported: false,
    verified: false,
    reason: error.message || "ui5-commit-evaluation-failed",
  }));
}

async function closeOpenPoDecisionPopup(appPage, decisionInput) {
  if (!decisionInput) {
    return { closed: false, reason: "no-decision-input" };
  }

  const expanded = await decisionInput.getAttribute("aria-expanded").catch(() => "");
  if (expanded !== "true") {
    return { closed: false, reason: "already-closed" };
  }

  await decisionInput.press("Escape").catch(() => {});
  const closed = await waitFor(async () => {
    return await decisionInput.getAttribute("aria-expanded").catch(() => "") !== "true";
  }, 2000, 100).then(() => true).catch(() => false);
  if (!closed) {
    await appPage.keyboard.press("Escape").catch(() => {});
  }
  return { closed: true, reason: closed ? "input-escape" : "page-escape" };
}

async function collapsePoDecisionParentRow(parentRow, timeoutMs) {
  const expanded = await parentRow.getAttribute("aria-expanded").catch(() => "");
  if (expanded !== "true") {
    return { collapsed: true, alreadyCollapsed: true };
  }

  const treeIcon = parentRow.locator("span.sapUiTableTreeIcon[role='button']").first();
  if (!await treeIcon.isVisible().catch(() => false)) {
    throw new Error("Expanded PO parent row has no visible collapse control.");
  }
  await treeIcon.click();
  await waitFor(async () => {
    return await parentRow.getAttribute("aria-expanded").catch(() => "") !== "true";
  }, timeoutMs, 100);
  return { collapsed: true, alreadyCollapsed: false };
}

async function waitForChildRow(appPage, parentRow, po, timeoutMs) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const matchingLevel2Row = await findPoRowByLevel(appPage, po, "2");
    if (matchingLevel2Row) {
      return matchingLevel2Row;
    }

    const siblingLevel2Row = parentRow.locator("xpath=following-sibling::tr[@role='row' and @aria-level='2' and not(contains(@class,'sapUiTableRowHidden'))][1]").first();
    if (await siblingLevel2Row.isVisible().catch(() => false)) {
      return siblingLevel2Row;
    }

    await pageWait(appPage, 300);
  }

  return null;
}

async function confirmDecisionValue(decisionInput, decisionCell, decision, timeoutMs) {
  const expectedValue = resolvePoDecisionUiValue(decision);
  let observedValue = "";
  let verificationMode = "";
  let ui5ControlState = null;
  const verified = await waitFor(async () => {
    const inputValue = normalizeSnippet(await decisionInput.inputValue().catch(() => ""), 120);
    ui5ControlState = await decisionInput.evaluate((node) => {
      const normalize = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
      const core = globalThis.sap?.ui?.getCore?.();
      const comboNode = node.closest(".sapMComboBox, .sapMComboBoxBase");
      const combo = comboNode?.id && core?.byId ? core.byId(comboNode.id) : null;
      if (!combo) return { supported: false };
      const valueBinding = combo.getBinding?.("value");
      return {
        supported: true,
        controlValue: normalize(combo.getValue?.()),
        selectedItemText: normalize(combo.getSelectedItem?.()?.getText?.()),
        selectedKey: normalize(combo.getSelectedKey?.()),
        valueBindingValue: normalize(valueBinding?.getValue?.()),
      };
    }).catch(() => ({ supported: false }));
    if (ui5ControlState?.supported) {
      const controlDecision = resolvePoDecisionUiValue(
        ui5ControlState.controlValue || ui5ControlState.selectedItemText
      );
      const selectedDecision = resolvePoDecisionUiValue(
        ui5ControlState.selectedItemText || ui5ControlState.controlValue
      );
      const bindingDecision = resolvePoDecisionUiValue(ui5ControlState.valueBindingValue);
      const bindingVerified = !["Accept", "Reject"].includes(bindingDecision) ||
        bindingDecision === expectedValue;
      observedValue = ui5ControlState.selectedItemText ||
        ui5ControlState.controlValue || inputValue;
      if (
        controlDecision === expectedValue &&
        selectedDecision === expectedValue &&
        bindingVerified
      ) {
        verificationMode = "ui5-combobox-control-readback";
        return true;
      }
    }

    const cellText = normalizeSnippet(await decisionCell.innerText().catch(() => ""), 120);
    observedValue = cellText || inputValue;
    if (resolvePoDecisionUiValue(cellText) === expectedValue) {
      verificationMode = "decision-cell-text";
      return true;
    }

    return false;
  }, timeoutMs, 100).then(() => true).catch(() => false);

  return {
    verified,
    observedValue,
    verificationMode,
    ui5ControlState,
  };
}

async function collectPoDecisionPageIdentity(appPage, caseNumber) {
  const expectedCaseNumber = String(caseNumber || "").trim();
  const evidence = [];
  for (const target of listSearchTargets(appPage)) {
    const targetEvidence = await target.evaluate(
      ({ expectedCase, overlaySelector }) => {
        const normalize = (value) => String(value || "").replace(/\s+/g, " ").trim();
        const headings = Array.from(document.querySelectorAll(
          "h1, h2, h3, h4, [role='heading'], .sapMTitle"
        ))
          .filter((node) => !node.closest(overlaySelector))
          .map((node) => normalize(node.textContent))
          .filter(Boolean)
          .slice(0, 40);
        const bodyClone = document.body?.cloneNode(true);
        if (bodyClone instanceof Element) {
          bodyClone.querySelectorAll(overlaySelector).forEach((node) => node.remove());
        }
        const pageText = normalize(bodyClone?.textContent).slice(0, 12000);
        const exactCasePattern = `Case Number: ${expectedCase}`.toLowerCase();
        const matchingHeading = headings.find((heading) => {
          return heading.toLowerCase().includes(expectedCase.toLowerCase());
        }) || "";
        return {
          targetUrl: location.href,
          matchingHeading,
          caseNumberVisible: Boolean(
            expectedCase &&
            (matchingHeading || pageText.toLowerCase().includes(exactCasePattern))
          ),
        };
      },
      {
        expectedCase: expectedCaseNumber,
        overlaySelector: AUTOMATION_OVERLAY_SELECTOR,
      }
    ).catch(() => null);
    if (targetEvidence) evidence.push(targetEvidence);
  }
  const matched = evidence.find((item) => item.caseNumberVisible) || null;
  return {
    pageUrl: appPage?.url?.() || "",
    pageTitle: await safeTitle(appPage),
    expectedCaseNumber,
    caseNumberVisible: Boolean(matched),
    matchingHeading: matched?.matchingHeading || "",
    matchedTargetUrl: matched?.targetUrl || "",
    capturedAt: new Date().toISOString(),
  };
}

async function collectPoDecisionTableInventory(
  appPage,
  expectedPos,
  options = {}
) {
  const normalizedExpectedPos = Array.from(new Set(
    (Array.isArray(expectedPos) ? expectedPos : [])
      .map((po) => normalizePoValue(po))
      .filter(Boolean)
  ));
  const pageParentPos = [];
  const seenPos = new Set();
  for (const po of Array.isArray(options.seedPos) ? options.seedPos : []) {
    const normalizedPo = normalizePoValue(po);
    if (!normalizedPo || seenPos.has(normalizedPo)) continue;
    seenPos.add(normalizedPo);
    pageParentPos.push(normalizedPo);
  }

  const maxAttempts = Math.max(1, Math.min(4, Number(options.maxAttempts) || 1));
  const retryDelayMs = Math.max(250, Number(options.retryDelayMs) || 900);
  let collectionAttempts = 0;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    collectionAttempts = attempt;
    const passPos = await collectScrollablePoSequence(appPage, "1").catch(() => []);
    for (const po of passPos) {
      const normalizedPo = normalizePoValue(po);
      if (!normalizedPo || seenPos.has(normalizedPo)) continue;
      seenPos.add(normalizedPo);
      pageParentPos.push(normalizedPo);
    }

    const missingExpectedPos = normalizedExpectedPos.filter((po) => !seenPos.has(po));
    if (missingExpectedPos.length === 0) break;
    if (attempt < maxAttempts) {
      await pageWait(appPage, retryDelayMs * attempt);
    }
  }

  await scrollTableToTop(appPage, "1").catch(() => {});
  const missingExpectedPos = normalizedExpectedPos.filter((po) => !seenPos.has(po));
  return {
    expectedPoCount: normalizedExpectedPos.length,
    pageParentPoCount: pageParentPos.length,
    expectedPos: normalizedExpectedPos,
    pageParentPos,
    missingExpectedPos,
    complete: missingExpectedPos.length === 0,
    collectionAttempts,
    capturedAt: new Date().toISOString(),
  };
}

async function readPoDecisionViewportBatchFromRealDom(
  appPage,
  entries,
  options = {}
) {
  const requestedEntries = (Array.isArray(entries) ? entries : [])
    .map((entry) => ({
      rowIndex: Number(entry?.rowIndex || 0),
      po: normalizePoValue(entry?.po),
      decision: resolvePoDecisionUiValue(entry?.decision),
    }))
    .filter((entry) => entry.po && ["Accept", "Reject"].includes(entry.decision));
  if (requestedEntries.length === 0) {
    return {
      supported: true,
      complete: false,
      reason: "empty-readback-batch",
      outcomes: [],
      missingPos: [],
      elapsedMs: 0,
    };
  }
  if (requestedEntries.length > PO_DECISION_VIEWPORT_BATCH_SIZE) {
    throw new Error(
      `PO Decision DOM readback received ${requestedEntries.length} rows; maximum is ` +
      `${PO_DECISION_VIEWPORT_BATCH_SIZE}.`
    );
  }

  const preferredParentIndex = Math.max(0, Number(options.preferredParentIndex) || 0);
  const hardTimeoutMs = Math.max(
    4000,
    Math.min(15000, Number(options.timeoutMs) || 12000)
  );
  let bestResult = null;

  for (const target of listSearchTargets(appPage)) {
    const result = await target.evaluate(async (payload) => {
      const {
        requested,
        preferredParentIndex: preferredIndex,
        hardTimeoutMs: deadlineMs,
        supportedRowLevels,
      } = payload;
      const supportedLevels = new Set(
        Array.isArray(supportedRowLevels) && supportedRowLevels.length > 0
          ? supportedRowLevels.map((value) => String(value))
          : ["1", "2"]
      );
      const startedAt = Date.now();
      const deadlineAt = startedAt + deadlineMs;
      const timedOut = () => Date.now() >= deadlineAt;
      const normalizePo = (value) => {
        const normalized = String(value ?? "")
          .trim()
          .toUpperCase()
          .replace(/\s+/g, "")
          .replace(/^O/, "0");
        return /^\d+(\.0+)?$/.test(normalized)
          ? normalized.replace(/\.0+$/, "")
          : normalized;
      };
      const normalizeText = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
      const normalizeDecision = (value) => {
        const normalized = normalizeText(value).toLowerCase();
        if (["accept", "resolve", "resolved"].includes(normalized)) return "Accept";
        if (normalized === "reject") return "Reject";
        const hasAccept = /\baccept\b/i.test(normalized);
        const hasReject = /\breject\b/i.test(normalized);
        if (hasAccept && !hasReject) return "Accept";
        if (hasReject && !hasAccept) return "Reject";
        return normalizeText(value);
      };
      const isVisible = (node) => {
        if (!node || !(node instanceof Element)) return false;
        const rect = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        return node.isConnected &&
          node.getClientRects().length > 0 &&
          rect.width > 0 &&
          rect.height > 0 &&
          style.display !== "none" &&
          style.visibility !== "hidden";
      };
      const waitForRender = async (delayMs = 45) => {
        await Promise.race([
          new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
          new Promise((resolve) => setTimeout(resolve, 250)),
        ]);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      };
      const readPo = (row) => {
        const selectors = [
          "td[data-sap-ui-colid*='POContractNumber'] .sapUiCompSmartFieldValue",
          "td[data-sap-ui-colid*='POContractNumber'] input",
          "td[aria-colindex='2'] .sapUiCompSmartFieldValue",
          "td[aria-colindex='2'] input",
          "td[data-sap-ui-colid*='POContractNumber']",
          "td[aria-colindex='2']",
        ];
        for (const selector of selectors) {
          const node = row.querySelector(selector);
          const value = node && "value" in node ? node.value : node?.textContent;
          const po = normalizePo(value);
          if (po) return po;
        }
        const rowText = normalizeText(row.textContent);
        return requested.find((entry) => rowText.includes(entry.po))?.po || "";
      };
      const decisionOutcomeFromRow = (row, entry, core) => {
        const decisionCell = row.querySelector([
          "td[data-sap-ui-colid*='decision_ID']",
          "td[data-sap-ui-colid*='decision']",
          "[role='gridcell'][data-sap-ui-colid*='decision_ID']",
          "[role='gridcell'][data-sap-ui-colid*='decision']",
        ].join(", "));
        if (!decisionCell || !isVisible(decisionCell)) {
          return {
            rowIndex: entry.rowIndex,
            po: entry.po,
            requestedDecision: entry.decision,
            observedDecision: "",
            verified: false,
            verificationMode: "",
            error: "Visible PO child row has no semantic Decision cell.",
          };
        }

        const input = decisionCell.querySelector(
          "input[role='combobox'], input[aria-haspopup='dialog'], input[aria-haspopup='listbox']"
        );
        const comboNode = decisionCell.querySelector(".sapMComboBox, .sapMComboBoxBase");
        const comboId = comboNode?.id || String(input?.id || "").replace(/-inner$/, "");
        const combo = comboId && core?.byId ? core.byId(comboId) : null;
        const inputValue = normalizeText(input && "value" in input ? input.value : "");
        const cellText = normalizeText(decisionCell.innerText || decisionCell.textContent);
        const controlValue = normalizeText(combo?.getValue?.());
        const selectedItemText = normalizeText(combo?.getSelectedItem?.()?.getText?.());
        const selectedKey = normalizeText(combo?.getSelectedKey?.());
        const valueBinding = combo?.getBinding?.("value");
        const selectedKeyBinding = combo?.getBinding?.("selectedKey");
        const valueBindingValue = normalizeText(valueBinding?.getValue?.());
        const selectedKeyBindingValue = normalizeText(selectedKeyBinding?.getValue?.());
        const domInputDecision = normalizeDecision(inputValue);
        const domCellDecision = normalizeDecision(cellText);
        const controlDecision = normalizeDecision(selectedItemText || controlValue);
        const bindingDecision = normalizeDecision(valueBindingValue);
        const domVerified = [domInputDecision, domCellDecision].includes(entry.decision);
        const hasControlDecision = ["Accept", "Reject"].includes(controlDecision);
        const bindingVerified = !["Accept", "Reject"].includes(bindingDecision) ||
          bindingDecision === entry.decision;
        const controlVerified = !combo || !hasControlDecision
          ? domVerified
          : controlDecision === entry.decision && bindingVerified;
        const observedDecision = [controlDecision, domInputDecision, domCellDecision]
          .find((value) => ["Accept", "Reject"].includes(value)) || "";
        const observedPo = readPo(row);
        const rowLevel = row.getAttribute("aria-level") || "";
        const decisionColumnId = decisionCell.getAttribute("data-sap-ui-colid") || "";
        const decisionAriaColumnIndex = decisionCell.getAttribute("aria-colindex") || "";
        const semanticDecisionColumn = /decision/i.test(decisionColumnId);
        const hasEditableDecisionControl = Boolean(input || combo);
        const supportedRowLevel = supportedLevels.has(rowLevel) && (
          rowLevel !== "1" || hasEditableDecisionControl
        );
        const verified = Boolean(
          supportedRowLevel &&
          observedPo === entry.po &&
          semanticDecisionColumn &&
          domVerified &&
          controlVerified &&
          observedDecision === entry.decision
        );
        const context = combo?.getBindingContext?.();
        let error = "";
        if (!verified) {
          if (!supportedRowLevel) {
            error = rowLevel === "1" && !hasEditableDecisionControl
              ? "PO parent row has no editable Decision control."
              : `Decision was read from unsupported row level ${rowLevel || "unknown"}.`;
          } else if (observedPo !== entry.po) {
            error = `PO DOM identity mismatch: expected ${entry.po}, observed ${observedPo || "blank"}.`;
          } else if (!semanticDecisionColumn) {
            error = `PO ${entry.po} value was not read from the semantic Decision column.`;
          } else if (!domVerified) {
            error = `Real DOM showed ${domInputDecision || domCellDecision || "blank"}, expected ${entry.decision}.`;
          } else {
            error = `UI5 Decision control showed ${controlDecision || observedDecision || "blank"}, expected ${entry.decision}.`;
          }
        }
        return {
          rowIndex: entry.rowIndex,
          po: entry.po,
          requestedDecision: entry.decision,
          observedDecision,
          verified,
          verificationMode: combo && hasControlDecision
            ? "ui5-combobox-batch-dom-readback"
            : "decision-cell-batch-dom-readback",
          error,
          domIdentity: {
            rowId: row.id || "",
            rowLevel,
            observedPo,
            decisionCellId: decisionCell.id || "",
            decisionInputId: input?.id || "",
            decisionColumnId,
            decisionAriaColumnIndex,
            columnRole: semanticDecisionColumn ? "Decision" : "",
            hasEditableDecisionControl,
            inputValue,
            cellText,
            controlValue,
            selectedItemText,
            selectedKey,
            valueBindingValue,
            selectedKeyBindingValue,
            contextPath: String(context?.getPath?.() || ""),
            bindingProperty: String(
              valueBinding?.getPath?.() || selectedKeyBinding?.getPath?.() || ""
            ),
          },
        };
      };
      const buildScanPositions = (preferred, maxFirstVisibleRow, step) => {
        const clamp = (value) => Math.min(
          maxFirstVisibleRow,
          Math.max(0, Number(value) || 0)
        );
        const positions = [
          clamp(preferred),
          clamp(preferred - 1),
          clamp(preferred + step),
          maxFirstVisibleRow,
          0,
        ];
        for (let position = 0; position <= maxFirstVisibleRow; position += step) {
          positions.push(clamp(position));
        }
        positions.push(maxFirstVisibleRow);
        return Array.from(new Set(positions)).slice(0, 24);
      };

      const core = globalThis.sap?.ui?.getCore?.();
      const tableNodes = Array.from(document.querySelectorAll(
        "#__xmlview3--table, [id$='--table'].sapUiTable, .sapUiTable"
      )).filter((tableNode) => {
        return isVisible(tableNode) && Boolean(tableNode.querySelector(
          "[data-sap-ui-colid*='decision_ID'], [data-sap-ui-colid*='decision'], [id*='decision_ID']"
        ));
      });

      for (const tableNode of tableNodes) {
        const table = tableNode.id && core?.byId ? core.byId(tableNode.id) : null;
        const binding = table?.getBinding?.("rows") || null;
        if (
          !table ||
          !binding ||
          typeof table.getFirstVisibleRow !== "function" ||
          typeof table.setFirstVisibleRow !== "function" ||
          typeof table.expand !== "function" ||
          typeof table.collapseAll !== "function"
        ) continue;

        const cleanup = async () => {
          try {
            table.collapseAll();
            core?.applyChanges?.();
            const currentLength = Math.max(0, Number(binding.getLength?.()) || 0);
            const currentVisibleCount = Math.max(1, Number(table.getVisibleRowCount?.()) || 10);
            const currentMaxFirst = Math.max(0, currentLength - currentVisibleCount);
            table.setFirstVisibleRow(Math.min(currentMaxFirst, Math.max(0, preferredIndex)));
            core?.applyChanges?.();
            await waitForRender(25);
          } catch {
            // Best-effort cleanup; the Node-side caller also collapses before the next batch.
          }
        };

        table.collapseAll();
        core?.applyChanges?.();
        await waitForRender(60);
        const bindingLength = Math.max(0, Number(binding.getLength?.()) || 0);
        const visibleRowCount = Math.max(1, Number(table.getVisibleRowCount?.()) || 10);
        const maxFirstVisibleRow = Math.max(0, bindingLength - visibleRowCount);
        const scanStep = Math.max(1, visibleRowCount - 1);
        const requestedByPo = new Map(requested.map((entry) => [entry.po, entry]));
        const parentPlansByPo = new Map();
        const parentOutcomesByPo = new Map();
        const scannedParentPositions = [];
        const visitedParentPositions = new Set();
        let parentStagnantCount = 0;

        for (const position of buildScanPositions(preferredIndex, maxFirstVisibleRow, scanStep)) {
          if (timedOut() || parentPlansByPo.size === requested.length) break;
          table.setFirstVisibleRow(position);
          core?.applyChanges?.();
          await waitForRender();
          const appliedPosition = Math.max(0, Number(table.getFirstVisibleRow()) || 0);
          if (visitedParentPositions.has(appliedPosition)) {
            parentStagnantCount += 1;
            if (parentStagnantCount >= 3 && appliedPosition === maxFirstVisibleRow) break;
            continue;
          }
          parentStagnantCount = 0;
          visitedParentPositions.add(appliedPosition);
          scannedParentPositions.push(appliedPosition);
          const parentRows = Array.from(
            tableNode.querySelectorAll("tr[role='row'][aria-level='1']")
          ).filter(isVisible);
          for (const row of parentRows) {
            const po = readPo(row);
            if (!requestedByPo.has(po) || parentPlansByPo.has(po)) continue;
            const entry = requestedByPo.get(po);
            const rowControl = row.id && core?.byId ? core.byId(row.id) : null;
            const rowIndex = Number(rowControl?.getIndex?.());
            if (!Number.isFinite(rowIndex) || rowIndex < 0) continue;
            parentPlansByPo.set(po, { po, rowIndex });
            parentOutcomesByPo.set(po, decisionOutcomeFromRow(row, entry, core));
          }
        }

        const missingParentPos = requested
          .map((entry) => entry.po)
          .filter((po) => !parentPlansByPo.has(po));
        if (missingParentPos.length > 0 || timedOut()) {
          await cleanup();
          return {
            supported: true,
            complete: false,
            timedOut: timedOut(),
            reason: timedOut() ? "parent-scan-timeout" : "parent-row-not-found",
            tableId: tableNode.id,
            bindingLength,
            visibleRowCount,
            preferredParentIndex: preferredIndex,
            scannedParentPositions,
            scannedChildPositions: [],
            missingPos: missingParentPos,
            outcomes: requested.map((entry) => ({
              rowIndex: entry.rowIndex,
              po: entry.po,
              requestedDecision: entry.decision,
              observedDecision: "",
              verified: false,
              verificationMode: "",
              error: missingParentPos.includes(entry.po)
                ? "PO parent row was not found during the bounded batch scan."
                : "The bounded batch scan timed out before DOM readback.",
            })),
            elapsedMs: Date.now() - startedAt,
          };
        }

        const outcomesByPo = new Map(parentOutcomesByPo);
        const orderedPlans = Array.from(parentPlansByPo.values())
          .filter((plan) => outcomesByPo.get(plan.po)?.verified !== true)
          .sort((left, right) => right.rowIndex - left.rowIndex);
        if (orderedPlans.length === 0) {
          const outcomes = requested.map((entry) => outcomesByPo.get(entry.po));
          await cleanup();
          return {
            supported: true,
            complete: true,
            timedOut: false,
            reason: "parent-decision-controls-verified",
            tableId: tableNode.id,
            bindingLength,
            expandedBindingLength: bindingLength,
            visibleRowCount,
            preferredParentIndex: preferredIndex,
            scannedParentPositions,
            scannedChildPositions: [],
            missingPos: [],
            outcomes,
            elapsedMs: Date.now() - startedAt,
          };
        }
        for (const plan of orderedPlans) {
          if (timedOut()) break;
          table.expand(plan.rowIndex);
        }
        core?.applyChanges?.();
        await waitForRender(80);

        const expandedBindingLength = Math.max(0, Number(binding.getLength?.()) || 0);
        const expandedMaxFirstVisibleRow = Math.max(
          0,
          expandedBindingLength - visibleRowCount
        );
        const firstParentIndex = Math.min(...orderedPlans.map((plan) => plan.rowIndex));
        const childScanStart = Math.min(expandedMaxFirstVisibleRow, firstParentIndex);
        const childPositions = buildScanPositions(
          childScanStart,
          expandedMaxFirstVisibleRow,
          scanStep
        );
        const scannedChildPositions = [];
        const visitedChildPositions = new Set();
        let childStagnantCount = 0;

        const allRequestedVerified = () => requested.every((entry) => {
          return outcomesByPo.get(entry.po)?.verified === true;
        });
        for (const position of childPositions) {
          if (timedOut() || allRequestedVerified()) break;
          table.setFirstVisibleRow(position);
          core?.applyChanges?.();
          await waitForRender();
          const appliedPosition = Math.max(0, Number(table.getFirstVisibleRow()) || 0);
          if (visitedChildPositions.has(appliedPosition)) {
            childStagnantCount += 1;
            if (childStagnantCount >= 3 && appliedPosition === expandedMaxFirstVisibleRow) break;
            continue;
          }
          childStagnantCount = 0;
          visitedChildPositions.add(appliedPosition);
          scannedChildPositions.push(appliedPosition);
          const childRows = Array.from(
            tableNode.querySelectorAll("tr[role='row'][aria-level='2']")
          ).filter(isVisible);
          for (const row of childRows) {
            const po = readPo(row);
            const entry = requestedByPo.get(po);
            if (!entry) continue;
            const outcome = decisionOutcomeFromRow(row, entry, core);
            const previous = outcomesByPo.get(po);
            if (!previous?.verified || outcome.verified) {
              outcomesByPo.set(po, outcome);
            }
          }
        }

        const outcomes = requested.map((entry) => {
          return outcomesByPo.get(entry.po) || {
            rowIndex: entry.rowIndex,
            po: entry.po,
            requestedDecision: entry.decision,
            observedDecision: "",
            verified: false,
            verificationMode: "",
            error: timedOut()
              ? "The bounded child-row DOM scan timed out."
              : "PO child Decision control was not found in the batch DOM scan.",
          };
        });
        const complete = outcomes.every((outcome) => outcome.verified === true);
        const missingPos = outcomes
          .filter((outcome) => outcome.verified !== true)
          .map((outcome) => outcome.po);
        await cleanup();
        return {
          supported: true,
          complete,
          timedOut: timedOut(),
          reason: complete ? "complete" : (timedOut() ? "child-scan-timeout" : "readback-mismatch"),
          tableId: tableNode.id,
          bindingLength,
          expandedBindingLength,
          visibleRowCount,
          preferredParentIndex: preferredIndex,
          scannedParentPositions,
          scannedChildPositions,
          missingPos,
          outcomes,
          elapsedMs: Date.now() - startedAt,
        };
      }

      return {
        supported: false,
        complete: false,
        timedOut: false,
        reason: "ui5-po-table-unavailable",
        missingPos: requested.map((entry) => entry.po),
        outcomes: [],
        elapsedMs: Date.now() - startedAt,
      };
    }, {
      requested: requestedEntries,
      preferredParentIndex,
      hardTimeoutMs,
      supportedRowLevels: PO_DECISION_READBACK_ROW_LEVELS,
    }).catch((error) => ({
      supported: false,
      complete: false,
      timedOut: false,
      reason: "batch-dom-evaluation-failed",
      error: error.message || "PO Decision batch DOM evaluation failed.",
      missingPos: requestedEntries.map((entry) => entry.po),
      outcomes: [],
      elapsedMs: 0,
    }));

    if (
      !bestResult ||
      (result?.outcomes?.filter((outcome) => outcome.verified).length || 0) >
        (bestResult?.outcomes?.filter((outcome) => outcome.verified).length || 0)
    ) {
      bestResult = result;
    }
    if (result?.supported) return result;
  }

  return bestResult || {
    supported: false,
    complete: false,
    timedOut: false,
    reason: "batch-dom-readback-unavailable",
    missingPos: requestedEntries.map((entry) => entry.po),
    outcomes: [],
    elapsedMs: 0,
  };
}

async function readHandleRequestFeedbackBatchFromRealDom(
  appPage,
  entries,
  options = {}
) {
  const taskType = String(options.taskType || "Handle Request").trim();
  const requestedEntries = (Array.isArray(entries) ? entries : [])
    .map((entry) => ({
      rowIndex: Number(entry?.rowIndex || 0),
      po: normalizePoValue(entry?.po),
      requestedDecision: String(entry?.decision || "").trim(),
      expectedFeedback: resolvePoDecisionTaskUiValue(taskType, entry?.decision),
    }))
    .filter((entry) => entry.po && ["Reject", "Resolved"].includes(entry.expectedFeedback));
  if (requestedEntries.length === 0) {
    return {
      supported: true,
      complete: false,
      reason: "empty-handle-request-feedback-readback-batch",
      outcomes: [],
      missingPos: [],
      elapsedMs: 0,
    };
  }
  if (requestedEntries.length > PO_DECISION_VIEWPORT_BATCH_SIZE) {
    throw new Error(
      `Handle Request Feedback readback received ${requestedEntries.length} rows; maximum is ` +
        `${PO_DECISION_VIEWPORT_BATCH_SIZE}.`
    );
  }

  const preferredParentIndex = Math.max(0, Number(options.preferredParentIndex) || 0);
  const hardTimeoutMs = Math.max(
    4000,
    Math.min(15000, Number(options.timeoutMs) || 12000)
  );
  let bestResult = null;

  for (const target of listSearchTargets(appPage)) {
    const result = await target.evaluate(async (payload) => {
      const { requested, preferredParentIndex: preferredIndex, hardTimeoutMs: deadlineMs } = payload;
      const startedAt = Date.now();
      const deadlineAt = startedAt + deadlineMs;
      const timedOut = () => Date.now() >= deadlineAt;
      const normalizePo = (value) => {
        const normalized = String(value ?? "")
          .trim()
          .toUpperCase()
          .replace(/\s+/g, "")
          .replace(/^O/, "0");
        return /^\d+(\.0+)?$/.test(normalized)
          ? normalized.replace(/\.0+$/, "")
          : normalized;
      };
      const normalizeText = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
      const normalizeFeedback = (value) => {
        const normalized = normalizeText(value).toLocaleLowerCase("en-US");
        if (["accept", "resolve", "resolved"].includes(normalized)) return "Resolved";
        if (normalized === "reject") return "Reject";
        return normalizeText(value);
      };
      const isVisible = (node) => {
        if (!node || !(node instanceof Element)) return false;
        const rect = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        return node.isConnected && node.getClientRects().length > 0 &&
          rect.width > 0 && rect.height > 0 &&
          style.display !== "none" && style.visibility !== "hidden";
      };
      const waitForRender = async (delayMs = 45) => {
        await Promise.race([
          new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
          new Promise((resolve) => setTimeout(resolve, 250)),
        ]);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      };
      const readPo = (row) => {
        const selectors = [
          "td[data-sap-ui-colid*='POContractNumber'] .sapUiCompSmartFieldValue",
          "td[data-sap-ui-colid*='POContractNumber'] input",
          "td[aria-colindex='2'] .sapUiCompSmartFieldValue",
          "td[aria-colindex='2'] input",
        ];
        for (const selector of selectors) {
          const node = row.querySelector(selector);
          const po = normalizePo(node && "value" in node ? node.value : node?.textContent);
          if (po) return po;
        }
        return "";
      };
      const feedbackOutcomeFromRow = (row, entry, core) => {
        const feedbackCell = row.querySelector([
          "td[data-sap-ui-colid*='feedback_ID']",
          "td[data-sap-ui-colid*='feedback']",
          "[role='gridcell'][data-sap-ui-colid*='feedback_ID']",
          "[role='gridcell'][data-sap-ui-colid*='feedback']",
        ].join(", "));
        if (!feedbackCell || !isVisible(feedbackCell)) {
          return {
            rowIndex: entry.rowIndex,
            po: entry.po,
            requestedDecision: entry.requestedDecision,
            requestedUiValue: entry.expectedFeedback,
            observedDecision: "",
            verified: false,
            verificationMode: "",
            error: "Visible Handle Request parent row has no semantic Feedback cell.",
          };
        }

        const input = feedbackCell.querySelector(
          "input[role='combobox'][aria-labelledby*='feedback_ID'], " +
          "input[role='combobox'][aria-haspopup='dialog'], " +
          "input[role='combobox'][aria-haspopup='listbox']"
        );
        const comboNode = feedbackCell.querySelector(".sapMComboBox, .sapMComboBoxBase");
        const comboId = comboNode?.id || String(input?.id || "").replace(/-inner$/, "");
        const combo = comboId && core?.byId ? core.byId(comboId) : null;
        const inputValue = normalizeText(input && "value" in input ? input.value : "");
        const cellText = normalizeText(feedbackCell.innerText || feedbackCell.textContent);
        const controlValue = normalizeText(combo?.getValue?.());
        const selectedItemText = normalizeText(combo?.getSelectedItem?.()?.getText?.());
        const selectedKey = normalizeText(combo?.getSelectedKey?.());
        const valueBinding = combo?.getBinding?.("value");
        const selectedKeyBinding = combo?.getBinding?.("selectedKey");
        const valueBindingValue = normalizeText(valueBinding?.getValue?.());
        const selectedKeyBindingValue = normalizeText(selectedKeyBinding?.getValue?.());
        const candidates = [selectedItemText, controlValue, inputValue, cellText]
          .filter(Boolean);
        const actualFeedbackText = candidates.find((value) => {
          return ["Reject", "Resolved"].includes(normalizeFeedback(value));
        }) || "";
        const observedFeedback = normalizeFeedback(actualFeedbackText);
        const bindingFeedback = normalizeFeedback(valueBindingValue);
        const bindingVerified = !["Reject", "Resolved"].includes(bindingFeedback) ||
          bindingFeedback === entry.expectedFeedback;
        const observedPo = readPo(row);
        const rowLevel = row.getAttribute("aria-level") || "";
        const feedbackColumnId = feedbackCell.getAttribute("data-sap-ui-colid") || "";
        const labelledBy = input?.getAttribute("aria-labelledby") || "";
        const semanticFeedbackColumn = /feedback/i.test(`${feedbackColumnId} ${labelledBy}`);
        const hasEditableFeedbackControl = Boolean(input || combo);
        const verified = Boolean(
          rowLevel === "1" &&
          observedPo === entry.po &&
          semanticFeedbackColumn &&
          hasEditableFeedbackControl &&
          observedFeedback === entry.expectedFeedback &&
          bindingVerified
        );
        const context = combo?.getBindingContext?.();
        let error = "";
        if (!verified) {
          if (rowLevel !== "1") {
            error = `Feedback was read from row level ${rowLevel || "unknown"}, expected parent level 1.`;
          } else if (observedPo !== entry.po) {
            error = `PO DOM identity mismatch: expected ${entry.po}, observed ${observedPo || "blank"}.`;
          } else if (!semanticFeedbackColumn) {
            error = `PO ${entry.po} value was not read from the semantic Feedback column.`;
          } else if (!hasEditableFeedbackControl) {
            error = `PO ${entry.po} parent Feedback control was not editable.`;
          } else {
            error = `Real Feedback DOM showed ${actualFeedbackText || "blank"}, expected ${entry.expectedFeedback}.`;
          }
        }
        return {
          rowIndex: entry.rowIndex,
          po: entry.po,
          requestedDecision: entry.requestedDecision,
          requestedUiValue: entry.expectedFeedback,
          observedDecision: actualFeedbackText,
          observedUiValue: actualFeedbackText,
          normalizedObservedValue: observedFeedback,
          verified,
          verificationMode: combo
            ? "ui5-feedback-parent-batch-dom-readback"
            : "feedback-parent-cell-batch-dom-readback",
          error,
          domIdentity: {
            rowId: row.id || "",
            rowLevel,
            observedPo,
            feedbackCellId: feedbackCell.id || "",
            feedbackInputId: input?.id || "",
            feedbackColumnId,
            columnRole: semanticFeedbackColumn ? "Feedback" : "",
            hasEditableDecisionControl: hasEditableFeedbackControl,
            hasEditableFeedbackControl,
            inputValue,
            cellText,
            controlValue,
            selectedItemText,
            selectedKey,
            valueBindingValue,
            selectedKeyBindingValue,
            contextPath: String(context?.getPath?.() || ""),
            bindingProperty: String(
              valueBinding?.getPath?.() || selectedKeyBinding?.getPath?.() || ""
            ),
          },
        };
      };

      const core = globalThis.sap?.ui?.getCore?.();
      const tableNodes = Array.from(document.querySelectorAll(
        "#__xmlview3--table, [id$='--table'].sapUiTable, .sapUiTable"
      )).filter((tableNode) => {
        return isVisible(tableNode) && Boolean(tableNode.querySelector(
          "[data-sap-ui-colid*='feedback_ID'], [data-sap-ui-colid*='feedback'], [id*='feedback_ID']"
        ));
      });

      for (const tableNode of tableNodes) {
        const table = tableNode.id && core?.byId ? core.byId(tableNode.id) : null;
        const binding = table?.getBinding?.("rows") || null;
        if (
          !table ||
          !binding ||
          typeof table.getFirstVisibleRow !== "function" ||
          typeof table.setFirstVisibleRow !== "function"
        ) continue;

        const bindingLength = Math.max(0, Number(binding.getLength?.()) || 0);
        const visibleRowCount = Math.max(1, Number(table.getVisibleRowCount?.()) || 10);
        const maxFirstVisibleRow = Math.max(0, bindingLength - visibleRowCount);
        const scanStep = Math.max(1, visibleRowCount - 1);
        const clamp = (value) => Math.min(maxFirstVisibleRow, Math.max(0, Number(value) || 0));
        const scanPositions = [clamp(preferredIndex), 0];
        for (let position = 0; position <= maxFirstVisibleRow; position += scanStep) {
          scanPositions.push(clamp(position));
        }
        scanPositions.push(maxFirstVisibleRow);
        const uniquePositions = Array.from(new Set(scanPositions)).slice(0, 200);
        const requestedByPo = new Map(requested.map((entry) => [entry.po, entry]));
        const outcomesByPo = new Map();
        const scannedParentPositions = [];

        for (const position of uniquePositions) {
          if (outcomesByPo.size === requested.length || timedOut()) break;
          table.setFirstVisibleRow(position);
          core?.applyChanges?.();
          await waitForRender();
          const appliedPosition = Math.max(0, Number(table.getFirstVisibleRow()) || 0);
          scannedParentPositions.push(appliedPosition);
          const rows = Array.from(
            tableNode.querySelectorAll("tr[role='row'][aria-level='1']")
          );
          for (const row of rows) {
            const po = readPo(row);
            const entry = requestedByPo.get(po);
            if (!entry || outcomesByPo.has(po)) continue;
            outcomesByPo.set(po, feedbackOutcomeFromRow(row, entry, core));
          }
        }

        table.setFirstVisibleRow(0);
        core?.applyChanges?.();
        await waitForRender(25);
        const outcomes = requested.map((entry) => {
          return outcomesByPo.get(entry.po) || {
            rowIndex: entry.rowIndex,
            po: entry.po,
            requestedDecision: entry.requestedDecision,
            requestedUiValue: entry.expectedFeedback,
            observedDecision: "",
            verified: false,
            verificationMode: "",
            error: `Handle Request parent Feedback row was not found for PO ${entry.po}.`,
          };
        });
        return {
          supported: true,
          complete: outcomes.every((outcome) => outcome.verified),
          timedOut: timedOut(),
          reason: outcomes.every((outcome) => outcome.verified)
            ? "parent-feedback-controls-verified"
            : "parent-feedback-controls-incomplete",
          tableId: tableNode.id,
          bindingLength,
          visibleRowCount,
          scannedParentPositions: Array.from(new Set(scannedParentPositions)),
          outcomes,
          missingPos: outcomes.filter((outcome) => !outcome.verified).map((outcome) => outcome.po),
          elapsedMs: Date.now() - startedAt,
        };
      }

      return {
        supported: false,
        complete: false,
        timedOut: false,
        reason: "feedback-table-unavailable",
        outcomes: [],
        missingPos: requested.map((entry) => entry.po),
        elapsedMs: Date.now() - startedAt,
      };
    }, {
      requested: requestedEntries,
      preferredParentIndex,
      hardTimeoutMs,
    }).catch((error) => ({
      supported: false,
      complete: false,
      timedOut: false,
      reason: "handle-request-feedback-readback-threw",
      error: error.message || "Handle Request Feedback readback failed.",
      outcomes: [],
      missingPos: requestedEntries.map((entry) => entry.po),
      elapsedMs: 0,
    }));
    if (!bestResult || (result?.outcomes?.length || 0) > (bestResult?.outcomes?.length || 0)) {
      bestResult = result;
    }
    if (result?.complete || (result?.outcomes?.length || 0) === requestedEntries.length) {
      return result;
    }
  }

  return bestResult || {
    supported: false,
    complete: false,
    timedOut: false,
    reason: "handle-request-feedback-readback-unavailable",
    outcomes: [],
    missingPos: requestedEntries.map((entry) => entry.po),
    elapsedMs: 0,
  };
}

async function verifyHandleRequestFeedbackCaseInBrowser(
  appPage,
  caseNumber,
  entries,
  timeoutMs,
  phase = "pre-save",
  showRunBadge = async () => {},
  taskProfile = resolvePoDecisionTaskProfile("Handle Request")
) {
  const orderedEntries = sortCaseGroupEntriesForExecution(entries);
  const states = orderedEntries.map((entry) => ({
    rowIndex: Number(entry?.rowIndex || 0),
    po: normalizePoValue(entry?.po),
    requestedDecision: String(entry?.decision || "").trim(),
    requestedUiValue: resolvePoDecisionTaskUiValue(taskProfile.taskType, entry?.decision),
    observedDecision: "",
    verified: false,
    attempts: 0,
    verificationMode: "",
    domIdentity: null,
    error: "",
  }));
  const expectedPos = states.map((state) => state.po);
  const phaseLabel = phase === "pre-save" ? "保存前复核" : "页面复核";
  const updateProgressBadge = async (message, details = {}) => {
    const payload = {
      phase: `handle-request-feedback-${phase}-readback`,
      caseNumber,
      taskType: taskProfile.taskType,
      interactionMode: taskProfile.interactionMode,
      progressCompletedCount: Number(details.verifiedCount || 0),
      progressTotalCount: states.length,
      ...details,
    };
    await showRunBadge(message, payload).catch(() => {});
    await showAutomationBadge(appPage, {
      title: "SAP BTP PO Decision 自动化",
      message,
      details: payload,
    }).catch(() => {});
  };

  const pageIdentity = await collectPoDecisionPageIdentity(appPage, caseNumber);
  const tableInventory = await collectPoDecisionTableInventory(
    appPage,
    expectedPos,
    { maxAttempts: 3, retryDelayMs: 500 }
  );
  const parentIndexByPo = new Map(
    tableInventory.pageParentPos.map((po, index) => [normalizePoValue(po), index])
  );
  const stateByKey = new Map(states.map((state) => [
    `${state.rowIndex}:${state.po}`,
    state,
  ]));
  const batches = createPoDecisionViewportBatches(orderedEntries);
  const batchRuns = [];

  for (let batchIndex = 0; batchIndex < batches.length; batchIndex += 1) {
    const batchEntries = batches[batchIndex];
    const knownIndexes = batchEntries
      .map((entry) => parentIndexByPo.get(normalizePoValue(entry?.po)))
      .filter((index) => Number.isFinite(index));
    const preferredParentIndex = knownIndexes.length > 0
      ? Math.min(...knownIndexes)
      : batchIndex * PO_DECISION_VIEWPORT_BATCH_SIZE;
    const verifiedBefore = states.filter((state) => state.verified).length;
    await updateProgressBadge(
      `${phaseLabel} Handle Request Case ${caseNumber}：Feedback ${verifiedBefore}/${states.length}` +
        `（第 ${batchIndex + 1}/${batches.length} 批）`,
      {
        verifiedCount: verifiedBefore,
        batchNumber: batchIndex + 1,
        batchCount: batches.length,
        batchTotalCount: batchEntries.length,
      }
    );

    for (const entry of batchEntries) {
      const state = stateByKey.get(`${Number(entry?.rowIndex || 0)}:${normalizePoValue(entry?.po)}`);
      if (state) state.attempts += 1;
    }
    const batchResult = await readHandleRequestFeedbackBatchFromRealDom(
      appPage,
      batchEntries,
      {
        taskType: taskProfile.taskType,
        preferredParentIndex,
        timeoutMs: Math.min(Math.max(Number(timeoutMs) || 12000, 8000), 12000),
      }
    );
    const outcomesByKey = new Map(
      (Array.isArray(batchResult?.outcomes) ? batchResult.outcomes : [])
        .map((outcome) => [
          `${Number(outcome?.rowIndex || 0)}:${normalizePoValue(outcome?.po)}`,
          outcome,
        ])
    );
    for (const entry of batchEntries) {
      const key = `${Number(entry?.rowIndex || 0)}:${normalizePoValue(entry?.po)}`;
      const state = stateByKey.get(key);
      const outcome = outcomesByKey.get(key);
      if (!state) continue;
      if (!outcome) {
        state.error = batchResult?.error ||
          `Feedback DOM readback did not return PO ${state.po}.`;
        continue;
      }
      state.observedDecision = String(outcome.observedDecision || "").trim();
      state.verificationMode = String(outcome.verificationMode || "");
      state.domIdentity = {
        pageUrl: appPage.url(),
        ...(outcome.domIdentity || {}),
      };
      const normalizedObserved = resolvePoDecisionTaskUiValue(
        taskProfile.taskType,
        state.observedDecision
      );
      state.verified = outcome.verified === true &&
        normalizedObserved === state.requestedUiValue &&
        state.domIdentity.observedPo === state.po &&
        state.domIdentity.rowLevel === "1" &&
        state.domIdentity.columnRole === "Feedback" &&
        state.domIdentity.hasEditableFeedbackControl === true;
      state.error = state.verified
        ? ""
        : String(
            outcome.error ||
              `PO ${state.po} expected Feedback ${state.requestedUiValue}, observed ` +
                `${state.observedDecision || "blank"}.`
          );
      if (state.verified) state.verifiedAt = new Date().toISOString();
    }

    const batchStates = batchEntries
      .map((entry) => stateByKey.get(
        `${Number(entry?.rowIndex || 0)}:${normalizePoValue(entry?.po)}`
      ))
      .filter(Boolean);
    const batchVerifiedCount = batchStates.filter((state) => state.verified).length;
    const failedPos = batchStates.filter((state) => !state.verified).map((state) => state.po);
    batchRuns.push({
      phase,
      batchNumber: batchIndex + 1,
      batchCount: batches.length,
      batchTotalCount: batchEntries.length,
      batchVerifiedCount,
      complete: failedPos.length === 0,
      failedPos,
      timedOut: batchResult?.timedOut === true,
      reason: batchResult?.reason || "",
      elapsedMs: Number(batchResult?.elapsedMs || 0),
      scannedParentPositions: batchResult?.scannedParentPositions || [],
    });
  }

  await scrollTableToTop(appPage, "1").catch(() => {});
  const verifiedCount = states.filter((state) => state.verified).length;
  const failedEntries = states.filter((state) => !state.verified);
  const summary = {
    phase,
    caseNumber,
    taskType: taskProfile.taskType,
    interactionMode: taskProfile.interactionMode,
    targetColumn: "Feedback",
    readbackMode: "handle-request-parent-feedback-real-dom",
    pageIdentity,
    tableInventory,
    totalCount: states.length,
    verifiedCount,
    failedCount: failedEntries.length,
    maxAttempts: 1,
    complete: Boolean(
      states.length > 0 &&
      verifiedCount === states.length &&
      pageIdentity.caseNumberVisible === true &&
      tableInventory.complete === true
    ),
    failedPos: Array.from(new Set([
      ...failedEntries.map((state) => state.po),
      ...tableInventory.missingExpectedPos,
    ])),
    batchRuns,
    entries: states,
  };
  await updateProgressBadge(
    summary.complete
      ? `${phaseLabel} Handle Request Case ${caseNumber}：Feedback 全部回读 ${verifiedCount}/${states.length}`
      : `${phaseLabel} Handle Request Case ${caseNumber}：Feedback 回读 ${verifiedCount}/${states.length}，失败项将补改`,
    {
      verifiedCount,
      failedCount: summary.failedCount,
      complete: summary.complete,
      failedPos: summary.failedPos,
    }
  );
  log("Handle Request Feedback case browser DOM readback completed.", summary);
  return summary;
}

async function repairHandleRequestFeedbackReadbackFailures(
  appPage,
  caseNumber,
  sourceEntries,
  readback,
  timeoutMs,
  phase,
  repairRound,
  showRunBadge = async () => {},
  taskProfile = resolvePoDecisionTaskProfile("Handle Request")
) {
  const failedEntries = listPoDecisionReadbackFailures(readback, sourceEntries);
  const outcomes = [];
  for (let index = 0; index < failedEntries.length; index += 1) {
    const entry = failedEntries[index];
    const expectedFeedback = resolvePoDecisionTaskUiValue(
      taskProfile.taskType,
      entry.decision
    );
    await showRunBadge(
      `正在补改 Handle Request Case ${caseNumber} / PO ${entry.po} 的 Feedback` +
        `（第 ${repairRound}/${PO_DECISION_VIEWPORT_MAX_ATTEMPTS} 轮）`,
      {
        phase: `handle-request-feedback-${phase}-repair`,
        caseNumber,
        taskType: taskProfile.taskType,
        po: entry.po,
        expectedFeedback,
        repairRound,
        maxAttempts: PO_DECISION_VIEWPORT_MAX_ATTEMPTS,
        currentCount: index + 1,
        totalCount: failedEntries.length,
      }
    );
    try {
      const poDecision = await applyHandleRequestFeedbackInApp(
        appPage,
        entry,
        timeoutMs,
        {
          taskType: taskProfile.taskType,
          restartAtTop: index === 0,
        }
      );
      const actualFeedback = String(poDecision?.decisionSelected || "").trim();
      const verified = poDecision?.selectionVerified === true &&
        resolvePoDecisionTaskUiValue(taskProfile.taskType, actualFeedback) ===
          expectedFeedback;
      if (!verified) {
        throw new Error(
          `Feedback repair for PO ${entry.po} did not echo ${expectedFeedback}; observed ` +
            `${actualFeedback || "blank"}.`
        );
      }
      outcomes.push({
        rowIndex: Number(entry?.rowIndex || 0),
        po: normalizePoValue(entry?.po),
        requestedDecision: String(entry?.decision || "").trim(),
        requestedUiValue: expectedFeedback,
        observedDecision: actualFeedback,
        verified: true,
        repairRound,
        repairedAt: new Date().toISOString(),
      });
    } catch (error) {
      outcomes.push({
        rowIndex: Number(entry?.rowIndex || 0),
        po: normalizePoValue(entry?.po),
        requestedDecision: String(entry?.decision || "").trim(),
        requestedUiValue: expectedFeedback,
        observedDecision: "",
        verified: false,
        repairRound,
        error: error.message || "Handle Request Feedback repair failed.",
      });
    }
  }
  const verifiedCount = outcomes.filter((outcome) => outcome.verified).length;
  const summary = {
    phase,
    taskType: taskProfile.taskType,
    interactionMode: taskProfile.interactionMode,
    repairRound,
    totalCount: outcomes.length,
    verifiedCount,
    failedCount: outcomes.length - verifiedCount,
    complete: outcomes.length > 0 && verifiedCount === outcomes.length,
    outcomes,
  };
  log("Handle Request Feedback failed-only repair round completed.", {
    caseNumber,
    ...summary,
  });
  return summary;
}

async function verifyPoDecisionCaseInBrowser(
  appPage,
  caseNumber,
  entries,
  timeoutMs,
  phase,
  showRunBadge = async () => {}
) {
  const orderedEntries = sortCaseGroupEntriesForExecution(
    Array.isArray(entries) ? entries : []
  );
  const phaseLabel = "保存前复核";
  const states = orderedEntries.map((entry) => ({
    rowIndex: Number(entry?.rowIndex || 0),
    po: normalizePoValue(entry?.po),
    requestedDecision: resolvePoDecisionUiValue(entry?.decision),
    observedDecision: "",
    verified: false,
    verificationMode: "",
    attempts: 0,
    error: "",
  }));
  const expectedPos = Array.from(new Set(states.map((state) => state.po).filter(Boolean)));
  const updateProgressBadge = async (message, details = {}) => {
    const badgeDetails = {
      phase: `po-decision-${phase}-batch-readback`,
      caseNumber,
      readbackMode: "viewport-batch-real-dom",
      ...details,
    };
    await Promise.allSettled([
      showRunBadge(message, badgeDetails),
      showAutomationBadge(appPage, {
        title: "SAP BTP PO Decision 自动化",
        message,
        details: badgeDetails,
      }),
    ]);
  };

  await updateProgressBadge(
    `${phaseLabel} Case ${caseNumber}：正在扫描完整 PO 表格（0/${states.length}）`,
    {
      verifiedCount: 0,
      totalCount: states.length,
      attempt: 1,
      maxAttempts: PO_DECISION_READBACK_ATTEMPTS_PER_ROUND,
    }
  );
  const pageIdentity = await collectPoDecisionPageIdentity(appPage, caseNumber);
  let tableInventory = await collectPoDecisionTableInventory(
    appPage,
    expectedPos,
    { maxAttempts: 1 }
  );
  log("PO Decision full SAP table inventory captured for DOM readback.", {
    phase,
    caseNumber,
    pageUrl: pageIdentity.pageUrl,
    caseNumberVisible: pageIdentity.caseNumberVisible,
    expectedPoCount: tableInventory.expectedPoCount,
    pageParentPoCount: tableInventory.pageParentPoCount,
    missingExpectedPos: tableInventory.missingExpectedPos,
  });

  const stateKey = (entry) => {
    return `${Number(entry?.rowIndex || 0)}:${normalizePoValue(entry?.po)}`;
  };
  const stateByKey = new Map(states.map((state) => [stateKey(state), state]));
  const parentIndexByPo = new Map(
    tableInventory.pageParentPos.map((po, index) => [normalizePoValue(po), index])
  );
  const batchRuns = [];

  for (
    let attempt = 1;
    attempt <= PO_DECISION_READBACK_ATTEMPTS_PER_ROUND;
    attempt += 1
  ) {
    const pendingEntries = orderedEntries.filter((entry) => {
      const state = stateByKey.get(stateKey(entry));
      return state &&
        !state.verified &&
        state.attempts < PO_DECISION_READBACK_ATTEMPTS_PER_ROUND;
    });
    if (pendingEntries.length === 0) break;

    const readbackBatches = createPoDecisionViewportBatches(pendingEntries);
    for (let batchOffset = 0; batchOffset < readbackBatches.length; batchOffset += 1) {
      const batchEntries = readbackBatches[batchOffset];
      const batchStates = batchEntries
        .map((entry) => stateByKey.get(stateKey(entry)))
        .filter(Boolean);
      for (const state of batchStates) {
        state.attempts += 1;
        state.error = "";
      }

      const verifiedBefore = states.filter((state) => state.verified).length;
      const knownParentIndexes = batchEntries
        .map((entry) => parentIndexByPo.get(normalizePoValue(entry?.po)))
        .filter((index) => Number.isFinite(index));
      const preferredParentIndex = knownParentIndexes.length > 0
        ? Math.min(...knownParentIndexes)
        : batchOffset * PO_DECISION_VIEWPORT_BATCH_SIZE;
      const overallBatchNumber = Math.floor(
        preferredParentIndex / PO_DECISION_VIEWPORT_BATCH_SIZE
      ) + 1;
      const overallBatchCount = Math.max(
        1,
        Math.ceil(states.length / PO_DECISION_VIEWPORT_BATCH_SIZE)
      );
      const progressDetails = {
        attempt,
        maxAttempts: PO_DECISION_READBACK_ATTEMPTS_PER_ROUND,
        batchNumber: batchOffset + 1,
        batchCount: readbackBatches.length,
        overallBatchNumber,
        overallBatchCount,
        batchTotalCount: batchEntries.length,
        verifiedCount: verifiedBefore,
        totalCount: states.length,
        preferredParentIndex,
      };
      await updateProgressBadge(
        `${phaseLabel} Case ${caseNumber}：批量回读 ${verifiedBefore}/${states.length}` +
          `（第 ${overallBatchNumber}/${overallBatchCount} 批，本批 ${batchEntries.length} 个）`,
        progressDetails
      );

      let batchResult;
      try {
        if (!appPage || isPageClosed(appPage)) {
          throw new Error(`The SAP browser page closed during ${phaseLabel}.`);
        }
        await waitForPoTableData(appPage, Math.min(Number(timeoutMs) || 30000, 30000));
        batchResult = await readPoDecisionViewportBatchFromRealDom(
          appPage,
          batchEntries,
          {
            preferredParentIndex,
            timeoutMs: Math.min(Math.max(Number(timeoutMs) || 12000, 8000), 12000),
          }
        );
      } catch (error) {
        batchResult = {
          supported: false,
          complete: false,
          timedOut: false,
          reason: "batch-readback-threw",
          error: error.message || `${phaseLabel} batch readback failed.`,
          outcomes: [],
          missingPos: batchEntries.map((entry) => normalizePoValue(entry?.po)),
          elapsedMs: 0,
        };
      }

      const outcomesByKey = new Map(
        (Array.isArray(batchResult?.outcomes) ? batchResult.outcomes : [])
          .map((outcome) => [stateKey(outcome), outcome])
      );
      const outcomesByPo = new Map(
        (Array.isArray(batchResult?.outcomes) ? batchResult.outcomes : [])
          .map((outcome) => [normalizePoValue(outcome?.po), outcome])
      );
      for (const entry of batchEntries) {
        const state = stateByKey.get(stateKey(entry));
        if (!state) continue;
        const outcome = outcomesByKey.get(stateKey(entry)) ||
          outcomesByPo.get(normalizePoValue(entry?.po));
        if (!outcome) {
          state.verified = false;
          state.error = batchResult?.error ||
            `Batch DOM readback did not return PO ${state.po} (${batchResult?.reason || "unknown"}).`;
          continue;
        }
        state.observedDecision = resolvePoDecisionUiValue(outcome.observedDecision);
        state.verificationMode = String(outcome.verificationMode || "");
        state.domIdentity = {
          pageUrl: appPage.url(),
          ...(outcome.domIdentity || {}),
        };
        const verifiedRowLevel = state.domIdentity.rowLevel === "2" ||
          (
            state.domIdentity.rowLevel === "1" &&
            state.domIdentity.hasEditableDecisionControl === true
          );
        state.verified = outcome.verified === true &&
          state.observedDecision === state.requestedDecision &&
          verifiedRowLevel &&
          state.domIdentity.observedPo === state.po &&
          state.domIdentity.columnRole === "Decision";
        state.error = state.verified
          ? ""
          : String(
              outcome.error ||
              `PO ${state.po} expected ${state.requestedDecision}, observed ` +
                `${state.observedDecision || "blank"}.`
            );
        if (state.verified) state.verifiedAt = new Date().toISOString();
      }

      const batchVerifiedCount = batchStates.filter((state) => state.verified).length;
      const verifiedCount = states.filter((state) => state.verified).length;
      const failedPos = batchStates
        .filter((state) => !state.verified)
        .map((state) => state.po);
      const batchRun = {
        phase,
        attempt,
        batchNumber: batchOffset + 1,
        batchCount: readbackBatches.length,
        overallBatchNumber,
        overallBatchCount,
        batchTotalCount: batchEntries.length,
        batchVerifiedCount,
        verifiedCount,
        totalCount: states.length,
        complete: batchVerifiedCount === batchEntries.length,
        retryScheduled: failedPos.length > 0 &&
          attempt < PO_DECISION_READBACK_ATTEMPTS_PER_ROUND,
        failedPos,
        timedOut: batchResult?.timedOut === true,
        reason: batchResult?.reason || "",
        elapsedMs: Number(batchResult?.elapsedMs || 0),
        scannedParentPositions: batchResult?.scannedParentPositions || [],
        scannedChildPositions: batchResult?.scannedChildPositions || [],
      };
      batchRuns.push(batchRun);
      log("PO Decision viewport batch read back from the real SAP browser DOM.", {
        caseNumber,
        ...batchRun,
      });

      const batchComplete = failedPos.length === 0;
      await updateProgressBadge(
        batchComplete
          ? `${phaseLabel} Case ${caseNumber}：已回读 ${verifiedCount}/${states.length}`
          : `${phaseLabel} Case ${caseNumber}：本批 ${batchVerifiedCount}/${batchEntries.length}，` +
            `${attempt < PO_DECISION_READBACK_ATTEMPTS_PER_ROUND ? "失败项将自动重试" : "失败项将进入补改"}`,
        {
          ...progressDetails,
          verifiedCount,
          batchVerifiedCount,
          failedPos,
          retryScheduled: attempt < PO_DECISION_READBACK_ATTEMPTS_PER_ROUND,
          elapsedMs: batchRun.elapsedMs,
        }
      );
    }

    if (states.every((state) => state.verified)) break;
    if (attempt < PO_DECISION_READBACK_ATTEMPTS_PER_ROUND) {
      const pendingCount = states.filter((state) => !state.verified).length;
      await updateProgressBadge(
        `${phaseLabel} Case ${caseNumber}：${pendingCount} 项未通过，正在自动重试`,
        {
          attempt,
          nextAttempt: attempt + 1,
          maxAttempts: PO_DECISION_READBACK_ATTEMPTS_PER_ROUND,
          verifiedCount: states.length - pendingCount,
          totalCount: states.length,
        }
      );
      await pageWait(appPage, 250);
    }
  }

  await collapseAllPoDecisionRows(appPage).catch(() => {});
  if (!tableInventory.complete) {
    tableInventory = await collectPoDecisionTableInventory(
      appPage,
      expectedPos,
      {
        maxAttempts: 3,
        retryDelayMs: 1200,
        seedPos: tableInventory.pageParentPos,
      }
    );
    log("PO Decision full SAP table inventory refreshed after row readback.", {
      phase,
      caseNumber,
      expectedPoCount: tableInventory.expectedPoCount,
      pageParentPoCount: tableInventory.pageParentPoCount,
      collectionAttempts: tableInventory.collectionAttempts,
      missingExpectedPos: tableInventory.missingExpectedPos,
      complete: tableInventory.complete,
    });
  }
  await scrollTableToTop(appPage, "1").catch(() => {});
  const verifiedCount = states.filter((state) => state.verified).length;
  const failedEntries = states.filter((state) => !state.verified);
  const summary = {
    phase,
    caseNumber,
    readbackMode: "viewport-batch-real-dom",
    pageIdentity,
    tableInventory,
    totalCount: states.length,
    verifiedCount,
    failedCount: failedEntries.length,
    maxAttempts: PO_DECISION_READBACK_ATTEMPTS_PER_ROUND,
    complete: Boolean(
      states.length > 0 &&
      verifiedCount === states.length &&
      pageIdentity.caseNumberVisible === true &&
      tableInventory.complete === true
    ),
    failedPos: Array.from(new Set([
      ...failedEntries.map((state) => state.po),
      ...tableInventory.missingExpectedPos,
    ])),
    batchRuns,
    entries: states,
  };
  await updateProgressBadge(
    summary.complete
      ? `${phaseLabel} Case ${caseNumber}：全部回读完成 ${verifiedCount}/${states.length}`
      : `${phaseLabel} Case ${caseNumber}：回读 ${verifiedCount}/${states.length}，失败项将自动补改`,
    {
      verifiedCount,
      failedCount: summary.failedCount,
      totalCount: states.length,
      complete: summary.complete,
      failedPos: summary.failedPos,
    }
  );
  log("PO Decision case browser DOM readback completed.", summary);
  return summary;
}

async function verifyPoDecisionCaseInBrowserSerialLegacy(
  appPage,
  caseNumber,
  entries,
  timeoutMs,
  phase,
  showRunBadge = async () => {}
) {
  const orderedEntries = sortCaseGroupEntriesForExecution(
    Array.isArray(entries) ? entries : []
  );
  const phaseLabel = "保存前复核";
  const states = orderedEntries.map((entry) => ({
    rowIndex: Number(entry?.rowIndex || 0),
    po: normalizePoValue(entry?.po),
    requestedDecision: resolvePoDecisionUiValue(entry?.decision),
    observedDecision: "",
    verified: false,
    verificationMode: "",
    attempts: 0,
    error: "",
  }));
  const expectedPos = Array.from(new Set(states.map((state) => state.po).filter(Boolean)));
  const pageIdentity = await collectPoDecisionPageIdentity(appPage, caseNumber);
  let tableInventory = await collectPoDecisionTableInventory(
    appPage,
    expectedPos,
    { maxAttempts: 1 }
  );
  log("PO Decision full SAP table inventory captured for DOM readback.", {
    phase,
    caseNumber,
    pageUrl: pageIdentity.pageUrl,
    caseNumberVisible: pageIdentity.caseNumberVisible,
    expectedPoCount: tableInventory.expectedPoCount,
    pageParentPoCount: tableInventory.pageParentPoCount,
    missingExpectedPos: tableInventory.missingExpectedPos,
  });
  const stateByKey = new Map(states.map((state) => [
    `${state.rowIndex}:${state.po}`,
    state,
  ]));

  for (
    let attempt = 1;
    attempt <= PO_DECISION_VIEWPORT_MAX_ATTEMPTS;
    attempt += 1
  ) {
    const pendingEntries = orderedEntries.filter((entry) => {
      const state = stateByKey.get(`${Number(entry?.rowIndex || 0)}:${normalizePoValue(entry?.po)}`);
      return state && !state.verified && state.attempts < PO_DECISION_VIEWPORT_MAX_ATTEMPTS;
    });
    if (pendingEntries.length === 0) break;

    for (let entryOffset = 0; entryOffset < pendingEntries.length; entryOffset += 1) {
      const entry = pendingEntries[entryOffset];
      const state = stateByKey.get(
        `${Number(entry?.rowIndex || 0)}:${normalizePoValue(entry?.po)}`
      );
      state.attempts += 1;
      state.error = "";
      let parentRow = null;
      let decisionInput = null;

      await showRunBadge(
        `${phaseLabel} Case ${caseNumber} / PO ${entry.po} ` +
          `（${states.filter((item) => item.verified).length + 1}/${states.length}）`,
        {
          phase: `po-decision-${phase}`,
          caseNumber,
          po: entry.po,
          decision: entry.decision,
          attempt: state.attempts,
          maxAttempts: PO_DECISION_VIEWPORT_MAX_ATTEMPTS,
          verifiedCount: states.filter((item) => item.verified).length,
          totalCount: states.length,
        }
      );

      try {
        if (!appPage || isPageClosed(appPage)) {
          throw new Error(`The SAP browser page closed during ${phaseLabel}.`);
        }
        await waitForPoTableData(appPage, Math.min(Number(timeoutMs) || 30000, 30000));
        parentRow = await findPoRowByLevel(appPage, entry.po, "1", {
          allowScroll: true,
          restartAtTop: entryOffset === 0,
        });
        if (!parentRow) {
          throw new Error(`PO parent row ${entry.po} was not found during ${phaseLabel}.`);
        }

        const expanded = await parentRow.getAttribute("aria-expanded").catch(() => "");
        if (expanded !== "true") {
          const treeIcon = parentRow.locator(
            "span.sapUiTableTreeIcon[role='button']"
          ).first();
          if (!await treeIcon.isVisible().catch(() => false)) {
            throw new Error(`PO ${entry.po} has no visible expansion control during ${phaseLabel}.`);
          }
          await treeIcon.click();
        }
        await waitFor(async () => {
          return await parentRow.getAttribute("aria-expanded").catch(() => "") === "true";
        }, 10000, 150);
        await pageWait(appPage, 250);
        await ensurePoDecisionChildEditorInViewport(parentRow, appPage, entry.po);

        const editor = await waitForPoDecisionEditor(
          appPage,
          entry.po,
          6000,
          {
            allowDisabled: true,
            allowTextOnly: true,
          }
        );
        if (!editor) {
          throw new Error(`Decision control for PO ${entry.po} was not readable during ${phaseLabel}.`);
        }
        decisionInput = editor.decisionInput;
        const rowLevel = editor.rowLevel ||
          await editor.row.getAttribute("aria-level").catch(() => "");
        const observedPo = normalizePoValue(
          editor.observedPo || await readPoValueFromRow(editor.row)
        );
        const decisionColumnId = editor.decisionColumnId ||
          await editor.decisionCell
            .getAttribute("data-sap-ui-colid")
            .catch(() => "");
        const decisionAriaColumnIndex = await editor.decisionCell
          .getAttribute("aria-colindex")
          .catch(() => "");
        const hasEditableDecisionControl = Boolean(decisionInput) &&
          await decisionInput.isVisible().catch(() => false);
        state.domIdentity = {
          pageUrl: appPage.url(),
          rowLevel,
          observedPo,
          decisionColumnId,
          decisionAriaColumnIndex,
          columnRole: editor.columnRole,
          hasEditableDecisionControl,
        };
        const supportedRowLevel = rowLevel === "2" ||
          (rowLevel === "1" && hasEditableDecisionControl);
        if (!supportedRowLevel) {
          throw new Error(
            `PO ${entry.po} Decision was read from unsupported row level ` +
              `${rowLevel || "unknown"}.`
          );
        }
        if (observedPo !== state.po) {
          throw new Error(
            `PO DOM identity mismatch: expected ${state.po}, observed ${observedPo || "blank"}.`
          );
        }
        if (editor.columnRole !== "Decision" || !/decision/i.test(decisionColumnId)) {
          throw new Error(
            `PO ${entry.po} value was not read from the semantic Decision column ` +
            `(column id: ${decisionColumnId || "missing"}).`
          );
        }
        const confirmation = await confirmDecisionValue(
          decisionInput,
          editor.decisionCell,
          entry.decision,
          5000
        );
        state.observedDecision = resolvePoDecisionUiValue(confirmation.observedValue);
        state.verificationMode = confirmation.verificationMode;
        state.verified = confirmation.verified === true &&
          state.observedDecision === state.requestedDecision;
        if (!state.verified) {
          throw new Error(
            `PO ${entry.po} expected ${state.requestedDecision}, but the real SAP page ` +
            `showed ${state.observedDecision || "blank"} during ${phaseLabel}.`
          );
        }
        state.verifiedAt = new Date().toISOString();
        log("PO Decision value read back from the real SAP browser DOM.", {
          phase,
          caseNumber,
          po: state.po,
          expectedDecision: state.requestedDecision,
          observedDecision: state.observedDecision,
          verificationMode: state.verificationMode,
          attempt: state.attempts,
        });
      } catch (error) {
        state.verified = false;
        state.error = error.message || `${phaseLabel} failed.`;
        log("PO Decision browser DOM readback attempt failed.", {
          phase,
          caseNumber,
          po: state.po,
          attempt: state.attempts,
          maxAttempts: PO_DECISION_VIEWPORT_MAX_ATTEMPTS,
          retryScheduled: state.attempts < PO_DECISION_VIEWPORT_MAX_ATTEMPTS,
          error: state.error,
        });
      } finally {
        await closeOpenPoDecisionPopup(appPage, decisionInput).catch(() => {});
        if (parentRow) {
          await collapsePoDecisionParentRow(parentRow, 6000).catch(() => {});
        }
      }
    }
  }

  await collapseAllPoDecisionRows(appPage).catch(() => {});
  if (!tableInventory.complete) {
    tableInventory = await collectPoDecisionTableInventory(
      appPage,
      expectedPos,
      {
        maxAttempts: 3,
        retryDelayMs: 1200,
        seedPos: tableInventory.pageParentPos,
      }
    );
    log("PO Decision full SAP table inventory refreshed after row readback.", {
      phase,
      caseNumber,
      expectedPoCount: tableInventory.expectedPoCount,
      pageParentPoCount: tableInventory.pageParentPoCount,
      collectionAttempts: tableInventory.collectionAttempts,
      missingExpectedPos: tableInventory.missingExpectedPos,
      complete: tableInventory.complete,
    });
  }
  await scrollTableToTop(appPage, "1").catch(() => {});
  const verifiedCount = states.filter((state) => state.verified).length;
  const failedEntries = states.filter((state) => !state.verified);
  const summary = {
    phase,
    caseNumber,
    pageIdentity,
    tableInventory,
    totalCount: states.length,
    verifiedCount,
    failedCount: failedEntries.length,
    maxAttempts: PO_DECISION_VIEWPORT_MAX_ATTEMPTS,
    complete: Boolean(
      states.length > 0 &&
      verifiedCount === states.length &&
      pageIdentity.caseNumberVisible === true &&
      tableInventory.complete === true
    ),
    failedPos: Array.from(new Set([
      ...failedEntries.map((state) => state.po),
      ...tableInventory.missingExpectedPos,
    ])),
    entries: states,
  };
  log("PO Decision case browser DOM readback completed.", summary);
  return summary;
}

function applyPoDecisionReadbackToRows(rowResults, readback, fieldPrefix) {
  const results = Array.isArray(rowResults) ? rowResults : [];
  for (const verification of Array.isArray(readback?.entries) ? readback.entries : []) {
    const rowResult = results.find((item) => {
      return Number(item?.rowIndex || 0) === Number(verification?.rowIndex || 0);
    });
    if (!rowResult) continue;
    rowResult[`${fieldPrefix}ReadbackVerified`] = verification.verified === true;
    rowResult[`${fieldPrefix}ObservedDecision`] = verification.observedDecision || "";
    rowResult[`${fieldPrefix}VerificationMode`] = verification.verificationMode || "";
    rowResult[`${fieldPrefix}ReadbackAttempts`] = Number(verification.attempts || 0);
    rowResult[`${fieldPrefix}DomIdentity`] = verification.domIdentity || null;
    if (!verification.verified && verification.error) {
      rowResult[`${fieldPrefix}ReadbackError`] = verification.error;
    }
  }
}

function listPoDecisionReadbackFailures(readback, sourceEntries) {
  const failedKeys = new Set(
    (Array.isArray(readback?.entries) ? readback.entries : [])
      .filter((entry) => entry?.verified !== true)
      .map((entry) => `${Number(entry?.rowIndex || 0)}:${normalizePoValue(entry?.po)}`)
  );
  for (const po of Array.isArray(readback?.tableInventory?.missingExpectedPos)
    ? readback.tableInventory.missingExpectedPos
    : []) {
    for (const entry of Array.isArray(sourceEntries) ? sourceEntries : []) {
      if (normalizePoValue(entry?.po) === normalizePoValue(po)) {
        failedKeys.add(`${Number(entry?.rowIndex || 0)}:${normalizePoValue(entry?.po)}`);
      }
    }
  }
  return (Array.isArray(sourceEntries) ? sourceEntries : []).filter((entry) => {
    return failedKeys.has(`${Number(entry?.rowIndex || 0)}:${normalizePoValue(entry?.po)}`);
  });
}

async function repairPoDecisionReadbackFailures(
  appPage,
  caseNumber,
  sourceEntries,
  readback,
  timeoutMs,
  phase,
  repairRound,
  showRunBadge = async () => {}
) {
  const failedEntries = listPoDecisionReadbackFailures(readback, sourceEntries);
  const outcomes = [];
  for (let index = 0; index < failedEntries.length; index += 1) {
    const entry = failedEntries[index];
    await showRunBadge(
      `正在补改 Case ${caseNumber} / PO ${entry.po}（第 ${repairRound}/${PO_DECISION_VIEWPORT_MAX_ATTEMPTS} 轮）`,
      {
        phase: `po-decision-${phase}-repair`,
        caseNumber,
        po: entry.po,
        decision: entry.decision,
        repairRound,
        maxAttempts: PO_DECISION_VIEWPORT_MAX_ATTEMPTS,
        currentCount: index + 1,
        totalCount: failedEntries.length,
      }
    );
    try {
      const poDecision = await applyPoDecisionInApp(
        appPage,
        entry,
        timeoutMs,
        {
          restartAtTop: index === 0,
          collapseParentAfterSelection: true,
        }
      );
      const expectedDecision = resolvePoDecisionUiValue(entry.decision);
      const observedDecision = resolvePoDecisionUiValue(poDecision?.decisionSelected);
      const verified = poDecision?.selectionVerified === true &&
        observedDecision === expectedDecision;
      if (!verified) {
        throw new Error(
          `Repair for PO ${entry.po} did not echo ${expectedDecision}; observed ` +
          `${observedDecision || "blank"}.`
        );
      }
      outcomes.push({
        rowIndex: Number(entry?.rowIndex || 0),
        po: normalizePoValue(entry?.po),
        requestedDecision: expectedDecision,
        observedDecision,
        verified: true,
        repairRound,
        repairedAt: new Date().toISOString(),
      });
    } catch (error) {
      outcomes.push({
        rowIndex: Number(entry?.rowIndex || 0),
        po: normalizePoValue(entry?.po),
        requestedDecision: resolvePoDecisionUiValue(entry?.decision),
        observedDecision: "",
        verified: false,
        repairRound,
        error: error.message || "PO Decision repair failed.",
      });
    }
  }
  const verifiedCount = outcomes.filter((outcome) => outcome.verified).length;
  const summary = {
    phase,
    repairRound,
    totalCount: outcomes.length,
    verifiedCount,
    failedCount: outcomes.length - verifiedCount,
    complete: outcomes.length > 0 && verifiedCount === outcomes.length,
    outcomes,
  };
  log("PO Decision failed-only repair round completed.", {
    caseNumber,
    ...summary,
  });
  return summary;
}

function applyPoDecisionRepairToRows(rowResults, repair, fieldPrefix) {
  for (const outcome of Array.isArray(repair?.outcomes) ? repair.outcomes : []) {
    const rowResult = (Array.isArray(rowResults) ? rowResults : []).find((item) => {
      return Number(item?.rowIndex || 0) === Number(outcome?.rowIndex || 0);
    });
    if (!rowResult) continue;
    rowResult[`${fieldPrefix}RepairAttempts`] =
      Number(rowResult[`${fieldPrefix}RepairAttempts`] || 0) + 1;
    rowResult[`${fieldPrefix}RepairVerified`] = outcome.verified === true;
    if (!outcome.verified && outcome.error) {
      rowResult[`${fieldPrefix}RepairError`] = outcome.error;
    }
  }
}

async function captureAndPersistPoDecisionElementMap(page, po, reason) {
  const elementMap = {
    capturedAt: new Date().toISOString(),
    reason,
    po,
    pageUrl: page.url(),
    title: await safeTitle(page),
    targets: [],
  };
  for (const target of listSearchTargets(page)) {
    const targetMap = await target.evaluate(({ expectedPo, overlaySelector }) => {
      const normalize = (value) => String(value || "").replace(/\s+/g, " ").trim();
      const visible = (node) => {
        if (!(node instanceof Element) || node.closest(overlaySelector)) return false;
        const rect = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
      };
      const summarize = (node) => ({
        tagName: node.tagName,
        id: node.id || "",
        className: typeof node.className === "string" ? node.className : "",
        role: node.getAttribute("role") || "",
        ariaLabel: node.getAttribute("aria-label") || "",
        ariaLevel: node.getAttribute("aria-level") || "",
        ariaExpanded: node.getAttribute("aria-expanded") || "",
        ariaDisabled: node.getAttribute("aria-disabled") || "",
        dataSapUiColid: node.getAttribute("data-sap-ui-colid") || "",
        text: normalize(node.innerText || node.textContent).slice(0, 300),
        outerHTML: String(node.outerHTML || "").slice(0, 1600),
      });
      const headers = Array.from(document.querySelectorAll("th, [role='columnheader']"))
        .filter(visible)
        .slice(0, 40)
        .map(summarize);
      const rows = Array.from(document.querySelectorAll("tr[role='row']"))
        .filter(visible)
        .filter((row) => normalize(row.innerText || row.textContent).replace(/\s+/g, "").includes(expectedPo))
        .slice(0, 40)
        .map((row) => ({
          ...summarize(row),
          cells: Array.from(row.querySelectorAll("td, [role='gridcell']")).slice(0, 30).map((cell) => ({
            ...summarize(cell),
            controls: Array.from(cell.querySelectorAll("input, button, [role='button'], [role='combobox'], [role='checkbox']"))
              .filter(visible)
              .slice(0, 20)
              .map(summarize),
          })),
        }));
      const buttons = Array.from(document.querySelectorAll("button, [role='button']"))
        .filter(visible)
        .slice(0, 80)
        .map(summarize);
      const dialogs = Array.from(document.querySelectorAll("[role='dialog'], .sapMDialog"))
        .filter(visible)
        .slice(0, 10)
        .map(summarize);
      return { headers, rows, buttons, dialogs };
    }, { expectedPo: normalizePoValue(po), overlaySelector: AUTOMATION_OVERLAY_SELECTOR }).catch(() => ({
      headers: [], rows: [], buttons: [], dialogs: [],
    }));
    elementMap.targets.push({ frameUrl: readTargetUrl(target), ...targetMap });
  }

  await mkdir(artifactsDir, { recursive: true });
  const safePo = String(po || "unknown").replace(/[^A-Za-z0-9._-]+/g, "-");
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const filePath = path.join(artifactsDir, `${timestamp}-po-decision-element-map-${safePo}.json`);
  const latestPath = path.join(artifactsDir, "last-po-decision-element-map.json");
  const serialized = JSON.stringify(elementMap, null, 2);
  await writeFile(filePath, serialized, "utf8");
  await writeFile(latestPath, serialized, "utf8");
  log("Captured PO decision element map.", { po, reason, filePath });
  return filePath;
}

async function collectAppTablePreview(page) {
  const rowsByLevel = {
    level1: [],
    level2: [],
  };

  for (const level of ["1", "2"]) {
    for (const target of listSearchTargets(page)) {
      const rows = target.locator(`tr[role='row'][aria-level='${level}']`);
      const count = await rows.count().catch(() => 0);
      for (let index = 0; index < Math.min(count, 8); index += 1) {
        const row = rows.nth(index);
        const visible = await row.isVisible().catch(() => false);
        if (!visible) {
          continue;
        }

        const text = await row.innerText().catch(() => "");
        rowsByLevel[`level${level}`].push(normalizeSnippet(text, 200));
      }
    }
  }

  return {
    url: page.url(),
    title: await safeTitle(page),
    frameSummaries: await collectFrameSummaries(page),
    rowsByLevel,
    scrollables: await collectScrollableTablePreview(page),
    idsContainingXmlview3: await collectIdsContaining(page, "__xmlview3"),
    idsContainingPODetails: await collectIdsContaining(page, "PODetails"),
    idsContainingDecision: await collectIdsContaining(page, "decision_ID"),
    bodyTextSnippet: await readBodySnippet(page),
  };
}

async function collectScrollableTablePreview(page) {
  const selector = ".sapUiTableVSb, .sapUiTableCtrlScr, .sapUiTableCtrlCnt, .sapUiTableCCnt, .sapUiTableRowHdrScr";
  const previews = [];
  for (const target of listSearchTargets(page)) {
    const items = await target.locator(selector).evaluateAll((nodes) =>
      nodes.slice(0, 20).map((node) => ({
        tagName: node.tagName,
        id: node.id || "",
        className: node.className || "",
        scrollTop: node.scrollTop || 0,
        scrollHeight: node.scrollHeight || 0,
        clientHeight: node.clientHeight || 0,
      }))
    ).catch(() => []);

    for (const item of items) {
      previews.push(item);
    }
  }

  return previews;
}

async function countVisibleRowsByLevel(page, level) {
  let visibleCount = 0;
  for (const target of listSearchTargets(page)) {
    const rows = target.locator(`tr[role='row'][aria-level='${level}']`);
    const count = await rows.count().catch(() => 0);
    for (let index = 0; index < count; index += 1) {
      const row = rows.nth(index);
      if (await row.isVisible().catch(() => false)) {
        visibleCount += 1;
      }
    }
  }

  return visibleCount;
}

async function findPoRowByLevel(page, po, level, options = {}) {
  const normalizedTargetPo = normalizePoValue(po);
  const allowScroll = Boolean(options.allowScroll) && level === "1";
  const restartAtTop = options.restartAtTop !== false;

  if (allowScroll && restartAtTop) {
    await scrollTableToTop(page, level).catch(() => {});
  }

  const findVisibleMatch = async () => {
    for (const target of listSearchTargets(page)) {
      const rows = target.locator(`tr[role='row'][aria-level='${level}']`);
      const count = await rows.count().catch(() => 0);
      for (let index = 0; index < count; index += 1) {
        const row = rows.nth(index);
        const visible = await row.isVisible().catch(() => false);
        if (visible) {
          const rowPo = await readPoValueFromRow(row);
          if (normalizePoValue(rowPo) === normalizedTargetPo) {
            return row;
          }
        }
      }
    }

    return null;
  };

  const visibleMatch = await findVisibleMatch();
  if (visibleMatch || !allowScroll) {
    return visibleMatch;
  }

  let lastSignature = "";
  let stagnantCount = 0;
  for (let step = 0; step < 80; step += 1) {
    const scrolled = await scrollTableDown(page, level);
    await pageWait(page, 500);

    const afterScrollMatch = await findVisibleMatch();
    if (afterScrollMatch) {
      return afterScrollMatch;
    }

    const signature = await collectVisiblePoSignature(page, level);
    if (!scrolled || signature === lastSignature) {
      stagnantCount += 1;
    } else {
      stagnantCount = 0;
    }

    if (stagnantCount >= 3) {
      break;
    }

    lastSignature = signature;
  }

  return null;
}

async function collectScrollablePoSequence(page, level) {
  const collectedPos = [];
  const seenPos = new Set();

  await scrollTableToTop(page, level).catch(() => {});

  let lastSignature = "";
  let stagnantCount = 0;
  for (let step = 0; step < 80; step += 1) {
    for (const target of listSearchTargets(page)) {
      const rows = target.locator(`tr[role='row'][aria-level='${level}']`);
      const count = await rows.count().catch(() => 0);
      for (let index = 0; index < count; index += 1) {
        const row = rows.nth(index);
        const visible = await row.isVisible().catch(() => false);
        if (!visible) {
          continue;
        }

        const rowPo = normalizePoValue(await readPoValueFromRow(row));
        if (rowPo && !seenPos.has(rowPo)) {
          seenPos.add(rowPo);
          collectedPos.push(rowPo);
        }
      }
    }

    const scrolled = await scrollTableDown(page, level);
    await pageWait(page, 350);

    const signature = await collectVisiblePoSignature(page, level);
    if (!scrolled || signature === lastSignature) {
      stagnantCount += 1;
    } else {
      stagnantCount = 0;
    }

    if (stagnantCount >= 6) {
      break;
    }

    lastSignature = signature;
  }

  return collectedPos;
}

function sortCaseGroupEntriesForExecution(entries) {
  return [...entries].sort(compareCaseEntryExecutionOrder);
}

function compareCaseEntryExecutionOrder(left, right) {
  const caseCompare = String(left.caseNumber || "").localeCompare(String(right.caseNumber || ""));
  if (caseCompare !== 0) {
    return caseCompare;
  }

  const leftPo = String(left.po || "");
  const rightPo = String(right.po || "");
  const poCompare = leftPo.localeCompare(rightPo, "en", { numeric: true, sensitivity: "base" });
  if (poCompare !== 0) {
    return poCompare;
  }

  return Number(left.rowIndex || 0) - Number(right.rowIndex || 0);
}

async function collectVisiblePoSignature(page, level) {
  const visiblePos = [];
  for (const target of listSearchTargets(page)) {
    const rows = target.locator(`tr[role='row'][aria-level='${level}']`);
    const count = await rows.count().catch(() => 0);
    for (let index = 0; index < count; index += 1) {
      const row = rows.nth(index);
      const visible = await row.isVisible().catch(() => false);
      if (visible) {
        const rowPo = await readPoValueFromRow(row);
        visiblePos.push(normalizePoValue(rowPo));
      }
    }
  }

  return visiblePos.join("|");
}

async function scrollTableToTop(page, level) {
  return scrollTableByDelta(page, level, "top");
}

async function scrollTableDown(page, level) {
  return scrollTableByDelta(page, level, "down");
}

async function scrollTableByDelta(page, level, direction) {
  for (const target of listSearchTargets(page)) {
    const ui5Result = await target.evaluate((scrollDirection) => {
      const core = globalThis.sap?.ui?.getCore?.();
      const tableNodes = Array.from(document.querySelectorAll(
        "#__xmlview3--table, [id$='--table'].sapUiTable, .sapUiTable"
      )).filter((tableNode) => {
        const rect = tableNode.getBoundingClientRect();
        const style = getComputedStyle(tableNode);
        const rendered = tableNode.isConnected &&
          tableNode.getClientRects().length > 0 &&
          rect.width > 0 &&
          rect.height > 0 &&
          style.display !== "none" &&
          style.visibility !== "hidden";
        return rendered && Boolean(tableNode.querySelector(
          "[data-sap-ui-colid*='decision_ID'], [data-sap-ui-colid*='decision'], [id*='decision_ID']"
        ));
      });
      for (const tableNode of tableNodes) {
        const table = tableNode.id && core?.byId ? core.byId(tableNode.id) : null;
        if (
          !table ||
          typeof table.getFirstVisibleRow !== "function" ||
          typeof table.setFirstVisibleRow !== "function"
        ) continue;
        const previousFirstVisibleRow = Math.max(
          0,
          Number(table.getFirstVisibleRow()) || 0
        );
        const visibleRowCount = Math.max(
          1,
          Number(table.getVisibleRowCount?.()) || 10
        );
        const binding = table.getBinding?.("rows") || null;
        const bindingLength = Math.max(
          0,
          Number(binding?.getLength?.()) || 0
        );
        let bindingLengthFinal = true;
        if (typeof binding?.isLengthFinal === "function") {
          bindingLengthFinal = Boolean(binding.isLengthFinal());
        }
        const requestedFirstVisibleRow = previousFirstVisibleRow +
          Math.max(1, visibleRowCount - 1);
        let requestedLoad = false;
        if (
          scrollDirection === "down" &&
          !bindingLengthFinal &&
          requestedFirstVisibleRow + visibleRowCount > bindingLength &&
          typeof binding?.getContexts === "function"
        ) {
          binding.getContexts(requestedFirstVisibleRow, visibleRowCount * 2);
          requestedLoad = true;
        }
        const maxFirstVisibleRow = bindingLengthFinal
          ? Math.max(0, bindingLength - visibleRowCount)
          : Math.max(
              requestedFirstVisibleRow,
              Math.max(0, bindingLength - visibleRowCount)
            );
        const nextFirstVisibleRow = scrollDirection === "top"
          ? 0
          : Math.min(
              maxFirstVisibleRow,
              requestedFirstVisibleRow
            );
        table.setFirstVisibleRow(nextFirstVisibleRow);
        core?.applyChanges?.();
        return {
          handled: true,
          tableId: tableNode.id,
          previousFirstVisibleRow,
          nextFirstVisibleRow,
          scrolled: nextFirstVisibleRow !== previousFirstVisibleRow,
          requestedLoad,
          bindingLength,
          bindingLengthFinal,
        };
      }
      return { handled: false, scrolled: false };
    }, direction).catch(() => ({ handled: false, scrolled: false }));
    if (ui5Result.handled) {
      await pageWait(page, 350);
      return ui5Result.scrolled || ui5Result.requestedLoad || direction === "top";
    }
  }

  const directScrollbarSelectors = [
    "#__xmlview3--table-vsb",
    "[id$='-table-vsb']",
    ".sapUiTableVSb",
  ];

  const directScrollbar = await firstExistingTarget(page, directScrollbarSelectors);
  if (directScrollbar) {
    const scrolled = await directScrollbar.target
      .locator(directScrollbar.selector)
      .first()
      .evaluate((node, scrollDirection) => {
        const maxScrollable = node.scrollHeight - node.clientHeight;
        if (maxScrollable <= 0) {
          return false;
        }

        const previousTop = node.scrollTop;
        if (scrollDirection === "top") {
          node.scrollTop = 0;
        } else {
          node.scrollTop = Math.min(maxScrollable, previousTop + Math.max(node.clientHeight * 0.9, 280));
        }

        return node.scrollTop !== previousTop;
      }, direction)
      .catch(() => false);

    if (scrolled) {
      return true;
    }
  }

  const anchor = await findVisibleRowAnchor(page, level);
  if (!anchor) {
    return false;
  }

  const scrolled = await anchor.evaluate((node, scrollDirection) => {
    const scrollableSelectors = [
      ".sapUiTableVSb",
      ".sapUiTableCtrlScr",
      ".sapUiTableCtrlCnt",
      ".sapUiTableCCnt",
      ".sapUiTableRowHdrScr",
    ];

    const tryScroll = (el) => {
      if (!el) return false;
      const maxScrollable = el.scrollHeight - el.clientHeight;
      if (maxScrollable <= 0) return false;
      const previousTop = el.scrollTop;
      if (scrollDirection === "top") {
        el.scrollTop = 0;
      } else {
        el.scrollTop = Math.min(maxScrollable, previousTop + Math.max(el.clientHeight * 0.85, 240));
      }
      return el.scrollTop !== previousTop;
    };

    const tableRoot = node.closest("#__xmlview3--table") || node.closest(".sapUiTable");
    if (tableRoot) {
      for (const selector of scrollableSelectors) {
        const candidates = Array.from(tableRoot.querySelectorAll(selector));
        for (const candidate of candidates) {
          if (tryScroll(candidate)) {
            return true;
          }
        }
      }
    }

    return false;
  }, direction).catch(() => false);

  return scrolled;
}

async function findVisibleRowAnchor(page, level) {
  for (const target of listSearchTargets(page)) {
    const rows = target.locator(`tr[role='row'][aria-level='${level}']`);
    const count = await rows.count().catch(() => 0);
    for (let index = 0; index < count; index += 1) {
      const row = rows.nth(index);
      if (await row.isVisible().catch(() => false)) {
        return row;
      }
    }
  }

  return null;
}

async function readPoValueFromRow(row) {
  const poCellSelectors = [
    "td[data-sap-ui-colid*='POContractNumber'] .sapUiCompSmartFieldValue",
    "td[data-sap-ui-colid*='POContractNumber'] input",
    "td[aria-colindex='2'] .sapUiCompSmartFieldValue",
    "td[aria-colindex='2'] input",
  ];

  for (const selector of poCellSelectors) {
    const locator = row.locator(selector).first();
    if (await locator.count().catch(() => 0)) {
      const value = await locator.inputValue().catch(async () => {
        return await locator.innerText().catch(() => "");
      });
      if (String(value || "").trim()) {
        return String(value).trim();
      }
    }
  }

  return normalizeSnippet(await row.innerText().catch(() => ""), 100);
}

async function resolveOptionRoot(target, selector, locatorOverride = null) {
  const locator = locatorOverride || target.locator(selector).first();
  const tagName = await locator.evaluate((node) => node.tagName.toLowerCase()).catch(() => "");
  if (tagName === "li") {
    return locator;
  }

  return locator.locator("xpath=ancestor::li[@role='option'][1]").first();
}

async function pageWait(page, ms) {
  await page.waitForTimeout(ms).catch(() => {});
}

function isPageClosed(page) {
  try {
    return !page || page.isClosed();
  } catch {
    return true;
  }
}

async function setTaskTypeOptionSelectedByText(page, optionText, selected, timeoutMs) {
  const popupListSelectors = [
    "#application-taskcenter-display-component---worklist--taskDefinitionFilter-popup-list-listUl",
    "[id$='taskDefinitionFilter-popup-list-listUl']",
    "ul[role='listbox'][aria-multiselectable='true'].sapMListUl",
  ];

  for (let attempt = 0; attempt < 5; attempt += 1) {
    await openTaskTypePopup(page, popupListSelectors, timeoutMs).catch(() => {});
    const optionRoot = await findTaskTypeOptionByText(page, optionText);
    if (!optionRoot) {
      await pageWait(page, 350);
      continue;
    }

    const optionSelected = await isTaskTypeOptionLocatorSelected(optionRoot);
    const fieldSelected = await isTaskTypeSelectedInField(page, optionText);
    const currentStateMatches = selected
      ? optionSelected || fieldSelected
      : !optionSelected && !fieldSelected;
    if (currentStateMatches) {
      return;
    }

    await optionRoot.scrollIntoViewIfNeeded().catch(() => {});
    const checkbox = optionRoot.locator(".sapMCbBg, [role='checkbox']").first();
    if (await checkbox.isVisible().catch(() => false)) {
      await checkbox.click().catch(async () => optionRoot.click());
    } else {
      await optionRoot.click();
    }
    const changed = await waitFor(async () => {
      const nextOptionSelected = await isTaskTypeOptionLocatorSelected(optionRoot);
      const nextFieldSelected = await isTaskTypeSelectedInField(page, optionText);
      return selected
        ? nextOptionSelected || nextFieldSelected
        : !nextOptionSelected && !nextFieldSelected;
    }, 5000, 150).then(() => true).catch(() => false);

    if (changed) {
      return;
    }

    await pageWait(page, 300);
  }

  const debugInfo = await collectTaskTypeDebug(page);
  throw new Error(
    `Task Type option did not reach expected state: ${optionText} => ` +
    `${selected ? "selected" : "not selected"}. Debug: ${JSON.stringify(debugInfo)}`
  );
}

async function ensureTaskTypeOptionSelectedByText(page, optionText) {
  const popupListSelectors = [
    "#application-taskcenter-display-component---worklist--taskDefinitionFilter-popup-list-listUl",
    "[id$='taskDefinitionFilter-popup-list-listUl']",
    "ul[role='listbox'][aria-multiselectable='true'].sapMListUl",
  ];

  for (let attempt = 0; attempt < 5; attempt += 1) {
    await openTaskTypePopup(page, popupListSelectors, timeoutMs).catch(() => {});
    const optionRoot = await findTaskTypeOptionByText(page, optionText);
    if (!optionRoot) {
      await pageWait(page, 350);
      continue;
    }

    const optionSelected = await isTaskTypeOptionLocatorSelected(optionRoot);
    const fieldSelected = await isTaskTypeSelectedInField(page, optionText);
    const currentStateMatches = selected
      ? optionSelected || fieldSelected
      : !optionSelected && !fieldSelected;
    if (currentStateMatches) {
      return;
    }

    await optionRoot.scrollIntoViewIfNeeded().catch(() => {});
    const checkbox = optionRoot.locator(".sapMCbBg, [role='checkbox']").first();
    if (await checkbox.isVisible().catch(() => false)) {
      await checkbox.click().catch(async () => optionRoot.click());
    } else {
      await optionRoot.click();
    }
    const changed = await waitFor(async () => {
      const nextOptionSelected = await isTaskTypeOptionLocatorSelected(optionRoot);
      const nextFieldSelected = await isTaskTypeSelectedInField(page, optionText);
      return selected
        ? nextOptionSelected || nextFieldSelected
        : !nextOptionSelected && !nextFieldSelected;
    }, 5000, 150).then(() => true).catch(() => false);

    if (changed) {
      return;
    }

    await pageWait(page, 300);
  }

  const debugInfo = await collectTaskTypeDebug(page);
  throw new Error(
    `Task Type option did not reach expected state: ${optionText} => ` +
    `${selected ? "selected" : "not selected"}. Debug: ${JSON.stringify(debugInfo)}`
  );
}

async function isTaskTypeOptionSelectedByText(page, optionText) {
  if (await isTaskTypeSelectedInField(page, optionText)) {
    return true;
  }

  const optionRoot = await findTaskTypeOptionByText(page, optionText);
  if (!optionRoot) {
    return false;
  }

  return isTaskTypeOptionLocatorSelected(optionRoot);
}

function normalizeDecisionValue(value) {
  const normalized = String(value ?? "").trim().toLowerCase();
  if (normalized === "accept") {
    return "Accept";
  }
  if (normalized === "reject") {
    return "Reject";
  }

  return String(value ?? "").trim();
}

function optionTextsEqualIgnoreCase(left, right) {
  const normalize = (value) => normalizeSnippet(value, 160)
    .toLocaleLowerCase("en-US");
  return Boolean(normalize(left)) && normalize(left) === normalize(right);
}

function normalizePoValue(value) {
  const normalized = String(value ?? "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "")
    .replace(/^O/, "0");

  if (/^\d+(\.0+)?$/.test(normalized)) {
    return normalized.replace(/\.0+$/, "");
  }

  return normalized;
}

async function findTaskTypeOptionByText(page, optionText) {
  for (const target of listSearchTargets(page)) {
    const optionRoot = target
      .locator("li.sapMMultiComboBoxItem[role='option'], li[role='option'].sapMMultiComboBoxItem, li[role='option']")
      .filter({ hasText: optionText })
      .first();

    const visible = await optionRoot.isVisible().catch(() => false);
    if (visible) {
      return optionRoot;
    }
  }

  return null;
}

async function openTaskTypePopup(page, popupListSelectors, timeoutMs) {
  if (await anyVisible(page, popupListSelectors)) {
    return;
  }

  if (await anyVisible(page, TASK_TYPE_FILTER_ARROW_SELECTORS)) {
    await clickFirstVisible(page, TASK_TYPE_FILTER_ARROW_SELECTORS);
  } else {
    const filterFieldTarget = await firstVisibleTarget(page, TASK_TYPE_FILTER_FIELD_SELECTORS);
    if (filterFieldTarget) {
      const field = resolveMatchLocator(filterFieldTarget);
      await field.click().catch(() => {});
      await page.keyboard.press("Alt+ArrowDown").catch(() => {});
    }
  }

  await waitForAny(
    page,
    popupListSelectors,
    Math.min(normalizeTaskCenterLoadTimeoutMs(timeoutMs), 60000)
  );
  await pageWait(page, 200);
}

async function trySelectTaskTypeOptionByTyping(page, optionText) {
  const filterInputSelectors = [
    "#application-taskcenter-display-component---worklist--taskDefinitionFilter-inner",
    "[id$='taskDefinitionFilter-inner']",
    "[id*='taskDefinitionFilter'] input[role='combobox']",
    "input[name='taskDefinition']",
    "[role='combobox'][aria-label*='Task Type']",
    "input[aria-label*='Task Type']",
    "xpath=//*[normalize-space()='Task Type' or normalize-space()='Task Type:']/following::*[@role='combobox' or self::input][1]",
  ];
  const popupListSelectors = [
    "#application-taskcenter-display-component---worklist--taskDefinitionFilter-popup-list-listUl",
    "[id$='taskDefinitionFilter-popup-list-listUl']",
    "ul[role='listbox'][aria-multiselectable='true'].sapMListUl",
  ];

  await openTaskTypePopup(page, popupListSelectors);
  const inputTarget = await firstVisibleTarget(page, filterInputSelectors);
  if (!inputTarget) {
    return;
  }

  const input = resolveMatchLocator(inputTarget);
  await input.click().catch(() => {});
  await page.keyboard.press(process.platform === "win32" ? "Control+A" : "Meta+A").catch(() => {});
  await input.fill(optionText);
  await pageWait(page, 250);

  const optionRoot = await findTaskTypeOptionByText(page, optionText);
  if (optionRoot) {
    await optionRoot.click().catch(() => {});
  }

  await input.press("Enter").catch(() => {});
  await pageWait(page, 250);
}

async function isTaskTypeSelectedInField(page, optionText) {
  const fieldSelectors = [
    "#application-taskcenter-display-component---worklist--taskDefinitionFilter",
    "[id$='taskDefinitionFilter']",
    "[role='combobox'][aria-label*='Task Type']",
    "xpath=//*[normalize-space()='Task Type' or normalize-space()='Task Type:']/following::*[@role='combobox' or self::input or contains(@class,'sapMInputBase')][1]",
  ];

  for (const target of listSearchTargets(page)) {
    for (const selector of fieldSelectors) {
      const field = target.locator(selector).first();
      const visible = await field.isVisible().catch(() => false);
      if (!visible) {
        continue;
      }

      const text = [
        await field.innerText().catch(() => ""),
        await field.inputValue().catch(() => ""),
        await field.getAttribute("aria-label").catch(() => ""),
        await field.getAttribute("title").catch(() => ""),
      ].filter(Boolean).join(" ");
      if (text.includes(optionText)) {
        return true;
      }
    }
  }

  return false;
}

async function collectTaskTypeDebug(page) {
  const filterFieldSelectors = [
    "#application-taskcenter-display-component---worklist--taskDefinitionFilter",
    "[id$='taskDefinitionFilter']",
    "[role='combobox'][aria-label*='Task Type']",
    "xpath=//*[normalize-space()='Task Type' or normalize-space()='Task Type:']/following::*[@role='combobox' or self::input or contains(@class,'sapMInputBase')][1]",
  ];
  const popupOptionSelectors = [
    "li.sapMMultiComboBoxItem[role='option']",
    "li[role='option'].sapMMultiComboBoxItem",
    "li[role='option']",
  ];

  let fieldText = "";
  let popupVisible = false;
  const optionStates = [];

  for (const target of listSearchTargets(page)) {
    for (const selector of filterFieldSelectors) {
      const field = target.locator(selector).first();
      if (await field.isVisible().catch(() => false)) {
        fieldText = await field.innerText().catch(() => "");
        break;
      }
    }

    const options = target.locator(popupOptionSelectors.join(", "));
    const count = await options.count().catch(() => 0);
    if (count > 0) {
      popupVisible = true;
      for (let index = 0; index < Math.min(count, 8); index += 1) {
        const option = options.nth(index);
        const visible = await option.isVisible().catch(() => false);
        if (!visible) {
          continue;
        }

        optionStates.push({
          text: normalizeSnippet(await option.innerText().catch(() => ""), 120),
          ariaSelected: await option.getAttribute("aria-selected").catch(() => ""),
        });
      }
    }
  }

  return {
    url: page.url(),
    title: await safeTitle(page),
    fieldText: normalizeSnippet(fieldText, 200),
    popupVisible,
    optionStates,
    bodyTextSnippet: await readBodySnippet(page),
  };
}

async function collectVisibleTaskTypeOptionTexts(page) {
  const popupOptionSelectors = [
    "li.sapMMultiComboBoxItem[role='option']",
    "li[role='option'].sapMMultiComboBoxItem",
    "li[role='option']",
  ];
  const optionTexts = [];

  for (const target of listSearchTargets(page)) {
    const options = target.locator(popupOptionSelectors.join(", "));
    const count = await options.count().catch(() => 0);
    for (let index = 0; index < count; index += 1) {
      const option = options.nth(index);
      const visible = await option.isVisible().catch(() => false);
      if (!visible) {
        continue;
      }

      const text = normalizeSnippet(await option.innerText().catch(() => ""), 120);
      if (text && !optionTexts.includes(text)) {
        optionTexts.push(text);
      }
    }
  }

  return optionTexts;
}

async function isTaskTypeOptionLocatorSelected(optionRoot) {
  return optionRoot.evaluate((node) => {
    const ariaSelected = node.getAttribute("aria-selected");
    if (ariaSelected === "true") {
      return true;
    }

    if (node.querySelector(".sapMCbMarkChecked")) {
      return true;
    }
    const checkbox = node.querySelector("[role='checkbox']");
    return checkbox?.getAttribute("aria-checked") === "true";
  }).catch(() => false);
}

async function searchCaseNumber(page, caseNumber, options = {}) {
  const maxAttempts = Math.max(
    1,
    Math.min(
      5,
      Number(options.maxAttempts) || TASK_CENTER_CASE_SEARCH_MAX_ATTEMPTS
    )
  );
  const timeoutMs = normalizeTaskCenterLoadTimeoutMs(
    options.timeoutMs || DEFAULT_TASK_CENTER_LOAD_TIMEOUT_MS
  );
  const selectedTaskTypes = Array.isArray(options.selectedTaskTypes)
    ? options.selectedTaskTypes.map((value) => String(value || "").trim()).filter(Boolean)
    : [];
  const showRunBadge = typeof options.showRunBadge === "function"
    ? options.showRunBadge
    : async () => {};
  let lastResult = null;
  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (attempt > 1) {
      await showRunBadge(
        `Case ${caseNumber} 未在结果中出现，正在自动重试搜索（${attempt}/${maxAttempts}）`,
        {
          phase: "case-search-retry",
          caseNumber,
          attempt,
          maxAttempts,
          selectedTaskTypes,
        }
      );
      await page.keyboard.press("Escape").catch(() => {});
      await waitForTaskCenterReady(page, timeoutMs);
      if (attempt === maxAttempts) {
        await configureTaskCenterFilter(page, timeoutMs);
      }
      await pageWait(page, 650);
    }

    let singleAttemptResult = null;
    try {
      singleAttemptResult = await searchCaseNumberOnce(page, caseNumber);
      lastError = null;
    } catch (error) {
      lastError = error;
      singleAttemptResult = {
        caseNumber,
        searchBoxValue: "",
        pageTextSnippet: "",
        searchError: error.message || "Task Center search attempt failed.",
      };
    }

    const rowTexts = await collectTaskCenterRowTexts(page);
    const evaluation = evaluateTaskCenterCaseSearch(
      rowTexts,
      caseNumber,
      attempt,
      maxAttempts
    );
    const matchedCaseRow = evaluation.pageMatchedCaseNumber
      ? await findTaskCenterCaseRow(page, caseNumber, selectedTaskTypes)
      : null;
    const taskType = matchedCaseRow?.taskType || extractTaskCenterTaskType(
      evaluation.matchingRowText,
      caseNumber,
      selectedTaskTypes
    );
    lastResult = {
      ...singleAttemptResult,
      ...evaluation,
      selectedTaskTypes,
      taskType,
      taskTypeResolvedBeforeOpenInApp: Boolean(taskType),
    };
    log("Task Center Case search attempt completed.", {
      caseNumber,
      attempt,
      maxAttempts,
      pageMatchedCaseNumber: evaluation.pageMatchedCaseNumber,
      retryScheduled: evaluation.retryScheduled,
      rowCount: evaluation.rowCount,
      matchingRowText: evaluation.matchingRowText,
      taskType,
      searchError: singleAttemptResult.searchError || "",
    });

    if (evaluation.pageMatchedCaseNumber && taskType) {
      return lastResult;
    }
    if (attempt < maxAttempts) {
      await pageWait(page, 750);
    }
  }

  const typeResolutionFailed = Boolean(
    lastResult?.pageMatchedCaseNumber && !lastResult?.taskType
  );
  const elementMapPath = await captureAndPersistTaskCenterCaseActionMap(
    page,
    caseNumber,
    typeResolutionFailed ? "task-type-not-resolved" : "case-not-found"
  ).catch(() => "");
  const lastSearchError = lastError?.message || lastResult?.searchError || "";
  if (lastError && (isBrowserTargetClosedError(lastError) || isPageClosed(page))) {
    throw lastError;
  }
  if (typeResolutionFailed) {
    throw createTaskCenterSearchFailure({
      code: TASK_CENTER_SEARCH_FAILURE_CODES.TASK_TYPE_NOT_RESOLVED,
      caseNumber,
      attemptCount: maxAttempts,
      lastSearchError,
      diagnosticPath: elementMapPath,
    });
  }
  throw createTaskCenterSearchFailure({
    code: TASK_CENTER_SEARCH_FAILURE_CODES.CASE_NOT_FOUND,
    caseNumber,
    attemptCount: maxAttempts,
    lastSearchError,
    diagnosticPath: elementMapPath,
  });
}

async function searchCaseNumberOnce(page, caseNumber) {
  const inputSelectors = [
    "#application-taskcenter-display-component---inboxTable--searchField-I",
    "[id$='searchField-I']",
    "[id*='inboxTable--searchField-I']",
    "input[type='search'][placeholder*='Task Title']",
    "input[type='search'][aria-label*='Task Title']",
    "input[placeholder*='Task Title']",
    "input[aria-label*='Task Title']",
  ];
  const submitSelectors = [
    "#application-taskcenter-display-component---worklist--filterBar-btnGo",
    "[id$='filterBar-btnGo']",
    "[id*='filterBar-btnGo']",
    "[id$='searchField-search']",
    "[id*='searchField-search']",
    "button[aria-label='Search']",
    "button[title='Search']",
    "button:has-text(\"Go\")",
  ];

  await waitForAny(page, inputSelectors, 60000);
  const inputTarget = await firstVisibleTarget(page, inputSelectors);
  if (!inputTarget) {
    const debugInfo = await collectTaskCenterDebug(page);
    throw new Error(`Task Center search input did not become visible. Debug: ${JSON.stringify(debugInfo)}`);
  }

  const previousVisibleRows = await collectTaskCenterRowTexts(page);
  const input = resolveMatchLocator(inputTarget);
  await input.click();
  await page.keyboard.press(process.platform === "win32" ? "Control+A" : "Meta+A").catch(() => {});
  await input.fill("");
  await input.fill(caseNumber);
  await input.press("Enter").catch(() => {});

  let resultsUpdated = await waitForTaskCenterSearchResults(page, caseNumber, previousVisibleRows, 5000)
    .then(() => true)
    .catch(() => false);

  if (!resultsUpdated) {
    const submitTarget = await firstVisibleTarget(page, submitSelectors);
    if (submitTarget) {
      await resolveMatchLocator(submitTarget).click().catch(() => {});
      await pageWait(page, 350);
    } else {
      await input.press("Enter").catch(() => {});
    }

    await waitForTaskCenterSearchResults(page, caseNumber, previousVisibleRows, 12000);
    resultsUpdated = true;
  }

  if (!resultsUpdated) {
    const debugInfo = await collectTaskCenterDebug(page);
    throw new Error(`Task Center search results did not update for Case Number ${caseNumber}. Debug: ${JSON.stringify(debugInfo)}`);
  }

  await waitForNoBlockingLayer(page, 12000);

  const bodyText = await page.locator("body").innerText().catch(() => "");
  const visibleRowTexts = await collectTaskCenterRowTexts(page);
  return {
    caseNumber,
    searchBoxValue: await input.inputValue().catch(() => caseNumber),
    pageMatchedCaseNumber: visibleRowTexts.some((rowText) => {
      return taskCenterRowMatchesCaseNumber(rowText, caseNumber);
    }),
    visibleRowTexts,
    pageTextSnippet: normalizeSnippet(bodyText, 300),
  };
}

async function waitForTaskCenterSearchResults(page, caseNumber, previousVisibleRows, timeoutMs) {
  await waitFor(async () => {
    const visibleRows = await collectTaskCenterRowTexts(page);
    if (visibleRows.some((rowText) => rowText.includes(caseNumber))) {
      return true;
    }

    if (
      visibleRows.length > 0 &&
      previousVisibleRows.length > 0 &&
      JSON.stringify(visibleRows) !== JSON.stringify(previousVisibleRows)
    ) {
      return visibleRows.some((rowText) => rowText.toLowerCase().includes(caseNumber.toLowerCase()));
    }

    const bodyText = await page.locator("body").innerText().catch(() => "");
    const loweredBodyText = bodyText.toLowerCase();
    if (
      loweredBodyText.includes("no data") ||
      loweredBodyText.includes("no items") ||
      loweredBodyText.includes("no tasks")
    ) {
      return true;
    }

    return false;
  }, timeoutMs, 250);
}

async function collectTaskCenterRowTexts(page) {
  const rowTexts = [];

  for (const target of listSearchTargets(page)) {
    for (const selector of TASK_CENTER_RESULT_ROW_SELECTORS) {
      const rows = target.locator(selector);
      const count = await rows.count().catch(() => 0);
      for (let index = 0; index < Math.min(count, 50); index += 1) {
        const row = rows.nth(index);
        const visible = await row.isVisible().catch(() => false);
        if (!visible) {
          continue;
        }

        const text = normalizeSnippet(await row.innerText().catch(() => ""), 240);
        if (text && !rowTexts.includes(text)) {
          rowTexts.push(text);
        }
      }
    }
  }

  return rowTexts;
}

async function findTaskCenterCaseRow(page, caseNumber, knownTaskTypes = []) {
  for (const target of listSearchTargets(page)) {
    for (const selector of TASK_CENTER_RESULT_ROW_SELECTORS) {
      const rows = target.locator(selector);
      const count = await rows.count().catch(() => 0);
      for (let index = 0; index < Math.min(count, 50); index += 1) {
        const row = rows.nth(index);
        if (!await row.isVisible().catch(() => false)) continue;
        const rowText = normalizeSnippet(await row.innerText().catch(() => ""), 500);
        if (!taskCenterRowMatchesCaseNumber(rowText, caseNumber)) continue;
        const rowId = await row.getAttribute("id").catch(() => "");
        const originalTaskType = await readOriginalTaskCenterTaskType(
          target,
          rowId
        );
        return {
          target,
          selector,
          row,
          rowIndex: index,
          rowId,
          rowText,
          taskType: originalTaskType || extractTaskCenterTaskType(
            rowText,
            caseNumber,
            knownTaskTypes
          ),
        };
      }
    }
  }
  return null;
}

async function readOriginalTaskCenterTaskType(target, rowId) {
  const bindingKey = extractTaskCenterRowBindingKey(rowId);
  if (!bindingKey) return "";

  const selector = `[id*='taskTypeNameStatus-${bindingKey}']`;
  const candidates = target.locator(selector);
  const count = await candidates.count().catch(() => 0);
  for (let index = 0; index < Math.min(count, 10); index += 1) {
    const candidate = candidates.nth(index);
    if (!await candidate.isVisible().catch(() => false)) continue;
    const taskType = await candidate.evaluate((node) => {
      const normalize = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
      const controlId = node.getAttribute("data-sap-ui") || node.id;
      const control = window.sap?.ui?.getCore?.()?.byId?.(controlId);
      for (const getterName of ["getText", "getTitle", "getValue"]) {
        if (typeof control?.[getterName] !== "function") continue;
        const value = normalize(control[getterName]());
        if (value) return value;
      }
      const bindingObject = control?.getBindingContext?.()?.getObject?.();
      if (bindingObject && typeof bindingObject === "object") {
        for (const key of [
          "TaskDefinitionName",
          "TaskDefinitionTitle",
          "TaskType",
          "taskType",
        ]) {
          const value = normalize(bindingObject[key]);
          if (value) return value;
        }
      }
      return normalize(node.textContent);
    }).catch(() => "");
    if (taskType) return normalizeTaskCenterTaskType(taskType);
  }
  return "";
}

async function waitForNoBlockingLayer(page, timeoutMs) {
  const blockingLayerSelectors = [
    "#sap-ui-blocklayer-popup",
    ".sapUiBLy",
  ];

  await waitFor(async () => {
    for (const selector of blockingLayerSelectors) {
      const locator = page.locator(selector);
      const count = await locator.count().catch(() => 0);
      for (let index = 0; index < count; index += 1) {
        const layer = locator.nth(index);
        const visible = await layer.isVisible().catch(() => false);
        if (!visible) {
          continue;
        }

        const blocking = await layer.evaluate((node) => {
          const style = window.getComputedStyle(node);
          if (style.display === "none" || style.visibility === "hidden" || style.pointerEvents === "none") {
            return false;
          }

          const opacity = Number(style.opacity || "1");
          return opacity > 0;
        }).catch(() => false);

        if (blocking) {
          return false;
        }
      }
    }

    return true;
  }, timeoutMs, 250);
}

async function collectTaskCenterDebug(page) {
  return {
    url: page.url(),
    title: await safeTitle(page),
    frameSummaries: await collectFrameSummaries(page),
    idsContainingTaskDefinitionFilter: await collectIdsContaining(page, "taskDefinitionFilter"),
    idsContainingSearchField: await collectIdsContaining(page, "searchField"),
    visibleTaskCenterSelector: await firstVisibleSelector(page, TASK_CENTER_READY_SELECTORS),
    allBodyTextSnippet: await readAllBodySnippet(page, 1200),
    bodyTextSnippet: await readBodySnippet(page),
  };
}

async function waitForTaskCenterReady(page, timeoutMs) {
  const effectiveTimeoutMs = normalizeTaskCenterLoadTimeoutMs(timeoutMs);
  const ready = await waitForTaskCenterState(
    page,
    () => isTaskCenterSurfaceReady(page),
    effectiveTimeoutMs,
    "initial-load"
  ).then(() => true).catch(() => false);

  if (ready) {
    await pageWait(page, 400);
    return;
  }

  const debugInfo = await collectTaskCenterDebug(page);
  if (isTaskCenterShellOnly(debugInfo)) {
    const recovered = await recoverTaskCenterReadyFromShell(page, effectiveTimeoutMs);
    if (recovered) {
      await pageWait(page, 600);
      return;
    }
  }

  const finalDebugInfo = await collectTaskCenterDebug(page).catch(() => debugInfo);
  throw new Error(
    `Task Center worklist did not finish loading within ${effectiveTimeoutMs}ms. ` +
    `Debug: ${JSON.stringify(finalDebugInfo)}`
  );
}

async function waitForTaskCenterControls(page, selectors, timeoutMs) {
  const effectiveTimeoutMs = normalizeTaskCenterLoadTimeoutMs(timeoutMs);
  await waitForTaskCenterState(
    page,
    () => anyVisible(page, selectors),
    effectiveTimeoutMs,
    "filter-controls"
  ).catch(() => {
    throw new Error(
      `Timed out waiting ${effectiveTimeoutMs}ms for the Task Type filter controls: ` +
      selectors.join(", ")
    );
  });
}

async function waitForTaskCenterState(page, predicate, timeoutMs, phase) {
  const startedAt = Date.now();
  let slowLoadNoticeShown = false;
  await waitFor(async () => {
    if (isPageClosed(page)) {
      throw new Error(`Task Center browser page closed during ${phase}.`);
    }

    if (!slowLoadNoticeShown && Date.now() - startedAt >= 45000) {
      slowLoadNoticeShown = true;
      log("Task Center is still loading; continuing to wait.", {
        phase,
        timeoutMs,
        url: page.url(),
      });
      await showAutomationBadge(page, {
        title: "SAP BTP PO Decision 自动化",
        message: "SAP Task Center 页面加载较慢，执行器仍在等待，请稍候",
        details: {
          phase: "task-center-slow-load",
        },
      }).catch(() => {});
    }

    return await predicate();
  }, timeoutMs, 500);
}

async function isTaskCenterSurfaceReady(page) {
  if (await anyVisible(page, TASK_CENTER_READY_SELECTORS)) {
    return true;
  }

  if (!page.url().includes("taskcenter-display")) {
    return false;
  }

  const bodyText = (await readAllBodySnippet(page, 3000)).toLowerCase();
  return (
    bodyText.includes("task type") ||
    bodyText.includes("adapt filters") ||
    bodyText.includes("search by task title") ||
    /\btasks\s*\(\d+\)/i.test(bodyText)
  );
}

function isTaskCenterShellOnly(debugInfo) {
  const url = String(debugInfo?.url || "");
  const title = String(debugInfo?.title || "").toLowerCase();
  const bodyText = String(
    debugInfo?.allBodyTextSnippet || debugInfo?.bodyTextSnippet || ""
  ).toLowerCase();
  if (!url.includes("taskcenter-display") || !title.includes("task center")) {
    return false;
  }
  return !(
    bodyText.includes("task type") ||
    bodyText.includes("adapt filters") ||
    bodyText.includes("search by task title") ||
    /\btasks\s*\(\d+\)/i.test(bodyText)
  );
}

async function recoverTaskCenterReadyFromShell(page, timeoutMs) {
  const recoveryTimeoutMs = Math.min(
    normalizeTaskCenterLoadTimeoutMs(timeoutMs),
    90000
  );
  log("Task Center remained on the shell; reloading once.", {
    url: page.url(),
    recoveryTimeoutMs,
  });
  await showAutomationBadge(page, {
    title: "SAP BTP PO Decision 自动化",
    message: "Task Center 内层页面未响应，正在自动刷新恢复",
    details: {
      phase: "task-center-recovery",
    },
  }).catch(() => {});
  await page.reload({
    waitUntil: "domcontentloaded",
    timeout: Math.min(recoveryTimeoutMs, 60000),
  }).catch(() => {});
  await pageWait(page, 1500);

  return await waitForTaskCenterState(
    page,
    () => isTaskCenterSurfaceReady(page),
    recoveryTimeoutMs,
    "recovery"
  ).then(() => true).catch(() => false);
}

async function waitForOpenInAppReady(page, timeoutMs) {
  const readySelectors = [
    "tr[role='row'][aria-level='1']",
    "[id*='table-rows-row0']",
    "#__xmlview3--table",
    "#__button29",
    "[id$='table-vsb']",
    ".sapUiTableVSb",
    "text=My Inbox",
  ];

  const readyBySelectors = await waitForAny(
    page,
    readySelectors,
    Math.min(timeoutMs, 15000)
  ).then(() => true).catch(() => false);

  if (readyBySelectors) {
    const tableReady = await waitForPoTableData(page, Math.min(timeoutMs, 18000))
      .then(() => true)
      .catch(() => false);
    if (tableReady) {
      await pageWait(page, 250);
      return;
    }

    await pageWait(page, 350);
    return;
  }

  const url = page.url();
  if (url.includes("WorkflowTask-DisplayMyInbox") || url.includes("detail_deep")) {
    const tableReady = await waitForPoTableData(page, Math.min(timeoutMs, 20000))
      .then(() => true)
      .catch(() => false);
    if (tableReady) {
      log("Treating Open in App page as ready based on route and PO table data.", {
        url,
        title: await safeTitle(page),
      });
      await pageWait(page, 250);
      return;
    }

    const surfaceReady = await isOpenInAppSurfaceReady(page);
    if (surfaceReady) {
      log("Treating Open in App page as ready based on route and visible inbox surface.", {
        url,
        title: await safeTitle(page),
        frameSummaries: await collectFrameSummaries(page),
      });
      await pageWait(page, 350);
      return;
    }
  }

  const debugInfo = await collectOpenInAppReadyDebug(page);
  throw new Error(`Open in App page did not become ready. Debug: ${JSON.stringify(debugInfo)}`);
}

async function isOpenInAppSurfaceReady(page) {
  const title = (await safeTitle(page)).toLowerCase();
  if (title.includes("my inbox")) {
    return true;
  }

  const bodySnippet = (await readBodySnippet(page)).toLowerCase();
  if (bodySnippet.includes("my inbox")) {
    return true;
  }

  const frameSummaries = await collectFrameSummaries(page);
  return frameSummaries.some((frame) => {
    const frameText = String(frame.bodyTextSnippet || "").toLowerCase();
    const frameUrl = String(frame.url || "").toLowerCase();
    return (
      frameText.includes("my inbox") ||
      frameText.includes("review sub-ticket resolution") ||
      frameText.includes("handle request") ||
      frameUrl.includes("workflowtask-displaymyinbox") ||
      frameUrl.includes("detail_deep")
    );
  });
}

async function isPotentialOpenInAppSurface(page) {
  if (isPageClosed(page)) {
    return false;
  }

  const url = page.url();
  if (url && !url.includes("taskcenter-display")) {
    return true;
  }

  return await anyVisible(page, [
    "#__xmlview3--table",
    "#__button29",
    "[id$='table-vsb']",
    ".sapUiTableVSb",
    "text=My Inbox",
  ]).catch(() => false);
}

async function collectOpenInAppReadyDebug(page) {
  return {
    url: page.url(),
    title: await safeTitle(page),
    frameSummaries: await collectFrameSummaries(page),
    bodyTextSnippet: await readBodySnippet(page),
  };
}

async function collectIdsContaining(page, substring) {
  const matches = [];
  for (const target of listSearchTargets(page)) {
    try {
      const ids = await target.locator(`[id*='${substring}']`).evaluateAll((nodes) =>
        nodes
          .map((node) => node.id)
          .filter(Boolean)
          .slice(0, 20)
      );
      if (ids.length > 0) {
        matches.push({
          frameUrl: readTargetUrl(target),
          ids,
        });
      }
    } catch {
      // Ignore per-target failures and keep collecting.
    }
  }

  return matches;
}

async function collectFrameSummaries(page) {
  const summaries = [];
  const frames = page.frames();
  for (let index = 0; index < frames.length; index += 1) {
    const frame = frames[index];
    let bodyTextSnippet = "";
    try {
      bodyTextSnippet = normalizeSnippet(await frame.locator("body").innerText(), 300);
    } catch {
      bodyTextSnippet = "";
    }

    summaries.push({
      index,
      url: frame.url(),
      name: frame.name(),
      bodyTextSnippet,
    });
  }

  return summaries;
}

async function capturePageState(page) {
  return {
    url: page?.url?.() ?? "",
    title: await safeTitle(page),
    pageTextSnippet: await readBodySnippet(page),
    visibleError: await readVisibleError(page),
    emailVisible: await anyVisible(page, [
      "input[name='loginfmt']",
      "input[type='email']",
      "input[placeholder*='example.com']",
      "input[placeholder*='someone']",
      "input[name='username']",
      "input[name='login']",
    ]),
    passwordVisible: await anyVisible(page, [
      ...MICROSOFT_PASSWORD_SELECTORS,
      ...GENERIC_PASSWORD_SELECTORS,
    ]),
    mfaVisible: (await isVisible(page, "input[name='otc']")) || (await isVisible(page, "#idTxtBx_SAOTCC_OTC")),
  };
}

async function readVisibleError(page) {
  if (!page) return "";

  const selectors = [
    "#passwordError",
    "#usernameError",
    "#errorText",
    "[role='alert']",
    ".alert-error",
  ];

  for (const selector of selectors) {
    if (await isVisible(page, selector)) {
      const text = await page.locator(selector).first().innerText().catch(() => "");
      if (text.trim()) {
        return text.trim();
      }
    }
  }

  return "";
}

async function readBodySnippet(page) {
  if (!page) return "";

  try {
    const text = await page.locator("body").innerText();
    return normalizeSnippet(text, 500);
  } catch {
    return "";
  }
}

async function readAllBodySnippet(page, maxLength = 1200) {
  if (!page) return "";

  const snippets = [];
  for (const target of listSearchTargets(page)) {
    try {
      const text = normalizeSnippet(await target.locator("body").innerText(), maxLength);
      if (text && !snippets.includes(text)) {
        snippets.push(text);
      }
    } catch {
      // A frame can be replaced while SAP UI5 is booting; keep reading the others.
    }
  }
  return normalizeSnippet(snippets.join(" | "), maxLength);
}

function normalizeSnippet(text, maxLength) {
  return String(text || "").replace(/\s+/g, " ").trim().slice(0, maxLength);
}

function normalizeTaskCenterLoadTimeoutMs(value) {
  const parsed = Number(value);
  if (Number.isFinite(parsed) && parsed > 0) {
    return Math.max(60000, Math.floor(parsed));
  }
  return DEFAULT_TASK_CENTER_LOAD_TIMEOUT_MS;
}

async function safeTitle(page) {
  try {
    return await page?.title?.();
  } catch {
    return "";
  }
}

async function waitForAny(page, selectors, timeout = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (isPageClosed(page)) {
      throw new Error(`Target page was closed while waiting for selectors: ${selectors.join(", ")}`);
    }
    const match = await firstVisibleTarget(page, selectors);
    if (match) {
      return match.selector;
    }
    await pageWait(page, 250);
  }
  throw new Error(`Timed out waiting for selectors: ${selectors.join(", ")}`);
}

async function waitFor(predicate, timeout = 20000, interval = 250) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  throw new Error("Timed out waiting for condition.");
}

async function clickFirstVisible(page, selectors) {
  const match = await firstVisibleTarget(page, selectors);
  if (match) {
    await resolveMatchLocator(match).click();
    return;
  }

  throw new Error(`No clickable selector found: ${selectors.join(", ")}`);
}

async function isVisible(page, selector) {
  try {
    return await page.locator(selector).first().isVisible();
  } catch {
    return false;
  }
}

async function anyVisible(page, selectors) {
  return Boolean(await firstVisibleTarget(page, selectors));
}

async function firstVisibleSelector(page, selectors) {
  const match = await firstVisibleTarget(page, selectors);
  return match?.selector || "";
}

async function firstVisibleTarget(page, selectors) {
  for (const target of listSearchTargets(page)) {
    for (const selector of selectors) {
      const locator = await firstUsableLocator(target, selector);
      if (locator) {
        return {
          target,
          selector,
          locator,
        };
      }
    }
  }

  return null;
}

function resolveMatchLocator(match) {
  return match?.locator || match.target.locator(match.selector).first();
}

async function resolveFirstVisibleLocator(page, selectors) {
  const match = await firstVisibleTarget(page, selectors);
  return match ? resolveMatchLocator(match) : null;
}

async function firstUsableLocator(target, selector) {
  const locator = target.locator(selector);
  const count = await locator.count().catch(() => 0);
  for (let index = 0; index < Math.min(count, 50); index += 1) {
    const candidate = locator.nth(index);
    const visible = await candidate.isVisible().catch(() => false);
    if (!visible) {
      continue;
    }

    const insideAutomationOverlay = await candidate.evaluate(
      (node, overlaySelector) => Boolean(node.closest(overlaySelector)),
      AUTOMATION_OVERLAY_SELECTOR
    ).catch(() => false);
    if (!insideAutomationOverlay) {
      return candidate;
    }
  }

  return null;
}

async function firstExistingTarget(page, selectors) {
  for (const target of listSearchTargets(page)) {
    for (const selector of selectors) {
      const count = await target.locator(selector).count().catch(() => 0);
      if (count > 0) {
        return {
          target,
          selector,
        };
      }
    }
  }

  return null;
}

function listSearchTargets(page) {
  const frames = page.frames().filter((frame) => frame !== page.mainFrame());
  return [page, ...frames];
}

function readTargetUrl(target) {
  try {
    return target.url();
  } catch {
    return "";
  }
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }

  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

function toBoolean(value, fallback) {
  return typeof value === "boolean" ? value : fallback;
}

function toNumber(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function previewUrl(url) {
  if (!url) return "";
  return url.length > 120 ? `${url.slice(0, 120)}...` : url;
}

async function ensureRuntimeFiles() {
  await mkdir(runtimeDataRoot, { recursive: true });
}

async function readJsonIfExists(filePath, fallback) {
  if (!existsSync(filePath)) {
    return fallback;
  }

  return JSON.parse(await readFile(filePath, "utf8"));
}

function toPublicActiveRun(run = {}) {
  const allowedKeys = [
    "runId",
    "startedAt",
    "totalRows",
    "browser",
    "browserMode",
    "inputFileName",
    "inputMode",
    "moduleId",
    "browserSessionId",
    "browserTabId",
    "browserPartition",
    "browserUrl",
    "browserProfileMode",
    "browserProfileId",
    "effectiveBrowserMode",
    "cancelable",
    "progress",
  ];
  return Object.fromEntries(
    allowedKeys
      .filter((key) => run[key] !== undefined)
      .map((key) => [key, run[key]])
  );
}

function buildHealthPayload() {
  const appId = String(process.env.TOS_AUTOMATION_APP_ID || "microsoft-login-n8n-demo").trim();
  const helperVersion = String(process.env.TOS_AUTOMATION_HELPER_VERSION || "").trim();
  const moduleVersion = String(process.env.TOS_AUTOMATION_MODULE_VERSION || "").trim();
  const moduleSource = String(process.env.TOS_AUTOMATION_MODULE_SOURCE || "bundled").trim();
  const moduleSha256 = String(process.env.TOS_AUTOMATION_MODULE_SHA256 || "").trim();
  const activeRunList = listActiveRuns().map(toPublicActiveRun);
  return {
    ok: true,
    appId,
    port: config.port,
    version: helperVersion,
    helperVersion,
    moduleVersion,
    moduleSource,
    moduleSha256,
    automationAppRoot,
    appRoot,
    capabilities: {
      routes: [
        "/run-login-file",
        "/api/run-login-file",
        "/run-ticket-owner-statistics",
        "/api/run-ticket-owner-statistics",
        "/run-ticket-owner-statistics-lookup",
        "/api/run-ticket-owner-statistics-lookup",
      ],
      modules: ["sap-btp-login", "ticket-owner-statistics"],
    },
    busy: activeRunList.length > 0,
    activeRun: activeRunList[0] || null,
    activeRuns: activeRunList,
    activeRunCount: activeRunList.length,
    retainedBrowserCount: retainedBrowserSessions.size,
    lastRun,
    dataDir: runtimeDataRoot,
    runtimeConfigPath,
    config: {
      host: config.host,
      port: config.port,
      appId,
      automationAppRoot,
      appRoot,
      browser: config.browser,
      browserChannel: GOOGLE_CHROME_BROWSER_CHANNEL,
      browserMode: GOOGLE_CHROME_BROWSER_MODE,
      headless: config.headless,
      slowMo: config.slowMo,
      navigationTimeoutMs: config.navigationTimeoutMs,
      taskCenterLoadTimeoutMs: config.taskCenterLoadTimeoutMs,
      staySignedInAction: config.staySignedInAction,
      moduleVersion,
      moduleSource,
      moduleSha256,
      loginUrlPreview: previewUrl(config.loginUrl),
      credentialsSource: "tos-backend-database",
    },
  };
}

function mergeBrowserArgs(currentArgs, requiredArgs) {
  const args = Array.isArray(currentArgs) ? currentArgs : [];
  const merged = [...args];
  for (const arg of requiredArgs) {
    if (!merged.includes(arg)) {
      merged.push(arg);
    }
  }
  return merged;
}

function buildVisibleBrowserLaunchOptions(baseOptions, browserName) {
  const launchOptions = { ...(baseOptions || {}) };
  if (!launchOptions.headless && String(browserName || "").toLowerCase() === "chromium") {
    launchOptions.args = mergeBrowserArgs(launchOptions.args, VISIBLE_CHROMIUM_WINDOW_ARGS);
  }
  return launchOptions;
}

async function showAutomationBadge(target, options = {}) {
  if (!target || typeof target.evaluate !== "function" || isPageClosed(target)) {
    return;
  }

  const childFrames = [];
  if (typeof target.frames === "function") {
    const mainFrame = typeof target.mainFrame === "function" ? target.mainFrame() : null;
    childFrames.push(...target.frames().filter((frame) => frame !== mainFrame));
  }

  const payload = {
    id: "tos-browser-automation-status-badge",
    title: String(options?.title || "TOS 浏览器自动化"),
    message: String(options?.message || "自动化正在执行"),
    details: normalizeAutomationBadgeDetails(options?.details),
  };

  // Older builds injected one badge into every iframe, which produced stacked
  // cards on SAP pages. Remove those stale iframe copies and keep one badge in
  // the page/frame explicitly supplied by the caller.
  await Promise.allSettled(
    Array.from(new Set(childFrames))
      .filter((item) => item && typeof item.evaluate === "function")
      .map((item) => item.evaluate(() => {
        document.getElementById("tos-browser-automation-status-badge")?.remove();
      }))
  );
  await injectAutomationBadge(target, payload);
}

async function removeAutomationBadge(target) {
  if (!target || typeof target.evaluate !== "function" || isPageClosed(target)) {
    return;
  }
  const targets = [target];
  if (typeof target.frames === "function") {
    targets.push(...target.frames());
  }
  await Promise.allSettled(
    Array.from(new Set(targets))
      .filter((item) => item && typeof item.evaluate === "function")
      .map((item) => item.evaluate(() => {
        document.getElementById("tos-browser-automation-status-badge")?.remove();
        document.getElementById("tos-ticket-owner-progress")?.remove();
      }))
  );
}

function normalizeAutomationBadgeDetails(details = {}) {
  const input = details && typeof details === "object" ? details : {};
  const normalized = {};
  for (const [key, value] of Object.entries(input)) {
    if (value == null) {
      continue;
    }
    if (Array.isArray(value)) {
      normalized[key] = value.map((item) => String(item || "").trim()).filter(Boolean).slice(0, 6);
    } else if (typeof value === "number" || typeof value === "boolean") {
      normalized[key] = value;
    } else {
      normalized[key] = String(value || "").trim();
    }
  }
  return normalized;
}

async function injectAutomationBadge(target, payload) {
  await target.evaluate(({ id, title, message, details }) => {
    const asText = (value) => String(value || "").trim();
    let root = document.getElementById(id);
    if (!root) {
      root = document.createElement("div");
      root.id = id;
      root.setAttribute("role", "status");
      root.setAttribute("aria-live", "polite");
      root.setAttribute("data-tos-browser-automation-badge", "true");
      root.style.cssText = [
        "position:fixed",
        "right:18px",
        "top:18px",
        "z-index:2147483647",
        "width:320px",
        "max-width:calc(100vw - 36px)",
        "box-sizing:border-box",
        "padding:10px 12px",
        "border:2px solid #0ea5e9",
        "border-radius:8px",
        "background:#f8fafc",
        "color:#0f172a",
        "box-shadow:0 12px 32px rgba(15,23,42,.20)",
        "font-family:Segoe UI,Microsoft YaHei,Arial,sans-serif",
        "font-size:13px",
        "line-height:1.35",
        "pointer-events:none",
      ].join(";");

      const titleNode = document.createElement("div");
      titleNode.style.cssText = "display:flex;align-items:center;gap:8px;font-size:14px;font-weight:800;margin-bottom:5px;";

      const dot = document.createElement("span");
      dot.setAttribute("data-tos-badge-dot", "true");
      dot.style.cssText = "width:8px;height:8px;border-radius:999px;background:#10b981;box-shadow:0 0 0 5px rgba(16,185,129,.14);flex:0 0 auto;";

      const titleText = document.createElement("span");
      titleText.setAttribute("data-tos-badge-title", "true");
      titleText.style.cssText = "min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
      titleNode.append(dot, titleText);

      const messageNode = document.createElement("div");
      messageNode.setAttribute("data-tos-badge-message", "true");
      messageNode.style.cssText = "font-size:12px;color:#334155;word-break:break-word;";

      const metaNode = document.createElement("div");
      metaNode.setAttribute("data-tos-badge-meta", "true");
      metaNode.style.cssText = "margin-top:5px;font-size:11px;color:#0369a1;word-break:break-word;";

      const progressNode = document.createElement("div");
      progressNode.setAttribute("data-tos-badge-progress", "true");
      progressNode.style.cssText = "display:none;margin-top:8px;";

      const progressLabel = document.createElement("div");
      progressLabel.setAttribute("data-tos-badge-progress-label", "true");
      progressLabel.style.cssText = "display:flex;justify-content:space-between;gap:8px;margin-bottom:4px;font-size:12px;font-weight:700;color:#0f172a;";

      const progressTrack = document.createElement("div");
      progressTrack.style.cssText = "height:6px;overflow:hidden;border-radius:999px;background:#dbeafe;";
      const progressFill = document.createElement("div");
      progressFill.setAttribute("data-tos-badge-progress-fill", "true");
      progressFill.style.cssText = "width:0;height:100%;border-radius:inherit;background:#0ea5e9;transition:width .2s ease;";
      progressTrack.append(progressFill);
      progressNode.append(progressLabel, progressTrack);

      root.append(titleNode, messageNode, progressNode, metaNode);
      document.documentElement.appendChild(root);
    }

    const phase = asText(details?.phase);
    const failed = phase === "failed" || phase === "error";
    const complete = details?.complete === true ||
      phase === "complete" || phase.endsWith("-complete");
    root.style.borderColor = failed ? "#dc2626" : complete ? "#059669" : "#0ea5e9";
    root.style.background = failed ? "#fef2f2" : complete ? "#ecfdf5" : "#f8fafc";

    const dot = root.querySelector("[data-tos-badge-dot]");
    if (dot) {
      const color = failed ? "#ef4444" : complete ? "#10b981" : "#0ea5e9";
      dot.style.background = color;
      dot.style.boxShadow = failed
        ? "0 0 0 5px rgba(239,68,68,.14)"
        : complete
          ? "0 0 0 5px rgba(16,185,129,.14)"
          : "0 0 0 5px rgba(14,165,233,.14)";
    }

    const titleNode = root.querySelector("[data-tos-badge-title]");
    if (titleNode) {
      titleNode.textContent = title;
    }

    const messageNode = root.querySelector("[data-tos-badge-message]");
    if (messageNode) {
      messageNode.textContent = message || "自动化正在执行";
    }

    let progressNode = root.querySelector("[data-tos-badge-progress]");
    if (!progressNode) {
      progressNode = document.createElement("div");
      progressNode.setAttribute("data-tos-badge-progress", "true");
      progressNode.style.cssText = "display:none;margin-top:8px;";
      progressNode.innerHTML = [
        '<div data-tos-badge-progress-label="true" style="display:flex;justify-content:space-between;gap:8px;margin-bottom:4px;font-size:12px;font-weight:700;color:#0f172a"></div>',
        '<div style="height:6px;overflow:hidden;border-radius:999px;background:#dbeafe"><div data-tos-badge-progress-fill="true" style="width:0;height:100%;border-radius:inherit;background:#0ea5e9;transition:width .2s ease"></div></div>',
      ].join("");
      const meta = root.querySelector("[data-tos-badge-meta]");
      root.insertBefore(progressNode, meta || null);
    }
    const progressTotal = Math.max(0, Number(
      details?.progressTotalCount ?? details?.totalCount ?? details?.batchTotalCount ?? 0
    ) || 0);
    const progressCompleted = Math.max(0, Math.min(progressTotal, Number(
      details?.progressCompletedCount ?? details?.verifiedCount ??
      details?.completedCount ?? details?.batchVerifiedCount ?? 0
    ) || 0));
    const progressPercent = progressTotal > 0
      ? Math.max(0, Math.min(100, Math.round((progressCompleted / progressTotal) * 100)))
      : 0;
    const progressLabel = progressNode.querySelector("[data-tos-badge-progress-label]");
    const progressFill = progressNode.querySelector("[data-tos-badge-progress-fill]");
    progressNode.style.display = progressTotal > 0 ? "block" : "none";
    if (progressLabel) {
      progressLabel.textContent = progressTotal > 0
        ? `当前阶段已完成 ${progressCompleted} / 总数量 ${progressTotal}`
        : "";
    }
    if (progressFill) {
      progressFill.style.width = `${progressPercent}%`;
      progressFill.style.background = failed ? "#ef4444" : complete ? "#10b981" : "#0ea5e9";
    }

    const metaNode = root.querySelector("[data-tos-badge-meta]");
    if (metaNode) {
      const parts = [];
      const caseNumber = asText(details?.caseNumber);
      const po = asText(details?.po);
      const decision = asText(details?.decision);
      const workflowMode = asText(details?.workflowMode);
      const failedCount = Number(details?.failedCount || 0);
      const batchTotal = Number(details?.batchTotalCount || 0);
      const batchExpanded = Number(details?.expandedCount || 0);
      const batchVerified = Number(details?.batchVerifiedCount || 0);
      const batchAttempt = Number(details?.batchAttempt || details?.attempt || 0);
      const maxBatchAttempts = Number(details?.maxBatchAttempts || 0);
      if (caseNumber) parts.push(`Case ${caseNumber}`);
      if (po) parts.push(`PO ${po}`);
      if (decision) parts.push(`Decision ${decision}`);
      if (workflowMode) parts.push(workflowMode);
      if (batchTotal > 0 && batchExpanded > 0) {
        parts.push(`本屏已展开 ${batchExpanded}/${batchTotal}`);
      } else if (batchTotal > 0 && batchVerified > 0) {
        parts.push(`本屏已确认 ${batchVerified}/${batchTotal}`);
      }
      if (batchAttempt > 1 && maxBatchAttempts > 0) {
        parts.push(`重试 ${batchAttempt}/${maxBatchAttempts}`);
      }
      if (failedCount > 0) parts.push(`失败 ${failedCount}`);
      metaNode.textContent = parts.join(" · ");
      metaNode.style.display = parts.length ? "block" : "none";
    }
  }, payload).catch(() => {});
}

function log(message, meta) {
  if (meta) {
    console.log(`[ms-login-executor] ${message}`, meta);
    return;
  }
  console.log(`[ms-login-executor] ${message}`);
}

async function shutdown() {
  log("Shutting down Microsoft login executor.");
  server.close(async () => {
    await closeRetainedBrowserSessions("executor-shutdown");
    process.exit(0);
  });
}
