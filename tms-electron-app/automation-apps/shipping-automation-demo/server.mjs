import http from "node:http";
import { execFile, execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { copyFile, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  createPoAutoDownloadAutomation,
  isPoAutoDownloadDirectoryRoute,
  isPoAutoDownloadRoute,
  selectPoAutoDownloadDirectory,
} from "./po-auto-download/po-auto-download.mjs";
import {
  collectInfornexusAutoAddSearchDiagnostics,
  configureInfornexusAutoAddNativeDownloads,
  formatInfornexusAutoAddSearchDiagnostics,
  INFORNEXUS_AUTO_ADD_SEARCH_URL,
  createInfornexusAutoAddManualSessionManager,
  getInfornexusAutoAddSearchButton,
  getInfornexusAutoAddSearchInput,
  openInfornexusAutoAddSearchPage,
} from "./infornexus-auto-add-page.mjs";
import { createShipping2ReleasedBulkAutomation } from "./shipping2-released-bulk.mjs";
import { createShipping2UnreleasedBulkAutomation } from "./shipping2-unreleased-bulk.mjs";
import {
  createInforNexusRequestContractRecorder,
  isInforNexusRequestContractCaptureEnabled,
} from "./modules/shared/infornexus-request-contract-recorder.mjs";
import {
  createTcInvAutomation,
  isTcInvAutomationRoute,
  isTcInvRequestAutomationRoute,
} from "./modules/tc-inv-automation/index.mjs";
import {
  createXoTcInvAutomation,
  isXoTcInvAutomationRoute,
} from "./modules/xo-tc-inv-automation/index.mjs";
import {
  createPackingListAutoDownloadAutomation,
  isPackingListAutoDownloadRoute,
} from "./modules/packing-list-auto-download/index.mjs";
import {
  createInspectionReportAutoDownloadAutomation,
  isInspectionReportAutoDownloadRoute,
  isInspectionReportSessionLoginRoute,
  isInspectionReportSessionStatusRoute,
} from "./modules/inspection-report-auto-download/index.mjs";
import { createTradeBeyondSessionManager } from "./modules/inspection-report-auto-download/tradebeyond-session.mjs";
import {
  createDispatchAutomation,
  isDispatchAutomationRoute,
} from "./modules/dispatch-automation/index.mjs";
import {
  assertValidXinlongtaiWorkbookRows,
  parseXinlongtaiBusinessDate,
} from "./xinlongtai-workbook-validation.mjs";
import {
  fillLocatorAndVerify,
  verifyLocatorValueStable,
} from "./modules/shared/idempotent-actions.mjs";
import {
  formatInforNexusFeedbackType,
  readInforNexusDocumentFeedback,
} from "./modules/shared/infornexus-document-feedback.mjs";
import { createShippingConsolidatedResultWorkbookBuffer } from "./modules/shared/shipping-consolidated-result-workbook.mjs";
import {
  extractTransientInforNexusGatewayStatus,
  getInforNexusRetryDelayMs,
  isRetryableInforNexusError,
  isRetryableInforNexusHttpStatus,
  isTransientInforNexusGatewayText,
  runWithInforNexusTransientRetry,
} from "./modules/shared/infornexus-transient-recovery.mjs";
import { createShippingCheckpointState } from "./modules/shared/shipping-checkpoint.mjs";
import { runShippingRequestAutomation } from "./modules/shipping-request-automation/workflow.mjs";
import { createBrowserSession } from "./shared/browser-session-factory.mjs";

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
const PREPARE_NEXT_PO_DIALOG_TIMEOUT_MS = 3000;
const XINLONGTAI_SHIPPING_AUTOMATION_ID = "xinlongtai-shipping-automation";
const DESKTOP_UTILITY_CONNECTION_PATTERN = /taking longer than normal for the desktop to connect|Desktop Utility process is running|version\s+2\.0\.1\.29|re-loading the PackByScan application|Awaiting desktop|desktop to connect/i;
const INFOR_NEXUS_EXTENSION_ID = "fkmgjdbgapopggcnkapkodfjeblddieo";
const INFOR_NEXUS_NATIVE_HOST = "com.gtnexus.packbyscan.chrome_native_bridge";
const INFOR_NEXUS_NATIVE_HOST_MANIFEST = `${INFOR_NEXUS_NATIVE_HOST}.json`;
const BUSINESS_DATA_EMPTY_CODE = "INFORNEXUS_BUSINESS_DATA_EMPTY";
const DESKTOP_UTILITY_TIMEOUT_CODE = "INFORNEXUS_DESKTOP_UTILITY_TIMEOUT";
const SHIPMENT_SCAN_GRID_WAIT_MS = 12000;
const SHIPMENT_PO_MAX_ATTEMPTS = 3;
const SHIPMENT_BLOCKED_CLICK_TIMEOUT_MS = 2200;
const SHIPMENT_TRANSIENT_DIALOG_WAIT_MS = 1500;
const XINLONGTAI_PREVIEW_PDF_WAIT_MS = 20000;
const CREATE_SHIPMENT_GRID_WAIT_MS = 20000;
const CREATE_SHIPMENT_GRID_NO_DATA_THRESHOLD_MS = 8000;
const CREATE_SHIPMENT_PREPARE_ATTEMPTS = 3;
const CREATE_SHIPMENT_ROW_SELECTION_TIMEOUT_MS = 20000;
const CREATE_SHIPMENT_SUBMIT_ATTEMPTS = 3;
const CREATE_SHIPMENT_SUMMARY_PAGE_RECOVERY_ATTEMPTS = 4;
const CREATE_SHIPMENT_CRITICAL_FIELD_FILL_ATTEMPTS = 3;
const CREATE_SHIPMENT_ORIGIN_DECLARATION_FILL_ATTEMPTS = 3;
const CREATE_SHIPMENT_PREVIEW_PDF_DOWNLOAD_ATTEMPTS = 3;
const CREATE_SHIPMENT_PREVIEW_PDF_FETCH_ATTEMPTS = 4;
const CREATE_SHIPMENT_PREVIEW_PAGE_RECOVERY_ATTEMPTS = 4;
const CREATE_SHIPMENT_APPROVE_RESULT_WAIT_MS = 7000;
const CREATE_SHIPMENT_APPROVE_BUTTON_SELECTOR = 'input[type="button"][value="Approve"], input[type="submit"][value="Approve"], input.styledActionButton[value="Approve"]';
const CREATE_SHIPMENT_REOPEN_BUTTON_SELECTOR = 'input[type="button"][value="Reopen"], input[type="submit"][value="Reopen"], input.styledActionButton[value="Reopen"]';
const CREATE_SHIPMENT_SIGNATURE_CONFIRM_WAIT_MS = 7000;
const CREATE_SHIPMENT_SIGNATURE_OK_BUTTON_SELECTOR = 'input[type="button"][value="Ok" i], input[type="submit"][value="Ok" i], button[value="Ok" i]';
const CREATE_SHIPMENT_NO_COMMIT_ERROR_PATTERN = /an error occurred processing your last task[\s\S]*updates have not been committed[\s\S]*attempt to repeat/i;
const SHIPMENT_GRID_SELECT_ALL_MENU_TIMEOUT_MS = 3500;
const execFileAsync = promisify(execFile);

const sharedExecutorRoot = resolveSharedExecutorRoot();
const sharedPackageJson = path.join(sharedExecutorRoot, "package.json");
const requireShared = createRequire(sharedPackageJson);
const { chromium, firefox, webkit } = requireShared("playwright");
const exceljs = requireShared("exceljs");
const xlsx = requireShared("xlsx");
const executorVersion = await resolveExecutorVersion();
let inforNexusNativeHostRegistrationState = null;

const browserEngines = { chromium, firefox, webkit };
const VISIBLE_CHROMIUM_WINDOW_ARGS = ["--start-maximized", "--window-position=0,0"];
const CHROMIUM_PASSWORD_MANAGER_SUPPRESS_ARGS = ["--disable-save-password-bubble"];
const CHROMIUM_PASSWORD_MANAGER_SUPPRESS_FEATURES = [
  "PasswordManagerEnableAccountStorage",
  "PasswordManagerOnboarding",
  "AutofillServerCommunication",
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
ensureInforNexusDesktopBridgeRegistration();
const {
  extractShipping2ReleasedBulkRowsFromWorkbookPayload,
  processShipping2ReleasedBulkWorksheet,
  formatReleasedBulkSaveDecisionMessage,
} = createShipping2ReleasedBulkAutomation({
  config,
  log,
  forceClickLocator,
  showAutomationBadge,
  xlsx,
  assertWorkbookPayload,
  resolveWorksheetName,
});
const {
  extractShipping2UnreleasedBulkRowsFromWorkbookPayload,
  processShipping2UnreleasedBulkWorksheet,
  formatUnreleasedBulkSaveDecisionMessage,
} = createShipping2UnreleasedBulkAutomation({
  config,
  log,
  forceClickLocator,
  showAutomationBadge,
  xlsx,
  assertWorkbookPayload,
  resolveWorksheetName,
});

const activeRuns = new Map();
let lastRun = null;
const recentRuns = [];
const AUTO_ADD_CONTINUE_PANEL_ID = "tos-infornexus-auto-add-continue-panel";
const AUTO_ADD_CONTINUE_BINDING = "__tosInfornexusAutoAddUpload";
const AUTO_ADD_REMOVE_BATCH_PRINT_ITEM_SELECTOR = 'a[href*="remove.batch.print.item"]';
const AUTO_ADD_CUSTOMER_PO_NUMBER_ENTRY_INTERVAL_MS = 2000;
const INFORNEXUS_AUTO_ADD_BROWSER_CHANNEL = "chrome";
const retainedAutoAddBrowserSessions = new Map();
const infornexusAutoAddBrowserConfig = buildInfornexusAutoAddBrowserConfig(config);
const autoAddManualSessionManager = createInfornexusAutoAddManualSessionManager({
  browserEngines,
  buildVisibleBrowserLaunchOptions: buildInfornexusAutoAddBrowserLaunchOptions,
  config: infornexusAutoAddBrowserConfig,
  createBrowserSession,
  ensureLoggedIn,
  log,
  onManualSessionReady: installInfornexusAutoAddContinuationForManualSession,
  safePageTitle,
  safePageUrl,
  showAutomationBadge,
});
const poAutoDownloadAutomation = createPoAutoDownloadAutomation({
  artifactsDir,
  browserEngines,
  buildVisibleBrowserLaunchOptions,
  config,
  createBrowserSession,
  ensureLoggedIn,
  extractPoRowsFromWorkbookPayload,
  log,
  normalizeUploadFileName,
  recordCompletedRun,
  registerActiveRun,
  resolveCredentials,
  safePageTitle,
  safePageUrl,
  showAutomationBadge,
  unregisterActiveRun: (runId) => activeRuns.delete(runId),
  xlsx,
});
const tcInvAutomation = createTcInvAutomation({
  artifactsDir,
  browserEngines,
  buildVisibleBrowserLaunchOptions,
  config,
  createBrowserSession,
  exceljs,
  ensureLoggedIn,
  log,
  normalizeUploadFileName,
  recordCompletedRun,
  registerActiveRun,
  resolveCredentials,
  safePageTitle,
  safePageUrl,
  showAutomationBadge,
  unregisterActiveRun: (runId) => activeRuns.delete(runId),
  xlsx,
});
const xoTcInvAutomation = createXoTcInvAutomation({
  artifactsDir,
  browserEngines,
  buildVisibleBrowserLaunchOptions,
  config,
  exceljs,
  ensureLoggedIn,
  log,
  normalizeUploadFileName,
  recordCompletedRun,
  registerActiveRun,
  resolveCredentials,
  safePageTitle,
  safePageUrl,
  showAutomationBadge,
  unregisterActiveRun: (runId) => activeRuns.delete(runId),
  xlsx,
});
const packingListAutoDownloadAutomation = createPackingListAutoDownloadAutomation({
  browserEngines,
  buildVisibleBrowserLaunchOptions,
  config,
  createBrowserSession,
  ensureLoggedIn,
  log,
  normalizeUploadFileName,
  recordCompletedRun,
  registerActiveRun,
  resolveCredentials,
  safePageTitle,
  safePageUrl,
  unregisterActiveRun: (runId) => activeRuns.delete(runId),
  xlsx,
});
const tradeBeyondSessionManager = createTradeBeyondSessionManager({
  browserEngines,
  buildVisibleBrowserLaunchOptions,
  config,
  createBrowserSession,
  log,
  runtimeDataRoot,
});
const inspectionReportAutoDownloadAutomation = createInspectionReportAutoDownloadAutomation({
  browserEngines,
  buildVisibleBrowserLaunchOptions,
  config,
  createBrowserSession,
  ensureLoggedIn,
  log,
  normalizeUploadFileName,
  recordCompletedRun,
  registerActiveRun,
  resolveCredentials,
  safePageTitle,
  safePageUrl,
  tradeBeyondSessionManager,
  unregisterActiveRun: (runId) => activeRuns.delete(runId),
  xlsx,
});
const dispatchAutomation = createDispatchAutomation({
  browserEngines,
  buildVisibleBrowserLaunchOptions,
  config,
  ensureLoggedIn,
  log,
  normalizeUploadFileName,
  recordCompletedRun,
  registerActiveRun,
  resolveCredentials,
  safePageTitle,
  safePageUrl,
  unregisterActiveRun: (runId) => activeRuns.delete(runId),
  xlsx,
});

const server = http.createServer(async (req, res) => {
  try {
    setCorsHeaders(res);
    const requestPath = String(req.url || "/").split("?")[0];

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === "GET" && (requestPath === "/health" || requestPath === "/api/health")) {
      sendJson(res, 200, buildHealthPayload());
      return;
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

    if (req.method === "GET" && await trySendArtifactDownload(requestPath, res)) {
      return;
    }

    if (req.method === "POST" && isShippingPreviewPdfDirectoryRoute(requestPath)) {
      const body = await readJsonBody(req);
      authorize(req, body);
      const result = await selectShippingPreviewPdfDirectory(
        body,
        resolveShippingPreviewPdfDirectoryLabel(requestPath, body),
      );
      sendJson(res, result.statusCode, result.body);
      return;
    }

    if (req.method === "POST" && isTcInvPreviewPdfDirectoryRoute(requestPath)) {
      const body = await readJsonBody(req);
      authorize(req, body);
      const result = await selectTcInvPreviewPdfDirectory(body);
      sendJson(res, result.statusCode, result.body);
      return;
    }

    if (req.method === "POST" && isXoTcInvPreviewPdfDirectoryRoute(requestPath)) {
      const body = await readJsonBody(req);
      authorize(req, body);
      const result = await selectXoTcInvPreviewPdfDirectory(body);
      sendJson(res, result.statusCode, result.body);
      return;
    }

    if (req.method === "POST" && isPoAutoDownloadDirectoryRoute(requestPath)) {
      const body = await readJsonBody(req);
      authorize(req, body);
      const result = await selectPoAutoDownloadDirectory(body);
      sendJson(res, result.statusCode, result.body);
      return;
    }

    if (req.method === "POST" && isPoAutoDownloadRoute(requestPath)) {
      const body = await readJsonBody(req);
      authorize(req, body);
      const result = await poAutoDownloadAutomation.handleRequest(body);
      sendJson(res, result.statusCode, result.body);
      return;
    }

    if (req.method === "POST" && isTcInvAutomationRoute(requestPath)) {
      const body = await readJsonBody(req);
      authorize(req, body);
      const result = await tcInvAutomation.handleRequest({
        ...body,
        executionMode: isTcInvRequestAutomationRoute(requestPath) ? "request" : "click",
      });
      sendJson(res, result.statusCode, result.body);
      return;
    }

    if (req.method === "POST" && isXoTcInvAutomationRoute(requestPath)) {
      const body = await readJsonBody(req);
      authorize(req, body);
      const result = await xoTcInvAutomation.handleRequest(body);
      sendJson(res, result.statusCode, result.body);
      return;
    }

    if (req.method === "POST" && isPackingListAutoDownloadRoute(requestPath)) {
      const body = await readJsonBody(req);
      authorize(req, body);
      const result = await packingListAutoDownloadAutomation.handleRequest(body);
      sendJson(res, result.statusCode, result.body);
      return;
    }

    if (req.method === "POST" && isInspectionReportAutoDownloadRoute(requestPath)) {
      const body = await readJsonBody(req);
      authorize(req, body);
      const result = await inspectionReportAutoDownloadAutomation.handleRequest(body);
      sendJson(res, result.statusCode, result.body);
      return;
    }

    if (req.method === "GET" && isInspectionReportSessionStatusRoute(requestPath)) {
      authorize(req, {});
      const result = await inspectionReportAutoDownloadAutomation.handleSessionStatus();
      sendJson(res, result.statusCode, result.body);
      return;
    }

    if (req.method === "POST" && isInspectionReportSessionLoginRoute(requestPath)) {
      const body = await readJsonBody(req);
      authorize(req, body);
      const result = await inspectionReportAutoDownloadAutomation.handleSessionLogin(body);
      sendJson(res, result.statusCode, result.body);
      return;
    }

    if (req.method === "POST" && isDispatchAutomationRoute(requestPath)) {
      const body = await readJsonBody(req);
      authorize(req, body);
      const result = await dispatchAutomation.handleRequest(body);
      sendJson(res, result.statusCode, result.body);
      return;
    }

    const shipping2BulkRoute = requestPath.match(/^\/(?:api\/)?run-shipping2-(unreleased|released)-bulk$/);
    if (req.method === "POST" && shipping2BulkRoute) {
      const bulkType = shipping2BulkRoute[1];
      const body = await readJsonBody(req);
      authorize(req, body);

      const requestBulkType = String(body?.bulkType || "").trim().toLowerCase();
      if (requestBulkType && requestBulkType !== bulkType) {
        const error = new Error("Bulk type does not match the requested automation route.");
        error.statusCode = 400;
        throw error;
      }

      const credentials = resolveCredentials(body);
      const headless = resolveRunHeadless(body);
      const releasedBulkRows = bulkType === "released"
        ? extractShipping2ReleasedBulkRowsFromWorkbookPayload(body)
        : [];
      const unreleasedBulkRows = bulkType === "unreleased"
        ? extractShipping2UnreleasedBulkRowsFromWorkbookPayload(body)
        : [];
      const shipping2BulkRows = bulkType === "released" ? releasedBulkRows : unreleasedBulkRows;
      const shipping2BulkPoNumbers = shipping2BulkRows.map((row) => row.poNo).filter(Boolean);
      const inputFileName = normalizeUploadFileName(body);
      const activeRun = registerActiveRun({
        action: `run-shipping2-${bulkType}-bulk`,
        browser: config.browser,
        headless,
        bulkType,
        inputFileName,
        inputMode: "shipping2-bulk",
        totalPoCount: shipping2BulkPoNumbers.length,
      });

      try {
        const result = await runShipping2BulkFile(credentials, bulkType, inputFileName, activeRun.runId, {
          releasedBulkRows,
          headless,
          unreleasedBulkRows,
        });
        recordCompletedRun({
          runId: activeRun.runId,
          startedAt: activeRun.startedAt,
          finishedAt: result.generatedAt,
          ok: result.ok,
          finalUrl: result.finalUrl,
          bulkType,
          inputFileName,
          eventManagementOpened: result.eventManagementOpened,
          homeOpened: result.homeOpened,
          shipping2BulkFilterApplied: result.shipping2BulkFilterApplied,
          shipping2BulkPoCount: result.shipping2BulkPoCount,
          releasedBulkFilterApplied: result.releasedBulkFilterApplied,
          releasedBulkPoCount: result.releasedBulkPoCount,
        });
        sendJson(res, getShippingFileResponseStatus(result), result);
      } finally {
        activeRuns.delete(activeRun.runId);
      }
      return;
    }

    if (req.method === "POST" && (requestPath === "/open-shipment-scan" || requestPath === "/api/open-shipment-scan")) {
      const body = await readJsonBody(req);
      authorize(req, body);

      const credentials = resolveCredentials(body);
      const headless = resolveRunHeadless(body);
      const activeRun = registerActiveRun({
        action: "open-shipment-scan",
        browser: config.browser,
        headless,
      });

      try {
        const result = await openShipmentScan(credentials, activeRun.runId, { headless });
        recordCompletedRun({
          runId: activeRun.runId,
          startedAt: activeRun.startedAt,
          finishedAt: result.generatedAt,
          ok: result.ok,
          finalUrl: result.finalUrl,
          shipmentScanOpened: result.shipmentScanOpened,
        });
        sendJson(res, result.ok ? 200 : 500, result);
      } finally {
        activeRuns.delete(activeRun.runId);
      }
      return;
    }

    if (req.method === "POST" && (requestPath === "/open-infornexus-home" || requestPath === "/api/open-infornexus-home")) {
      const body = await readJsonBody(req);
      authorize(req, body);

      const credentials = resolveCredentials(body);
      const headless = resolveRunHeadless(body);
      const activeRun = registerActiveRun({
        action: "open-infornexus-home",
        browser: config.browser,
        headless,
      });

      try {
        const result = await openInfornexusHome(credentials, activeRun.runId, { headless });
        recordCompletedRun({
          runId: activeRun.runId,
          startedAt: activeRun.startedAt,
          finishedAt: result.generatedAt,
          ok: result.ok,
          finalUrl: result.finalUrl,
          homeOpened: result.homeOpened,
        });
        sendJson(res, result.ok ? 200 : 500, result);
      } finally {
        activeRuns.delete(activeRun.runId);
      }
      return;
    }

    if (req.method === "POST" && (requestPath === "/open-infornexus-auto-add-search" || requestPath === "/api/open-infornexus-auto-add-search")) {
      const body = await readJsonBody(req);
      authorize(req, body);

      const credentials = resolveCredentials(body);
      const headless = toBoolean(body?.headless, false);
      const activeRun = registerActiveRun({
        action: "open-infornexus-auto-add-search",
        browser: infornexusAutoAddBrowserConfig.browser,
        browserChannel: INFORNEXUS_AUTO_ADD_BROWSER_CHANNEL,
        headless,
      });

      try {
        const result = await autoAddManualSessionManager.open(credentials, { headless });
        recordCompletedRun({
          runId: activeRun.runId,
          startedAt: activeRun.startedAt,
          finishedAt: result.generatedAt,
          ok: result.ok,
          finalUrl: result.finalUrl,
          searchOpened: result.searchOpened,
          manualSessionId: result.manualSessionId,
        });
        sendJson(res, result.ok ? 200 : 500, result);
      } finally {
        activeRuns.delete(activeRun.runId);
      }
      return;
    }

    if (req.method === "POST" && (requestPath === "/run-infornexus-auto-add-file" || requestPath === "/api/run-infornexus-auto-add-file")) {
      const body = await readJsonBody(req);
      authorize(req, body);

      const credentials = resolveCredentials(body);
      const headless = resolveRunHeadless(body);
      const idRows = extractInfornexusAutoAddRowsFromWorkbookPayload(body);
      const inputFileName = normalizeUploadFileName(body);
      const activeRun = registerActiveRun({
        action: "run-infornexus-auto-add-file",
        browser: infornexusAutoAddBrowserConfig.browser,
        browserChannel: INFORNEXUS_AUTO_ADD_BROWSER_CHANNEL,
        headless,
        inputFileName,
        inputMode: "infornexus-auto-add",
        totalIdCount: idRows.length,
      });

      try {
        const result = await runInfornexusAutoAddFile(credentials, idRows, inputFileName, activeRun.runId, { headless });
        recordCompletedRun({
          runId: activeRun.runId,
          startedAt: activeRun.startedAt,
          finishedAt: result.generatedAt,
          ok: result.ok,
          finalUrl: result.finalUrl,
          inputFileName,
          totalIdCount: result.totalIdCount,
          completedIdCount: result.completedIdCount,
          failedIdCount: result.failedIdCount,
        });
        sendJson(res, result.ok ? 200 : 500, result);
      } finally {
        activeRuns.delete(activeRun.runId);
      }
      return;
    }

    const isShippingFileRequest = requestPath === "/run-shipping-file" || requestPath === "/api/run-shipping-file";
    const isXinlongtaiShippingFileRequest = requestPath === "/run-xinlongtai-shipping-file"
      || requestPath === "/api/run-xinlongtai-shipping-file";
    const isShippingRequestFileRequest = requestPath === "/run-shipping-request-file"
      || requestPath === "/api/run-shipping-request-file";
    const isXinlongtaiShippingRequestFileRequest = requestPath === "/run-xinlongtai-shipping-request-file"
      || requestPath === "/api/run-xinlongtai-shipping-request-file";
    const isShippingPureRequestMode = isShippingRequestFileRequest || isXinlongtaiShippingRequestFileRequest;
    if (req.method === "POST" && (
      isShippingFileRequest
      || isXinlongtaiShippingFileRequest
      || isShippingPureRequestMode
    )) {
      const body = await readJsonBody(req);
      authorize(req, body);

      const credentials = resolveCredentials(body);
      const headless = resolveRunHeadless(body);
      const isXinlongtaiShippingRun = isXinlongtaiShippingFileRequest
        || isXinlongtaiShippingRequestFileRequest
        || isXinlongtaiShippingRequestBody(body);
      const previewPdfDownloadEnabled = isXinlongtaiShippingRun || shouldDownloadPreviewPdf(body);
      const previewPdfDirectoryLabel = isXinlongtaiShippingRun ? "YUEN TAI+XO" : "VENT";
      const previewPdfDownloadRootDirectory = previewPdfDownloadEnabled
        ? resolveShippingPreviewPdfDownloadDirectory(body, previewPdfDirectoryLabel)
        : "";
      const sourceWorkbookBuffer = assertWorkbookPayload(body);
      const poRows = extractPoRowsFromWorkbookPayload(body, {
        isXinlongtaiWorkbook: isXinlongtaiShippingRun,
      });
      if (isXinlongtaiShippingRun) {
        assertValidXinlongtaiWorkbookRows(poRows);
      }
      const previewPdfDownloadDirectory = previewPdfDownloadRootDirectory
        ? createShippingPreviewPdfRunDirectory(previewPdfDownloadRootDirectory, previewPdfDirectoryLabel)
        : "";
      const inputFileName = normalizeUploadFileName(body);
      const activeRun = registerActiveRun({
        action: isShippingPureRequestMode
          ? isXinlongtaiShippingRun
            ? "run-xinlongtai-shipping-request-file"
            : "run-shipping-request-file"
          : isXinlongtaiShippingRun
            ? "run-xinlongtai-shipping-file"
            : "run-shipping-file",
        browser: config.browser,
        headless,
        inputFileName,
        inputMode: isShippingPureRequestMode ? "local-file-request" : "local-file",
        previewPdfDownloadRootDirectory,
        previewPdfDownloadDirectory,
        totalPoCount: poRows.length,
        batchId: String(body?.batchId || "").trim(),
        attemptId: String(body?.attemptId || "").trim(),
        resumeMode: String(body?.resumeMode || "new").trim(),
      });

      try {
        const shippingRunOptions = {
          headless,
          automationId: isXinlongtaiShippingRun ? XINLONGTAI_SHIPPING_AUTOMATION_ID : "shipping-automation",
          backendRunId: String(body?.backendRunId || "").trim(),
          batchId: String(body?.batchId || "").trim(),
          attemptId: String(body?.attemptId || "").trim(),
          resumeMode: String(body?.resumeMode || "new").trim(),
          checkpoint: body?.checkpoint && typeof body.checkpoint === "object" ? body.checkpoint : null,
          shipmentScanAction: isXinlongtaiShippingRun ? "remove-change-equipment-id" : "assign-equipment-id",
          fillOriginDeclaration: isXinlongtaiShippingRun && shouldFillOriginDeclaration(body),
          existingManifestKeysByEquipment: body?.existingManifestKeysByEquipment
            && typeof body.existingManifestKeysByEquipment === "object"
            ? body.existingManifestKeysByEquipment
            : null,
          downloadPreviewPdf: previewPdfDownloadEnabled,
          previewPdfDownloadRootDirectory,
          previewPdfDownloadDirectory,
          captureRequestContract: body?.captureRequestContract ?? body?.capture_request_contract,
        };
        const result = isShippingPureRequestMode
          ? await runShippingRequestAutomation({
            acquirePackByScanSession: acquireShippingRequestPackByScanSession,
            artifactsDir,
            browserEngines,
            buildRequestBrowserSessionOptions: buildShippingRequestBrowserSessionOptions,
            buildVisibleBrowserLaunchOptions,
            config,
            ensureLoggedIn,
            log,
            onProgress: (message, details = {}) => updateActiveRun(activeRun.runId, {
              phase: details.phase || "shipping-request",
              statusMessage: String(message || ""),
              currentCount: Number(details.currentCount || 0),
              completedCount: Number(details.completedCount || 0),
              failedCount: Number(details.failedCount || 0),
              totalCount: Number(details.totalCount || poRows.length),
              poNo: String(details.poNo || ""),
              changeEquipmentId: String(details.changeEquipmentId || ""),
            }),
          }, credentials, {
            ...shippingRunOptions,
            runId: activeRun.runId,
            poRows,
            inputFileName,
          })
          : await runShippingFile(credentials, poRows, inputFileName, activeRun.runId, shippingRunOptions);
        result.artifacts = await persistRunArtifacts(result, poRows, activeRun.runId, {
          sourceWorkbookBuffer,
          inputFileName,
        });
        recordCompletedRun({
          runId: activeRun.runId,
          startedAt: activeRun.startedAt,
          finishedAt: result.generatedAt,
          ok: result.ok,
          finalUrl: result.finalUrl,
          inputFileName,
          batchId: result.batchId || "",
          attemptId: result.attemptId || "",
          resumeMode: result.resumeMode || "new",
          resumeSkippedItemCount: result.resumeSkippedItemCount || 0,
          checkpointStatus: result.checkpointStatus || "",
          totalPoCount: result.totalPoCount,
          completedPoCount: result.completedPoCount,
          failedPoCount: result.failedPoCount,
          previewPdfDownloadRootDirectory: result.previewPdfDownloadRootDirectory || "",
          previewPdfDownloadDirectory: result.previewPdfDownloadDirectory || "",
          previewPdfDownloadedCount: result.previewPdfDownloadedCount || 0,
          previewPdfDownloadFailedCount: result.previewPdfDownloadFailedCount || 0,
          previewPdfDownloadSkippedCount: result.previewPdfDownloadSkippedCount || 0,
          previewPdfSavedPaths: result.previewPdfSavedPaths || [],
          message: result.message || "",
          completedCreateShipmentCount: result.completedCreateShipmentCount || 0,
          failedCreateShipmentCount: result.failedCreateShipmentCount || 0,
          createShipmentFailures: (Array.isArray(result.createShipmentResults) ? result.createShipmentResults : [])
            .filter((item) => item && !item.ok)
            .map((item) => ({
              changeEquipmentId: item.changeEquipmentId || "",
              poNos: item.poNos || [],
              failedStep: item.failedStep || "",
              error: item.error || "",
              stageResults: item.stageResults || [],
            })),
        });
        sendJson(res, result.ok ? 200 : 500, result);
      } finally {
        activeRuns.delete(activeRun.runId);
      }
      return;
    }

    sendJson(res, 404, {
      ok: false,
      message: "Not found",
      path: requestPath,
      method: req.method,
    });
  } catch (error) {
    const errorPayload = {
      ok: false,
      message: error.message || "Unexpected executor error",
    };
    if (error.needsInput) {
      errorPayload.needsInput = error.needsInput;
      errorPayload.clarificationRequired = true;
    }
    sendJson(res, error.statusCode ?? 500, errorPayload);
  }
});

server.listen(config.port, config.host, () => {
  log(`Shipping automation executor listening on http://${config.host}:${config.port}`);
  log(`Visible browser mode: ${config.headless ? "off" : "on"}`);
});

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

async function ensureRuntimeFiles() {
  await mkdir(runtimeDataRoot, { recursive: true });
  await mkdir(artifactsDir, { recursive: true });
}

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
    port: Number(process.env.TMS_PLAYWRIGHT_PORT || merged.port || 3003),
    token: String(merged.token || ""),
    loginUrl: String(merged.loginUrl || "https://network.infornexus.com"),
    autoAddSearchUrl: String(merged.autoAddSearchUrl || INFORNEXUS_AUTO_ADD_SEARCH_URL),
    browser: String(merged.browser || "chromium"),
    headless: Boolean(merged.headless),
    slowMo: Number(merged.slowMo ?? 40),
    navigationTimeoutMs: Number(merged.navigationTimeoutMs ?? 45000),
    postLoginWaitMs: Number(merged.postLoginWaitMs ?? 500),
    keepBrowserOpenOnSuccessMs: Number(merged.keepBrowserOpenOnSuccessMs ?? 2000),
    keepBrowserOpenOnErrorMs: Number(merged.keepBrowserOpenOnErrorMs ?? 2000),
    inspectionReportBaseUrl: String(
      merged.inspectionReportBaseUrl || "https://adidas.tradebeyond.com",
    ),
    inspectionReportLoginBrowserTimeoutMs: Number(
      merged.inspectionReportLoginBrowserTimeoutMs ?? 60000,
    ),
    inspectionReportVisibleLoginBrowserTimeoutMs: Number(
      merged.inspectionReportVisibleLoginBrowserTimeoutMs ?? 5 * 60 * 1000,
    ),
    inspectionReportSessionTtlMs: Number(
      merged.inspectionReportSessionTtlMs ?? 24 * 60 * 60 * 1000,
    ),
    inspectionReportLoginRequestTimeoutMs: Number(
      merged.inspectionReportLoginRequestTimeoutMs ?? 15000,
    ),
    inspectionReportRequestTimeoutMs: Number(
      merged.inspectionReportRequestTimeoutMs ?? 30000,
    ),
    inspectionReportPreviewTimeoutMs: Number(
      merged.inspectionReportPreviewTimeoutMs ?? 60000,
    ),
    inspectionReportDownloadConcurrency: Number(
      merged.inspectionReportDownloadConcurrency ?? 6,
    ),
    inspectionReportFailedQueueMaxAttempts: Number(
      merged.inspectionReportFailedQueueMaxAttempts ?? 3,
    ),
    inspectionReportFailedQueueRetryDelayMs: Number(
      merged.inspectionReportFailedQueueRetryDelayMs ?? 750,
    ),
    inspectionReportBrowserRestartAttempts: Number(
      merged.inspectionReportBrowserRestartAttempts ?? 3,
    ),
    inspectionReportBrowserRestartDelayMs: Number(
      merged.inspectionReportBrowserRestartDelayMs ?? 1000,
    ),
    inspectionReportBrowserSessionReportLimit: Number(
      merged.inspectionReportBrowserSessionReportLimit ?? 24,
    ),
    inspectionReportWorkerRecycleReportLimit: Number(
      merged.inspectionReportWorkerRecycleReportLimit ?? 8,
    ),
    inforNexusExtensionPath: resolveInforNexusExtensionPath(merged.inforNexusExtensionPath),
    launchOptions: merged.launchOptions && typeof merged.launchOptions === "object"
      ? merged.launchOptions
      : {},
  };
}

function redactSensitiveActiveRunValue(value) {
  if (Array.isArray(value)) {
    return value.map(redactSensitiveActiveRunValue);
  }
  if (!value || typeof value !== "object") {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !/(requestbody|password|token|filebase64)/i.test(key))
      .map(([key, item]) => [key, redactSensitiveActiveRunValue(item)])
  );
}

function toPublicActiveRun(run = {}) {
  const allowedKeys = [
    "runId",
    "startedAt",
    "updatedAt",
    "action",
    "automationId",
    "moduleId",
    "browser",
    "browserMode",
    "effectiveBrowserMode",
    "headless",
    "inputFileName",
    "inputMode",
    "totalRows",
    "totalIds",
    "totalPoCount",
    "totalIdCount",
    "totalGroupCount",
    "bulkType",
    "downloadMode",
    "status",
    "cancelable",
    "cancelRequested",
    "cancelRequestedAt",
    "progress",
  ];
  return Object.fromEntries(
    allowedKeys
      .filter((key) => run[key] !== undefined)
      .map((key) => [key, redactSensitiveActiveRunValue(run[key])])
  );
}

function buildHealthPayload() {
  const activeRunList = Array.from(activeRuns.values()).map(toPublicActiveRun);
  const appId = String(process.env.TOS_AUTOMATION_APP_ID || "shipping-automation-demo").trim();
  const moduleVersion = String(process.env.TOS_AUTOMATION_MODULE_VERSION || "").trim();
  const moduleSource = String(process.env.TOS_AUTOMATION_MODULE_SOURCE || "bundled").trim();
  const desktopBridge = collectInforNexusDesktopBridgeDiagnostics();
  return {
    ok: true,
    appId,
    port: config.port,
    version: executorVersion,
    helperVersion: executorVersion,
    moduleVersion,
    moduleSource,
    automationAppRoot,
    appRoot,
    moduleSha256: String(process.env.TOS_AUTOMATION_MODULE_SHA256 || "").trim(),
    busy: activeRunList.length > 0,
    activeRun: activeRunList[0] || null,
    activeRuns: activeRunList,
    activeRunCount: activeRunList.length,
    manualSession: autoAddManualSessionManager.getSessionSummary(),
    retainedAutoAddSessions: getRetainedAutoAddSessionSummaries(),
    lastRun,
    recentRuns,
    dataDir: runtimeDataRoot,
    runtimeConfigPath,
    desktopBridge,
    capabilities: {
      infornexusAutoAddManualSearch: true,
      poAutoDownload: true,
      poAutoDownloadDirectoryPicker: true,
      poAutoDownloadRequestDownload: true,
      tcInvAutomation: true,
      tcInvPreviewPdfDownload: true,
      tcInvPreviewPdfDirectoryPicker: true,
      xoTcInvAutomation: true,
      xoTcInvPreviewPdfDownload: true,
      xoTcInvPreviewPdfDirectoryPicker: true,
      packingListAutoDownload: true,
      packingListAutoDownloadDirectoryPicker: true,
      inspectionReportAutoDownload: true,
      inspectionReportAutoDownloadDirectoryPicker: true,
      inspectionReportTradeBeyondHeadlessLogin: true,
      inspectionReportTradeBeyondVisibleLoginFallback: true,
      inspectionReportTradeBeyondSharedSession: true,
      dispatchAutomation: true,
      shippingPreviewPdfDownload: true,
      shippingPreviewPdfDirectoryPicker: true,
      xinlongtaiShippingPreviewPdfDownload: true,
      xinlongtaiShippingPreviewPdfDirectoryPicker: true,
    },
    config: {
      version: executorVersion,
      appId,
      automationAppRoot,
      appRoot,
      moduleVersion,
      moduleSource,
      loginUrl: config.loginUrl,
      autoAddSearchUrl: config.autoAddSearchUrl,
      browser: config.browser,
      headless: config.headless,
      slowMo: config.slowMo,
      navigationTimeoutMs: config.navigationTimeoutMs,
      postLoginWaitMs: config.postLoginWaitMs,
      keepBrowserOpenOnSuccessMs: config.keepBrowserOpenOnSuccessMs,
      keepBrowserOpenOnErrorMs: config.keepBrowserOpenOnErrorMs,
      inspectionReportBaseUrl: config.inspectionReportBaseUrl,
      inspectionReportLoginBrowserTimeoutMs: config.inspectionReportLoginBrowserTimeoutMs,
      inspectionReportVisibleLoginBrowserTimeoutMs: config.inspectionReportVisibleLoginBrowserTimeoutMs,
      inspectionReportSessionTtlMs: config.inspectionReportSessionTtlMs,
      inforNexusExtensionPath: config.inforNexusExtensionPath,
      launchOptions: config.launchOptions,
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

function mergeChromiumDisableFeaturesArg(currentArgs, requiredFeatures) {
  const args = Array.isArray(currentArgs) ? [...currentArgs] : [];
  const featureSet = new Set(
    (Array.isArray(requiredFeatures) ? requiredFeatures : [])
      .map((item) => String(item || "").trim())
      .filter(Boolean),
  );
  if (featureSet.size === 0) {
    return args;
  }

  const existingIndex = args.findIndex((arg) => String(arg || "").startsWith("--disable-features="));
  if (existingIndex >= 0) {
    String(args[existingIndex] || "")
      .replace(/^--disable-features=/, "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
      .forEach((item) => featureSet.add(item));
    args[existingIndex] = `--disable-features=${Array.from(featureSet).join(",")}`;
    return args;
  }

  return [...args, `--disable-features=${Array.from(featureSet).join(",")}`];
}

function buildVisibleBrowserLaunchOptions(baseOptions, browserName) {
  const launchOptions = { ...(baseOptions || {}) };
  if (String(browserName || "").toLowerCase() === "chromium") {
    let args = mergeBrowserArgs(launchOptions.args, CHROMIUM_PASSWORD_MANAGER_SUPPRESS_ARGS);
    args = mergeChromiumDisableFeaturesArg(args, CHROMIUM_PASSWORD_MANAGER_SUPPRESS_FEATURES);
    if (!launchOptions.headless) {
      args = mergeBrowserArgs(args, VISIBLE_CHROMIUM_WINDOW_ARGS);
    }
    launchOptions.args = args;
  }
  return launchOptions;
}

function buildInfornexusAutoAddBrowserConfig(baseConfig) {
  return {
    ...(baseConfig || {}),
    browser: "chromium",
    launchOptions: {
      ...(baseConfig?.launchOptions || {}),
      channel: INFORNEXUS_AUTO_ADD_BROWSER_CHANNEL,
    },
  };
}

function buildInfornexusAutoAddBrowserLaunchOptions(baseOptions) {
  return buildVisibleBrowserLaunchOptions({
    ...(baseOptions || {}),
    channel: INFORNEXUS_AUTO_ADD_BROWSER_CHANNEL,
  }, "chromium");
}

function resolveInforNexusExtensionPath(configuredPath) {
  const configured = String(process.env.TMS_INFOR_NEXUS_EXTENSION_PATH || configuredPath || "").trim();
  const configuredResolved = resolveExistingInforNexusExtensionPath(configured);
  if (configuredResolved) {
    return configuredResolved;
  }

  const appDataPath = resolveDefaultInforNexusExtensionPath();
  const appDataResolved = resolveExistingInforNexusExtensionPath(appDataPath);
  if (appDataResolved) {
    return appDataResolved;
  }

  const bundledPath = resolveBundledInforNexusExtensionPath();
  const bundledResolved = resolveExistingInforNexusExtensionPath(bundledPath);
  if (!bundledResolved) {
    return "";
  }

  if (appDataPath && installInforNexusExtensionFromBundle(bundledResolved, appDataPath)) {
    return path.resolve(appDataPath);
  }

  return bundledResolved;
}

function resolveDefaultInforNexusExtensionPath() {
  if (!process.env.APPDATA) {
    return "";
  }
  return path.join(
    process.env.APPDATA,
    "TOS-Automation-Helper",
    "infor-nexus-extension",
    INFOR_NEXUS_EXTENSION_ID,
  );
}

function resolveBundledInforNexusExtensionPath() {
  return path.join(
    appRoot,
    "infor-nexus-extension",
    INFOR_NEXUS_EXTENSION_ID,
  );
}

function resolveExistingInforNexusExtensionPath(candidate) {
  const normalized = String(candidate || "").trim();
  if (!normalized) {
    return "";
  }
  const resolved = path.resolve(normalized);
  return existsSync(path.join(resolved, "manifest.json")) ? resolved : "";
}

function installInforNexusExtensionFromBundle(sourceDir, targetDir) {
  try {
    copyDirectoryRecursive(sourceDir, targetDir);
    return existsSync(path.join(targetDir, "manifest.json"));
  } catch (error) {
    log("Failed to install bundled Infor Nexus browser extension.", {
      sourceDir,
      targetDir,
      error: error?.message || String(error),
    });
    return false;
  }
}

function copyDirectoryRecursive(sourceDir, targetDir) {
  mkdirSync(targetDir, { recursive: true });
  for (const item of readdirSync(sourceDir, { withFileTypes: true })) {
    const sourcePath = path.join(sourceDir, item.name);
    const targetPath = path.join(targetDir, item.name);
    if (item.isDirectory()) {
      copyDirectoryRecursive(sourcePath, targetPath);
      continue;
    }
    if (!item.isFile()) {
      continue;
    }
    if (shouldCopyFile(sourcePath, targetPath)) {
      copyFileSync(sourcePath, targetPath);
    }
  }
}

function shouldCopyFile(sourcePath, targetPath) {
  if (!existsSync(targetPath)) {
    return true;
  }
  try {
    const sourceStat = statSync(sourcePath);
    const targetStat = statSync(targetPath);
    return sourceStat.size !== targetStat.size || sourceStat.mtimeMs > targetStat.mtimeMs + 1;
  } catch {
    return true;
  }
}

function collectInforNexusDesktopBridgeDiagnostics() {
  const repair = ensureInforNexusDesktopBridgeRegistration();
  const nativeHosts = collectInforNexusNativeHostRegistrations();
  const activeBrowser = resolveInforNexusNativeHostBrowser(config.launchOptions?.channel);
  const activeNativeHosts = activeBrowser
    ? nativeHosts.filter((item) => item.browser === activeBrowser)
    : nativeHosts;
  return {
    extensionId: INFOR_NEXUS_EXTENSION_ID,
    extensionPath: config.inforNexusExtensionPath,
    extensionInstalledForAutomation: Boolean(config.inforNexusExtensionPath),
    nativeHostName: INFOR_NEXUS_NATIVE_HOST,
    nativeHostRegistered: activeNativeHosts.some((item) => item.registered),
    nativeHostRepair: repair,
    bundledBridgeAvailable: Boolean(repair.bridgePath),
    bundledManifestPath: repair.manifestPath || "",
    nativeHosts,
    activeBrowser,
    browser: config.browser,
    channel: String(config.launchOptions?.channel || ""),
  };
}

function ensureInforNexusDesktopBridgeRegistration() {
  if (process.platform !== "win32") {
    return {
      ok: false,
      attempted: false,
      reason: "unsupported-platform",
      bridgePath: "",
      manifestPath: "",
      registeredBrowsers: [],
    };
  }

  if (inforNexusNativeHostRegistrationState) {
    return inforNexusNativeHostRegistrationState;
  }

  const existing = collectInforNexusNativeHostRegistrations();
  const existingRegistered = existing.filter((item) => item.registered).map((item) => item.browser);
  if (existingRegistered.length > 0) {
    inforNexusNativeHostRegistrationState = {
      ok: true,
      attempted: false,
      reason: "already-registered",
      bridgePath: "",
      manifestPath: "",
      registeredBrowsers: [...new Set(existingRegistered)],
    };
    return inforNexusNativeHostRegistrationState;
  }

  const bridgePath = resolveInforNexusNativeHostBridgePath();
  if (!bridgePath) {
    inforNexusNativeHostRegistrationState = {
      ok: false,
      attempted: true,
      reason: "bridge-files-missing",
      bridgePath: "",
      manifestPath: "",
      registeredBrowsers: [],
    };
    return inforNexusNativeHostRegistrationState;
  }

  try {
    const manifestPath = writeInforNexusNativeHostManifest(bridgePath);
    for (const key of getInforNexusCurrentUserNativeHostKeys()) {
      execFileSync("reg.exe", ["add", key, "/ve", "/t", "REG_SZ", "/d", manifestPath, "/f"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 2500,
        windowsHide: true,
      });
    }

    const repaired = collectInforNexusNativeHostRegistrations();
    const registeredBrowsers = repaired.filter((item) => item.registered).map((item) => item.browser);
    inforNexusNativeHostRegistrationState = {
      ok: registeredBrowsers.length > 0,
      attempted: true,
      reason: registeredBrowsers.length > 0 ? "registered-current-user" : "registry-write-not-visible",
      bridgePath,
      manifestPath,
      registeredBrowsers: [...new Set(registeredBrowsers)],
    };
    return inforNexusNativeHostRegistrationState;
  } catch (error) {
    inforNexusNativeHostRegistrationState = {
      ok: false,
      attempted: true,
      reason: "registry-write-failed",
      error: error?.message || String(error),
      bridgePath,
      manifestPath: "",
      registeredBrowsers: [],
    };
    log("Failed to register Infor Nexus Desktop Utility native host.", inforNexusNativeHostRegistrationState);
    return inforNexusNativeHostRegistrationState;
  }
}

function resolveInforNexusNativeHostBridgePath() {
  const candidates = [
    path.join(appRoot, "native-hosts", "infornexus", "FactoryBridge.exe"),
    path.join(process.env.USERPROFILE || "", ".tradecard", "bridge", "FactoryBridge.exe"),
  ];
  for (const candidate of candidates) {
    const normalized = String(candidate || "").trim();
    if (normalized && existsSync(normalized)) {
      return path.resolve(normalized);
    }
  }
  return "";
}

function writeInforNexusNativeHostManifest(bridgePath) {
  const manifestDir = path.join(runtimeDataRoot, "native-hosts", "infornexus");
  mkdirSync(manifestDir, { recursive: true });
  const manifestPath = path.join(manifestDir, INFOR_NEXUS_NATIVE_HOST_MANIFEST);
  const payload = {
    name: INFOR_NEXUS_NATIVE_HOST,
    description: "Bridge between Print-Scan-Ship app and GT Nexus Desktop Utility",
    path: bridgePath,
    type: "stdio",
    allowed_origins: [`chrome-extension://${INFOR_NEXUS_EXTENSION_ID}/`],
  };
  writeFileSync(manifestPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  return manifestPath;
}

function getInforNexusCurrentUserNativeHostKeys() {
  return [
    `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${INFOR_NEXUS_NATIVE_HOST}`,
    `HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\${INFOR_NEXUS_NATIVE_HOST}`,
  ];
}

function resolveInforNexusNativeHostBrowser(channel) {
  const normalized = String(channel || "").toLowerCase();
  if (normalized.includes("edge")) return "edge";
  if (normalized.includes("chrome")) return "chrome";
  return "";
}

function collectInforNexusNativeHostRegistrations() {
  const registryKeys = [
    {
      browser: "chrome",
      scope: "current-user",
      key: `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${INFOR_NEXUS_NATIVE_HOST}`,
    },
    {
      browser: "chrome",
      scope: "local-machine",
      key: `HKLM\\Software\\Google\\Chrome\\NativeMessagingHosts\\${INFOR_NEXUS_NATIVE_HOST}`,
    },
    {
      browser: "edge",
      scope: "current-user",
      key: `HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\${INFOR_NEXUS_NATIVE_HOST}`,
    },
    {
      browser: "edge",
      scope: "local-machine",
      key: `HKLM\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\${INFOR_NEXUS_NATIVE_HOST}`,
    },
  ];

  return registryKeys.map((entry) => {
    const manifestPath = queryRegistryDefaultValue(entry.key);
    const manifest = inspectInforNexusNativeHostManifest(manifestPath);
    return {
      ...entry,
      manifestPath,
      hostPath: manifest.hostPath,
      manifestExists: manifest.manifestExists,
      hostExists: manifest.hostExists,
      registered: Boolean(manifestPath && manifest.manifestExists && manifest.hostExists),
    };
  });
}

function queryRegistryDefaultValue(key) {
  if (process.platform !== "win32") {
    return "";
  }
  try {
    const output = execFileSync("reg.exe", ["query", key, "/ve"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 1500,
      windowsHide: true,
    });
    for (const line of String(output || "").split(/\r?\n/)) {
      const match = line.match(/\s+REG_SZ\s+(.+?)\s*$/);
      if (match?.[1]) {
        return match[1].trim();
      }
    }
    return "";
  } catch {
    return "";
  }
}

function inspectInforNexusNativeHostManifest(manifestPath) {
  if (!manifestPath || !existsSync(manifestPath)) {
    return {
      hostPath: "",
      manifestExists: false,
      hostExists: false,
    };
  }
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const hostPath = String(manifest?.path || "").trim();
    return {
      hostPath,
      manifestExists: true,
      hostExists: Boolean(hostPath && existsSync(hostPath)),
    };
  } catch {
    return {
      hostPath: "",
      manifestExists: true,
      hostExists: false,
    };
  }
}

function canUseInforNexusExtensionLaunch(browserName, launchOptions) {
  return Boolean(
    config.inforNexusExtensionPath
    && !launchOptions.headless
    && String(browserName || "").toLowerCase() === "chromium"
  );
}

function addInforNexusExtensionArgs(currentArgs) {
  const extensionPath = config.inforNexusExtensionPath;
  let args = Array.isArray(currentArgs) ? [...currentArgs] : [];
  args = mergeExtensionBrowserArg(args, "--disable-extensions-except=", extensionPath);
  args = mergeExtensionBrowserArg(args, "--load-extension=", extensionPath);
  return args;
}

function mergeIgnoreDefaultArgs(currentValue, requiredArgs) {
  const existing = Array.isArray(currentValue) ? [...currentValue] : [];
  for (const arg of requiredArgs) {
    if (!existing.includes(arg)) {
      existing.push(arg);
    }
  }
  return existing;
}

function mergeExtensionBrowserArg(args, prefix, extensionPath) {
  const existingIndex = args.findIndex((arg) => String(arg || "").startsWith(prefix));
  if (existingIndex === -1) {
    return [...args, `${prefix}${extensionPath}`];
  }

  const existingValue = String(args[existingIndex] || "").slice(prefix.length);
  const paths = existingValue
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  if (!paths.includes(extensionPath)) {
    paths.push(extensionPath);
  }
  const merged = [...args];
  merged[existingIndex] = `${prefix}${paths.join(",")}`;
  return merged;
}

function resolveInforNexusBrowserProfileDir(runId) {
  return path.join(runtimeDataRoot, "browser-profiles", `infor-nexus-${runId}`);
}

function buildShippingRequestBrowserSessionOptions(runContext = {}) {
  const headless = Boolean(runContext?.headless);
  const baseOptions = buildVisibleBrowserLaunchOptions({
    slowMo: config.slowMo,
    ...config.launchOptions,
    headless,
  }, config.browser);
  if (!canUseInforNexusExtensionLaunch(config.browser, baseOptions)) {
    return {};
  }
  return {
    launchOptions: {
      args: addInforNexusExtensionArgs(baseOptions.args),
      ignoreDefaultArgs: mergeIgnoreDefaultArgs(baseOptions.ignoreDefaultArgs, [
        "--disable-extensions",
      ]),
    },
    persistentProfileDir: resolveInforNexusBrowserProfileDir(
      `${String(runContext?.runId || "request")}-bootstrap`,
    ),
  };
}

async function acquireShippingRequestPackByScanSession(options = {}) {
  const page = options?.page;
  const poNo = String(options?.poRow?.poNo || "").trim();
  const shipmentScanAction = normalizeShipmentScanAction(options?.shipmentScanAction);
  if (!page?.on || !poNo) {
    throw new Error("Shipping request session bootstrap requires a page and sea PO number.");
  }

  await openPrintScanShipPageWithRetry(page, {
    context: `request bootstrap PO ${poNo}`,
  });

  let resolveCapture;
  let rejectCapture;
  let captureSettled = false;
  const capturePromise = new Promise((resolve, reject) => {
    resolveCapture = resolve;
    rejectCapture = reject;
  });
  const timeoutId = setTimeout(() => {
    if (captureSettled) return;
    captureSettled = true;
    rejectCapture(new Error(`PO ${poNo}: PackByScan query request was not observed.`));
  }, Math.min(config.navigationTimeoutMs, 15000));
  const onRequest = (request) => {
    try {
      const requestUrl = new URL(request.url());
      if (requestUrl.hostname !== "network.infornexus.com"
        || requestUrl.pathname !== "/remotes/ajax.bridge"
        || request.method() !== "POST") {
        return;
      }
      const form = new URLSearchParams(String(request.postData?.() || ""));
      if (form.get("m") !== "PackByScanAjaxHandler.query") return;
      const payloadText = String(form.get("p") || "");
      if (!payloadText.includes(poNo) || captureSettled) return;
      captureSettled = true;
      resolveCapture({
        sToken: String(form.get("sToken") || ""),
        queryObserved: true,
      });
    } catch {
      // Ignore unrelated or malformed requests while waiting for the target query.
    }
  };
  page.on("request", onRequest);

  try {
    await confirmShipmentScanFilters(page, poNo, shipmentScanAction);
    const capture = await capturePromise;
    let queryHasRows = false;
    const rowProbeStartedAt = Date.now();
    while (Date.now() - rowProbeStartedAt < 6000) {
      const gridState = await getShipmentGridState(page, poNo, shipmentScanAction).catch(() => null);
      if (Number(gridState?.matchedPoRowCount || 0) > 0) {
        queryHasRows = true;
        break;
      }
      await page.waitForTimeout(200).catch(() => {});
    }
    log("Captured PackByScan request session from read-only sea PO query.", {
      poNo,
      queryHasRows,
      queryObserved: Boolean(capture.queryObserved),
      tokenLength: capture.sToken.length,
      tokenPresent: Boolean(capture.sToken),
    });
    return {
      ...capture,
      queryHasRows,
      tokenLength: capture.sToken.length,
      tokenPresent: Boolean(capture.sToken),
    };
  } finally {
    clearTimeout(timeoutId);
    page.off?.("request", onRequest);
  }
}

function buildCredentialsPayload() {
  return {
    ok: false,
    hasStoredCredentials: false,
    username: "",
    message: "Executor credential storage has moved to the TOS backend database.",
  };
}

function resolveCredentials(body) {
  const username = normalizeInforNexusUsernameForLogin(body?.username || body?.userId || "");
  const password = String(body?.password || "");
  if (!username || !password) {
    const error = new Error("请提供 Infor Nexus 登录账号密码。");
    error.statusCode = 400;
    throw error;
  }
  return { username, password };
}

function normalizeInforNexusUsernameForLogin(value) {
  return String(value || "").trim();
}

function registerActiveRun(run) {
  const runId = createRunId(run?.action || "run");
  const activeRun = {
    runId,
    startedAt: new Date().toISOString(),
    ...run,
  };
  activeRuns.set(runId, activeRun);
  return activeRun;
}

function updateActiveRun(runId, patch = {}) {
  const normalizedRunId = String(runId || "").trim();
  if (!normalizedRunId || !activeRuns.has(normalizedRunId)) {
    return null;
  }

  const activeRun = {
    ...activeRuns.get(normalizedRunId),
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  activeRuns.set(normalizedRunId, activeRun);
  return activeRun;
}

function recordCompletedRun(run) {
  lastRun = run;
  recentRuns.unshift(run);
  recentRuns.splice(20);
}

async function installInfornexusAutoAddContinuationForManualSession(session) {
  if (!session || session.page?.isClosed?.()) return null;
  return retainAutoAddBrowserSession({
    ...session,
    runId: session.runId || session.manualSessionId || createRunId("infornexus-auto-add-manual"),
    sessionSource: "manual-search",
  });
}

async function retainAutoAddBrowserSession(session) {
  const runId = String(session?.runId || session?.manualSessionId || createRunId("infornexus-auto-add-retained"));
  const retainedSession = {
    ...session,
    runId,
    processing: false,
    retainedAt: new Date().toISOString(),
    sessionSource: String(session?.sessionSource || (session?.manualSessionId ? "manual-search" : "completed-run")),
  };
  retainedAutoAddBrowserSessions.set(runId, retainedSession);

  const markClosed = (reason) => {
    const current = retainedAutoAddBrowserSessions.get(runId);
    if (current !== retainedSession) return;
    retainedAutoAddBrowserSessions.delete(runId);
    log("Infornexus auto-add retained browser session closed.", {
      runId,
      reason,
    });
  };

  retainedSession.page?.once?.("close", () => markClosed("page-closed"));
  retainedSession.context?.once?.("close", () => markClosed("context-closed"));
  retainedSession.browser?.once?.("disconnected", () => markClosed("browser-disconnected"));

  log("Retained Infornexus auto-add browser session after completion.", {
    runId,
    finalUrl: retainedSession.finalUrl || "",
    inputFileName: retainedSession.inputFileName || "",
    manualSessionId: retainedSession.manualSessionId || "",
    sessionSource: retainedSession.sessionSource,
  });
  await installInfornexusAutoAddContinuationPanel(retainedSession).catch((error) => {
    log("Failed to install Infornexus auto-add continuation panel.", {
      runId,
      error: error?.message || String(error),
    });
  });
  return retainedSession;
}

function getRetainedAutoAddSessionSummaries() {
  const summaries = [];
  for (const [runId, session] of retainedAutoAddBrowserSessions.entries()) {
    if (session.page?.isClosed?.()) {
      retainedAutoAddBrowserSessions.delete(runId);
      continue;
    }
    session.finalUrl = safePageUrl(session.page) || session.finalUrl || "";
    summaries.push({
      runId,
      manualSessionId: session.manualSessionId || "",
      sessionSource: session.sessionSource || "",
      retainedAt: session.retainedAt,
      startedAt: session.startedAt,
      inputFileName: session.inputFileName || "",
      finalUrl: session.finalUrl,
      processing: Boolean(session.processing),
    });
  }
  return summaries;
}

async function closeRetainedAutoAddBrowserSessions(reason = "shutdown") {
  const sessions = Array.from(retainedAutoAddBrowserSessions.values());
  retainedAutoAddBrowserSessions.clear();
  await Promise.all(sessions.map(async (session) => {
    await session.context?.close?.().catch(() => {});
    await session.browser?.close?.().catch(() => {});
    log("Closed retained Infornexus auto-add browser session.", {
      runId: session.runId,
      reason,
    });
  }));
}

async function installInfornexusAutoAddContinuationPanel(session) {
  const page = session?.page;
  if (!page || page.isClosed?.()) return;

  if (!session.continuationBindingInstalled) {
    try {
      await page.exposeBinding(AUTO_ADD_CONTINUE_BINDING, async (_source, payload) => (
        runRetainedAutoAddContinuation(session, payload)
      ));
      session.continuationBindingInstalled = true;
    } catch (error) {
      if (!String(error?.message || error).toLowerCase().includes("has been registered")) {
        throw error;
      }
      session.continuationBindingInstalled = true;
    }
  }

  await injectInfornexusAutoAddContinuationPanel(page);

  if (!session.continuationPanelEventsBound) {
    const reinject = () => {
      setTimeout(() => {
        installInfornexusAutoAddContinuationPanel(session).catch((error) => {
          log("Failed to reinject Infornexus auto-add continuation panel.", {
            runId: session.runId,
            error: error?.message || String(error),
          });
        });
      }, 600);
    };
    page.on?.("domcontentloaded", reinject);
    page.on?.("load", reinject);
    session.continuationPanelEventsBound = true;
  }
}

async function injectInfornexusAutoAddContinuationPanel(page) {
  if (!page || page.isClosed?.()) return;
  await page.evaluate(({ panelId, bindingName }) => {
    if (document.getElementById(panelId)) return;

    const root = document.createElement("div");
    root.id = panelId;
    root.setAttribute("data-tos-auto-add-continue-panel", "true");
    root.style.cssText = [
      "position:fixed",
      "right:18px",
      "top:18px",
      "z-index:2147483647",
      "width:310px",
      "max-width:calc(100vw - 36px)",
      "box-sizing:border-box",
      "padding:12px",
      "border:2px solid #059669",
      "border-radius:10px",
      "background:#f8fafc",
      "color:#0f172a",
      "box-shadow:0 14px 36px rgba(15,23,42,.24)",
      "font-family:Segoe UI,Microsoft YaHei,Arial,sans-serif",
      "font-size:13px",
      "line-height:1.35",
    ].join(";");

    const title = document.createElement("div");
    title.setAttribute("data-tos-auto-add-drag-handle", "true");
    title.style.cssText = "display:flex;align-items:center;gap:8px;font-size:14px;font-weight:800;margin-bottom:6px;cursor:move;user-select:none;touch-action:none;";
    const dot = document.createElement("span");
    dot.setAttribute("data-tos-auto-add-dot", "true");
    dot.style.cssText = "width:8px;height:8px;border-radius:999px;background:#10b981;box-shadow:0 0 0 5px rgba(16,185,129,.14);flex:0 0 auto;";
    const titleText = document.createElement("span");
    titleText.textContent = "Infornexus 继续填充";
    title.append(dot, titleText);

    const message = document.createElement("div");
    message.setAttribute("data-tos-auto-add-message", "true");
    message.textContent = "选择新的 Excel，复用当前登录浏览器继续搜索、勾选并添加。";
    message.style.cssText = "font-size:12px;color:#334155;margin-bottom:8px;word-break:break-word;";

    const actions = document.createElement("div");
    actions.style.cssText = "display:flex;gap:8px;align-items:center;";
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".xls,.xlsx,.xlsm";
    input.style.display = "none";
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "继续上传 Excel";
    button.style.cssText = [
      "height:32px",
      "padding:0 12px",
      "border:0",
      "border-radius:8px",
      "background:#059669",
      "color:white",
      "font-size:12px",
      "font-weight:700",
      "cursor:pointer",
      "box-shadow:0 4px 12px rgba(5,150,105,.22)",
    ].join(";");
    const hint = document.createElement("span");
    hint.textContent = "浏览器不会关闭";
    hint.style.cssText = "font-size:11px;color:#64748b;";
    actions.append(button, hint, input);

    const result = document.createElement("div");
    result.setAttribute("data-tos-auto-add-result", "true");
    result.style.cssText = "display:none;margin-top:8px;padding-top:8px;border-top:1px solid #dbeafe;font-size:11px;color:#0369a1;word-break:break-word;";

    async function fileToBase64(file) {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      let binary = "";
      const chunkSize = 0x8000;
      for (let index = 0; index < bytes.length; index += chunkSize) {
        const chunk = bytes.subarray(index, index + chunkSize);
        binary += String.fromCharCode.apply(null, chunk);
      }
      return btoa(binary);
    }

    function setState(state, text) {
      message.textContent = text;
      const color = state === "error" ? "#ef4444" : state === "busy" ? "#0ea5e9" : "#10b981";
      dot.style.background = color;
      dot.style.boxShadow = state === "error"
        ? "0 0 0 5px rgba(239,68,68,.14)"
        : state === "busy"
          ? "0 0 0 5px rgba(14,165,233,.16)"
          : "0 0 0 5px rgba(16,185,129,.14)";
    }

    title.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      const rect = root.getBoundingClientRect();
      const startX = event.clientX;
      const startY = event.clientY;
      const startLeft = rect.left;
      const startTop = rect.top;
      root.style.right = "auto";
      root.style.bottom = "auto";
      root.style.left = `${startLeft}px`;
      root.style.top = `${startTop}px`;

      const move = (moveEvent) => {
        const maxLeft = Math.max(8, window.innerWidth - root.offsetWidth - 8);
        const maxTop = Math.max(8, window.innerHeight - root.offsetHeight - 8);
        const nextLeft = Math.min(Math.max(8, startLeft + moveEvent.clientX - startX), maxLeft);
        const nextTop = Math.min(Math.max(8, startTop + moveEvent.clientY - startY), maxTop);
        root.style.left = `${nextLeft}px`;
        root.style.top = `${nextTop}px`;
      };

      const stop = () => {
        document.removeEventListener("pointermove", move, true);
        document.removeEventListener("pointerup", stop, true);
        document.removeEventListener("pointercancel", stop, true);
      };

      document.addEventListener("pointermove", move, true);
      document.addEventListener("pointerup", stop, true);
      document.addEventListener("pointercancel", stop, true);
      title.setPointerCapture?.(event.pointerId);
      event.preventDefault();
    });

    button.addEventListener("click", () => input.click());
    input.addEventListener("change", async () => {
      const file = input.files && input.files[0];
      input.value = "";
      if (!file) return;
      if (!/\.(xls|xlsx|xlsm)$/i.test(file.name)) {
        setState("error", "请选择 .xls / .xlsx / .xlsm 文件。");
        return;
      }
      if (typeof window[bindingName] !== "function") {
        setState("error", "本机执行器连接不可用，请重启自动化助手。");
        return;
      }
      button.disabled = true;
      button.style.opacity = ".55";
      button.style.cursor = "not-allowed";
      result.style.display = "block";
      result.textContent = `正在读取 ${file.name}...`;
      setState("busy", "正在继续填充，请不要操作当前页面。");
      try {
        const response = await window[bindingName]({
          fileName: file.name,
          fileBase64: await fileToBase64(file),
        });
        const completed = Number(response?.completedIdCount || 0);
        const total = Number(response?.totalIdCount || 0);
        const failed = Number(response?.failedIdCount || 0);
        if (response?.ok) {
          setState("ready", `填充完成：${completed}/${total}。你可以继续手动操作，或再次上传 Excel。`);
        } else {
          setState("error", response?.message || "继续填充未完成。");
        }
        result.textContent = failed > 0
          ? `完成 ${completed}/${total}，失败 ${failed}。`
          : `完成 ${completed}/${total}。`;
      } catch (error) {
        setState("error", error?.message || String(error || "继续填充失败。"));
        result.textContent = "继续填充失败。";
      } finally {
        button.disabled = false;
        button.style.opacity = "";
        button.style.cursor = "pointer";
      }
    });

    root.append(title, message, actions, result);
    document.documentElement.appendChild(root);
  }, {
    panelId: AUTO_ADD_CONTINUE_PANEL_ID,
    bindingName: AUTO_ADD_CONTINUE_BINDING,
  });
}

async function reopenInfornexusAutoAddSearchFromHome(page, inputFileName) {
  if (!page || page.isClosed?.()) {
    throw new Error("当前 Infornexus 浏览器已关闭，无法重新进入 Auto Add 页面。");
  }

  await showAutomationBadge(page, {
    title: "Infor Nexus Auto Add 继续填充",
    message: "正在返回 Infor Nexus 首页",
    details: {
      phase: "return-home",
      inputFileName,
    },
  });

  await page.goto(config.loginUrl, {
    waitUntil: "domcontentloaded",
    timeout: config.navigationTimeoutMs,
  });
  await page.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => {});
  if (Number(config.postLoginWaitMs || 0) > 0) {
    await page.waitForTimeout(Number(config.postLoginWaitMs || 0));
  }

  await showAutomationBadge(page, {
    title: "Infor Nexus Auto Add 继续填充",
    message: "正在重新进入 Auto Add 查询页",
    details: {
      phase: "open-search",
      inputFileName,
    },
  });

  const autoAddSearchUrl = await openInfornexusAutoAddSearchPage(page, {
    loginUrl: config.loginUrl,
    searchUrl: config.autoAddSearchUrl,
    navigationTimeoutMs: config.navigationTimeoutMs,
    postLoginWaitMs: config.postLoginWaitMs,
  });
  await waitForInfornexusAutoAddSearchReady(page);
  return {
    autoAddSearchUrl,
    finalUrl: safePageUrl(page),
  };
}

async function clickInfornexusAutoAddRemoveBeforeContinuation(page, inputFileName) {
  if (!page || page.isClosed?.()) {
    throw new Error("当前 Infornexus 浏览器已关闭，无法点击 Remove。");
  }

  await showAutomationBadge(page, {
    title: "Infor Nexus Auto Add 继续填充",
    message: "正在点击 Remove 清理当前页面",
    details: {
      phase: "remove-before-continue",
      inputFileName,
    },
  });

  const removeLocator = await findInfornexusAutoAddRemoveLocator(page);
  return clickInfornexusAutoAddRemoveLocator(page, removeLocator, inputFileName, "continue");
}

async function tryClickInfornexusAutoAddRemoveOnInitialEntry(page, inputFileName) {
  if (!page || page.isClosed?.()) {
    throw new Error("当前 Infornexus 浏览器已关闭，无法执行首次 Remove。");
  }

  await showAutomationBadge(page, {
    title: "Infor Nexus Auto Add 自动化",
    message: "首次进入查询页，正在尝试点击 Remove 清理当前页面",
    details: {
      phase: "initial-remove",
      inputFileName,
    },
  });

  let removeLocator = null;
  try {
    removeLocator = await tryFindInfornexusAutoAddRemoveLocator(page, Math.min(config.navigationTimeoutMs, 5000));
  } catch (error) {
    if (isClosedTargetError(error) || page.isClosed?.()) {
      throw error;
    }
    log("Infornexus auto-add initial Remove lookup failed; continuing without blocking the first run.", {
      inputFileName,
      error: error?.message || String(error),
      finalUrl: safePageUrl(page),
    });
  }

  if (!removeLocator) {
    log("Infornexus auto-add initial Remove was not found; continuing with Excel fill.", {
      inputFileName,
      finalUrl: safePageUrl(page),
    });
    await showAutomationBadge(page, {
      title: "Infor Nexus Auto Add 自动化",
      message: "首次进入未找到 Remove，继续按 Excel 填充",
      details: {
        phase: "initial-remove-skipped",
        inputFileName,
      },
    }).catch(() => {});
    return {
      clicked: false,
      reason: "not-found",
      finalUrl: safePageUrl(page),
    };
  }

  return clickInfornexusAutoAddRemoveLocator(page, removeLocator, inputFileName, "initial-entry");
}

async function clickInfornexusAutoAddRemoveLocator(page, removeLocator, inputFileName, source) {
  let dialogAccepted = false;
  const acceptDialog = async (dialog) => {
    dialogAccepted = true;
    await dialog.accept().catch(() => {});
  };

  page.once?.("dialog", acceptDialog);
  try {
    await Promise.all([
      page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: config.navigationTimeoutMs }).catch(() => null),
      forceClickLocator(removeLocator, "Infornexus Auto Add Remove"),
    ]);
  } finally {
    page.off?.("dialog", acceptDialog);
  }

  await page.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(500);
  log("Clicked Infornexus auto-add Remove.", {
    inputFileName,
    source,
    dialogAccepted,
    finalUrl: safePageUrl(page),
  });
  return {
    clicked: true,
    source,
    dialogAccepted,
    finalUrl: safePageUrl(page),
  };
}

async function locateInfornexusAutoAddRemoveLocator(page, timeoutMs = Math.min(config.navigationTimeoutMs, 6000)) {
  const startedAt = Date.now();
  let lastError = null;

  while (Date.now() - startedAt < timeoutMs) {
    const targets = typeof page.frames === "function"
      ? Array.from(new Set([page, ...page.frames()]))
      : [page];

    for (const target of targets) {
      if (!target || typeof target.locator !== "function") {
        continue;
      }
      const locator = target
        .locator(AUTO_ADD_REMOVE_BATCH_PRINT_ITEM_SELECTOR)
        .filter({ hasText: /^\s*Remove\s*$/ })
        .first();
      try {
        await locator.waitFor({ state: "visible", timeout: 250 });
        return {
          locator,
          lastError: null,
        };
      } catch (error) {
        lastError = error;
      }
    }

    await page.waitForTimeout(150);
  }

  return {
    locator: null,
    lastError,
  };
}

async function tryFindInfornexusAutoAddRemoveLocator(page, timeoutMs = Math.min(config.navigationTimeoutMs, 6000)) {
  const result = await locateInfornexusAutoAddRemoveLocator(page, timeoutMs);
  return result.locator || null;
}

async function findInfornexusAutoAddRemoveLocator(page, timeoutMs = Math.min(config.navigationTimeoutMs, 6000)) {
  const result = await locateInfornexusAutoAddRemoveLocator(page, timeoutMs);
  if (result.locator) {
    return result.locator;
  }

  const message = result.lastError instanceof Error ? result.lastError.message : String(result.lastError || "");
  throw new Error(
    `继续上传 Excel 前没有找到 Infor Nexus Remove 链接，请确认当前页面存在 Remove 按钮后再追加。${message ? ` ${message}` : ""}`,
  );
}

async function runRetainedAutoAddContinuation(session, payload = {}) {
  const page = session?.page;
  const inputFileName = normalizeUploadFileName(payload) || "uploaded.xlsx";
  if (!page || page.isClosed?.()) {
    return {
      ok: false,
      browserRetained: false,
      inputFileName,
      message: "当前 Infornexus 浏览器已关闭，请从页面重新启动自动化。",
      generatedAt: new Date().toISOString(),
    };
  }
  if (session.processing) {
    return {
      ok: false,
      browserRetained: true,
      inputFileName,
      message: "当前浏览器正在处理另一个 Excel，请等待完成后再上传。",
      generatedAt: new Date().toISOString(),
    };
  }

  let activeRun = null;
  let reenteredBeforeRemove = null;
  let removeBeforeContinue = null;
  try {
    const idRows = extractInfornexusAutoAddRowsFromWorkbookPayload(payload);
    activeRun = registerActiveRun({
      action: "run-infornexus-auto-add-file",
      browser: config.browser,
      headless: false,
      inputFileName,
      inputMode: "infornexus-auto-add",
      parentRunId: session.runId,
      retainedSession: true,
      totalIdCount: idRows.length,
    });

    session.processing = true;
    session.lastContinueFileName = inputFileName;
    const idResults = [];

    reenteredBeforeRemove = await reopenInfornexusAutoAddSearchFromHome(page, inputFileName);
    removeBeforeContinue = await clickInfornexusAutoAddRemoveBeforeContinuation(page, inputFileName);

    await showAutomationBadge(page, {
      title: "Infor Nexus Auto Add 继续填充",
      message: "Remove 完成，正在重新打开 Auto Add 查询页",
      details: {
        phase: "open-search",
        inputFileName,
        totalCount: idRows.length,
      },
    });
    await openInfornexusAutoAddSearchPage(page, {
      loginUrl: config.loginUrl,
      searchUrl: config.autoAddSearchUrl,
      navigationTimeoutMs: config.navigationTimeoutMs,
      postLoginWaitMs: config.postLoginWaitMs,
    });
    await waitForInfornexusAutoAddSearchReady(page);

    for (let index = 0; index < idRows.length; index += 1) {
      const idRow = idRows[index];
      const id = String(idRow?.id || "").trim();
      try {
        await showAutomationBadge(page, {
          title: "Infor Nexus Auto Add 继续填充",
          message: `正在处理 ID ${id}`,
          details: {
            phase: "process-id",
            inputFileName,
            currentCount: index + 1,
            totalCount: idRows.length,
            id,
          },
        });
        const itemResult = await processInfornexusAutoAddId(page, id);
        idResults.push({
          ...idRow,
          ok: true,
          ...itemResult,
        });
      } catch (error) {
        const normalizedError = normalizeRunError(
          error,
          page,
          null,
          `ID ${id}: browser page became unavailable during retained Infornexus auto add.`,
        );
        idResults.push({
          ...idRow,
          ok: false,
          error: normalizedError.message,
        });
        if (page.isClosed?.() || isClosedTargetError(error)) {
          throw normalizedError;
        }
      }
    }

    const failedIdCount = idResults.filter((item) => !item.ok).length;
    const completedIdCount = idResults.filter((item) => item.ok).length;
    const result = {
      runId: activeRun.runId,
      parentRunId: session.runId,
      ok: failedIdCount === 0,
      browserRetained: true,
      loginSuccess: true,
      inputMode: "infornexus-auto-add",
      inputFileName,
      totalIdCount: idRows.length,
      completedIdCount,
      failedIdCount,
      reenteredBeforeRemove,
      removeBeforeContinue,
      idResults,
      message: `Infornexus auto add continued with ${completedIdCount}/${idRows.length} IDs. Browser is retained for review.`,
      generatedAt: new Date().toISOString(),
      finalUrl: safePageUrl(page),
      title: await safePageTitle(page),
    };

    await showAutomationBadge(page, {
      title: "Infor Nexus Auto Add 继续填充",
      message: failedIdCount === 0
        ? "继续填充完成，浏览器已保留"
        : `继续填充完成，失败 ${failedIdCount} 个 ID`,
      details: {
        phase: failedIdCount === 0 ? "complete" : "failed",
        inputFileName,
        completedCount: completedIdCount,
        failedCount: failedIdCount,
        totalCount: idRows.length,
      },
    });
    await injectInfornexusAutoAddContinuationPanel(page).catch(() => {});
    recordCompletedRun({
      runId: activeRun.runId,
      parentRunId: session.runId,
      startedAt: activeRun.startedAt,
      finishedAt: result.generatedAt,
      ok: result.ok,
      finalUrl: result.finalUrl,
      inputFileName,
      totalIdCount: result.totalIdCount,
      completedIdCount: result.completedIdCount,
      failedIdCount: result.failedIdCount,
      browserRetained: true,
    });
    return result;
  } catch (error) {
    const message = error?.message || String(error || "继续填充失败。");
    const result = {
      runId: activeRun?.runId || "",
      parentRunId: session?.runId || "",
      ok: false,
      browserRetained: Boolean(page && !page.isClosed?.()),
      inputMode: "infornexus-auto-add",
      inputFileName,
      totalIdCount: 0,
      completedIdCount: 0,
      failedIdCount: 0,
      reenteredBeforeRemove,
      removeBeforeContinue,
      idResults: [],
      message,
      generatedAt: new Date().toISOString(),
      finalUrl: safePageUrl(page),
      title: await safePageTitle(page),
    };
    await showAutomationBadge(page, {
      title: "Infor Nexus Auto Add 继续填充",
      message,
      details: {
        phase: "failed",
        inputFileName,
      },
    }).catch(() => {});
    return result;
  } finally {
    session.processing = false;
    if (activeRun?.runId) activeRuns.delete(activeRun.runId);
    if (page && !page.isClosed?.()) {
      await injectInfornexusAutoAddContinuationPanel(page).catch(() => {});
    }
  }
}

function createRunId(action) {
  const actionSlug = sanitizeFileSegment(action || "run");
  const randomPart = Math.random().toString(36).slice(2, 10);
  return `${Date.now().toString(36)}-${randomPart}-${actionSlug}`;
}

function sanitizeFileSegment(value) {
  return String(value || "run")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "run";
}

function isShippingPreviewPdfDirectoryRoute(requestPath) {
  return requestPath === "/select-shipping-pdf-directory"
    || requestPath === "/api/select-shipping-pdf-directory"
    || requestPath === "/select-xinlongtai-shipping-pdf-directory"
    || requestPath === "/api/select-xinlongtai-shipping-pdf-directory";
}

function resolveShippingPreviewPdfDirectoryLabel(requestPath, body = {}) {
  if (
    requestPath === "/select-xinlongtai-shipping-pdf-directory"
    || requestPath === "/api/select-xinlongtai-shipping-pdf-directory"
    || isXinlongtaiShippingRequestBody(body)
  ) {
    return "YUEN TAI+XO";
  }
  return "VENT";
}

function isTcInvPreviewPdfDirectoryRoute(requestPath) {
  return requestPath === "/select-tc-inv-pdf-directory"
    || requestPath === "/api/select-tc-inv-pdf-directory";
}

function isXoTcInvPreviewPdfDirectoryRoute(requestPath) {
  return requestPath === "/select-xo-tc-inv-pdf-directory"
    || requestPath === "/api/select-xo-tc-inv-pdf-directory";
}

async function selectShippingPreviewPdfDirectory(body = {}, label = "VENT") {
  if (process.platform !== "win32") {
    return {
      statusCode: 501,
      body: {
        ok: false,
        message: "Directory picker is currently implemented for Windows local executors only.",
      },
    };
  }

  const initialDirectory = String(
    body?.initialDirectory
      || body?.previewPdfDownloadDirectory
      || body?.defaultPath
      || "",
  ).trim();

  try {
    const selectedPath = await selectWindowsDirectory(initialDirectory, `Select ${label} Preview PDF folder`);
    if (!selectedPath) {
      return {
        statusCode: 200,
        body: {
          ok: false,
          canceled: true,
          path: "",
          message: "Directory selection was cancelled.",
        },
      };
    }
    return {
      statusCode: 200,
      body: {
        ok: true,
        canceled: false,
        path: selectedPath,
      },
    };
  } catch (error) {
    return {
      statusCode: 500,
      body: {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }
}

async function selectXinlongtaiShippingPreviewPdfDirectory(body = {}) {
  return selectShippingPreviewPdfDirectory(body, "YUEN TAI+XO");
}

async function selectTcInvPreviewPdfDirectory(body = {}) {
  if (process.platform !== "win32") {
    return {
      statusCode: 501,
      body: {
        ok: false,
        message: "Directory picker is currently implemented for Windows local executors only.",
      },
    };
  }

  const initialDirectory = String(
    body?.initialDirectory
      || body?.previewPdfDownloadDirectory
      || body?.xoTcInvPreviewPdfDownloadDirectory
      || body?.tcInvPreviewPdfDownloadDirectory
      || body?.defaultPath
      || "",
  ).trim();

  try {
    const selectedPath = await selectWindowsDirectory(initialDirectory, "Select TC INV Preview PDF folder");
    if (!selectedPath) {
      return {
        statusCode: 200,
        body: {
          ok: false,
          canceled: true,
          path: "",
          message: "Directory selection was cancelled.",
        },
      };
    }
    return {
      statusCode: 200,
      body: {
        ok: true,
        canceled: false,
        path: selectedPath,
      },
    };
  } catch (error) {
    return {
      statusCode: 500,
      body: {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }
}

async function selectXoTcInvPreviewPdfDirectory(body = {}) {
  return selectTcInvPreviewPdfDirectory(body);
}

async function selectWindowsDirectory(initialDirectory, description = "Select TOS download folder") {
  const script = [
    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
    "Add-Type -AssemblyName System.Windows.Forms",
    "$owner = New-Object System.Windows.Forms.Form",
    "$owner.TopMost = $true",
    "$owner.ShowInTaskbar = $false",
    "$owner.StartPosition = 'CenterScreen'",
    "$owner.Width = 1",
    "$owner.Height = 1",
    "$owner.Opacity = 0",
    "$owner.Show()",
    "$dialog = New-Object System.Windows.Forms.FolderBrowserDialog",
    "$dialog.Description = $env:TOS_DIRECTORY_DIALOG_DESCRIPTION",
    "$dialog.ShowNewFolderButton = $true",
    "if ($env:TOS_INITIAL_DIRECTORY -and (Test-Path -LiteralPath $env:TOS_INITIAL_DIRECTORY)) { $dialog.SelectedPath = $env:TOS_INITIAL_DIRECTORY }",
    "$result = $dialog.ShowDialog($owner)",
    "$owner.Close()",
    "$owner.Dispose()",
    "if ($result -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dialog.SelectedPath; exit 0 }",
    "exit 2",
  ].join("; ");

  try {
    const { stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-Command", script],
      {
        env: {
          ...process.env,
          TOS_INITIAL_DIRECTORY: String(initialDirectory || ""),
          TOS_DIRECTORY_DIALOG_DESCRIPTION: String(description || "Select TOS download folder"),
        },
        timeout: 120000,
        windowsHide: true,
        maxBuffer: 1024 * 1024,
      },
    );
    return String(stdout || "").trim();
  } catch (error) {
    if (error?.code === 2) {
      return "";
    }
    throw error;
  }
}

async function resolveExecutorVersion() {
  const envVersion = String(process.env.TOS_AUTOMATION_HELPER_VERSION || "").trim();
  if (envVersion) {
    return envVersion;
  }

  try {
    const packageJson = JSON.parse(
      await readFile(path.join(appRoot, "package.json"), "utf8"),
    );
    return String(packageJson.version || "").trim();
  } catch (_error) {
    return "";
  }
}

function toBoolean(value, fallback = false) {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["1", "true", "yes", "y", "on"].includes(normalized)) return true;
    if (["0", "false", "no", "n", "off"].includes(normalized)) return false;
  }
  return Boolean(fallback);
}

function resolveRunHeadless(runContext) {
  return toBoolean(runContext?.headless, config.headless);
}

function normalizeShipmentScanAction(value) {
  const normalized = String(value || "").trim().toLowerCase();
  if (["assign", "assign-equipment-id", "assign equipment id"].includes(normalized)) {
    return "Assign Equipment ID";
  }
  return "Remove/Change Equipment ID";
}

function getShipmentScanToolbarActionLabel(shipmentScanAction) {
  return isAssignEquipmentShipmentScanAction(shipmentScanAction)
    ? "Assign Equipment ID"
    : "Change Equipment ID";
}

function isAssignEquipmentShipmentScanAction(value) {
  return normalizeShipmentScanAction(value) === "Assign Equipment ID";
}

function isXinlongtaiShippingRequestBody(body) {
  const automationId = String(
    body?.automationId
      || body?.moduleId
      || body?.entryId
      || "",
  ).trim();
  return automationId === XINLONGTAI_SHIPPING_AUTOMATION_ID;
}

function shouldFillOriginDeclaration(body) {
  return toBoolean(
    body?.fillOriginDeclaration
      ?? body?.autoFillOriginDeclaration
      ?? body?.originDeclarationEnabled,
    false,
  );
}

function shouldDownloadPreviewPdf(body) {
  return toBoolean(
    body?.downloadPreviewPdf
      ?? body?.previewPdfDownloadEnabled
      ?? body?.previewPdfEnabled,
    false,
  );
}

function resolveShippingPreviewPdfDownloadDirectory(body, label = "Shipping") {
  const value = String(
    body?.previewPdfDownloadDirectory
      || body?.previewPdfSaveDirectory
      || body?.pdfSaveDirectory
      || "",
  ).trim();
  if (!value) {
    const error = new Error(`请先选择 ${label} Preview PDF 保存目录。`);
    error.statusCode = 400;
    error.needsInput = "download_directory";
    throw error;
  }
  return path.resolve(value);
}

function resolveXinlongtaiShippingPreviewPdfDownloadDirectory(body) {
  return resolveShippingPreviewPdfDownloadDirectory(body, "新龙泰");
}

function createShippingPreviewPdfRunDirectory(rootDirectory, label = "Shipping") {
  const rootPath = path.resolve(String(rootDirectory || "").trim());
  if (!rootPath) {
    const error = new Error(`请先选择 ${label} Preview PDF 保存目录。`);
    error.statusCode = 400;
    error.needsInput = "download_directory";
    throw error;
  }

  mkdirSync(rootPath, { recursive: true });
  const safeLabel = sanitizeWindowsDirectoryName(label, "Shipping");
  const baseName = sanitizeWindowsDirectoryName(`${safeLabel} ${formatBeijingDateForDirectory()}`, safeLabel);
  return createUniqueChildDirectorySync(rootPath, baseName);
}

function createXinlongtaiPreviewPdfRunDirectory(rootDirectory) {
  return createShippingPreviewPdfRunDirectory(rootDirectory, "YUEN TAI+XO");
}

function formatBeijingDateForDirectory(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(date);
  const get = (type) => Number(parts.find((part) => part.type === type)?.value || 0);
  const year = get("year") || date.getFullYear();
  const month = get("month") || date.getMonth() + 1;
  const day = get("day") || date.getDate();
  return `${year}-${month}-${day}`;
}

function sanitizeWindowsDirectoryName(value, fallback = "folder") {
  return String(value || fallback)
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, "-")
    .replace(/\s+/g, " ")
    .replace(/[ .]+$/g, "")
    .trim()
    .slice(0, 120) || fallback;
}

function createUniqueChildDirectorySync(parentDirectory, baseName) {
  let index = 0;
  while (index < 1000) {
    const suffix = index === 0 ? "" : `-${index}`;
    const candidate = path.join(parentDirectory, `${baseName}${suffix}`);
    try {
      mkdirSync(candidate);
      return candidate;
    } catch (error) {
      if (error?.code !== "EEXIST") {
        throw error;
      }
      index += 1;
    }
  }

  const error = new Error(`无法创建唯一的新龙泰 Preview PDF 保存子目录：${parentDirectory}`);
  error.statusCode = 500;
  throw error;
}

function resolveShipmentScanAction(runContext) {
  return normalizeShipmentScanAction(runContext?.shipmentScanAction);
}

async function openShipmentScan(credentials, runId, options = {}) {
  return runShippingWorkflow(credentials, {
    runId,
    poRows: [],
    inputFileName: "",
    fillPoNumbers: false,
    headless: options?.headless,
    targetPage: "shipment-scan",
  });
}

async function openInfornexusHome(credentials, runId, options = {}) {
  return runShippingWorkflow(credentials, {
    runId,
    poRows: [],
    inputFileName: "",
    fillPoNumbers: false,
    headless: options?.headless,
    targetPage: "home",
  });
}

async function runShipping2BulkFile(credentials, bulkType, inputFileName, runId, options = {}) {
  return runShippingWorkflow(credentials, {
    runId,
    poRows: [],
    inputFileName,
    fillPoNumbers: false,
    headless: options?.headless,
    targetPage: "event-management",
    shipping2BulkType: bulkType,
    releasedBulkRows: Array.isArray(options?.releasedBulkRows)
      ? options.releasedBulkRows
      : [],
    unreleasedBulkRows: Array.isArray(options?.unreleasedBulkRows)
      ? options.unreleasedBulkRows
      : [],
  });
}

async function runShippingFile(credentials, poRows, inputFileName, runId, options = {}) {
  return runShippingWorkflow(credentials, {
    runId,
    automationId: options?.automationId,
    backendRunId: options?.backendRunId,
    batchId: options?.batchId,
    attemptId: options?.attemptId,
    resumeMode: options?.resumeMode,
    checkpoint: options?.checkpoint,
    poRows,
    inputFileName,
    fillPoNumbers: true,
    headless: options?.headless,
    targetPage: "shipment-scan",
    shipmentScanAction: options?.shipmentScanAction,
    fillOriginDeclaration: Boolean(options?.fillOriginDeclaration),
    downloadPreviewPdf: Boolean(options?.downloadPreviewPdf),
    previewPdfDownloadRootDirectory: options?.previewPdfDownloadRootDirectory,
    previewPdfDownloadDirectory: options?.previewPdfDownloadDirectory,
    captureRequestContract: options?.captureRequestContract,
  });
}

async function runInfornexusAutoAddFile(credentials, idRows, inputFileName, runId, options = {}) {
  return runInfornexusAutoAddWorkflow(credentials, {
    runId,
    idRows,
    inputFileName,
    headless: options?.headless,
  });
}

async function runInfornexusAutoAddWorkflow(credentials, runContext) {
  const engine = chromium;
  const launchOptions = {
    slowMo: infornexusAutoAddBrowserConfig.slowMo,
    ...infornexusAutoAddBrowserConfig.launchOptions,
    headless: resolveRunHeadless(runContext),
  };
  const browserLaunchOptions = buildInfornexusAutoAddBrowserLaunchOptions(launchOptions);

  let browser = null;
  let context = null;
  let page = null;
  let lifecycle = null;
  let latestScreenshotPath = "";
  let browserRetainedAfterCompletion = false;
  const startedAt = new Date().toISOString();
  const idRows = Array.isArray(runContext?.idRows) ? runContext.idRows : [];
  const runId = String(runContext?.runId || createRunId("infornexus-auto-add"));
  const idResults = [];
  let removeOnInitialEntry = null;
  const showRunBadge = async (message, details = {}) => showAutomationBadge(page, {
    title: "Infor Nexus Auto Add 自动化",
    message,
    details: {
      phase: "auto-add",
      inputFileName: runContext?.inputFileName || "",
      totalCount: idRows.length,
      ...details,
    },
  });

  try {
    browser = await engine.launch(browserLaunchOptions);
    context = await browser.newContext({
      viewport: null,
    });
    page = await context.newPage();
    const autoAddDownloadSetup = await configureInfornexusAutoAddNativeDownloads(context, page, { log });
    log("Configured native Chrome downloads for Infornexus auto-add.", {
      downloadDirectory: autoAddDownloadSetup.downloadDirectory,
      mode: autoAddDownloadSetup.mode,
    });
    lifecycle = trackBrowserLifecycle(page, context, browser);
    page.setDefaultTimeout(config.navigationTimeoutMs);
    page.setDefaultNavigationTimeout(config.navigationTimeoutMs);

    await showRunBadge("正在打开 Infor Nexus 登录页", {
      phase: "open-login",
    });
    await page.goto(config.loginUrl, {
      waitUntil: "domcontentloaded",
      timeout: config.navigationTimeoutMs,
    });
    await showRunBadge("正在确认 Infor Nexus 登录状态", {
      phase: "login",
    });

    await ensureLoggedIn(page, credentials);
    await showRunBadge("登录完成，正在打开 Auto Add 查询页", {
      phase: "open-search",
    });
    await page.waitForTimeout(config.postLoginWaitMs);
    let autoAddSearchUrl = await openInfornexusAutoAddSearchPage(page, {
      loginUrl: config.loginUrl,
      searchUrl: config.autoAddSearchUrl,
      navigationTimeoutMs: config.navigationTimeoutMs,
      postLoginWaitMs: config.postLoginWaitMs,
    });
    await showRunBadge("Auto Add 查询页已打开", {
      phase: "search-ready",
    });
    log("Opened Infornexus auto-add search page.", {
      autoAddSearchUrl,
      finalUrl: safePageUrl(page),
    });
    await waitForInfornexusAutoAddSearchReady(page);
    removeOnInitialEntry = await tryClickInfornexusAutoAddRemoveOnInitialEntry(page, runContext?.inputFileName || "");
    if (removeOnInitialEntry?.clicked) {
      await showRunBadge("Remove 完成，正在重新打开 Auto Add 查询页", {
        phase: "open-search",
      });
      autoAddSearchUrl = await openInfornexusAutoAddSearchPage(page, {
        loginUrl: config.loginUrl,
        searchUrl: config.autoAddSearchUrl,
        navigationTimeoutMs: config.navigationTimeoutMs,
        postLoginWaitMs: config.postLoginWaitMs,
      });
      await waitForInfornexusAutoAddSearchReady(page);
      log("Reopened Infornexus auto-add search page after initial Remove.", {
        autoAddSearchUrl,
        finalUrl: safePageUrl(page),
      });
    }

    for (let index = 0; index < idRows.length; index += 1) {
      const idRow = idRows[index];
      const id = String(idRow?.id || "").trim();
      try {
        await showRunBadge(`正在处理 ID ${id}`, {
          phase: "process-id",
          currentCount: index + 1,
          totalCount: idRows.length,
          id,
        });
        const itemResult = await processInfornexusAutoAddId(page, id);
        idResults.push({
          ...idRow,
          ok: true,
          ...itemResult,
        });
        await showRunBadge(`ID ${id} 已处理`, {
          phase: "process-id",
          currentCount: index + 1,
          totalCount: idRows.length,
          id,
        });
      } catch (error) {
        const normalizedError = normalizeRunError(
          error,
          page,
          lifecycle,
          `ID ${id}: browser page became unavailable during Infornexus auto add.`,
        );
        idResults.push({
          ...idRow,
          ok: false,
          error: normalizedError.message,
        });
        log("Infornexus auto-add ID failed; recorded and continuing.", {
          id,
          rowIndex: Number(idRow?.rowIndex || 0),
          error: normalizedError.message,
        });
        await showRunBadge(`ID ${id} 处理失败，已记录`, {
          phase: "failed",
          currentCount: index + 1,
          totalCount: idRows.length,
          id,
        });
        if (hasPageLifecycleEnded(page, lifecycle) || isClosedTargetError(error)) {
          throw normalizedError;
        }
      }
    }

    if (hasPageLifecycleEnded(page, lifecycle)) {
      throw normalizeRunError(
        new Error("Browser page became unavailable before capturing the final state."),
        page,
        lifecycle,
        "Browser page became unavailable before capturing the final state.",
      );
    }

    latestScreenshotPath = path.join(artifactsDir, `infornexus-auto-add-${runId}-success-${Date.now()}.png`);
    await showRunBadge("Auto Add 自动化已完成", {
      phase: "complete",
      completedCount: idResults.filter((item) => item.ok).length,
      totalCount: idRows.length,
    });
    await page.screenshot({ path: latestScreenshotPath, fullPage: true });

    const failedIdCount = idResults.filter((item) => !item.ok).length;
    const completedIdCount = idResults.filter((item) => item.ok).length;
    const result = {
      runId,
      ok: failedIdCount === 0,
      loginSuccess: true,
      inputMode: "infornexus-auto-add",
      inputFileName: runContext?.inputFileName || "",
      totalIdCount: idRows.length,
      completedIdCount,
      failedIdCount,
      idResults,
      removeOnInitialEntry,
      message: `Infornexus auto add processed ${completedIdCount}/${idRows.length} IDs.`,
      browserRetained: false,
      generatedAt: new Date().toISOString(),
      finalUrl: safePageUrl(page),
      title: await safePageTitle(page),
      artifacts: {
        latestScreenshotPath,
        lifecycleEvents: lifecycle?.events || [],
      },
    };

    if (config.keepBrowserOpenOnSuccessMs > 0) {
      await page.waitForTimeout(config.keepBrowserOpenOnSuccessMs).catch(() => {});
    }

    if (!resolveRunHeadless(runContext) && page && !page.isClosed?.()) {
      await showRunBadge("Auto Add 自动化已完成，浏览器已保留", {
        phase: "browser-retained",
        completedCount: completedIdCount,
        totalCount: idRows.length,
      }).catch(() => {});
      await retainAutoAddBrowserSession({
        browser,
        context,
        finalUrl: result.finalUrl,
        inputFileName: result.inputFileName,
        page,
        runId,
        startedAt,
        title: result.title,
      });
      browserRetainedAfterCompletion = true;
      result.browserRetained = true;
      result.message = `${result.message} Browser is retained for review.`;
      browser = null;
      context = null;
    }

    return result;
  } catch (error) {
    const normalizedError = normalizeRunError(
      error,
      page,
      lifecycle,
      "Infornexus auto-add browser session became unavailable.",
    );
    let failureMessage = normalizedError.message;
    if (page && !page.isClosed()) {
      await showRunBadge("Auto Add 自动化失败，已保留错误信息", {
        phase: "failed",
      });
      latestScreenshotPath = path.join(artifactsDir, `infornexus-auto-add-${runId}-error-${Date.now()}.png`);
      await page.screenshot({ path: latestScreenshotPath, fullPage: true }).catch(() => {});
      if (latestScreenshotPath) {
        failureMessage = `${failureMessage} Screenshot: ${latestScreenshotPath}`;
      }
    }

    const result = {
      runId,
      ok: false,
      loginSuccess: false,
      inputMode: "infornexus-auto-add",
      inputFileName: runContext?.inputFileName || "",
      totalIdCount: idRows.length,
      completedIdCount: idResults.filter((item) => item.ok).length,
      failedIdCount: Math.max(
        idRows.length - idResults.filter((item) => item.ok).length,
        idResults.filter((item) => !item.ok).length,
      ),
      idResults,
      removeOnInitialEntry,
      message: failureMessage || "Infornexus auto add failed.",
      generatedAt: new Date().toISOString(),
      finalUrl: safePageUrl(page),
      title: await safePageTitle(page),
      artifacts: {
        latestScreenshotPath,
        lifecycleEvents: lifecycle?.events || [],
      },
    };

    if (page && config.keepBrowserOpenOnErrorMs > 0) {
      await page.waitForTimeout(config.keepBrowserOpenOnErrorMs).catch(() => {});
    }

    return result;
  } finally {
    if (!browserRetainedAfterCompletion) {
      await context?.close().catch(() => {});
      await browser?.close().catch(() => {});
    }
    log("Infornexus auto-add run finished.", {
      startedAt,
      browserRetained: browserRetainedAfterCompletion,
      screenshot: latestScreenshotPath,
    });
  }
}

async function runShippingWorkflow(credentials, runContext) {
  const engine = browserEngines[config.browser] || chromium;
  const launchOptions = {
    slowMo: config.slowMo,
    ...config.launchOptions,
    headless: resolveRunHeadless(runContext),
  };
  const browserLaunchOptions = buildVisibleBrowserLaunchOptions(launchOptions, config.browser);

  let browser = null;
  let context = null;
  let page = null;
  let lifecycle = null;
  let requestContractRecorder = null;
  let latestScreenshotPath = "";
  const startedAt = new Date().toISOString();
  const poRows = Array.isArray(runContext?.poRows) ? runContext.poRows : [];
  const shouldFillPoNumbers = Boolean(runContext?.fillPoNumbers);
  const shipmentScanAction = resolveShipmentScanAction(runContext);
  const runId = String(runContext?.runId || createRunId("adhoc"));
  const targetPage = ["home", "event-management"].includes(runContext?.targetPage)
    ? runContext.targetPage
    : "shipment-scan";
  const shipping2BulkType = ["unreleased", "released"].includes(runContext?.shipping2BulkType)
    ? runContext.shipping2BulkType
    : "";
  const shipping2BulkLabel = shipping2BulkType === "unreleased"
    ? "Unreleased Bulk"
    : shipping2BulkType === "released"
      ? "Released Bulk"
      : "";
  const isShipping2BulkRun = Boolean(shipping2BulkType);
  const releasedBulkRows = shipping2BulkType === "released" && Array.isArray(runContext?.releasedBulkRows)
    ? runContext.releasedBulkRows
    : [];
  const unreleasedBulkRows = shipping2BulkType === "unreleased" && Array.isArray(runContext?.unreleasedBulkRows)
    ? runContext.unreleasedBulkRows
    : [];
  const shipping2BulkRows = shipping2BulkType === "released"
    ? releasedBulkRows
    : shipping2BulkType === "unreleased"
      ? unreleasedBulkRows
      : [];
  const shouldOpenShipmentScan = targetPage === "shipment-scan";
  const shouldOpenEventManagement = targetPage === "event-management" || isShipping2BulkRun;
  const artifactPrefix = isShipping2BulkRun
    ? `shipping2-${shipping2BulkType}-bulk`
    : shouldOpenShipmentScan
      ? "shipment-scan"
      : "infornexus-home";
  const fillOriginDeclaration = Boolean(runContext?.fillOriginDeclaration);
  const downloadPreviewPdf = Boolean(runContext?.downloadPreviewPdf);
  const previewPdfDownloadRootDirectory = String(runContext?.previewPdfDownloadRootDirectory || "").trim();
  const previewPdfDownloadDirectory = String(runContext?.previewPdfDownloadDirectory || "").trim();
  const createShipmentBatches = collectCreateShipmentBatches(poRows);
  createShipmentBatches.forEach((batch) => {
    batch.fillOriginDeclaration = fillOriginDeclaration;
    batch.downloadPreviewPdf = downloadPreviewPdf;
    batch.previewPdfDownloadDirectory = previewPdfDownloadDirectory;
    batch.preferDirectPreviewPdfRequest = Boolean(downloadPreviewPdf);
  });
  const createShipmentEquipmentIds = createShipmentBatches.map((batch) => batch.changeEquipmentId);
  const checkpointState = createShippingCheckpointState({
    automationId: runContext?.automationId,
    runId: runContext?.backendRunId || runId,
    batchId: runContext?.batchId,
    attemptId: runContext?.attemptId,
    resumeMode: runContext?.resumeMode,
    checkpointConfig: runContext?.checkpoint,
    poRows,
    equipmentBatches: createShipmentBatches,
    log,
  });
  const poResults = checkpointState.getPreviousPoResults();
  const createShipmentResults = checkpointState.getPreviousEquipmentResults();
  const resumeSkippedItemCount = checkpointState.getResumeSkippedCount();
  let releasedBulkResult = null;
  let unreleasedBulkResult = null;
  const automationBadgeTitle = resolveShippingAutomationBadgeTitle({
    targetPage,
    shipmentScanAction,
    shipping2BulkType,
    shouldFillPoNumbers,
  });
  const showRunBadge = async (message, details = {}) => {
    const badgeDetails = {
      phase: "shipping",
      inputFileName: runContext?.inputFileName || "",
      totalCount: poRows.length || shipping2BulkRows.length,
      selectedAction: isShipping2BulkRun ? shipping2BulkLabel : shouldFillPoNumbers ? shipmentScanAction : "",
      ...details,
    };
    const progress = buildAutomationProgress(message, badgeDetails);
    updateActiveRun(runId, {
      phase: badgeDetails.phase,
      statusMessage: String(message || ""),
      currentCount: Number(badgeDetails.currentCount || 0),
      completedCount: Number(badgeDetails.completedCount || 0),
      failedCount: Number(badgeDetails.failedCount || 0),
      totalCount: Number(badgeDetails.totalCount || 0),
      poNo: String(badgeDetails.poNo || ""),
      changeEquipmentId: String(badgeDetails.changeEquipmentId || ""),
      progress,
    });
    return showAutomationBadge(page, {
      title: automationBadgeTitle,
      message,
      details: badgeDetails,
      progress,
    });
  };

  try {
    if (shouldFillPoNumbers) {
      await checkpointState.initialize(
        resumeSkippedItemCount > 0
          ? `断点已加载，跳过 ${resumeSkippedItemCount} 个已完成业务项。`
          : "Shipping 批次已规划，准备执行。",
      );
    }
    if (shouldOpenShipmentScan && canUseInforNexusExtensionLaunch(config.browser, browserLaunchOptions)) {
      const persistentLaunchOptions = {
        ...browserLaunchOptions,
        args: addInforNexusExtensionArgs(browserLaunchOptions.args),
        ignoreDefaultArgs: mergeIgnoreDefaultArgs(browserLaunchOptions.ignoreDefaultArgs, [
          "--disable-extensions",
        ]),
        viewport: null,
      };
      context = await engine.launchPersistentContext(
        resolveInforNexusBrowserProfileDir(runId),
        persistentLaunchOptions,
      );
      browser = context.browser();
      page = context.pages()[0] || await context.newPage();
      log("Loaded Infor Nexus browser extension for Shipment Scan.", {
        extensionId: INFOR_NEXUS_EXTENSION_ID,
        extensionPath: config.inforNexusExtensionPath,
        nativeHostRegistered: collectInforNexusNativeHostRegistrations().some((item) => item.registered),
      });
    } else {
      browser = await engine.launch(browserLaunchOptions);
      context = await browser.newContext({
        viewport: null,
      });
      page = await context.newPage();
    }
    lifecycle = trackBrowserLifecycle(page, context, browser);
    page.setDefaultTimeout(config.navigationTimeoutMs);
    page.setDefaultNavigationTimeout(config.navigationTimeoutMs);
    requestContractRecorder = createInforNexusRequestContractRecorder({
      artifactsDir,
      enabled: isInforNexusRequestContractCaptureEnabled(runContext?.captureRequestContract),
      log,
      page,
      runId,
      scope: "shipping-click",
    });

    await showRunBadge("正在打开 Infor Nexus 登录页", {
      phase: "open-login",
    });
    await page.goto(config.loginUrl, {
      waitUntil: "domcontentloaded",
      timeout: config.navigationTimeoutMs,
    });
    await showRunBadge("正在确认 Infor Nexus 登录状态", {
      phase: "login",
    });

    await ensureLoggedIn(page, credentials);
    await showRunBadge("登录完成，正在打开业务页面", {
      phase: "logged-in",
    });
    await page.waitForTimeout(config.postLoginWaitMs);
    await dismissBrowserPasswordManagerPrompt(page);

    if (shouldOpenShipmentScan) {
      await showRunBadge("正在打开 Print-Scan-Ship / Shipment Scan", {
        phase: "open-shipment-scan",
      });
      await openPrintScanShipPageWithRetry(page, {
        context: "open Shipment Scan",
        onProgress: showRunBadge,
      });
      await showRunBadge("Shipment Scan 已打开", {
        phase: "shipment-scan-ready",
      });
    } else if (shouldOpenEventManagement) {
      await showRunBadge("正在打开 Event Management", {
        phase: "open-event-management",
      });
      await openEventManagement(page);
      await showRunBadge("Event Management 已打开", {
        phase: "event-management-ready",
      });
      if (isShipping2BulkRun) {
        await showRunBadge(`正在打开 ${shipping2BulkLabel} 工作表`, {
          phase: "open-shipping2-worksheet",
        });
        await openShipping2BulkWorksheet(page, shipping2BulkType);
        await showRunBadge(`${shipping2BulkLabel} 工作表已打开`, {
          phase: "shipping2-worksheet-ready",
        });
        if (shipping2BulkType === "released") {
          releasedBulkResult = await processShipping2ReleasedBulkWorksheet(page, releasedBulkRows);
        } else if (shipping2BulkType === "unreleased") {
          unreleasedBulkResult = await processShipping2UnreleasedBulkWorksheet(page, unreleasedBulkRows);
        }
        await showRunBadge(`${shipping2BulkLabel} 自动化已处理完成`, {
          phase: "shipping2-complete",
          completedCount: Number((shipping2BulkType === "released" ? releasedBulkResult : unreleasedBulkResult)?.updatedRowCount || 0),
          failedCount: Number((shipping2BulkType === "released" ? releasedBulkResult : unreleasedBulkResult)?.failedRowCount || 0),
          totalCount: shipping2BulkRows.length,
        });
      }
    }

    if (shouldFillPoNumbers) {
      const poRowsToRun = checkpointState.getPoRowsToRun();
      for (let index = 0; index < poRowsToRun.length; index += 1) {
        const poRow = poRowsToRun[index];
        const nextPoRow = poRowsToRun[index + 1] || null;
        try {
          await showRunBadge(`正在处理 Shipment Scan PO ${String(poRow?.poNo || "").trim()}`, {
            phase: "shipment-scan-po",
            currentCount: index + 1,
            totalCount: poRows.length,
            poNo: String(poRow?.poNo || "").trim(),
            changeEquipmentId: String(poRow?.changeEquipmentId || "").trim(),
          });
          const shipmentResult = await processShipmentPoRow(page, poRow, shipmentScanAction, {
            onRetry: async ({ nextAttempt, maxAttempts, stage }) => showRunBadge(
              `Shipment Scan PO ${String(poRow?.poNo || "").trim()} 页面无进展，正在重新查询（${nextAttempt}/${maxAttempts}）`,
              {
                phase: "shipment-scan-retry",
                currentCount: index + 1,
                totalCount: poRows.length,
                poNo: String(poRow?.poNo || "").trim(),
                changeEquipmentId: String(poRow?.changeEquipmentId || "").trim(),
                retryAttempt: nextAttempt,
                failedStep: stage,
              },
            ),
          });
          const poResult = {
            ...poRow,
            ok: true,
            changeEquipmentApplyStatus: String(shipmentResult?.status || "applied"),
            shipmentScanAttemptCount: Number(shipmentResult?.attemptCount || 1),
            shipmentScanRecoveryCount: Number(shipmentResult?.recoveryCount || 0),
            cartonRangeCheck: shipmentResult?.cartonRangeCheck || buildCartonRangeCheckForFailure(poRow, ""),
          };
          poResults.push(poResult);
          await checkpointState.recordPoResult(
            poRow,
            poResult,
            `Shipment Scan PO ${String(poRow?.poNo || "").trim()} 已完成。`,
          );
          await showRunBadge(`Shipment Scan PO ${String(poRow?.poNo || "").trim()} 已完成`, {
            phase: "shipment-scan-po",
            currentCount: index + 1,
            totalCount: poRows.length,
            poNo: String(poRow?.poNo || "").trim(),
            changeEquipmentId: String(poRow?.changeEquipmentId || "").trim(),
          });
          if (nextPoRow && !hasPageLifecycleEnded(page, lifecycle)) {
            await prepareForNextShipmentPoIteration(page, poRow.poNo, nextPoRow.poNo, shipmentScanAction);
          }
        } catch (error) {
          if (error?.shippingCheckpointPersistenceFailed) {
            throw error;
          }
          const normalizedError = normalizeRunError(
            error,
            page,
            lifecycle,
            `PO No ${String(poRow?.poNo || "").trim()}: browser page became unavailable during Shipment Scan.`,
          );
          const failureReason = normalizedError.message;
          const businessDataEmpty = isBusinessDataEmptyError(normalizedError);
          const poResult = {
            ...poRow,
            ok: false,
            skipped: businessDataEmpty,
            outcome: businessDataEmpty ? "business-data-empty" : "failed",
            error: failureReason,
            errorCode: normalizedError.code || "",
            failedStep: classifyPoFailureStep(failureReason),
            cartonRangeCheck: buildCartonRangeCheckForFailure(poRow, failureReason),
          };
          poResults.push(poResult);
          await checkpointState.recordPoResult(poRow, poResult, failureReason);
          log(businessDataEmpty
            ? "Shipment PO returned no business data; skipped and continuing."
            : "Shipment PO failed; recorded and continuing.", {
            poNo: String(poRow?.poNo || "").trim(),
            error: failureReason,
            nextPoNo: String(nextPoRow?.poNo || "").trim(),
          });
          await showRunBadge(
            businessDataEmpty
              ? `Shipment Scan PO ${String(poRow?.poNo || "").trim()} 业务数据为空，已跳过并继续下一个 PO`
              : `Shipment Scan PO ${String(poRow?.poNo || "").trim()} 失败，已记录`,
            {
              phase: businessDataEmpty ? "business-empty" : "failed",
              currentCount: index + 1,
              totalCount: poRows.length,
              poNo: String(poRow?.poNo || "").trim(),
              changeEquipmentId: String(poRow?.changeEquipmentId || "").trim(),
              failedStep: classifyPoFailureStep(failureReason),
            },
          );
          if (hasPageLifecycleEnded(page, lifecycle) || isClosedTargetError(error)) {
            throw normalizedError;
          }
          if (nextPoRow) {
            await prepareForNextShipmentPoIteration(page, poRow.poNo, nextPoRow.poNo, shipmentScanAction);
          }
        }
      }

      if (createShipmentBatches.length > 0) {
        log("Prepared Create Shipment batches.", {
          batchCount: createShipmentBatches.length,
          targetPoCount: createShipmentBatches.reduce(
            (sum, batch) => sum + (Array.isArray(batch?.targetPairs) ? batch.targetPairs.length : 0),
            0,
          ),
          successfulPoCount: poResults.filter((item) => item?.ok).length,
          failedPoCount: poResults.filter((item) => !item?.ok && !isBusinessDataEmptyResult(item)).length,
          businessDataEmptyPoCount: countBusinessDataEmptyResults(poResults),
          equipmentIds: createShipmentEquipmentIds,
        });
      } else {
        log("Skipping Create Shipment because workbook rows did not produce any eligible target pairs.", {
          totalPoCount: poRows.length,
          successfulPoCount: poResults.filter((item) => item?.ok).length,
          failedPoCount: poResults.filter((item) => !item?.ok && !isBusinessDataEmptyResult(item)).length,
          businessDataEmptyPoCount: countBusinessDataEmptyResults(poResults),
        });
      }

      const createShipmentBatchesToRun = checkpointState.getEquipmentBatchesToRun();
      for (let batchIndex = 0; batchIndex < createShipmentBatchesToRun.length; batchIndex += 1) {
        const createShipmentBatch = createShipmentBatchesToRun[batchIndex];
        const nextCreateShipmentBatch = createShipmentBatchesToRun[batchIndex + 1] || null;
        const changeEquipmentId = createShipmentBatch.changeEquipmentId;
        try {
          await showRunBadge(`正在 Create Shipment 设备 ${changeEquipmentId}`, {
            phase: "create-shipment",
            currentCount: batchIndex + 1,
            totalCount: createShipmentBatches.length,
            changeEquipmentId,
            poNos: createShipmentBatch.poNos,
          });
          const createShipmentResult = await processCreateShipmentEquipmentId(page, createShipmentBatch, {
            onPreviewPdfProgress: (message, details = {}) => showRunBadge(message, {
              ...details,
              phase: "preview-pdf-download",
              currentCount: batchIndex + 1,
              totalCount: createShipmentBatches.length,
              changeEquipmentId,
              poNos: createShipmentBatch.poNos,
            }),
          });
          const createShipmentOk = createShipmentResult?.ok !== false;
          const createShipmentError = String(createShipmentResult?.error || "").trim();
          const equipmentResult = {
            changeEquipmentId,
            poNos: createShipmentBatch.poNos,
            ok: createShipmentOk,
            error: createShipmentError,
            failedStep: createShipmentResult?.failedStep || "",
            stageResults: createShipmentResult?.stageResults || [],
            originDeclarationFillResult: createShipmentResult?.originDeclarationFillResult || null,
            previewPdfDownloadResult: createShipmentResult?.previewPdfDownloadResult || null,
            shippingApproveResult: createShipmentResult?.shippingApproveResult || null,
          };
          createShipmentResults.push(equipmentResult);
          await checkpointState.recordEquipmentResult(
            createShipmentBatch,
            equipmentResult,
            createShipmentError || `Create Shipment 设备 ${changeEquipmentId} 已处理。`,
          );
          await showRunBadge(
            createShipmentOk
              ? `Create Shipment 设备 ${changeEquipmentId} 已完成`
              : `Create Shipment 设备 ${changeEquipmentId} 后半段未全部完成，已继续执行到 PDF`,
            {
              phase: createShipmentOk ? "create-shipment" : "failed",
              currentCount: batchIndex + 1,
              totalCount: createShipmentBatches.length,
              changeEquipmentId,
              poNos: createShipmentBatch.poNos,
              failedStep: createShipmentResult?.failedStep || "",
            },
          );
        } catch (error) {
          if (error?.shippingCheckpointPersistenceFailed) {
            throw error;
          }
          const normalizedError = normalizeRunError(
            error,
            page,
            lifecycle,
            `Change Equipment ID ${changeEquipmentId}: browser page became unavailable during Create Shipment.`,
          );
          const failureReason = normalizedError.message;
          const businessDataEmpty = isBusinessDataEmptyError(normalizedError);
          const equipmentResult = {
            changeEquipmentId,
            poNos: createShipmentBatch.poNos,
            ok: false,
            skipped: businessDataEmpty,
            outcome: businessDataEmpty ? "business-data-empty" : "failed",
            error: failureReason,
            errorCode: normalizedError.code || "",
            failedStep: classifyPoFailureStep(failureReason),
          };
          createShipmentResults.push(equipmentResult);
          await checkpointState.recordEquipmentResult(
            createShipmentBatch,
            equipmentResult,
            failureReason,
          );
          log(businessDataEmpty
            ? "Create Shipment returned no business data; skipped and continuing."
            : "Create Shipment batch failed.", {
            changeEquipmentId,
            poNos: createShipmentBatch.poNos,
            error: failureReason,
          });
          await showRunBadge(
            businessDataEmpty
              ? `Create Shipment 设备 ${changeEquipmentId} 业务数据为空，已跳过并继续下一个设备`
              : `Create Shipment 设备 ${changeEquipmentId} 失败，已记录`, {
            phase: businessDataEmpty ? "business-empty" : "failed",
            currentCount: batchIndex + 1,
            totalCount: createShipmentBatches.length,
            changeEquipmentId,
            poNos: createShipmentBatch.poNos,
            failedStep: classifyPoFailureStep(failureReason),
          });
          if (hasPageLifecycleEnded(page, lifecycle) || isClosedTargetError(error)) {
            throw normalizedError;
          }
        }

        if (nextCreateShipmentBatch && !hasPageLifecycleEnded(page, lifecycle)) {
          await reopenPrintScanShipForNextCreateShipmentBatch(
            page,
            createShipmentBatch,
            nextCreateShipmentBatch,
          );
        }
      }
    } else if (shouldOpenShipmentScan) {
      await openShipmentScanDialog(page, { shipmentScanAction });
    }

    const releasedBulkBrowserClosedByUser = shipping2BulkType === "released"
      && Boolean(releasedBulkResult?.saveResult?.browserClosedByUser);
    if (hasPageLifecycleEnded(page, lifecycle) && !releasedBulkBrowserClosedByUser) {
      throw normalizeRunError(
        new Error("Browser page became unavailable before capturing the final state."),
        page,
        lifecycle,
        "Browser page became unavailable before capturing the final state.",
      );
    }

    if (!releasedBulkBrowserClosedByUser) {
      latestScreenshotPath = path.join(artifactsDir, `${artifactPrefix}-${runId}-success-${Date.now()}.png`);
    }
    await showRunBadge("Shipping 自动化已完成，正在生成运行结果", {
      phase: "complete",
      completedCount: poResults.filter((item) => item.ok).length,
      failedCount: poResults.filter((item) => !item.ok && !isBusinessDataEmptyResult(item)).length,
      skippedCount: countBusinessDataEmptyResults(poResults),
      totalCount: poRows.length || shipping2BulkRows.length,
    });
    if (!releasedBulkBrowserClosedByUser) {
      await page.screenshot({ path: latestScreenshotPath, fullPage: true });
    }

    const completedPoCount = poResults.filter((item) => item.ok).length;
    const businessDataEmptyPoCount = countBusinessDataEmptyResults(poResults);
    const failedPoCount = poResults.filter((item) => !item.ok && !isBusinessDataEmptyResult(item)).length;
    const failedCreateShipmentCount = createShipmentResults
      .filter((item) => !item.ok && !isBusinessDataEmptyResult(item))
      .length;
    const completedCreateShipmentCount = createShipmentResults.filter((item) => item.ok).length;
    const businessDataEmptyCreateShipmentCount = countBusinessDataEmptyResults(createShipmentResults);
    const cartonRangeSummary = summarizeCartonRangeChecks(poResults);
    const previewPdfDownloads = collectCreateShipmentPreviewPdfDownloads(createShipmentResults);
    const previewPdfDownloadFailures = collectCreateShipmentPreviewPdfFailures(createShipmentResults);
    const previewPdfDownloadSkippedCount = countCreateShipmentPreviewPdfSkipped(createShipmentResults);
    const shipping2BulkResult = shipping2BulkType === "released"
      ? releasedBulkResult
      : shipping2BulkType === "unreleased"
        ? unreleasedBulkResult
        : null;
    const failedShipping2BulkRowCount = Number(shipping2BulkResult?.failedRowCount || 0);
    const completedShipping2BulkRowCount = Number(shipping2BulkResult?.updatedRowCount || 0);
    const shipping2BulkSaveMessage = shipping2BulkType === "unreleased"
      ? formatUnreleasedBulkSaveDecisionMessage(shipping2BulkResult?.saveResult)
      : formatReleasedBulkSaveDecisionMessage(shipping2BulkResult?.saveResult);
    const checkpointBeforeFinal = checkpointState.snapshot("running");
    const pendingCheckpointItemCount = Number(checkpointBeforeFinal.pendingCount || 0);

    const result = {
      runId,
      ok: failedPoCount === 0
        && failedCreateShipmentCount === 0
        && failedShipping2BulkRowCount === 0
        && pendingCheckpointItemCount === 0,
      loginSuccess: true,
      shipmentScanOpened: shouldOpenShipmentScan,
      eventManagementOpened: shouldOpenEventManagement,
      shipping2WorksheetOpened: isShipping2BulkRun,
      homeOpened: !shouldOpenShipmentScan && !shouldOpenEventManagement,
      bulkType: shipping2BulkType,
      inputMode: isShipping2BulkRun ? "shipping2-bulk" : shouldFillPoNumbers ? "local-file" : shouldOpenShipmentScan ? "open-only" : "login-only",
      inputFileName: runContext?.inputFileName || "",
      totalPoCount: poRows.length,
      completedPoCount,
      failedPoCount,
      businessDataEmptyPoCount,
      cartonRangeCheckCount: cartonRangeSummary.checkedCount,
      cartonRangeMatchedCount: cartonRangeSummary.matchedCount,
      cartonRangeMismatchCount: cartonRangeSummary.mismatchCount,
      cartonRangeSkippedCount: cartonRangeSummary.skippedCount,
      originDeclarationFillEnabled: fillOriginDeclaration,
      poResults,
      shipping2BulkFilterApplied: Boolean(shipping2BulkResult?.filterApplied),
      shipping2BulkSaved: Boolean(shipping2BulkResult?.saved),
      shipping2BulkSaveResult: shipping2BulkResult?.saveResult || null,
      shipping2BulkPoCount: shipping2BulkRows.length,
      shipping2BulkUpdatedRowCount: completedShipping2BulkRowCount,
      shipping2BulkFailedRowCount: failedShipping2BulkRowCount,
      shipping2BulkUpdateResults: shipping2BulkResult?.rowResults || [],
      releasedBulkFilterApplied: Boolean(shipping2BulkResult?.filterApplied),
      releasedBulkSaved: Boolean(shipping2BulkResult?.saved),
      releasedBulkSaveResult: shipping2BulkResult?.saveResult || null,
      releasedBulkPoCount: shipping2BulkRows.length,
      releasedBulkUpdatedRowCount: completedShipping2BulkRowCount,
      releasedBulkFailedRowCount: failedShipping2BulkRowCount,
      releasedBulkUpdateResults: shipping2BulkResult?.rowResults || [],
      uniqueChangeEquipmentIdCount: createShipmentEquipmentIds.length,
      completedCreateShipmentCount,
      failedCreateShipmentCount,
      businessDataEmptyCreateShipmentCount,
      previewPdfDownloadEnabled: downloadPreviewPdf,
      previewPdfDownloadRootDirectory,
      previewPdfDownloadDirectory,
      previewPdfDownloadedCount: previewPdfDownloads.length,
      previewPdfDownloadFailedCount: previewPdfDownloadFailures.length,
      previewPdfDownloadSkippedCount,
      previewPdfSavedPaths: previewPdfDownloads.map((item) => item.filePath).filter(Boolean),
      createShipmentResults,
      selectedAction: isShipping2BulkRun ? shipping2BulkLabel : shouldFillPoNumbers ? shipmentScanAction : "",
      batchId: checkpointState.batchId,
      attemptId: checkpointState.attemptId,
      resumeMode: checkpointState.mode,
      resumeSkippedItemCount,
      totalCheckpointItemCount: Number(checkpointBeforeFinal.totalCount || 0),
      pendingCheckpointItemCount,
      message: shouldFillPoNumbers
        ? formatShippingAutomationResultMessage({
          totalPoCount: poRows.length,
          completedPoCount,
          failedPoCount,
          businessDataEmptyPoCount,
          poResults,
          totalCreateShipmentCount: createShipmentEquipmentIds.length,
          completedCreateShipmentCount,
          failedCreateShipmentCount,
          businessDataEmptyCreateShipmentCount,
          createShipmentResults,
        })
        : isShipping2BulkRun
          ? shipping2BulkResult
            ? `${shipping2BulkLabel} 已筛选 ${shipping2BulkRows.length} 个 PO，并更新 ${completedShipping2BulkRowCount}/${shipping2BulkRows.length} 行。${shipping2BulkSaveMessage}`
            : `${shipping2BulkLabel} 页面已成功打开。`
          : shouldOpenShipmentScan
          ? "Infor Nexus Shipment Scan opened successfully."
          : "Infor Nexus logged in successfully.",
      generatedAt: new Date().toISOString(),
      finalUrl: safePageUrl(page),
      title: await safePageTitle(page),
      artifacts: {
        latestScreenshotPath,
        lifecycleEvents: lifecycle?.events || [],
      },
      requestContractCaptureEnabled: Boolean(requestContractRecorder?.enabled),
      requestContractArtifactPath: requestContractRecorder?.artifactPath || "",
    };

    if (shouldFillPoNumbers) {
      result.checkpoint = await checkpointState.finalize(
        result,
        result.ok ? "success" : "partial",
        result.message,
      );
      result.checkpointStatus = result.checkpoint.status;
    }

    if (config.keepBrowserOpenOnSuccessMs > 0) {
      await page.waitForTimeout(config.keepBrowserOpenOnSuccessMs).catch(() => {});
    }

    return result;
  } catch (error) {
    const normalizedError = normalizeRunError(
      error,
      page,
      lifecycle,
      isShipping2BulkRun
        ? `${shipping2BulkLabel} 浏览器会话已中断。`
        : shouldOpenShipmentScan
        ? "Shipment Scan automation browser session became unavailable."
        : "Infor Nexus login browser session became unavailable.",
    );
    const failureMessage = normalizedError.message;
    const businessDataEmptyPoCount = countBusinessDataEmptyResults(poResults);
    const businessDataEmptyCreateShipmentCount = countBusinessDataEmptyResults(createShipmentResults);
    const cartonRangeSummary = summarizeCartonRangeChecks(poResults);
    if (page && !page.isClosed()) {
      await showRunBadge("Shipping 自动化失败，已记录错误信息", {
        phase: normalizedError.code === BUSINESS_DATA_EMPTY_CODE ? "business-empty" : "failed",
      });
      latestScreenshotPath = path.join(artifactsDir, `${artifactPrefix}-${runId}-error-${Date.now()}.png`);
      await page.screenshot({ path: latestScreenshotPath, fullPage: true }).catch(() => {});
    }

    const completedPoCount = poResults.filter((item) => item.ok).length;
    const recordedFailedPoCount = poResults
      .filter((item) => !item.ok && !isBusinessDataEmptyResult(item))
      .length;
    const unprocessedPoCount = Math.max(0, poRows.length - poResults.length);
    const failedPoCount = recordedFailedPoCount + unprocessedPoCount;
    const completedCreateShipmentCount = createShipmentResults.filter((item) => item.ok).length;
    const recordedFailedCreateShipmentCount = createShipmentResults
      .filter((item) => !item.ok && !isBusinessDataEmptyResult(item))
      .length;
    const unprocessedCreateShipmentCount = Math.max(
      0,
      createShipmentEquipmentIds.length - createShipmentResults.length,
    );
    const failedCreateShipmentCount = recordedFailedCreateShipmentCount + unprocessedCreateShipmentCount;
    const previewPdfDownloads = collectCreateShipmentPreviewPdfDownloads(createShipmentResults);
    const previewPdfDownloadFailures = collectCreateShipmentPreviewPdfFailures(createShipmentResults);
    const previewPdfDownloadSkippedCount = countCreateShipmentPreviewPdfSkipped(createShipmentResults);
    const interrupted = hasPageLifecycleEnded(page, lifecycle) || isClosedTargetError(error);
    const checkpointBeforeFinal = checkpointState.snapshot(interrupted ? "interrupted" : "failed");

    const result = {
      runId,
      ok: false,
      loginSuccess: false,
      shipmentScanOpened: false,
      eventManagementOpened: false,
      shipping2WorksheetOpened: false,
      homeOpened: false,
      bulkType: shipping2BulkType,
      inputMode: isShipping2BulkRun ? "shipping2-bulk" : shouldFillPoNumbers ? "local-file" : shouldOpenShipmentScan ? "open-only" : "login-only",
      inputFileName: runContext?.inputFileName || "",
      totalPoCount: poRows.length,
      completedPoCount,
      failedPoCount,
      businessDataEmptyPoCount,
      cartonRangeCheckCount: cartonRangeSummary.checkedCount,
      cartonRangeMatchedCount: cartonRangeSummary.matchedCount,
      cartonRangeMismatchCount: cartonRangeSummary.mismatchCount,
      cartonRangeSkippedCount: cartonRangeSummary.skippedCount,
      originDeclarationFillEnabled: fillOriginDeclaration,
      poResults,
      shipping2BulkFilterApplied: Boolean(
        (shipping2BulkType === "released" ? releasedBulkResult : unreleasedBulkResult)?.filterApplied,
      ),
      shipping2BulkSaved: Boolean(
        (shipping2BulkType === "released" ? releasedBulkResult : unreleasedBulkResult)?.saved,
      ),
      shipping2BulkSaveResult: (shipping2BulkType === "released" ? releasedBulkResult : unreleasedBulkResult)?.saveResult || null,
      shipping2BulkPoCount: shipping2BulkRows.length,
      shipping2BulkUpdatedRowCount: Number(
        (shipping2BulkType === "released" ? releasedBulkResult : unreleasedBulkResult)?.updatedRowCount || 0,
      ),
      shipping2BulkFailedRowCount: (shipping2BulkType === "released" ? releasedBulkResult : unreleasedBulkResult)
        ? Number((shipping2BulkType === "released" ? releasedBulkResult : unreleasedBulkResult).failedRowCount || 0)
        : isShipping2BulkRun
          ? shipping2BulkRows.length
          : 0,
      shipping2BulkUpdateResults: (shipping2BulkType === "released" ? releasedBulkResult : unreleasedBulkResult)?.rowResults || [],
      releasedBulkFilterApplied: Boolean(
        (shipping2BulkType === "released" ? releasedBulkResult : unreleasedBulkResult)?.filterApplied,
      ),
      releasedBulkSaved: Boolean(
        (shipping2BulkType === "released" ? releasedBulkResult : unreleasedBulkResult)?.saved,
      ),
      releasedBulkSaveResult: (shipping2BulkType === "released" ? releasedBulkResult : unreleasedBulkResult)?.saveResult || null,
      releasedBulkPoCount: shipping2BulkRows.length,
      releasedBulkUpdatedRowCount: Number(
        (shipping2BulkType === "released" ? releasedBulkResult : unreleasedBulkResult)?.updatedRowCount || 0,
      ),
      releasedBulkFailedRowCount: (shipping2BulkType === "released" ? releasedBulkResult : unreleasedBulkResult)
        ? Number((shipping2BulkType === "released" ? releasedBulkResult : unreleasedBulkResult).failedRowCount || 0)
        : isShipping2BulkRun
          ? shipping2BulkRows.length
          : 0,
      releasedBulkUpdateResults: (shipping2BulkType === "released" ? releasedBulkResult : unreleasedBulkResult)?.rowResults || [],
      uniqueChangeEquipmentIdCount: createShipmentEquipmentIds.length,
      completedCreateShipmentCount,
      failedCreateShipmentCount,
      businessDataEmptyCreateShipmentCount,
      previewPdfDownloadEnabled: downloadPreviewPdf,
      previewPdfDownloadRootDirectory,
      previewPdfDownloadDirectory,
      previewPdfDownloadedCount: previewPdfDownloads.length,
      previewPdfDownloadFailedCount: previewPdfDownloadFailures.length,
      previewPdfDownloadSkippedCount,
      previewPdfSavedPaths: previewPdfDownloads.map((item) => item.filePath).filter(Boolean),
      createShipmentResults,
      selectedAction: isShipping2BulkRun ? shipping2BulkLabel : shouldFillPoNumbers ? shipmentScanAction : "",
      batchId: checkpointState.batchId,
      attemptId: checkpointState.attemptId,
      resumeMode: checkpointState.mode,
      resumeSkippedItemCount,
      totalCheckpointItemCount: Number(checkpointBeforeFinal.totalCount || 0),
      pendingCheckpointItemCount: Number(checkpointBeforeFinal.pendingCount || 0),
      message: shouldFillPoNumbers
        ? formatShippingAutomationResultMessage({
          totalPoCount: poRows.length,
          completedPoCount,
          failedPoCount,
          businessDataEmptyPoCount,
          poResults,
          totalCreateShipmentCount: createShipmentEquipmentIds.length,
          completedCreateShipmentCount,
          failedCreateShipmentCount,
          createShipmentResults,
          fallbackFailureMessage: failureMessage,
        })
        : failureMessage || (isShipping2BulkRun
          ? `${shipping2BulkLabel} 自动化执行失败。`
          : shouldOpenShipmentScan
            ? "Shipment Scan automation failed."
            : "Infor Nexus login automation failed."),
      generatedAt: new Date().toISOString(),
      finalUrl: safePageUrl(page),
      title: await safePageTitle(page),
      artifacts: {
        latestScreenshotPath,
        lifecycleEvents: lifecycle?.events || [],
      },
      requestContractCaptureEnabled: Boolean(requestContractRecorder?.enabled),
      requestContractArtifactPath: requestContractRecorder?.artifactPath || "",
    };

    if (shouldFillPoNumbers) {
      try {
        result.checkpoint = await checkpointState.finalize(
          result,
          interrupted ? "interrupted" : "failed",
          result.message,
        );
      } catch (checkpointError) {
        result.checkpoint = checkpointBeforeFinal;
        result.checkpointPersistenceError = checkpointError instanceof Error
          ? checkpointError.message
          : String(checkpointError || "Shipping checkpoint persistence failed.");
        log("Shipping final checkpoint persistence failed.", {
          batchId: checkpointState.batchId,
          attemptId: checkpointState.attemptId,
          error: result.checkpointPersistenceError,
        });
      }
      result.checkpointStatus = result.checkpoint.status;
    }

    if (page && config.keepBrowserOpenOnErrorMs > 0) {
      await page.waitForTimeout(config.keepBrowserOpenOnErrorMs).catch(() => {});
    }

    return result;
  } finally {
    await requestContractRecorder?.stop().catch((error) => {
      log("Shipping request contract artifact persist failed.", {
        runId,
        error: error instanceof Error ? error.message : String(error || ""),
      });
    });
    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
    log("Shipping run finished.", {
      startedAt,
      screenshot: latestScreenshotPath,
    });
  }
}

async function ensureLoggedIn(page, credentials) {
  const startedAt = Date.now();
  const applicationsMenu = page.locator("#navmenu__applications").first();
  if (await applicationsMenu.isVisible().catch(() => false)) {
    log("Infor Nexus session already logged in.", {
      elapsedMs: Date.now() - startedAt,
      finalUrl: safePageUrl(page),
    });
    return;
  }

  const usernameField = page.getByPlaceholder("Username");
  const passwordField = page.getByPlaceholder("Password");
  const loginButton = page.getByRole("button", { name: "Log In" });

  const loginVisible = await usernameField
    .waitFor({ state: "visible", timeout: Math.min(config.navigationTimeoutMs, 8000) })
    .then(() => true)
    .catch(() => false);
  if (loginVisible) {
    await usernameField.fill(credentials.username);
    await passwordField.fill(credentials.password);
    await loginButton.click({ force: true, noWaitAfter: true });
    log("Submitted Infor Nexus login.", {
      elapsedMs: Date.now() - startedAt,
      method: "playwright-fill-click",
    });
    await dismissBrowserPasswordManagerPrompt(page);
  }

  await waitForInforNexusLoggedIn(page, Math.min(config.navigationTimeoutMs, 30000));
  await dismissBrowserPasswordManagerPrompt(page);
  log("Infor Nexus logged-in shell ready.", {
    elapsedMs: Date.now() - startedAt,
    finalUrl: safePageUrl(page),
  });
}

async function dismissBrowserPasswordManagerPrompt(page) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await page.keyboard.press("Escape").catch(() => {});
    await page.waitForTimeout(120).catch(() => {});
  }
}

async function waitForInforNexusLoggedIn(page, timeoutMs = config.navigationTimeoutMs) {
  const startedAt = Date.now();
  let lastState = null;

  while (Date.now() - startedAt < timeoutMs) {
    const state = await page.evaluate(() => {
      const href = String(window.location.href || "");
      const pathname = String(window.location.pathname || "");
      const bodyText = String(document.body?.innerText || "");
      const hasLoginForm = Boolean(document.querySelector('input[placeholder="Username"], input[name*="user" i]'));
      return {
        href,
        pathname,
        readyState: document.readyState,
        isTradePage: /\/en\/trade\/?/i.test(pathname) && !/login/i.test(pathname),
        hasApplicationText: /\bAPPLICATIONS\b/i.test(bodyText),
        hasLoginForm,
        hasAccessCodeChallenge: /Access Code/i.test(bodyText)
          && /(e-Identity|without providing an Access Code|required to log in)/i.test(bodyText),
        hasLoginFailure: hasLoginForm
          && /(invalid|incorrect|not recognized|authentication failed|login failed|try again)/i.test(bodyText),
      };
    }).catch(() => null);

    const applicationsVisible = await page.locator("#navmenu__applications")
      .first()
      .isVisible({ timeout: 200 })
      .catch(() => false);
    const navigationAttached = await page.locator("#navmenu__inprogresseventmanagement, #navmenu__inprogressmanifestsprintscanship")
      .first()
      .count()
      .then((count) => count > 0)
      .catch(() => false);

    lastState = {
      ...(state || {}),
      applicationsVisible,
      navigationAttached,
    };

    if (state?.hasAccessCodeChallenge) {
      throw new Error("Infor Nexus 登录需要 Access Code：账号进入 e-Identity 验证流程。请检查 User ID / Password 是否正确，或联系管理员确认账号权限。");
    }

    if (state?.hasLoginFailure) {
      throw new Error("Infor Nexus 登录失败：账号或密码错误，请检查 User ID 和 Password。");
    }

    if (applicationsVisible || navigationAttached || (state?.isTradePage && !state?.hasLoginForm)) {
      return lastState;
    }

    await page.waitForTimeout(250);
  }

  throw new Error(`Infor Nexus 登录后在 ${timeoutMs}ms 内未进入业务主界面。最后状态：${JSON.stringify(lastState || {})}`);
}

function getInfornexusAutoAddResultCheckbox(page) {
  return page
    .locator('.listtablerowodd [type="checkbox"], .listtableroweven [type="checkbox"], [name="searchResults"] [type="checkbox"]')
    .first();
}

function getInfornexusAutoAddButton(page) {
  return page
    .locator('[name="searchResults"] [type="button"], [name="searchResults"] input[type="button"], [name="searchResults"] button')
    .first();
}

async function waitForInfornexusAutoAddSearchReady(page) {
  const searchInput = getInfornexusAutoAddSearchInput(page);
  try {
    await searchInput.waitFor({ state: "visible", timeout: config.navigationTimeoutMs });
    await getInfornexusAutoAddSearchButton(page).waitFor({
      state: "visible",
      timeout: config.navigationTimeoutMs,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const diagnostics = await collectInfornexusAutoAddSearchDiagnostics(page);
    throw new Error(
      `Infornexus auto-add search form was not found after login. ${message} ${formatInfornexusAutoAddSearchDiagnostics(diagnostics)}`,
    );
  }
}

async function processInfornexusAutoAddId(page, id) {
  const normalizedId = String(id || "").trim();
  if (!normalizedId) {
    throw new Error("ID is empty.");
  }

  await waitForInfornexusAutoAddSearchReady(page);
  await fillInfornexusAutoAddSearchInput(page, normalizedId);
  await page.waitForTimeout(AUTO_ADD_CUSTOMER_PO_NUMBER_ENTRY_INTERVAL_MS);

  const searchButton = getInfornexusAutoAddSearchButton(page);
  await Promise.all([
    page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: config.navigationTimeoutMs }).catch(() => null),
    forceClickLocator(searchButton, "Infornexus Search"),
  ]);
  await page.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(350);

  const resultInfo = await waitForInfornexusAutoAddResultCount(page, normalizedId);
  if (resultInfo.matchCount >= 2) {
    log("Infornexus ID already appears added.", {
      id: normalizedId,
      matchCount: resultInfo.matchCount,
    });
    return {
      id: normalizedId,
      status: "already-added",
      matchCount: resultInfo.matchCount,
    };
  }

  const checkbox = getInfornexusAutoAddResultCheckbox(page);
  await checkbox.waitFor({ state: "visible", timeout: config.navigationTimeoutMs });
  await forceClickLocator(checkbox, "Infornexus result checkbox");
  await page.waitForTimeout(100);

  const addButton = getInfornexusAutoAddButton(page);
  await addButton.waitFor({ state: "visible", timeout: config.navigationTimeoutMs });
  await Promise.all([
    page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: config.navigationTimeoutMs }).catch(() => null),
    forceClickLocator(addButton, "Infornexus Add"),
  ]);
  await page.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(350);

  log("Infornexus ID searched and added.", {
    id: normalizedId,
    matchCount: resultInfo.matchCount,
  });
  return {
    id: normalizedId,
    status: "added",
    matchCount: resultInfo.matchCount,
  };
}

async function fillInfornexusAutoAddSearchInput(page, id) {
  const searchInput = getInfornexusAutoAddSearchInput(page);
  await searchInput.evaluate((element, value) => {
    const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value");
    if (descriptor?.set) {
      descriptor.set.call(element, value);
    } else {
      element.value = value;
    }
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }, id);
}

async function waitForInfornexusAutoAddResultCount(page, id, timeoutMs = config.navigationTimeoutMs) {
  const normalizedId = String(id || "").trim();
  const startedAt = Date.now();
  let firstSeenAt = 0;
  let lastMatchCount = 0;

  while (Date.now() - startedAt < timeoutMs) {
    lastMatchCount = await countInfornexusAutoAddResultCells(page, normalizedId);
    if (lastMatchCount > 0) {
      if (!firstSeenAt) {
        firstSeenAt = Date.now();
      }
      if (lastMatchCount >= 2 || Date.now() - firstSeenAt > 2000) {
        return { matchCount: lastMatchCount };
      }
    }
    await page.waitForTimeout(150);
  }

  throw new Error(`ID ${normalizedId}: search result was not found. Last match count: ${lastMatchCount}.`);
}

async function countInfornexusAutoAddResultCells(page, id) {
  return page.locator(".listtablecell").evaluateAll((cells, targetId) => {
    return cells.filter((cell) => String(cell.textContent || "").includes(targetId)).length;
  }, id).catch(() => 0);
}

async function openEventManagement(page) {
  const attempts = [
    {
      label: "applications-menu",
      run: async () => {
        const applications = page.locator("#navmenu__applications").first();
        await applications.waitFor({
          state: "visible",
          timeout: Math.min(config.navigationTimeoutMs, 5000),
        });
        await forceClickLocator(applications, "Applications");
        await page.waitForTimeout(150);

        const eventManagement = page.locator("#navmenu__inprogresseventmanagement").first();
        await eventManagement.waitFor({
          state: "visible",
          timeout: Math.min(config.navigationTimeoutMs, 5000),
        });
        await forceClickLocator(eventManagement, "Event Management");
      },
    },
    {
      label: "dom-id-fallback",
      run: async () => {
        const clicked = await page.evaluate(() => {
          const clickById = (id) => {
            const element = document.getElementById(id);
            if (!(element instanceof HTMLElement)) {
              return false;
            }
            const fireMouse = (type) => {
              element.dispatchEvent(new MouseEvent(type, {
                bubbles: true,
                cancelable: true,
                view: window,
              }));
            };
            ["mouseover", "mouseenter", "mousedown", "mouseup", "click"].forEach(fireMouse);
            element.click?.();
            return true;
          };

          if (!clickById("navmenu__applications")) {
            return false;
          }
          return clickById("navmenu__inprogresseventmanagement");
        });

        if (!clicked) {
          throw new Error("Applications/Event Management navigation items were not clickable by id.");
        }
      },
    },
    {
      label: "direct-url-fallback",
      run: async () => {
        const targetUrl = new URL(
          "/en/trade/InProgressEventManagement?nav=navmenu__inprogresseventmanagement",
          page.url(),
        ).toString();
        await page.goto(targetUrl, {
          waitUntil: "domcontentloaded",
          timeout: Math.min(config.navigationTimeoutMs, 15000),
        });
      },
    },
  ];

  let lastError = null;
  for (const attempt of attempts) {
    try {
      await attempt.run();
      await waitForEventManagementPage(page, Math.min(config.navigationTimeoutMs, 12000));
      await page.waitForTimeout(config.postLoginWaitMs);
      log("Event Management page opened.", {
        method: attempt.label,
        finalUrl: safePageUrl(page),
      });
      return;
    } catch (error) {
      lastError = error;
      log("Event Management open attempt failed.", {
        method: attempt.label,
        error: error instanceof Error ? error.message : String(error),
        currentUrl: safePageUrl(page),
      });
    }
  }

  throw lastError || new Error("Event Management page could not be opened.");
}

async function openShipping2BulkWorksheet(page, bulkType) {
  const worksheetLabel = bulkType === "released" ? "Released Bulk" : "Unreleased Bulk";
  const worksheetLink = page
    .locator('td.listtablecell a[href*="TrackingWorksheet"]')
    .filter({ hasText: exactTextRegex(worksheetLabel) });

  await clickLocator(worksheetLink, worksheetLabel);
  await page.waitForURL(/\/en\/trade\/TrackingWorksheet/, {
    timeout: config.navigationTimeoutMs,
  });
  await page.waitForTimeout(config.postLoginWaitMs);
  log("Shipping 2 worksheet opened.", {
    bulkType,
    worksheetLabel,
  });
}

async function waitForEventManagementPage(page, timeoutMs = config.navigationTimeoutMs) {
  const startedAt = Date.now();
  let lastState = null;

  while (Date.now() - startedAt < timeoutMs) {
    const state = await page.evaluate(() => {
      const href = String(window.location.href || "");
      const pathname = String(window.location.pathname || "");
      const bodyText = String(document.body?.innerText || "");
      return {
        href,
        pathname,
        hasEventManagementUrl: /\/en\/trade\/InProgressEventManagement/i.test(href),
        hasEventManagementText: /\bEvent Management\b/i.test(bodyText),
        hasTrackingWorksheetLink: Boolean(
          document.querySelector('td.listtablecell a[href*="TrackingWorksheet"]'),
        ),
      };
    }).catch(() => null);

    lastState = state;
    if (state?.hasEventManagementUrl || (state?.hasEventManagementText && state?.hasTrackingWorksheetLink)) {
      return state;
    }

    await page.waitForTimeout(200);
  }

  throw new Error(`Event Management page did not finish opening within ${timeoutMs}ms. Last state: ${JSON.stringify(lastState || {})}`);
}

async function waitForShipmentScanDialog(page, timeoutMs = config.navigationTimeoutMs) {
  const dialog = getShipmentScanDialog(page);
  await waitForAny(page, [
    () => page.waitForURL(/#Shipment%20Scan/, { timeout: timeoutMs }),
    () => dialog.waitFor({ state: "visible", timeout: timeoutMs }),
  ]);
  await dialog.waitFor({ state: "visible", timeout: timeoutMs });
}

function getShipmentScanDialog(page) {
  return page
    .locator("div.x-window:visible")
    .filter({
      has: page.locator("span.x-window-header-text", {
        hasText: /^Shipment Scan - Select Filters$/i,
      }),
    })
    .last();
}

function getShipmentScanWorkspaceTitlePattern(shipmentScanAction) {
  return isAssignEquipmentShipmentScanAction(shipmentScanAction)
    ? /^(?:Undo Shipment Scan|Shipment Scan)$/i
    : /^Undo Shipment Scan$/i;
}

function getShipmentScanWorkspace(page, shipmentScanAction = "Remove/Change Equipment ID") {
  return page
    .locator("div.x-panel:visible")
    .filter({
      has: page.locator("span.x-panel-header-text", {
        hasText: getShipmentScanWorkspaceTitlePattern(shipmentScanAction),
      }),
    })
    .first();
}

function getShipmentScanGrid(page, shipmentScanAction = "Remove/Change Equipment ID") {
  return getShipmentScanWorkspace(page, shipmentScanAction)
    .locator("div.x-grid3:visible")
    .first();
}

async function openShipmentScanDialog(page, options = {}) {
  const timeoutMs = Number(options?.timeoutMs) > 0
    ? Number(options.timeoutMs)
    : config.navigationTimeoutMs;
  const shipmentScanAction = normalizeShipmentScanAction(options?.shipmentScanAction);
  await dismissShipmentTransientMessageDialogs(page, {
    context: "before opening Shipment Scan filters",
  });
  const dialog = getShipmentScanDialog(page);
  const alreadyVisible = await dialog.isVisible().catch(() => false);
  if (!alreadyVisible) {
    await clickShipmentScanSideLink(page);
  }

  await waitForShipmentScanDialog(page, timeoutMs);
  const visibleDialog = getShipmentScanDialog(page);
  await waitForShipmentScanDialogControls(visibleDialog, timeoutMs, shipmentScanAction);
  log("Shipment Scan dialog ready.", { shipmentScanAction });
  return visibleDialog;
}

async function clickShipmentScanSideLink(page) {
  const link = page.locator('div.sidepanellinks a[href="#Shipment%20Scan"]').first();
  await link.waitFor({
    state: "visible",
    timeout: Math.min(config.navigationTimeoutMs, 6000),
  });
  await link.scrollIntoViewIfNeeded().catch(() => {});
  await forceClickLocator(link, "Shipment Scan");
  log("Clicked Shipment Scan.");
}

async function prepareForNextShipmentPoIteration(page, currentPoNo, nextPoNo, shipmentScanAction) {
  const normalizedCurrentPoNo = String(currentPoNo || "").trim();
  const normalizedNextPoNo = String(nextPoNo || "").trim();
  if (!normalizedNextPoNo) {
    return;
  }

  let settleResult = await waitForShipmentAutomationQuiet(page, {
    timeoutMs: PREPARE_NEXT_PO_DIALOG_TIMEOUT_MS,
    quietMs: 350,
    label: "next Shipment Scan PO",
    dismissTransientDialogs: true,
  }).catch(() => null);

  if (!settleResult?.ok) {
    await recoverShipmentPoAttempt(page, {
      poNo: normalizedNextPoNo,
      attempt: 0,
      stage: "prepare-next-po",
      shipmentScanAction,
    }).catch(() => {});
    settleResult = await waitForShipmentAutomationQuiet(page, {
      timeoutMs: 1500,
      quietMs: 300,
      label: "next Shipment Scan PO after recovery",
      dismissTransientDialogs: true,
    }).catch(() => settleResult);
  }

  if (settleResult?.ok) {
    await openShipmentScanDialog(page, {
      timeoutMs: 5000,
      shipmentScanAction,
    }).catch((error) => {
      log("Shipment Scan preparation deferred to next iteration.", {
        currentPoNo: normalizedCurrentPoNo,
        nextPoNo: normalizedNextPoNo,
        shipmentScanAction: normalizeShipmentScanAction(shipmentScanAction),
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }

  log("Shipment Scan page prepared for next PO.", {
    currentPoNo: normalizedCurrentPoNo,
    nextPoNo: normalizedNextPoNo,
    shipmentScanAction: normalizeShipmentScanAction(shipmentScanAction),
    ready: Boolean(settleResult?.ok),
    waitedMs: Number(settleResult?.waitedMs || 0),
  });
}

async function waitForShipmentScanDialogControls(
  dialog,
  timeoutMs = config.navigationTimeoutMs,
  shipmentScanAction = "Remove/Change Equipment ID",
) {
  const actionLabel = normalizeShipmentScanAction(shipmentScanAction);
  const actionText = exactTextRegex(actionLabel);
  const poInput = dialog.locator('input[name="poNum"], input[name="poNumbers"]').first();
  const manualTarget = dialog.locator("div.x-form-check-wrap").filter({
    hasText: actionText,
  }).first();
  const actionLabelLocator = manualTarget.locator("label.x-form-cb-label", {
    hasText: actionText,
  }).first();
  const actionRadio = manualTarget.locator('input[type="radio"][name="radioGroup"]').first();
  const okButton = dialog.locator("button.x-btn-text").filter({ hasText: /^OK$/ }).first();

  await poInput.waitFor({ state: "visible", timeout: timeoutMs });
  await manualTarget.waitFor({ state: "attached", timeout: timeoutMs });
  await actionLabelLocator.waitFor({ state: "visible", timeout: timeoutMs });
  await actionRadio.waitFor({ state: "attached", timeout: timeoutMs });
  await okButton.waitFor({ state: "visible", timeout: timeoutMs });
  await dialogPause(dialog, 350);
}

async function isShipmentScanModeSelected(manualTarget, radio) {
  const checked = await radio.isChecked().catch(() => false);
  if (checked) {
    return true;
  }

  return manualTarget.evaluate((wrapper) => {
    const input = wrapper.querySelector('input[type="radio"]');
    const label = wrapper.querySelector("label");
    const wrapperClass = String(wrapper.className || "").toLowerCase();
    const labelClass = String(label?.className || "").toLowerCase();
    const inputClass = String(input?.className || "").toLowerCase();
    return Boolean(
      input?.checked
      || input?.getAttribute("checked") !== null
      || wrapperClass.includes("checked")
      || labelClass.includes("checked")
      || inputClass.includes("checked"),
    );
  }).catch(() => false);
}

async function waitForShipmentScanModeSelected(manualTarget, radio, timeoutMs = 1500) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (await isShipmentScanModeSelected(manualTarget, radio)) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return isShipmentScanModeSelected(manualTarget, radio);
}

async function dialogPause(dialog, timeoutMs) {
  await dialog.evaluate((_, ms) => new Promise((resolve) => setTimeout(resolve, ms)), timeoutMs)
    .catch(() => {});
}

async function cleanupShipmentScanDialog(page) {
  await dismissVisibleMessageDialog(page).catch(() => false);

  const dialog = getShipmentScanDialog(page);
  const dialogVisible = await dialog.isVisible().catch(() => false);
  if (!dialogVisible) {
    return;
  }

  const cancelButton = dialog.locator("button.x-btn-text").filter({ hasText: /^Cancel$/ }).first();
  const cancelVisible = await cancelButton.isVisible().catch(() => false);
  if (cancelVisible) {
    await forceClickLocator(cancelButton, "Shipment Scan Cancel");
    await dialog.waitFor({ state: "hidden", timeout: SHIPMENT_TRANSIENT_DIALOG_WAIT_MS }).catch(() => {});
    return;
  }

  const closeTool = dialog.locator(".x-tool-close").first();
  const closeVisible = await closeTool.isVisible().catch(() => false);
  if (closeVisible) {
    await forceClickLocator(closeTool, "Shipment Scan close tool");
    await dialog.waitFor({ state: "hidden", timeout: SHIPMENT_TRANSIENT_DIALOG_WAIT_MS }).catch(() => {});
  }
}

async function selectShipmentScanAction(dialog, shipmentScanAction = "Remove/Change Equipment ID") {
  const actionLabel = normalizeShipmentScanAction(shipmentScanAction);
  const actionText = exactTextRegex(actionLabel);
  const manualTarget = dialog.locator("div.x-form-check-wrap").filter({
    hasText: actionText,
  }).first();
  await manualTarget.waitFor({ state: "visible", timeout: config.navigationTimeoutMs });

  const radio = manualTarget.locator('input[type="radio"][name="radioGroup"]').first();
  const label = manualTarget.locator("label.x-form-cb-label").first();

  if (await isShipmentScanModeSelected(manualTarget, radio)) {
    log("Selected Shipment Scan action.", { shipmentScanAction: actionLabel });
    return;
  }

  await radio.scrollIntoViewIfNeeded().catch(() => {});
  await dialogPause(dialog, 250);

  await radio.check({ force: true }).catch(() => {});
  if (await waitForShipmentScanModeSelected(manualTarget, radio, 1200)) {
    log("Selected Shipment Scan action.", {
      shipmentScanAction: actionLabel,
      target: "radio.check",
    });
    return;
  }

  const clickTargets = [
    { locator: label, label: "label" },
    { locator: manualTarget, label: "wrapper" },
    { locator: radio, label: "radio" },
  ];

  for (const target of clickTargets) {
    const visible = await target.locator.isVisible().catch(() => false);
    if (!visible) {
      continue;
    }

    await forceClickLocator(target.locator, `Shipment Scan ${target.label}`);
    if (await waitForShipmentScanModeSelected(manualTarget, radio, 1500)) {
      log("Selected Shipment Scan action.", {
        shipmentScanAction: actionLabel,
        target: target.label,
      });
      return;
    }
  }

  const selectedByDom = await manualTarget.evaluate((wrapper) => {
    const input = wrapper.querySelector('input[type="radio"]');
    const labelNode = wrapper.querySelector("label");
    const clickables = [wrapper, labelNode, input].filter(Boolean);
    const fireMouse = (node, type) => {
      node.dispatchEvent(new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        view: window,
      }));
    };

    for (const node of clickables) {
      fireMouse(node, "mouseover");
      fireMouse(node, "mousedown");
      fireMouse(node, "mouseup");
      fireMouse(node, "click");
    }

    if (input) {
      input.checked = true;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      return Boolean(input.checked);
    }

    return false;
  }).catch(() => false);

  if (selectedByDom && await waitForShipmentScanModeSelected(manualTarget, radio, 1500)) {
    log("Selected Shipment Scan action.", {
      shipmentScanAction: actionLabel,
      target: "dom-dispatch",
    });
    return;
  }

  throw new Error(`${actionLabel} radio was not selected.`);
}

async function processShipmentPoRow(page, poRow, shipmentScanAction, options = {}) {
  const normalizedChangeEquipmentId = String(poRow?.changeEquipmentId || "").trim();
  const normalizedPoNo = String(poRow?.poNo || "").trim();
  if (!normalizedChangeEquipmentId) {
    throw new Error(`Change equipment ID is empty for PO No ${normalizedPoNo}.`);
  }

  const maxAttempts = Math.max(1, Number(options?.maxAttempts || SHIPMENT_PO_MAX_ATTEMPTS));
  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let stage = "open-filters";
    try {
      await dismissShipmentTransientMessageDialogs(page, {
        context: `before Shipment Scan PO ${normalizedPoNo}`,
      });
      await confirmShipmentScanFilters(page, normalizedPoNo, shipmentScanAction);
      stage = "wait-grid";
      await waitForShipmentGridRows(page, normalizedPoNo, shipmentScanAction);
      const cartonRangeCheck = await collectShipmentCartonRangeCheck(page, poRow, shipmentScanAction);
      stage = "select-grid";
      await selectShipmentGridRows(page, normalizedPoNo, shipmentScanAction);
      stage = "open-equipment-dialog";
      const dialog = await openChangeEquipmentIdDialog(page, normalizedPoNo, shipmentScanAction);
      stage = "fill-equipment-id";
      await fillChangeEquipmentIdDialog(dialog, normalizedChangeEquipmentId);
      stage = "apply-equipment-id";
      const applyResult = await applyChangeEquipmentIdDialog(page, dialog, normalizedPoNo, {
        fastSuccessNotice: !isAssignEquipmentShipmentScanAction(shipmentScanAction),
      });
      stage = "post-apply";
      await waitForShipmentWorkspaceReadyAfterApply(page, normalizedPoNo, shipmentScanAction);
      log("Completed shipment PO row.", {
        poNo: normalizedPoNo,
        changeEquipmentId: normalizedChangeEquipmentId,
        applyStatus: String(applyResult?.status || "applied"),
        attempt,
      });
      return {
        ...applyResult,
        cartonRangeCheck,
        attemptCount: attempt,
        recoveryCount: attempt - 1,
      };
    } catch (error) {
      lastError = error;
      const canRetry = attempt < maxAttempts
        && isRetryableShipmentPoStage(stage)
        && !isBusinessDataEmptyError(error)
        && !isClosedTargetError(error);
      log("Shipment Scan PO attempt failed.", {
        poNo: normalizedPoNo,
        changeEquipmentId: normalizedChangeEquipmentId,
        attempt,
        maxAttempts,
        stage,
        canRetry,
        error: error instanceof Error ? error.message : String(error),
      });
      if (!canRetry) {
        throw error;
      }

      await Promise.resolve(options?.onRetry?.({
        poNo: normalizedPoNo,
        changeEquipmentId: normalizedChangeEquipmentId,
        attempt,
        nextAttempt: attempt + 1,
        maxAttempts,
        stage,
        error: error instanceof Error ? error.message : String(error),
      })).catch(() => {});
      await recoverShipmentPoAttempt(page, {
        poNo: normalizedPoNo,
        attempt,
        stage,
        shipmentScanAction,
      });
    }
  }

  throw lastError || new Error(`PO No ${normalizedPoNo}: Shipment Scan failed after retry.`);
}

function isRetryableShipmentPoStage(stage) {
  return !["apply-equipment-id", "post-apply"].includes(String(stage || ""));
}

async function recoverShipmentPoAttempt(page, metadata = {}) {
  const poNo = String(metadata?.poNo || "").trim();
  const gatewayInfo = await inspectInforNexusTransientGatewayPage(page);
  if (gatewayInfo) {
    await recoverInforNexusPackByScanPage(page, {
      context: `Shipment Scan PO ${poNo} gateway recovery`,
      forceReload: true,
      gatewayInfo,
    });
  }
  const dismissedMessages = await dismissShipmentTransientMessageDialogs(page, {
    context: `recover Shipment Scan PO ${poNo}`,
    maxDialogs: 3,
  });
  await cleanupShipmentScanDialog(page).catch(() => {});

  let closedDialogCount = 0;
  let processingDialogVisible = false;
  for (let index = 0; index < 3; index += 1) {
    const dialogInfo = await getTopVisibleDialogInfo(page).catch(() => null);
    if (!dialogInfo?.id) {
      break;
    }
    if (/processing/i.test(String(dialogInfo.text || ""))) {
      processingDialogVisible = true;
      break;
    }
    if (dialogInfo.isMessageDialog) {
      const dismissed = await dismissVisibleMessageDialog(page).catch(() => false);
      if (!dismissed) {
        break;
      }
      continue;
    }

    const dialog = page.locator(`[id="${dialogInfo.id}"]`).first();
    const cancelButton = dialog
      .locator("button.x-btn-text")
      .filter({ hasText: /^(?:Cancel|No|Close)$/i })
      .first();
    let closed = false;
    if (await cancelButton.isVisible().catch(() => false)) {
      await forceClickLocator(cancelButton, "Shipment recovery dialog cancel").catch(() => {});
      closed = await dialog.waitFor({
        state: "hidden",
        timeout: SHIPMENT_TRANSIENT_DIALOG_WAIT_MS,
      }).then(() => true).catch(() => false);
    }
    if (!closed) {
      closed = await closeDialogWithCloseTool(dialog, "Shipment recovery").catch(() => false);
    }
    if (!closed) {
      break;
    }
    closedDialogCount += 1;
  }

  if (!processingDialogVisible) {
    await page.keyboard.press("Escape").catch(() => {});
  }
  await waitForShipmentAutomationQuiet(page, {
    timeoutMs: 2500,
    quietMs: 300,
    label: `Shipment Scan PO ${poNo} retry recovery`,
    dismissTransientDialogs: true,
  }).catch(() => null);
  await page.waitForTimeout(300).catch(() => {});
  log("Recalculated Shipment Scan PO state before retry.", {
    poNo,
    attempt: Number(metadata?.attempt || 0),
    stage: String(metadata?.stage || ""),
    shipmentScanAction: normalizeShipmentScanAction(metadata?.shipmentScanAction),
    dismissedMessageCount: dismissedMessages.length,
    closedDialogCount,
    processingDialogVisible,
  });
}

async function collectShipmentCartonRangeCheck(page, poRow, shipmentScanAction) {
  const normalizedPoNo = String(poRow?.poNo || "").trim();
  try {
    const snapshot = await collectShipmentRangeSnapshot(page, normalizedPoNo, shipmentScanAction);
    return buildCartonRangeCheck(poRow, snapshot);
  } catch (error) {
    return buildCartonRangeCheck(poRow, {
      error: error instanceof Error ? error.message : String(error),
      rangeValues: [],
      rowCount: 0,
      matchedPoRowCount: 0,
      rangeColumnFound: false,
    });
  }
}

async function collectShipmentRangeSnapshot(page, poNo, shipmentScanAction = "Remove/Change Equipment ID") {
  const normalizedPoNo = String(poNo || "").trim();
  const allowPlainShipmentScanTitle = isAssignEquipmentShipmentScanAction(shipmentScanAction);
  return page.evaluate(({ targetPo, allowPlainShipmentScanTitle: allowPlainTitle }) => {
    const normalize = (value) => String(value || "").replace(/\s+/g, " ").trim();
    const isShipmentWorkspaceHeader = (value) => {
      const text = normalize(value);
      return /^Undo Shipment Scan$/i.test(text)
        || (allowPlainTitle && /^Shipment Scan$/i.test(text));
    };
    const isVisible = (element) => {
      if (!element) {
        return false;
      }

      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== "none"
        && style.visibility !== "hidden"
        && rect.width > 0
        && rect.height > 0;
    };
    const directRowCells = (rowNode) => Array.from(rowNode.querySelectorAll("td.x-grid3-cell, td"))
      .filter((cell) => {
        const rowAncestor = cell.closest("div.x-grid3-row, tr.x-grid3-row");
        return rowAncestor === rowNode || rowAncestor?.closest("div.x-grid3-row") === rowNode;
      });
    const cellText = (cell) => normalize(
      cell?.querySelector(".x-grid3-cell-inner, .tgv-cell-inner")?.textContent
        || cell?.textContent
        || "",
    );

    const workspace = Array.from(document.querySelectorAll("div.x-panel"))
      .find((element) => isVisible(element)
        && Array.from(element.querySelectorAll("span.x-panel-header-text"))
          .some((header) => isShipmentWorkspaceHeader(header.textContent)));
    if (!workspace) {
      return {
        rowCount: 0,
        matchedPoRowCount: 0,
        rangeColumnFound: false,
        rangeColumnIndex: -1,
        rangeValues: [],
        rows: [],
        noDataVisible: false,
      };
    }

    const grid = Array.from(workspace.querySelectorAll("div.x-grid3"))
      .find((element) => isVisible(element));
    if (!grid) {
      return {
        rowCount: 0,
        matchedPoRowCount: 0,
        rangeColumnFound: false,
        rangeColumnIndex: -1,
        rangeValues: [],
        rows: [],
        noDataVisible: Array.from(workspace.querySelectorAll("div, span, td"))
          .filter((element) => isVisible(element))
          .some((element) => /No data to display/i.test(normalize(element.textContent))),
      };
    }

    const headerCells = Array.from(grid.querySelectorAll(".x-grid3-header td.x-grid3-hd, .x-grid3-header td"))
      .filter((element, index, list) => isVisible(element) && list.indexOf(element) === index);
    const headerEntries = headerCells.map((cell, index) => {
      const headerInner = cell.querySelector("div.x-grid3-hd-inner");
      return {
        index,
        text: normalize(headerInner?.textContent || cell.textContent),
        className: `${cell.className || ""} ${headerInner?.className || ""}`,
      };
    });
    const rangeHeader = headerEntries.find((item) => /^Range$/i.test(item.text))
      || headerEntries.find((item) => /crg-startx|startx/i.test(item.className));
    const poHeader = headerEntries.find((item) => /PO Numbers?/i.test(item.text))
      || headerEntries.find((item) => /poNums|poNumber/i.test(item.className));
    const rangeColumnIndex = Number(rangeHeader?.index ?? -1);
    const poColumnIndex = Number(poHeader?.index ?? -1);

    const rowNodes = Array.from(grid.querySelectorAll("div.x-grid3-row, tr.x-grid3-row"))
      .filter((element, index, list) => isVisible(element) && list.indexOf(element) === index);
    const rows = rowNodes.map((rowNode, index) => {
      const rowCells = directRowCells(rowNode);
      const rangeCell = rowNode.querySelector('td[class*="crg-startX"], td[class*="startX"], td[class*="startx"]')
        || (rangeColumnIndex >= 0 ? rowCells[rangeColumnIndex] : null);
      const poCell = rowNode.querySelector('td[class*="poNums"], td[class*="poNumber"], td[class*="po-number"]')
        || (poColumnIndex >= 0 ? rowCells[poColumnIndex] : null);
      const rowText = normalize(rowNode.innerText || rowNode.textContent);
      const poText = cellText(poCell) || rowText;
      const rangeText = cellText(rangeCell);
      const matchedPo = targetPo ? (poText.includes(targetPo) || rowText.includes(targetPo)) : true;
      return {
        index,
        poText,
        rangeText,
        matchedPo,
        rowText: rowText.slice(0, 240),
      };
    });
    const matchedRows = rows.filter((row) => row.matchedPo);
    const noDataVisible = Array.from(workspace.querySelectorAll("div, span, td"))
      .filter((element) => isVisible(element))
      .some((element) => /No data to display/i.test(normalize(element.textContent)));

    return {
      rowCount: rowNodes.length,
      matchedPoRowCount: matchedRows.length,
      rangeColumnFound: Boolean(rangeHeader) || matchedRows.some((row) => row.rangeText),
      rangeColumnIndex,
      rangeValues: matchedRows.map((row) => row.rangeText).filter(Boolean),
      rows: matchedRows,
      noDataVisible,
    };
  }, {
    targetPo: normalizedPoNo,
    allowPlainShipmentScanTitle,
  });
}

async function confirmShipmentScanFilters(page, poNo, shipmentScanAction) {
  const actionLabel = normalizeShipmentScanAction(shipmentScanAction);
  let lastError = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      await dismissShipmentTransientMessageDialogs(page, {
        context: `before confirming Shipment Scan PO ${String(poNo || "").trim()}`,
      });
      const shipmentDialog = await openShipmentScanDialog(page, {
        timeoutMs: 7000,
        shipmentScanAction: actionLabel,
      });
      await fillShipmentPoNumber(shipmentDialog, poNo);
      await selectShipmentScanAction(shipmentDialog, actionLabel);
      await dialogPause(shipmentDialog, 350);
      await clickShipmentScanOk(shipmentDialog);
      await page.waitForTimeout(250);
      const desktopIssue = await getDesktopUtilityConnectionIssue(page);
      if (desktopIssue?.detected) {
        log("Desktop Utility notice visible after Shipment Scan OK; continuing to inspect business grid.", {
          poNo: String(poNo || "").trim(),
          text: desktopIssue.text,
        });
      }
      log("Confirmed PO No.", {
        poNo: String(poNo || "").trim(),
        shipmentScanAction: actionLabel,
        attempt,
      });
      return;
    } catch (error) {
      lastError = error;
      log("Shipment Scan filter attempt failed.", {
        poNo: String(poNo || "").trim(),
        attempt,
        error: error instanceof Error ? error.message : String(error),
      });
      await cleanupShipmentScanDialog(page);
      await page.waitForTimeout(500);
    }
  }

  throw lastError || new Error(`PO No ${String(poNo || "").trim()}: Shipment Scan filters failed.`);
}

async function fillShipmentPoNumber(dialog, poNo) {
  const normalizedPoNo = String(poNo || "").trim();
  if (!normalizedPoNo) {
    throw new Error("PO No is empty.");
  }

  const poInput = dialog
    .locator('input[name="poNum"], input[name="poNumbers"]')
    .first();
  await poInput.waitFor({ state: "visible", timeout: config.navigationTimeoutMs });
  await fillLocatorAndVerify(poInput, normalizedPoNo, {
    label: `Shipment Scan PO No ${normalizedPoNo}`,
    timeoutMs: config.navigationTimeoutMs,
  });
  await poInput.press("Tab").catch(() => {});
  await dialogPause(dialog, 250);
  log("Entered PO No.", { poNo: normalizedPoNo });
}

async function waitForShipmentGridRows(page, poNo, shipmentScanAction = "Remove/Change Equipment ID") {
  const timeoutMs = Math.min(config.navigationTimeoutMs, SHIPMENT_SCAN_GRID_WAIT_MS);
  const startedAt = Date.now();
  let lastDialogError = "";
  let lastState = null;
  let noDataSince = 0;
  let emptyGridSince = 0;
  let staleNonMatchingSince = 0;
  let lastNonMatchingSignature = "";
  let stableMatchCount = 0;
  let lastSignature = "";
  let filterDialogVisibleSince = 0;
  let filterDialogResubmitCount = 0;

  while (Date.now() - startedAt < timeoutMs) {
    const gatewayInfo = await inspectInforNexusTransientGatewayPage(page);
    if (gatewayInfo) {
      throw buildInforNexusGatewayPageError(`Shipment Scan PO ${poNo}`, gatewayInfo);
    }
    const dismissedDialogs = await dismissShipmentTransientMessageDialogs(page, {
      context: `waiting for Shipment Scan PO ${poNo} rows`,
      maxDialogs: 2,
    });
    const blockingDialog = dismissedDialogs.find((item) => item.errorText);
    if (blockingDialog?.errorText) {
      throw new Error(`PO No ${poNo}: ${blockingDialog.errorText}`);
    }
    if (dismissedDialogs.length > 0) {
      noDataSince = 0;
      emptyGridSince = 0;
      staleNonMatchingSince = 0;
    }

    lastDialogError = (await getVisibleDialogErrorText(page)) || lastDialogError;
    if (lastDialogError) {
      await dismissVisibleMessageDialog(page).catch(() => false);
      throw new Error(`PO No ${poNo}: ${lastDialogError}`);
    }

    const filterDialog = getShipmentScanDialog(page);
    if (await filterDialog.isVisible().catch(() => false)) {
      filterDialogVisibleSince = filterDialogVisibleSince || Date.now();
      if (Date.now() - filterDialogVisibleSince >= 500 && filterDialogResubmitCount < 2) {
        filterDialogResubmitCount += 1;
        log("Shipment Scan filter dialog remained open; resubmitting current PO.", {
          poNo,
          filterDialogResubmitCount,
        });
        await clickShipmentScanOk(filterDialog, { timeoutMs: 3500 });
        noDataSince = 0;
        emptyGridSince = 0;
        await page.waitForTimeout(250);
        continue;
      }
    } else {
      filterDialogVisibleSince = 0;
    }

    const quietState = await getShipmentAutomationQuietState(page);
    if (quietState.processingVisible) {
      noDataSince = 0;
      emptyGridSince = 0;
      staleNonMatchingSince = 0;
      await page.waitForTimeout(200);
      continue;
    }

    const state = await getShipmentGridState(page, poNo, shipmentScanAction);
    lastState = state;

    if (state.rowCount > 0 && state.matchedPoRowCount > 0) {
      stableMatchCount = state.rowSignature === lastSignature ? stableMatchCount + 1 : 1;
      lastSignature = state.rowSignature;
      if (stableMatchCount >= 2) {
        log("Shipment grid rows loaded.", {
          poNo,
          rowCount: state.rowCount,
          matchedPoRowCount: state.matchedPoRowCount,
          packagesSelectedCount: state.packagesSelectedCount,
        });
        return;
      }
    } else {
      stableMatchCount = 0;
      lastSignature = state.rowSignature;
    }

    if (state.rowCount === 0) {
      noDataSince = noDataSince || Date.now();
      const noDataThresholdMs = state.noDataVisible ? 900 : 2800;
      if (Date.now() - noDataSince >= noDataThresholdMs) {
        log("Shipment grid returned no rows; skipping PO.", {
          poNo,
          noDataVisible: state.noDataVisible,
          waitedMs: Date.now() - startedAt,
        });
        throw buildShipmentBusinessDataEmptyError(
          poNo,
          state,
          "no shipment rows were loaded after clicking OK",
        );
      }
    } else {
      noDataSince = 0;
    }

    if (state.rowCount === 0 && !state.noDataVisible) {
      emptyGridSince = emptyGridSince || Date.now();
      if (Date.now() - emptyGridSince >= 2800) {
        log("Shipment grid stayed empty; skipping PO.", {
          poNo,
          waitedMs: Date.now() - startedAt,
        });
        throw buildShipmentBusinessDataEmptyError(
          poNo,
          state,
          "shipment grid stayed empty after clicking OK",
        );
      }
    } else {
      emptyGridSince = 0;
    }

    if (state.rowCount > 0 && state.matchedPoRowCount === 0) {
      const currentSignature = state.rowSignature || `rows:${state.rowCount}`;
      staleNonMatchingSince = currentSignature === lastNonMatchingSignature
        ? (staleNonMatchingSince || Date.now())
        : Date.now();
      lastNonMatchingSignature = currentSignature;
      if (Date.now() - staleNonMatchingSince >= 2200) {
        log("Shipment grid did not switch to the requested PO; skipping PO.", {
          poNo,
          rowCount: state.rowCount,
          waitedMs: Date.now() - startedAt,
          sample: String(state.rowSignature || "").slice(0, 180),
        });
        throw buildShipmentBusinessDataEmptyError(
          poNo,
          state,
          "shipment grid did not switch to rows for this PO",
        );
      }
    } else {
      staleNonMatchingSince = 0;
      lastNonMatchingSignature = "";
    }

    await page.waitForTimeout(250);
  }

  throw buildShipmentBusinessDataEmptyError(
    poNo,
    lastState,
    "timed out waiting for shipment rows",
  );
}

async function waitForShipmentWorkspaceReadyAfterApply(page, poNo, shipmentScanAction = "Remove/Change Equipment ID") {
  const timeoutMs = Math.min(config.navigationTimeoutMs, 3500);
  const startedAt = Date.now();
  let quietSince = 0;

  while (Date.now() - startedAt < timeoutMs) {
    const dismissedDialogs = await dismissShipmentTransientMessageDialogs(page, {
      context: `after applying Shipment Scan PO ${String(poNo || "").trim()}`,
      maxDialogs: 2,
    });
    const blockingDialog = dismissedDialogs.find((item) => item.errorText);
    if (blockingDialog?.errorText) {
      throw new Error(`PO No ${String(poNo || "").trim()}: ${blockingDialog.errorText}`);
    }
    const quietState = await getShipmentAutomationQuietState(page);
    const workspaceVisible = await getShipmentScanWorkspace(page, shipmentScanAction).isVisible().catch(() => false);
    const shipmentScanLinkVisible = await page
      .locator('div.sidepanellinks a[href="#Shipment%20Scan"]')
      .first()
      .isVisible()
      .catch(() => false);

    const quietNow = !quietState.processingVisible
      && !quietState.visibleDialogId
      && !quietState.continueAnywayVisible
      && workspaceVisible
      && shipmentScanLinkVisible;
    quietSince = quietNow
      ? (quietSince || Date.now())
      : 0;

    if (quietSince && Date.now() - quietSince >= 700) {
      log("Shipment workspace ready after Apply.", {
        poNo: String(poNo || "").trim(),
        waitedMs: Date.now() - startedAt,
      });
      return;
    }

    await page.waitForTimeout(150);
  }

  log("Shipment workspace was still settling after Apply; continuing anyway.", {
    poNo: String(poNo || "").trim(),
    waitedMs: Date.now() - startedAt,
  });
}

async function selectShipmentGridRows(page, poNo, shipmentScanAction = "Remove/Change Equipment ID") {
  const timeoutMs = Math.min(config.navigationTimeoutMs, 15000);
  const startedAt = Date.now();
  let lastState = null;
  let stableSelectedCount = 0;
  let lastSignature = "";
  let assignHeaderClickAttempted = false;
  let lastProgressKey = "";
  let lastProgressAt = Date.now();
  const isAssignEquipmentSelection = isAssignEquipmentShipmentScanAction(shipmentScanAction);
  const grid = getShipmentScanGrid(page, shipmentScanAction);

  while (Date.now() - startedAt < timeoutMs) {
    const dismissedDialogs = await dismissShipmentTransientMessageDialogs(page, {
      context: `selecting Shipment Scan PO ${poNo} rows`,
      maxDialogs: 2,
    });
    const blockingDialog = dismissedDialogs.find((item) => item.errorText);
    if (blockingDialog?.errorText) {
      throw new Error(`PO No ${poNo}: ${blockingDialog.errorText}`);
    }
    const selectionState = await getShipmentGridState(page, poNo, shipmentScanAction);
    lastState = selectionState;
    const progressKey = [
      selectionState.rowSignature,
      selectionState.selectedRowCount,
      selectionState.packagesSelectedCount,
      selectionState.pagingTotalCount,
    ].join("|");
    if (progressKey !== lastProgressKey) {
      lastProgressKey = progressKey;
      lastProgressAt = Date.now();
    } else if (Date.now() - lastProgressAt >= 2500) {
      assignHeaderClickAttempted = false;
      lastProgressAt = Date.now();
      await page.keyboard.press("Escape").catch(() => {});
      log("Shipment row selection made no progress; recalculating selection state.", {
        poNo,
        selectedRowCount: selectionState.selectedRowCount,
        packagesSelectedCount: selectionState.packagesSelectedCount,
        pagingTotalCount: selectionState.pagingTotalCount,
      });
    }

    if (selectionState.noDataVisible && selectionState.rowCount === 0) {
      throw buildShipmentBusinessDataEmptyError(
        poNo,
        selectionState,
        "no shipment rows were loaded after clicking OK",
      );
    }

    const allPagesSelectionSatisfied = !isShipmentGridAllPagesSelectionRequired(selectionState)
      || selectionState.packagesSelectedCount >= selectionState.pagingTotalCount;

    if (selectionState.rowCount > 0
      && selectionState.matchedPoRowCount > 0
      && selectionState.selectedRowCount >= selectionState.rowCount
      && selectionState.packagesSelectedCount > 0
      && allPagesSelectionSatisfied) {
      stableSelectedCount = selectionState.rowSignature === lastSignature ? stableSelectedCount + 1 : 1;
      lastSignature = selectionState.rowSignature;
      if (stableSelectedCount >= 2) {
        log("Selected shipment rows with header checker.", {
          poNo,
          rowCount: selectionState.rowCount,
          selectedRowCount: selectionState.selectedRowCount,
          packagesSelectedCount: selectionState.packagesSelectedCount,
          pagingTotalCount: selectionState.pagingTotalCount || 0,
        });
        return;
      }

      await page.waitForTimeout(200);
      continue;
    }

    stableSelectedCount = 0;
    lastSignature = selectionState.rowSignature;

    if (selectionState.rowCount > 0
      && selectionState.matchedPoRowCount > 0
      && selectionState.selectedRowCount >= selectionState.rowCount
      && isShipmentGridAllPagesSelectionRequired(selectionState)) {
      const selectAllResult = await selectShipmentGridAllPagesMenuIfNeeded(page, poNo, shipmentScanAction, selectionState);
      if (selectAllResult.clicked) {
        await page.waitForTimeout(450);
        continue;
      }
    }

    if (isAssignEquipmentSelection
      && selectionState.rowCount > 0
      && selectionState.matchedPoRowCount > 0) {
      if (!assignHeaderClickAttempted) {
        const headerClickResult = await clickAssignEquipmentShipmentGridCheckers(page, poNo, "header");
        assignHeaderClickAttempted = true;
        if (headerClickResult.headerClicked || headerClickResult.modelSelected) {
          log("Selected Assign Equipment ID shipment rows from header step.", {
            poNo,
            ...headerClickResult,
          });
          await selectShipmentGridAllPagesMenuIfNeeded(page, poNo, shipmentScanAction).catch(() => ({
            required: false,
            clicked: false,
          }));
          await page.waitForTimeout(350);
          continue;
        }
      }

      const rowClickResult = await clickAssignEquipmentShipmentGridCheckers(page, poNo, "rows");
      if (rowClickResult.rowClickedCount > 0 || rowClickResult.modelSelected) {
        log("Selected Assign Equipment ID shipment rows from row step.", {
          poNo,
          ...rowClickResult,
        });
        await page.waitForTimeout(350);
        continue;
      }
      if (rowClickResult.gridFound && rowClickResult.matchedRowCount > 0) {
        await page.waitForTimeout(350);
        continue;
      }
    }

    const headerChecker = grid.locator("div.x-grid3-hd-checker").first();
    const headerVisible = await headerChecker.isVisible().catch(() => false);
    if (headerVisible) {
      await headerChecker.click({ force: true }).catch(() => {});
      await selectShipmentGridAllPagesMenuIfNeeded(page, poNo, shipmentScanAction).catch(() => ({
        required: false,
        clicked: false,
      }));
      await page.waitForTimeout(300);
      continue;
    }

    const rowChecker = grid.locator("div.x-grid3-row-checker").first();
    await rowChecker.waitFor({ state: "visible", timeout: 2000 }).catch(() => {});
    const rowVisible = await rowChecker.isVisible().catch(() => false);
    if (rowVisible) {
      await rowChecker.click({ force: true }).catch(() => {});
      await page.waitForTimeout(300);
      continue;
    }

    await page.waitForTimeout(250);
  }

  throw buildShipmentBusinessDataEmptyError(
    poNo,
    lastState,
    "shipment rows were not fully selected",
  );
}

function isShipmentGridAllPagesSelectionRequired(state = {}) {
  const total = Number(state?.pagingTotalCount || 0);
  if (total <= 50) {
    return false;
  }

  const visibleEnd = Number(state?.pagingEndIndex || 0);
  const visibleRows = Number(state?.rowCount || 0);
  return total > Math.max(visibleEnd, visibleRows);
}

async function selectShipmentGridAllPagesMenuIfNeeded(page, poNo, shipmentScanAction = "Remove/Change Equipment ID", currentState = null) {
  const state = currentState || await getShipmentGridState(page, poNo, shipmentScanAction);
  if (!isShipmentGridAllPagesSelectionRequired(state)) {
    return {
      required: false,
      clicked: false,
    };
  }

  const shippingFlow = isAssignEquipmentShipmentScanAction(shipmentScanAction) ? "VENT" : "YUEN TAI+XO";
  let menuItem = await findVisibleShipmentGridSelectAllMenuItem(page, 1000);
  if (!menuItem) {
    const headerChecker = getShipmentScanGrid(page, shipmentScanAction)
      .locator("div.x-grid3-hd-checker")
      .first();
    if (await headerChecker.isVisible().catch(() => false)) {
      await headerChecker.click({ force: true }).catch(() => {});
      menuItem = await findVisibleShipmentGridSelectAllMenuItem(page, SHIPMENT_GRID_SELECT_ALL_MENU_TIMEOUT_MS);
    }
  }

  if (!menuItem) {
    log("Shipment grid Select All menu was required but not visible.", {
      poNo,
      shippingFlow,
      rowCount: state.rowCount || 0,
      pagingEndIndex: state.pagingEndIndex || 0,
      pagingTotalCount: state.pagingTotalCount || 0,
      pagingText: state.pagingText || "",
    });
    return {
      required: true,
      clicked: false,
    };
  }

  await menuItem.click({ timeout: Math.min(config.navigationTimeoutMs, 3000) }).catch(async () => {
    await forceClickLocator(menuItem, "Shipment Scan Select All menu item");
  });
  log("Clicked Shipment Scan Select All menu item for multi-page grid.", {
    poNo,
    shippingFlow,
    rowCount: state.rowCount || 0,
    pagingEndIndex: state.pagingEndIndex || 0,
    pagingTotalCount: state.pagingTotalCount || 0,
    pagingText: state.pagingText || "",
  });
  return {
    required: true,
    clicked: true,
  };
}

async function findVisibleShipmentGridSelectAllMenuItem(page, timeoutMs = SHIPMENT_GRID_SELECT_ALL_MENU_TIMEOUT_MS) {
  const deadline = Date.now() + Math.max(0, Number(timeoutMs || 0));
  const candidates = page.locator("ul.x-menu-list a.x-menu-item, li.x-menu-list-item a.x-menu-item");

  do {
    const candidateCount = await candidates.count().catch(() => 0);
    for (let index = candidateCount - 1; index >= 0; index -= 1) {
      const candidate = candidates.nth(index);
      if (!await candidate.isVisible().catch(() => false)) {
        continue;
      }

      const text = String(await candidate.innerText().catch(() => ""))
        .replace(/\u00a0/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      if (/^Select All$/i.test(text)) {
        return candidate;
      }
    }

    if (Date.now() >= deadline) {
      break;
    }
    await page.waitForTimeout(100);
  } while (Date.now() < deadline);

  return null;
}

async function clickAssignEquipmentShipmentGridCheckers(page, poNo, mode = "header") {
  const normalizedPoNo = String(poNo || "").trim();
  const clickMode = mode === "rows" ? "rows" : "header";
  return page.evaluate(({ targetPo, clickMode: modeValue }) => {
    const normalize = (value) => String(value || "").replace(/\s+/g, " ").trim();
    const isVisible = (element) => {
      if (!element) {
        return false;
      }

      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== "none"
        && style.visibility !== "hidden"
        && rect.width > 0
        && rect.height > 0;
    };
    const isShipmentWorkspaceHeader = (value) => {
      const text = normalize(value);
      return /^Undo Shipment Scan$/i.test(text) || /^Shipment Scan$/i.test(text);
    };
    const dispatchGridClick = (element, options = {}) => {
      if (!element) {
        return false;
      }

      const candidates = [
        element,
        element.closest("td"),
        element.parentElement,
      ].filter(Boolean);
      for (const target of candidates) {
        const rect = target.getBoundingClientRect();
        const eventInit = {
          bubbles: true,
          cancelable: true,
          view: window,
          clientX: Math.round(rect.left + rect.width / 2),
          clientY: Math.round(rect.top + rect.height / 2),
          ctrlKey: Boolean(options.ctrlKey),
          metaKey: Boolean(options.ctrlKey),
          shiftKey: Boolean(options.shiftKey),
        };
        for (const eventType of ["mouseover", "mousemove", "mousedown", "mouseup", "click"]) {
          target.dispatchEvent(new MouseEvent(eventType, eventInit));
        }
        if (typeof target.click === "function") {
          target.click();
        }
      }
      return true;
    };

    const result = {
      workspaceFound: false,
      gridFound: false,
      headerClicked: false,
      modelSelected: false,
      modelSelectedCount: 0,
      matchedRowCount: 0,
      selectedBeforeCount: 0,
      rowClickedCount: 0,
    };
    const workspace = Array.from(document.querySelectorAll("div.x-panel"))
      .find((element) => isVisible(element)
        && Array.from(element.querySelectorAll("span.x-panel-header-text"))
          .some((header) => isShipmentWorkspaceHeader(header.textContent)));
    if (!workspace) {
      return result;
    }
    result.workspaceFound = true;

    const grid = Array.from(workspace.querySelectorAll("div.x-grid3"))
      .find((element) => isVisible(element));
    if (!grid) {
      return result;
    }
    result.gridFound = true;
    const rowNodes = Array.from(grid.querySelectorAll("div.x-grid3-row"))
      .filter((element) => isVisible(element));
    const matchingRowNodes = rowNodes.filter((rowNode) => {
      const rowText = normalize(rowNode.innerText || rowNode.textContent);
      return !targetPo || rowText.includes(targetPo);
    });
    result.matchedRowCount = matchingRowNodes.length;

    const trySelectWithExtModel = () => {
      const ext = window.Ext;
      if (!ext || typeof ext.getCmp !== "function") {
        return false;
      }

      const candidateIds = [];
      let node = grid;
      while (node && node !== document.body) {
        if (node.id) {
          candidateIds.push(node.id);
        }
        node = node.parentElement;
      }
      if (workspace.id) {
        candidateIds.push(workspace.id);
      }

      const rowIndexes = matchingRowNodes
        .map((rowNode) => rowNodes.indexOf(rowNode))
        .filter((index) => index >= 0);
      for (const id of Array.from(new Set(candidateIds))) {
        const component = ext.getCmp(id);
        const selectionModel = component?.getSelectionModel?.();
        if (!selectionModel) {
          continue;
        }

        if (rowIndexes.length > 0 && typeof selectionModel.selectRows === "function") {
          selectionModel.selectRows(rowIndexes, false);
          result.modelSelected = true;
          result.modelSelectedCount = rowIndexes.length;
          return true;
        }
        if (rowIndexes.length > 0 && typeof selectionModel.selectRow === "function") {
          rowIndexes.forEach((index, position) => selectionModel.selectRow(index, position > 0));
          result.modelSelected = true;
          result.modelSelectedCount = rowIndexes.length;
          return true;
        }
        if (!targetPo && typeof selectionModel.selectAll === "function") {
          selectionModel.selectAll();
          result.modelSelected = true;
          result.modelSelectedCount = rowNodes.length;
          return true;
        }
      }

      return false;
    };

    if (modeValue === "header") {
      if (trySelectWithExtModel()) {
        return result;
      }

      const headerChecker = Array.from(grid.querySelectorAll("div.x-grid3-hd-checker"))
        .find((element) => isVisible(element));
      result.headerClicked = dispatchGridClick(headerChecker);
      return result;
    }

    if (trySelectWithExtModel()) {
      return result;
    }
    for (const rowNode of matchingRowNodes) {
      const checker = rowNode.querySelector("div.x-grid3-row-checker");
      const checkerClass = String(checker?.className || "");
      const rowClass = String(rowNode.className || "");
      const selected = isVisible(checker)
        && (checkerClass.includes("x-grid3-row-checker-on") || rowClass.includes("x-grid3-row-selected"));
      if (selected) {
        result.selectedBeforeCount += 1;
        continue;
      }
      if (dispatchGridClick(checker, { ctrlKey: true })) {
        result.rowClickedCount += 1;
      }
    }

    return result;
  }, {
    targetPo: normalizedPoNo,
    clickMode,
  }).catch(() => ({
    workspaceFound: false,
    gridFound: false,
    headerClicked: false,
    modelSelected: false,
    modelSelectedCount: 0,
    matchedRowCount: 0,
    selectedBeforeCount: 0,
    rowClickedCount: 0,
  }));
}

async function openChangeEquipmentIdDialog(page, poNo, shipmentScanAction = "Remove/Change Equipment ID") {
  const toolbarActionLabel = getShipmentScanToolbarActionLabel(shipmentScanAction);
  const dismissedDialogs = await dismissShipmentTransientMessageDialogs(page, {
    context: `before ${toolbarActionLabel} for PO ${poNo}`,
    maxDialogs: 2,
  });
  const blockingDialog = dismissedDialogs.find((item) => item.errorText);
  if (blockingDialog?.errorText) {
    throw new Error(`PO No ${poNo}: ${blockingDialog.errorText}`);
  }
  const selectionState = await getShipmentGridState(page, poNo, shipmentScanAction);
  if (selectionState.rowCount === 0
    || selectionState.matchedPoRowCount === 0
    || selectionState.packagesSelectedCount === 0) {
    throw new Error(`PO No ${poNo}: shipment rows were not ready for ${toolbarActionLabel}. State: ${JSON.stringify(selectionState)}`);
  }

  const button = getShipmentScanWorkspace(page, shipmentScanAction)
    .locator("button.x-btn-text")
    .filter({ hasText: exactTextRegex(toolbarActionLabel) })
    .first();
  await button.waitFor({ state: "visible", timeout: config.navigationTimeoutMs });
  await forceClickLocator(button, toolbarActionLabel);
  log(`Clicked ${toolbarActionLabel}.`, {
    poNo,
    shipmentScanAction: normalizeShipmentScanAction(shipmentScanAction),
  });

  const timeoutMs = Math.min(config.navigationTimeoutMs, 9000);
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    const transientDialogs = await dismissShipmentTransientMessageDialogs(page, {
      context: `opening ${toolbarActionLabel} for PO ${poNo}`,
      maxDialogs: 1,
    });
    const transientError = transientDialogs.find((item) => item.errorText);
    if (transientError?.errorText) {
      throw new Error(`PO No ${poNo}: ${transientError.errorText}`);
    }
    const errorText = await getVisibleDialogErrorText(page);
    if (errorText) {
      await dismissVisibleMessageDialog(page);
      throw new Error(`PO No ${poNo}: ${errorText}`);
    }

    const dialogInfo = await getTopVisibleDialogInfo(page);
    if (dialogInfo?.id && dialogInfo.inputs?.length) {
      const dialog = page.locator(`[id="${dialogInfo.id}"]`).first();
      const textInputVisible = await dialog
        .locator('input[type="text"], textarea')
        .first()
        .isVisible()
        .catch(() => false);
      const applyButtonVisible = await dialog
        .locator("button.x-btn-text")
        .filter({ hasText: /^Apply$/ })
        .first()
        .isVisible()
        .catch(() => false);
      if (!textInputVisible || !applyButtonVisible) {
        await page.waitForTimeout(150);
        continue;
      }
      log(`${toolbarActionLabel} dialog opened.`, {
        poNo,
        dialogId: dialogInfo.id,
      });
      return dialog;
    }

    await page.waitForTimeout(250);
  }

  throw new Error(`PO No ${poNo}: ${toolbarActionLabel} dialog did not appear.`);
}

async function fillChangeEquipmentIdDialog(dialog, changeEquipmentId) {
  const input = dialog.locator('input[type="text"], textarea').first();
  await fillLocatorAndVerify(input, String(changeEquipmentId || "").trim(), {
    label: "Change Equipment ID",
    timeoutMs: config.navigationTimeoutMs,
  });
  log("Entered change equipment ID.", {
    changeEquipmentId: String(changeEquipmentId || "").trim(),
  });
}

async function applyChangeEquipmentIdDialog(page, dialog, poNo, options = {}) {
  const applyButton = dialog.locator("button.x-btn-text").filter({ hasText: /^Apply$/ }).first();
  await applyButton.waitFor({ state: "visible", timeout: config.navigationTimeoutMs });
  await forceClickLocator(applyButton, "Change Equipment ID Apply");

  const timeoutMs = Math.min(config.navigationTimeoutMs, 30000);
  const startedAt = Date.now();
  let sawProcessing = false;
  const fastSuccessNotice = Boolean(options?.fastSuccessNotice);

  while (Date.now() - startedAt < timeoutMs) {
    const acceptedConfirmation = await acceptVisibleContinueAnywayDialog(page, {
      poNo,
      context: "Change Equipment ID Apply",
    });
    if (acceptedConfirmation) {
      await page.waitForTimeout(250);
      continue;
    }

    const transientDialogs = await dismissShipmentTransientMessageDialogs(page, {
      context: `applying equipment ID for PO ${poNo}`,
      maxDialogs: 1,
      onlyNuisance: true,
    });
    const transientError = transientDialogs.find((item) => item.errorText);
    if (transientError?.errorText) {
      throw new Error(`PO No ${poNo}: ${transientError.errorText}`);
    }

    const errorText = await getVisibleDialogErrorText(page);
    if (errorText) {
      if (isRecoverableChangeEquipmentIdConflictText(errorText)) {
        const recoveryResult = await recoverFromRecoverableChangeEquipmentIdError(page, dialog, poNo, errorText);
        return recoveryResult;
      }

      await dismissVisibleMessageDialog(page);
      throw new Error(`PO No ${poNo}: ${errorText}`);
    }

    const successNotice = fastSuccessNotice
      ? await getVisibleEquipmentUpdateSuccessText(page)
      : "";
    if (successNotice) {
      const dialogStillVisible = await dialog.isVisible().catch(() => false);
      if (dialogStillVisible) {
        const hidden = await dialog.waitFor({
          state: "hidden",
          timeout: 500,
        }).then(() => true).catch(() => false);
        if (!hidden) {
          await closeDialogWithCloseTool(dialog, "successful Change Equipment ID").catch(() => false);
        }
      }
      log("Detected successful equipment update notice.", {
        poNo,
        successNotice,
        waitedMs: Date.now() - startedAt,
      });
      return {
        status: "applied",
        successNotice,
      };
    }

    const processingVisible = await hasVisibleWindowText(page, /processing/i);
    sawProcessing = sawProcessing || processingVisible;

    const dialogVisible = await dialog.isVisible().catch(() => false);
    if (!dialogVisible) {
      log("Applied change equipment ID.", {
        poNo,
        sawProcessing,
      });
      return {
        status: "applied",
      };
    }

    await page.waitForTimeout(250);
  }

  throw new Error(`PO No ${poNo}: Change Equipment ID Apply did not finish.`);
}

async function getVisibleEquipmentUpdateSuccessText(page) {
  return page.evaluate(() => {
    const text = String(document.body?.innerText || "").replace(/\r/g, "");
    const match = text.match(/Successfully updated Equipment to reference\s*#?\s*:\s*[^\n]+/i);
    return match ? match[0].replace(/\s+/g, " ").trim().slice(0, 240) : "";
  }).catch(() => "");
}

async function processCreateShipmentEquipmentId(page, createShipmentBatch, options = {}) {
  const normalizedChangeEquipmentId = String(createShipmentBatch?.changeEquipmentId || "").trim();
  const targetPairs = Array.isArray(createShipmentBatch?.targetPairs)
    ? createShipmentBatch.targetPairs
    : [];
  if (!normalizedChangeEquipmentId) {
    throw new Error("Create Shipment change equipment ID is empty.");
  }
  if (targetPairs.length === 0) {
    throw new Error(`Create Shipment ${normalizedChangeEquipmentId}: target PO rows are empty.`);
  }

  const preparationResult = await prepareCreateShipmentSelectionWithRetry(
    page,
    createShipmentBatch,
    { onProgress: options?.onPreviewPdfProgress },
  );
  const selectionSummary = preparationResult.selectionSummary;
  const stageResults = [];
  const runStage = async (stage, operation) => {
    try {
      const value = await operation();
      stageResults.push({ stage, ok: true, error: "" });
      return { ok: true, value, error: "" };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error || `${stage} failed.`);
      stageResults.push({ stage, ok: false, error: message });
      log("Create Shipment post-create stage failed; continuing with later stages.", {
        changeEquipmentId: normalizedChangeEquipmentId,
        poNos: createShipmentBatch.poNos,
        stage,
        error: message,
        url: safePageUrl(page),
      });
      return { ok: false, value: null, error: message, errorObject: error };
    }
  };

  const summaryStage = await runStage("summary-ready", () => (
    submitCreateShipmentWithRetry(page, createShipmentBatch, selectionSummary, {
      onProgress: options?.onPreviewPdfProgress,
    })
  ));
  const fieldTimeoutMs = summaryStage.ok
    ? config.navigationTimeoutMs
    : Math.min(8000, Number(config.navigationTimeoutMs || 8000));
  await runStage("issue-date", () => applyCreateShipmentIssueDate(page, createShipmentBatch, {
    timeoutMs: fieldTimeoutMs,
  }));
  await runStage("invoice-number", () => applyCreateShipmentInvoiceNumber(page, createShipmentBatch, {
    timeoutMs: fieldTimeoutMs,
  }));
  const originDeclarationStage = await runStage("origin-declaration", () => (
    applyCreateShipmentOriginDeclaration(page, createShipmentBatch)
  ));
  let originDeclarationFillResult = originDeclarationStage.value || null;
  await runStage("shipment-date", () => applyCreateShipmentShipmentDate(page, createShipmentBatch, {
    timeoutMs: fieldTimeoutMs,
  }));
  if (summaryStage.ok) {
    const criticalFieldsStage = await runStage("critical-fields-verify", () => (
      verifyAndRepairCreateShipmentCriticalFields(page, createShipmentBatch, {
        timeoutMs: fieldTimeoutMs,
      })
    ));
    if (criticalFieldsStage.ok) {
      originDeclarationFillResult = criticalFieldsStage.value?.originDeclarationFillResult
        || originDeclarationFillResult;
      const repairedStages = new Set([
        "issue-date",
        "invoice-number",
        "origin-declaration",
        "shipment-date",
      ]);
      for (const stageResult of stageResults) {
        if (repairedStages.has(stageResult.stage) && !stageResult.ok) {
          stageResult.recovered = true;
          stageResult.originalError = stageResult.error;
          stageResult.ok = true;
          stageResult.error = "";
        }
      }
    }
  }
  await closeCreateShipmentPreviewPdfModal(page).catch(() => {});
  const previewStage = await runStage("preview-open", async () => {
    await clickCreateShipmentPreviewStep(page, createShipmentBatch, {
      onProgress: options?.onPreviewPdfProgress,
    });
    return true;
  });
  let previewPdfDownloadResult;
  if (previewStage.ok) {
    previewPdfDownloadResult = await downloadCreateShipmentPreviewPdfSafely(page, createShipmentBatch, {
      onProgress: options?.onPreviewPdfProgress,
    });
    if (createShipmentBatch?.downloadPreviewPdf && !previewPdfDownloadResult?.ok) {
      stageResults.push({
        stage: "preview-pdf-download",
        ok: false,
        error: String(previewPdfDownloadResult?.error || "Preview PDF download failed."),
      });
    } else {
      stageResults.push({ stage: "preview-pdf-download", ok: true, error: "" });
    }
  } else {
    previewPdfDownloadResult = {
      enabled: Boolean(createShipmentBatch?.downloadPreviewPdf),
      ok: false,
      reason: "preview-open-failed",
      error: previewStage.error,
      attempts: 0,
      fileName: "",
      filePath: "",
      pdfUrl: "",
      downloadSource: "",
      size: 0,
    };
  }
  let shippingApproveResult = {
    attempted: false,
    clicked: false,
    succeeded: false,
    reason: previewStage.ok ? "not-run" : "preview-open-failed",
    feedbackType: "",
    feedbackTypeLabel: "",
    feedbackMessage: "",
    feedback: null,
  };
  if (previewStage.ok) {
    await closeCreateShipmentPreviewPdfModal(page).catch(() => {});
    const approveStage = await runStage("shipping-approve", async () => {
      const approveResult = await clickCreateShipmentApproveAndReadFeedback(page, createShipmentBatch);
      if (!approveResult.succeeded) {
        const approveError = new Error(
          approveResult.feedbackMessage
            || `Create Shipment ${normalizedChangeEquipmentId}: Shipping Approve did not complete.`,
        );
        approveError.shippingApproveResult = approveResult;
        throw approveError;
      }
      return approveResult;
    });
    shippingApproveResult = approveStage.value
      || approveStage.errorObject?.shippingApproveResult
      || {
        ...shippingApproveResult,
        attempted: true,
        reason: "approve-stage-failed",
        feedbackType: "runtime-error",
        feedbackTypeLabel: formatInforNexusFeedbackType("runtime-error"),
        feedbackMessage: approveStage.error,
      };
  }
  await page.waitForTimeout(config.postLoginWaitMs).catch(() => {});
  const stageFailures = stageResults.filter((item) => !item.ok);
  log("Completed Create Shipment row.", {
    changeEquipmentId: normalizedChangeEquipmentId,
    poNos: createShipmentBatch.poNos,
    issueDate: createShipmentBatch.issueDate || "",
    invoiceNumber: createShipmentBatch.invoiceNumber || "",
    selectedTargetRowCount: selectionSummary.selectedTargetRowCount,
    missingTargetPairCount: selectionSummary.missingTargetPairCount,
    originDeclarationFilled: Boolean(originDeclarationFillResult?.filled),
    originDeclarationPoNo: originDeclarationFillResult?.poNo || "",
    previewPdfDownloaded: Boolean(previewPdfDownloadResult?.ok),
    previewPdfFilePath: previewPdfDownloadResult?.filePath || "",
    shippingApproveClicked: Boolean(shippingApproveResult?.clicked),
    shippingApproveSucceeded: Boolean(shippingApproveResult?.succeeded),
    shippingApproveErrorType: shippingApproveResult?.feedbackType || "",
    shippingApproveErrorMessage: shippingApproveResult?.feedbackMessage || "",
    stageFailureCount: stageFailures.length,
    stageFailures,
  });
  return {
    ok: stageFailures.length === 0,
    error: stageFailures.map((item) => `${item.stage}: ${item.error}`).join("; "),
    failedStep: stageFailures[0]?.stage || "",
    stageResults,
    originDeclarationFillResult,
    previewPdfDownloadResult,
    shippingApproveResult,
  };
}

async function clickCreateShipmentApproveAndReadFeedback(page, createShipmentBatch) {
  const changeEquipmentId = String(createShipmentBatch?.changeEquipmentId || "").trim();
  const approveButton = await resolveVisibleCreateShipmentAction(page, "Approve", CREATE_SHIPMENT_APPROVE_BUTTON_SELECTOR);
  const reopenButton = await resolveVisibleCreateShipmentAction(page, "Reopen", CREATE_SHIPMENT_REOPEN_BUTTON_SELECTOR);

  if (!approveButton && reopenButton) {
    return {
      attempted: false,
      clicked: false,
      succeeded: true,
      reason: "already-approved",
      approveVisible: false,
      reopenVisible: true,
      feedbackType: "",
      feedbackTypeLabel: "",
      feedbackMessage: "",
      feedback: null,
      title: await safePageTitle(page),
      url: safePageUrl(page),
    };
  }

  if (!approveButton) {
    const feedback = await readInforNexusDocumentFeedback(page).catch(() => null);
    const result = {
      attempted: true,
      clicked: false,
      succeeded: false,
      reason: "approve-action-not-visible",
      approveVisible: false,
      reopenVisible: Boolean(reopenButton),
      feedbackType: feedback?.type || "runtime-error",
      feedbackTypeLabel: feedback?.typeLabel || formatInforNexusFeedbackType("runtime-error"),
      feedbackMessage: feedback?.message || `Create Shipment ${changeEquipmentId}: Shipping Approve button is not visible.`,
      feedback,
      title: await safePageTitle(page),
      url: safePageUrl(page),
    };
    const error = new Error(result.feedbackMessage);
    error.shippingApproveResult = result;
    throw error;
  }

  const navigationPromise = page.waitForNavigation({
    waitUntil: "domcontentloaded",
    timeout: Math.min(config.navigationTimeoutMs, CREATE_SHIPMENT_APPROVE_RESULT_WAIT_MS),
  }).catch(() => null);
  try {
    await forceClickLocator(approveButton, `Create Shipment ${changeEquipmentId} Shipping Approve`);
    const signatureAcknowledgement = await acknowledgeCreateShipmentSignatureIfPresent(page, createShipmentBatch);
    await navigationPromise;
    await page.waitForLoadState("domcontentloaded", {
      timeout: Math.min(config.navigationTimeoutMs, CREATE_SHIPMENT_APPROVE_RESULT_WAIT_MS),
    }).catch(() => {});

    const deadline = Date.now() + CREATE_SHIPMENT_APPROVE_RESULT_WAIT_MS;
    let feedback = await readInforNexusDocumentFeedback(page).catch(() => null);
    let approveVisible = Boolean(await resolveVisibleCreateShipmentAction(page, "Approve", CREATE_SHIPMENT_APPROVE_BUTTON_SELECTOR));
    let reopenVisible = Boolean(await resolveVisibleCreateShipmentAction(page, "Reopen", CREATE_SHIPMENT_REOPEN_BUTTON_SELECTOR));
    while (
      Date.now() < deadline
      && !feedback?.message
      && approveVisible
      && !reopenVisible
    ) {
      await page.waitForTimeout(250).catch(() => {});
      feedback = await readInforNexusDocumentFeedback(page).catch(() => feedback);
      approveVisible = Boolean(await resolveVisibleCreateShipmentAction(page, "Approve", CREATE_SHIPMENT_APPROVE_BUTTON_SELECTOR));
      reopenVisible = Boolean(await resolveVisibleCreateShipmentAction(page, "Reopen", CREATE_SHIPMENT_REOPEN_BUTTON_SELECTOR));
    }

    const warningNeedsConfirmation = feedback?.type === "warning" && approveVisible && !reopenVisible;
    const succeeded = !feedback?.hasBlockingError && !warningNeedsConfirmation && (reopenVisible || !approveVisible);
    return {
      attempted: true,
      clicked: true,
      succeeded,
      reason: succeeded ? (reopenVisible ? "reopen-visible" : "approve-action-completed") : "approve-feedback-detected",
      approveVisible,
      reopenVisible,
      feedbackType: feedback?.type || (succeeded ? "" : "runtime-error"),
      feedbackTypeLabel: feedback?.typeLabel || (succeeded ? "" : formatInforNexusFeedbackType("runtime-error")),
      feedbackMessage: feedback?.message || (succeeded
        ? ""
        : `Create Shipment ${changeEquipmentId}: Shipping Approve did not complete; Approve remains visible.`),
      feedback,
      signatureAcknowledgement,
      title: await safePageTitle(page),
      url: safePageUrl(page),
    };
  } catch (error) {
    const feedback = await readInforNexusDocumentFeedback(page).catch(() => null);
    const result = error?.shippingApproveResult || {
      attempted: true,
      clicked: false,
      succeeded: false,
      reason: "approve-click-failed",
      approveVisible: Boolean(await resolveVisibleCreateShipmentAction(page, "Approve", CREATE_SHIPMENT_APPROVE_BUTTON_SELECTOR)),
      reopenVisible: Boolean(await resolveVisibleCreateShipmentAction(page, "Reopen", CREATE_SHIPMENT_REOPEN_BUTTON_SELECTOR)),
      feedbackType: feedback?.type || "runtime-error",
      feedbackTypeLabel: feedback?.typeLabel || formatInforNexusFeedbackType("runtime-error"),
      feedbackMessage: feedback?.message || (error instanceof Error ? error.message : String(error || "Shipping Approve failed.")),
      feedback,
      title: await safePageTitle(page),
      url: safePageUrl(page),
    };
    if (error && typeof error === "object") {
      error.shippingApproveResult = result;
    }
    throw error;
  }
}

async function acknowledgeCreateShipmentSignatureIfPresent(page, createShipmentBatch) {
  const changeEquipmentId = String(createShipmentBatch?.changeEquipmentId || "").trim();
  const deadline = Date.now() + Math.min(
    config.navigationTimeoutMs,
    CREATE_SHIPMENT_SIGNATURE_CONFIRM_WAIT_MS,
  );
  let okButton = null;
  while (Date.now() < deadline && !okButton) {
    okButton = await resolveVisibleCreateShipmentAction(
      page,
      "Ok",
      CREATE_SHIPMENT_SIGNATURE_OK_BUTTON_SELECTOR,
    );
    if (!okButton) {
      await page.waitForTimeout(100).catch(() => {});
    }
  }

  if (!okButton) {
    return {
      present: false,
      clicked: false,
      dismissed: false,
    };
  }

  const confirmationNavigationPromise = page.waitForNavigation({
    waitUntil: "domcontentloaded",
    timeout: Math.min(config.navigationTimeoutMs, CREATE_SHIPMENT_SIGNATURE_CONFIRM_WAIT_MS),
  }).catch(() => null);
  await forceClickLocator(okButton, `Create Shipment ${changeEquipmentId} ACKNOWLEDGE SIGNATURE Ok`);
  await Promise.race([
    confirmationNavigationPromise,
    page.waitForTimeout(1000),
  ]).catch(() => {});

  const dismissed = await okButton.waitFor({
    state: "hidden",
    timeout: Math.min(config.navigationTimeoutMs, CREATE_SHIPMENT_SIGNATURE_CONFIRM_WAIT_MS),
  }).then(() => true).catch(() => false);
  if (!dismissed) {
    const error = new Error(
      `Create Shipment ${changeEquipmentId}: ACKNOWLEDGE SIGNATURE remained visible after clicking Ok.`,
    );
    error.code = "INFORNEXUS_CREATE_SHIPMENT_SIGNATURE_NOT_DISMISSED";
    throw error;
  }

  return {
    present: true,
    clicked: true,
    dismissed: true,
  };
}

async function resolveVisibleCreateShipmentAction(page, actionName, selector) {
  const candidates = [
    page.locator(selector).first(),
    page.getByRole("button", { name: new RegExp(`^${actionName}$`, "i") }).first(),
    page.getByRole("link", { name: new RegExp(`^${actionName}$`, "i") }).first(),
  ];
  for (const candidate of candidates) {
    if (await candidate.isVisible().catch(() => false)) {
      return candidate;
    }
  }
  return null;
}

async function prepareCreateShipmentSelectionWithRetry(page, createShipmentBatch, options = {}) {
  const changeEquipmentId = String(createShipmentBatch?.changeEquipmentId || "").trim();
  let lastError = null;

  for (let attempt = 1; attempt <= CREATE_SHIPMENT_PREPARE_ATTEMPTS; attempt += 1) {
    try {
      const dialog = await openCreateShipmentDialog(page);
      await clearCreateShipmentPoNumber(dialog);
      await fillCreateShipmentBrowseDays(dialog, "601");
      await fillCreateShipmentEquipmentId(dialog, changeEquipmentId);
      await clickDialogOk(dialog, "Create Shipment Filter");
      await page.waitForTimeout(250);
      await waitForCreateShipmentGridRows(page, createShipmentBatch);
      const selectionSummary = await selectCreateShipmentGridRows(page, createShipmentBatch);
      if (!selectionSummary?.selectedTargetRowCount) {
        throw new Error(`Create Shipment ${changeEquipmentId}: no matching rows were selected for the requested PO/equipment pairs.`);
      }
      return {
        selectionSummary,
        attemptCount: attempt,
        recoveryCount: attempt - 1,
      };
    } catch (error) {
      lastError = error;
      const canRetry = attempt < CREATE_SHIPMENT_PREPARE_ATTEMPTS
        && !isBusinessDataEmptyError(error)
        && !isClosedTargetError(error);
      log("Create Shipment query/selection attempt failed.", {
        changeEquipmentId,
        poNos: createShipmentBatch?.poNos || [],
        attempt,
        maxAttempts: CREATE_SHIPMENT_PREPARE_ATTEMPTS,
        canRetry,
        error: error instanceof Error ? error.message : String(error || ""),
        url: safePageUrl(page),
      });
      if (!canRetry) {
        throw error;
      }

      const gatewayInfo = await inspectInforNexusTransientGatewayPage(page);
      await notifyCreateShipmentPreviewPdfProgress(
        options,
        `Create Shipment 设备 ${changeEquipmentId} 查询无响应，正在刷新后重试（${attempt + 1}/${CREATE_SHIPMENT_PREPARE_ATTEMPTS}）`,
        {
          phase: "create-shipment-query-retry",
          changeEquipmentId,
          failedAttempt: attempt,
          nextAttempt: attempt + 1,
          maxAttempts: CREATE_SHIPMENT_PREPARE_ATTEMPTS,
          status: Number(gatewayInfo?.status || 0),
        },
      );
      await recoverInforNexusPackByScanPage(page, {
        context: `Create Shipment ${changeEquipmentId} query retry`,
        forceReload: true,
        gatewayInfo,
      });
    }
  }

  throw lastError || new Error(`Create Shipment ${changeEquipmentId}: query/selection failed after retry.`);
}

async function submitCreateShipmentWithRetry(page, createShipmentBatch, initialSelectionSummary, options = {}) {
  const changeEquipmentId = String(createShipmentBatch?.changeEquipmentId || "").trim();
  let selectionSummary = initialSelectionSummary;
  let lastError = null;
  let refreshBeforeRetry = false;

  for (let attempt = 1; attempt <= CREATE_SHIPMENT_SUBMIT_ATTEMPTS; attempt += 1) {
    if (await isCreateShipmentSummaryReady(page)) {
      createShipmentBatch.summaryPageUrl = safePageUrl(page);
      return {
        attemptCount: Math.max(1, attempt - 1),
        recoveryCount: Math.max(0, attempt - 2),
        recoveredWithoutResubmit: true,
      };
    }

    if (attempt > 1) {
      const workspaceVisible = !refreshBeforeRetry
        && await getCreateShipmentWorkspace(page).isVisible().catch(() => false);
      if (workspaceVisible && !refreshBeforeRetry) {
        selectionSummary = await selectCreateShipmentGridRows(page, createShipmentBatch);
      } else {
        await recoverInforNexusPackByScanPage(page, {
          context: `Create Shipment ${changeEquipmentId} submit retry`,
          forceReload: true,
        });
        const preparationResult = await prepareCreateShipmentSelectionWithRetry(
          page,
          createShipmentBatch,
          options,
        );
        selectionSummary = preparationResult.selectionSummary;
      }
      refreshBeforeRetry = false;
    }

    const previousUrl = safePageUrl(page);
    try {
      await clickCreateShipmentWorkspaceButton(page, createShipmentBatch, selectionSummary);
      await waitForCreateShipmentNextStep(page, createShipmentBatch, previousUrl);
      return {
        attemptCount: attempt,
        recoveryCount: attempt - 1,
        recoveredWithoutResubmit: false,
      };
    } catch (error) {
      lastError = error;
      if (await isCreateShipmentSummaryReady(page)) {
        createShipmentBatch.summaryPageUrl = safePageUrl(page);
        return {
          attemptCount: attempt,
          recoveryCount: attempt - 1,
          recoveredWithoutResubmit: true,
        };
      }

      const currentUrl = safePageUrl(page);
      const gatewayInfo = error?.gatewayInfo || await inspectInforNexusTransientGatewayPage(page);
      const errorText = String(error?.message || error || "");
      const summaryTimeout = /Summary page did not finish loading/i.test(errorText);
      const noCommitError = isCreateShipmentNoCommitError(error);
      if (isCreateShipmentPreviewPageUrl(currentUrl) && (gatewayInfo || summaryTimeout || noCommitError)) {
        await recoverCreateShipmentSummaryPage(page, createShipmentBatch, {
          gatewayInfo,
          onProgress: options?.onProgress,
        });
        return {
          attemptCount: attempt,
          recoveryCount: attempt,
          recoveredWithoutResubmit: true,
        };
      }

      const workspaceVisible = await getCreateShipmentWorkspace(page).isVisible().catch(() => false);
      const submitUiStall = workspaceVisible && /(?:Create Shipment.*(?:button|click)|locator.*(?:timeout|click)|click.*failed)/i.test(errorText);
      const canRetry = attempt < CREATE_SHIPMENT_SUBMIT_ATTEMPTS
        && !isClosedTargetError(error)
        && (noCommitError || summaryTimeout || submitUiStall || Boolean(gatewayInfo))
        && (workspaceVisible || !isCreateShipmentPreviewPageUrl(currentUrl));
      log("Create Shipment submission attempt failed.", {
        changeEquipmentId,
        poNos: createShipmentBatch?.poNos || [],
        attempt,
        maxAttempts: CREATE_SHIPMENT_SUBMIT_ATTEMPTS,
        canRetry,
        noCommitError,
        summaryTimeout,
        submitUiStall,
        gatewayStatus: Number(gatewayInfo?.status || 0),
        workspaceVisible,
        currentUrl,
        error: error instanceof Error ? error.message : String(error || ""),
      });
      if (!canRetry) {
        throw error;
      }

      refreshBeforeRetry = Boolean(gatewayInfo) || (summaryTimeout && !noCommitError);

      await notifyCreateShipmentPreviewPdfProgress(
        options,
        `Create Shipment 设备 ${changeEquipmentId} 页面无进展，正在重试（${attempt + 1}/${CREATE_SHIPMENT_SUBMIT_ATTEMPTS}）`,
        {
          phase: "create-shipment-submit-retry",
          changeEquipmentId,
          failedAttempt: attempt,
          nextAttempt: attempt + 1,
          maxAttempts: CREATE_SHIPMENT_SUBMIT_ATTEMPTS,
          status: Number(gatewayInfo?.status || 0),
        },
      );
      await delayMsWithPage(page, getInforNexusRetryDelayMs(attempt));
    }
  }

  throw lastError || new Error(`Create Shipment ${changeEquipmentId}: submission failed after retry.`);
}

function isCreateShipmentNoCommitError(error) {
  return CREATE_SHIPMENT_NO_COMMIT_ERROR_PATTERN.test(
    error instanceof Error ? error.message : String(error || ""),
  );
}

async function downloadCreateShipmentPreviewPdfSafely(page, createShipmentBatch, options = {}) {
  const changeEquipmentId = String(createShipmentBatch?.changeEquipmentId || "").trim();
  const maxAttempts = Math.max(
    1,
    Number(createShipmentBatch?.previewPdfDownloadAttempts || CREATE_SHIPMENT_PREVIEW_PDF_DOWNLOAD_ATTEMPTS),
  );
  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      if (attempt > 1) {
        await closeCreateShipmentPreviewPdfModal(page).catch(() => {});
        await page.waitForTimeout(Math.min(1200, 350 * attempt)).catch(() => {});
        await clickCreateShipmentPreviewStep(page, createShipmentBatch, {
          onProgress: options?.onProgress,
        }).catch((openError) => {
          log("Create Shipment Preview reopen failed before PDF retry.", {
            changeEquipmentId,
            attempt,
            error: openError instanceof Error ? openError.message : String(openError || ""),
          });
        });
      }

      await notifyCreateShipmentPreviewPdfProgress(
        options,
        createShipmentBatch?.preferDirectPreviewPdfRequest
          ? `\u6b63\u5728\u4e0b\u8f7d Preview PDF\uff08\u76f4\u63a5\u8bf7\u6c42\uff0c${attempt}/${maxAttempts}\uff09`
          : `\u6b63\u5728\u4e0b\u8f7d Preview PDF\uff08View PDF\uff0c${attempt}/${maxAttempts}\uff09`,
        { attempt, maxAttempts },
      );
      const result = await downloadCreateShipmentPreviewPdf(page, createShipmentBatch, {
        attempt,
        onProgress: options?.onProgress,
      });
      await notifyCreateShipmentPreviewPdfProgress(
        options,
        `Preview PDF \u4e0b\u8f7d\u6210\u529f\uff1a${String(result?.fileName || "PDF")}`,
        { attempt, maxAttempts },
      );
      return result;
    } catch (error) {
      lastError = error;
      const message = error instanceof Error ? error.message : String(error || "Preview PDF 下载失败。");
      await closeCreateShipmentPreviewPdfModal(page).catch(() => {});
      log("Create Shipment Preview PDF download attempt failed.", {
        changeEquipmentId,
        poNos: createShipmentBatch?.poNos || [],
        attempt,
        maxAttempts,
        error: message,
      });
      if (attempt < maxAttempts) {
        await notifyCreateShipmentPreviewPdfProgress(
          options,
          `Preview PDF \u4e0b\u8f7d\u5931\u8d25\uff0c\u6b63\u5728\u91cd\u8bd5\uff08${attempt + 1}/${maxAttempts}\uff09`,
          { attempt: attempt + 1, maxAttempts },
        );
        await page.waitForTimeout(Math.min(2500, 700 * attempt)).catch(() => {});
      }
    }
  }

  {
    const message = lastError instanceof Error ? lastError.message : String(lastError || "Preview PDF 下载失败。");
    await closeCreateShipmentPreviewPdfModal(page).catch(() => {});
    log("Create Shipment Preview PDF download failed.", {
      changeEquipmentId,
      poNos: createShipmentBatch?.poNos || [],
      attempts: maxAttempts,
      error: message,
    });
    await notifyCreateShipmentPreviewPdfProgress(
      options,
      `Preview PDF \u4e0b\u8f7d\u5931\u8d25\uff1a${message}`,
      { attempt: maxAttempts, maxAttempts },
    );
    return {
      enabled: Boolean(createShipmentBatch?.downloadPreviewPdf),
      ok: false,
      reason: "download-failed",
      error: message,
      attempts: maxAttempts,
      fileName: "",
      filePath: "",
      pdfUrl: "",
      downloadSource: "",
      size: 0,
    };
  }
}

async function notifyCreateShipmentPreviewPdfProgress(options, message, details = {}) {
  if (typeof options?.onProgress !== "function") {
    return;
  }
  await Promise.resolve(options.onProgress(message, details)).catch(() => {});
}

async function openCreateShipmentDialog(page) {
  const timeoutMs = Math.min(config.navigationTimeoutMs, 20000);
  const startedAt = Date.now();
  let lastError = null;

  while (Date.now() - startedAt < timeoutMs) {
    const dialog = await findVisibleCreateShipmentDialog(page);
    if (dialog) {
      return dialog;
    }

    const attempt = Math.floor((Date.now() - startedAt) / 4500) + 1;
    try {
      await activateCreateShipmentEntry(page, attempt);
    } catch (error) {
      lastError = error;
    }

    const remainingMs = Math.max(1500, Math.min(4500, timeoutMs - (Date.now() - startedAt)));
    try {
      const dialog = await waitForVisibleCreateShipmentDialog(page, remainingMs);
      if (dialog) {
        return dialog;
      }
    } catch (error) {
      lastError = error;
    }

    await page.waitForTimeout(300);
  }

  const suffix = lastError instanceof Error && lastError.message
    ? ` Last error: ${lastError.message}`
    : "";
  throw new Error(`Create Shipment dialog did not appear.${suffix}`);
}

async function activateCreateShipmentEntry(page, attempt = 1) {
  await waitForShipmentAutomationQuiet(page, {
    timeoutMs: 2500,
    quietMs: 350,
    label: "before Create Shipment entry",
    dismissTransientDialogs: true,
  }).catch(() => null);

  const link = page
    .locator('div.sidepanellinks a[href="#Create%20Shipment"], div.sidepanellinks a[href="#Create Shipment"]')
    .first();
  await link.waitFor({ state: "visible", timeout: config.navigationTimeoutMs });
  await link.scrollIntoViewIfNeeded().catch(() => {});

  const row = link.locator("xpath=ancestor::tr[1]").first();
  const wrapper = link.locator("xpath=ancestor::div[contains(@class,'sidepanellinks')][1]").first();
  const strategies = [
    {
      label: "side-link",
      run: async () => {
        await forceClickLocator(link, "Create Shipment");
      },
    },
    {
      label: "link-wrapper",
      run: async () => {
        await forceClickLocator(wrapper, "Create Shipment wrapper");
      },
    },
    {
      label: "link-row",
      run: async () => {
        await forceClickLocator(row, "Create Shipment row");
      },
    },
    {
      label: "dom-dispatch",
      run: async () => {
        await page.evaluate(() => {
          const target = document.querySelector('div.sidepanellinks a[href="#Create%20Shipment"], div.sidepanellinks a[href="#Create Shipment"]');
          if (!target) {
            throw new Error("Create Shipment side link was not found in DOM.");
          }

          target.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, cancelable: true, view: window }));
          target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window }));
          target.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, view: window }));
          target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
          if (typeof target.click === "function") {
            target.click();
          }
        });
      },
    },
    {
      label: "hash-fallback",
      run: async () => {
        await page.evaluate(() => {
          const currentHref = String(window.location.href || "");
          const nextHref = currentHref.replace(/#.*$/, "") + "#Create Shipment";
          if (currentHref !== nextHref) {
            window.location.hash = "Create Shipment";
          } else {
            window.location.hash = "Create Shipment";
          }
        });
      },
    },
  ];

  const strategy = strategies[Math.min(attempt - 1, strategies.length - 1)];
  await strategy.run();
  const activationState = await waitForCreateShipmentEntryReady(page, 1800);
  log("Clicked Create Shipment.", {
    attempt,
    strategy: strategy.label,
    url: page.url(),
    activationState,
  });

  if (!activationState?.dialogVisible && !activationState?.workspaceVisible) {
    throw new Error(`Create Shipment side link click did not activate the dialog/workspace with ${strategy.label}.`);
  }
}

async function waitForCreateShipmentEntryReady(page, timeoutMs = 1800) {
  const startedAt = Date.now();
  let lastState = null;

  while (Date.now() - startedAt < timeoutMs) {
    lastState = await getCreateShipmentEntryState(page);
    if (lastState?.dialogVisible || lastState?.workspaceVisible) {
      return lastState;
    }
    await page.waitForTimeout(150);
  }

  return lastState || {};
}

async function getCreateShipmentEntryState(page) {
  return page.evaluate(() => {
    const normalize = (value) => String(value || "").replace(/\s+/g, " ").trim();
    const isVisible = (element) => {
      if (!element) {
        return false;
      }

      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== "none"
        && style.visibility !== "hidden"
        && rect.width > 0
        && rect.height > 0;
    };

    const createLink = Array.from(document.querySelectorAll("div.sidepanellinks a"))
      .filter(isVisible)
      .find((element) => {
        const text = normalize(element.innerText || element.textContent);
        const href = decodeURIComponent(String(element.getAttribute("href") || ""));
        return /Create\s*Shipment/i.test(text) || /#Create\s*Shipment/i.test(href);
      });
    const createLinkRow = createLink?.closest("tr, li, div");
    const visibleDialogs = Array.from(document.querySelectorAll("div.x-window"))
      .filter(isVisible);
    const dialogVisible = visibleDialogs.some((element) => {
      const text = normalize(element.innerText || element.textContent);
      const inputNames = Array.from(element.querySelectorAll("input, textarea, select"))
        .map((input) => input.getAttribute("name") || "")
        .filter(Boolean);
      return /Create\s*Shipment/i.test(text)
        && (inputNames.includes("EquipmentJM")
          || inputNames.includes("executionDateDays")
          || inputNames.includes("poNum"));
    });
    const workspaceVisible = Array.from(document.querySelectorAll("div.x-panel"))
      .filter(isVisible)
      .some((element) => Array.from(element.querySelectorAll("span.x-panel-header-text"))
        .filter(isVisible)
        .some((header) => /^Create\s*Shipment$/i.test(normalize(header.innerText || header.textContent))));

    return {
      hash: decodeURIComponent(String(window.location.hash || "")),
      createLinkVisible: Boolean(createLink),
      createLinkText: normalize(createLink?.innerText || createLink?.textContent || ""),
      createLinkClass: String(createLink?.className || ""),
      createLinkRowClass: String(createLinkRow?.className || ""),
      dialogVisible,
      workspaceVisible,
    };
  }).catch(() => ({
    hash: "",
    createLinkVisible: false,
    createLinkText: "",
    createLinkClass: "",
    createLinkRowClass: "",
    dialogVisible: false,
    workspaceVisible: false,
  }));
}

async function waitForVisibleCreateShipmentDialog(page, timeoutMs) {
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    const dismissedDialogs = await dismissShipmentTransientMessageDialogs(page, {
      context: "opening Create Shipment filters",
      maxDialogs: 1,
    });
    const blockingDialog = dismissedDialogs.find((item) => item.errorText);
    if (blockingDialog?.errorText) {
      throw new Error(blockingDialog.errorText);
    }
    const errorText = await getVisibleDialogErrorText(page);
    if (errorText) {
      throw new Error(errorText);
    }

    const dialog = await findVisibleCreateShipmentDialog(page);
    if (dialog) {
      return dialog;
    }

    await page.waitForTimeout(250);
  }

  return null;
}

async function findVisibleCreateShipmentDialog(page) {
  const dialogInfo = await getVisibleCreateShipmentDialogInfo(page);
  if (!dialogInfo?.id) {
    return null;
  }

  const dialog = page.locator(`[id="${dialogInfo.id}"]`).first();
  const browseDaysInput = dialog.locator('input[name="executionDateDays"]').first();
  const equipmentInput = dialog.locator('input[name="EquipmentJM"]').first();
  const poInput = dialog.locator('input[name="poNum"]').first();
  const ready = await Promise.any([
    browseDaysInput.waitFor({ state: "visible", timeout: 1200 }).then(() => true),
    equipmentInput.waitFor({ state: "visible", timeout: 1200 }).then(() => true),
    poInput.waitFor({ state: "visible", timeout: 1200 }).then(() => true),
  ]).catch(() => false);

  if (!ready) {
    return null;
  }

  log("Create Shipment dialog opened.", {
    dialogId: dialogInfo.id,
    inputNames: dialogInfo.inputs.map((input) => input.name).filter(Boolean),
  });
  return dialog;
}

async function getVisibleCreateShipmentDialogInfo(page) {
  return page.evaluate(() => {
    const isVisible = (element) => {
      if (!element) {
        return false;
      }

      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== "none"
        && style.visibility !== "hidden"
        && rect.width > 0
        && rect.height > 0;
    };

    const dialogs = Array.from(document.querySelectorAll("div.x-window"))
      .filter(isVisible)
      .map((element) => {
        const inputs = Array.from(element.querySelectorAll('input:not([type="hidden"]), textarea, select'))
          .filter(isVisible)
          .map((input) => ({
            id: input.id || "",
            name: input.getAttribute("name") || "",
            type: input.getAttribute("type") || "",
            value: input.value || "",
          }));

        const text = (element.innerText || "").trim();
        const names = new Set(inputs.map((input) => input.name).filter(Boolean));
        const matchesByInputs = names.has("EquipmentJM")
          || names.has("executionDateDays")
          || (names.has("poNum") && /Browse Days|Equipment/i.test(text));
        const matchesByText = /Create Shipment/i.test(text)
          && (names.has("EquipmentJM") || names.has("executionDateDays") || names.has("poNum"));

        return {
          id: element.id || "",
          text,
          zIndex: Number(window.getComputedStyle(element).zIndex || 0),
          inputs,
          matches: matchesByInputs || matchesByText,
        };
      })
      .filter((dialog) => dialog.matches)
      .sort((left, right) => right.zIndex - left.zIndex);

    return dialogs[0] || null;
  }).catch(() => null);
}

async function clearCreateShipmentPoNumber(dialog) {
  const poInput = dialog.locator('input[name="poNum"]').first();
  await fillLocatorAndVerify(poInput, "", {
    label: "Create Shipment PO Numbers",
    timeoutMs: config.navigationTimeoutMs,
  });
  log("Cleared Create Shipment PO Numbers.");
}

async function fillCreateShipmentBrowseDays(dialog, value) {
  const browseDaysInput = dialog.locator('input[name="executionDateDays"]').first();
  await fillLocatorAndVerify(browseDaysInput, String(value || "").trim(), {
    label: "Create Shipment Browse Days",
    timeoutMs: config.navigationTimeoutMs,
  });
  log("Entered Create Shipment Browse Days.", {
    executionDateDays: String(value || "").trim(),
  });
}

async function fillCreateShipmentEquipmentId(dialog, changeEquipmentId) {
  const equipmentInput = dialog.locator('input[name="EquipmentJM"]').first();
  await fillLocatorAndVerify(equipmentInput, String(changeEquipmentId || "").trim(), {
    label: "Create Shipment equipment number",
    timeoutMs: config.navigationTimeoutMs,
  });
  log("Entered Create Shipment equipment number.", {
    changeEquipmentId: String(changeEquipmentId || "").trim(),
  });
}

function getCreateShipmentWorkspace(page) {
  return page
    .locator("div.x-panel:visible")
    .filter({
      has: page.locator("span.x-panel-header-text", {
        hasText: /^Create Shipment$/i,
      }),
    })
    .first();
}

function getCreateShipmentGrid(page) {
  return getCreateShipmentWorkspace(page)
    .locator("div.x-grid3-viewport:visible")
    .first();
}

async function waitForCreateShipmentGridRows(page, createShipmentBatch) {
  const changeEquipmentId = String(createShipmentBatch?.changeEquipmentId || "").trim();
  const timeoutMs = Math.min(config.navigationTimeoutMs, CREATE_SHIPMENT_GRID_WAIT_MS);
  const startedAt = Date.now();
  let lastState = null;
  let lastDesktopIssue = null;
  let desktopIssueLogged = false;
  let stableMatchCount = 0;
  let lastSignature = "";
  let noDataSince = 0;
  let staleNonMatchingSince = 0;
  let lastNonMatchingSignature = "";
  const noDataThresholdMs = Math.min(
    CREATE_SHIPMENT_GRID_NO_DATA_THRESHOLD_MS,
    Math.max(3000, Math.floor(timeoutMs / 2)),
  );

  while (Date.now() - startedAt < timeoutMs) {
    const gatewayInfo = await inspectInforNexusTransientGatewayPage(page);
    if (gatewayInfo) {
      throw buildInforNexusGatewayPageError(`Create Shipment ${changeEquipmentId} query`, gatewayInfo);
    }
    const dismissedDialogs = await dismissShipmentTransientMessageDialogs(page, {
      context: `waiting for Create Shipment equipment ${changeEquipmentId} rows`,
      maxDialogs: 1,
    });
    const blockingDialog = dismissedDialogs.find((item) => item.errorText);
    if (blockingDialog?.errorText) {
      throw new Error(blockingDialog.errorText);
    }
    const errorText = await getVisibleDialogErrorText(page);
    if (errorText) {
      throw new Error(errorText);
    }

    const quietState = await getShipmentAutomationQuietState(page);
    if (quietState.processingVisible) {
      noDataSince = 0;
      staleNonMatchingSince = 0;
      await page.waitForTimeout(200);
      continue;
    }

    const state = await getCreateShipmentGridState(page, createShipmentBatch);
    lastState = state;
    const desktopIssue = state.rowCount === 0
      ? await getDesktopUtilityConnectionIssue(page)
      : { detected: false, text: "" };
    if (desktopIssue?.detected) {
      lastDesktopIssue = desktopIssue;
      if (!desktopIssueLogged) {
        desktopIssueLogged = true;
        log("Desktop Utility notice visible while waiting for Create Shipment grid.", {
          changeEquipmentId,
          text: desktopIssue.text,
        });
      }
    }

    if (state.rowCount > 0 && state.matchedEquipmentRowCount > 0) {
      stableMatchCount = state.rowSignature === lastSignature ? stableMatchCount + 1 : 1;
      lastSignature = state.rowSignature;
      if (stableMatchCount >= 2) {
        log("Create Shipment grid rows loaded.", {
          changeEquipmentId,
          rowCount: state.rowCount,
          matchedEquipmentRowCount: state.matchedEquipmentRowCount,
          matchedTargetPairRowCount: state.matchedTargetPairRowCount,
          selectedRowCount: state.selectedRowCount,
        });
        return;
      }
    } else {
      stableMatchCount = 0;
      lastSignature = state.rowSignature;
    }

    if (state.rowCount === 0) {
      noDataSince = noDataSince || Date.now();
      if (state.noDataVisible && Date.now() - noDataSince >= noDataThresholdMs) {
        if (desktopIssue?.detected) {
          const elapsedMs = Date.now() - startedAt;
          if (elapsedMs < 12000) {
            await page.waitForTimeout(350);
            continue;
          }
          const error = new Error(buildDesktopUtilityConnectionMessage({
            changeEquipmentId,
            stage: "Create Shipment",
            operation: "Create Shipment 查询",
          }));
          error.code = DESKTOP_UTILITY_TIMEOUT_CODE;
          error.desktopUtility = desktopIssue;
          throw error;
        }
        throw buildCreateShipmentBusinessDataEmptyError(
          changeEquipmentId,
          state,
          "no rows were loaded after confirming filters",
        );
      }
    } else {
      noDataSince = 0;
    }

    if (state.rowCount > 0 && state.matchedEquipmentRowCount === 0) {
      const currentSignature = state.rowSignature || `rows:${state.rowCount}`;
      staleNonMatchingSince = currentSignature === lastNonMatchingSignature
        ? (staleNonMatchingSince || Date.now())
        : Date.now();
      lastNonMatchingSignature = currentSignature;
      if (Date.now() - staleNonMatchingSince >= 1800) {
        throw buildCreateShipmentBusinessDataEmptyError(
          changeEquipmentId,
          state,
          "grid did not switch to rows for this equipment number",
        );
      }
    } else {
      staleNonMatchingSince = 0;
      lastNonMatchingSignature = "";
    }

    await page.waitForTimeout(250);
  }

  const finalDesktopIssue = lastDesktopIssue?.detected
    ? lastDesktopIssue
    : await getDesktopUtilityConnectionIssue(page);
  if (finalDesktopIssue?.detected) {
    const error = new Error(buildDesktopUtilityConnectionMessage({
      changeEquipmentId,
      stage: "Create Shipment",
      operation: "Create Shipment 查询",
    }));
    error.code = DESKTOP_UTILITY_TIMEOUT_CODE;
    error.desktopUtility = finalDesktopIssue;
    throw error;
  }

  throw buildCreateShipmentBusinessDataEmptyError(
    changeEquipmentId,
    lastState,
    "timed out waiting for filtered grid rows",
  );
}

async function selectCreateShipmentGridRows(page, createShipmentBatch) {
  const changeEquipmentId = String(createShipmentBatch?.changeEquipmentId || "").trim();
  const timeoutMs = Math.min(config.navigationTimeoutMs, CREATE_SHIPMENT_ROW_SELECTION_TIMEOUT_MS);
  const startedAt = Date.now();
  let lastPlan = null;
  const grid = getCreateShipmentGrid(page);

  while (Date.now() - startedAt < timeoutMs) {
    await dismissShipmentTransientMessageDialogs(page, {
      context: `selecting Create Shipment equipment ${changeEquipmentId} rows`,
      maxDialogs: 1,
      onlyNuisance: true,
    });
    const errorText = await getVisibleDialogErrorText(page);
    if (errorText) {
      await dismissVisibleMessageDialog(page).catch(() => false);
      throw new Error(`Create Shipment ${changeEquipmentId}: ${errorText}`);
    }
    const plan = await getCreateShipmentGridSelectionPlanExact(page, createShipmentBatch);
    lastPlan = plan;

    if (plan.matchedTargetRowCount > 0
      && plan.pendingToggleCount === 0
      && plan.selectedTargetRowCount === plan.matchedTargetRowCount
      && plan.unexpectedSelectedCount === 0) {
      log("Selected Create Shipment rows by PO/equipment matching.", {
        changeEquipmentId,
        rowCount: plan.rowCount,
        matchedTargetRowCount: plan.matchedTargetRowCount,
        selectedTargetRowCount: plan.selectedTargetRowCount,
        missingTargetPairCount: plan.missingTargetPairCount,
      });
      return plan;
    }

    if (plan.matchedTargetRowCount === 0 && plan.rowCount > 0) {
      throw buildCreateShipmentBusinessDataEmptyError(
        changeEquipmentId,
        plan,
        "no grid rows matched the requested PO/equipment pairs",
      );
    }

    const nextAction = Array.isArray(plan.actions)
      ? plan.actions.find((item) => Boolean(item && item.needsToggle))
      : null;
    if (nextAction) {
      const visibleRows = grid.locator("tr.x-grid3-row:visible");
      const row = visibleRows.nth(nextAction.index);
      const checker = row.locator("div.x-grid3-row-checker").first();
      await row.scrollIntoViewIfNeeded().catch(() => {});
      await checker.waitFor({ state: "visible", timeout: 2000 });
      await forceClickLocator(
        checker,
        `Create Shipment row checker ${nextAction.poNo || nextAction.equipmentNumber || nextAction.index}`,
      );
      await page.waitForTimeout(450);

      let readbackPlan = await getCreateShipmentGridSelectionPlanExact(page, createShipmentBatch);
      if (Number(readbackPlan?.pendingToggleCount || 0) >= Number(plan.pendingToggleCount || 0)) {
        const retryRow = grid.locator("tr.x-grid3-row:visible").nth(nextAction.index);
        const retryChecker = retryRow.locator("div.x-grid3-row-checker").first();
        await retryRow.scrollIntoViewIfNeeded().catch(() => {});
        await retryChecker.evaluate((node) => {
          const fireMouse = (type) => node.dispatchEvent(new MouseEvent(type, {
            bubbles: true,
            cancelable: true,
            view: window,
          }));
          ["mouseover", "mouseenter", "mousedown", "mouseup", "click"].forEach(fireMouse);
        });
        await page.waitForTimeout(450);
        readbackPlan = await getCreateShipmentGridSelectionPlanExact(page, createShipmentBatch);
      }
      lastPlan = readbackPlan;
      continue;
    }

    await page.waitForTimeout(250);
  }

  if (!lastPlan || Number(lastPlan.missingTargetPairCount || 0) > 0) {
    throw buildCreateShipmentBusinessDataEmptyError(
      changeEquipmentId,
      lastPlan,
      "not all requested PO/equipment pairs were present in the grid",
    );
  }

  const pendingRows = (Array.isArray(lastPlan.actions) ? lastPlan.actions : [])
    .filter((item) => Boolean(item?.needsToggle))
    .map((item) => String(item?.poNo || item?.equipmentNumber || "").trim())
    .filter(Boolean)
    .slice(0, 8);
  const selectionError = new Error(
    "Create Shipment " + changeEquipmentId
      + ": \u5df2\u67e5\u8be2\u5230 " + Number(lastPlan.matchedTargetRowCount || 0) + " \u884c\uff0c\u4f46\u4ecd\u6709 "
      + Number(lastPlan.pendingToggleCount || 0)
      + " \u884c\u590d\u9009\u6846\u72b6\u6001\u672a\u7a33\u5b9a\u751f\u6548"
      + (pendingRows.length ? "\uff08" + pendingRows.join(", ") + "\uff09" : "")
      + "\u3002\u7cfb\u7edf\u672a\u63d0\u4ea4\u8be5\u6279\u6b21\uff0c\u51c6\u5907\u5237\u65b0\u540e\u91cd\u8bd5\u3002",
  );
  selectionError.code = "INFORNEXUS_CREATE_SHIPMENT_SELECTION_INCOMPLETE";
  selectionError.retryable = true;
  selectionError.selectionState = lastPlan;
  throw selectionError;
}

async function clickCreateShipmentWorkspaceButton(page, createShipmentBatch, selectionSummary) {
  const changeEquipmentId = String(createShipmentBatch?.changeEquipmentId || "").trim();
  const workspace = getCreateShipmentWorkspace(page);
  const candidates = [
    workspace.locator("button.x-btn-text.icon-gear-ok-small").filter({ hasText: /^Create Shipment$/i }),
    workspace.locator("button.x-btn-text").filter({ hasText: /^Create Shipment$/i }),
    workspace.getByRole("button", { name: /^Create Shipment$/i }),
    page.locator("button.x-btn-text.icon-gear-ok-small").filter({ hasText: /^Create Shipment$/i }),
    page.getByRole("button", { name: /^Create Shipment$/i }),
  ];
  const timeoutMs = Math.min(config.navigationTimeoutMs, 15000);
  const startedAt = Date.now();
  let lastError = null;
  let clickedWith = "";

  while (Date.now() - startedAt < timeoutMs) {
    await dismissShipmentTransientMessageDialogs(page, {
      context: `clicking Create Shipment equipment ${changeEquipmentId}`,
      maxDialogs: 1,
      onlyNuisance: true,
    });
    const errorText = await getVisibleDialogErrorText(page);
    if (errorText) {
      await dismissVisibleMessageDialog(page).catch(() => false);
      throw new Error(`Create Shipment ${changeEquipmentId}: ${errorText}`);
    }
    for (let candidateIndex = 0; candidateIndex < candidates.length; candidateIndex += 1) {
      const locator = candidates[candidateIndex];
      const count = await locator.count().catch(() => 0);
      for (let index = 0; index < Math.min(count, 8); index += 1) {
        const button = locator.nth(index);
        const visible = await button.isVisible().catch(() => false);
        if (!visible) {
          continue;
        }

        try {
          await forceClickLocator(button, "Create Shipment workspace button");
          clickedWith = `candidate-${candidateIndex + 1}:${index}`;
          log("Clicked Create Shipment workspace button.", {
            changeEquipmentId,
            poNos: createShipmentBatch?.poNos || [],
            selectedTargetRowCount: selectionSummary?.selectedTargetRowCount || 0,
            missingTargetPairCount: selectionSummary?.missingTargetPairCount || 0,
            clickedWith,
            url: safePageUrl(page),
          });
          return;
        } catch (error) {
          lastError = error;
        }
      }
    }

    await page.waitForTimeout(250);
  }

  const workspaceState = await getCreateShipmentEntryState(page);
  log("Create Shipment workspace button was not clickable.", {
    changeEquipmentId,
    poNos: createShipmentBatch?.poNos || [],
    selectedTargetRowCount: selectionSummary?.selectedTargetRowCount || 0,
    workspaceState,
    error: lastError instanceof Error ? lastError.message : String(lastError || ""),
  });
  throw lastError || new Error(`Create Shipment ${changeEquipmentId}: Create Shipment button was not found after selecting rows.`);
}

async function waitForCreateShipmentNextStep(page, createShipmentBatch, previousUrl) {
  const changeEquipmentId = String(createShipmentBatch?.changeEquipmentId || "").trim();
  const timeoutMs = Math.max(15000, Number(config.navigationTimeoutMs || 45000));
  const startedAt = Date.now();
  let unexpectedDialogId = "";
  let unexpectedDialogSince = 0;
  let loggedUrlTransition = false;
  let loggedWorkspaceTransition = false;

  while (Date.now() - startedAt < timeoutMs) {
    const gatewayInfo = await inspectInforNexusTransientGatewayPage(page);
    if (gatewayInfo) {
      throw buildInforNexusGatewayPageError(`Create Shipment ${changeEquipmentId} Summary`, gatewayInfo);
    }
    await dismissShipmentTransientMessageDialogs(page, {
      context: `waiting for Create Shipment equipment ${changeEquipmentId} next page`,
      maxDialogs: 1,
      onlyNuisance: true,
    });
    const errorText = await getVisibleDialogErrorText(page);
    if (errorText) {
      await dismissVisibleMessageDialog(page).catch(() => false);
      if (CREATE_SHIPMENT_NO_COMMIT_ERROR_PATTERN.test(errorText)) {
        await page.waitForTimeout(350).catch(() => {});
        if (await isCreateShipmentSummaryReady(page)) {
          createShipmentBatch.summaryPageUrl = safePageUrl(page);
          log("Create Shipment no-commit notice dismissed; Summary form is available and will be refilled.", {
            changeEquipmentId,
            currentUrl: safePageUrl(page),
            errorText,
          });
          return;
        }
        const noCommitError = new Error(`Create Shipment ${changeEquipmentId}: ${errorText}`);
        noCommitError.retryable = true;
        noCommitError.noCommit = true;
        throw noCommitError;
      }
      throw new Error(`Create Shipment ${changeEquipmentId}: ${errorText}`);
    }

    const currentUrl = safePageUrl(page);
    if (isCreateShipmentPreviewPageUrl(currentUrl)) {
      createShipmentBatch.summaryPageUrl = currentUrl;
    }
    if (previousUrl && currentUrl && currentUrl !== previousUrl && !loggedUrlTransition) {
      log("Create Shipment moved to next page.", {
        changeEquipmentId,
        previousUrl,
        currentUrl,
      });
      loggedUrlTransition = true;
    }

    const summaryReady = await isCreateShipmentSummaryReady(page);
    if (summaryReady) {
      createShipmentBatch.summaryPageUrl = currentUrl;
      log("Create Shipment summary form ready.", {
        changeEquipmentId,
        previousUrl,
        currentUrl,
      });
      return;
    }

    const topDialog = await getTopVisibleDialogInfo(page);
    if (topDialog?.id && !topDialog.isMessageDialog) {
      if (/processing/i.test(String(topDialog.text || ""))) {
        unexpectedDialogId = "";
        unexpectedDialogSince = 0;
        await page.waitForTimeout(200);
        continue;
      }

      unexpectedDialogSince = topDialog.id === unexpectedDialogId
        ? (unexpectedDialogSince || Date.now())
        : Date.now();
      unexpectedDialogId = topDialog.id;
      if (Date.now() - unexpectedDialogSince >= 1200) {
        const dialog = page.locator(`[id="${topDialog.id}"]`).first();
        const cancelButton = dialog
          .locator("button.x-btn-text")
          .filter({ hasText: /^(?:Cancel|No|Close)$/i })
          .first();
        let closed = false;
        if (await cancelButton.isVisible().catch(() => false)) {
          await forceClickLocator(cancelButton, "unexpected Create Shipment dialog cancel").catch(() => {});
          closed = await dialog.waitFor({
            state: "hidden",
            timeout: SHIPMENT_TRANSIENT_DIALOG_WAIT_MS,
          }).then(() => true).catch(() => false);
        }
        if (!closed) {
          closed = await closeDialogWithCloseTool(dialog, "unexpected Create Shipment").catch(() => false);
        }
        log("Handled unexpected dialog while waiting for Create Shipment next page.", {
          changeEquipmentId,
          dialogId: topDialog.id,
          closed,
          text: String(topDialog.text || "").replace(/\s+/g, " ").trim().slice(0, 240),
        });
        unexpectedDialogId = "";
        unexpectedDialogSince = 0;
      }
      await page.waitForTimeout(150);
      continue;
    }
    unexpectedDialogId = "";
    unexpectedDialogSince = 0;

    const workspaceVisible = await getCreateShipmentWorkspace(page).isVisible().catch(() => false);
    if (!workspaceVisible && !loggedWorkspaceTransition) {
      log("Create Shipment workspace transitioned.", {
        changeEquipmentId,
        previousUrl,
        currentUrl,
      });
      loggedWorkspaceTransition = true;
    }

    await page.waitForTimeout(250);
  }

  const summaryDiagnostics = await collectCreateShipmentSummaryDiagnostics(page);
  log("Create Shipment summary form did not become ready.", {
    changeEquipmentId,
    previousUrl,
    currentUrl: safePageUrl(page),
    summaryDiagnostics,
  });
  throw new Error(`Create Shipment ${changeEquipmentId}: Summary page did not finish loading after clicking Create Shipment.`);
}

async function applyCreateShipmentIssueDate(page, createShipmentBatch, options = {}) {
  const changeEquipmentId = String(createShipmentBatch?.changeEquipmentId || "").trim();
  const issueDateParts = normalizeIssueDateParts(createShipmentBatch?.issueDate);
  if (!issueDateParts) {
    throw new Error(`Create Shipment ${changeEquipmentId}: Issue Date is missing or invalid in workbook.`);
  }

  const applied = await applyCreateShipmentDateWithRetry(page, {
    selectors: getCreateShipmentIssueDateSelectors(),
    labels: ["Issue Date"],
    issueDateParts,
    timeoutMs: options?.timeoutMs || config.navigationTimeoutMs,
  });
  if (!applied) {
    const summaryDiagnostics = await collectCreateShipmentSummaryDiagnostics(page);
    log("Create Shipment Issue Date controls were not found.", {
      changeEquipmentId,
      issueDate: issueDateParts.normalized,
      url: safePageUrl(page),
      summaryDiagnostics,
    });
    throw new Error(`Create Shipment ${changeEquipmentId}: Issue Date controls were not found on Summary page.`);
  }
  await page.waitForTimeout(250).catch(() => {});

  log("Applied Create Shipment Issue Date.", {
    changeEquipmentId,
    issueDate: issueDateParts.normalized,
    issueDateSource: createShipmentBatch?.issueDateSource || "",
  });
}

async function applyCreateShipmentInvoiceNumber(page, createShipmentBatch, options = {}) {
  const changeEquipmentId = String(createShipmentBatch?.changeEquipmentId || "").trim();
  if (createShipmentBatch?.invoiceNumberConflict) {
    throw new Error(`Create Shipment ${changeEquipmentId}: multiple Invoice Number values were found for the same change equipment ID.`);
  }

  const invoiceNumber = String(createShipmentBatch?.invoiceNumber || "").trim();
  if (!invoiceNumber) {
    throw new Error(`Create Shipment ${changeEquipmentId}: Invoice Number is missing in workbook.`);
  }

  const invoiceInput = page
    .locator("#PackingManifest_shipmentDetail__1_invoiceNumber, input[name=\"PackingManifest_shipmentDetail__1_invoiceNumber\"]")
    .first();
  const timeoutMs = Math.max(1000, Number(options?.timeoutMs || config.navigationTimeoutMs || 45000));
  let lastActual = "";
  let lastError = null;

  for (let attempt = 1; attempt <= CREATE_SHIPMENT_CRITICAL_FIELD_FILL_ATTEMPTS; attempt += 1) {
    const exactInputVisible = await isLocatorVisible(invoiceInput, 1500).catch(() => false);
    if (exactInputVisible) {
      try {
        await fillLocatorAndVerify(invoiceInput, invoiceNumber, {
          attempts: 1,
          stableReads: 2,
          label: "Create Shipment Invoice Number",
          timeoutMs,
        });
        await verifyLocatorValueStable(invoiceInput, invoiceNumber, {
          stableReads: 2,
          readAttempts: 4,
          label: "Create Shipment Invoice Number",
          timeoutMs,
        });
        lastActual = await invoiceInput.inputValue().catch(() => "");
        log("Applied and verified Create Shipment Invoice Number.", {
          changeEquipmentId,
          invoiceNumber,
          invoiceNumberSource: createShipmentBatch?.invoiceNumberSource || "",
          attempt,
          selectorSource: "exact",
        });
        return {
          applied: true,
          verified: true,
          attempt,
          actual: lastActual,
        };
      } catch (error) {
        lastError = error;
        lastActual = await invoiceInput.inputValue().catch(() => lastActual);
      }
    }

    try {
      const filledByLabel = await fillCreateShipmentInputByLabel(
        page,
        ["Invoice Number"],
        invoiceNumber,
      );
      if (filledByLabel) {
        const firstRead = await readCreateShipmentInputByLabel(page, ["Invoice Number"]);
        await page.waitForTimeout(220).catch(() => {});
        const secondRead = await readCreateShipmentInputByLabel(page, ["Invoice Number"]);
        lastActual = secondRead || firstRead;
        if (firstRead.trim() === invoiceNumber && secondRead.trim() === invoiceNumber) {
          log("Applied and verified Create Shipment Invoice Number.", {
            changeEquipmentId,
            invoiceNumber,
            invoiceNumberSource: createShipmentBatch?.invoiceNumberSource || "",
            attempt,
            selectorSource: "label",
          });
          return {
            applied: true,
            verified: true,
            attempt,
            actual: secondRead,
          };
        }
      }
    } catch (error) {
      lastError = error;
    }

    log("Create Shipment Invoice Number verification failed; retrying.", {
      changeEquipmentId,
      invoiceNumber,
      actual: lastActual,
      attempt,
      maxAttempts: CREATE_SHIPMENT_CRITICAL_FIELD_FILL_ATTEMPTS,
      error: lastError instanceof Error ? lastError.message : String(lastError || ""),
    });
    await page.waitForTimeout(250).catch(() => {});
  }

  const detail = lastError instanceof Error && lastError.message
    ? ` ${lastError.message}`
    : "";
  throw new Error(
    `Create Shipment ${changeEquipmentId}: Invoice Number did not retain the expected value after ${CREATE_SHIPMENT_CRITICAL_FIELD_FILL_ATTEMPTS} attempts. Expected "${invoiceNumber}", current "${lastActual}".${detail}`,
  );
}

async function applyCreateShipmentShipmentDate(page, createShipmentBatch, options = {}) {
  const changeEquipmentId = String(createShipmentBatch?.changeEquipmentId || "").trim();
  const issueDateParts = normalizeIssueDateParts(createShipmentBatch?.issueDate);
  if (!issueDateParts) {
    throw new Error(`Create Shipment ${changeEquipmentId}: Ex-Factory Date could not reuse Issue Date because the workbook Issue Date is missing or invalid.`);
  }

  const trigger = page.locator("#PackingManifest_shipmentDetail__1_shipmentDate__1_eventDateTimeInTZtrigger").first();
  if (await isLocatorVisible(trigger, 1200).catch(() => false)) {
    await trigger.scrollIntoViewIfNeeded().catch(() => {});
  }
  let exactDateResult = await applyCreateShipmentDateByDateCode(page, "EXFACTORY", issueDateParts);
  let exactDateAppliedStable = false;
  if (exactDateResult.applied) {
    await page.waitForTimeout(250).catch(() => {});
    const stableExactDateResult = await applyCreateShipmentDateByDateCode(
      page,
      "EXFACTORY",
      issueDateParts,
    );
    exactDateAppliedStable = Boolean(stableExactDateResult.applied);
    exactDateResult = stableExactDateResult.found ? stableExactDateResult : exactDateResult;
  }
  const applied = exactDateAppliedStable || await applyCreateShipmentDateWithRetry(page, {
    selectors: {
      month: [
        "#PackingManifest_shipmentDetail__1_shipmentDate__1_eventDateTimeInTZ_month",
        "select[id*=\"shipmentDate\" i][id$=\"_month\" i]",
        "input[id*=\"shipmentDate\" i][id$=\"_month\" i]:not([type=\"hidden\"])",
      ].join(", "),
      day: [
        "#PackingManifest_shipmentDetail__1_shipmentDate__1_eventDateTimeInTZ_day",
        "select[id*=\"shipmentDate\" i][id$=\"_day\" i]",
        "input[id*=\"shipmentDate\" i][id$=\"_day\" i]:not([type=\"hidden\"])",
      ].join(", "),
      year: [
        "#PackingManifest_shipmentDetail__1_shipmentDate__1_eventDateTimeInTZ_year",
        "select[id*=\"shipmentDate\" i][id$=\"_year\" i]",
        "input[id*=\"shipmentDate\" i][id$=\"_year\" i]:not([type=\"hidden\"])",
      ].join(", "),
    },
    labels: ["Shipment Date", "Ex-Factory Date", "Ex Factory Date"],
    issueDateParts,
    timeoutMs: options?.timeoutMs || config.navigationTimeoutMs,
  });
  if (!applied) {
    const exactDetail = exactDateResult.found
      ? ` Expected ${issueDateParts.normalized}; actual month/day/year ${exactDateResult.monthValue || "empty"}/${exactDateResult.dayValue || "empty"}/${exactDateResult.yearValue || "empty"}.`
      : "";
    throw new Error(`Create Shipment ${changeEquipmentId}: Ex-Factory Date was not retained on Summary page.${exactDetail}`);
  }
  await page.waitForTimeout(250).catch(() => {});

  log("Applied Create Shipment Ex-Factory Date.", {
    changeEquipmentId,
    shipmentDate: issueDateParts.normalized,
    shipmentDateSource: createShipmentBatch?.issueDateSource || "",
    selectorSource: exactDateAppliedStable ? "date-code-EXFACTORY" : "selector-or-label-fallback",
  });
}

async function verifyAndRepairCreateShipmentCriticalFields(page, createShipmentBatch, options = {}) {
  const changeEquipmentId = String(createShipmentBatch?.changeEquipmentId || "").trim();
  const timeoutMs = Math.max(
    1000,
    Math.min(12000, Number(options?.timeoutMs || config.navigationTimeoutMs || 12000)),
  );
  let lastFailures = [];
  let originDeclarationFillResult = null;

  for (let attempt = 1; attempt <= CREATE_SHIPMENT_CRITICAL_FIELD_FILL_ATTEMPTS; attempt += 1) {
    const gatewayInfo = await inspectInforNexusTransientGatewayPage(page);
    if (gatewayInfo) {
      await recoverCreateShipmentSummaryPage(page, createShipmentBatch, { gatewayInfo });
    }

    const failures = [];
    const runField = async (field, operation) => {
      try {
        return await operation();
      } catch (error) {
        failures.push({
          field,
          error: error instanceof Error ? error.message : String(error || `${field} failed.`),
        });
        return null;
      }
    };

    await runField("Issue Date", () => applyCreateShipmentIssueDate(page, createShipmentBatch, {
      timeoutMs,
    }));
    await runField("Invoice Number", () => applyCreateShipmentInvoiceNumber(page, createShipmentBatch, {
      timeoutMs,
    }));
    originDeclarationFillResult = await runField(
      "Origin Declaration",
      () => applyCreateShipmentOriginDeclaration(page, createShipmentBatch),
    );
    await runField("Ex-Factory Date", () => applyCreateShipmentShipmentDate(page, createShipmentBatch, {
      timeoutMs,
    }));

    if (failures.length === 0) {
      await page.waitForTimeout(300).catch(() => {});
      await applyCreateShipmentInvoiceNumber(page, createShipmentBatch, { timeoutMs });
      log("Verified all Create Shipment critical fields before Preview.", {
        changeEquipmentId,
        attempt,
        invoiceNumber: String(createShipmentBatch?.invoiceNumber || ""),
        issueDate: String(createShipmentBatch?.issueDate || ""),
        originDeclarationEnabled: Boolean(createShipmentBatch?.fillOriginDeclaration),
      });
      return {
        verified: true,
        attempt,
        originDeclarationFillResult,
      };
    }

    lastFailures = failures;
    log("Create Shipment critical field verification failed; retrying the missing fields.", {
      changeEquipmentId,
      attempt,
      maxAttempts: CREATE_SHIPMENT_CRITICAL_FIELD_FILL_ATTEMPTS,
      failures,
    });
    if (attempt < CREATE_SHIPMENT_CRITICAL_FIELD_FILL_ATTEMPTS) {
      await page.waitForTimeout(350).catch(() => {});
    }
  }

  throw new Error(
    `Create Shipment ${changeEquipmentId}: required fields were not retained after ${CREATE_SHIPMENT_CRITICAL_FIELD_FILL_ATTEMPTS} verification attempts. `
    + lastFailures.map((item) => `${item.field}: ${item.error}`).join("; "),
  );
}

async function applyCreateShipmentDateByDateCode(page, dateCode, issueDateParts) {
  return page.evaluate(({ rawDateCode, rawParts }) => {
    const dateCode = String(rawDateCode || "").trim().toUpperCase();
    const month = String(Number(rawParts?.month || 0));
    const day = String(Number(rawParts?.day || 0));
    const year = String(Number(rawParts?.year || 0));
    const emptyResult = {
      found: false,
      applied: false,
      monthValue: "",
      dayValue: "",
      yearValue: "",
      fullStringValue: "",
    };
    if (!dateCode || !month || month === "0" || !day || day === "0" || !year || year === "0") {
      return emptyResult;
    }

    const isVisible = (element) => {
      if (!element) return false;
      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== "none"
        && style.visibility !== "hidden"
        && rect.width > 0
        && rect.height > 0;
    };
    const dateCodeInputs = Array.from(document.querySelectorAll('input[type="hidden"]'))
      .filter((input) => String(input.value || "").trim().toUpperCase() === dateCode)
      .filter((input) => /shipmentDate/i.test(`${input.id || ""} ${input.name || ""}`));
    const controls = Array.from(document.querySelectorAll('select, input:not([type="hidden"])'));
    const findVisibleControl = (token) => controls.find((control) => (
      isVisible(control)
      && (String(control.id || "") === token || String(control.getAttribute("name") || "") === token)
    ));
    const findOption = (select, expected) => Array.from(select.options || []).find((option) => (
      String(option.value || "").trim() === expected
      || String(option.textContent || "").trim().replace(/^0+(?=\d)/, "") === expected
    ));

    for (const dateCodeInput of dateCodeInputs) {
      const dateCodeToken = String(dateCodeInput.id || dateCodeInput.name || "");
      const base = dateCodeToken.replace(/_dateCode$/i, "");
      if (!base) continue;
      const dateTimeBase = `${base}_eventDateTimeInTZ`;
      const monthControl = findVisibleControl(`${dateTimeBase}_month`);
      const dayControl = findVisibleControl(`${dateTimeBase}_day`);
      const yearControl = findVisibleControl(`${dateTimeBase}_year`);
      if (!(monthControl instanceof HTMLSelectElement)
        || !(dayControl instanceof HTMLSelectElement)
        || !(yearControl instanceof HTMLSelectElement)) {
        continue;
      }

      const monthOption = findOption(monthControl, month);
      const dayOption = findOption(dayControl, day);
      const yearOption = findOption(yearControl, year);
      if (!monthOption || !dayOption || !yearOption) {
        return {
          ...emptyResult,
          found: true,
          monthValue: String(monthControl.value || ""),
          dayValue: String(dayControl.value || ""),
          yearValue: String(yearControl.value || ""),
        };
      }

      // Populate the complete triplet before firing Infor's inline change handlers.
      monthControl.value = monthOption.value;
      dayControl.value = dayOption.value;
      yearControl.value = yearOption.value;
      monthOption.selected = true;
      dayOption.selected = true;
      yearOption.selected = true;
      for (const control of [monthControl, dayControl, yearControl]) {
        control.dispatchEvent(new Event("input", { bubbles: true }));
        control.dispatchEvent(new Event("change", { bubbles: true }));
      }
      if (typeof window.syncDateValue === "function") {
        window.syncDateValue(dateTimeBase);
      }

      const fullStringControl = Array.from(document.querySelectorAll('input[type="hidden"]'))
        .find((input) => String(input.id || input.name || "") === `${dateTimeBase}fullString`);
      const fullStringValue = String(fullStringControl?.value || "").trim();
      const expectedFullString = `${month}/${day}/${year}`;
      const fullStringMatch = fullStringValue.match(/^0*(\d{1,2})\/0*(\d{1,2})\/0*(\d{4})(?:\D.*)?$/);
      const controlsMatch = Number(monthControl.value) === Number(month)
        && Number(dayControl.value) === Number(day)
        && Number(yearControl.value) === Number(year);
      const fullStringMatches = !fullStringControl || Boolean(
        fullStringMatch
        && Number(fullStringMatch[1]) === Number(month)
        && Number(fullStringMatch[2]) === Number(day)
        && Number(fullStringMatch[3]) === Number(year)
      );
      const result = {
        found: true,
        applied: controlsMatch && fullStringMatches,
        monthValue: String(monthControl.value || ""),
        dayValue: String(dayControl.value || ""),
        yearValue: String(yearControl.value || ""),
        fullStringValue,
        expectedFullString,
      };
      return result;
    }
    return emptyResult;
  }, {
    rawDateCode: dateCode,
    rawParts: issueDateParts,
  }).catch(() => ({
    found: false,
    applied: false,
    monthValue: "",
    dayValue: "",
    yearValue: "",
    fullStringValue: "",
  }));
}

async function isCreateShipmentSummaryReady(page) {
  const issueDateSelectors = getCreateShipmentIssueDateSelectors();
  const issueDateControlsVisible = await Promise.all([
    page.locator(issueDateSelectors.month).first().isVisible().catch(() => false),
    page.locator(issueDateSelectors.day).first().isVisible().catch(() => false),
    page.locator(issueDateSelectors.year).first().isVisible().catch(() => false),
  ]).then((items) => items.every(Boolean)).catch(() => false);
  if (issueDateControlsVisible) {
    return true;
  }

  return page.evaluate(() => {
    const normalize = (value) => String(value || "").replace(/\s+/g, " ").trim().toLowerCase();
    const isVisible = (element) => {
      if (!element) return false;
      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== "none"
        && style.visibility !== "hidden"
        && rect.width > 0
        && rect.height > 0;
    };
    const text = normalize(document.body?.innerText || "");
    if (!text.includes("packing list - summary")) {
      return false;
    }
    const labels = Array.from(document.querySelectorAll("label,td,th,span,font,div"))
      .filter((element) => isVisible(element) && normalize(element.textContent) === "issue date");
    return labels.some((label) => findVisibleControlsForLabel(label, "select", 3).length >= 3);

    function findVisibleControlsForLabel(label, selector, count) {
      const labelRect = label.getBoundingClientRect();
      const sameRowControls = Array.from(document.querySelectorAll(selector))
        .filter(isVisible)
        .filter((control) => {
          const rect = control.getBoundingClientRect();
          return rect.top <= labelRect.bottom + 34
            && rect.bottom >= labelRect.top - 18
            && rect.left > labelRect.left;
        })
        .sort((left, right) => left.getBoundingClientRect().left - right.getBoundingClientRect().left);
      if (sameRowControls.length >= count) {
        return sameRowControls;
      }

      const row = label.closest("tr");
      if (row) {
        return Array.from(row.querySelectorAll(selector)).filter(isVisible);
      }
      return [];
    }
  }).catch(() => false);
}

function getCreateShipmentIssueDateSelectors() {
  return {
    month: [
      "#PackingManifest_issueDate_month",
      "select[name=\"PackingManifest_issueDate_month\"]",
      "select[id*=\"issueDate\" i][id$=\"_month\" i]",
      "select[name*=\"issueDate\" i][name$=\"_month\" i]",
      "input[id*=\"issueDate\" i][id$=\"_month\" i]:not([type=\"hidden\"])",
      "input[name*=\"issueDate\" i][name$=\"_month\" i]:not([type=\"hidden\"])",
    ].join(", "),
    day: [
      "#PackingManifest_issueDate_day",
      "select[name=\"PackingManifest_issueDate_day\"]",
      "select[id*=\"issueDate\" i][id$=\"_day\" i]",
      "select[name*=\"issueDate\" i][name$=\"_day\" i]",
      "input[id*=\"issueDate\" i][id$=\"_day\" i]:not([type=\"hidden\"])",
      "input[name*=\"issueDate\" i][name$=\"_day\" i]:not([type=\"hidden\"])",
    ].join(", "),
    year: [
      "#PackingManifest_issueDate_year",
      "select[name=\"PackingManifest_issueDate_year\"]",
      "select[id*=\"issueDate\" i][id$=\"_year\" i]",
      "select[name*=\"issueDate\" i][name$=\"_year\" i]",
      "input[id*=\"issueDate\" i][id$=\"_year\" i]:not([type=\"hidden\"])",
      "input[name*=\"issueDate\" i][name$=\"_year\" i]:not([type=\"hidden\"])",
    ].join(", "),
  };
}

async function applyCreateShipmentDateWithRetry(page, options) {
  const timeoutMs = Math.max(1000, Number(options?.timeoutMs || config.navigationTimeoutMs || 45000));
  const startedAt = Date.now();
  const requiredStablePasses = Math.max(2, Number(options?.stablePasses || 2));
  let stablePasses = 0;

  while (Date.now() - startedAt < timeoutMs) {
    const applied = await applyCreateShipmentDateBySelectors(
      page,
      options?.selectors || {},
      options?.issueDateParts,
    ) || await applyCreateShipmentDateByLabel(
      page,
      options?.labels || [],
      options?.issueDateParts,
    );
    if (applied) {
      stablePasses += 1;
      if (stablePasses >= requiredStablePasses) {
        return true;
      }
    } else {
      stablePasses = 0;
    }
    await page.waitForTimeout(250).catch(() => {});
  }

  return false;
}

async function applyCreateShipmentDateBySelectors(page, selectors, issueDateParts) {
  const monthSelect = page.locator(selectors.month).first();
  const daySelect = page.locator(selectors.day).first();
  const yearSelect = page.locator(selectors.year).first();
  const visible = await Promise.all([
    monthSelect.isVisible().catch(() => false),
    daySelect.isVisible().catch(() => false),
    yearSelect.isVisible().catch(() => false),
  ]).then((items) => items.every(Boolean)).catch(() => false);
  if (!visible) {
    return false;
  }

  const candidates = getCreateShipmentDateOptionCandidates(issueDateParts);
  const monthApplied = await setCreateShipmentSelectByCandidates(monthSelect, candidates.month);
  if (!monthApplied) {
    return false;
  }
  const dayApplied = await setCreateShipmentSelectByCandidates(daySelect, candidates.day);
  if (!dayApplied) {
    return false;
  }
  return setCreateShipmentSelectByCandidates(yearSelect, candidates.year);
}

function getCreateShipmentDateOptionCandidates(issueDateParts) {
  const monthShortNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const monthLongNames = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];
  const month = Number(issueDateParts?.month || 0);
  const day = Number(issueDateParts?.day || 0);
  const year = Number(issueDateParts?.year || 0);
  return {
    month: [
      String(month),
      String(month).padStart(2, "0"),
      monthShortNames[month - 1],
      monthLongNames[month - 1],
    ],
    day: [String(day), String(day).padStart(2, "0")],
    year: [String(year)],
  };
}

async function setCreateShipmentSelectByCandidates(locator, candidates) {
  return locator.evaluate((control, rawCandidates) => {
    const normalize = (value) => String(value || "").replace(/\s+/g, " ").trim().toLowerCase();
    const normalizedCandidates = new Set(rawCandidates.map(normalize).filter(Boolean));
    if (control instanceof HTMLSelectElement) {
      const option = Array.from(control.options || []).find((item) => (
        normalizedCandidates.has(normalize(item.value))
        || normalizedCandidates.has(normalize(item.label))
        || normalizedCandidates.has(normalize(item.textContent))
      ));
      if (!option) {
        return false;
      }
      control.value = option.value;
      option.selected = true;
      control.dispatchEvent(new Event("input", { bubbles: true }));
      control.dispatchEvent(new Event("change", { bubbles: true }));
      return control.selectedIndex >= 0 && control.value === option.value;
    }

    if (!(control instanceof HTMLInputElement)) {
      return false;
    }
    const targetValue = rawCandidates.map((item) => String(item || "").trim()).find(Boolean) || "";
    if (!targetValue) {
      return false;
    }
    const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    if (valueSetter) {
      valueSetter.call(control, targetValue);
    } else {
      control.value = targetValue;
    }
    control.dispatchEvent(new Event("input", { bubbles: true }));
    control.dispatchEvent(new Event("change", { bubbles: true }));
    control.blur();
    return normalizedCandidates.has(normalize(control.value));
  }, candidates).catch(() => false);
}

async function applyCreateShipmentDateByLabel(page, labels, issueDateParts) {
  return page.evaluate(({ labels: rawLabels, issueDateParts: rawParts }) => {
    const monthShortNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const monthLongNames = [
      "January",
      "February",
      "March",
      "April",
      "May",
      "June",
      "July",
      "August",
      "September",
      "October",
      "November",
      "December",
    ];
    const normalize = (value) => String(value || "").replace(/\s+/g, " ").trim().toLowerCase();
    const labels = rawLabels.map(normalize).filter(Boolean);
    const month = Number(rawParts.month || 0);
    const day = Number(rawParts.day || 0);
    const year = Number(rawParts.year || 0);
    const label = findVisibleLabel(labels);
    if (!label || !month || !day || !year) {
      return false;
    }

    const controls = findVisibleControlsForLabel(
      label,
      'select, input:not([type="hidden"]):not([type="button"]):not([type="submit"])',
      3,
    ).slice(0, 3);
    if (controls.length < 3) {
      return false;
    }

    const monthValues = [
      String(month),
      String(month).padStart(2, "0"),
      monthShortNames[month - 1],
      monthLongNames[month - 1],
    ];
    const dayValues = [String(day), String(day).padStart(2, "0")];
    const yearValues = [String(year)];
    const ok = setControlByCandidates(controls[0], monthValues)
      && setControlByCandidates(controls[1], dayValues)
      && setControlByCandidates(controls[2], yearValues);
    return ok;

    function findVisibleLabel(targetLabels) {
      return Array.from(document.querySelectorAll("label,td,th,span,font,div"))
        .find((element) => {
          if (!isVisible(element)) return false;
          const text = normalize(element.textContent);
          return targetLabels.some((target) => text === target);
        }) || Array.from(document.querySelectorAll("label,td,th,span,font,div"))
        .find((element) => {
          if (!isVisible(element)) return false;
          const text = normalize(element.textContent);
          return targetLabels.some((target) => text.includes(target) && text.length <= target.length + 8);
        });
    }

    function findVisibleControlsForLabel(labelElement, selector, count) {
      const labelRect = labelElement.getBoundingClientRect();
      const sameLineControls = Array.from(document.querySelectorAll(selector))
        .filter(isVisible)
        .filter((control) => {
          const rect = control.getBoundingClientRect();
          return rect.top <= labelRect.bottom + 34
            && rect.bottom >= labelRect.top - 18
            && rect.left > labelRect.left;
        })
        .sort((left, right) => left.getBoundingClientRect().left - right.getBoundingClientRect().left);
      if (sameLineControls.length >= count) {
        return sameLineControls;
      }

      const roots = [
        labelElement.closest("tr"),
        labelElement.parentElement,
        labelElement.parentElement?.parentElement,
      ].filter(Boolean);
      for (const root of roots) {
        const controls = Array.from(root.querySelectorAll(selector)).filter(isVisible);
        if (controls.length >= count) {
          return controls;
        }
      }
      return [];
    }

    function setControlByCandidates(control, candidates) {
      const normalizedCandidates = new Set(candidates.map(normalize).filter(Boolean));
      let selectApplied = false;
      if (control instanceof HTMLSelectElement) {
        const option = Array.from(control.options || []).find((item) => (
          normalizedCandidates.has(normalize(item.value))
          || normalizedCandidates.has(normalize(item.label))
          || normalizedCandidates.has(normalize(item.textContent))
        ));
        if (!option) {
          return false;
        }
        control.value = option.value;
        option.selected = true;
        selectApplied = true;
      } else if (control instanceof HTMLInputElement) {
        const targetValue = candidates.map((item) => String(item || "").trim()).find(Boolean) || "";
        if (!targetValue) {
          return false;
        }
        const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        if (valueSetter) {
          valueSetter.call(control, targetValue);
        } else {
          control.value = targetValue;
        }
      } else {
        return false;
      }
      control.dispatchEvent(new Event("input", { bubbles: true }));
      control.dispatchEvent(new Event("change", { bubbles: true }));
      control.blur();
      return selectApplied
        ? control.selectedIndex >= 0
        : normalizedCandidates.has(normalize(control.value));
    }

    function isVisible(element) {
      if (!element) return false;
      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== "none"
        && style.visibility !== "hidden"
        && rect.width > 0
        && rect.height > 0;
    }
  }, { labels, issueDateParts }).catch(() => false);
}

async function collectCreateShipmentSummaryDiagnostics(page) {
  return page.evaluate(() => {
    const normalize = (value) => String(value || "").replace(/\s+/g, " ").trim();
    const isVisible = (element) => {
      if (!element) return false;
      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== "none"
        && style.visibility !== "hidden"
        && rect.width > 0
        && rect.height > 0;
    };
    const labels = Array.from(document.querySelectorAll("label,td,th,span,font,div"))
      .filter(isVisible)
      .map((element) => normalize(element.textContent))
      .filter((text) => /issue date/i.test(text) && text.length <= 80)
      .slice(0, 12);
    const selects = Array.from(document.querySelectorAll("select"))
      .filter(isVisible)
      .map((element) => ({
        id: String(element.id || ""),
        name: String(element.getAttribute("name") || ""),
        value: String(element.value || ""),
        options: Array.from(element.options || []).slice(0, 6).map((option) => ({
          value: String(option.value || ""),
          text: normalize(option.textContent),
        })),
      }))
      .filter((item) => /date|month|day|year/i.test(`${item.id} ${item.name}`))
      .slice(0, 20);
    return {
      title: document.title,
      url: window.location.href,
      hasSummaryHeading: /packing list\s*-\s*summary/i.test(document.body?.innerText || ""),
      issueDateLabels: labels,
      dateSelects: selects,
    };
  }).catch((error) => ({
    error: error instanceof Error ? error.message : String(error || "diagnostic failed"),
  }));
}

async function fillCreateShipmentInputByLabel(page, labels, value) {
  return page.evaluate(({ labels: rawLabels, value: rawValue }) => {
    const normalize = (input) => String(input || "").replace(/\s+/g, " ").trim().toLowerCase();
    const labels = rawLabels.map(normalize).filter(Boolean);
    const label = Array.from(document.querySelectorAll("label,td,th,span,font,div"))
      .find((element) => {
        if (!isVisible(element)) return false;
        const text = normalize(element.textContent);
        return labels.some((target) => text === target);
      }) || Array.from(document.querySelectorAll("label,td,th,span,font,div"))
      .find((element) => {
        if (!isVisible(element)) return false;
        const text = normalize(element.textContent);
        return labels.some((target) => text.includes(target) && text.length <= target.length + 8);
      });
    if (!label) {
      return false;
    }

    const input = findVisibleControlsForLabel(label, 'input:not([type="hidden"]), textarea', 1)[0];
    if (!input) {
      return false;
    }
    input.focus();
    const inputPrototype = input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
    const valueSetter = Object.getOwnPropertyDescriptor(inputPrototype, "value")?.set;
    if (valueSetter) {
      valueSetter.call(input, rawValue);
    } else {
      input.value = rawValue;
    }
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    input.blur();
    return String(input.value || "") === String(rawValue || "");

    function findVisibleControlsForLabel(labelElement, selector, count) {
      const labelRect = labelElement.getBoundingClientRect();
      const sameLineControls = Array.from(document.querySelectorAll(selector))
        .filter(isVisible)
        .filter((control) => {
          const rect = control.getBoundingClientRect();
          return rect.top <= labelRect.bottom + 34
            && rect.bottom >= labelRect.top - 18
            && rect.left > labelRect.left;
        })
        .sort((left, right) => left.getBoundingClientRect().left - right.getBoundingClientRect().left);
      if (sameLineControls.length >= count) {
        return sameLineControls;
      }

      const row = labelElement.closest("tr");
      if (row) {
        const controls = Array.from(row.querySelectorAll(selector)).filter(isVisible);
        if (controls.length >= count) {
          return controls;
        }
      }
      return [];
    }

    function isVisible(element) {
      if (!element) return false;
      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== "none"
        && style.visibility !== "hidden"
        && rect.width > 0
        && rect.height > 0;
    }
  }, { labels, value }).catch(() => false);
}

async function readCreateShipmentInputByLabel(page, labels) {
  return page.evaluate((rawLabels) => {
    const normalize = (input) => String(input || "").replace(/\s+/g, " ").trim().toLowerCase();
    const targets = rawLabels.map(normalize).filter(Boolean);
    const isVisible = (element) => {
      if (!element) return false;
      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== "none"
        && style.visibility !== "hidden"
        && rect.width > 0
        && rect.height > 0;
    };
    const labels = Array.from(document.querySelectorAll("label,td,th,span,font,div"));
    const label = labels.find((element) => (
      isVisible(element)
      && targets.some((target) => normalize(element.textContent) === target)
    )) || labels.find((element) => {
      if (!isVisible(element)) return false;
      const text = normalize(element.textContent);
      return targets.some((target) => text.includes(target) && text.length <= target.length + 8);
    });
    if (!label) {
      return "";
    }

    const labelRect = label.getBoundingClientRect();
    const selector = 'input:not([type="hidden"]), textarea';
    const sameLineInput = Array.from(document.querySelectorAll(selector))
      .filter(isVisible)
      .filter((control) => {
        const rect = control.getBoundingClientRect();
        return rect.top <= labelRect.bottom + 34
          && rect.bottom >= labelRect.top - 18
          && rect.left > labelRect.left;
      })
      .sort((left, right) => left.getBoundingClientRect().left - right.getBoundingClientRect().left)[0];
    const rowInput = label.closest("tr")
      ? Array.from(label.closest("tr").querySelectorAll(selector)).find(isVisible)
      : null;
    return String((sameLineInput || rowInput)?.value || "");
  }, labels).catch(() => "");
}

async function applyCreateShipmentOriginDeclaration(page, createShipmentBatch) {
  if (!createShipmentBatch?.fillOriginDeclaration) {
    return {
      enabled: false,
      filled: false,
      reason: "disabled",
    };
  }

  const changeEquipmentId = String(createShipmentBatch?.changeEquipmentId || "").trim();
  const decision = await resolveCreateShipmentOriginDeclarationDecision(page, createShipmentBatch);
  const remark = String(decision?.remark || "").trim();
  if (!remark) {
    log("Skipped Create Shipment origin declaration because remark is empty.", {
      changeEquipmentId,
      poNo: decision?.poNo || "",
      source: decision?.source || "",
    });
    return {
      enabled: true,
      filled: false,
      poNo: decision?.poNo || "",
      remark: "",
      source: decision?.source || "",
      reason: "remark is empty",
    };
  }

  const declarationText = buildOriginDeclarationText(remark);
  const fillResult = await fillAndVerifyCreateShipmentOriginDeclaration(
    page,
    declarationText,
    {
      changeEquipmentId,
      poNo: decision.poNo || "",
    },
  );

  log("Applied Create Shipment origin declaration.", {
    changeEquipmentId,
    poNo: decision.poNo || "",
    remark,
    statementOnOriginFilled: fillResult.statementOnOriginFilled,
    packingListNotesFilled: fillResult.packingListNotesFilled,
    fillAttempts: fillResult.attempts,
    source: decision.source || "",
  });

  return {
    enabled: true,
    filled: true,
    poNo: decision.poNo || "",
    remark,
    text: declarationText,
    source: decision.source || "",
    statementOnOriginFilled: fillResult.statementOnOriginFilled,
    packingListNotesFilled: fillResult.packingListNotesFilled,
    fillAttempts: fillResult.attempts,
  };
}

async function fillAndVerifyCreateShipmentOriginDeclaration(page, value, context = {}) {
  const expectedValue = String(value || "");
  let verification = {
    statementOnOriginFilled: false,
    packingListNotesFilled: false,
  };

  for (let attempt = 1; attempt <= CREATE_SHIPMENT_ORIGIN_DECLARATION_FILL_ATTEMPTS; attempt += 1) {
    const statementTextarea = await resolveStatementOnOriginTextarea(page);
    const notesTextarea = page.locator("textarea[name=\"PackingManifest_notes\"]").first();

    await fillCreateShipmentTextarea(statementTextarea, expectedValue, "Statement On Origin");
    await page.waitForTimeout(120).catch(() => {});
    await fillCreateShipmentTextarea(notesTextarea, expectedValue, "Packing List Notes");
    await page.waitForTimeout(250).catch(() => {});

    verification = await readCreateShipmentOriginDeclarationState(page, expectedValue);
    if (verification.statementOnOriginFilled && verification.packingListNotesFilled) {
      await page.waitForTimeout(250).catch(() => {});
      const stableVerification = await readCreateShipmentOriginDeclarationState(page, expectedValue);
      if (stableVerification.statementOnOriginFilled && stableVerification.packingListNotesFilled) {
        return {
          ...stableVerification,
          attempts: attempt,
        };
      }
      verification = stableVerification;
    }

    log("Create Shipment origin declaration verification failed; retrying.", {
      changeEquipmentId: String(context?.changeEquipmentId || ""),
      poNo: String(context?.poNo || ""),
      attempt,
      maxAttempts: CREATE_SHIPMENT_ORIGIN_DECLARATION_FILL_ATTEMPTS,
      statementOnOriginFilled: verification.statementOnOriginFilled,
      packingListNotesFilled: verification.packingListNotesFilled,
    });
  }

  const missingFields = [];
  if (!verification.statementOnOriginFilled) {
    missingFields.push("Statement On Origin");
  }
  if (!verification.packingListNotesFilled) {
    missingFields.push("Packing List Notes");
  }
  const poLabel = String(context?.poNo || "").trim();
  throw new Error(
    `Create Shipment${poLabel ? ` PO ${poLabel}` : ""}: ${missingFields.join(" / ")} 未保存完整 remark 声明，已重试 ${CREATE_SHIPMENT_ORIGIN_DECLARATION_FILL_ATTEMPTS} 次。`,
  );
}

async function readCreateShipmentOriginDeclarationState(page, expectedValue) {
  const statementTextarea = await resolveStatementOnOriginTextarea(page);
  const notesTextarea = page.locator("textarea[name=\"PackingManifest_notes\"]").first();
  const [statementValue, notesValue] = await Promise.all([
    statementTextarea.inputValue().catch(() => ""),
    notesTextarea.inputValue().catch(() => ""),
  ]);
  return {
    statementOnOriginFilled: statementValue === expectedValue,
    packingListNotesFilled: notesValue === expectedValue,
  };
}

async function resolveStatementOnOriginTextarea(page) {
  const exactLocator = page.locator(
    "#PackingManifest_reference__26_propertyValue, textarea[name=\"PackingManifest_reference__26_propertyValue\"]",
  ).first();
  if (await exactLocator.isVisible().catch(() => false)) {
    return exactLocator;
  }

  const dynamicName = await page.evaluate(() => {
    const hiddenInput = Array.from(document.querySelectorAll('input[type="hidden"]'))
      .find((input) => String(input?.value || "").trim() === "StatementOnOrigin"
        && /PackingManifest_reference__\d+_propertyKey/.test(String(input?.name || "")));
    const keyName = String(hiddenInput?.name || "");
    return keyName ? keyName.replace(/_propertyKey$/, "_propertyValue") : "";
  }).catch(() => "");

  if (dynamicName) {
    return page.locator(`textarea[name="${escapeCssAttributeValue(dynamicName)}"]`).first();
  }

  return exactLocator;
}

function escapeCssAttributeValue(value) {
  return String(value || "").replace(/\\/g, "\\\\").replace(/"/g, "\\\"");
}

async function fillCreateShipmentTextarea(locator, value, label) {
  await locator.waitFor({ state: "visible", timeout: config.navigationTimeoutMs });
  await locator.scrollIntoViewIfNeeded().catch(() => {});
  await locator.focus();
  await locator.fill(String(value || ""));
  await locator.evaluate((node) => {
    node.dispatchEvent(new Event("input", { bubbles: true }));
    node.dispatchEvent(new Event("change", { bubbles: true }));
    node.blur();
  });
  log(`Filled ${label}.`);
}

async function resolveCreateShipmentOriginDeclarationDecision(page, createShipmentBatch) {
  const targetPairs = Array.isArray(createShipmentBatch?.targetPairs)
    ? createShipmentBatch.targetPairs
    : [];
  const pairsWithRemark = targetPairs
    .map((item) => ({
      rowIndex: Number(item?.rowIndex || 0),
      poNo: String(item?.poNo || "").trim(),
      remark: String(item?.originDeclarationRemark || "").trim(),
    }))
    .filter((item) => item.poNo);
  const visiblePoNo = await detectCreateShipmentSummaryPoNo(page, pairsWithRemark.map((item) => item.poNo));

  if (visiblePoNo) {
    const match = pairsWithRemark.find((item) => item.poNo === visiblePoNo);
    if (match) {
      return {
        poNo: match.poNo,
        remark: match.remark,
        source: `visible PO ${visiblePoNo}`,
      };
    }
  }

  const nonEmptyRemarks = Array.from(new Set(
    pairsWithRemark.map((item) => item.remark).filter(Boolean),
  ));
  if (nonEmptyRemarks.length === 1) {
    return {
      poNo: pairsWithRemark.find((item) => item.remark === nonEmptyRemarks[0])?.poNo || "",
      remark: nonEmptyRemarks[0],
      source: "single remark in selected PO rows",
    };
  }

  const firstRemarkPair = pairsWithRemark.find((item) => item.remark);
  if (firstRemarkPair) {
    return {
      poNo: firstRemarkPair.poNo,
      remark: firstRemarkPair.remark,
      source: nonEmptyRemarks.length > 1
        ? "first remark in selected Create Shipment batch"
        : "first selected PO row",
    };
  }

  return {
    poNo: pairsWithRemark[0]?.poNo || "",
    remark: "",
    source: "empty remark",
  };
}

async function detectCreateShipmentSummaryPoNo(page, candidatePoNos = []) {
  const candidates = Array.from(new Set(
    (Array.isArray(candidatePoNos) ? candidatePoNos : [])
      .map((value) => String(value || "").trim())
      .filter(Boolean),
  ));
  if (candidates.length === 0) {
    return "";
  }

  return page.evaluate(({ poNos }) => {
    const normalize = (value) => String(value || "").replace(/\s+/g, " ").trim();
    const bodyText = normalize(document.body?.innerText || "");
    const quickLinksText = normalize(
      Array.from(document.querySelectorAll(".quicklinks, #quickLinks, [class*=\"Quick\"], [class*=\"quick\"], table"))
        .map((element) => element.textContent || "")
        .join(" "),
    );
    const texts = [quickLinksText, bodyText].filter(Boolean);
    for (const text of texts) {
      for (const poNo of poNos) {
        const escaped = poNo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        if (new RegExp(`\\bOrder\\s+${escaped}\\b`, "i").test(text)) {
          return poNo;
        }
      }
    }

    const mentioned = poNos.filter((poNo) => bodyText.includes(poNo));
    return mentioned.length === 1 ? mentioned[0] : "";
  }, {
    poNos: candidates,
  }).catch(() => "");
}

function buildOriginDeclarationText(remark) {
  return `The exporter (XO TEX INDUSTRIAL CO., LTD) (KHREXL001901907590) of the products covered by this document declares that, except where otherwise clearly indicated, these products are of Cambodia preferential origin according to rules of origin of the Generalized System of Preferences of the European Union and that the origin criterion met is(${String(remark || "").trim()})`;
}

async function inspectInforNexusTransientGatewayPage(page) {
  const [title, bodyText] = await Promise.all([
    safePageTitle(page),
    page.evaluate(() => String(document.body?.innerText || "").slice(0, 5000)).catch(() => ""),
  ]);
  const combinedText = `${title}\n${bodyText}`;
  if (!isTransientInforNexusGatewayText(combinedText)) {
    return null;
  }
  return {
    status: extractTransientInforNexusGatewayStatus(combinedText),
    title,
    bodyPreview: bodyText.replace(/\s+/g, " ").trim().slice(0, 240),
    url: safePageUrl(page),
  };
}

function buildInforNexusGatewayPageError(context, gatewayInfo = {}) {
  const status = Number(gatewayInfo?.status || 0);
  const error = new Error(
    `${String(context || "Infor Nexus page").trim()}: transient Infor Nexus gateway response${status ? ` (HTTP ${status})` : ""}.`,
  );
  error.retryable = true;
  error.httpStatus = status;
  error.gatewayInfo = gatewayInfo;
  return error;
}

function getInforNexusPackByScanUrl() {
  try {
    return new URL("/en/trade/PackByScan", String(config.loginUrl || "https://network.infornexus.com")).toString();
  } catch {
    return "https://network.infornexus.com/en/trade/PackByScan";
  }
}

async function openPrintScanShipPageWithRetry(page, options = {}) {
  const context = String(options?.context || "open Print-Scan-Ship").trim();
  try {
    await clickLocator(page.locator("#navmenu__applications").first(), "Applications");
    await clickLocator(
      page.locator("#navmenu__inprogressmanifestsprintscanship").first(),
      "Print-Scan-Ship",
    );
    await page.waitForURL(/\/en\/trade\/PackByScan/, { timeout: config.navigationTimeoutMs });
    const gatewayInfo = await inspectInforNexusTransientGatewayPage(page);
    if (gatewayInfo) {
      throw buildInforNexusGatewayPageError(context, gatewayInfo);
    }
    const sideLink = page.locator([
      'div.sidepanellinks a[href="#Shipment%20Scan"]',
      'div.sidepanellinks a[href="#Create%20Shipment"]',
      'div.sidepanellinks a[href="#Create Shipment"]',
    ].join(", ")).first();
    await sideLink.waitFor({ state: "visible", timeout: config.navigationTimeoutMs });
    await page.waitForTimeout(config.postLoginWaitMs).catch(() => {});
    return {
      recovered: false,
      url: safePageUrl(page),
    };
  } catch (error) {
    if (isClosedTargetError(error)) {
      throw error;
    }
    const gatewayInfo = error?.gatewayInfo || await inspectInforNexusTransientGatewayPage(page);
    log("Opening Print-Scan-Ship failed; refreshing the business page.", {
      context,
      gatewayStatus: Number(gatewayInfo?.status || 0),
      error: error instanceof Error ? error.message : String(error || ""),
      currentUrl: safePageUrl(page),
    });
    await Promise.resolve(options?.onProgress?.(
      "Infor Nexus 页面暂时无响应，正在刷新 Print-Scan-Ship 后继续",
      {
        phase: "page-recovery",
        status: Number(gatewayInfo?.status || 0),
      },
    )).catch(() => {});
    const recoveryResult = await recoverInforNexusPackByScanPage(page, {
      context,
      forceReload: true,
      gatewayInfo,
    });
    await page.waitForTimeout(config.postLoginWaitMs).catch(() => {});
    return recoveryResult;
  }
}

async function recoverInforNexusPackByScanPage(page, options = {}) {
  const context = String(options?.context || "Infor Nexus PackByScan recovery").trim();
  const packByScanUrl = getInforNexusPackByScanUrl();
  let lastError = null;
  let lastGateway = options?.gatewayInfo || await inspectInforNexusTransientGatewayPage(page);

  for (let attempt = 1; attempt <= CREATE_SHIPMENT_SUMMARY_PAGE_RECOVERY_ATTEMPTS; attempt += 1) {
    const retryDelayMs = attempt === 1 ? 0 : getInforNexusRetryDelayMs(attempt - 1);
    if (retryDelayMs > 0) {
      await delayMsWithPage(page, retryDelayMs);
    }

    try {
      const currentUrl = safePageUrl(page);
      const canReloadCurrentPage = /\/en\/trade\/PackByScan/i.test(currentUrl);
      const response = canReloadCurrentPage && options?.forceReload
        ? await page.reload({
          waitUntil: "domcontentloaded",
          timeout: Math.min(config.navigationTimeoutMs, 12000),
        })
        : await page.goto(packByScanUrl, {
          waitUntil: "domcontentloaded",
          timeout: Math.min(config.navigationTimeoutMs, 12000),
        });
      await page.waitForTimeout(450).catch(() => {});
      const responseStatus = Number(response?.status?.() || 0);
      const gatewayInfo = await inspectInforNexusTransientGatewayPage(page);
      if (isRetryableInforNexusHttpStatus(responseStatus) || gatewayInfo) {
        lastGateway = gatewayInfo || {
          status: responseStatus,
          title: await safePageTitle(page),
          bodyPreview: "",
          url: safePageUrl(page),
        };
        lastError = buildInforNexusGatewayPageError(context, lastGateway);
        log("Infor Nexus PackByScan refresh still returned a transient response.", {
          context,
          attempt,
          maxAttempts: CREATE_SHIPMENT_SUMMARY_PAGE_RECOVERY_ATTEMPTS,
          httpStatus: Number(lastGateway?.status || responseStatus || 0),
          currentUrl: safePageUrl(page),
        });
        continue;
      }

      const sideLink = page.locator([
        'div.sidepanellinks a[href="#Shipment%20Scan"]',
        'div.sidepanellinks a[href="#Create%20Shipment"]',
        'div.sidepanellinks a[href="#Create Shipment"]',
      ].join(", ")).first();
      await sideLink.waitFor({
        state: "visible",
        timeout: Math.min(config.navigationTimeoutMs, 10000),
      });
      await showAutomationBadge(page, {
        title: "Shipping 自动化",
        message: `${context} 页面已刷新，继续原流程`,
        details: {
          phase: "page-recovered",
        },
      });
      log("Recovered Infor Nexus PackByScan page.", {
        context,
        attempt,
        currentUrl: safePageUrl(page),
      });
      return {
        recovered: true,
        attempt,
        url: safePageUrl(page),
      };
    } catch (error) {
      lastError = error;
      if (isClosedTargetError(error)) {
        throw error;
      }
      log("Infor Nexus PackByScan refresh attempt failed.", {
        context,
        attempt,
        maxAttempts: CREATE_SHIPMENT_SUMMARY_PAGE_RECOVERY_ATTEMPTS,
        error: error instanceof Error ? error.message : String(error || ""),
      });
    }
  }

  const status = Number(lastGateway?.status || 0);
  const detail = lastError instanceof Error ? lastError.message : String(lastError || "");
  throw new Error(
    `${context}: Infor Nexus page remained unavailable after ${CREATE_SHIPMENT_SUMMARY_PAGE_RECOVERY_ATTEMPTS} refresh attempts${status ? ` (HTTP ${status})` : ""}. ${detail}`.trim(),
  );
}

async function recoverCreateShipmentSummaryPage(page, createShipmentBatch, options = {}) {
  const changeEquipmentId = String(createShipmentBatch?.changeEquipmentId || "").trim();
  const currentUrl = safePageUrl(page);
  const summaryUrl = [
    options?.summaryUrl,
    createShipmentBatch?.summaryPageUrl,
    currentUrl,
  ].map((item) => String(item || "").trim()).find(isCreateShipmentPreviewPageUrl) || "";
  if (!summaryUrl) {
    throw new Error(`Create Shipment ${changeEquipmentId}: Summary page cannot be refreshed because its URL is missing.`);
  }
  createShipmentBatch.summaryPageUrl = summaryUrl;

  let lastError = null;
  let lastGateway = options?.gatewayInfo || await inspectInforNexusTransientGatewayPage(page);
  for (let attempt = 1; attempt <= CREATE_SHIPMENT_SUMMARY_PAGE_RECOVERY_ATTEMPTS; attempt += 1) {
    const retryDelayMs = attempt === 1 ? 0 : getInforNexusRetryDelayMs(attempt - 1);
    await notifyCreateShipmentPreviewPdfProgress(
      options,
      `Create Shipment 设备 ${changeEquipmentId} 页面暂时不可用，正在刷新恢复（${attempt}/${CREATE_SHIPMENT_SUMMARY_PAGE_RECOVERY_ATTEMPTS}）`,
      {
        phase: "create-shipment-summary-recovery",
        changeEquipmentId,
        recoveryAttempt: attempt,
        maxRecoveryAttempts: CREATE_SHIPMENT_SUMMARY_PAGE_RECOVERY_ATTEMPTS,
        retryDelayMs,
        status: Number(lastGateway?.status || 0),
      },
    );
    if (retryDelayMs > 0) {
      await delayMsWithPage(page, retryDelayMs);
    }

    try {
      const response = safePageUrl(page) === summaryUrl
        ? await page.reload({
          waitUntil: "domcontentloaded",
          timeout: Math.min(config.navigationTimeoutMs, 12000),
        })
        : await page.goto(summaryUrl, {
          waitUntil: "domcontentloaded",
          timeout: Math.min(config.navigationTimeoutMs, 12000),
        });
      const responseStatus = Number(response?.status?.() || 0);
      const readyStartedAt = Date.now();
      let gatewayInfo = null;
      while (Date.now() - readyStartedAt < 8000) {
        gatewayInfo = await inspectInforNexusTransientGatewayPage(page);
        if (gatewayInfo) {
          break;
        }
        const errorText = await getVisibleDialogErrorText(page);
        if (errorText && CREATE_SHIPMENT_NO_COMMIT_ERROR_PATTERN.test(errorText)) {
          await dismissVisibleMessageDialog(page).catch(() => false);
        }
        if (await isCreateShipmentSummaryReady(page)) {
          createShipmentBatch.summaryPageUrl = safePageUrl(page);
          await notifyCreateShipmentPreviewPdfProgress(
            options,
            `Create Shipment 设备 ${changeEquipmentId} 页面已恢复，正在核对并补填资料`,
            {
              phase: "create-shipment-summary-recovered",
              changeEquipmentId,
              recoveryAttempt: attempt,
            },
          );
          log("Recovered Create Shipment Summary page after refresh.", {
            changeEquipmentId,
            summaryUrl,
            attempt,
          });
          return {
            recovered: true,
            summaryUrl,
            recoveryAttempt: attempt,
          };
        }
        await page.waitForTimeout(250).catch(() => {});
      }

      if (isRetryableInforNexusHttpStatus(responseStatus) || gatewayInfo) {
        lastGateway = gatewayInfo || {
          status: responseStatus,
          title: await safePageTitle(page),
          bodyPreview: "",
          url: safePageUrl(page),
        };
        lastError = buildInforNexusGatewayPageError(
          `Create Shipment ${changeEquipmentId} Summary`,
          lastGateway,
        );
        continue;
      }
      lastError = new Error(`Create Shipment ${changeEquipmentId}: Summary controls were not ready after refresh.`);
    } catch (error) {
      lastError = error;
      if (isClosedTargetError(error)) {
        throw error;
      }
      if (!isRetryableInforNexusError(error) && !/Summary controls were not ready/i.test(String(error?.message || ""))) {
        log("Create Shipment Summary refresh failed; retrying the refresh only.", {
          changeEquipmentId,
          attempt,
          error: error instanceof Error ? error.message : String(error || ""),
        });
      }
    }
  }

  const status = Number(lastGateway?.status || 0);
  const detail = lastError instanceof Error ? lastError.message : String(lastError || "");
  throw new Error(
    `Create Shipment ${changeEquipmentId}: Summary page remained unavailable after ${CREATE_SHIPMENT_SUMMARY_PAGE_RECOVERY_ATTEMPTS} refresh attempts${status ? ` (HTTP ${status})` : ""}. ${detail}`.trim(),
  );
}

function isCreateShipmentPreviewPageUrl(value) {
  try {
    const url = new URL(String(value || ""));
    return /\/en\/trade\/PackingManifest$/i.test(url.pathname)
      && Boolean(String(url.searchParams.get("key") || "").trim());
  } catch {
    return false;
  }
}

async function recoverCreateShipmentPreviewPage(page, createShipmentBatch, options = {}) {
  const changeEquipmentId = String(createShipmentBatch?.changeEquipmentId || "").trim();
  const currentUrl = safePageUrl(page);
  const previewUrl = [
    options?.previewUrl,
    createShipmentBatch?.previewPageUrl,
    currentUrl,
  ].map((item) => String(item || "").trim()).find(isCreateShipmentPreviewPageUrl) || "";
  if (!previewUrl) {
    throw new Error(`Create Shipment ${changeEquipmentId}: transient Infor Nexus page could not be recovered because the Preview URL is missing.`);
  }
  createShipmentBatch.previewPageUrl = previewUrl;

  let lastError = null;
  let lastGateway = options?.gatewayInfo || await inspectInforNexusTransientGatewayPage(page);
  for (let recoveryAttempt = 1; recoveryAttempt <= CREATE_SHIPMENT_PREVIEW_PAGE_RECOVERY_ATTEMPTS; recoveryAttempt += 1) {
    const retryDelayMs = recoveryAttempt === 1
      ? 0
      : getInforNexusRetryDelayMs(recoveryAttempt - 1);
    const statusLabel = Number(lastGateway?.status || 0) || "gateway";
    await notifyCreateShipmentPreviewPdfProgress(
      options,
      retryDelayMs > 0
        ? `Infor Nexus 暂时返回 ${statusLabel}，${Math.ceil(retryDelayMs / 1000)} 秒后恢复 Preview 页面（${recoveryAttempt}/${CREATE_SHIPMENT_PREVIEW_PAGE_RECOVERY_ATTEMPTS}）`
        : `Infor Nexus 暂时返回 ${statusLabel}，正在立即恢复 Preview 页面（${recoveryAttempt}/${CREATE_SHIPMENT_PREVIEW_PAGE_RECOVERY_ATTEMPTS}）`,
      {
        phase: "preview-page-recovery",
        status: Number(lastGateway?.status || 0),
        recoveryAttempt,
        maxRecoveryAttempts: CREATE_SHIPMENT_PREVIEW_PAGE_RECOVERY_ATTEMPTS,
        retryDelayMs,
      },
    );
    if (retryDelayMs > 0) {
      await delayMsWithPage(page, retryDelayMs);
    }

    try {
      const response = await page.goto(previewUrl, {
        waitUntil: "domcontentloaded",
        timeout: Math.min(config.navigationTimeoutMs, 10000),
      });
      await page.waitForTimeout(400).catch(() => {});
      const responseStatus = Number(response?.status?.() || 0);
      const gatewayInfo = await inspectInforNexusTransientGatewayPage(page);
      if (isRetryableInforNexusHttpStatus(responseStatus) || gatewayInfo) {
        lastGateway = gatewayInfo || {
          status: responseStatus,
          title: await safePageTitle(page),
          bodyPreview: "",
          url: safePageUrl(page),
        };
        lastError = new Error(`Infor Nexus Preview HTTP ${responseStatus || lastGateway.status || "gateway"}`);
        log("Create Shipment Preview page recovery still returned a transient gateway response.", {
          changeEquipmentId,
          previewUrl,
          recoveryAttempt,
          maxRecoveryAttempts: CREATE_SHIPMENT_PREVIEW_PAGE_RECOVERY_ATTEMPTS,
          httpStatus: responseStatus || lastGateway.status || 0,
        });
        continue;
      }

      if (await isCreateShipmentPreviewDetailPage(page)) {
        await notifyCreateShipmentPreviewPdfProgress(
          options,
          "Infor Nexus Preview 页面已恢复，继续下载 PDF",
          {
            phase: "preview-page-recovered",
            recoveryAttempt,
            maxRecoveryAttempts: CREATE_SHIPMENT_PREVIEW_PAGE_RECOVERY_ATTEMPTS,
          },
        );
        log("Recovered Create Shipment Preview page after a transient gateway response.", {
          changeEquipmentId,
          previewUrl,
          recoveryAttempt,
        });
        return {
          recovered: true,
          previewUrl,
          recoveryAttempt,
        };
      }

      lastError = new Error(`Create Shipment ${changeEquipmentId}: Preview page reloaded but required controls were not ready.`);
    } catch (error) {
      lastError = error;
      if (!isRetryableInforNexusError(error)) {
        throw error;
      }
      log("Create Shipment Preview page recovery request failed transiently.", {
        changeEquipmentId,
        previewUrl,
        recoveryAttempt,
        maxRecoveryAttempts: CREATE_SHIPMENT_PREVIEW_PAGE_RECOVERY_ATTEMPTS,
        error: error instanceof Error ? error.message : String(error || ""),
      });
    }
  }

  const status = Number(lastGateway?.status || 0);
  const error = lastError instanceof Error ? lastError.message : String(lastError || "");
  throw new Error(
    `Create Shipment ${changeEquipmentId}: Infor Nexus Preview page remained unavailable after ${CREATE_SHIPMENT_PREVIEW_PAGE_RECOVERY_ATTEMPTS} retries${status ? ` (HTTP ${status})` : ""}. ${error}`.trim(),
  );
}

async function delayMsWithPage(page, timeoutMs) {
  const delay = Math.max(0, Number(timeoutMs || 0));
  if (page?.waitForTimeout) {
    await page.waitForTimeout(delay).catch(() => delayMs(delay));
    return;
  }
  await delayMs(delay);
}

async function clickCreateShipmentPreviewStep(page, createShipmentBatch, options = {}) {
  const changeEquipmentId = String(createShipmentBatch?.changeEquipmentId || "").trim();
  const previewLink = page.locator("a[href*=\"jumpToStep('Review')\"]").first();
  const timeoutMs = Math.min(config.navigationTimeoutMs, 45000);
  const startedAt = Date.now();

  if (await isCreateShipmentPreviewDetailPage(page)) {
    createShipmentBatch.previewPageUrl = safePageUrl(page);
    log("Create Shipment Preview step already open.", {
      changeEquipmentId,
      currentTitle: await safePageTitle(page),
      currentUrl: safePageUrl(page),
    });
    return;
  }

  const currentUrl = safePageUrl(page);
  const currentGatewayInfo = isCreateShipmentPreviewPageUrl(currentUrl)
    ? await inspectInforNexusTransientGatewayPage(page)
    : null;
  if (currentGatewayInfo) {
    createShipmentBatch.previewPageUrl = currentUrl;
    await recoverCreateShipmentPreviewPage(page, createShipmentBatch, {
      onProgress: options?.onProgress,
      previewUrl: currentUrl,
      gatewayInfo: currentGatewayInfo,
    });
    return;
  }

  await previewLink.waitFor({ state: "visible", timeout: config.navigationTimeoutMs });
  await previewLink.scrollIntoViewIfNeeded().catch(() => {});
  const previewUrlPromise = page.waitForURL(/\/en\/trade\/PackingManifest(?:[?#]|$)/i, {
    timeout: timeoutMs,
  }).catch(() => null);
  await forceClickLocator(previewLink, "Create Shipment Preview step");

  while (Date.now() - startedAt < timeoutMs) {
    const errorText = await getVisibleDialogErrorText(page);
    if (errorText) {
      throw new Error(`Create Shipment ${changeEquipmentId}: ${errorText}`);
    }

    const currentTitle = await safePageTitle(page);
    const currentUrl = safePageUrl(page);
    const detailReady = await isCreateShipmentPreviewDetailPage(page);
    const urlReady = /\/en\/trade\/PackingManifest(?:[?#]|$)/i.test(currentUrl);
    const titleReady = /Packing List - Preview/i.test(currentTitle) || /^Preview$/i.test(currentTitle);
    const gatewayInfo = urlReady
      ? await inspectInforNexusTransientGatewayPage(page)
      : null;
    if (gatewayInfo) {
      createShipmentBatch.previewPageUrl = currentUrl;
      await recoverCreateShipmentPreviewPage(page, createShipmentBatch, {
        onProgress: options?.onProgress,
        previewUrl: currentUrl,
        gatewayInfo,
      });
      return;
    }
    if (detailReady || titleReady || urlReady) {
      if (isCreateShipmentPreviewPageUrl(currentUrl)) {
        createShipmentBatch.previewPageUrl = currentUrl;
      }
      log("Create Shipment moved to Preview step.", {
        changeEquipmentId,
        currentTitle,
        currentUrl,
        detailReady,
        titleReady,
        urlReady,
      });
      await Promise.race([
        previewUrlPromise,
        delayMs(1000),
      ]);
      await page.waitForLoadState("domcontentloaded", { timeout: Math.min(timeoutMs, 10000) }).catch(() => {});
      await page.waitForTimeout(500).catch(() => {});
      return;
    }

    await page.waitForTimeout(250).catch(() => {});
  }

  throw new Error(`Create Shipment ${changeEquipmentId}: Preview step did not open after clicking Preview.`);
}

async function downloadCreateShipmentPreviewPdf(page, createShipmentBatch, options = {}) {
  if (!createShipmentBatch?.downloadPreviewPdf) {
    return {
      enabled: false,
      ok: false,
      reason: "disabled",
    };
  }

  const changeEquipmentId = String(createShipmentBatch?.changeEquipmentId || "").trim();
  const downloadAttempt = Math.max(1, Number(options?.attempt || 1));
  const downloadDirectory = String(createShipmentBatch?.previewPdfDownloadDirectory || "").trim();
  if (!downloadDirectory) {
    throw new Error(`Create Shipment ${changeEquipmentId}: Preview PDF 保存目录为空。`);
  }

  await mkdir(downloadDirectory, { recursive: true });
  const initialGatewayInfo = await inspectInforNexusTransientGatewayPage(page);
  if (initialGatewayInfo) {
    await recoverCreateShipmentPreviewPage(page, createShipmentBatch, {
      onProgress: options?.onProgress,
      gatewayInfo: initialGatewayInfo,
    });
  }
  const initialPdfInfo = await deriveCreateShipmentPreviewPdfUrlFromPage(page).catch(() => null);
  const fileName = nextAvailableFileNameSync(
    downloadDirectory,
    buildCreateShipmentPreviewPdfFileName(createShipmentBatch, initialPdfInfo || {}),
  );
  const filePath = path.join(downloadDirectory, fileName);

  try {
    let result = null;
    if (
      createShipmentBatch?.preferDirectPreviewPdfRequest
      && initialPdfInfo?.pdfUrl
      && !createShipmentBatch?.previewPdfDirectRequestExhausted
    ) {
      result = await fetchAndSaveCreateShipmentPreviewPdf({
        context: page.context(),
        fileName,
        filePath,
        pdfUrl: initialPdfInfo.pdfUrl,
        referer: safePageUrl(page),
        downloadAttempt,
        fetchAttempts: CREATE_SHIPMENT_PREVIEW_PDF_FETCH_ATTEMPTS,
        requestTimeoutMs: 10000,
        source: "preview-page-direct-request",
        onRetry: async (retryInfo) => {
          const statusLabel = Number(retryInfo?.httpStatus || 0) || "network";
          await notifyCreateShipmentPreviewPdfProgress(
            options,
            `Infor Nexus PDF 服务暂时返回 ${statusLabel}，${Math.ceil(Number(retryInfo?.retryDelayMs || 0) / 1000)} 秒后重试（${retryInfo?.nextAttempt}/${retryInfo?.maxAttempts}）`,
            {
              phase: "preview-pdf-request-retry",
              ...retryInfo,
            },
          );
        },
      }).catch(async (error) => {
        createShipmentBatch.previewPdfDirectRequestExhausted = true;
        log("Create Shipment direct Preview PDF request failed; falling back to View PDF.", {
          changeEquipmentId,
          poNos: createShipmentBatch?.poNos || [],
          attempt: downloadAttempt,
          pdfUrl: initialPdfInfo.pdfUrl,
          error: error instanceof Error ? error.message : String(error || ""),
        });
        const gatewayInfo = await inspectInforNexusTransientGatewayPage(page);
        if (gatewayInfo) {
          await recoverCreateShipmentPreviewPage(page, createShipmentBatch, {
            onProgress: options?.onProgress,
            gatewayInfo,
          });
        }
        await notifyCreateShipmentPreviewPdfProgress(
          options,
          "\u76f4\u63a5\u8bf7\u6c42\u672a\u6210\u529f\uff0c\u6b63\u5728\u4f7f\u7528 View PDF \u5907\u7528\u65b9\u5f0f",
          { attempt: downloadAttempt },
        );
        return null;
      });
    }

    let toolbarError = null;
    if (!result) {
      if (createShipmentBatch?.preferDirectPreviewPdfRequest && !initialPdfInfo?.pdfUrl) {
        await notifyCreateShipmentPreviewPdfProgress(
          options,
          "\u672a\u8bc6\u522b\u5230 PDF \u5730\u5740\uff0c\u6b63\u5728\u4f7f\u7528 View PDF \u5907\u7528\u65b9\u5f0f",
          { attempt: downloadAttempt },
        );
      }
      try {
        result = await downloadCreateShipmentPreviewPdfFromToolbar(page, createShipmentBatch, {
          fileName,
          filePath,
          downloadAttempt,
        });
      } catch (error) {
        toolbarError = error;
        log("Create Shipment Preview Print/PDF menu download failed; checking iframe fallback.", {
          changeEquipmentId,
          poNos: createShipmentBatch?.poNos || [],
          attempt: downloadAttempt,
          error: error instanceof Error ? error.message : String(error || ""),
        });
      }
    }

    if (!result) {
      const pdfInfo = await waitForCreateShipmentPreviewPdfFrame(page, createShipmentBatch, {
        allowPageUrlFallback: false,
      }).catch(() => null);
      if (pdfInfo?.pdfUrl) {
        result = await fetchAndSaveCreateShipmentPreviewPdf({
          context: page.context(),
          fileName,
          filePath,
          pdfUrl: pdfInfo.pdfUrl,
          referer: safePageUrl(page),
          downloadAttempt,
        });
      }
    }

    if (!result && toolbarError) {
      throw toolbarError;
    }

    log("Downloaded Create Shipment Preview PDF.", {
      changeEquipmentId,
      poNos: createShipmentBatch?.poNos || [],
      attempt: downloadAttempt,
      fetchAttempt: result.fetchAttempt || 1,
      fileName: result.fileName,
      filePath: result.filePath,
      pdfUrl: result.pdfUrl,
      source: result.downloadSource,
      size: result.size,
    });
    return result;
  } finally {
    await closeCreateShipmentPreviewPdfModal(page).catch(() => {});
  }
}

async function downloadCreateShipmentPreviewPdfFromToolbar(page, createShipmentBatch, options = {}) {
  const changeEquipmentId = String(createShipmentBatch?.changeEquipmentId || "").trim();
  const {
    fileName,
    filePath,
    downloadAttempt = 1,
  } = options;
  const context = page.context();
  const originalUrl = safePageUrl(page);
  let popup = null;

  const pdfResponsePromise = context.waitForEvent("response", (response) => (
    isLikelyCreateShipmentPreviewPdfResponse(response)
  ), {
    timeout: Math.min(XINLONGTAI_PREVIEW_PDF_WAIT_MS, 10000),
  }).catch(() => null);
  const mainDownloadPromise = page.waitForEvent("download", {
    timeout: Math.min(XINLONGTAI_PREVIEW_PDF_WAIT_MS, 10000),
  }).catch(() => null);

  const viewPdfItem = await openCreateShipmentPreviewViewPdfMenuItem(page);
  const popupPromise = page.waitForEvent("popup", { timeout: 10000 }).catch(() => null);
  await viewPdfItem.click({ timeout: Math.min(config.navigationTimeoutMs, 8000) });
  const firstPdfSurface = await Promise.race([
    waitForCreateShipmentPreviewPdfFrame(page, createShipmentBatch, {
      allowPageUrlFallback: false,
      timeoutMs: 3000,
    }).then((pdfInfo) => (pdfInfo ? { pdfInfo } : null)).catch(() => null),
    pdfResponsePromise.then((response) => (response ? { response } : null)),
    popupPromise.then((candidate) => (candidate ? { popup: candidate } : null)),
    delayMs(3500).then(() => null),
  ]);
  popup = firstPdfSurface?.popup || null;
  if (popup) {
    await popup.waitForLoadState("domcontentloaded", { timeout: config.navigationTimeoutMs }).catch(() => {});
  }
  const popupDownloadPromise = popup
    ? popup.waitForEvent("download", { timeout: XINLONGTAI_PREVIEW_PDF_WAIT_MS }).catch(() => null)
    : Promise.resolve(null);

  if (firstPdfSurface?.pdfInfo?.pdfUrl) {
    const modalResult = await fetchAndSaveCreateShipmentPreviewPdf({
      context,
      fileName,
      filePath,
      pdfUrl: firstPdfSurface.pdfInfo.pdfUrl,
      referer: originalUrl,
      downloadAttempt,
      source: "preview-modal-iframe-request",
    }).catch((error) => {
      log("Create Shipment Preview modal iframe request failed; continuing with viewer fallbacks.", {
        changeEquipmentId,
        poNos: createShipmentBatch?.poNos || [],
        pdfUrl: firstPdfSurface.pdfInfo.pdfUrl,
        error: error instanceof Error ? error.message : String(error || ""),
      });
      return null;
    });
    if (modalResult) {
      await closeCreateShipmentPreviewPopup(page, popup, originalUrl);
      return modalResult;
    }
  }

  const response = firstPdfSurface?.response || await Promise.race([
    pdfResponsePromise,
    delayMs(2500).then(() => null),
  ]);
  if (response) {
    const responseUrl = response.url();
    if (responseUrl && !/^blob:/i.test(responseUrl)) {
      const requestResult = await fetchAndSaveCreateShipmentPreviewPdf({
        context,
        fileName,
        filePath,
        pdfUrl: responseUrl,
        referer: originalUrl,
        downloadAttempt,
        source: "pdf-response-request",
      }).catch((error) => {
        log("Create Shipment Preview response URL request failed; trying response body fallback.", {
          changeEquipmentId,
          poNos: createShipmentBatch?.poNos || [],
          responseUrl,
          error: error instanceof Error ? error.message : String(error || ""),
        });
        return null;
      });
      if (requestResult) {
        await closeCreateShipmentPreviewPopup(page, popup, originalUrl);
        return requestResult;
      }
    }

    const responseResult = await trySaveCreateShipmentPreviewPdfResponse({
      context,
      fileName,
      filePath,
      response,
      downloadAttempt,
    });
    if (responseResult) {
      await closeCreateShipmentPreviewPopup(page, popup, originalUrl);
      return responseResult;
    }
  }

  const pdfViewerPage = popup || page;
  if (pdfViewerPage) {
    await waitForCreateShipmentPdfViewerSurface(pdfViewerPage, 5000);
    const embedSrc = await findCreateShipmentPdfEmbedSource(pdfViewerPage, 8000);
    if (embedSrc && embedSrc !== "about:blank") {
      const pdfUrl = new URL(embedSrc, pdfViewerPage.url()).toString();
      const fetchResult = await fetchAndSaveCreateShipmentPreviewPdf({
        context,
        fileName,
        filePath,
        pdfUrl,
        referer: pdfViewerPage.url(),
        downloadAttempt,
        source: "pdf-embed-src",
      }).catch(() => null);
      if (fetchResult) {
        await closeCreateShipmentPreviewPopup(page, popup, originalUrl);
        return fetchResult;
      }
    }

    const viewerDownload = await triggerCreateShipmentPdfViewerSaveDownload(pdfViewerPage, config);
    if (viewerDownload) {
      const downloadResult = await saveCreateShipmentPreviewPdfDownload(
        viewerDownload,
        filePath,
        fileName,
        "pdf-viewer-save-button",
        downloadAttempt,
      );
      await closeCreateShipmentPreviewPopup(page, popup, originalUrl);
      return downloadResult;
    }
  }

  const lateDownload = await Promise.race([
    mainDownloadPromise,
    popupDownloadPromise,
    delayMs(3000).then(() => null),
  ]);
  if (lateDownload) {
    const downloadResult = await saveCreateShipmentPreviewPdfDownload(
      lateDownload,
      filePath,
      fileName,
      "playwright-download-fallback",
      downloadAttempt,
    );
    await closeCreateShipmentPreviewPopup(page, popup, originalUrl);
    return downloadResult;
  }

  await closeCreateShipmentPreviewPopup(page, popup, originalUrl);
  throw new Error(`Create Shipment ${changeEquipmentId}: 已点击 Print / PDF -> View PDF，但未捕获到可保存的 PDF。`);
}

async function openCreateShipmentPreviewPdfModalFromDetailPageIfNeeded(page, createShipmentBatch) {
  if (await hasVisibleCreateShipmentPreviewPdfModal(page)) {
    return false;
  }

  if (!await isCreateShipmentPreviewDetailPage(page)) {
    return false;
  }

  const changeEquipmentId = String(createShipmentBatch?.changeEquipmentId || "").trim();
  const viewPdfItem = await openCreateShipmentPreviewViewPdfMenuItem(page);
  await viewPdfItem.click({ timeout: Math.min(config.navigationTimeoutMs, 8000) }).catch(async () => {
    await forceClickLocator(viewPdfItem, "Create Shipment Preview View PDF menu item");
  });
  log("Clicked Create Shipment Preview Print/PDF -> View PDF.", {
    changeEquipmentId,
    currentUrl: safePageUrl(page),
  });
  return true;
}

async function isCreateShipmentPreviewDetailPage(page) {
  return page.evaluate(() => {
    let url = null;
    try {
      url = new URL(window.location.href || "");
    } catch {
      return false;
    }

    if (!/\/en\/trade\/PackingManifest$/i.test(url.pathname)) {
      return false;
    }

    const key = String(url.searchParams.get("key") || "").trim();
    if (!key) {
      return false;
    }

    const bodyText = String(document.body?.innerText || "");
    return /Packing List\s*-\s*Preview/i.test(bodyText)
      || /Print\s*\/\s*PDF/i.test(bodyText)
      || Boolean(document.querySelector('button[title="Print / PDF"], a[href*="loadPDF"]'));
  }).catch(() => false);
}

async function waitForCreateShipmentPreviewPdfFrame(page, createShipmentBatch, options = {}) {
  const changeEquipmentId = String(createShipmentBatch?.changeEquipmentId || "").trim();
  const requestedTimeoutMs = Number(options?.timeoutMs || 0);
  const timeoutMs = Math.max(250, Math.min(
    requestedTimeoutMs > 0 ? requestedTimeoutMs : XINLONGTAI_PREVIEW_PDF_WAIT_MS,
    config.navigationTimeoutMs,
    XINLONGTAI_PREVIEW_PDF_WAIT_MS,
  ));
  const startedAt = Date.now();
  const allowPageUrlFallback = options?.allowPageUrlFallback !== false;

  while (Date.now() - startedAt < timeoutMs) {
    const info = await page.evaluate(() => {
      const isVisible = (element) => {
        if (!element) return false;
        const style = window.getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        return style.display !== "none"
          && style.visibility !== "hidden"
          && rect.width > 0
          && rect.height > 0;
      };
      const iframe = Array.from(document.querySelectorAll('div.modal.is-active iframe[src*="PackingManifestPDF.jsp"], div.modal.is-visible iframe[src*="PackingManifestPDF.jsp"], iframe[src*="PackingManifestPDF.jsp"]'))
        .find((candidate) => isVisible(candidate) || isVisible(candidate.closest(".modal")));
      if (!iframe) {
        return null;
      }
      const rawSrc = iframe.getAttribute("src") || "";
      if (!rawSrc) {
        return null;
      }
      const modal = iframe.closest(".modal");
      return {
        pdfUrl: new URL(rawSrc.replace(/&amp;/g, "&"), window.location.href).toString(),
        iframeSrc: rawSrc,
        modalId: modal?.id || "",
        source: "preview-iframe",
      };
    }).catch(() => null);

    if (info?.pdfUrl) {
      return info;
    }

    if (allowPageUrlFallback) {
      const currentPagePdfInfo = await deriveCreateShipmentPreviewPdfUrlFromPage(page);
      if (currentPagePdfInfo?.pdfUrl) {
        return currentPagePdfInfo;
      }
    }

    await page.waitForTimeout(250).catch(() => {});
  }

  throw new Error(`Create Shipment ${changeEquipmentId}: Preview 页面已打开，但未找到 Packing Manifest PDF 弹窗 iframe。请确认已点击 Print / PDF -> View PDF。`);
}

async function deriveCreateShipmentPreviewPdfUrlFromPage(page) {
  return page.evaluate(() => {
    const cleanHref = (value) => String(value || "")
      .replace(/&amp;/g, "&")
      .replace(/\\u0026/g, "&")
      .replace(/\\\//g, "/")
      .replace(/\\"/g, "\"")
      .replace(/\\'/g, "'")
      .trim()
      .replace(/\\+$/g, "")
      .replace(/["']+$/g, "")
      .trim();
    const candidates = [];
    const pushText = (text) => {
      const value = String(text || "");
      if (value) {
        candidates.push(value);
      }
    };

    try {
      if (typeof window.loadPDF === "function") {
        pushText(String(window.loadPDF));
      }
    } catch {
      // Continue with DOM/script scan.
    }

    for (const script of Array.from(document.scripts || [])) {
      pushText(script.textContent || "");
    }
    for (const element of Array.from(document.querySelectorAll("a[href], button, input"))) {
      pushText(element.getAttribute("href") || "");
      pushText(element.getAttribute("onclick") || "");
      pushText(element.outerHTML || "");
    }

    for (const text of candidates) {
      const directUrlMatch = text.match(/PackingManifestPDF\.jsp\?[^"'<>\\\s]*/i);
      if (directUrlMatch?.[0]) {
        return {
          pdfUrl: new URL(cleanHref(directUrlMatch[0]), window.location.href).toString(),
          iframeSrc: "",
          modalId: "",
          source: "preview-page-dom-pdf-url",
        };
      }

      const documentPdfMatch = text.match(/loadDocumentPDF\s*\(\s*["']PackingManifest["']\s*,\s*["']?(\d{6,})["']?\s*\)/i);
      if (documentPdfMatch?.[1]) {
        const pdfUrl = new URL("/en/trade/PackingManifestPDF.jsp", window.location.origin);
        pdfUrl.searchParams.set("key", documentPdfMatch[1]);
        pdfUrl.searchParams.set("OrderAssignment", "");
        pdfUrl.searchParams.set("OrderAssignmentTYPE", "");
        return {
          pdfUrl: pdfUrl.toString(),
          iframeSrc: "",
          modalId: "",
          source: "preview-page-load-document-pdf",
        };
      }
    }

    const href = String(window.location.href || "");
    let url = null;
    try {
      url = new URL(href);
    } catch {
      return null;
    }

    if (!/\/en\/trade\/PackingManifest$/i.test(url.pathname)) {
      return null;
    }

    const key = String(url.searchParams.get("key") || "").trim();
    if (!key) {
      return null;
    }

    const pdfUrl = new URL("/en/trade/PackingManifestPDF.jsp", url.origin);
    pdfUrl.searchParams.set("key", key);
    pdfUrl.searchParams.set("OrderAssignment", "");
    pdfUrl.searchParams.set("OrderAssignmentTYPE", "");
    return {
      pdfUrl: pdfUrl.toString(),
      iframeSrc: "",
      modalId: "",
      source: "preview-page-key",
    };
  }).catch(() => null);
}

async function openCreateShipmentPreviewViewPdfMenuItem(page) {
  const existingItem = await findVisibleCreateShipmentViewPdfMenuItem(page);
  if (existingItem) {
    return existingItem;
  }

  const printPdfCandidates = [
    page.locator('button[title="Print / PDF"], a[title="Print / PDF"]').first(),
    page.locator("button, a").filter({ hasText: /Print\s*\/\s*PDF/i }).first(),
    page.getByText(/Print\s*\/\s*PDF/i).first(),
  ];
  for (const candidate of printPdfCandidates) {
    if (!await isLocatorVisible(candidate, 1200)) {
      continue;
    }
    await clickCreateShipmentToolbarCandidate(candidate).catch(() => {});
    const item = await findVisibleCreateShipmentViewPdfMenuItem(page);
    if (item) {
      return item;
    }
  }

  const roots = [page, ...page.frames()];
  for (const root of roots) {
    const dropdownCandidates = [
      root.locator('button:has(svg.icon-dropdown), button:has(use[href*="icon-dropdown"])'),
      root.locator('a:has(svg.icon-dropdown), a:has(use[href*="icon-dropdown"])'),
      root.locator(".dropdownArrow, .buttonDropdown, .toolbarDropdown"),
      root.locator("svg.icon-dropdown"),
    ];

    for (const group of dropdownCandidates) {
      const count = Math.min(await group.count().catch(() => 0), 12);
      for (let index = count - 1; index >= 0; index -= 1) {
        const candidate = group.nth(index);
        if (!await isLocatorVisible(candidate, 500)) {
          continue;
        }
        await clickCreateShipmentToolbarCandidate(candidate).catch(() => {});
        const item = await findVisibleCreateShipmentViewPdfMenuItem(page);
        if (item) {
          return item;
        }
      }
    }
  }

  throw new Error("Create Shipment Preview 页面未找到 Print / PDF -> View PDF 菜单项。");
}

async function clickCreateShipmentToolbarCandidate(locator) {
  await locator.click({ timeout: Math.min(config.navigationTimeoutMs, 3000) }).catch(async () => {
    await locator.evaluate((element) => {
      const clickable = element.closest?.("button,a,[role='button'],[onclick]") || element;
      clickable.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, cancelable: true, view: window }));
      clickable.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window }));
      clickable.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, view: window }));
      clickable.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
      if (typeof clickable.click === "function") {
        clickable.click();
      }
    });
  });
  await delayMs(250);
}

async function findVisibleCreateShipmentViewPdfMenuItem(page) {
  for (const root of [page, ...page.frames()]) {
    const candidates = [
      root.locator('a[href="javascript:loadPDF();"]').first(),
      root.locator('a[href*="loadPDF"]').filter({ hasText: /^View PDF$/i }).first(),
      root.locator('a[role="menuitem"], li[role="none"] a, a, button').filter({ hasText: /^View PDF$/i }).first(),
    ];
    for (const item of candidates) {
      if (await isLocatorVisible(item, 800)) {
        return item;
      }
    }
  }
  return null;
}

function isLikelyCreateShipmentPreviewPdfResponse(response) {
  const headers = response.headers();
  const contentType = String(headers["content-type"] || "").toLowerCase();
  const url = String(response.url() || "").toLowerCase();
  return contentType.includes("pdf")
    || url.includes("packingmanifestpdf.jsp")
    || (url.includes("pdf") && (url.includes("packing") || url.includes("manifest") || url.includes("dyncon")));
}

async function waitForCreateShipmentPdfViewerSurface(page, timeoutMs) {
  const deadline = Date.now() + Math.max(Number(timeoutMs || 0), 1000);
  while (Date.now() < deadline) {
    const hasViewer = await page.evaluate(() => {
      const text = String(document.body?.innerText || "");
      return Boolean(document.querySelector('embed[type="application/pdf"], iframe[src*="pdf"], iframe[src*=".pdf"], object[type="application/pdf"]'))
        || /This file has limited permissions|Reopen|View Permissions|Save|Download/i.test(text);
    }).catch(() => false);
    if (hasViewer || resolveCreateShipmentPdfUrlFromViewerUrl(page.url())) {
      return true;
    }
    await page.waitForTimeout(250).catch(() => {});
  }
  return false;
}

async function findCreateShipmentPdfEmbedSource(page, timeoutMs = 1000) {
  const viewerUrlSource = resolveCreateShipmentPdfUrlFromViewerUrl(page.url());
  if (viewerUrlSource) {
    return viewerUrlSource;
  }

  const deadline = Date.now() + Math.max(Number(timeoutMs || 0), 500);
  while (Date.now() < deadline) {
    const src = await page.evaluate(() => {
      const element = Array.from(document.querySelectorAll('embed[type="application/pdf"], object[type="application/pdf"], iframe[src*="pdf"], iframe[src*=".pdf"], iframe[src*="PackingManifestPDF.jsp"]'))
        .find((candidate) => {
          const rawSrc = candidate.getAttribute("src") || candidate.getAttribute("data") || "";
          return rawSrc && rawSrc !== "about:blank";
        });
      return element?.getAttribute("src") || element?.getAttribute("data") || "";
    }).catch(() => "");
    if (src && src !== "about:blank") {
      return src;
    }
    await page.waitForTimeout(300).catch(() => {});
  }
  return "";
}

async function clickCreateShipmentPdfViewerSaveButton(page, config) {
  const selectors = [
    '[title="Save"]',
    '[aria-label="Save"]',
    '[title="Download"]',
    '[aria-label="Download"]',
    "#download",
    "#downloads",
    "cr-icon-button#download",
    'button:has(svg use[href*="save"])',
    'button:has(svg use[href*="download"])',
  ];
  for (const selector of selectors) {
    const locator = page.locator(selector).first();
    if (await isLocatorVisible(locator, 1000)) {
      await locator.click({ timeout: Math.min(config.navigationTimeoutMs, 3000) }).catch(() => {});
      return true;
    }
  }
  return false;
}

async function triggerCreateShipmentPdfViewerSaveDownload(page, config) {
  const downloadPromise = page.waitForEvent("download", {
    timeout: Math.min(XINLONGTAI_PREVIEW_PDF_WAIT_MS, 12000),
  }).catch(() => null);

  const clickedSave = await clickCreateShipmentPdfViewerSaveButton(page, config);
  if (clickedSave) {
    const download = await Promise.race([
      downloadPromise,
      delayMs(1500).then(() => null),
    ]);
    if (download) {
      return download;
    }
  }

  await page.keyboard.press("Control+S").catch(() => {});
  let download = await Promise.race([
    downloadPromise,
    delayMs(1500).then(() => null),
  ]);
  if (download) {
    return download;
  }

  for (const point of await buildCreateShipmentPdfViewerSaveClickPoints(page)) {
    await page.mouse.click(point.x, point.y).catch(() => {});
    download = await Promise.race([
      downloadPromise,
      delayMs(1200).then(() => null),
    ]);
    if (download) {
      return download;
    }
  }

  return Promise.race([downloadPromise, delayMs(2500).then(() => null)]);
}

async function buildCreateShipmentPdfViewerSaveClickPoints(page) {
  const viewport = typeof page.viewportSize === "function"
    ? page.viewportSize()
    : null;
  const viewportSize = viewport || { width: 1280, height: 800 };
  const rects = await page.evaluate(() => Array.from(document.querySelectorAll("body, embed, iframe, div"))
    .map((element) => {
      const rect = element.getBoundingClientRect();
      return {
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
      };
    })
    .filter((rect) => rect.width > 500 && rect.height > 250)
    .sort((a, b) => (a.width * a.height) - (b.width * b.height))
    .slice(0, 6)).catch(() => []);

  const points = [];
  const add = (x, y) => {
    const point = {
      x: Math.max(8, Math.min(Math.round(x), viewportSize.width - 8)),
      y: Math.max(8, Math.min(Math.round(y), viewportSize.height - 8)),
    };
    if (!points.some((item) => Math.abs(item.x - point.x) < 4 && Math.abs(item.y - point.y) < 4)) {
      points.push(point);
    }
  };

  for (const rect of rects) {
    add(rect.right - 88, rect.top + 92);
    add(rect.right - 52, rect.top + 92);
    add(rect.right - 88, rect.top + 118);
  }
  add(viewportSize.width - 90, 118);
  add(viewportSize.width - 280, 118);
  add(1064, 118);
  add(1038, 118);
  return points;
}

function resolveCreateShipmentPdfUrlFromViewerUrl(value) {
  const rawUrl = String(value || "").trim();
  if (!rawUrl) {
    return "";
  }

  let parsed = null;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return /PackingManifestPDF\.jsp/i.test(rawUrl) || /\.pdf(?:[?#]|$)/i.test(rawUrl)
      ? rawUrl
      : "";
  }

  for (const key of ["src", "file", "url", "pdf", "pdfUrl"]) {
    const nested = parsed.searchParams.get(key);
    if (!nested) {
      continue;
    }
    const decoded = safeDecodeCreateShipmentURIComponent(nested);
    if (/PackingManifestPDF\.jsp/i.test(decoded) || /\.pdf(?:[?#]|$)/i.test(decoded)) {
      return decoded;
    }
  }

  if (/^https?:$/i.test(parsed.protocol)
    && (/PackingManifestPDF\.jsp/i.test(rawUrl) || /\.pdf(?:[?#]|$)/i.test(rawUrl))) {
    return rawUrl;
  }

  return "";
}

async function saveCreateShipmentPreviewPdfDownload(download, filePath, fileName, source, downloadAttempt = 1) {
  await download.saveAs(filePath);
  const buffer = await readFile(filePath);
  if (!isPdfBuffer(buffer)) {
    await unlink(filePath).catch(() => {});
    const preview = buffer.toString("utf8", 0, Math.min(buffer.length, 180));
    throw new Error(`浏览器保存的 Preview 文件不是有效 PDF：${fileName} ${preview}`);
  }
  return {
    enabled: true,
    ok: true,
    fileName,
    filePath,
    pdfUrl: typeof download.url === "function" ? download.url() : "",
    downloadSource: source,
    downloadAttempt,
    fetchAttempt: 0,
    size: buffer.length,
  };
}

async function trySaveCreateShipmentPreviewPdfResponse(options) {
  const {
    context,
    fileName,
    filePath,
    response,
    downloadAttempt = 1,
  } = options;
  const buffer = await response.body().catch(() => null);
  if (!buffer) {
    return null;
  }
  if (isPdfBuffer(buffer)) {
    await writeFile(filePath, buffer);
    return {
      enabled: true,
      ok: true,
      fileName,
      filePath,
      pdfUrl: response.url(),
      downloadSource: "pdf-response",
      downloadAttempt,
      fetchAttempt: 0,
      size: buffer.length,
    };
  }

  const embeddedUrl = extractCreateShipmentPdfUrlFromHtml(buffer.toString("utf8"), response.url());
  if (!embeddedUrl) {
    return null;
  }
  return fetchAndSaveCreateShipmentPreviewPdf({
    context,
    fileName,
    filePath,
    pdfUrl: embeddedUrl,
    referer: response.url(),
    downloadAttempt,
    source: "pdf-response-embed-src",
  }).catch(() => null);
}

function extractCreateShipmentPdfUrlFromHtml(html, baseUrl) {
  const variants = [
    String(html || ""),
    htmlDecodeCreateShipment(String(html || "")),
    safeDecodeCreateShipmentURIComponent(String(html || "")),
    htmlDecodeCreateShipment(safeDecodeCreateShipmentURIComponent(String(html || ""))),
  ].filter(Boolean);

  const patterns = [
    /PackingManifestPDF\.jsp\?[^"'<>\\\s]*/i,
    /\bsrc\s*=\s*["']([^"']+\.pdf[^"']*)["']/i,
    /\bsrc\s*=\s*["']([^"']*PackingManifestPDF\.jsp[^"']*)["']/i,
    /\bhref\s*=\s*["']([^"']*PackingManifestPDF\.jsp[^"']*)["']/i,
  ];
  for (const text of variants) {
    for (const pattern of patterns) {
      const match = text.match(pattern);
      const raw = match?.[1] || match?.[0] || "";
      if (raw) {
        return new URL(cleanExtractedCreateShipmentHref(raw), baseUrl).toString();
      }
    }

    const documentPdfMatch = text.match(/loadDocumentPDF\s*\(\s*["']PackingManifest["']\s*,\s*["']?(\d{6,})["']?\s*\)/i);
    if (documentPdfMatch?.[1]) {
      return new URL(
        `PackingManifestPDF.jsp?key=${documentPdfMatch[1]}&OrderAssignment=&OrderAssignmentTYPE=`,
        baseUrl,
      ).toString();
    }
  }
  return "";
}

function cleanExtractedCreateShipmentHref(value) {
  return htmlDecodeCreateShipment(String(value || ""))
    .replace(/\\u0026/g, "&")
    .replace(/\\\//g, "/")
    .replace(/\\"/g, "\"")
    .replace(/\\'/g, "'")
    .trim()
    .replace(/\\+$/g, "")
    .replace(/["']+$/g, "")
    .trim();
}

function safeDecodeCreateShipmentURIComponent(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function htmlDecodeCreateShipment(value) {
  return String(value || "")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

async function closeCreateShipmentPreviewPopup(page, popup, originalUrl) {
  if (popup && popup !== page && !popup.isClosed?.()) {
    await popup.close().catch(() => {});
    return;
  }

  const currentUrl = safePageUrl(page);
  if (originalUrl && currentUrl && currentUrl !== originalUrl && isCreateShipmentPdfViewerUrl(currentUrl)) {
    await page.goto(originalUrl, {
      waitUntil: "domcontentloaded",
      timeout: Math.min(config.navigationTimeoutMs, 10000),
    }).catch(() => {});
  }
}

function isCreateShipmentPdfViewerUrl(value) {
  const url = String(value || "").toLowerCase();
  return url.includes("packingmanifestpdf.jsp")
    || url.includes(".pdf")
    || (url.includes("chrome-extension://") && /src=.*packingmanifest/i.test(url));
}

async function isLocatorVisible(locator, timeoutMs) {
  try {
    await locator.waitFor({ state: "visible", timeout: timeoutMs });
    return true;
  } catch {
    return false;
  }
}

function delayMs(timeoutMs) {
  return new Promise((resolve) => {
    setTimeout(resolve, timeoutMs);
  });
}

async function fetchAndSaveCreateShipmentPreviewPdf(options) {
  const {
    context,
    fileName,
    filePath,
    pdfUrl,
    referer = "",
    downloadAttempt = 1,
    fetchAttempts = CREATE_SHIPMENT_PREVIEW_PDF_FETCH_ATTEMPTS,
    requestTimeoutMs = XINLONGTAI_PREVIEW_PDF_WAIT_MS,
    source = "preview-iframe-request",
    onRetry = null,
  } = options;
  const maxFetchAttempts = Math.max(1, Number(fetchAttempts || 1));
  const requestResult = await runWithInforNexusTransientRetry(
    async (fetchAttempt) => {
      const response = await context.request.get(pdfUrl, {
        headers: {
          Accept: "application/pdf,application/octet-stream,*/*",
          ...(referer ? { Referer: referer } : {}),
        },
        timeout: Math.max(1000, Number(requestTimeoutMs || XINLONGTAI_PREVIEW_PDF_WAIT_MS)),
      });
      const buffer = await response.body();
      if (!response.ok() || !isPdfBuffer(buffer)) {
        const normalizedBuffer = Buffer.from(buffer || []);
        const preview = normalizedBuffer.toString("utf8", 0, Math.min(normalizedBuffer.length, 180));
        const requestError = new Error(
          `Create Shipment Preview PDF request failed: HTTP ${response.status()}; response is not a valid PDF. ${preview}`,
        );
        requestError.httpStatus = Number(response.status() || 0);
        requestError.responsePreview = preview;
        requestError.retryable = isRetryableInforNexusHttpStatus(requestError.httpStatus)
          || isTransientInforNexusGatewayText(preview);
        throw requestError;
      }
      return {
        buffer,
        fetchAttempt,
      };
    },
    {
      maxAttempts: maxFetchAttempts,
      sleep: delayMs,
      onRetry: async (retryInfo) => {
        const details = {
          ...retryInfo,
          pdfUrl,
        };
        log("Create Shipment Preview PDF request failed transiently; retrying.", details);
        if (typeof onRetry === "function") {
          await Promise.resolve(onRetry(details)).catch(() => {});
        }
      },
    },
  );

  await writeFile(filePath, requestResult.buffer);
  return {
    enabled: true,
    ok: true,
    fileName,
    filePath,
    pdfUrl,
    downloadSource: source,
    downloadAttempt,
    fetchAttempt: requestResult.fetchAttempt,
    size: requestResult.buffer.length,
  };
}

async function closeCreateShipmentPreviewPdfModal(page) {
  let closed = false;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const closeButtons = page.locator("#rsModalCloseButton0, div.modal.is-active button.btn-close, div.modal.is-visible button.btn-close, button.btn-close");
    const count = await closeButtons.count().catch(() => 0);
    for (let index = 0; index < Math.min(count, 6); index += 1) {
      const closeButton = closeButtons.nth(index);
      if (!await closeButton.isVisible({ timeout: 300 }).catch(() => false)) {
        continue;
      }
      await closeButton.click({ timeout: 2000 }).catch(async () => {
        await closeButton.evaluate((button) => button.click()).catch(() => {});
      });
      closed = true;
      await page.waitForTimeout(180).catch(() => {});
    }

    if (!await hasVisibleCreateShipmentPreviewPdfModal(page)) {
      return closed;
    }

    await page.keyboard.press("Escape").catch(() => {});
    await page.waitForTimeout(350).catch(() => {});
  }
  return closed;
}

async function hasVisibleCreateShipmentPreviewPdfModal(page) {
  return page.evaluate(() => {
    const isVisible = (element) => {
      if (!element) {
        return false;
      }
      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== "none"
        && style.visibility !== "hidden"
        && rect.width > 0
        && rect.height > 0;
    };

    return Array.from(document.querySelectorAll('div.modal.is-active iframe[src*="PackingManifestPDF.jsp"], div.modal.is-visible iframe[src*="PackingManifestPDF.jsp"], iframe[src*="PackingManifestPDF.jsp"]'))
      .some((iframe) => isVisible(iframe) || isVisible(iframe.closest(".modal")));
  }).catch(() => false);
}

function buildCreateShipmentPreviewPdfFileName(createShipmentBatch, pdfInfo = {}) {
  const invoiceNumber = sanitizePreviewPdfInvoiceNumber(createShipmentBatch?.invoiceNumber);
  if (invoiceNumber) {
    return `preview PL ${invoiceNumber}.pdf`.slice(0, 170);
  }

  const equipmentId = sanitizeFileSegment(createShipmentBatch?.changeEquipmentId || "equipment");
  const poText = Array.isArray(createShipmentBatch?.poNos)
    ? createShipmentBatch.poNos.map((value) => sanitizeFileSegment(value)).filter(Boolean).slice(0, 3).join("-")
    : "";
  const keyMatch = String(pdfInfo?.pdfUrl || "").match(/[?&]key=([^&]+)/i);
  const keyText = keyMatch?.[1] ? sanitizeFileSegment(keyMatch[1]) : "";
  const suffix = [poText, keyText].filter(Boolean).join("-");
  const baseName = `Xinlongtai-Preview-${equipmentId}${suffix ? `-${suffix}` : ""}.pdf`;
  return baseName.slice(0, 170);
}

function sanitizePreviewPdfInvoiceNumber(value) {
  return String(value || "")
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, "-")
    .replace(/\s+/g, " ")
    .replace(/[. ]+$/g, "")
    .slice(0, 120);
}

function nextAvailableFileNameSync(directory, fileName) {
  const parsed = path.parse(fileName || "Xinlongtai-Preview.pdf");
  const baseName = parsed.name || "Xinlongtai-Preview";
  const extension = parsed.ext || ".pdf";
  let candidate = `${baseName}${extension}`;
  let index = 1;
  while (existsSync(path.join(directory, candidate))) {
    candidate = `${baseName}-${index}${extension}`;
    index += 1;
  }
  return candidate;
}

function isPdfBuffer(buffer) {
  return Buffer.from(buffer || []).subarray(0, 4).toString("utf8") === "%PDF";
}

async function reopenPrintScanShipForNextCreateShipmentBatch(page, currentBatch, nextBatch) {
  const currentEquipmentId = String(currentBatch?.changeEquipmentId || "").trim();
  const nextEquipmentId = String(nextBatch?.changeEquipmentId || "").trim();
  await openPrintScanShipPageWithRetry(page, {
    context: `next Create Shipment ${nextEquipmentId}`,
  });

  log("Reopened Print-Scan-Ship for next Create Shipment batch.", {
    currentEquipmentId,
    nextEquipmentId,
    currentUrl: safePageUrl(page),
    currentTitle: await safePageTitle(page),
  });
}

async function clickDialogOk(dialog, label) {
  await clickDialogButton(dialog, label, /^OK$/);
}

async function clickDialogButton(dialog, label, buttonPattern) {
  const candidates = [
    dialog.locator("button.x-btn-text").filter({ hasText: buttonPattern }),
    dialog.locator("td.x-btn-center button").filter({ hasText: buttonPattern }),
    dialog.getByRole("button", { name: buttonPattern }),
  ];
  const startedAt = Date.now();
  const timeoutMs = Math.min(config.navigationTimeoutMs, 8000);
  const clickTimeoutMs = Math.min(config.navigationTimeoutMs, SHIPMENT_BLOCKED_CLICK_TIMEOUT_MS);
  let lastError = null;

  while (Date.now() - startedAt < timeoutMs) {
    for (const locator of candidates) {
      const count = await locator.count().catch(() => 0);
      for (let index = 0; index < Math.min(count, 8); index += 1) {
        const button = locator.nth(index);
        const visible = await button.isVisible().catch(() => false);
        if (!visible) {
          continue;
        }

        const clickAttempts = [
          {
            strategy: "normal",
            run: async () => button.click({ timeout: clickTimeoutMs, noWaitAfter: true }),
          },
          {
            strategy: "force",
            run: async () => button.click({ force: true, timeout: clickTimeoutMs, noWaitAfter: true }),
          },
          {
            strategy: "dom-dispatch",
            run: async () => button.evaluate((node) => {
              node.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, cancelable: true, view: window }));
              node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window }));
              node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, view: window }));
              node.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
            }),
          },
        ];

        for (const attempt of clickAttempts) {
          let clickDispatched = false;
          try {
            await attempt.run();
            clickDispatched = true;
            const hidden = await dialog.waitFor({
              state: "hidden",
              timeout: SHIPMENT_TRANSIENT_DIALOG_WAIT_MS,
            })
              .then(() => true)
              .catch(() => false);
            if (hidden) {
              log(`Clicked ${label} button.`, {
                buttonPattern: String(buttonPattern),
                strategy: attempt.strategy,
              });
              return;
            }
            lastError = new Error(`${label} dialog did not close after ${attempt.strategy} click.`);
            log(`${label} button click did not close dialog.`, {
              buttonPattern: String(buttonPattern),
              strategy: attempt.strategy,
            });
          } catch (error) {
            lastError = error;
          }
          if (clickDispatched) {
            throw lastError;
          }
        }
      }
    }

    await dialogPause(dialog, 250);
  }

  throw lastError || new Error(`${label} button was not found.`);
}

async function forceClickLocator(locator, label) {
  const clickTimeoutMs = Math.min(config.navigationTimeoutMs, SHIPMENT_BLOCKED_CLICK_TIMEOUT_MS);
  const attempts = [
    async () => locator.click({ timeout: clickTimeoutMs, noWaitAfter: true }),
    async () => locator.click({ force: true, timeout: clickTimeoutMs, noWaitAfter: true }),
    async () => locator.evaluate((node) => {
      node.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, cancelable: true, view: window }));
      node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window }));
      node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, view: window }));
      node.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
    }),
  ];

  let lastError = null;
  for (const attempt of attempts) {
    try {
      await attempt();
      return;
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError || new Error(`${label} click failed.`);
}

async function hasVisibleWindowText(page, pattern) {
  return page.evaluate(({ source, flags }) => {
    const matcher = new RegExp(source, flags);
    const isVisible = (element) => {
      if (!element) {
        return false;
      }

      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== "none"
        && style.visibility !== "hidden"
        && rect.width > 0
        && rect.height > 0;
    };

    return Array.from(document.querySelectorAll("div.x-window"))
      .some((element) => isVisible(element) && matcher.test((element.innerText || "").trim()));
  }, {
    source: pattern.source,
    flags: pattern.flags,
  }).catch(() => false);
}

async function getShipmentAutomationQuietState(page) {
  const dialogInfo = await getTopVisibleDialogInfo(page).catch(() => null);
  const processingVisible = await hasVisibleWindowText(page, /processing/i);
  const continueAnywayVisible = dialogInfo?.isMessageDialog
    ? isContinueAnywayDialogText(dialogInfo.text)
    : false;
  return {
    processingVisible,
    visibleDialogId: dialogInfo?.id || "",
    visibleDialogText: String(dialogInfo?.text || "").replace(/\s+/g, " ").trim().slice(0, 180),
    continueAnywayVisible,
  };
}

async function waitForShipmentAutomationQuiet(page, options = {}) {
  const timeoutMs = Math.max(1000, Number(options?.timeoutMs || 5000));
  const quietMs = Math.max(200, Number(options?.quietMs || 600));
  const label = String(options?.label || "shipment automation").trim();
  const startedAt = Date.now();
  let quietSince = 0;
  let lastState = null;

  while (Date.now() - startedAt < timeoutMs) {
    if (options?.dismissTransientDialogs) {
      await dismissShipmentTransientMessageDialogs(page, {
        context: label,
        maxDialogs: 2,
      });
    }
    const state = await getShipmentAutomationQuietState(page);
    lastState = state;
    const quietNow = !state.processingVisible
      && !state.visibleDialogId
      && !state.continueAnywayVisible;
    quietSince = quietNow
      ? (quietSince || Date.now())
      : 0;
    if (quietSince && Date.now() - quietSince >= quietMs) {
      return {
        ok: true,
        waitedMs: Date.now() - startedAt,
      };
    }
    await page.waitForTimeout(150).catch(() => {});
  }

  log("Timed out waiting for shipment automation quiet state.", {
    label,
    waitedMs: Date.now() - startedAt,
    lastState,
  });
  return {
    ok: false,
    waitedMs: Date.now() - startedAt,
    lastState,
  };
}

function buildDesktopUtilityConnectionMessage(metadata = {}) {
  const poNo = String(metadata?.poNo || "").trim();
  const changeEquipmentId = String(metadata?.changeEquipmentId || "").trim();
  const stage = String(metadata?.stage || "Pack-Scan-Ship").trim();
  const operation = String(metadata?.operation || "当前自动化").trim();
  const prefix = poNo
    ? `PO No ${poNo}: `
    : changeEquipmentId
      ? `Create Shipment ${changeEquipmentId}: `
      : "";
  return `${prefix}Infor Nexus 桌面工具连接超时：页面已进入 ${stage}，但没有连上 Desktop Utility，${operation} 无法加载所需设备/包裹数据。请确认 Desktop Utility 正在运行且版本不低于 2.0.1.29。`;
}

function compactBusinessDataState(state = {}) {
  const compact = {};
  const numericFields = [
    "rowCount",
    "matchedPoRowCount",
    "matchedEquipmentRowCount",
    "matchedTargetPairRowCount",
    "matchedTargetRowCount",
    "matchedTargetPairCount",
    "selectedRowCount",
    "packagesSelectedCount",
    "pagingStartIndex",
    "pagingEndIndex",
    "pagingTotalCount",
    "missingTargetPairCount",
  ];

  for (const field of numericFields) {
    if (state?.[field] !== undefined && state?.[field] !== null && state?.[field] !== "") {
      compact[field] = Number(state[field] || 0);
    }
  }

  if (state?.noDataVisible !== undefined) {
    compact.noDataVisible = Boolean(state.noDataVisible);
  }

  const rowSignature = String(state?.rowSignature || "").trim();
  if (rowSignature) {
    compact.rowSignature = rowSignature.slice(0, 240);
  }

  const pagingText = String(state?.pagingText || "").trim();
  if (pagingText) {
    compact.pagingText = pagingText.slice(0, 160);
  }

  return compact;
}

function createBusinessDataEmptyError(message, metadata = {}) {
  const state = compactBusinessDataState(metadata?.state);
  const stateSuffix = Object.keys(state).length > 0
    ? ` State: ${JSON.stringify(state)}`
    : "";
  const error = new Error(`${message}${stateSuffix}`);
  error.code = BUSINESS_DATA_EMPTY_CODE;
  error.businessDataEmpty = true;
  error.businessData = {
    ...metadata,
    state,
  };
  return error;
}

function isBusinessDataEmptyError(error) {
  return Boolean(error?.businessDataEmpty)
    || String(error?.code || "") === BUSINESS_DATA_EMPTY_CODE
    || isBusinessDataEmptyReason(error instanceof Error ? error.message : error);
}

function buildShipmentBusinessDataEmptyError(poNo, state, reason) {
  const normalizedPoNo = String(poNo || "").trim();
  const reasonText = String(reason || "").trim();
  const detail = reasonText ? `（${reasonText}）` : "";
  return createBusinessDataEmptyError(
    `PO No ${normalizedPoNo}: 业务数据为空，Shipment Scan 未查询到可处理的包裹/设备行${detail}。`,
    {
      poNo: normalizedPoNo,
      stage: "Shipment Scan",
      reason: reasonText,
      state,
    },
  );
}

function buildCartonRangeCheckForFailure(poRow, failureReason) {
  const reason = String(failureReason || "").trim();
  return buildCartonRangeCheck(poRow, {
    error: reason || "Shipment Scan 未完成，无法读取浏览器 Range 数据。",
    rangeValues: [],
    rowCount: 0,
    matchedPoRowCount: 0,
    rangeColumnFound: false,
  });
}

function buildCartonRangeCheck(poRow, snapshot = {}) {
  const expectedRaw = poRow?.cartons ?? extractCartonsValue(poRow?.originalRow);
  const expectedCartons = normalizeExpectedCartonCount(expectedRaw);
  const base = {
    rowIndex: Number(poRow?.rowIndex || 0),
    poNo: String(poRow?.poNo || "").trim(),
    expectedCartonsRaw: String(expectedRaw ?? "").trim(),
    expectedCartons,
    browserRangeValues: Array.isArray(snapshot?.rangeValues)
      ? snapshot.rangeValues.map((value) => String(value || "").trim()).filter(Boolean)
      : [],
    browserRangeText: "",
    browserUniqueCartonCount: 0,
    browserCartonNumbers: [],
    missingCartons: [],
    extraCartons: [],
    duplicateCartons: [],
    invalidRangeValues: [],
    rangeMatched: false,
    status: "mismatched",
    reason: "",
    rowCount: Number(snapshot?.rowCount || 0),
    matchedPoRowCount: Number(snapshot?.matchedPoRowCount || 0),
    rangeColumnFound: Boolean(snapshot?.rangeColumnFound),
    warning: "",
  };
  base.browserRangeText = base.browserRangeValues.join(", ");

  if (!base.expectedCartonsRaw) {
    return {
      ...base,
      rangeMatched: null,
      status: "skipped",
      reason: "Excel cartons 为空，未执行箱数校验。",
    };
  }

  if (!expectedCartons) {
    return {
      ...base,
      reason: `Excel cartons 不是有效正整数：${base.expectedCartonsRaw}`,
    };
  }

  const snapshotError = String(snapshot?.error || "").trim();
  if (snapshotError) {
    return {
      ...base,
      reason: isBusinessDataEmptyReason(snapshotError)
        ? "浏览器未查询到该 PO 的 Range 数据，业务数据为空。"
        : `浏览器 Range 读取失败：${snapshotError}`,
    };
  }

  if (base.rowCount === 0 || base.matchedPoRowCount === 0) {
    return {
      ...base,
      reason: "浏览器未查询到该 PO 的 Range 数据。",
    };
  }

  if (!base.rangeColumnFound) {
    return {
      ...base,
      reason: "浏览器结果表未找到 Range 列。",
    };
  }

  if (base.browserRangeValues.length === 0) {
    return {
      ...base,
      reason: "浏览器 Range 为空。",
    };
  }

  const parsed = parseCartonRangeValues(base.browserRangeValues);
  const browserNumberSet = new Set(parsed.numbers);
  const browserCartonNumbers = Array.from(browserNumberSet).sort((left, right) => left - right);
  const expectedNumbers = Array.from({ length: expectedCartons }, (_, index) => index + 1);
  const missingCartons = expectedNumbers.filter((value) => !browserNumberSet.has(value));
  const extraCartons = browserCartonNumbers.filter((value) => value < 1 || value > expectedCartons);
  const duplicateCartons = Array.from(parsed.counts.entries())
    .filter(([, count]) => count > 1)
    .map(([value]) => value)
    .sort((left, right) => left - right);
  const matched = missingCartons.length === 0
    && extraCartons.length === 0
    && parsed.invalidRangeValues.length === 0;
  const reasonParts = [];
  if (parsed.invalidRangeValues.length > 0) {
    reasonParts.push(`Range 格式异常：${parsed.invalidRangeValues.join(", ")}`);
  }
  if (missingCartons.length > 0) {
    reasonParts.push(`缺失箱号：${formatNumberRanges(missingCartons)}`);
  }
  if (extraCartons.length > 0) {
    reasonParts.push(`超出箱号：${formatNumberRanges(extraCartons)}`);
  }

  return {
    ...base,
    browserUniqueCartonCount: browserCartonNumbers.length,
    browserCartonNumbers,
    missingCartons,
    extraCartons,
    duplicateCartons,
    invalidRangeValues: parsed.invalidRangeValues,
    rangeMatched: matched,
    status: matched ? "matched" : "mismatched",
    reason: matched
      ? `匹配：浏览器 Range 覆盖 1-${expectedCartons}。`
      : reasonParts.join("；") || "浏览器 Range 与 Excel cartons 不匹配。",
    warning: duplicateCartons.length > 0
      ? `Range 存在重复/交叉箱号：${formatNumberRanges(duplicateCartons)}`
      : "",
  };
}

function parseCartonRangeValues(rangeValues) {
  const numbers = [];
  const counts = new Map();
  const invalidRangeValues = [];
  const addNumber = (value) => {
    numbers.push(value);
    counts.set(value, Number(counts.get(value) || 0) + 1);
  };

  for (const rawValue of Array.isArray(rangeValues) ? rangeValues : []) {
    const text = String(rawValue || "").trim();
    if (!text) {
      continue;
    }

    const matches = Array.from(text.matchAll(/(\d+)\s*(?:[-~–—]\s*(\d+))?/g));
    if (matches.length === 0) {
      invalidRangeValues.push(text);
      continue;
    }

    const residue = text.replace(/(\d+)\s*(?:[-~–—]\s*(\d+))?/g, "")
      .replace(/[,\s;，；、/|]+/g, "")
      .trim();
    if (residue) {
      invalidRangeValues.push(text);
      continue;
    }

    for (const match of matches) {
      const start = Number(match[1]);
      const end = match[2] ? Number(match[2]) : start;
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) {
        invalidRangeValues.push(match[0]);
        continue;
      }

      for (let value = start; value <= end; value += 1) {
        addNumber(value);
      }
    }
  }

  return {
    numbers,
    counts,
    invalidRangeValues: Array.from(new Set(invalidRangeValues)),
  };
}

function normalizeExpectedCartonCount(value) {
  const raw = String(value ?? "").trim();
  if (!raw) {
    return null;
  }

  const normalized = raw.replace(/,/g, "");
  if (!/^\d+(?:\.0+)?$/.test(normalized)) {
    return null;
  }

  const parsed = Number(normalized);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function formatNumberRanges(values) {
  const sortedValues = Array.from(new Set(
    (Array.isArray(values) ? values : [])
      .map((value) => Number(value))
      .filter((value) => Number.isInteger(value)),
  )).sort((left, right) => left - right);
  const ranges = [];
  for (let index = 0; index < sortedValues.length; index += 1) {
    const start = sortedValues[index];
    let end = start;
    while (index + 1 < sortedValues.length && sortedValues[index + 1] === end + 1) {
      index += 1;
      end = sortedValues[index];
    }
    ranges.push(start === end ? String(start) : `${start}-${end}`);
  }
  return ranges.join(", ");
}

function buildCreateShipmentBusinessDataEmptyError(changeEquipmentId, state, reason) {
  const normalizedChangeEquipmentId = String(changeEquipmentId || "").trim();
  const reasonText = String(reason || "").trim();
  const detail = reasonText ? `（${reasonText}）` : "";
  return createBusinessDataEmptyError(
    `Create Shipment ${normalizedChangeEquipmentId}: 业务数据为空，Create Shipment 未查询到可处理的 PO/设备行${detail}。`,
    {
      changeEquipmentId: normalizedChangeEquipmentId,
      stage: "Create Shipment",
      reason: reasonText,
      state,
    },
  );
}

async function assertNoDesktopUtilityConnectionIssue(page, metadata = {}) {
  const issue = await getDesktopUtilityConnectionIssue(page);
  if (!issue?.detected) {
    return;
  }

  const error = new Error(buildDesktopUtilityConnectionMessage(metadata));
  error.code = DESKTOP_UTILITY_TIMEOUT_CODE;
  error.desktopUtility = issue;
  throw error;
}

async function getDesktopUtilityConnectionIssue(page) {
  return page.evaluate(({ source, flags }) => {
    const matcher = new RegExp(source, flags);
    const normalize = (value) => String(value || "").replace(/\s+/g, " ").trim();
    const isVisible = (element) => {
      if (!element) {
        return false;
      }

      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== "none"
        && style.visibility !== "hidden"
        && rect.width > 0
        && rect.height > 0;
    };

    const candidates = Array.from(document.querySelectorAll("div.x-window, div.x-tip, div.x-layer, div.x-panel, span, td, a"))
      .filter(isVisible)
      .map((element) => normalize(element.innerText || element.textContent))
      .filter(Boolean);
    const matchedText = candidates.find((text) => matcher.test(text))
      || (matcher.test(normalize(document.body?.innerText)) ? normalize(document.body?.innerText) : "");

    return matchedText
      ? { detected: true, text: matchedText.slice(0, 600) }
      : { detected: false, text: "" };
  }, {
    source: DESKTOP_UTILITY_CONNECTION_PATTERN.source,
    flags: DESKTOP_UTILITY_CONNECTION_PATTERN.flags,
  }).catch(() => ({ detected: false, text: "" }));
}

async function getShipmentGridSelectionState(page) {
  return page.evaluate(() => {
    const isVisible = (element) => {
      if (!element) {
        return false;
      }

      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== "none"
        && style.visibility !== "hidden"
        && rect.width > 0
        && rect.height > 0;
    };

    const rowCheckers = Array.from(document.querySelectorAll("div.x-grid3-row-checker"))
      .filter(isVisible);
    const selectedRowCount = rowCheckers.filter((element) => {
      const className = String(element.className || "");
      if (className.includes("x-grid3-row-checker-on")) {
        return true;
      }

      const rowNode = element.closest(".x-grid3-row");
      return Boolean(rowNode && rowNode.className.includes("x-grid3-row-selected"));
    }).length;

    const headerChecker = Array.from(document.querySelectorAll("div.x-grid3-hd-checker"))
      .find(isVisible);
    const headerSelected = Boolean(
      headerChecker
      && (
        String(headerChecker.className || "").includes("x-grid3-hd-checker-on")
        || String(headerChecker.parentElement?.className || "").includes("x-grid3-hd-checker-on")
      )
    );

    return {
      rowCount: rowCheckers.length,
      selectedRowCount,
      headerSelected,
    };
  });
}

async function getShipmentGridState(page, poNo, shipmentScanAction = "Remove/Change Equipment ID") {
  const normalizedPoNo = String(poNo || "").trim();
  const allowPlainShipmentScanTitle = isAssignEquipmentShipmentScanAction(shipmentScanAction);
  return page.evaluate(({ targetPo, allowPlainShipmentScanTitle: allowPlainTitle }) => {
    const normalize = (value) => String(value || "").replace(/\s+/g, " ").trim();
    const isShipmentWorkspaceHeader = (value) => {
      const text = normalize(value);
      return /^Undo Shipment Scan$/i.test(text)
        || (allowPlainTitle && /^Shipment Scan$/i.test(text));
    };
    const isVisible = (element) => {
      if (!element) {
        return false;
      }

      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== "none"
        && style.visibility !== "hidden"
        && rect.width > 0
        && rect.height > 0;
    };

    const workspace = Array.from(document.querySelectorAll("div.x-panel"))
      .find((element) => isVisible(element)
        && Array.from(element.querySelectorAll("span.x-panel-header-text"))
          .some((header) => isShipmentWorkspaceHeader(header.textContent)));
    if (!workspace) {
      return {
        rowCount: 0,
        selectedRowCount: 0,
        headerSelected: false,
        matchedPoRowCount: 0,
        packagesSelectedCount: 0,
        pagingStartIndex: 0,
        pagingEndIndex: 0,
        pagingTotalCount: 0,
        pagingText: "",
        noDataVisible: false,
        rowSignature: "",
      };
    }

    const grid = Array.from(workspace.querySelectorAll("div.x-grid3"))
      .find((element) => isVisible(element));
    if (!grid) {
      return {
        rowCount: 0,
        selectedRowCount: 0,
        headerSelected: false,
        matchedPoRowCount: 0,
        packagesSelectedCount: 0,
        pagingStartIndex: 0,
        pagingEndIndex: 0,
        pagingTotalCount: 0,
        pagingText: "",
        noDataVisible: false,
        rowSignature: "",
      };
    }

    const rowNodes = Array.from(grid.querySelectorAll("div.x-grid3-row"))
      .filter((element) => isVisible(element));
    const rowTexts = rowNodes
      .map((element) => normalize(element.innerText || element.textContent))
      .filter(Boolean);
    const selectedRowCount = rowNodes.filter((rowNode) => {
      const checker = rowNode.querySelector("div.x-grid3-row-checker");
      const checkerClass = String(checker?.className || "");
      const rowClass = String(rowNode.className || "");
      return isVisible(checker)
        && (checkerClass.includes("x-grid3-row-checker-on") || rowClass.includes("x-grid3-row-selected"));
    }).length;

    const headerChecker = Array.from(grid.querySelectorAll("div.x-grid3-hd-checker"))
      .find((element) => isVisible(element));
    const headerSelected = Boolean(
      headerChecker
      && (
        String(headerChecker.className || "").includes("x-grid3-hd-checker-on")
        || String(headerChecker.parentElement?.className || "").includes("x-grid3-hd-checker-on")
      )
    );
    const packagesMatch = normalize(workspace.innerText || workspace.textContent).match(/Packages Selected:\s*(\d+)/i);
    const pagingElements = [
      ...Array.from(workspace.querySelectorAll(".x-paging-info")),
      ...Array.from(document.querySelectorAll(".x-paging-info")),
    ];
    let pagingInfo = {
      start: 0,
      end: 0,
      total: 0,
      text: "",
    };
    for (const element of pagingElements) {
      if (!isVisible(element)) {
        continue;
      }
      const pagingText = normalize(element.textContent);
      const match = pagingText.match(/Displaying\s+items\s+(\d+)\s*-\s*(\d+)\s+of\s+(\d+)/i);
      if (match) {
        pagingInfo = {
          start: Number(match[1] || 0),
          end: Number(match[2] || 0),
          total: Number(match[3] || 0),
          text: pagingText,
        };
        break;
      }
    }
    const matchedPoRowCount = targetPo
      ? rowTexts.filter((text) => text.includes(targetPo)).length
      : rowTexts.length;
    const noDataVisible = Array.from(workspace.querySelectorAll("div, span, td"))
      .filter((element) => isVisible(element))
      .some((element) => /No data to display/i.test(normalize(element.textContent)));

    return {
      rowCount: rowNodes.length,
      selectedRowCount,
      headerSelected,
      matchedPoRowCount,
      packagesSelectedCount: Number(packagesMatch?.[1] || 0),
      pagingStartIndex: pagingInfo.start,
      pagingEndIndex: pagingInfo.end,
      pagingTotalCount: pagingInfo.total,
      pagingText: pagingInfo.text,
      noDataVisible,
      rowSignature: rowTexts.slice(0, 8).join(" || ").slice(0, 600),
    };
  }, {
    targetPo: normalizedPoNo,
    allowPlainShipmentScanTitle,
  }).catch(() => ({
    rowCount: 0,
    selectedRowCount: 0,
    headerSelected: false,
    matchedPoRowCount: 0,
    packagesSelectedCount: 0,
    pagingStartIndex: 0,
    pagingEndIndex: 0,
    pagingTotalCount: 0,
    pagingText: "",
    noDataVisible: false,
    rowSignature: "",
  }));
}

async function getCreateShipmentGridState(page, createShipmentBatch) {
  const plan = await getCreateShipmentGridSelectionPlanExact(page, createShipmentBatch);
  return {
    rowCount: plan.rowCount,
    selectedRowCount: plan.selectedRowCount,
    headerSelected: plan.headerSelected,
    matchedEquipmentRowCount: plan.matchedEquipmentRowCount,
    matchedTargetPairRowCount: plan.matchedTargetRowCount,
    matchedTargetPairCount: plan.matchedTargetPairCount,
    noDataVisible: plan.noDataVisible,
    rowSignature: plan.rowSignature,
  };
}

async function getCreateShipmentGridSelectionPlanExact(page, createShipmentBatch) {
  const normalizedChangeEquipmentId = String(createShipmentBatch?.changeEquipmentId || "").trim();
  const targetPairs = Array.isArray(createShipmentBatch?.targetPairs)
    ? createShipmentBatch.targetPairs.map((item) => ({
      poNo: String(item?.poNo || "").trim(),
      changeEquipmentId: String(item?.changeEquipmentId || "").trim(),
    })).filter((item) => item.poNo && item.changeEquipmentId)
    : [];

  return page.evaluate(({ targetEquipmentId, targetPairsInput }) => {
    const normalize = (value) => String(value || "").replace(/\s+/g, " ").trim();
    const isVisible = (element) => {
      if (!element) {
        return false;
      }

      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== "none"
        && style.visibility !== "hidden"
        && rect.width > 0
        && rect.height > 0;
    };
    const buildPairKey = (equipmentNumber, poNo) => `${normalize(equipmentNumber)}|||${normalize(poNo)}`;

    const grid = Array.from(document.querySelectorAll("div.x-grid3-viewport"))
      .filter((element) => isVisible(element))
      .find((element) => {
        const headerTexts = Array.from(
          element.querySelectorAll(".x-grid3-header td, .x-grid3-header div.x-grid3-hd-inner, td.x-grid3-hd, div.x-grid3-hd-inner"),
        )
          .map((header) => normalize(header.textContent))
          .filter(Boolean);
        return headerTexts.some((text) => /Equipment Number/i.test(text))
          && headerTexts.some((text) => /PO Numbers/i.test(text));
      });

    if (!grid) {
      return {
        rowCount: 0,
        selectedRowCount: 0,
        headerSelected: false,
        matchedEquipmentRowCount: 0,
        matchedTargetRowCount: 0,
        matchedTargetPairCount: 0,
        selectedTargetRowCount: 0,
        missingTargetPairCount: targetPairsInput.length,
        unexpectedSelectedCount: 0,
        pendingToggleCount: 0,
        noDataVisible: false,
        rowSignature: "",
        actions: [],
      };
    }

    const headerCells = Array.from(grid.querySelectorAll("td.x-grid3-hd, td.x-grid3-cell-first, td"))
      .filter((element) => isVisible(element) && element.closest(".x-grid3-header"));
    const headerEntries = headerCells.map((cell, index) => ({
      index,
      text: normalize(cell.innerText || cell.textContent),
      className: String(cell.className || ""),
    }));
    const equipmentColIndex = headerEntries.find((item) => /Equipment Number/i.test(item.text) || /equipmentRef/i.test(item.className))?.index ?? 1;
    const poColIndex = headerEntries.find((item) => /PO Numbers/i.test(item.text) || /poNums/i.test(item.className))?.index ?? 2;

    const targetPairCounts = new Map();
    for (const pair of targetPairsInput) {
      const pairKey = buildPairKey(pair.changeEquipmentId, pair.poNo);
      targetPairCounts.set(pairKey, Number(targetPairCounts.get(pairKey) || 0) + 1);
    }
    const remainingPairCounts = new Map(targetPairCounts);

    const rowNodes = Array.from(grid.querySelectorAll("tbody.x-grid3-body tr.x-grid3-row, tr.x-grid3-row"))
      .filter((element) => isVisible(element));
    const actions = [];
    let matchedEquipmentRowCount = 0;
    let matchedTargetRowCount = 0;
    let matchedTargetPairCount = 0;
    let selectedRowCount = 0;
    let selectedTargetRowCount = 0;
    let unexpectedSelectedCount = 0;

    rowNodes.forEach((rowNode, index) => {
      const rowCells = Array.from(rowNode.querySelectorAll("td.x-grid3-cell, td"))
        .filter((element) => element.closest(".x-grid3-row") === rowNode);
      const equipmentText = normalize(
        rowNode.querySelector('td.x-grid3-td-eqp-equipmentRef .tgv-cell-inner, td[class*="equipmentRef"] .x-grid3-cell-inner, div[class*="equipmentRef"]')
          ?.textContent
          || rowCells[equipmentColIndex]?.textContent
          || "",
      );
      const poText = normalize(
        rowNode.querySelector('td.x-grid3-td-eqp-poNums .tgv-cell-inner, td[class*="poNums"] .x-grid3-cell-inner, div[class*="poNums"]')
          ?.textContent
          || rowCells[poColIndex]?.textContent
          || "",
      );
      const checker = rowNode.querySelector("div.x-grid3-row-checker");
      const checkerClass = String(checker?.className || "");
      const rowClass = String(rowNode.className || "");
      const selected = isVisible(checker)
        && (checkerClass.includes("x-grid3-row-checker-on") || rowClass.includes("x-grid3-row-selected"));

      if (selected) {
        selectedRowCount += 1;
      }

      const equipmentMatches = equipmentText === normalize(targetEquipmentId);
      if (equipmentMatches) {
        matchedEquipmentRowCount += 1;
      }

      const pairKey = buildPairKey(equipmentText, poText);
      const remainingCount = Number(remainingPairCounts.get(pairKey) || 0);
      const shouldSelect = equipmentMatches && remainingCount > 0;
      if (shouldSelect) {
        remainingPairCounts.set(pairKey, remainingCount - 1);
        matchedTargetPairCount += 1;
        matchedTargetRowCount += 1;
        if (selected) {
          selectedTargetRowCount += 1;
        }
      } else if (selected) {
        unexpectedSelectedCount += 1;
      }

      actions.push({
        index,
        poNo: poText,
        equipmentNumber: equipmentText,
        selected,
        shouldSelect,
        matchedPairKey: shouldSelect ? pairKey : "",
        needsToggle: selected !== shouldSelect,
      });
    });

    const missingTargetPairCount = Array.from(remainingPairCounts.values())
      .reduce((sum, count) => sum + Number(count || 0), 0);
    const headerChecker = Array.from(grid.querySelectorAll("div.x-grid3-hd-checker"))
      .find((element) => isVisible(element));
    const headerSelected = Boolean(
      headerChecker
      && (
        String(headerChecker.className || "").includes("x-grid3-hd-checker-on")
        || String(headerChecker.parentElement?.className || "").includes("x-grid3-hd-checker-on")
      )
    );
    const noDataVisible = Array.from(document.querySelectorAll("div, span, td"))
      .filter((element) => isVisible(element))
      .some((element) => /No data to display/i.test(normalize(element.textContent)));
    const rowSignature = actions
      .map((item) => `${item.equipmentNumber}|${item.poNo}|${item.selected ? "1" : "0"}|${item.shouldSelect ? "1" : "0"}`)
      .slice(0, 8)
      .join(" || ")
      .slice(0, 600);

    return {
      rowCount: rowNodes.length,
      selectedRowCount,
      headerSelected,
      matchedEquipmentRowCount,
      matchedTargetRowCount,
      matchedTargetPairCount,
      selectedTargetRowCount,
      missingTargetPairCount,
      unexpectedSelectedCount,
      pendingToggleCount: actions.filter((item) => item.needsToggle).length,
      noDataVisible,
      rowSignature,
      actions,
    };
  }, {
    targetEquipmentId: normalizedChangeEquipmentId,
    targetPairsInput: targetPairs,
  }).catch(() => ({
    rowCount: 0,
    selectedRowCount: 0,
    headerSelected: false,
    matchedEquipmentRowCount: 0,
    matchedTargetRowCount: 0,
    matchedTargetPairCount: 0,
    selectedTargetRowCount: 0,
    missingTargetPairCount: targetPairs.length,
    unexpectedSelectedCount: 0,
    pendingToggleCount: 0,
    noDataVisible: false,
    rowSignature: "",
    actions: [],
  }));
}

function isReconnectDesktopDialogText(text) {
  return /Reconnect to Desktop|Ensure that the desktop is running|start re-connection/i.test(String(text || ""));
}

function classifyShipmentMessageDialogErrorText(text) {
  const normalizedText = String(text || "").replace(/\s+/g, " ").trim();
  if (!normalizedText) {
    return "";
  }

  if (isReconnectDesktopDialogText(normalizedText) || isContinueAnywayDialogText(normalizedText)) {
    return "";
  }

  if (/Please select at least one Package Range to continue/i.test(normalizedText)) {
    return "Please select at least one Package Range to continue";
  }

  return normalizedText;
}

async function dismissShipmentTransientMessageDialogs(page, options = {}) {
  const maxDialogs = Math.max(1, Math.min(5, Number(options?.maxDialogs || 2)));
  const context = String(options?.context || "shipment automation").trim();
  const onlyNuisance = Boolean(options?.onlyNuisance);
  const handled = [];

  for (let index = 0; index < maxDialogs; index += 1) {
    const dialogInfo = await getTopVisibleDialogInfo(page).catch(() => null);
    if (!dialogInfo?.id) {
      break;
    }

    const normalizedText = String(dialogInfo.text || "").replace(/\s+/g, " ").trim();
    const reconnectDialog = isReconnectDesktopDialogText(normalizedText);
    if (!dialogInfo.isMessageDialog && !reconnectDialog) {
      break;
    }

    const errorText = classifyShipmentMessageDialogErrorText(normalizedText);
    if (onlyNuisance && errorText) {
      break;
    }

    let dismissed = false;
    if (dialogInfo.isMessageDialog) {
      dismissed = await dismissVisibleMessageDialog(page).catch(() => false);
    } else if (reconnectDialog) {
      const dialog = page.locator(`[id="${dialogInfo.id}"]`).first();
      const noButton = dialog
        .locator("button.x-btn-text")
        .filter({ hasText: /^(?:No|Cancel|Close)$/i })
        .first();
      if (await noButton.isVisible().catch(() => false)) {
        await forceClickLocator(noButton, "Reconnect to Desktop dismiss").catch(() => {});
        dismissed = await dialog.waitFor({
          state: "hidden",
          timeout: SHIPMENT_TRANSIENT_DIALOG_WAIT_MS,
        }).then(() => true).catch(() => false);
      }
      if (!dismissed) {
        dismissed = await closeDialogWithCloseTool(dialog, "Reconnect to Desktop").catch(() => false);
      }
    }

    handled.push({
      dismissed,
      dialogId: dialogInfo.id,
      text: normalizedText,
      errorText,
      reconnectDialog,
    });
    log("Handled blocking Shipment dialog.", {
      context,
      dialogId: dialogInfo.id,
      dismissed,
      reconnectDialog,
      errorText,
      text: normalizedText.slice(0, 240),
    });
    if (!dismissed) {
      break;
    }
    await page.waitForTimeout(100).catch(() => {});
  }

  return handled;
}

async function getVisibleDialogErrorText(page) {
  const normalizedText = await getVisibleMessageDialogText(page);
  return classifyShipmentMessageDialogErrorText(normalizedText);
}

async function getVisibleMessageDialogText(page) {
  const dialogInfo = await getTopVisibleDialogInfo(page);
  if (!dialogInfo?.isMessageDialog || !dialogInfo.text) {
    return "";
  }

  return dialogInfo.text.replace(/\s+/g, " ").trim();
}

function isContinueAnywayDialogText(text) {
  return /Invalid Equipment Number/i.test(String(text || ""))
    && /Continue anyway\?/i.test(String(text || ""));
}

function isRecoverableChangeEquipmentIdConflictText(text) {
  const normalizedText = String(text || "");
  return /Container\/Equipment number is already in used/i.test(normalizedText)
    || /Container\/Equipment number is already in use/i.test(normalizedText)
    || /Please input another one/i.test(normalizedText);
}

async function acceptVisibleContinueAnywayDialog(page, metadata = {}) {
  const dialogText = await getVisibleMessageDialogText(page);
  if (!isContinueAnywayDialogText(dialogText)) {
    return false;
  }

  const dismissed = await dismissVisibleMessageDialog(page);
  if (dismissed) {
    log("Accepted continue-anyway dialog.", {
      ...metadata,
      text: dialogText,
    });
  }
  return dismissed;
}

async function recoverFromRecoverableChangeEquipmentIdError(page, dialog, poNo, errorText) {
  const sawShadow = await hasVisibleModalShadow(page);
  await dismissVisibleMessageDialog(page).catch(() => false);
  await page.waitForTimeout(250).catch(() => {});
  await closeDialogWithCloseTool(dialog, "Change Equipment ID").catch(() => false);

  log("Recovered from Change Equipment ID conflict and treated row as already applied.", {
    poNo,
    sawShadow,
    errorText,
  });
  return {
    status: "already-applied",
  };
}

async function dismissVisibleMessageDialog(page) {
  const dialogInfo = await getTopVisibleDialogInfo(page);
  if (!dialogInfo?.id || !dialogInfo.isMessageDialog) {
    return false;
  }

  const dialog = page.locator(`[id="${dialogInfo.id}"]`).first();
  const normalizedText = String(dialogInfo.text || "").replace(/\s+/g, " ").trim();
  const buttonPatterns = isReconnectDesktopDialogText(normalizedText)
    ? [/^No$/i, /^Cancel$/i, /^Close$/i, /^OK$/i]
    : isContinueAnywayDialogText(normalizedText)
      ? [/^Yes$/i, /^OK$/i, /^Continue$/i]
      : [/^OK$/i, /^Close$/i, /^Cancel$/i, /^No$/i];

  for (const buttonPattern of buttonPatterns) {
    const button = dialog.locator("button.x-btn-text").filter({ hasText: buttonPattern }).first();
    if (!await button.isVisible().catch(() => false)) {
      continue;
    }
    await forceClickLocator(button, "visible message dialog dismiss").catch(() => {});
    const hidden = await dialog.waitFor({
      state: "hidden",
      timeout: SHIPMENT_TRANSIENT_DIALOG_WAIT_MS,
    }).then(() => true).catch(() => false);
    if (hidden || !await dialog.isVisible().catch(() => false)) {
      log("Dismissed visible message dialog.", {
        dialogId: dialogInfo.id,
        buttonPattern: String(buttonPattern),
        text: normalizedText,
      });
      return true;
    }
  }

  const closeTool = dialog.locator(".x-tool-close").first();
  const closeVisible = await closeTool.isVisible().catch(() => false);
  if (closeVisible) {
    await forceClickLocator(closeTool, "visible message dialog close tool").catch(() => {});
    const hidden = await dialog.waitFor({
      state: "hidden",
      timeout: SHIPMENT_TRANSIENT_DIALOG_WAIT_MS,
    }).then(() => true).catch(() => false);
    if (hidden || !await dialog.isVisible().catch(() => false)) {
      log("Closed visible message dialog with close tool.", {
        dialogId: dialogInfo.id,
        text: normalizedText,
      });
      return true;
    }
  }

  log("Visible message dialog could not be dismissed.", {
    dialogId: dialogInfo.id,
    text: normalizedText,
  });
  return false;
}

async function closeDialogWithCloseTool(dialog, label) {
  const dialogVisible = await dialog.isVisible().catch(() => false);
  if (!dialogVisible) {
    return false;
  }

  const closeTool = dialog.locator(".x-tool-close").first();
  const closeVisible = await closeTool.isVisible().catch(() => false);
  if (!closeVisible) {
    return false;
  }

  await forceClickLocator(closeTool, `${label} close tool`);
  const hidden = await dialog.waitFor({
    state: "hidden",
    timeout: SHIPMENT_TRANSIENT_DIALOG_WAIT_MS,
  }).then(() => true).catch(() => false);
  if (hidden || !await dialog.isVisible().catch(() => false)) {
    log(`Closed ${label} dialog with close tool.`);
    return true;
  }
  return false;
}

async function hasVisibleModalShadow(page) {
  return page.evaluate(() => {
    const isVisible = (element) => {
      if (!element) {
        return false;
      }

      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== "none"
        && style.visibility !== "hidden"
        && rect.width > 0
        && rect.height > 0;
    };

    return Array.from(document.querySelectorAll("div.x-shadow"))
      .some((element) => isVisible(element));
  }).catch(() => false);
}

async function getTopVisibleDialogInfo(page) {
  return page.evaluate(() => {
    const isVisible = (element) => {
      if (!element) {
        return false;
      }

      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== "none"
        && style.visibility !== "hidden"
        && rect.width > 0
        && rect.height > 0;
    };

    const dialogs = Array.from(document.querySelectorAll("div.x-window"))
      .filter(isVisible)
      .map((element) => {
        const inputs = Array.from(element.querySelectorAll('input:not([type="hidden"]), textarea, select'))
          .filter(isVisible)
          .map((input) => ({
            id: input.id || "",
            name: input.getAttribute("name") || "",
            type: input.getAttribute("type") || "",
            value: input.value || "",
          }));

        return {
          id: element.id || "",
          text: (element.innerText || "").trim(),
          zIndex: Number(window.getComputedStyle(element).zIndex || 0),
          inputs,
          isMessageDialog: element.className.includes("x-window-dlg"),
        };
      })
      .sort((left, right) => right.zIndex - left.zIndex);

    return dialogs[0] || null;
  }).catch((error) => {
    if (isTransientExecutionContextError(error)) {
      return null;
    }
    throw error;
  });
}

async function clickShipmentScanOk(dialog, options = {}) {
  const page = dialog.page();
  const candidates = [
    dialog.locator("button.x-btn-text").filter({ hasText: /^OK$/ }),
    dialog.locator("td.x-btn-center button").filter({ hasText: /^OK$/ }),
    dialog.getByRole("button", { name: /^OK$/ }),
  ];
  const startedAt = Date.now();
  const timeoutMs = Math.min(
    config.navigationTimeoutMs,
    Math.max(1500, Number(options?.timeoutMs || 6000)),
  );
  let lastError = null;

  while (Date.now() - startedAt < timeoutMs) {
    const dismissedDialogs = await dismissShipmentTransientMessageDialogs(page, {
      context: "clicking Shipment Scan OK",
      maxDialogs: 2,
    });
    const blockingDialog = dismissedDialogs.find((item) => item.errorText);
    if (blockingDialog?.errorText) {
      throw new Error(blockingDialog.errorText);
    }
    for (const locator of candidates) {
      const count = await locator.count().catch(() => 0);
      for (let index = 0; index < Math.min(count, 8); index += 1) {
        const button = locator.nth(index);
        const visible = await button.isVisible().catch(() => false);
        if (!visible) {
          continue;
        }

        try {
          await forceClickLocator(button, "Shipment Scan OK");
          const hidden = await dialog.waitFor({
            state: "hidden",
            timeout: SHIPMENT_TRANSIENT_DIALOG_WAIT_MS,
          }).then(() => true).catch(() => false);
          if (hidden || !await dialog.isVisible().catch(() => false)) {
            log("Clicked Shipment Scan OK.");
            return;
          }
          lastError = new Error("Shipment Scan filter dialog did not close after clicking OK.");
        } catch (error) {
          lastError = error;
        }
      }
    }

    await dialogPause(dialog, 250);
  }

  throw lastError || new Error("Shipment Scan OK button was not found.");
}

async function clickLocator(locator, label) {
  await locator.first().waitFor({ state: "visible", timeout: config.navigationTimeoutMs });
  await locator.first().click();
  log(`Clicked ${label}.`);
}

async function persistRunArtifacts(result, poRows, runId, options = {}) {
  await mkdir(artifactsDir, { recursive: true });

  const safeRunId = sanitizeFileSegment(runId || result?.runId || createRunId("artifact"));
  const previewPdfArtifacts = await persistCreateShipmentPreviewPdfArtifacts(result, safeRunId);
  const resultJsonName = `${safeRunId}-result.json`;
  const resultExcelName = `${safeRunId}-result.xlsx`;
  const runResultPath = path.join(artifactsDir, resultJsonName);
  const runResultExcelPath = path.join(artifactsDir, resultExcelName);
  const latestResultPath = path.join(artifactsDir, "last-result.json");
  const failedRows = extractFailedPoRows(result, poRows);

  await writeFile(runResultPath, JSON.stringify(result, null, 2), "utf8");
  const sourceWorkbookBuffer = options?.sourceWorkbookBuffer;
  if (Buffer.isBuffer(sourceWorkbookBuffer) && sourceWorkbookBuffer.length > 0) {
    const workbookBuffer = await createShippingConsolidatedResultWorkbookBuffer({
      sourceWorkbookBuffer,
      result,
      poRows,
      cartonRangeCheckRows: buildCartonRangeCheckWorkbookRows(result, poRows),
      xlsx,
      exceljs,
    });
    await writeFile(runResultExcelPath, workbookBuffer);
  } else {
    await writeRunResultWorkbook(runResultExcelPath, result, poRows);
  }

  await writeFile(latestResultPath, JSON.stringify(result, null, 2), "utf8");

  return {
    runId: safeRunId,
    resultPath: runResultPath,
    resultExcelPath: runResultExcelPath,
    latestResultPath,
    failedRowCount: failedRows.length,
    cartonRangeMismatchCount: Number(result?.cartonRangeMismatchCount || 0),
    previewPdfArtifactCount: previewPdfArtifacts.length,
    downloadUrls: {
      resultJsonUrl: `/artifacts/${resultJsonName}`,
      resultExcelUrl: `/artifacts/${resultExcelName}`,
      previewPdfUrls: previewPdfArtifacts.map((item) => item.url),
      latestResultJsonUrl: "/artifacts/last-result.json",
    },
  };
}

async function persistCreateShipmentPreviewPdfArtifacts(result, safeRunId) {
  const createShipmentResults = Array.isArray(result?.createShipmentResults)
    ? result.createShipmentResults
    : [];
  const artifacts = [];

  for (const [index, item] of createShipmentResults.entries()) {
    const previewPdf = item?.previewPdfDownloadResult;
    const sourcePath = String(previewPdf?.filePath || "").trim();
    if (!previewPdf?.ok || !sourcePath) {
      continue;
    }

    const artifactName = buildCreateShipmentPreviewPdfArtifactName(safeRunId, previewPdf, index);
    const artifactPath = path.join(artifactsDir, artifactName);
    const artifactUrl = `/artifacts/${artifactName}`;

    try {
      const resolvedSourcePath = path.resolve(sourcePath);
      const resolvedArtifactPath = path.resolve(artifactPath);
      if (resolvedSourcePath !== resolvedArtifactPath) {
        await copyFile(resolvedSourcePath, resolvedArtifactPath);
      }
      const size = existsSync(resolvedArtifactPath) ? statSync(resolvedArtifactPath).size : Number(previewPdf.size || 0);
      Object.assign(previewPdf, {
        artifactFileName: artifactName,
        artifactPath,
        artifactUrl,
        archiveUrl: artifactUrl,
        contentType: "application/pdf",
        artifactSize: size,
      });
      artifacts.push({
        changeEquipmentId: String(item?.changeEquipmentId || "").trim(),
        poNos: Array.isArray(item?.poNos) ? item.poNos : [],
        fileName: artifactName,
        originalFileName: String(previewPdf.fileName || artifactName),
        filePath: artifactPath,
        url: artifactUrl,
        contentType: "application/pdf",
        size,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error || "Preview PDF artifact persist failed.");
      previewPdf.artifactError = message;
      log("Create Shipment Preview PDF artifact persist failed.", {
        sourcePath,
        artifactPath,
        error: message,
      });
    }
  }

  if (artifacts.length > 0) {
    result.previewPdfArtifactFiles = artifacts;
  }
  return artifacts;
}

function buildCreateShipmentPreviewPdfArtifactName(safeRunId, previewPdf, index) {
  const sourceFileName = String(previewPdf?.fileName || path.basename(String(previewPdf?.filePath || "")) || `preview-${index + 1}.pdf`);
  const sourceBaseName = sanitizeFileSegment(path.parse(sourceFileName).name || `preview-${index + 1}`);
  const sequence = String(index + 1).padStart(2, "0");
  return `${safeRunId}-preview-pdf-${sequence}-${sourceBaseName}.pdf`;
}

function extractFailedPoRows(result, poRows) {
  const resultRows = Array.isArray(result?.poResults) ? result.poResults : [];
  const resultByRowIndex = new Map(resultRows.map((item) => [item.rowIndex, item]));

  return poRows
    .filter((row) => {
      const resultRow = resultByRowIndex.get(row.rowIndex);
      return !resultRow || (!resultRow.ok && !isBusinessDataEmptyResult(resultRow));
    })
    .map((row) => {
      const resultRow = resultByRowIndex.get(row.rowIndex);
      return {
        rowIndex: row.rowIndex,
        poNo: row.poNo,
        changeEquipmentId: row.changeEquipmentId,
        cartons: row.cartons ?? "",
        failedStep: resultRow?.failedStep || classifyPoFailureStep(resultRow?.error || result?.message || ""),
        errorCode: resultRow?.errorCode || "",
        reason: resultRow?.error || result?.message || "Shipment PO row was not completed.",
        originalRow: row.originalRow,
      };
    });
}

async function writeFailedPoWorkbook(targetPath, failedRows) {
  const exportRows = failedRows.map((row) => ({
    rowIndex: row.rowIndex,
    poNo: row.poNo,
    changeEquipmentId: row.changeEquipmentId || "",
    cartons: row.cartons ?? "",
    failedStep: row.failedStep || "",
    errorCode: row.errorCode || "",
    failureReason: row.reason || "",
    ...(row.originalRow && typeof row.originalRow === "object" ? row.originalRow : {}),
  }));

  const worksheet = xlsx.utils.json_to_sheet(exportRows, {
    header: exportRows.length > 0
      ? undefined
      : ["rowIndex", "poNo", "changeEquipmentId", "failedStep", "errorCode", "failureReason"],
  });
  const workbook = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(workbook, worksheet, "Failed PO Rows");

  const buffer = xlsx.write(workbook, {
    type: "buffer",
    bookType: "xlsx",
  });
  await writeFile(targetPath, buffer);
}

async function writeRunResultWorkbook(targetPath, result, poRows) {
  const workbook = xlsx.utils.book_new();
  const poResultRows = buildPoResultWorkbookRows(result, poRows);
  const createShipmentRows = buildCreateShipmentWorkbookRows(result);
  const cartonRangeCheckRows = buildCartonRangeCheckWorkbookRows(result, poRows);
  const summaryRows = buildRunSummaryRows(result, poResultRows, createShipmentRows);

  xlsx.utils.book_append_sheet(
    workbook,
    xlsx.utils.json_to_sheet(summaryRows),
    "Summary",
  );
  xlsx.utils.book_append_sheet(
    workbook,
    xlsx.utils.json_to_sheet(poResultRows, {
      header: poResultRows.length > 0
        ? undefined
        : ["rowIndex", "poNo", "changeEquipmentId", "ok", "failedStep", "errorCode", "failureReason"],
    }),
    "PO Results",
  );
  xlsx.utils.book_append_sheet(
    workbook,
    xlsx.utils.json_to_sheet(createShipmentRows, {
      header: createShipmentRows.length > 0
        ? undefined
        : ["changeEquipmentId", "poNos", "ok", "originDeclarationFilled", "originDeclarationPoNo", "originDeclarationRemark", "originDeclarationSource", "originDeclarationReason", "previewPdfDownloaded", "previewPdfFileName", "previewPdfFilePath", "previewPdfUrl", "previewPdfSource", "previewPdfSize", "shippingApproveAttempted", "shippingApproveClicked", "shippingApproveSucceeded", "shippingApproveErrorType", "shippingApproveErrorMessage", "failedStep", "errorCode", "failureReason"],
    }),
    "Create Shipment",
  );
  xlsx.utils.book_append_sheet(
    workbook,
    xlsx.utils.json_to_sheet(cartonRangeCheckRows, {
      header: cartonRangeCheckRows.length > 0
        ? undefined
        : getCartonRangeCheckWorkbookHeaders(),
    }),
    "Carton Range Check",
  );

  const rawBuffer = xlsx.write(workbook, {
    type: "buffer",
    bookType: "xlsx",
  });
  const buffer = await styleShippingApproveFeedbackWorkbook(rawBuffer);
  await writeFile(targetPath, buffer);
}

async function styleShippingApproveFeedbackWorkbook(buffer) {
  const workbook = new exceljs.Workbook();
  await workbook.xlsx.load(buffer);
  const worksheet = workbook.getWorksheet("Create Shipment");
  if (!worksheet || worksheet.rowCount < 1) {
    return buffer;
  }

  const headerIndexes = new Map();
  worksheet.getRow(1).eachCell((cell, columnNumber) => {
    headerIndexes.set(String(cell.value || ""), columnNumber);
  });
  const typeColumn = headerIndexes.get("shippingApproveErrorType");
  const messageColumn = headerIndexes.get("shippingApproveErrorMessage");
  if (!typeColumn || !messageColumn) {
    return buffer;
  }

  worksheet.getColumn(typeColumn).width = 22;
  worksheet.getColumn(messageColumn).width = 90;
  for (let rowNumber = 2; rowNumber <= worksheet.rowCount; rowNumber += 1) {
    const row = worksheet.getRow(rowNumber);
    const type = String(row.getCell(typeColumn).value || "").trim();
    applyShippingApproveFeedbackCellStyle(row.getCell(typeColumn), type);
    applyShippingApproveFeedbackCellStyle(row.getCell(messageColumn), type, { wrapText: true });
    const message = String(row.getCell(messageColumn).value || "");
    row.height = Math.min(120, Math.max(20, (message.split("\n").length + 1) * 18));
  }

  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function applyShippingApproveFeedbackCellStyle(cell, type, options = {}) {
  const palette = {
    "validation-error": { fill: "FFFFC7CE", font: "FF9C0006" },
    校验错误: { fill: "FFFFC7CE", font: "FF9C0006" },
    "page-error": { fill: "FFF4B183", font: "FF7F3600" },
    页面错误: { fill: "FFF4B183", font: "FF7F3600" },
    warning: { fill: "FFFFEB9C", font: "FF9C6500" },
    警告: { fill: "FFFFEB9C", font: "FF9C6500" },
    "runtime-error": { fill: "FFD9E1F2", font: "FF1F4E78" },
    运行错误: { fill: "FFD9E1F2", font: "FF1F4E78" },
  }[String(type || "")];
  cell.font = { name: "Aptos Narrow", size: 11, color: { argb: palette?.font || "FF000000" } };
  cell.alignment = { horizontal: "left", vertical: "top", wrapText: Boolean(options.wrapText) };
  if (palette) {
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: palette.fill },
    };
  }
}

async function writeCartonRangeCheckWorkbook(targetPath, result, poRows) {
  const workbook = xlsx.utils.book_new();
  const rows = buildCartonRangeCheckWorkbookRows(result, poRows);
  const worksheet = xlsx.utils.json_to_sheet(rows, {
    header: rows.length > 0 ? undefined : getCartonRangeCheckWorkbookHeaders(),
  });
  worksheet["!cols"] = getCartonRangeCheckWorkbookColumnWidths();
  worksheet["!autofilter"] = {
    ref: worksheet["!ref"] || "A1:W1",
  };
  xlsx.utils.book_append_sheet(
    workbook,
    worksheet,
    "Cartons核对结果",
  );

  const buffer = xlsx.write(workbook, {
    type: "buffer",
    bookType: "xlsx",
  });
  await writeFile(targetPath, buffer);
}

function buildPoResultWorkbookRows(result, poRows) {
  const resultRows = Array.isArray(result?.poResults) ? result.poResults : [];
  const resultByRowIndex = new Map(resultRows.map((item) => [item.rowIndex, item]));

  return poRows.map((row) => {
    const resultRow = resultByRowIndex.get(row.rowIndex);
    const businessDataEmpty = isBusinessDataEmptyResult(resultRow);
    const failureReason = resultRow?.ok
      ? ""
      : resultRow?.error || result?.message || "Shipment PO row was not completed.";
    return {
      rowIndex: row.rowIndex,
      poNo: row.poNo,
      changeEquipmentId: row.changeEquipmentId || "",
      excelCartons: row.cartons ?? "",
      ok: Boolean(resultRow?.ok),
      skipped: businessDataEmpty,
      processingStatus: resultRow?.ok
        ? "成功"
        : businessDataEmpty
          ? "业务数据为空（已跳过）"
          : "失败",
      changeEquipmentApplyStatus: String(resultRow?.changeEquipmentApplyStatus || ""),
      cartonRangeMatched: formatCartonRangeMatchedValue(resultRow?.cartonRangeCheck),
      cartonRangeReason: String(resultRow?.cartonRangeCheck?.reason || ""),
      failedStep: resultRow?.ok ? "" : classifyPoFailureStep(failureReason),
      errorCode: resultRow?.ok ? "" : String(resultRow?.errorCode || ""),
      failureReason,
      ...(row.originalRow && typeof row.originalRow === "object" ? row.originalRow : {}),
    };
  });
}

function buildCreateShipmentWorkbookRows(result) {
  const createShipmentResults = Array.isArray(result?.createShipmentResults)
    ? result.createShipmentResults
    : [];

  return createShipmentResults.map((item) => {
    const failureReason = item?.ok
      ? ""
      : String(item?.error || result?.message || "").trim();
    const previewPdf = item?.previewPdfDownloadResult || null;
    const approve = item?.shippingApproveResult || null;
    return {
      changeEquipmentId: String(item?.changeEquipmentId || "").trim(),
      poNos: Array.isArray(item?.poNos) ? item.poNos.join(", ") : "",
      ok: Boolean(item?.ok),
      originDeclarationFilled: Boolean(item?.originDeclarationFillResult?.filled),
      originDeclarationPoNo: String(item?.originDeclarationFillResult?.poNo || ""),
      originDeclarationRemark: String(item?.originDeclarationFillResult?.remark || ""),
      originDeclarationSource: String(item?.originDeclarationFillResult?.source || ""),
      originDeclarationReason: String(item?.originDeclarationFillResult?.reason || ""),
      previewPdfDownloaded: Boolean(previewPdf?.ok),
      previewPdfFileName: String(previewPdf?.fileName || ""),
      previewPdfFilePath: String(previewPdf?.filePath || ""),
      previewPdfUrl: String(previewPdf?.pdfUrl || ""),
      previewPdfSource: String(previewPdf?.downloadSource || ""),
      previewPdfSize: Number(previewPdf?.size || 0),
      shippingApproveAttempted: Boolean(approve?.attempted),
      shippingApproveClicked: Boolean(approve?.clicked),
      shippingApproveSucceeded: Boolean(approve?.succeeded),
      shippingApproveErrorType: String(approve?.feedbackTypeLabel || approve?.feedbackType || ""),
      shippingApproveErrorMessage: String(approve?.feedbackMessage || ""),
      failedStep: item?.ok ? "" : item?.failedStep || classifyPoFailureStep(failureReason),
      errorCode: item?.ok ? "" : String(item?.errorCode || ""),
      failureReason,
    };
  });
}

function buildCartonRangeCheckWorkbookRows(result, poRows) {
  const resultRows = Array.isArray(result?.poResults) ? result.poResults : [];
  const resultByRowIndex = new Map(resultRows.map((item) => [item.rowIndex, item]));

  return (Array.isArray(poRows) ? poRows : []).map((row) => {
    const resultRow = resultByRowIndex.get(row.rowIndex);
    const businessDataEmpty = isBusinessDataEmptyResult(resultRow);
    const check = resultRow?.cartonRangeCheck || buildCartonRangeCheckForFailure(
      row,
      resultRow?.error || result?.message || "",
    );
    const originalRow = row?.originalRow && typeof row.originalRow === "object" ? row.originalRow : {};
    const resultLabel = formatCartonRangeResultLabel(check);
    return {
      "核对结果": resultLabel,
      "PO NUMBER": row.poNo,
      "Excel行号": row.rowIndex,
      "change equipment ID": row.changeEquipmentId || "",
      "Excel cartons": row.cartons ?? "",
      "应有箱号": formatExpectedCartonNumbers(row.cartons),
      "浏览器 Range 原文": String(check?.browserRangeText || ""),
      "浏览器展开箱号": formatNumberRanges(check?.browserCartonNumbers || []),
      "浏览器唯一箱数": Number(check?.browserUniqueCartonCount || 0),
      "缺失箱号": formatNumberRanges(check?.missingCartons || []),
      "超出箱号": formatNumberRanges(check?.extraCartons || []),
      "重复/交叉箱号": formatNumberRanges(check?.duplicateCartons || []),
      "Range格式异常": Array.isArray(check?.invalidRangeValues)
        ? check.invalidRangeValues.join(", ")
        : "",
      "核对说明": String(check?.reason || ""),
      "提示": String(check?.warning || ""),
      "浏览器结果行数": Number(check?.rowCount || 0),
      "匹配PO行数": Number(check?.matchedPoRowCount || 0),
      "Shipment处理结果": resultRow?.ok
        ? "成功"
        : businessDataEmpty
          ? "业务数据为空（已跳过）"
          : "失败",
      "Shipment失败原因": resultRow?.ok ? "" : String(resultRow?.error || result?.message || ""),
      "QTY": readOriginalRowValue(originalRow, ["QTY", "Qty", "qty"]),
      "PODD DATE": readOriginalRowValue(originalRow, ["PODD DATE", "PODD Date", "PODD"]),
      "inv number": readOriginalRowValue(originalRow, ["inv number", "Inv Number", "INV NUMBER", "Invoice Number"]),
      "remark": readOriginalRowValue(originalRow, ["remark", "remarks", "Remark", "Remarks"]),
    };
  });
}

function buildCartonRangeCheckSummaryRows(result, rows) {
  const rowList = Array.isArray(rows) ? rows : [];
  const matchedCount = rowList.filter((item) => item.cartonRangeMatched === "是").length;
  const mismatchCount = rowList.filter((item) => item.cartonRangeMatched === "否").length;
  const skippedCount = rowList.filter((item) => item.cartonRangeMatched === "未校验").length;
  return [
    { metric: "inputFileName", value: String(result?.inputFileName || "") },
    { metric: "totalPoCount", value: Number(result?.totalPoCount ?? rowList.length) },
    { metric: "cartonRangeCheckCount", value: matchedCount + mismatchCount },
    { metric: "cartonRangeMatchedCount", value: matchedCount },
    { metric: "cartonRangeMismatchCount", value: mismatchCount },
    { metric: "cartonRangeSkippedCount", value: skippedCount },
    { metric: "generatedAt", value: String(result?.generatedAt || "") },
  ];
}

function getCartonRangeCheckWorkbookHeaders() {
  return [
    "核对结果",
    "PO NUMBER",
    "Excel行号",
    "change equipment ID",
    "Excel cartons",
    "应有箱号",
    "浏览器 Range 原文",
    "浏览器展开箱号",
    "浏览器唯一箱数",
    "缺失箱号",
    "超出箱号",
    "重复/交叉箱号",
    "Range格式异常",
    "核对说明",
    "提示",
    "浏览器结果行数",
    "匹配PO行数",
    "Shipment处理结果",
    "Shipment失败原因",
    "QTY",
    "PODD DATE",
    "inv number",
    "remark",
  ];
}

function getCartonRangeCheckWorkbookColumnWidths() {
  return [
    { wch: 12 },
    { wch: 16 },
    { wch: 10 },
    { wch: 20 },
    { wch: 12 },
    { wch: 16 },
    { wch: 34 },
    { wch: 34 },
    { wch: 14 },
    { wch: 18 },
    { wch: 18 },
    { wch: 18 },
    { wch: 22 },
    { wch: 42 },
    { wch: 28 },
    { wch: 14 },
    { wch: 12 },
    { wch: 16 },
    { wch: 40 },
    { wch: 10 },
    { wch: 14 },
    { wch: 18 },
    { wch: 14 },
  ];
}

function formatCartonRangeResultLabel(check) {
  if (!check || check.rangeMatched === null || check.status === "skipped") {
    return "未校验";
  }
  return check.rangeMatched ? "匹配" : "不匹配";
}

function formatCartonRangeMatchedValue(check) {
  if (!check || check.rangeMatched === null || check.status === "skipped") {
    return "未校验";
  }
  return check.rangeMatched ? "是" : "否";
}

function formatExpectedCartonNumbers(value) {
  const expectedCartons = normalizeExpectedCartonCount(value);
  return expectedCartons ? `1-${expectedCartons}` : "";
}

function readOriginalRowValue(row, keys) {
  if (!row || typeof row !== "object") {
    return "";
  }

  for (const key of Array.isArray(keys) ? keys : []) {
    const value = row[key];
    if (value !== undefined && value !== null && String(value).trim()) {
      return String(value).trim();
    }
  }

  const normalizedKeys = new Set((Array.isArray(keys) ? keys : []).map((key) => normalizeHeaderName(key)));
  const matchedKey = Object.keys(row).find((key) => normalizedKeys.has(normalizeHeaderName(key)));
  return matchedKey ? String(row[matchedKey] ?? "").trim() : "";
}

function formatShippingAutomationResultMessage(options = {}) {
  const totalPoCount = Number(options?.totalPoCount || 0);
  const completedPoCount = Number(options?.completedPoCount || 0);
  const failedPoCount = Number(options?.failedPoCount || 0);
  const businessDataEmptyPoCount = Number(options?.businessDataEmptyPoCount || 0);
  const totalCreateShipmentCount = Number(options?.totalCreateShipmentCount || 0);
  const completedCreateShipmentCount = Number(options?.completedCreateShipmentCount || 0);
  const failedCreateShipmentCount = Number(options?.failedCreateShipmentCount || 0);
  const businessDataEmptyCreateShipmentCount = Number(options?.businessDataEmptyCreateShipmentCount || 0);
  const hasFailure = failedPoCount > 0 || failedCreateShipmentCount > 0;
  const summaryParts = [
    formatShippingStageSummary("Shipment Scan", completedPoCount, totalPoCount, failedPoCount, "PO"),
  ];
  if (businessDataEmptyPoCount > 0) {
    summaryParts.push(`业务数据为空：已跳过 ${businessDataEmptyPoCount} 个 PO，并继续查询后续 PO`);
  }

  if (totalCreateShipmentCount > 0 || completedCreateShipmentCount > 0 || failedCreateShipmentCount > 0) {
    summaryParts.push(formatShippingStageSummary(
      "Create Shipment",
      completedCreateShipmentCount,
      totalCreateShipmentCount,
      failedCreateShipmentCount,
      "设备",
    ));
  } else {
    summaryParts.push("Create Shipment：没有需要处理的设备");
  }
  if (businessDataEmptyCreateShipmentCount > 0) {
    summaryParts.push(`Create Shipment 业务数据为空：已跳过 ${businessDataEmptyCreateShipmentCount} 个设备，并继续处理后续设备`);
  }

  if (!hasFailure) {
    return `Shipping 自动化已完成。${summaryParts.join("；")}。`;
  }

  const failureLimit = 4;
  const failureDetails = collectShippingFailureDetails(
    options?.poResults,
    options?.createShipmentResults,
    options?.fallbackFailureMessage,
    failureLimit,
  );
  const resultFailureCount = countShippingFailureResultItems(
    options?.poResults,
    options?.createShipmentResults,
  );
  const remainingFailureCount = Math.max(0, resultFailureCount - failureDetails.length);

  if (failureDetails.length === 0) {
    return `Shipping 自动化未全部完成。${summaryParts.join("；")}。失败原因：未返回具体原因，请查看运行截图或下载失败 PO Excel。`;
  }

  const tail = remainingFailureCount > 0
    ? `；还有 ${remainingFailureCount} 条失败，请下载失败 PO Excel 查看。`
    : "。请下载失败 PO Excel 查看完整明细。";
  return `Shipping 自动化未全部完成。${summaryParts.join("；")}。失败原因：${failureDetails.join("；")}${tail}`;
}

function formatShippingStageSummary(label, completedCount, totalCount, failedCount, unitLabel) {
  const safeCompleted = Number(completedCount || 0);
  const safeFailed = Number(failedCount || 0);
  const safeTotal = Math.max(Number(totalCount || 0), safeCompleted + safeFailed);
  const failedText = safeFailed > 0 ? `，失败 ${safeFailed} 个` : "";
  return `${label}：成功 ${safeCompleted}/${safeTotal} 个${unitLabel}${failedText}`;
}

function collectShippingFailureDetails(poResults, createShipmentResults, fallbackFailureMessage, limit = 4) {
  const details = [];
  for (const item of Array.isArray(poResults) ? poResults : []) {
    if (item?.ok || isBusinessDataEmptyResult(item) || details.length >= limit) {
      continue;
    }
    details.push(formatShippingFailureDetail("po", item));
  }

  for (const item of Array.isArray(createShipmentResults) ? createShipmentResults : []) {
    if (item?.ok || isBusinessDataEmptyResult(item) || details.length >= limit) {
      continue;
    }
    details.push(formatShippingFailureDetail("create-shipment", item));
  }

  const fallbackReason = formatReadableShippingFailureReason(fallbackFailureMessage);
  if (details.length === 0 && fallbackReason) {
    details.push(`整体执行：${fallbackReason}`);
  }

  return details.filter(Boolean).slice(0, limit);
}

function countShippingFailureResultItems(poResults, createShipmentResults) {
  const failedPoCount = (Array.isArray(poResults) ? poResults : [])
    .filter((item) => item && !item.ok && !isBusinessDataEmptyResult(item)).length;
  const failedCreateShipmentCount = (Array.isArray(createShipmentResults) ? createShipmentResults : [])
    .filter((item) => item && !item.ok && !isBusinessDataEmptyResult(item)).length;
  return failedPoCount + failedCreateShipmentCount;
}

function collectCreateShipmentPreviewPdfDownloads(createShipmentResults) {
  return (Array.isArray(createShipmentResults) ? createShipmentResults : [])
    .map((item) => item?.previewPdfDownloadResult)
    .filter((item) => item?.ok && item?.filePath);
}

function collectCreateShipmentPreviewPdfFailures(createShipmentResults) {
  return (Array.isArray(createShipmentResults) ? createShipmentResults : [])
    .map((item) => item?.previewPdfDownloadResult)
    .filter((item) => item && item.enabled !== false && !item.ok);
}

function countCreateShipmentPreviewPdfSkipped(createShipmentResults) {
  return (Array.isArray(createShipmentResults) ? createShipmentResults : [])
    .filter((item) => {
      const result = item?.previewPdfDownloadResult;
      return !result || result.enabled === false || result.reason === "disabled";
    }).length;
}

function getShippingFileResponseStatus(result) {
  if (result?.ok) {
    return 200;
  }

  return hasShippingFileBusinessProgress(result) ? 200 : 500;
}

function hasShippingFileBusinessProgress(result) {
  if (!result || typeof result !== "object") {
    return false;
  }

  return Number(result.completedPoCount || 0) > 0
    || Number(result.completedCreateShipmentCount || 0) > 0
    || Number(result.previewPdfDownloadedCount || 0) > 0
    || Number(result.shipping2BulkUpdatedRowCount || 0) > 0
    || Number(result.releasedBulkUpdatedRowCount || 0) > 0
    || Boolean(result.shipping2BulkSaved || result.releasedBulkSaved);
}

function formatShippingFailureDetail(type, item) {
  const rawReason = item?.error || item?.failureReason || "";
  const reason = formatReadableShippingFailureReason(rawReason) || "未返回具体错误。";
  const step = formatShippingFailureStepLabel(item?.failedStep || classifyPoFailureStep(rawReason || reason));
  const detailText = step && !reason.includes(step)
    ? `${step} - ${reason}`
    : reason;

  if (type === "create-shipment") {
    const equipmentId = String(item?.changeEquipmentId || "").trim() || "未知设备";
    const poNos = Array.isArray(item?.poNos)
      ? item.poNos.map((value) => String(value || "").trim()).filter(Boolean)
      : [];
    const poText = poNos.length > 0 ? `（PO ${poNos.join(", ")}）` : "";
    return `设备 ${equipmentId}${poText}：${detailText}`;
  }

  const poNo = String(item?.poNo || "").trim() || "未知 PO";
  const equipmentId = String(item?.changeEquipmentId || "").trim();
  const equipmentText = equipmentId ? ` / 设备 ${equipmentId}` : "";
  return `PO ${poNo}${equipmentText}：${detailText}`;
}

function formatShippingFailureStepLabel(step) {
  const normalizedStep = String(step || "").trim();
  const labels = {
    "Workbook Validation": "Excel 校验",
    "Desktop Utility Connection": "PackByScan 桌面工具连接",
    "Shipment Scan Confirm": "Shipment Scan 确认",
    "Shipment Scan Result Wait": "Shipment Scan 查询结果",
    "Shipment Scan Result Load": "Shipment Scan 查询结果",
    "Change Equipment ID Selection": "选择包裹/设备行",
    "Change Equipment ID Conflict": "设备号冲突",
    "Change Equipment ID Apply": "应用设备号",
    "Change Equipment ID Dialog": "修改设备号窗口",
    "Create Shipment": "Create Shipment",
    "Shipping Automation": "",
    "业务数据为空": "业务数据为空",
  };
  return labels[normalizedStep] ?? normalizedStep;
}

function formatReadableShippingFailureReason(reason) {
  let text = String(reason || "").trim();
  if (!text) {
    return "";
  }

  text = text
    .replace(/^Error:\s*/i, "")
    .replace(/\s*State:\s*\{[\s\S]*$/i, "")
    .replace(/\s*Call log:\s*[\s\S]*$/i, "")
    .replace(/\s*={3,}[\s\S]*$/i, "")
    .replace(/\s+/g, " ")
    .trim();

  const normalizedText = text.toLowerCase();
  if (normalizedText.includes("read econnreset")
    || normalizedText.includes("socket hang up")
    || normalizedText.includes("automation app proxy failed")
    || normalizedText.includes("browser page became unavailable")
    || normalizedText.includes("browser session became unavailable")
    || normalizedText.includes("target page, context or browser has been closed")
    || normalizedText.includes("target closed")
    || normalizedText.includes("page has been closed")
    || normalizedText.includes("browser has been closed")) {
    return "本地自动化执行器连接中断，可能是点击了停止、可视浏览器被关闭或执行器正在重启；请等待右侧状态刷新，未完成时用断点续跑继续。";
  }

  return text
    .replace(/^PO No\s+[^:：]+[:：]\s*/i, "")
    .replace(/^Change Equipment ID\s+[^:：]+[:：]\s*/i, "")
    .replace(/^Create Shipment\s+[^:：]+[:：]\s*/i, "")
    .replace(/target PO rows are empty\./i, "没有找到可用于 Create Shipment 的目标 PO 行。")
    .replace(/Shipment Scan filters failed\./i, "Shipment Scan 筛选失败。")
    .trim();
}

function buildRunSummaryRows(result, poResultRows, createShipmentRows) {
  return [
    { metric: "ok", value: Boolean(result?.ok) ? "true" : "false" },
    { metric: "message", value: String(result?.message || "") },
    { metric: "generatedAt", value: String(result?.generatedAt || "") },
    { metric: "inputFileName", value: String(result?.inputFileName || "") },
    { metric: "totalPoCount", value: Number(result?.totalPoCount ?? poResultRows.length) },
    { metric: "completedPoCount", value: Number(result?.completedPoCount ?? poResultRows.filter((item) => item.ok).length) },
    { metric: "failedPoCount", value: Number(result?.failedPoCount ?? poResultRows.filter((item) => !item.ok).length) },
    { metric: "businessDataEmptyPoCount", value: Number(result?.businessDataEmptyPoCount ?? poResultRows.filter((item) => isBusinessDataEmptyResult(item)).length) },
    { metric: "cartonRangeCheckCount", value: Number(result?.cartonRangeCheckCount ?? 0) },
    { metric: "cartonRangeMatchedCount", value: Number(result?.cartonRangeMatchedCount ?? 0) },
    { metric: "cartonRangeMismatchCount", value: Number(result?.cartonRangeMismatchCount ?? 0) },
    { metric: "cartonRangeSkippedCount", value: Number(result?.cartonRangeSkippedCount ?? 0) },
    { metric: "originDeclarationFillEnabled", value: Boolean(result?.originDeclarationFillEnabled) ? "true" : "false" },
    { metric: "uniqueChangeEquipmentIdCount", value: Number(result?.uniqueChangeEquipmentIdCount ?? 0) },
    { metric: "completedCreateShipmentCount", value: Number(result?.completedCreateShipmentCount ?? createShipmentRows.filter((item) => item.ok).length) },
    { metric: "failedCreateShipmentCount", value: Number(result?.failedCreateShipmentCount ?? createShipmentRows.filter((item) => !item.ok).length) },
    { metric: "businessDataEmptyCreateShipmentCount", value: Number(result?.businessDataEmptyCreateShipmentCount ?? createShipmentRows.filter((item) => isBusinessDataEmptyResult(item)).length) },
    { metric: "previewPdfDownloadEnabled", value: Boolean(result?.previewPdfDownloadEnabled) ? "true" : "false" },
    { metric: "previewPdfDownloadRootDirectory", value: String(result?.previewPdfDownloadRootDirectory || "") },
    { metric: "previewPdfDownloadDirectory", value: String(result?.previewPdfDownloadDirectory || "") },
    { metric: "previewPdfDownloadedCount", value: Number(result?.previewPdfDownloadedCount ?? 0) },
    { metric: "previewPdfDownloadFailedCount", value: Number(result?.previewPdfDownloadFailedCount ?? 0) },
    { metric: "previewPdfDownloadSkippedCount", value: Number(result?.previewPdfDownloadSkippedCount ?? 0) },
    { metric: "finalUrl", value: String(result?.finalUrl || "") },
  ];
}

function summarizeCartonRangeChecks(rows) {
  const checks = (Array.isArray(rows) ? rows : [])
    .map((item) => item?.cartonRangeCheck)
    .filter(Boolean);
  const skippedCount = checks.filter((item) => item?.status === "skipped" || item?.rangeMatched === null).length;
  const matchedCount = checks.filter((item) => item?.rangeMatched === true).length;
  const mismatchCount = checks.filter((item) => item?.rangeMatched === false).length;
  return {
    checkedCount: matchedCount + mismatchCount,
    matchedCount,
    mismatchCount,
    skippedCount,
  };
}

function countBusinessDataEmptyResults(rows) {
  return Array.isArray(rows)
    ? rows.filter((item) => isBusinessDataEmptyResult(item)).length
    : 0;
}

function isBusinessDataEmptyResult(item) {
  if (!item || item.ok) {
    return false;
  }

  if (String(item.errorCode || "") === BUSINESS_DATA_EMPTY_CODE) {
    return true;
  }

  return classifyPoFailureStep(item.failedStep || item.failureReason || item.error || "") === "业务数据为空";
}

function isBusinessDataEmptyReason(reason) {
  const normalizedReason = String(reason || "").toLowerCase();
  return normalizedReason.includes("业务数据为空")
    || normalizedReason.includes("business data empty")
    || normalizedReason.includes(BUSINESS_DATA_EMPTY_CODE.toLowerCase())
    || normalizedReason.includes("no shipment rows were loaded")
    || normalizedReason.includes("shipment grid stayed empty")
    || normalizedReason.includes("shipment grid did not switch")
    || normalizedReason.includes("timed out waiting for shipment rows")
    || normalizedReason.includes("no rows were loaded after confirming filters")
    || normalizedReason.includes("timed out waiting for filtered grid rows")
    || normalizedReason.includes("grid did not switch to rows for this equipment number")
    || normalizedReason.includes("no grid rows matched")
    || normalizedReason.includes("grid rows were not fully selected")
    || normalizedReason.includes("shipment rows were not fully selected");
}

function classifyPoFailureStep(reason) {
  const normalizedReason = String(reason || "").toLowerCase();
  if (!normalizedReason) {
    return "Shipping Automation";
  }

  if (normalizedReason.includes("po no is empty")) {
    return "Workbook Validation";
  }

  if (normalizedReason.includes("change equipment id is empty")) {
    return "Workbook Validation";
  }

  if (isBusinessDataEmptyReason(reason)) {
    return "业务数据为空";
  }

  if (normalizedReason.includes("desktop utility")
    || normalizedReason.includes("packbyscan")
    || normalizedReason.includes("桌面工具连接超时")) {
    return "Desktop Utility Connection";
  }

  if (normalizedReason.includes("shipment scan ok button")) {
    return "Shipment Scan Confirm";
  }

  if (normalizedReason.includes("timed out waiting for shipment rows")) {
    return "Shipment Scan Result Wait";
  }

  if (normalizedReason.includes("no shipment rows were loaded")) {
    return "Shipment Scan Result Load";
  }

  if (normalizedReason.includes("shipment grid stayed empty")) {
    return "Shipment Scan Result Load";
  }

  if (normalizedReason.includes("did not switch to rows for this po")) {
    return "Shipment Scan Result Load";
  }

  if (normalizedReason.includes("package range")) {
    return "Change Equipment ID Selection";
  }

  if (normalizedReason.includes("container/equipment number is already in used")
    || normalizedReason.includes("container/equipment number is already in use")
    || normalizedReason.includes("please input another one")
    || normalizedReason.includes("x-shadow modal detected")) {
    return "Change Equipment ID Conflict";
  }

  if (normalizedReason.includes("apply did not finish")) {
    return "Change Equipment ID Apply";
  }

  if (normalizedReason.includes("change equipment id dialog")) {
    return "Change Equipment ID Dialog";
  }

  if (normalizedReason.includes("create shipment")) {
    return "Create Shipment";
  }

  return "Shipping Automation";
}

function assertWorkbookPayload(body) {
  const fileBase64 = String(body?.fileBase64 || body?.fileContentBase64 || "").trim();
  if (!fileBase64) {
    const error = new Error("fileBase64 must be a non-empty base64 string.");
    error.statusCode = 400;
    throw error;
  }

  const inputFileName = normalizeUploadFileName(body);
  if (inputFileName && !/\.(xls|xlsx|xlsm)$/i.test(inputFileName)) {
    const error = new Error("Uploaded file must be an .xls, .xlsx or .xlsm workbook.");
    error.statusCode = 400;
    throw error;
  }

  const normalizedBase64 = fileBase64.replace(/^data:.*;base64,/, "");
  const workbookBuffer = Buffer.from(normalizedBase64, "base64");
  if (!workbookBuffer.length) {
    const error = new Error("Decoded workbook content is empty.");
    error.statusCode = 400;
    throw error;
  }

  return workbookBuffer;
}

function extractInfornexusAutoAddRowsFromWorkbookPayload(body) {
  const workbookBuffer = assertWorkbookPayload(body);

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
    header: 1,
    defval: "",
  });

  const idRows = [];
  for (let index = 1; index < rows.length; index += 1) {
    const row = rows[index];
    const value = Array.isArray(row) ? String(row[1] ?? "").trim() : "";
    if (value && value.length === 10) {
      idRows.push({
        rowIndex: index + 1,
        id: value,
      });
    }
  }

  if (idRows.length === 0) {
    const error = new Error("Uploaded workbook must contain at least one 10-character ID in the second column.");
    error.statusCode = 400;
    throw error;
  }

  return idRows;
}

function extractPoRowsFromWorkbookPayload(body, options = {}) {
  const fileBase64 = String(body?.fileBase64 || body?.fileContentBase64 || "").trim();
  if (!fileBase64) {
    const error = new Error("fileBase64 must be a non-empty base64 string.");
    error.statusCode = 400;
    throw error;
  }

  const normalizedBase64 = fileBase64.replace(/^data:.*;base64,/, "");
  const workbookBuffer = Buffer.from(normalizedBase64, "base64");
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
  const isXinlongtaiWorkbook = Boolean(options?.isXinlongtaiWorkbook);
  const rows = xlsx.utils.sheet_to_json(worksheet, {
    defval: "",
    raw: false,
  });

  const poRows = rows
    .map((row, index) => ({
      rowIndex: index + 2,
      poNo: extractPoNoValue(row, { isXinlongtaiWorkbook }),
      changeEquipmentId: extractChangeEquipmentIdValue(row),
      cartons: extractCartonsValue(row),
      issueDate: extractIssueDateValue(row),
      invoiceNumber: extractInvoiceNumberValue(row, { isXinlongtaiWorkbook }),
      originDeclarationRemark: extractOriginDeclarationRemarkValue(row),
      originalRow: row,
    }))
    .filter((row) => row.poNo);

  if (poRows.length === 0) {
    const error = new Error("Uploaded workbook must contain at least one non-empty PO No value.");
    error.statusCode = 400;
    throw error;
  }

  return poRows;
}

function resolveWorksheetName(workbook, preferredSheetName) {
  if (preferredSheetName && workbook?.SheetNames?.includes(preferredSheetName)) {
    return preferredSheetName;
  }

  return Array.isArray(workbook?.SheetNames) ? workbook.SheetNames[0] || "" : "";
}

function extractPoNoValue(row, options = {}) {
  if (!row || typeof row !== "object") {
    return "";
  }

  const directValue = row["PO No"]
    ?? row["PO NO"]
    ?? row["PO no"]
    ?? row["PO No1"]
    ?? row["PO NO1"]
    ?? row["PO no1"]
    ?? row["PO No."]
    ?? row["PO Number"]
    ?? row["PO NUMBER"]
    ?? row["P/O Number"]
    ?? row["P/O NUMBER"]
    ?? row["Purchase Order Number"]
    ?? row["PO"];
  if (directValue !== undefined && directValue !== null && String(directValue).trim()) {
    return String(directValue).trim();
  }

  const poKey = Object.keys(row).find((key) => {
    const normalizedKey = normalizeHeaderName(key);
    return isPoNoHeader(normalizedKey, options);
  });
  return poKey ? String(row[poKey] ?? "").trim() : "";
}

function isPoNoHeader(normalizedKey, options = {}) {
  return normalizedKey === "pono"
    || normalizedKey === "pono1"
    || normalizedKey === "ponumber"
    || normalizedKey === "purchaseordernumber"
    || normalizedKey === "purchaseorder"
    || normalizedKey === "orderno"
    || normalizedKey === "order"
    || (options?.isXinlongtaiWorkbook && normalizedKey === "po");
}

function extractChangeEquipmentIdValue(row) {
  if (!row || typeof row !== "object") {
    return "";
  }

  const directValue = row["change equipment ID"] ?? row["Change Equipment ID"] ?? row["Change equipment ID"];
  if (directValue !== undefined && directValue !== null && String(directValue).trim()) {
    return String(directValue).trim();
  }

  const equipmentKey = Object.keys(row).find((key) => normalizeHeaderName(key) === "changeequipmentid");
  return equipmentKey ? String(row[equipmentKey] ?? "").trim() : "";
}

function extractCartonsValue(row) {
  if (!row || typeof row !== "object") {
    return "";
  }

  const preferredKeys = [
    "cartons",
    "Cartons",
    "CARTONS",
    "carton",
    "Carton",
    "CARTON",
  ];
  for (const key of preferredKeys) {
    const value = row[key];
    if (value !== undefined && value !== null && String(value).trim()) {
      return String(value).trim();
    }
  }

  const cartonsKey = Object.keys(row).find((key) => {
    const normalizedKey = normalizeHeaderName(key);
    return normalizedKey === "cartons" || normalizedKey === "carton";
  });
  return cartonsKey ? String(row[cartonsKey] ?? "").trim() : "";
}

function extractIssueDateValue(row) {
  if (!row || typeof row !== "object") {
    return "";
  }

  const preferredKeys = [
    "Issue Date",
    "issue date",
    "PODD Date",
    "PODD DATE",
    "PODD  Date",
    "podd date",
    "PODD",
    "Date",
    "date",
  ];
  for (const key of preferredKeys) {
    const value = row[key];
    if (value !== undefined && value !== null && String(value).trim()) {
      return String(value).trim();
    }
  }

  const dateKey = Object.keys(row).find((key) => {
    const normalizedKey = normalizeHeaderName(key);
    return normalizedKey === "issuedate"
      || normalizedKey === "podddate"
      || normalizedKey === "date";
  });
  return dateKey ? String(row[dateKey] ?? "").trim() : "";
}

function extractInvoiceNumberValue(row) {
  if (!row || typeof row !== "object") {
    return "";
  }

  const preferredKeys = [
    "Invoice Number",
    "invoice number",
    "Invoice No",
    "Invoice No.",
    "invoice no",
    "Inv Number",
    "inv number",
    "INV NUMBER",
    "Invoice",
  ];
  for (const key of preferredKeys) {
    const value = row[key];
    if (value !== undefined && value !== null && String(value).trim()) {
      return String(value).trim();
    }
  }

  const invoiceKey = Object.keys(row).find((key) => {
    const normalizedKey = normalizeHeaderName(key);
    return normalizedKey === "invoicenumber"
      || normalizedKey === "invoiceno"
      || normalizedKey === "invnumber"
      || normalizedKey === "invoice"
      || normalizedKey === "invno";
  });
  return invoiceKey ? String(row[invoiceKey] ?? "").trim() : "";
}

function extractOriginDeclarationRemarkValue(row) {
  if (!row || typeof row !== "object") {
    return "";
  }

  const preferredKeys = [
    "remark",
    "Remark",
    "REMARK",
    "remarks",
    "Remarks",
    "REMARKS",
  ];
  for (const key of preferredKeys) {
    const value = row[key];
    if (value !== undefined && value !== null && String(value).trim()) {
      return String(value).trim();
    }
  }

  const remarkKey = Object.keys(row).find((key) => {
    const normalizedKey = normalizeHeaderName(key);
    return normalizedKey === "remark"
      || normalizedKey === "remarks";
  });
  return remarkKey ? String(row[remarkKey] ?? "").trim() : "";
}

function collectCreateShipmentBatches(poRows) {
  const batches = [];
  const batchByEquipmentId = new Map();

  for (const row of Array.isArray(poRows) ? poRows : []) {
    const poNo = String(row?.poNo || "").trim();
    const changeEquipmentId = String(row?.changeEquipmentId || "").trim();
    const issueDate = String(row?.issueDate || "").trim();
    const invoiceNumber = String(row?.invoiceNumber || "").trim();
    const originDeclarationRemark = String(row?.originDeclarationRemark || "").trim();
    if (!poNo || !changeEquipmentId) {
      continue;
    }

    let batch = batchByEquipmentId.get(changeEquipmentId);
    if (!batch) {
      batch = {
        changeEquipmentId,
        poNos: [],
        targetPairs: [],
        issueDate: "",
        issueDateSource: "",
        invoiceNumber: "",
        invoiceNumberSource: "",
        invoiceNumberConflict: false,
      };
      batchByEquipmentId.set(changeEquipmentId, batch);
      batches.push(batch);
    }

    if (!batch.poNos.includes(poNo)) {
      batch.poNos.push(poNo);
    }

    batch.targetPairs.push({
      rowIndex: Number(row?.rowIndex || 0),
      poNo,
      changeEquipmentId,
      issueDate,
      invoiceNumber,
      originDeclarationRemark,
    });

    if (issueDate && !batch.issueDate) {
      batch.issueDate = issueDate;
      batch.issueDateSource = `row ${Number(row?.rowIndex || 0)}`;
    }

    if (invoiceNumber && !batch.invoiceNumber) {
      batch.invoiceNumber = invoiceNumber;
      batch.invoiceNumberSource = `row ${Number(row?.rowIndex || 0)}`;
    } else if (
      invoiceNumber
      && batch.invoiceNumber
      && batch.invoiceNumber !== invoiceNumber
    ) {
      batch.invoiceNumberConflict = true;
    }
  }

  return batches;
}

function normalizeIssueDateParts(value) {
  return parseXinlongtaiBusinessDate(value);
}

function collectUniqueChangeEquipmentIds(poRows) {
  const uniqueIds = [];
  const seen = new Set();

  for (const row of Array.isArray(poRows) ? poRows : []) {
    const normalizedValue = String(row?.changeEquipmentId || "").trim();
    if (!normalizedValue || seen.has(normalizedValue)) {
      continue;
    }

    seen.add(normalizedValue);
    uniqueIds.push(normalizedValue);
  }

  return uniqueIds;
}

function normalizeHeaderName(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function exactTextRegex(value) {
  return new RegExp(`^\\s*${escapeRegExp(value)}\\s*$`, "i");
}

function escapeRegExp(value) {
  return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeUploadFileName(body) {
  return String(body?.fileName || body?.filename || "").trim();
}

async function waitForAny(page, attempts) {
  const errors = [];
  const runners = attempts.map(async (attempt) => {
    try {
      return await attempt(page);
    } catch (error) {
      errors.push(error);
      throw error;
    }
  });

  try {
    return await Promise.any(runners);
  } catch (error) {
    throw errors[errors.length - 1] || error || new Error("No expected page state was reached.");
  }
}

function isClosedTargetError(error) {
  const normalizedMessage = String(error?.message || error || "").toLowerCase();
  return normalizedMessage.includes("target page, context or browser has been closed")
    || normalizedMessage.includes("target closed")
    || normalizedMessage.includes("page has been closed")
    || normalizedMessage.includes("browser has been closed")
    || normalizedMessage.includes("context has been closed")
    || normalizedMessage.includes("page crashed");
}

function isTransientExecutionContextError(error) {
  const normalizedMessage = String(error?.message || error || "").toLowerCase();
  return normalizedMessage.includes("execution context was destroyed")
    || normalizedMessage.includes("cannot find context with specified id")
    || normalizedMessage.includes("most likely because of a navigation");
}

function trackBrowserLifecycle(page, context, browser) {
  const state = {
    pageClosed: false,
    pageCrashed: false,
    contextClosed: false,
    browserDisconnected: false,
    events: [],
  };

  const record = (type, details = {}) => {
    state.events.push({
      type,
      at: new Date().toISOString(),
      ...details,
    });
    if (state.events.length > 12) {
      state.events = state.events.slice(-12);
    }
  };

  page.on("close", () => {
    state.pageClosed = true;
    record("page-close", { url: safePageUrl(page) });
  });
  page.on("crash", () => {
    state.pageCrashed = true;
    record("page-crash");
  });
  context.on("close", () => {
    state.contextClosed = true;
    record("context-close");
  });
  browser?.on("disconnected", () => {
    state.browserDisconnected = true;
    record("browser-disconnected");
  });

  return state;
}

function hasPageLifecycleEnded(page, lifecycle) {
  return Boolean(
    !page
    || page.isClosed()
    || lifecycle?.pageClosed
    || lifecycle?.pageCrashed
    || lifecycle?.contextClosed
    || lifecycle?.browserDisconnected,
  );
}

function describeLifecycleEvents(lifecycle) {
  const lastEvent = Array.isArray(lifecycle?.events) ? lifecycle.events[lifecycle.events.length - 1] : null;
  if (!lastEvent?.type) {
    return "";
  }

  return `Last lifecycle event: ${lastEvent.type} at ${lastEvent.at}.`;
}

function resolveShippingAutomationBadgeTitle(options = {}) {
  const shipping2BulkType = String(options?.shipping2BulkType || "").trim();
  if (shipping2BulkType === "released") {
    return "Shipping2 Released Bulk 自动化";
  }
  if (shipping2BulkType === "unreleased") {
    return "Shipping2 Unreleased Bulk 自动化";
  }

  if (options?.shouldFillPoNumbers) {
    return isAssignEquipmentShipmentScanAction(options?.shipmentScanAction)
      ? "万代 Shipping 自动化"
      : "新龙泰 Shipping 自动化";
  }

  if (options?.targetPage === "event-management") {
    return "Infor Nexus Event Management 自动化";
  }

  if (options?.targetPage === "home") {
    return "Infor Nexus 登录自动化";
  }

  return "Infor Nexus Shipment Scan 自动化";
}

function buildAutomationProgress(message, details = {}) {
  const phase = String(details?.phase || "").trim();
  const current = Number(details?.currentCount || 0);
  const completed = Number(details?.completedCount || 0);
  const failed = Number(details?.failedCount || 0);
  const total = Number(details?.totalCount || 0);
  const countValue = current > 0 ? current : completed;
  const countRatio = total > 0 ? Math.min(Math.max(countValue / total, 0), 1) : 0;
  let percentage = resolveAutomationPhaseProgress(phase);

  if (phase === "shipment-scan-po" && total > 0) {
    percentage = Math.round(55 + countRatio * 28);
  } else if (phase === "create-shipment" && total > 0) {
    percentage = Math.round(84 + countRatio * 12);
  } else if (/shipping2/i.test(phase) && total > 0) {
    percentage = Math.round(45 + countRatio * 45);
  } else if ((phase === "complete" || phase.endsWith("-complete")) && percentage < 100) {
    percentage = 100;
  }

  if (phase === "failed" || phase === "business-empty" || phase === "error") {
    percentage = Math.max(percentage, total > 0 ? Math.round(55 + countRatio * 35) : 100);
  }

  return {
    phase,
    message: String(message || ""),
    percentage: Math.min(Math.max(percentage, 0), 100),
    currentCount: current,
    completedCount: completed,
    failedCount: failed,
    totalCount: total,
    updatedAt: new Date().toISOString(),
  };
}

function resolveAutomationPhaseProgress(phase) {
  const progressByPhase = {
    "open-login": 8,
    login: 18,
    "logged-in": 28,
    "open-shipment-scan": 42,
    "shipment-scan-ready": 55,
    "open-event-management": 42,
    "event-management-ready": 55,
    "open-shipping2-worksheet": 62,
    "shipping2-worksheet-ready": 68,
    shipping: 50,
    "shipment-scan-po": 58,
    "create-shipment": 86,
    "preview-pdf-download": 96,
    complete: 100,
    failed: 100,
    error: 100,
    "business-empty": 100,
  };
  return progressByPhase[phase] ?? 35;
}

async function showAutomationBadge(target, options = {}) {
  if (!target || typeof target.evaluate !== "function") {
    return;
  }

  const targets = [target];
  if (typeof target.frames === "function") {
    targets.push(...target.frames());
  }

  const uniqueTargets = Array.from(new Set(targets)).filter(
    (item) => item && typeof item.evaluate === "function",
  );
  const payload = {
    id: "tos-browser-automation-status-badge",
    title: String(options?.title || "TOS 浏览器自动化"),
    message: String(options?.message || "自动化正在执行"),
    details: normalizeAutomationBadgeDetails(options?.details),
    progress: normalizeAutomationBadgeProgress(options?.progress || options?.details),
  };

  await Promise.allSettled(uniqueTargets.map((item) => injectAutomationBadge(item, payload)));
}

function normalizeAutomationBadgeProgress(progress = {}) {
  return {
    phase: String(progress?.phase || ""),
    message: String(progress?.message || ""),
    percentage: Math.min(Math.max(Number(progress?.percentage || 0), 0), 100),
    currentCount: Number(progress?.currentCount || 0),
    completedCount: Number(progress?.completedCount || 0),
    failedCount: Number(progress?.failedCount || 0),
    totalCount: Number(progress?.totalCount || 0),
  };
}

function normalizeAutomationBadgeDetails(details = {}) {
  const normalized = {
    phase: String(details?.phase || ""),
    inputFileName: String(details?.inputFileName || ""),
    selectedAction: String(details?.selectedAction || ""),
    poNo: String(details?.poNo || ""),
    changeEquipmentId: String(details?.changeEquipmentId || ""),
    id: String(details?.id || ""),
    failedStep: String(details?.failedStep || ""),
    currentCount: Number(details?.currentCount || 0),
    completedCount: Number(details?.completedCount || 0),
    failedCount: Number(details?.failedCount || 0),
    totalCount: Number(details?.totalCount || 0),
  };

  if (Array.isArray(details?.poNos)) {
    normalized.poNos = details.poNos
      .map((item) => String(item || "").trim())
      .filter(Boolean)
      .slice(0, 4);
  } else {
    normalized.poNos = [];
  }

  return normalized;
}

async function injectAutomationBadge(target, payload) {
  await target.evaluate(({ id, title, message, details, progress }) => {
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
        "left:18px",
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
        "pointer-events:auto",
      ].join(";");

      const titleNode = document.createElement("div");
      titleNode.setAttribute("data-tos-badge-drag-handle", "true");
      titleNode.style.cssText = "display:flex;align-items:center;gap:8px;font-size:14px;font-weight:800;margin-bottom:5px;cursor:move;user-select:none;";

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

      const progressNode = document.createElement("div");
      progressNode.setAttribute("data-tos-badge-progress", "true");
      progressNode.style.cssText = [
        "height:6px",
        "margin-top:8px",
        "border-radius:999px",
        "overflow:hidden",
        "background:rgba(14,165,233,.14)",
      ].join(";");

      const progressFill = document.createElement("span");
      progressFill.setAttribute("data-tos-badge-progress-fill", "true");
      progressFill.style.cssText = [
        "display:block",
        "width:0%",
        "height:100%",
        "border-radius:inherit",
        "background:linear-gradient(90deg,#0ea5e9,#14b8a6)",
        "transition:width .35s ease",
      ].join(";");
      progressNode.appendChild(progressFill);

      const metaNode = document.createElement("div");
      metaNode.setAttribute("data-tos-badge-meta", "true");
      metaNode.style.cssText = "margin-top:5px;font-size:11px;color:#0369a1;word-break:break-word;";

      root.append(titleNode, messageNode, progressNode, metaNode);
      document.documentElement.appendChild(root);
    }

    root.style.pointerEvents = "auto";
    const dragHandle = root.querySelector("[data-tos-badge-drag-handle]");
    if (dragHandle && root.getAttribute("data-tos-badge-drag-bound") !== "true") {
      root.setAttribute("data-tos-badge-drag-bound", "true");
      dragHandle.addEventListener("pointerdown", (event) => {
        if (event.button !== 0) return;
        const rect = root.getBoundingClientRect();
        const startX = event.clientX;
        const startY = event.clientY;
        const startLeft = rect.left;
        const startTop = rect.top;
        root.style.right = "auto";
        root.style.bottom = "auto";
        root.style.left = `${startLeft}px`;
        root.style.top = `${startTop}px`;

        const move = (moveEvent) => {
          const maxLeft = Math.max(8, window.innerWidth - root.offsetWidth - 8);
          const maxTop = Math.max(8, window.innerHeight - root.offsetHeight - 8);
          const nextLeft = Math.min(Math.max(8, startLeft + moveEvent.clientX - startX), maxLeft);
          const nextTop = Math.min(Math.max(8, startTop + moveEvent.clientY - startY), maxTop);
          root.style.left = `${nextLeft}px`;
          root.style.top = `${nextTop}px`;
        };

        const stop = () => {
          document.removeEventListener("pointermove", move, true);
          document.removeEventListener("pointerup", stop, true);
          document.removeEventListener("pointercancel", stop, true);
        };

        document.addEventListener("pointermove", move, true);
        document.addEventListener("pointerup", stop, true);
        document.addEventListener("pointercancel", stop, true);
        dragHandle.setPointerCapture?.(event.pointerId);
        event.preventDefault();
      });
    }

    const phase = asText(details?.phase);
    const failed = phase === "failed" || phase === "error";
    const businessEmpty = phase === "business-empty";
    const complete = phase === "complete" || phase.endsWith("-complete");
    root.style.borderColor = failed ? "#dc2626" : businessEmpty ? "#f59e0b" : complete ? "#059669" : "#0ea5e9";
    root.style.background = failed ? "#fef2f2" : businessEmpty ? "#fffbeb" : complete ? "#ecfdf5" : "#f8fafc";

    const dot = root.querySelector("[data-tos-badge-dot]");
    if (dot) {
      const color = failed ? "#ef4444" : businessEmpty ? "#f59e0b" : complete ? "#10b981" : "#0ea5e9";
      dot.style.background = color;
      dot.style.boxShadow = failed
        ? "0 0 0 5px rgba(239,68,68,.14)"
        : businessEmpty
          ? "0 0 0 5px rgba(245,158,11,.18)"
          : complete
            ? "0 0 0 5px rgba(16,185,129,.14)"
            : "0 0 0 5px rgba(14,165,233,.16)";
    }

    const titleNode = root.querySelector("[data-tos-badge-title]");
    if (titleNode) {
      titleNode.textContent = asText(title) || "TOS 浏览器自动化";
    }

    const messageNode = root.querySelector("[data-tos-badge-message]");
    if (messageNode) {
      messageNode.textContent = asText(message) || "自动化正在执行";
    }

    let progressNode = root.querySelector("[data-tos-badge-progress]");
    if (!progressNode) {
      progressNode = document.createElement("div");
      progressNode.setAttribute("data-tos-badge-progress", "true");
      progressNode.style.cssText = "height:6px;margin-top:8px;border-radius:999px;overflow:hidden;background:rgba(14,165,233,.14);";
      const progressFill = document.createElement("span");
      progressFill.setAttribute("data-tos-badge-progress-fill", "true");
      progressFill.style.cssText = "display:block;width:0%;height:100%;border-radius:inherit;background:linear-gradient(90deg,#0ea5e9,#14b8a6);transition:width .35s ease;";
      progressNode.appendChild(progressFill);
      const metaNode = root.querySelector("[data-tos-badge-meta]");
      root.insertBefore(progressNode, metaNode || null);
    }

    const progressFill = root.querySelector("[data-tos-badge-progress-fill]");
    if (progressNode && progressFill) {
      const percentage = Math.max(0, Math.min(100, Number(progress?.percentage || 0)));
      progressNode.style.display = percentage > 0 ? "block" : "none";
      progressFill.style.width = `${percentage}%`;
      progressFill.setAttribute("aria-valuenow", String(percentage));
    }

    const metaNode = root.querySelector("[data-tos-badge-meta]");
    if (metaNode) {
      const parts = [];
      const percentage = Math.max(0, Math.min(100, Number(progress?.percentage || 0)));
      const current = Number(details?.currentCount || 0);
      const completed = Number(details?.completedCount || 0);
      const total = Number(details?.totalCount || 0);
      const failedCount = Number(details?.failedCount || 0);
      const poNo = asText(details?.poNo);
      const changeEquipmentId = asText(details?.changeEquipmentId);
      const idValue = asText(details?.id);
      const selectedAction = asText(details?.selectedAction);
      const failedStep = asText(details?.failedStep);
      const fileName = asText(details?.inputFileName);
      const poNos = Array.isArray(details?.poNos) ? details.poNos.map(asText).filter(Boolean) : [];

      if (current > 0 && total > 0) parts.push(`${current}/${total}`);
      else if (completed > 0 && total > 0) parts.push(`完成 ${completed}/${total}`);
      else if (total > 0) parts.push(`共 ${total}`);
      if (percentage > 0) parts.push(`${percentage}%`);
      if (failedCount > 0) parts.push(`失败 ${failedCount}`);
      if (poNo) parts.push(`PO ${poNo}`);
      if (changeEquipmentId) parts.push(`设备 ${changeEquipmentId}`);
      if (idValue) parts.push(`ID ${idValue}`);
      if (poNos.length > 0) parts.push(`PO ${poNos.join(", ")}`);
      if (selectedAction) parts.push(selectedAction);
      if (failedStep) parts.push(failedStep);
      if (fileName) parts.push(fileName.slice(0, 48));

      metaNode.textContent = parts.join(" · ");
      metaNode.style.display = parts.length > 0 ? "block" : "none";
    }
  }, payload).catch(() => {});
}

function normalizeRunError(error, page, lifecycle, fallbackMessage) {
  if (isClosedTargetError(error) || hasPageLifecycleEnded(page, lifecycle)) {
    const lifecycleMessage = describeLifecycleEvents(lifecycle);
    return new Error(
      [fallbackMessage, lifecycleMessage].filter(Boolean).join(" "),
    );
  }

  return error instanceof Error ? error : new Error(String(error));
}

function safePageUrl(page) {
  try {
    return page?.url?.() || "";
  } catch {
    return "";
  }
}

async function safePageTitle(page) {
  if (!page || page.isClosed()) {
    return "";
  }

  return page.title().catch(() => "");
}

function authorize(req, body) {
  if (!config.token) return;

  const headerToken = req.headers["x-executor-token"];
  const bodyToken = body?.token;
  if (headerToken === config.token || bodyToken === config.token) {
    return;
  }

  const error = new Error("Unauthorized executor request.");
  error.statusCode = 401;
  throw error;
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
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(payload, null, 2));
}

async function trySendArtifactDownload(requestPath, res) {
  const artifactEntry = resolveArtifactDownload(requestPath);
  if (!artifactEntry) {
    return false;
  }

  if (!existsSync(artifactEntry.filePath)) {
    sendJson(res, 404, {
      ok: false,
      message: "Requested artifact does not exist yet.",
      path: requestPath,
    });
    return true;
  }

  const buffer = await readFile(artifactEntry.filePath);
  res.writeHead(200, {
    "Content-Type": artifactEntry.contentType,
    "Content-Disposition": `attachment; filename="${artifactEntry.downloadName}"`,
    "Cache-Control": "no-store",
  });
  res.end(buffer);
  return true;
}

function resolveArtifactDownload(requestPath) {
  const normalizedPath = String(requestPath || "");
  const artifactMap = {
    "/artifacts/last-result.json": {
      filePath: path.join(artifactsDir, "last-result.json"),
      contentType: "application/json; charset=utf-8",
      downloadName: "shipping-last-result.json",
    },
    "/api/artifacts/last-result.json": {
      filePath: path.join(artifactsDir, "last-result.json"),
      contentType: "application/json; charset=utf-8",
      downloadName: "shipping-last-result.json",
    },
    "/artifacts/last-result.xlsx": {
      filePath: path.join(artifactsDir, "last-result.xlsx"),
      contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      downloadName: "shipping-last-result.xlsx",
    },
    "/api/artifacts/last-result.xlsx": {
      filePath: path.join(artifactsDir, "last-result.xlsx"),
      contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      downloadName: "shipping-last-result.xlsx",
    },
    "/artifacts/last-failed-po-rows.json": {
      filePath: path.join(artifactsDir, "last-failed-po-rows.json"),
      contentType: "application/json; charset=utf-8",
      downloadName: "shipping-last-failed-po-rows.json",
    },
    "/api/artifacts/last-failed-po-rows.json": {
      filePath: path.join(artifactsDir, "last-failed-po-rows.json"),
      contentType: "application/json; charset=utf-8",
      downloadName: "shipping-last-failed-po-rows.json",
    },
    "/artifacts/last-failed-po-rows.xlsx": {
      filePath: path.join(artifactsDir, "last-failed-po-rows.xlsx"),
      contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      downloadName: "shipping-last-failed-po-rows.xlsx",
    },
    "/api/artifacts/last-failed-po-rows.xlsx": {
      filePath: path.join(artifactsDir, "last-failed-po-rows.xlsx"),
      contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      downloadName: "shipping-last-failed-po-rows.xlsx",
    },
    "/artifacts/last-carton-range-check.xlsx": {
      filePath: path.join(artifactsDir, "last-carton-range-check.xlsx"),
      contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      downloadName: "shipping-last-carton-range-check.xlsx",
    },
    "/api/artifacts/last-carton-range-check.xlsx": {
      filePath: path.join(artifactsDir, "last-carton-range-check.xlsx"),
      contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      downloadName: "shipping-last-carton-range-check.xlsx",
    },
  };

  if (artifactMap[normalizedPath]) {
    return artifactMap[normalizedPath];
  }

  const dynamicMatch = normalizedPath.match(/^\/(?:api\/)?artifacts\/([A-Za-z0-9._-]+\.(?:json|xlsx|png|pdf))$/);
  if (!dynamicMatch) {
    return null;
  }

  const downloadName = dynamicMatch[1];
  const filePath = path.resolve(artifactsDir, downloadName);
  if (!filePath.startsWith(path.resolve(artifactsDir) + path.sep)) {
    return null;
  }

  const ext = path.extname(downloadName).toLowerCase();
  const contentType = ext === ".xlsx"
    ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    : ext === ".pdf"
      ? "application/pdf"
    : ext === ".png"
      ? "image/png"
      : "application/json; charset=utf-8";

  return {
    filePath,
    contentType,
    downloadName,
  };
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};

  try {
    return JSON.parse(raw);
  } catch {
    const error = new Error("Request body must be valid JSON.");
    error.statusCode = 400;
    throw error;
  }
}

async function readJsonIfExists(filePath, fallbackValue) {
  try {
    const content = await readFile(filePath, "utf8");
    return JSON.parse(content);
  } catch {
    return fallbackValue;
  }
}

async function shutdown() {
  await closeRetainedAutoAddBrowserSessions("shutdown").catch(() => {});
  await autoAddManualSessionManager.close("shutdown").catch(() => {});
  await new Promise((resolve) => server.close(resolve));
  process.exit(0);
}

function log(message, payload) {
  if (payload === undefined) {
    console.log(`[shipping-automation] ${message}`);
    return;
  }
  console.log(`[shipping-automation] ${message}`, payload);
}
