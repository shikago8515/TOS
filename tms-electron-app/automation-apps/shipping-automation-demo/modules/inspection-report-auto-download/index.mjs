import { formatInspectionReportAutoDownloadError } from "./errors.mjs";
import { persistInspectionReportArtifacts } from "./artifacts.mjs";
import { runInspectionReportAutoDownloadLangGraphWorkflow } from "./langgraph-workflow.mjs";
import { prepareInspectionReportRunDownloadDirectory } from "./download-directory.mjs";
import { validateInspectionReportWorkbookPayload } from "./workbook.mjs";
import { persistInspectionReportAutoDownloadCheckpoint } from "./workflow.mjs";
import { fetchTradeBeyondInspectionReportFilterOptions } from "./tradebeyond-workflow.mjs";

export const moduleDefinition = {
  id: "inspection-report-auto-download",
  title: "自动下载验货报告",
  frontendEntryId: "inspection-report-auto-download",
  routePaths: ["/run-inspection-report-auto-download-file", "/api/run-inspection-report-auto-download-file"],
  sessionLoginRoutePaths: [
    "/inspection-report-auto-download/session/login",
    "/api/inspection-report-auto-download/session/login",
  ],
  sessionStatusRoutePaths: [
    "/inspection-report-auto-download/session",
    "/api/inspection-report-auto-download/session",
  ],
  filterOptionsRoutePaths: [
    "/inspection-report-auto-download/filter-options",
    "/api/inspection-report-auto-download/filter-options",
  ],
};

export function isInspectionReportAutoDownloadRoute(requestPath) {
  return moduleDefinition.routePaths.includes(requestPath);
}

export function isInspectionReportSessionLoginRoute(requestPath) {
  return moduleDefinition.sessionLoginRoutePaths.includes(requestPath);
}

export function isInspectionReportSessionStatusRoute(requestPath) {
  return moduleDefinition.sessionStatusRoutePaths.includes(requestPath);
}

export function isInspectionReportFilterOptionsRoute(requestPath) {
  return moduleDefinition.filterOptionsRoutePaths.includes(requestPath);
}

