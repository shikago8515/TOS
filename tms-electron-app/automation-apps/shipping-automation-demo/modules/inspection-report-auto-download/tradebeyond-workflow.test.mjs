import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildInspectionReportPdfOptions,
  buildInspectionReportVersionCandidates,
  buildTradeBeyondInspectionReportDetailUrl,
  buildTradeBeyondInspectionReportFilterQuery,
  buildTradeBeyondInspectionReportFilterUrl,
  buildTradeBeyondInspectionReportListUrl,
  buildTradeBeyondInspectionReportPreviewUrl,
  buildTradeBeyondInspectionReportQueryUrl,
  extractTradeBeyondInspectionReportRecords,
  fetchTradeBeyondInspectionReportFilterOptions,
  installTradeBeyondBearerRoute,
  isInspectionReportPreviewVersionError,
  isRecoverableInspectionReportBrowserInterruption,
  isRecoverableInspectionReportDetailError,
  isTradeBeyondRunTerminated,
  isTradeBeyondSessionExpiredError,
  isTradeBeyondWorkflowInterruption,
  normalizeInspectionReportVersion,
  parseTradeBeyondJsonText,
  prepareTradeBeyondInspectionReportsForPo,
  reconcileInspectionReportPdfFiles,
  renderPreparedInspectionReportGroups,
  resolveUnusedFilePath,
  resolveInspectionReportDownloadConcurrency,
  resolveInspectionReportPdfWorkerCount,
  resolveTradeBeyondInspectionReportFilterFields,
  runInspectionReportPdfWorkerPool,
  runInspectionReportRetryQueue,
  switchTradeBeyondWorkingFactoryAuthorization,
  takeInspectionReportRenderSessionBatch,
} from "./tradebeyond-workflow.mjs";
import {
  formatInspectionReportRunFolderName,
  prepareInspectionReportRunDownloadDirectory,
} from "./download-directory.mjs";
import {
  buildInspectionReportChromeLaunchOptions,
  INSPECTION_REPORT_BROWSER_CHANNEL,
  INSPECTION_REPORT_BROWSER_ENGINE,
} from "./browser-launch.mjs";
import {
  normalizeManualPoNumbers,
  validateInspectionReportWorkbookPayload,
} from "./workbook.mjs";