export function createInspectionReportAutoDownloadAutomation(deps) {
  const {
    attachActiveRunMetadata,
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
    unregisterActiveRun,
  } = deps;

  async function handleSessionStatus() {
    if (!tradeBeyondSessionManager) {
      return {
        statusCode: 503,
        body: { ok: false, message: "TradeBeyond 共享登录会话管理器未初始化。" },
      };
    }
    return {
      statusCode: 200,
      body: {
        ok: true,
        session: await tradeBeyondSessionManager.getStatus(),
      },
    };
  }

  async function handleSessionLogin(body) {
    if (!tradeBeyondSessionManager) {
      return {
        statusCode: 503,
        body: { ok: false, message: "TradeBeyond 共享登录会话管理器未初始化。" },
      };
    }
    try {
      const credentials = await resolveTradeBeyondCredentials(body);
      const session = await tradeBeyondSessionManager.login({
        credentials,
        interactive: true,
      });
      return {
        statusCode: 200,
        body: { ok: true, session },
      };
    } catch (error) {
      return {
        statusCode: Number(error?.statusCode || 500),
        body: {
          ok: false,
          message: error instanceof Error ? error.message : String(error || "TradeBeyond 登录失败。"),
        },
      };
    }
  }

  async function handleFilterOptions() {
    if (!tradeBeyondSessionManager) {
      return {
        statusCode: 503,
        body: { ok: false, message: "TradeBeyond 共享登录会话管理器未初始化。" },
      };
    }
    try {
      let authorization = await tradeBeyondSessionManager.getRequestAuthorization({
        allowInteractiveFallback: false,
        credentials: { username: "", password: "" },
        forceBrowserRefresh: false,
      });
      const readOptions = () => fetchTradeBeyondInspectionReportFilterOptions({
        authorization,
        baseUrl: tradeBeyondSessionManager.baseUrl,
        config,
        downloadConcurrency: 6,
        log,
        onAuthorizationRotated: async (rotatedAuthorization) => {
          await tradeBeyondSessionManager.updateRequestAuthorization?.(rotatedAuthorization);
        },
      });
      let options;
      try {
        options = await readOptions();
      } catch (error) {
        if (error?.code !== "TRADEBEYOND_REQUEST_AUTH_EXPIRED") throw error;
        log("TradeBeyond filter token expired after helper restart; refreshing the persistent session once.", {
          moduleId: moduleDefinition.id,
        });
        authorization = await tradeBeyondSessionManager.getRequestAuthorization({
          allowInteractiveFallback: false,
          credentials: { username: "", password: "" },
          forceBrowserRefresh: true,
        });
        options = await readOptions();
      }
      return {
        statusCode: 200,
        body: { ok: true, ...options },
      };
    } catch (error) {
      return {
        statusCode: Number(error?.statusCode || 401),
        body: {
          ok: false,
          message: error instanceof Error ? error.message : String(error || "TradeBeyond 筛选项读取失败。"),
        },
      };
    }
  }

  async function resolveTradeBeyondCredentials(body) {
    const username = String(body?.username || body?.userId || "").trim();
    const password = String(body?.password || "");
    if (username && password) {
      return { username, password };
    }
    const session = await tradeBeyondSessionManager?.getStatus?.();
    if (session?.fresh) {
      return { username: "", password: "" };
    }
    const error = new Error("首次建立 TradeBeyond 共享会话时，请提供登录账号密码。");
    error.statusCode = 400;
    throw error;
  }

  async function handleRequest(body) {
    let inputFileName = "";
    let credentials = null;
    let workbook = null;
    let selectedDownloadDirectory = "";
    let downloadDirectory = "";
    let downloadFolderName = "";

    try {
      inputFileName = normalizeUploadFileName(body);
      const sharedSession = await tradeBeyondSessionManager?.getStatus?.();
      credentials = sharedSession?.fresh
        && !String(body?.password || "").trim()
        ? { username: "", password: "" }
        : resolveCredentials(body);
      workbook = validateInspectionReportWorkbookPayload(body, deps);
      inputFileName = workbook.inputFileName;
      selectedDownloadDirectory = resolveDownloadDirectory(body);
      const preparedDownloadDirectory = await prepareInspectionReportRunDownloadDirectory(selectedDownloadDirectory);
      selectedDownloadDirectory = preparedDownloadDirectory.selectedDownloadDirectory;
      downloadDirectory = preparedDownloadDirectory.downloadDirectory;
      downloadFolderName = preparedDownloadDirectory.downloadFolderName;
    } catch (error) {
      const formatted = formatInspectionReportAutoDownloadError(error);
      const generatedAt = new Date().toISOString();
      const failureBody = {
        ok: false,
        generatedAt,
        stage: formatted.stage,
        message: formatted.message,
        detail: formatted.detail,
        inputMode: "inspection-report-auto-download",
        inputFileName,
        automationImplemented: false,
      };
      const checkpointPersistence = await persistInspectionReportAutoDownloadCheckpoint({
        checkpoint: normalizeCheckpointConfig(body, String(body?.backendRunId || "")),
        log,
      }, {
        allGroups: [],
        groupResults: [],
        result: failureBody,
        status: "failed",
        message: formatted.message,
      });
      failureBody.checkpointPersistence = checkpointPersistence;
      failureBody.checkpointPersisted = checkpointPersistence.ok;
      return {
        statusCode: formatted.statusCode,
        body: failureBody,
      };
    }

    const headless = resolveRunHeadless(body, config);
    const activeRun = registerActiveRun({
      action: "run-inspection-report-auto-download-file",
      automationId: moduleDefinition.frontendEntryId,
      browser: config.browser,
      browserMode: body?.browserMode || body?.browser_mode,
      headless,
      inputFileName,
      inputMode: "inspection-report-auto-download",
      inputSourceMode: workbook.inputSourceMode || "",
      dateFilterMode: workbook.dateFilterMode || "after",
      inspectors: workbook.inspectors || [],
      factories: workbook.factories || [],
      downloadDirectory,
      selectedDownloadDirectory,
      downloadFolderName,
      requestBody: body,
      totalGroupCount: workbook.groups.length,
      totalPoCount: workbook.poNumbers.length,
      progress: {
        phase: "准备验货报告查询",
        message: workbook.inputSourceMode === "report-date"
          ? `准备按 Report Date > ${workbook.reportDateFrom} 通过 HTTP 分页查询并下载全部报告。`
          : `已合并并去重得到 ${workbook.poNumbers.length} 个 PO，准备启动纯请求查询。`,
        downloadDirectory,
        selectedDownloadDirectory,
        downloadFolderName,
        totalCount: workbook.groups.length,
        totalGroupCount: workbook.groups.length,
        totalPoCount: workbook.poNumbers.length,
        currentInspectionReportNumbers: [],
        currentPoNumbers: [],
        updatedAt: new Date().toISOString(),
      },
    });

    try {
      const result = await runInspectionReportAutoDownloadLangGraphWorkflow({
        activeRun,
        browserEngines,
        buildVisibleBrowserLaunchOptions,
        config,
        createBrowserSession,
        credentials,
        downloadDirectory,
        downloadConcurrency: body?.downloadConcurrency ?? body?.concurrency,
        exceljs: deps.exceljs,
        selectedDownloadDirectory,
        downloadFolderName,
        ensureLoggedIn,
        headless,
        inputFileName,
        log,
        checkpoint: normalizeCheckpointConfig(body, activeRun.runId),
        resumeMode: normalizeResumeMode(body?.resumeMode),
        safePageTitle,
        safePageUrl,
        tradeBeyondSessionManager,
        workbook,
      });
      result.artifacts = await persistInspectionReportArtifacts({
        artifactsDir: deps.artifactsDir,
        result,
        runId: activeRun.runId,
      });
      const responseBody = typeof attachActiveRunMetadata === "function"
        ? attachActiveRunMetadata(result, activeRun)
        : result;

      recordCompletedRun(typeof attachActiveRunMetadata === "function" ? attachActiveRunMetadata({
        runId: activeRun.runId,
        startedAt: activeRun.startedAt,
        finishedAt: result.generatedAt,
        ok: result.ok,
        finalUrl: result.finalUrl,
        headless,
        downloadDirectory,
        selectedDownloadDirectory,
        downloadFolderName,
        inputFileName,
        inputMode: "inspection-report-auto-download",
        inputSourceMode: workbook.inputSourceMode || "",
        reportDateFrom: workbook.reportDateFrom || "",
        reportDateTo: workbook.reportDateTo || "",
        dateFilterMode: workbook.dateFilterMode || "after",
        inspectors: workbook.inspectors || [],
        factories: workbook.factories || [],
        automationImplemented: result.automationImplemented,
        homeOpened: result.homeOpened,
        packingManifestOpened: result.packingManifestOpened,
        poFilterFilled: result.poFilterFilled,
        flexViewPostObserved: result.flexViewPostObserved,
        authMethod: result.authMethod,
        searchedPoNumber: result.searchedPoNumber,
        totalGroupCount: result.totalGroupCount,
        totalPoCount: result.totalPoCount,
        downloadedInspectionReportCount: result.downloadedInspectionReportCount,
        failedInspectionReportCount: result.failedInspectionReportCount,
        artifacts: result.artifacts,
        resultExcelPath: result.resultExcelPath,
        downloadedFilePaths: result.downloadedFilePaths,
        firstDownloadedFilePath: result.firstDownloadedFilePath,
        groupResults: result.groupResults,
        progress: result.progress,
        checkpoint: result.checkpoint || null,
        resumeMode: result.resumeMode || normalizeResumeMode(body?.resumeMode),
        langGraph: result.langGraph || null,
      }, activeRun) : {
        runId: activeRun.runId,
        startedAt: activeRun.startedAt,
        finishedAt: result.generatedAt,
        ok: result.ok,
        finalUrl: result.finalUrl,
        headless,
        downloadDirectory,
        selectedDownloadDirectory,
        downloadFolderName,
        inputFileName,
        inputMode: "inspection-report-auto-download",
        inputSourceMode: workbook.inputSourceMode || "",
        reportDateFrom: workbook.reportDateFrom || "",
        reportDateTo: workbook.reportDateTo || "",
        dateFilterMode: workbook.dateFilterMode || "after",
        inspectors: workbook.inspectors || [],
        factories: workbook.factories || [],
        automationImplemented: result.automationImplemented,
        homeOpened: result.homeOpened,
        packingManifestOpened: result.packingManifestOpened,
        poFilterFilled: result.poFilterFilled,
        flexViewPostObserved: result.flexViewPostObserved,
        authMethod: result.authMethod,
        searchedPoNumber: result.searchedPoNumber,
        totalGroupCount: result.totalGroupCount,
        totalPoCount: result.totalPoCount,
        downloadedInspectionReportCount: result.downloadedInspectionReportCount,
        failedInspectionReportCount: result.failedInspectionReportCount,
        artifacts: result.artifacts,
        resultExcelPath: result.resultExcelPath,
        downloadedFilePaths: result.downloadedFilePaths,
        firstDownloadedFilePath: result.firstDownloadedFilePath,
        groupResults: result.groupResults,
        progress: result.progress,
        checkpoint: result.checkpoint || null,
        resumeMode: result.resumeMode || normalizeResumeMode(body?.resumeMode),
        langGraph: result.langGraph || null,
      });

      return {
        statusCode: result.statusCode,
        body: responseBody,
      };
    } catch (error) {
      const formatted = formatInspectionReportAutoDownloadError(error);
      const checkpointStatus = resolveInspectionReportFailureCheckpointStatus(error);
      const interruptionCheckpoint = error?.inspectionReportCheckpoint
        && typeof error.inspectionReportCheckpoint === "object"
        ? error.inspectionReportCheckpoint
        : null;
      const completedGroupResults = Array.isArray(interruptionCheckpoint?.groupResults)
        ? interruptionCheckpoint.groupResults
        : [];
      const checkpointGroups = Array.isArray(interruptionCheckpoint?.allGroups)
        ? interruptionCheckpoint.allGroups
        : workbook?.groups || [];
      const failedAt = new Date().toISOString();
      log("Inspection Report auto download failed before response.", {
        runId: activeRun.runId,
        message: formatted.message,
        stage: formatted.stage,
      });
      const failureRun = {
        runId: activeRun.runId,
        startedAt: activeRun.startedAt,
        finishedAt: failedAt,
        ok: false,
        status: checkpointStatus,
        headless,
        downloadDirectory,
        selectedDownloadDirectory,
        downloadFolderName,
        inputFileName,
        inputMode: "inspection-report-auto-download",
        automationImplemented: true,
        stage: formatted.stage,
        message: formatted.message,
        detail: formatted.detail,
        groupResults: completedGroupResults,
        progress: activeRun.progress || null,
        langGraph: error?.langGraph || activeRun.progress?.langGraph || null,
      };
      recordCompletedRun(
        typeof attachActiveRunMetadata === "function"
          ? attachActiveRunMetadata(failureRun, activeRun)
          : failureRun
      );
      const failureBody = {
        ok: false,
        runId: activeRun.runId,
        generatedAt: failedAt,
        stage: formatted.stage,
        message: formatted.message,
        detail: formatted.detail,
        downloadDirectory,
        selectedDownloadDirectory,
        downloadFolderName,
        inputFileName,
        inputMode: "inspection-report-auto-download",
        automationImplemented: true,
        status: checkpointStatus,
        resumable: checkpointStatus === "interrupted",
        groupResults: completedGroupResults,
        progress: activeRun.progress || null,
        currentPoNumber: error?.currentPoNumber || activeRun.progress?.currentPoNumber || "",
        currentReportNumber: error?.currentReportNumber || activeRun.progress?.currentReportNumber || "",
        workerIndex: error?.workerIndex,
        browserRestartCount: error?.browserRestartCount || activeRun.progress?.browserRestartCount || 0,
        browserSessionCount: error?.browserSessionCount || activeRun.progress?.browserSessionCount || 0,
        recoverableBrowserDisconnect: Boolean(error?.recoverableBrowserDisconnect),
        checkpoint: normalizeCheckpointConfig(body, activeRun.runId),
        langGraph: error?.langGraph || activeRun.progress?.langGraph || null,
      };
      const checkpointPersistence = await persistInspectionReportAutoDownloadCheckpoint({
        activeRun,
        checkpoint: normalizeCheckpointConfig(body, activeRun.runId),
        log,
        resumeMode: normalizeResumeMode(body?.resumeMode),
      }, {
        allGroups: checkpointGroups,
        groupResults: completedGroupResults,
        result: failureBody,
        status: checkpointStatus,
        message: formatted.message,
      });
      failureBody.checkpointPersistence = checkpointPersistence;
      failureBody.checkpointPersisted = checkpointPersistence.ok;
      return {
        statusCode: formatted.statusCode,
        body: typeof attachActiveRunMetadata === "function"
          ? attachActiveRunMetadata(failureBody, activeRun)
          : failureBody,
      };
    } finally {
      unregisterActiveRun(activeRun.runId);
    }
  }

  return {
    handleRequest,
    handleFilterOptions,
    handleSessionLogin,
    handleSessionStatus,
    moduleDefinition,
  };
}

export function resolveInspectionReportFailureCheckpointStatus(error) {
  return error?.checkpointStatus === "interrupted" ? "interrupted" : "failed";
}

function resolveRunHeadless() {
  return true;
}

function resolveDownloadDirectory(body) {
  const value = String(
    body?.downloadDirectory
      || body?.saveDirectory
      || body?.outputDirectory
      || "",
  ).trim();
  if (!value) {
    const error = new Error("请先选择验货报告 PDF 下载保存目录。");
    error.statusCode = 400;
    throw error;
  }
  return value;
}

function normalizeResumeMode(value) {
  const mode = String(value || "").trim().toLowerCase();
  return ["new", "restart", "continue", "retry-failed"].includes(mode) ? mode : "new";
}

export function normalizeCheckpointConfig(body, runId) {
  const checkpoint = body?.checkpoint && typeof body.checkpoint === "object" ? body.checkpoint : null;
  const batchId = String(body?.batchId || checkpoint?.batchId || "").trim();
  const backendBaseUrl = String(body?.backendBaseUrl || checkpoint?.backendBaseUrl || "").trim();
  if (!batchId || !backendBaseUrl) {
    return {
      enabled: false,
      batchId,
      runId,
    };
  }
  return {
    enabled: body?.checkpointEnabled !== false,
    backendBaseUrl,
    batchId,
    attemptId: String(body?.attemptId || checkpoint?.attemptId || "").trim(),
    runId: String(body?.backendRunId || checkpoint?.runId || runId || "").trim(),
    checkpointPath: String(body?.checkpointPath || checkpoint?.checkpointPath || "").trim(),
    checkpointToken: String(body?.checkpointToken || checkpoint?.checkpointToken || "").trim(),
    mode: normalizeResumeMode(body?.resumeMode || checkpoint?.mode),
    snapshot: checkpoint?.snapshot && typeof checkpoint.snapshot === "object" ? checkpoint.snapshot : null,
  };
}