assert.equal(resolveInspectionReportDownloadConcurrency({}), 6);
assert.equal(resolveInspectionReportDownloadConcurrency({ downloadConcurrency: 1 }), 1);
assert.equal(resolveInspectionReportDownloadConcurrency({ downloadConcurrency: 4.9 }), 4);
assert.equal(resolveInspectionReportDownloadConcurrency({ downloadConcurrency: 99 }), 6);
assert.equal(resolveInspectionReportDownloadConcurrency({ downloadConcurrency: "invalid" }), 6);
assert.equal(resolveInspectionReportPdfWorkerCount({ groupCount: 22, workerCount: 6 }), 6);
assert.equal(resolveInspectionReportPdfWorkerCount({ groupCount: 3, workerCount: 6 }), 3);
assert.equal(resolveInspectionReportPdfWorkerCount({ groupCount: 0, workerCount: 6 }), 0);
assert.equal(resolveInspectionReportPdfWorkerCount({ groupCount: 22, workerCount: 2 }), 2);
assert.equal(INSPECTION_REPORT_BROWSER_ENGINE, "chromium");
assert.equal(INSPECTION_REPORT_BROWSER_CHANNEL, "chrome");
assert.deepEqual(
  buildInspectionReportChromeLaunchOptions(
    { args: ["--disable-gpu"], channel: "msedge" },
    { headless: true },
  ),
  {
    args: ["--disable-gpu"],
    channel: "chrome",
    headless: true,
  },
);
assert.deepEqual(buildInspectionReportVersionCandidates(2), [2]);
assert.deepEqual(
  buildInspectionReportVersionCandidates(2, true),
  [2, 0, 1],
);
assert.deepEqual(
  buildInspectionReportVersionCandidates(5, true),
  [5, 0, 1, 2],
);
assert.equal(normalizeInspectionReportVersion(0), 0);
assert.equal(normalizeInspectionReportVersion("0"), 0);
assert.equal(normalizeInspectionReportVersion(undefined), 2);
assert.deepEqual(buildInspectionReportVersionCandidates(0), [0]);
assert.deepEqual(buildInspectionReportVersionCandidates(0, true), [0, 1, 2]);
assert.equal(
  buildTradeBeyondInspectionReportDetailUrl("QCR2607-138952", 0),
  "https://adidas.tradebeyond.com/api/inspect_reports/QCR2607-138952/0",
);
assert.equal(
  buildTradeBeyondInspectionReportPreviewUrl("QCR2607-138952", 0),
  "https://adidas.tradebeyond.com/document-review/quality/inspectReport/QCR2607-138952",
);
assert.equal(
  buildTradeBeyondInspectionReportPreviewUrl("QCR2607-170584", 2),
  "https://adidas.tradebeyond.com/document-review/quality/inspectReport/QCR2607-170584/2",
);
assert.equal(
  buildTradeBeyondInspectionReportFilterQuery({
    dateFilterMode: "range",
    reportDateFrom: "2026-07-01",
    reportDateTo: "2026-08-01",
    inspectors: ["Andy Kang", "Blair Yang"],
    factories: ["1L8006 DANDONG SLT GARMENT INDUSTRY CO., LTD", "1L8012 DALIAN VENT D'EST LAVODO & GARMENTS CO.,LTD"],
    fields: {
      reportDate: { fieldId: "reportDate" },
      inspectors: { fieldId: "inspectors" },
      factory: { fieldId: "factory" },
    },
  }),
  "reportDate>2026/07/01;,;reportDate<2026/08/01;,;inspectors~Andy Kang;||;inspectors~Blair Yang;,;factory~1L8006 DANDONG SLT GARMENT INDUSTRY CO., LTD;||;factory~1L8012 DALIAN VENT D'EST LAVODO & GARMENTS CO.,LTD",
);
assert.equal(
  new URL(buildTradeBeyondInspectionReportFilterUrl({
    page: 1,
    pageSize: 100,
    factories: ["Factory A"],
  })).searchParams.get("cbxql"),
  "factory~Factory A",
);
assert.deepEqual(resolveTradeBeyondInspectionReportFilterFields({
  columns: [
    { fieldId: "reportDateV2", name: "Report Date", type: "Date", esMapping: "reportDateV2:reportDate:timestamp" },
    { fieldId: "inspectorText", name: "Inspector(s)", type: "Text", esMapping: "inspectorText:inspectorsValue:string" },
    { fieldId: "factoryLink", name: "Factory Name", type: "Hyperlink", esMapping: "factoryLink:factory.name:string" },
  ],
}), {
  reportDate: { fieldId: "reportDateV2", label: "Report Date", type: "Date" },
  inspectors: { fieldId: "inspectorText", label: "Inspector(s)", type: "Text" },
  factory: { fieldId: "factoryLink", label: "Factory Name", type: "Hyperlink" },
});
const filterOptionRequests = [];
const filterOptions = await fetchTradeBeyondInspectionReportFilterOptions({
  baseUrl: "https://adidas.tradebeyond.com",
  headers: { Authorization: "Bearer test-token" },
  fetchImpl: async (url) => {
    filterOptionRequests.push(url);
    let payload;
    if (url.includes("/api/users/current")) {
      payload = {
        accountCompanyList: [{
          id: "40288e2f9e01d2ca019e035a5b99110a",
          refEntity: "FACT",
          refNo: "1L8006",
          name: "Factory A",
        }],
      };
    } else if (url.includes("/api/views/v2/inspectReportView")) {
      payload = {
        columns: [
          { fieldId: "reportDateV2", name: "Report Date", type: "Date" },
          { fieldId: "inspectorText", name: "Inspector(s)", type: "Text" },
          { fieldId: "factoryLink", name: "Factory Name", type: "Hyperlink" },
        ],
      };
    } else {
      payload = {
        totalPage: 99,
        records: [
          { reportNo: "QCR2608-000001", inspectors: "Blair Yang" },
          { reportNo: "QCR2608-000002", inspectors: "Andy Kang" },
          { reportNo: "QCR2608-000003", inspectors: "Blair Yang" },
        ],
      };
    }
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  },
});
assert.equal(filterOptionRequests.length, 3);
assert.equal(
  filterOptionRequests.filter((url) => url.includes("/api/inspectReport/view/inspectReportView")).length,
  1,
);
assert.deepEqual(filterOptions.inspectors, ["Andy Kang", "Blair Yang"]);
assert.deepEqual(filterOptions.factories, [{
  id: "40288e2f9e01d2ca019e035a5b99110a",
  code: "1L8006",
  domainId: "40288e2f9e01d2ca019e035a5b99110a",
  refNo: "1L8006",
  name: "Factory A",
}]);
const makeTestJwt = (domainId) => [
  Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url"),
  Buffer.from(JSON.stringify({ domain_id: domainId })).toString("base64url"),
  "signature",
].join(".");
const sourceFactoryToken = makeTestJwt("VDID-SOURCE");
const targetFactoryToken = makeTestJwt("VDID-TARGET");
const factorySwitchRequests = [];
const switchedFactoryAuthorization = await switchTradeBeyondWorkingFactoryAuthorization({
  authorization: {
    authMethod: "request",
    headers: { Authorization: `Bearer ${sourceFactoryToken}` },
  },
  baseUrl: "https://adidas.tradebeyond.com",
  factory: { domainId: "VDID-TARGET", name: "Dynamic Factory" },
  fetchImpl: async (url, init = {}) => {
    factorySwitchRequests.push({ url, init });
    return {
      ok: true,
      status: 200,
      text: async () => url.includes("checkSwitchVendor")
        ? JSON.stringify(targetFactoryToken)
        : "true",
    };
  },
});
assert.equal(factorySwitchRequests.length, 2);
assert.equal(
  factorySwitchRequests[0].url,
  "https://adidas.tradebeyond.com/api/users/checkSwitchVendor/domainId=VDID-TARGET",
);
assert.equal(factorySwitchRequests[1].url, "https://adidas.tradebeyond.com/api/auth/login?action=CREATE");
assert.equal(factorySwitchRequests[1].init.method, "POST");
assert.equal(factorySwitchRequests[1].init.body, targetFactoryToken);
assert.equal(switchedFactoryAuthorization.headers.Authorization, `Bearer ${targetFactoryToken}`);
let sameFactoryRequestCount = 0;
const sameFactoryAuthorization = await switchTradeBeyondWorkingFactoryAuthorization({
  authorization: { headers: { Authorization: `Bearer ${targetFactoryToken}` } },
  factory: { domainId: "VDID-TARGET", name: "Dynamic Factory" },
  fetchImpl: async () => {
    sameFactoryRequestCount += 1;
    throw new Error("same factory should not call the switch API");
  },
});
assert.equal(sameFactoryRequestCount, 0);
assert.equal(sameFactoryAuthorization.headers.Authorization, `Bearer ${targetFactoryToken}`);
assert.equal(isInspectionReportPreviewVersionError({
  code: "TRADEBEYOND_PREVIEW_LOAD_ERROR",
}), true);
assert.equal(isInspectionReportPreviewVersionError({
  code: "TRADEBEYOND_PREVIEW_FALLBACK_EXHAUSTED",
}), true);
assert.equal(isInspectionReportPreviewVersionError(new Error("transient network error")), false);
const previewLoadError = new Error(
  "Preview Report 页面未呈现报告内容；原始错误：TradeBeyond Preview Report 返回 Error loading inspection report。",
);
previewLoadError.code = "TRADEBEYOND_PREVIEW_LOAD_ERROR";
assert.equal(
  isTradeBeyondRunTerminated(previewLoadError, { isConnected: () => true }),
  false,
);
assert.equal(
  isTradeBeyondRunTerminated(previewLoadError, { isConnected: () => false }),
  true,
);
assert.equal(
  isTradeBeyondRunTerminated(new Error("browser has been closed"), {
    isConnected: () => true,
  }),
  true,
);
const emptyPreviewShellError = new Error("TradeBeyond returned an empty Angular shell");
emptyPreviewShellError.code = "TRADEBEYOND_PREVIEW_EMPTY_SHELL";
assert.equal(
  isTradeBeyondRunTerminated(emptyPreviewShellError, { isConnected: () => true }),
  false,
);
assert.equal(isTradeBeyondWorkflowInterruption(emptyPreviewShellError), false);
assert.equal(
  isTradeBeyondRunTerminated(emptyPreviewShellError, { isConnected: () => false }),
  true,
);
const previewTimeoutWithNegativeSessionDiagnostic = new Error(
  'Preview Report 页面未呈现报告内容；安全诊断：{"sessionExpiredVisible":false,"loadErrorVisible":false}；原始错误：page.waitForFunction: Timeout 60000ms exceeded.',
);
assert.equal(isTradeBeyondSessionExpiredError(previewTimeoutWithNegativeSessionDiagnostic), false);
assert.equal(
  isTradeBeyondRunTerminated(previewTimeoutWithNegativeSessionDiagnostic, {
    isConnected: () => true,
  }),
  false,
);
assert.equal(isTradeBeyondWorkflowInterruption(previewTimeoutWithNegativeSessionDiagnostic), false);
assert.equal(isTradeBeyondSessionExpiredError(new Error("Session Expired")), true);
assert.equal(
  isTradeBeyondSessionExpiredError(new Error('{"sessionExpiredVisible":true}')),
  true,
);
assert.deepEqual(buildInspectionReportPdfOptions("result.pdf"), {
  path: "result.pdf",
  format: "A4",
  printBackground: true,
  preferCSSPageSize: false,
  tagged: true,
  scale: 0.94,
  margin: {
    top: "8mm",
    right: "8mm",
    bottom: "8mm",
    left: "8mm",
  },
});
let activePdfWorkers = 0;
let maximumActivePdfWorkers = 0;
const processedPdfItems = [];
await runInspectionReportPdfWorkerPool({
  items: Array.from({ length: 18 }, (_, index) => index),
  workers: Array.from({ length: 6 }, (_, workerIndex) => ({
    available: true,
    workerIndex,
  })),
  processItem: async (worker, item) => {
    activePdfWorkers += 1;
    maximumActivePdfWorkers = Math.max(maximumActivePdfWorkers, activePdfWorkers);
    await new Promise((resolve) => setTimeout(resolve, 5));
    processedPdfItems.push([worker.workerIndex, item]);
    activePdfWorkers -= 1;
  },
});
assert.equal(maximumActivePdfWorkers, 6);
assert.deepEqual(
  processedPdfItems.map(([, item]) => item).sort((left, right) => left - right),
  Array.from({ length: 18 }, (_, index) => index),
);
let fatalPoolActiveCount = 0;
let fatalPoolSettledCount = 0;
await assert.rejects(
  runInspectionReportPdfWorkerPool({
    items: ["fatal", "in-flight", "must-not-start"],
    workers: Array.from({ length: 2 }, (_, workerIndex) => ({
      available: true,
      workerIndex,
    })),
    processItem: async (_worker, item) => {
      fatalPoolActiveCount += 1;
      try {
        if (item === "fatal") {
          await new Promise((resolve) => setTimeout(resolve, 5));
          throw new Error("simulated browser disconnect");
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
        fatalPoolSettledCount += 1;
      } finally {
        fatalPoolActiveCount -= 1;
      }
    },
  }),
  /simulated browser disconnect/,
);
assert.equal(fatalPoolActiveCount, 0);
assert.equal(fatalPoolSettledCount, 1);
const retryQueueAttempts = new Map();
let initialQueueCompletedCount = 0;
let retryStartedBeforeInitialQueueFinished = false;
await runInspectionReportRetryQueue({
  items: ["normal-1", "retry-twice", "normal-2", "retry-once"],
  workers: Array.from({ length: 2 }, (_, workerIndex) => ({
    available: true,
    workerIndex,
  })),
  retryDelayMs: 0,
  processItem: async (_worker, item, queueState) => {
    if (queueState.retryAttempt > 0 && initialQueueCompletedCount < 4) {
      retryStartedBeforeInitialQueueFinished = true;
    }
    retryQueueAttempts.set(item, (retryQueueAttempts.get(item) || 0) + 1);
    await new Promise((resolve) => setTimeout(resolve, 2));
    if (queueState.retryAttempt === 0) initialQueueCompletedCount += 1;
    const requiredAttempts = item === "retry-twice"
      ? 3
      : item === "retry-once"
        ? 2
        : 1;
    return {
      retry: retryQueueAttempts.get(item) < requiredAttempts,
    };
  },
});
assert.equal(retryStartedBeforeInitialQueueFinished, false);
assert.deepEqual(Object.fromEntries(retryQueueAttempts), {
  "normal-1": 1,
  "retry-twice": 3,
  "normal-2": 1,
  "retry-once": 2,
});
let exhaustedAttemptCount = 0;
let exhaustedQueueState = null;
await runInspectionReportRetryQueue({
  items: ["permanent-preview-error"],
  maxAttempts: 3,
  workers: [{ available: true, workerIndex: 0 }],
  retryDelayMs: 0,
  processItem: async () => {
    exhaustedAttemptCount += 1;
    return { retry: true };
  },
  onItemExhausted: async (_item, queueState) => {
    exhaustedQueueState = queueState;
  },
});
assert.equal(exhaustedAttemptCount, 3);
assert.equal(exhaustedQueueState.totalAttempts, 3);
assert.deepEqual(
  takeInspectionReportRenderSessionBatch([
    { pendingReports: [{}, {}, {}] },
    { pendingReports: [{}, {}] },
    { pendingReports: [{}, {}] },
  ], 4).map((item) => item.pendingReports.length),
  [3],
);
assert.deepEqual(
  takeInspectionReportRenderSessionBatch([
    { pendingReports: [{}, {}, {}, {}, {}, {}] },
    { pendingReports: [{}] },
  ], 4).map((item) => item.pendingReports.length),
  [6],
);
const browserRecoveryGroup = { ok: true, pendingReports: [{ reportNo: "QCR-1" }] };
const browserRecoveryRun = { progress: {} };
let browserRecoveryAttempts = 0;
await renderPreparedInspectionReportGroups({
  activeRun: browserRecoveryRun,
  config: {
    inspectionReportBrowserRestartAttempts: 2,
    inspectionReportBrowserRestartDelayMs: 0,
  },
  createBrowserSession: async () => {
    browserRecoveryAttempts += 1;
    browserRecoveryGroup.pendingReports = [];
    throw new Error("browser has been closed");
  },
  groupResults: [browserRecoveryGroup],
});
assert.equal(browserRecoveryAttempts, 1);
assert.equal(browserRecoveryRun.progress.browserRestartCount, 1);
let boundedBrowserRecoveryAttempts = 0;
const noProgressRecoveryGroup = { ok: true, pendingReports: [{ reportNo: "QCR-2" }] };
const noProgressRecoveryRun = { progress: {} };
await renderPreparedInspectionReportGroups({
  activeRun: noProgressRecoveryRun,
  config: {
    inspectionReportBrowserRestartAttempts: 1,
    inspectionReportBrowserRestartDelayMs: 0,
  },
  createBrowserSession: async () => {
    boundedBrowserRecoveryAttempts += 1;
    if (boundedBrowserRecoveryAttempts >= 4) noProgressRecoveryGroup.pendingReports = [];
    throw new Error("browser has been closed");
  },
  groupResults: [noProgressRecoveryGroup],
});
assert.equal(boundedBrowserRecoveryAttempts, 4);
assert.equal(noProgressRecoveryRun.progress.browserRestartCount, 4);
assert.equal(noProgressRecoveryRun.progress.browserRestartThresholdExceeded, true);
const sessionRefreshGroup = { ok: true, pendingReports: [{ reportNo: "QCR-SESSION" }] };
let sessionRefreshBrowserAttempts = 0;
let sessionRefreshCalls = 0;
const sessionRefreshOptions = {
  activeRun: { progress: {} },
  authorization: { headers: { Authorization: "Bearer expired" } },
  config: {
    inspectionReportBrowserRestartAttempts: 1,
    inspectionReportBrowserRestartDelayMs: 0,
  },
  createBrowserSession: async () => {
    sessionRefreshBrowserAttempts += 1;
    if (sessionRefreshBrowserAttempts === 1) {
      const error = new Error("Session Expired");
      error.code = "TRADEBEYOND_SESSION_EXPIRED";
      throw error;
    }
    sessionRefreshGroup.pendingReports = [];
    throw new Error("browser has been closed");
  },
  groupResults: [sessionRefreshGroup],
  sessionManager: {
    async getRequestAuthorization(input) {
      sessionRefreshCalls += 1;
      assert.equal(input.forceBrowserRefresh, true);
      return { headers: { Authorization: "Bearer refreshed" } };
    },
  },
};
await renderPreparedInspectionReportGroups(sessionRefreshOptions);
assert.equal(sessionRefreshCalls, 1);
assert.equal(sessionRefreshOptions.authorization.headers.Authorization, "Bearer refreshed");
assert.equal(sessionRefreshOptions.activeRun.progress.sessionRefreshCount, 1);
const progressingRecoveryRoot = await mkdtemp(path.join(os.tmpdir(), "tos-tradebeyond-progress-recovery-"));
try {
  const progressingRecoveryGroup = {
    fileResults: [],
    ok: true,
    pendingReports: [{ reportNo: "QCR-PROGRESS" }],
  };
  const progressingRecoveryRun = { progress: {} };
  let progressingRecoveryAttempts = 0;
  await renderPreparedInspectionReportGroups({
    activeRun: progressingRecoveryRun,
    config: {
      inspectionReportBrowserRestartAttempts: 1,
      inspectionReportBrowserRestartDelayMs: 0,
    },
    createBrowserSession: async () => {
      progressingRecoveryAttempts += 1;
      const filePath = path.join(progressingRecoveryRoot, `progress-${progressingRecoveryAttempts}.pdf`);
      await writeFile(filePath, Buffer.concat([
        Buffer.from("%PDF-1.7\n", "ascii"),
        Buffer.alloc(2048, 32),
      ]));
      progressingRecoveryGroup.fileResults.push({
        filePath,
        reportNo: `QCR-PROGRESS-${progressingRecoveryAttempts}`,
        version: 2,
      });
      if (progressingRecoveryAttempts >= 4) progressingRecoveryGroup.pendingReports = [];
      throw new Error("browser has been closed");
    },
    groupResults: [progressingRecoveryGroup],
  });
  assert.equal(progressingRecoveryAttempts, 4);
  assert.equal(progressingRecoveryRun.progress.browserRestartCount, 4);
  assert.equal(progressingRecoveryRun.progress.consecutiveBrowserRestartCount, 0);
} finally {
  await rm(progressingRecoveryRoot, { recursive: true, force: true });
}
const stressItems = Array.from({ length: 500 }, (_, index) => index);
const stressAttempts = new Map();
let activeStressWorkers = 0;
let maximumActiveStressWorkers = 0;
await runInspectionReportRetryQueue({
  items: stressItems,
  workers: Array.from({ length: 6 }, (_, workerIndex) => ({
    available: true,
    workerIndex,
  })),
  retryDelayMs: 0,
  processItem: async (_worker, item) => {
    activeStressWorkers += 1;
    maximumActiveStressWorkers = Math.max(maximumActiveStressWorkers, activeStressWorkers);
    const attempt = (stressAttempts.get(item) || 0) + 1;
    stressAttempts.set(item, attempt);
    await new Promise((resolve) => setImmediate(resolve));
    activeStressWorkers -= 1;
    const requiredAttempts = item % 29 === 0 ? 3 : item % 7 === 0 ? 2 : 1;
    return { retry: attempt < requiredAttempts };
  },
});
assert.equal(maximumActiveStressWorkers, 6);
assert.equal(stressAttempts.size, 500);
assert.equal(
  Array.from(stressAttempts).every(([item, attempt]) => (
    attempt === (item % 29 === 0 ? 3 : item % 7 === 0 ? 2 : 1)
  )),
  true,
);
assert.equal(
  isTradeBeyondWorkflowInterruption(new Error("Target page, context or browser has been closed")),
  true,
);
assert.equal(isTradeBeyondWorkflowInterruption(new Error("Session Expired")), true);
assert.equal(isTradeBeyondWorkflowInterruption(new Error("report not found")), false);
assert.equal(
  isRecoverableInspectionReportBrowserInterruption(
    new Error("Target page, context or browser has been closed"),
  ),
  true,
);
assert.equal(
  isRecoverableInspectionReportBrowserInterruption(new Error("Session Expired")),
  false,
);
assert.equal(
  isRecoverableInspectionReportBrowserInterruption(
    new Error("Target page has been closed"),
    { activeRun: { cancelRequested: true } },
  ),
  false,
);
assert.equal(isRecoverableInspectionReportDetailError({ statusCode: 404 }), true);
assert.equal(
  isRecoverableInspectionReportDetailError({
    code: "TRADEBEYOND_REQUEST_HTTP_ERROR",
    message: "TradeBeyond 请求失败：HTTP 404。",
  }),
  true,
);
assert.equal(isRecoverableInspectionReportDetailError({ statusCode: 500 }), false);

const detailNotFoundRecovery = await prepareTradeBeyondInspectionReportsForPo({
  authorization: {
    headers: {
      Authorization: "Bearer test-token",
    },
  },
  baseUrl: "https://adidas.tradebeyond.com",
  config: {},
  fetchImpl: async () => ({
    headers: {
      get: () => "application/json",
    },
    ok: false,
    status: 404,
    text: async () => "{\"message\":\"not found\"}",
  }),
  group: {
    no: "0902892577",
    poNumbers: ["0902892577"],
    preloadedRecords: [{
      reportNo: "QCR2607-401999",
      version: 2,
    }],
  },
  poNumber: "0902892577",
});
assert.equal(detailNotFoundRecovery.ok, true);
assert.equal(detailNotFoundRecovery.pendingReports.length, 1);
assert.equal(detailNotFoundRecovery.pendingReports[0].detailPreflightRecovered, true);
assert.equal(detailNotFoundRecovery.attempts[0].detailRecoveryCount, 1);
assert.match(detailNotFoundRecovery.requestRecoveryReasons[0], /HTTP 404/);

let resumedDetailRequestCount = 0;
const resumedPartialGroup = await prepareTradeBeyondInspectionReportsForPo({
  authorization: {
    headers: {
      Authorization: "Bearer test-token",
    },
  },
  baseUrl: "https://adidas.tradebeyond.com",
  config: {},
  fetchImpl: async () => {
    resumedDetailRequestCount += 1;
    return {
      headers: {
        get: () => "application/json",
      },
      ok: true,
      status: 200,
      text: async () => "{}",
    };
  },
  group: {
    no: "0902892577",
    poNumbers: ["0902892577"],
    preloadedRecords: [
      { reportNo: "QCR2607-401998", version: 2 },
      { reportNo: "QCR2607-401999", version: 2 },
    ],
    resumeGroupResult: {
      no: "0902892577",
      ok: false,
      retryPending: true,
      fileResults: [{
        downloadSource: "tradebeyond-original-preview-headless-pdf",
        fileName: "0902892577.pdf",
        filePath: "D:\\Downloads\\0902892577.pdf",
        reportNo: "QCR2607-401998",
        size: 2048,
        version: 2,
      }],
    },
  },
  poNumber: "0902892577",
});
assert.equal(resumedDetailRequestCount, 1);
assert.deepEqual(
  resumedPartialGroup.pendingReports.map((item) => item.reportNo),
  ["QCR2607-401999"],
);
assert.deepEqual(
  resumedPartialGroup.fileResults.map((item) => item.reportNo),
  ["QCR2607-401998"],
);
assert.equal(resumedPartialGroup.attempts.at(-1).resumedReportCount, 1);

const queryUrl = new URL(buildTradeBeyondInspectionReportQueryUrl("0902769037"));
assert.equal(queryUrl.origin, "https://adidas.tradebeyond.com");
assert.equal(queryUrl.pathname, "/api/inspectReport/view/inspectReportView");
assert.equal(queryUrl.searchParams.get("cbxql"), "CF_InspectReport_custAggregate8~0902769037");
assert.equal(queryUrl.searchParams.get("pageSize"), "50");
const listUrl = new URL(buildTradeBeyondInspectionReportListUrl({ pageSize: 100 }));
assert.equal(listUrl.pathname, "/api/inspectReport/view/inspectReportView");
assert.equal(listUrl.searchParams.get("cbxql"), null);
assert.equal(listUrl.searchParams.get("pageSize"), "100");

assert.deepEqual(
  parseTradeBeyondJsonText(
    "\uFEFF{\"records\":[{\"inspectReportNo\":\"QCR2607-401900\"}]}",
    "text/plain;charset=UTF-8",
  ),
  { records: [{ inspectReportNo: "QCR2607-401900" }] },
);
assert.throws(
  () => parseTradeBeyondJsonText("<html>not json</html>", "text/plain"),
  /未返回 JSON/,
);

let registeredRoutePattern = "";
let registeredRouteHandler = null;
await installTradeBeyondBearerRoute({
  route: async (pattern, handler) => {
    registeredRoutePattern = pattern;
    registeredRouteHandler = handler;
  },
}, {
  authorization: {
    headers: {
      Authorization: "Bearer request-login-token",
    },
  },
  authorizationByReportNo: new Map([[
    "QCR2607-401900",
    { headers: { Authorization: "Bearer factory-scoped-token" } },
  ]]),
  baseUrl: "https://adidas.tradebeyond.com",
});
assert.equal(registeredRoutePattern, "https://adidas.tradebeyond.com/**");
let continuedHeaders = null;
await registeredRouteHandler({
  continue: async ({ headers }) => {
    continuedHeaders = headers;
  },
  request: () => ({
    allHeaders: async () => ({ accept: "text/html" }),
    url: () => "https://adidas.tradebeyond.com/document-review/quality/inspectReport/QCR2607-401900",
  }),
});
assert.equal(continuedHeaders.Authorization, "Bearer factory-scoped-token");
assert.equal(continuedHeaders.accept, "text/html");
await registeredRouteHandler({
  continue: async ({ headers }) => {
    continuedHeaders = headers;
  },
  request: () => ({
    allHeaders: async () => ({ accept: "application/javascript" }),
    url: () => "https://adidas.tradebeyond.com/chunk-app.js",
  }),
});
assert.equal(continuedHeaders.Authorization, "Bearer request-login-token");

assert.deepEqual(
  extractTradeBeyondInspectionReportRecords({
    content: [
      { inspectReportNo: "QCR2607-401811", version: 2 },
      { href: "/document/quality/inspectReport/QCR2607-401807/3" },
      { inspectReportNo: "QCR2607-401811", version: 2 },
    ],
  }),
  [
    { reportNo: "QCR2607-401811", version: 2 },
    { reportNo: "QCR2607-401807", version: 3 },
  ],
);

assert.deepEqual(
  extractTradeBeyondInspectionReportRecords({
    columns: [
      { id: "inspectReportNo" },
      { id: "version" },
      { id: "CF_InspectReport_custAggregate8" },
      { id: "reportDate" },
    ],
    records: [
      ["QCR2607-401900", 2, "0902769037, 0902768928", "07/28/2026"],
    ],
  }),
  [{
    reportNo: "QCR2607-401900",
    version: 2,
    poNumbers: ["0902769037", "0902768928"],
    reportDate: "2026-07-28",
  }],
);

assert.equal(
  formatInspectionReportRunFolderName(new Date("2026-07-28T02:00:00.000Z")),
  "2026-07-28-report",
);

const tempRoot = await mkdtemp(path.join(os.tmpdir(), "tos-tradebeyond-workflow-"));
try {
  const first = await prepareInspectionReportRunDownloadDirectory(tempRoot, {
    folderBaseName: "2026-07-28-report",
  });
  const second = await prepareInspectionReportRunDownloadDirectory(tempRoot, {
    folderBaseName: "2026-07-28-report",
  });
  assert.equal(first.downloadFolderName, "2026-07-28-report");
  assert.equal(second.downloadFolderName, "2026-07-28-report-1");
} finally {
  await rm(tempRoot, { recursive: true, force: true });
}

const fileIntegrityRoot = await mkdtemp(path.join(os.tmpdir(), "tos-tradebeyond-files-"));
try {
  const reservedFilePaths = new Set();
  const reservedPaths = await Promise.all(Array.from({ length: 6 }, () => (
    resolveUnusedFilePath(fileIntegrityRoot, "0902769037.pdf", reservedFilePaths)
  )));
  assert.equal(new Set(reservedPaths).size, 6);

  await writeFile(reservedPaths[0], Buffer.concat([
    Buffer.from("%PDF-1.7\n", "ascii"),
    Buffer.alloc(2048, 32),
  ]));
  const groupResults = [{
    no: "0902769037",
    poNumber: "0902769037",
    ok: true,
    fileResults: [
      { filePath: reservedPaths[0], reportNo: "QCR-VALID", version: 2 },
      { filePath: reservedPaths[1], reportNo: "QCR-MISSING", version: 3 },
    ],
  }];
  const reconciliation = await reconcileInspectionReportPdfFiles(groupResults);
  assert.equal(reconciliation.missingCount, 1);
  assert.equal(groupResults[0].fileResults.length, 1);
  assert.deepEqual(groupResults[0].pendingReports, [{
    detailPreflightRecovered: true,
    prewarmDetailPage: true,
    reportNo: "QCR-MISSING",
    version: 3,
  }]);
  assert.equal(groupResults[0].retryPending, true);
  assert.equal(groupResults[0].renderExhausted, false);
} finally {
  await rm(fileIntegrityRoot, { recursive: true, force: true });
}

const workbook = validateInspectionReportWorkbookPayload({
  fileBase64: Buffer.from("fake workbook").toString("base64"),
  fileName: "po-list.xlsx",
}, {
  normalizeUploadFileName: (body) => body.fileName,
  xlsx: {
    read: () => ({
      SheetNames: ["PO"],
      Sheets: { PO: {} },
    }),
    utils: {
      sheet_to_json: () => [
        { "PO Number": "0902769037" },
        { "PO Number": "0902768928, 0902599923" },
        { "PO Number": "0902769037" },
      ],
    },
  },
});
assert.deepEqual(workbook.poNumbers, ["0902769037", "0902768928", "0902599923"]);
assert.deepEqual(
  workbook.groups.map((group) => ({ no: group.no, poNumbers: group.poNumbers })),
  [
    { no: "0902769037", poNumbers: ["0902769037"] },
    { no: "0902768928", poNumbers: ["0902768928"] },
    { no: "0902599923", poNumbers: ["0902599923"] },
  ],
);

assert.deepEqual(
  normalizeManualPoNumbers("0902769037\n0902768928, 0902769037；0902599923"),
  ["0902769037", "0902768928", "0902599923"],
);

const manualOnly = validateInspectionReportWorkbookPayload({
  poNumbers: ["0902769037", "0902768928", "0902769037"],
}, {
  normalizeUploadFileName: (body) => body.fileName || "",
  xlsx: {},
});
assert.equal(manualOnly.inputFileName, "manual-po-list.json");
assert.deepEqual(manualOnly.poNumbers, ["0902769037", "0902768928"]);
assert.deepEqual(manualOnly.groups.map((group) => group.no), ["0902769037", "0902768928"]);

assert.throws(
  () => validateInspectionReportWorkbookPayload({
    inputSourceMode: "manual-po",
    fileBase64: Buffer.from("hidden workbook").toString("base64"),
    fileName: "hidden.xlsx",
    poNumbers: ["0902769037"],
  }, {
    normalizeUploadFileName: (body) => body.fileName || "",
    xlsx: {},
  }),
  (error) => error?.statusCode === 400 && /Excel/.test(error.message),
);

assert.throws(
  () => validateInspectionReportWorkbookPayload({
    inputSourceMode: "excel",
    fileBase64: Buffer.from("hidden workbook").toString("base64"),
    fileName: "po-list.xlsx",
    poNumbers: ["0902769037"],
  }, {
    normalizeUploadFileName: (body) => body.fileName || "",
    xlsx: {},
  }),
  (error) => error?.statusCode === 400 && /Excel/.test(error.message),
);

const reportDateOnly = validateInspectionReportWorkbookPayload({
  inputSourceMode: "report-date",
  reportDateFrom: "2026-07-24",
  reportDateTo: "2026-07-28",
  dateFilterMode: "range",
  inspectors: ["Andy Kang", "Blair Yang"],
  factories: [{ id: "1", name: "Factory A" }],
}, {
  normalizeUploadFileName: () => "",
  xlsx: {},
});
assert.equal(reportDateOnly.inputSourceMode, "report-date");
assert.equal(reportDateOnly.reportDateFrom, "2026-07-24");
assert.equal(reportDateOnly.reportDateTo, "2026-07-28");
assert.equal(reportDateOnly.dateFilterMode, "range");
assert.deepEqual(reportDateOnly.inspectors, ["Andy Kang", "Blair Yang"]);
assert.deepEqual(reportDateOnly.factories, ["Factory A"]);
assert.deepEqual(reportDateOnly.groups, []);

const workflowSource = await readFile(new URL("./tradebeyond-workflow.mjs", import.meta.url), "utf8");
assert.doesNotMatch(workflowSource, /headless:\s*false/);
assert.match(
  workflowSource,
  /launchOptions:\s*buildInspectionReportChromeLaunchOptions\(\{\},\s*\{\s*headless:\s*true\s*\}\)/,
);
assert.match(workflowSource, /Report Date/);
assert.doesNotMatch(workflowSource, /forceBrowserFallback|openHiddenBrowserRequestFallback/);
assert.match(workflowSource, /forceBrowserRefresh:\s*false/);
assert.match(workflowSource, /forceBrowserRefresh:\s*true/);
assert.doesNotMatch(workflowSource, /\.screenshot\s*\(/);
assert.match(workflowSource, /installTradeBeyondBearerRoute/);
assert.doesNotMatch(workflowSource, /const pageCount = 1/);
assert.match(workflowSource, /runInspectionReportPdfWorkerPool/);
assert.match(workflowSource, /browser\.newContext/);
assert.ok(
  workflowSource.indexOf("await Promise.all(Array.from({ length: workerCount }, () => runWorker()))")
    < workflowSource.indexOf("await renderPreparedInspectionReportGroups"),
  "all request workers must finish before the hidden Preview Report renderer starts",
);
assert.ok(
  workflowSource.indexOf("delete groupResult.pendingReports;")
    < workflowSource.indexOf("await options.onGroupFinished?.(groupResult);"),
  "each PO must be finalized before its durable checkpoint callback runs",
);

console.log("inspection-report-auto-download TradeBeyond workflow tests passed");
