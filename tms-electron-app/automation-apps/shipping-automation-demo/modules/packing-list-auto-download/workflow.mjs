import { access, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { inflateSync, unzipSync } from "node:zlib";
import {
  downloadApprovedPackingManifestPdfByDetailRequest,
  downloadPackingManifestPdfByDetailRequest,
} from "./detail-request.mjs";
import { showPackingListAutomationBadge } from "./progress-overlay.mjs";
import { attachActiveRunBrowserSession } from "../../shared/active-run-browser-session.mjs";
import { fillLocatorAndVerify, verifyLocatorValueStable } from "../shared/idempotent-actions.mjs";
import { isRetryableInforNexusError } from "../shared/infornexus-transient-recovery.mjs";
import { extendPackingListWait } from "./timing.mjs";

const DEFAULT_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36 Edg/149.0.0.0";
const INFORNEXUS_LOGIN_PATH = "/en/trade/login.jsp";
const INFORNEXUS_HOME_PATH = "/en/trade/Homepage.jsp?nav=Homenav";
const PACKING_MANIFEST_VIEW_PATH = "/en/trade/PackingManifestView.jsp";
const FLEX_VIEW_RPC_PATH = "/remotes/f2.bridge/inline.gtnexus.trade.flexView";
const FLEX_VIEW_POST_WAIT_MS = extendPackingListWait(15000);
const PACKING_MANIFEST_RESULT_WAIT_MS = extendPackingListWait(4500);
const PACKING_MANIFEST_APPLY_RESULT_FAST_WAIT_MS = extendPackingListWait(900);
const PACKING_MANIFEST_PDF_WAIT_MS = extendPackingListWait(8000);
const PACKING_MANIFEST_DETAIL_NAVIGATION_WAIT_MS = extendPackingListWait(6000);
const PACKING_MANIFEST_BOOTSTRAP_NAVIGATION_WAIT_MS = extendPackingListWait(12000);
const PACKING_MANIFEST_BOOTSTRAP_MAX_ATTEMPTS = 2;
const PACKING_MANIFEST_BOOTSTRAP_RETRY_DELAY_MS = extendPackingListWait(350);
const PACKING_MANIFEST_DOWNLOAD_MAX_ATTEMPTS = 2;
const PACKING_MANIFEST_GROUP_MAX_ATTEMPTS = 2;
const PACKING_MANIFEST_ALREADY_APPROVED_STABILITY_MS = extendPackingListWait(250);
const PACKING_MANIFEST_POPUP_FAST_WAIT_MS = extendPackingListWait(1500);
const PACKING_MANIFEST_APPROVAL_TOTAL_WAIT_MS = extendPackingListWait(12000);
const PACKING_MANIFEST_APPROVE_ACTION_WAIT_MS = extendPackingListWait(4000);
const PACKING_MANIFEST_APPROVAL_CONFIRM_WAIT_MS = extendPackingListWait(4500);
const PACKING_MANIFEST_APPROVAL_VERIFY_WAIT_MS = extendPackingListWait(3500);
const PACKING_MANIFEST_RESPONSE_BODY_WAIT_MS = extendPackingListWait(6000);
const PACKING_MANIFEST_DOWNLOAD_SAVE_WAIT_MS = extendPackingListWait(8000);
const PACKING_MANIFEST_HTTP_REQUEST_WAIT_MS = extendPackingListWait(6000);
const PACKING_LIST_CHECKPOINT_MAX_ATTEMPTS = 3;
const PACKING_LIST_CHECKPOINT_RETRY_DELAYS_MS = [
  extendPackingListWait(250),
  extendPackingListWait(750),
];
const PACKING_LIST_CHECKPOINT_REQUEST_WAIT_MS = extendPackingListWait(4000);
const DEFAULT_PACKING_LIST_DOWNLOAD_CONCURRENCY = 4;
const MIN_PACKING_LIST_DOWNLOAD_CONCURRENCY = 4;
const MAX_PACKING_LIST_DOWNLOAD_CONCURRENCY = 4;
const packingListCheckpointPersistenceStates = new Map();

export function resolvePackingListDownloadConcurrency(options = {}) {
  const raw = options.downloadConcurrency
    ?? options.concurrency
    ?? options.config?.packingListDownloadConcurrency
    ?? options.config?.packingListConcurrency
    ?? DEFAULT_PACKING_LIST_DOWNLOAD_CONCURRENCY;
  const value = Number(raw);
  if (!Number.isFinite(value)) {
    return DEFAULT_PACKING_LIST_DOWNLOAD_CONCURRENCY;
  }
  return Math.max(MIN_PACKING_LIST_DOWNLOAD_CONCURRENCY, Math.min(MAX_PACKING_LIST_DOWNLOAD_CONCURRENCY, Math.floor(value)));
}

function isSinglePageBrowserSession(browserSession) {
  return Boolean(
    browserSession?.singlePage
      || browserSession?.canCreatePages === false
      || browserSession?.runContext?.singlePage
      || browserSession?.runContext?.effectiveBrowserMode === "embedded",
  );
}

export async function runPackingListAutoDownloadWorkflow(options) {
  const {
    activeRun,
    browserEngines,
    buildVisibleBrowserLaunchOptions,
    config,
    createBrowserSession,
    credentials,
    downloadDirectory,
    ensureLoggedIn,
    headless,
    inputFileName,
    log = () => {},
    safePageTitle,
    safePageUrl,
    workbook,
  } = options;
  const selectedDownloadDirectory = options.selectedDownloadDirectory || downloadDirectory;
  const downloadFolderName = options.downloadFolderName || path.basename(downloadDirectory);
  const generatedAt = new Date().toISOString();
  const groups = Array.isArray(workbook?.groups) ? workbook.groups : [];
  const poNumbers = Array.isArray(workbook?.poNumbers) ? workbook.poNumbers : [];
  const resumePlan = buildPackingListResumePlan({
    checkpoint: options.resumeCheckpoint || options.checkpoint?.snapshot || options.checkpoint,
    groups,
    mode: options.resumeMode,
  });
  const runnableGroups = resumePlan.groups;
  const runnablePoNumbers = collectPackingListPoNumbers(runnableGroups);
  if (groups.length === 0 || poNumbers.length === 0) {
    const error = new Error("自动下载箱单 Excel 中没有可用于查询的 PO 号。");
    error.statusCode = 400;
    throw error;
  }

  await mkdir(downloadDirectory, { recursive: true });
  setRunProgress(activeRun, {
    phase: "登录 Infor Nexus",
    message: "正在打开本机浏览器并复用登录态。",
    downloadDirectory,
    selectedDownloadDirectory,
    downloadFolderName,
    totalCount: groups.length,
    totalGroupCount: groups.length,
    totalPoCount: poNumbers.length,
    currentPackingListNumbers: [groups[0]?.no || ""].filter(Boolean),
    currentPoNumbers: groups[0]?.poNumbers?.slice(0, 1) || [],
  });
  let requestSession = null;
  if (canUseBrowserLoginFallback({ browserEngines, config, ensureLoggedIn })) {
    requestSession = {
      authMethod: "browser-login-fallback",
      cookieMap: {},
      loginOrigin: resolveLoginOrigin(config.loginUrl),
    };
  } else {
    requestSession = await createPackingListHomeRequestSession({
      config,
      credentials,
      log,
      runId: activeRun.runId,
    });
  }
  const requestedDownloadConcurrency = resolvePackingListDownloadConcurrency(options);
  const browserResult = await openPackingManifestAndDownloadGroups({
    activeRun,
    browserEngines,
    buildVisibleBrowserLaunchOptions,
    config,
    createBrowserSession,
    credentials,
    downloadDirectory,
    ensureLoggedIn,
    groups: runnableGroups,
    allGroups: groups,
    headless,
    log,
    requestSession,
    safePageTitle,
    safePageUrl,
    skippedGroupResults: resumePlan.skippedGroupResults,
    checkpoint: options.checkpoint,
    resumeMode: resumePlan.mode || options.resumeMode || "new",
    downloadConcurrency: requestedDownloadConcurrency,
  });
  const downloadConcurrency = browserResult.downloadConcurrency || requestedDownloadConcurrency;
  const groupResults = [
    ...resumePlan.skippedGroupResults,
    ...(browserResult.groupResults || []),
  ];
  const downloadedPackingListCount = groupResults.filter((item) => item.ok).length;
  const failedPackingListCount = groupResults.length - downloadedPackingListCount;
  const downloadedFilePaths = groupResults
    .filter((item) => item.ok && item.filePath)
    .map((item) => item.filePath);
  const failedPackingLists = groupResults
    .filter((item) => !item.ok)
    .map((item) => normalizeFailedPackingListResult(item));
  const firstSuccessfulAttempt = groupResults
    .flatMap((group) => group.attempts || [])
    .find((attempt) => attempt.ok);

  const result = {
    ok: failedPackingListCount === 0,
    statusCode: failedPackingListCount === 0 ? 200 : 207,
    runId: activeRun.runId,
    generatedAt,
    stage: "自动下载箱单 PDF 下载",
    message: failedPackingListCount === 0
      ? `自动下载箱单完成，已下载 ${downloadedPackingListCount}/${groups.length} 个 NO 批次。`
      : `自动下载箱单未全部完成，已下载 ${downloadedPackingListCount}/${groups.length} 个 NO 批次，失败 ${failedPackingListCount} 个。`,
    detail: "当前按 NO 批次处理：同一 NO 下 PO No1 逐个搜索，任意一个 PO 搜到 PackingManifest 并保存 PDF 后，该 NO 批次即算成功。",
    inputFileName,
    inputMode: "packing-list-auto-download",
    automationImplemented: true,
    downloadImplemented: true,
    searchStepImplemented: true,
    downloadConcurrency,
    downloadDirectory,
    selectedDownloadDirectory,
    downloadFolderName,
    homeOpened: true,
    packingManifestOpened: browserResult.packingManifestOpened,
    poFilterFilled: groupResults.some((item) => item.attempts?.some((attempt) => attempt.poFilterFilled)),
    flexViewPostObserved: groupResults.some((item) => item.attempts?.some((attempt) => attempt.flexViewPostObserved)),
    flexViewPostStatus: firstSuccessfulAttempt?.flexViewPostStatus || 0,
    flexViewPostUrl: firstSuccessfulAttempt?.flexViewPostUrl || "",
    authMethod: browserResult.authMethod || requestSession.authMethod,
    finalUrl: browserResult.finalUrl,
    title: browserResult.title,
    searchedPoNumber: firstSuccessfulAttempt?.poNumber || poNumbers[0],
    totalGroupCount: groups.length,
    totalPoCount: poNumbers.length,
    totalPackingListCount: groups.length,
    downloadedPackingListCount,
    downloadedPoCount: downloadedPackingListCount,
    completedPoCount: downloadedPackingListCount,
    failedPackingListCount,
    failedPoCount: failedPackingListCount,
    failedPackingLists,
    failedNoBatches: failedPackingLists,
    downloadedFilePaths,
    firstDownloadedFilePath: downloadedFilePaths[0] || "",
    groupResults,
    poNumbers,
    checkpoint: options.checkpoint || null,
    resumeMode: resumePlan.mode || options.resumeMode || "new",
    skippedPackingListCount: resumePlan.skippedGroupResults.length,
    progress: activeRun?.progress || null,
  };
  const checkpointPersistence = await persistPackingListAutoDownloadCheckpoint(options, {
    allGroups: groups,
    groupResults,
    result,
    status: result.ok ? "success" : "partial",
    message: result.message,
  });
  result.checkpointPersistence = checkpointPersistence;
  result.checkpointPersisted = checkpointPersistence.ok;
  if (!checkpointPersistence.ok) {
    result.ok = false;
    result.statusCode = 207;
    result.checkpointPersistenceError = checkpointPersistence.error || "checkpoint persistence failed";
    result.message = `${result.message} 本地 PDF 已保留，但断点记录或 PDF 归档保存失败，请勿清理下载目录并重试续跑。`;
  }
  return result;
}

export async function preparePackingListAutoDownloadRun(options) {
  const {
    activeRun,
    downloadDirectory,
    workbook,
  } = options;
  const selectedDownloadDirectory = options.selectedDownloadDirectory || downloadDirectory;
  const downloadFolderName = options.downloadFolderName || path.basename(downloadDirectory);
  const generatedAt = new Date().toISOString();
  const groups = Array.isArray(workbook?.groups) ? workbook.groups : [];
  const poNumbers = Array.isArray(workbook?.poNumbers) ? workbook.poNumbers : [];
  const resumePlan = buildPackingListResumePlan({
    checkpoint: options.resumeCheckpoint || options.checkpoint?.snapshot || options.checkpoint,
    groups,
    mode: options.resumeMode,
  });
  const runnableGroups = resumePlan.groups;
  const runnablePoNumbers = collectPackingListPoNumbers(runnableGroups);
  if (groups.length === 0 || poNumbers.length === 0) {
    const error = new Error("自动下载箱单 Excel 中没有可用于查询的 PO 号。");
    error.statusCode = 400;
    throw error;
  }

  await mkdir(downloadDirectory, { recursive: true });
  setRunProgress(activeRun, {
    phase: "LangGraph 初始化",
    message: "正在准备自动下载箱单流程图。",
    downloadDirectory,
    selectedDownloadDirectory,
    downloadFolderName,
    totalCount: groups.length,
    totalGroupCount: groups.length,
    totalPoCount: poNumbers.length,
    pendingGroupCount: runnableGroups.length,
    skippedGroupCount: resumePlan.skippedGroupResults.length,
    currentPackingListNumbers: [runnableGroups[0]?.no || ""].filter(Boolean),
    currentPoNumbers: runnableGroups[0]?.poNumbers?.slice(0, 1) || [],
  });

  return {
    generatedAt,
    allGroups: groups,
    groups: runnableGroups,
    poNumbers: runnablePoNumbers,
    totalPoNumbers: poNumbers,
    resumePlan,
    skippedGroupResults: resumePlan.skippedGroupResults,
  };
}

export async function createPackingListAutoDownloadRequestSession(options) {
  const {
    activeRun,
    browserEngines,
    config,
    credentials,
    ensureLoggedIn,
    log = () => {},
  } = options;

  setRunProgress(activeRun, {
    phase: "登录 Infor Nexus",
    message: "正在准备 Infor Nexus 登录会话。",
  });

  if (canUseBrowserLoginFallback({ browserEngines, config, ensureLoggedIn })) {
    return {
      authMethod: "browser-login-fallback",
      cookieMap: {},
      loginOrigin: resolveLoginOrigin(config.loginUrl),
    };
  }

  return createPackingListHomeRequestSession({
    config,
    credentials,
    log,
    runId: activeRun.runId,
  });
}

export async function openPackingListAutoDownloadBrowserSession(options) {
  const {
    activeRun,
    browserEngines,
    buildVisibleBrowserLaunchOptions,
    config,
    createBrowserSession,
    credentials,
    ensureLoggedIn,
    groups,
    headless,
    log = () => {},
    requestSession,
  } = options;
  const engine = browserEngines?.[config.browser] || browserEngines?.chromium;
  if (!engine) {
    throw new Error("自动下载箱单无法打开浏览器：未找到可用 Playwright 浏览器引擎。");
  }

  const loginOrigin = requestSession?.loginOrigin || resolveLoginOrigin(config.loginUrl);
  const homeUrl = new URL(INFORNEXUS_HOME_PATH, loginOrigin).toString();
  const packingManifestUrl = new URL(PACKING_MANIFEST_VIEW_PATH, loginOrigin).toString();
  let authMethod = requestSession?.authMethod || "request-login";
  const launchOptions = {
    slowMo: Number(config.packingListSlowMo ?? 0),
    ...(config.launchOptions && typeof config.launchOptions === "object" ? config.launchOptions : {}),
    headless: toBoolean(headless, config.headless),
  };
  const browserLaunchOptions = typeof buildVisibleBrowserLaunchOptions === "function"
    ? buildVisibleBrowserLaunchOptions(launchOptions, config.browser)
    : launchOptions;

  let browser = null;
  let browserSession = null;
  let context = null;
  let page = null;
  let browserLoginCompleted = false;
  const groupResults = [];
  try {
    if (typeof createBrowserSession === "function") {
      browserSession = await createBrowserSession({
        browserEngines,
        buildVisibleBrowserLaunchOptions,
        config,
        contextOptions: {
          acceptDownloads: true,
          viewport: null,
        },
        launchOptions,
        log,
        purpose: "packing-list-auto-download",
        runContext: activeRun?.browserRunContext || {
          automationId: "packing-list-auto-download",
          browserMode: activeRun?.browserMode,
          headless: toBoolean(headless, config.headless),
          runId: activeRun?.runId,
        },
      });
      browser = browserSession.browser;
      context = browserSession.context;
      page = browserSession.page;
      attachActiveRunBrowserSession(activeRun, {
        browser,
        browserSession,
        context,
        page,
      });
    } else {
      throw new Error("Shared browser session factory is required for Packing List auto-download automation.");
    }
    await addRequestSessionCookiesToContext(context, requestSession, loginOrigin);
    page.setDefaultTimeout(config.navigationTimeoutMs);
    page.setDefaultNavigationTimeout(config.navigationTimeoutMs);
    await showPackingListAutomationBadge(page, "正在打开箱单查询页", {
      phase: "open-home",
      totalCount: groups.length,
      completedCount: 0,
    });

    setRunProgress(activeRun, {
      phase: "打开箱单页面",
      message: "正在打开 PackingManifestView.jsp；如未登录会自动登录。",
      currentPackingListNumbers: [groups[0]?.no || ""].filter(Boolean),
      currentPoNumbers: groups[0]?.poNumbers?.slice(0, 1) || [],
    });
    await navigateToInforHomeWithRetry({
      activeRun,
      config,
      homeUrl,
      log,
      page,
      scope: "session-initial-home",
    });
    await waitForPageSettled(page, config);
    await showPackingListAutomationBadge(page, "正在确认 Infor Nexus 登录状态", {
      phase: "login-check",
      totalCount: groups.length,
      completedCount: 0,
    });

    if (await needsInforNexusLogin(page)) {
      if (typeof ensureLoggedIn !== "function") {
        throw new Error("自动下载箱单浏览器会话未登录，且缺少 ensureLoggedIn 登录辅助。");
      }
      log("Packing List auto-download request cookies did not open home; using visible login fallback.", {
        runId: activeRun.runId,
        url: page.url(),
      });
      authMethod = "browser-login-fallback";
      await page.goto(config.loginUrl || `${loginOrigin}/`, {
        waitUntil: "domcontentloaded",
        timeout: Math.min(Number(config.navigationTimeoutMs) || 30000, PACKING_MANIFEST_BOOTSTRAP_NAVIGATION_WAIT_MS),
      });
      await showPackingListAutomationBadge(page, "正在登录 Infor Nexus", {
        phase: "browser-login",
        totalCount: groups.length,
        completedCount: 0,
      });
      await ensureLoggedIn(page, credentials);
      browserLoginCompleted = true;
      if (config.postLoginWaitMs > 0) {
        await page.waitForTimeout(extendPackingListWait(Math.min(config.postLoginWaitMs, 150))).catch(() => {});
      }
      await navigateToInforHomeWithRetry({
        activeRun,
        config,
        homeUrl,
        log,
        page,
        scope: "session-post-login-home",
      });
      await waitForPageSettled(page, config);
      await navigateToPackingManifestWithRetry({
        activeRun,
        config,
        log,
        page,
        packingManifestUrl,
        scope: "post-login",
      });
      await showPackingListAutomationBadge(page, "登录完成，正在进入箱单页面", {
        phase: "home-opened",
        totalCount: groups.length,
        completedCount: 0,
      });
    }

    if (await needsInforNexusLogin(page)) {
      throw new Error("自动下载箱单打开主页后仍停留在 Infor Nexus 登录页，请检查账号或 Access Code 状态。");
    }

    setRunProgress(activeRun, {
      phase: "打开箱单页面",
      message: "正在打开 PackingManifestView.jsp。",
      homeOpened: true,
      currentPackingListNumbers: [groups[0]?.no || ""].filter(Boolean),
      currentPoNumbers: groups[0]?.poNumbers?.slice(0, 1) || [],
    });
    if (!isPackingManifestViewUrl(page.url())) {
      await navigateToPackingManifestWithRetry({
        activeRun,
        config,
        log,
        page,
        packingManifestUrl,
        scope: "initial-query-page",
      });
    }
    await showPackingListAutomationBadge(page, "已打开箱单查询页", {
      phase: "packing-manifest",
      totalCount: groups.length,
      completedCount: 0,
    });
    if (await needsInforNexusLogin(page) && typeof ensureLoggedIn === "function") {
      authMethod = "browser-login-fallback";
      if (!browserLoginCompleted) {
        await ensureLoggedIn(page, credentials);
        browserLoginCompleted = true;
        if (config.postLoginWaitMs > 0) {
          await page.waitForTimeout(extendPackingListWait(Math.min(config.postLoginWaitMs, 150))).catch(() => {});
        }
      }
      await navigateToPackingManifestWithRetry({
        activeRun,
        config,
        log,
        page,
        packingManifestUrl,
        scope: "post-login-reopen",
      });
      await showPackingListAutomationBadge(page, "已重新打开箱单查询页", {
        phase: "packing-manifest",
        totalCount: groups.length,
        completedCount: 0,
      });
    }
    if (await needsInforNexusLogin(page)) {
      throw new Error("Infor Nexus 登录会话已失效：打开箱单页面时返回登录页。");
    }

    await warmUpPackingManifestSearchReady({
      activeRun,
      config,
      log,
      packingManifestUrl,
      page,
      scope: "browser-session",
    });

    return {
      authMethod,
      browser,
      browserSession,
      context,
      page,
      pageRef: { current: page },
      packingManifestOpened: true,
      packingManifestUrl,
    };
  } catch (error) {
    await persistPackingListAutoDownloadCheckpoint(options, {
      allGroups: groups,
      groupResults,
      status: "interrupted",
      message: error instanceof Error ? error.message : String(error || "Packing list automation interrupted."),
    });
    if (page && config.keepBrowserOpenOnErrorMs > 0) {
      await page.waitForTimeout(extendPackingListWait(config.keepBrowserOpenOnErrorMs)).catch(() => {});
    }
    if (browserSession && typeof browserSession.close === "function") {
      await browserSession.close();
    } else {
      await context?.close().catch(() => {});
      await browser?.close().catch(() => {});
    }
    throw error;
  }
}

export async function processPackingListAutoDownloadGraphGroup(options) {
  const {
    activeRun,
    config,
    downloadDirectory,
    group,
    groupIndex,
    groupResults,
    groupTotal,
    log = () => {},
    session,
  } = options;
  const result = await processPackingManifestGroup({
    activeRun,
    config,
    context: session.context,
    downloadDirectory,
    group,
    groupIndex,
    groupTotal,
    allowNewPage: !isSinglePageBrowserSession(session?.browserSession),
    log,
    pageRef: session.pageRef,
    packingManifestUrl: session.packingManifestUrl,
  });
  session.page = session.pageRef.current || session.page;

  const nextGroupResults = [...(groupResults || []), result];
  const downloadedCount = nextGroupResults.filter((item) => item.ok).length;
  const failedCount = nextGroupResults.length - downloadedCount;
  const downloadedFilePaths = nextGroupResults
    .filter((item) => item.ok && item.filePath)
    .map((item) => item.filePath);
  setRunProgress(activeRun, {
    phase: "下载箱单",
    message: `已处理 ${nextGroupResults.length}/${groupTotal} 个 NO 批次，已下载 ${downloadedCount}，失败 ${failedCount}。`,
    completedCount: nextGroupResults.length,
    downloadedCount,
    failedCount,
    downloadedFilePaths,
    lastDownloadedFilePath: downloadedFilePaths[downloadedFilePaths.length - 1] || "",
    packingManifestOpened: true,
    currentPackingListNumbers: [],
    currentPoNumbers: [],
  });
  await showPackingListAutomationBadge(session.page, `已处理 ${nextGroupResults.length}/${groupTotal} 个 NO 批次`, {
    phase: "group-progress",
    totalCount: groupTotal,
    completedCount: nextGroupResults.length,
    successCount: downloadedCount,
    failedCount,
  });

  return {
    result,
    session,
  };
}

export async function preparePackingListPoFilterAttempt(options) {
  const {
    activeRun,
    config,
    downloadDirectory,
    group,
    groupIndex,
    groupTotal,
    log = () => {},
    poIndex,
    session,
    attempts = [],
  } = options;
  const no = String(group?.no || "").trim();
  const poNumbers = Array.isArray(group?.poNumbers) ? group.poNumbers : [];
  const poNumber = String(poNumbers[poIndex] || "").trim();
  if (!poNumber) {
    return {
      ok: false,
      skipped: true,
      attempt: null,
      session,
    };
  }

  setRunProgress(activeRun, {
    phase: "搜索箱单",
    message: `NO ${no} (${groupIndex + 1}/${groupTotal}) / PO ${poNumber} (${poIndex + 1}/${poNumbers.length})：正在准备搜索。`,
    currentPackingListNumbers: [no],
    currentPoNumbers: [poNumber],
  });

  let page = await ensurePackingManifestWorkingPage({
    activeRun,
    allowNewPage: !isSinglePageBrowserSession(session?.browserSession),
    config,
    context: session.context,
    log,
    pageRef: session.pageRef,
  });
  session.page = page;

  await showPackingListAutomationBadge(page, `正在搜索 PO ${poNumber}`, {
    phase: "search-po",
    no,
    poNumber,
    totalCount: groupTotal,
    completedCount: groupIndex,
    attemptedCount: poIndex + 1,
    currentPoIndex: poIndex + 1,
    totalPoCount: poNumbers.length,
  });

  setRunProgress(activeRun, {
    phase: "打开箱单筛选",
    message: `NO ${no} / PO ${poNumber}: 正在打开筛选面板。`,
    currentPackingListNumbers: [no],
    currentPoNumbers: [poNumber],
  });
  await resetPackingManifestSearchPageAfterFailedAttempt({
    activeRun,
    attempts,
    config,
    groupIndex,
    groupTotal,
    log,
    no,
    page,
    packingManifestUrl: session.packingManifestUrl,
    poIndex,
    poNumber,
    poNumbers,
  });
  await openPackingManifestSearchPage(page, session.packingManifestUrl, config, poNumber);

  await showPackingListAutomationBadge(page, `正在定位 PO ${poNumber} 输入框`, {
    phase: "locate-po-input",
    no,
    poNumber,
    totalCount: groupTotal,
    completedCount: groupIndex,
    attemptedCount: poIndex + 1,
    currentPoIndex: poIndex + 1,
    totalPoCount: poNumbers.length,
  });
  setRunProgress(activeRun, {
    phase: "定位 PO 输入框",
    message: `NO ${no} / PO ${poNumber}: 正在定位 PO Number(s) 输入框。`,
    currentPackingListNumbers: [no],
    currentPoNumbers: [poNumber],
  });
  const poInput = await resolvePackingManifestPoInput(page, config);

  await showPackingListAutomationBadge(page, `正在填写 PO ${poNumber} 并点击 Apply`, {
    phase: "fill-po",
    no,
    poNumber,
    totalCount: groupTotal,
    completedCount: groupIndex,
    attemptedCount: poIndex + 1,
    currentPoIndex: poIndex + 1,
    totalPoCount: poNumbers.length,
  });
  setRunProgress(activeRun, {
    phase: "填写 PO",
    message: `NO ${no} / PO ${poNumber}: 正在填写 PO 并点击 Apply。`,
    currentPackingListNumbers: [no],
    currentPoNumbers: [poNumber],
  });

  let fillResult = null;
  const maxFilterAttempts = 2;
  for (let filterAttempt = 1; filterAttempt <= maxFilterAttempts; filterAttempt += 1) {
    const currentPoInput = filterAttempt === 1
      ? poInput
      : await resolvePackingManifestPoInput(page, config);
    fillResult = await fillPackingManifestPoFilter(page, currentPoInput, poNumber, config);
    if (!isPackingManifestFilterStillPending(fillResult)) {
      break;
    }
    log("Packing List PO filter did not apply to current PO; retrying from a clean query page.", {
      runId: activeRun.runId,
      no,
      poNumber,
      filterAttempt,
      reason: fillResult.searchOutcome?.reason || "",
    });
    await showPackingListAutomationBadge(page, `PO ${poNumber} filter not applied; retry ${filterAttempt}/${maxFilterAttempts}`, {
      phase: "retry-po-filter",
      no,
      poNumber,
      totalCount: groupTotal,
      completedCount: groupIndex,
      attemptedCount: poIndex + 1,
      currentPoIndex: poIndex + 1,
      totalPoCount: poNumbers.length,
    });
    if (filterAttempt >= maxFilterAttempts) {
      break;
    }
    await navigateToPackingManifestWithRetry({
      activeRun,
      config,
      log,
      maxAttempts: 1,
      page,
      packingManifestUrl: session.packingManifestUrl,
      scope: "po-filter-reset",
    }).catch(() => null);
    await openPackingManifestSearchPage(page, session.packingManifestUrl, config, poNumber);
  }

  if (isPackingManifestFilterStillPending(fillResult)) {
    const debugSnapshot = await writePackingManifestDebugSnapshot({
      downloadDirectory,
      no,
      page,
      poNumber,
      reason: "po-filter-not-applied",
      runId: activeRun.runId,
    }).catch((error) => ({
      error: error instanceof Error ? error.message : String(error || ""),
    }));
    return {
      ok: false,
      session,
      fillResult,
      attempt: {
        ok: false,
        no,
        poNumber,
        poFilterFilled: true,
        ...fillResult,
        debugSnapshot,
        step: "po-filter-apply",
        noResults: false,
        error: `PO ${poNumber} filter was not applied after ${maxFilterAttempts} attempts.`,
      },
    };
  }

  await showPackingListAutomationBadge(page, `PO ${poNumber} 已 Apply，正在读取结果`, {
    phase: "wait-result",
    no,
    poNumber,
    totalCount: groupTotal,
    completedCount: groupIndex,
    attemptedCount: poIndex + 1,
    currentPoIndex: poIndex + 1,
    totalPoCount: poNumbers.length,
  });
  setRunProgress(activeRun, {
    phase: "等待箱单结果",
    message: `NO ${no} / PO ${poNumber}: Apply 已触发，正在读取查询结果。`,
    currentPackingListNumbers: [no],
    currentPoNumbers: [poNumber],
  });

  return {
    ok: true,
    fillResult,
    no,
    page,
    poNumber,
    session,
  };
}

export async function openPackingListPoSearchResultAttempt(options) {
  const {
    activeRun,
    config,
    downloadDirectory,
    fillResult,
    group,
    groupIndex,
    groupTotal,
    log = () => {},
    poIndex,
    session,
  } = options;
  const no = String(group?.no || "").trim();
  const poNumbers = Array.isArray(group?.poNumbers) ? group.poNumbers : [];
  const poNumber = String(poNumbers[poIndex] || "").trim();
  let page = session.pageRef?.current || session.page;
  if (!page || page.isClosed()) {
    page = await ensurePackingManifestWorkingPage({
      activeRun,
      allowNewPage: !isSinglePageBrowserSession(session?.browserSession),
      config,
      context: session.context,
      log,
      pageRef: session.pageRef,
    });
    session.page = page;
  }

  const preferredResultLinkInfo = fillResult.searchOutcome?.linkInfo || fillResult.responseLinkInfo;
  let openResult = !fillResult.responseLinkInfo?.href && fillResult.searchOutcome?.notFound
    ? {
        page,
        linkInfo: null,
        notFound: true,
        reason: fillResult.searchOutcome.reason || "no-results",
      }
    : await openFirstPackingManifestSearchResult(
        page,
        preferredResultLinkInfo,
        config,
        poNumber,
      );
  if (openResult?.pageClosed || page.isClosed()) {
    page = await ensurePackingManifestWorkingPage({
      activeRun,
      allowNewPage: !isSinglePageBrowserSession(session?.browserSession),
      config,
      context: session.context,
      log,
      pageRef: session.pageRef,
    });
    session.page = page;
    openResult = await openFirstPackingManifestSearchResult(page, null, config, poNumber);
  }

  if (!openResult?.linkInfo) {
    const noResults = Boolean(openResult?.notFound) || await hasNoPackingManifestResults(page, poNumber).catch(() => false);
    const linkDiagnostics = await collectPackingManifestResultLinkDiagnostics(page);
    const debugSnapshot = await writePackingManifestDebugSnapshot({
      downloadDirectory,
      no,
      page,
      poNumber,
      reason: noResults ? "no-results" : "result-link-not-found",
      runId: activeRun.runId,
    }).catch((error) => ({
      error: error instanceof Error ? error.message : String(error || ""),
    }));
    log(noResults ? "Packing List search returned no results." : "Packing List result link not found after search.", {
      runId: activeRun.runId,
      no,
      poNumber,
      finalUrl: page.isClosed() ? "page-closed" : page.url(),
      linkDiagnosticsCount: linkDiagnostics.length,
      debugSnapshot,
    });
    await showPackingListAutomationBadge(page, noResults
      ? `PO ${poNumber} 搜索为空，继续下一个`
      : `PO ${poNumber} 未找到详情链接，继续下一个`, {
      phase: noResults ? "no-results" : "result-link-not-found",
      no,
      poNumber,
      totalCount: groupTotal,
      completedCount: groupIndex,
      attemptedCount: poIndex + 1,
      currentPoIndex: poIndex + 1,
      totalPoCount: poNumbers.length,
    });
    return {
      ok: false,
      session,
      openResult,
      attempt: {
        ok: false,
        no,
        poNumber,
        poFilterFilled: true,
        ...fillResult,
        linkDiagnostics,
        debugSnapshot,
        step: "search-result",
        noResults,
        error: noResults
          ? `PO ${poNumber} 搜索为空，已记录并继续下一个 PO。`
          : `PO ${poNumber} 未搜到 PackingManifest 结果。`,
      },
    };
  }

  const linkInfo = openResult.linkInfo;
  log("Packing List result link found.", {
    runId: activeRun.runId,
    no,
    poNumber,
    href: linkInfo.href || linkInfo.rawHref || "",
    source: linkInfo.source || "",
    text: linkInfo.text || "",
  });
  setRunProgress(activeRun, {
    phase: "审批箱单",
    message: `NO ${no} 的 PO ${poNumber} 已搜到结果，正在进入详情页并点击 Approve。`,
    currentPackingListNumbers: [no],
    currentPoNumbers: [poNumber],
  });
  const detailPage = openResult.page || page;
  await showPackingListAutomationBadge(detailPage, `已搜到 PO ${poNumber}，准备进入详情页并点击 Approve`, {
    phase: "approve-packing-list",
    no,
    poNumber,
    totalCount: groupTotal,
    completedCount: groupIndex,
    attemptedCount: poIndex + 1,
    currentPoIndex: poIndex + 1,
    totalPoCount: poNumbers.length,
  });

  return {
    ok: true,
    linkInfo,
    openResult,
    session,
  };
}

export async function downloadPackingListPoPdfAttempt(options) {
  const {
    activeRun,
    approvalQueue = null,
    config,
    downloadDirectory,
    fillResult,
    group,
    groupIndex,
    groupTotal,
    linkInfo,
    log = () => {},
    openResult,
    poIndex,
    session,
  } = options;
  const no = String(group?.no || "").trim();
  const poNumbers = Array.isArray(group?.poNumbers) ? group.poNumbers : [];
  const poNumber = String(poNumbers[poIndex] || "").trim();
  const page = session.pageRef?.current || session.page;
  const detailPage = openResult.page || page;

  log("Packing List detail request prepared.", {
    runId: activeRun.runId,
    no,
    poNumber,
    url: linkInfo.href || "",
    browserUrl: detailPage.url(),
  });
  setRunProgress(activeRun, {
    phase: "审批箱单",
    message: `NO ${no} 的 PO ${poNumber} 正在进入详情页并点击 Approve。`,
    currentPackingListNumbers: [no],
    currentPoNumbers: [poNumber],
  });
  await showPackingListAutomationBadge(detailPage, `正在进入详情页并点击 Approve：PO ${poNumber}`, {
    phase: "approve-packing-list",
    no,
    poNumber,
    totalCount: groupTotal,
    completedCount: groupIndex,
    attemptedCount: poIndex + 1,
    currentPoIndex: poIndex + 1,
    totalPoCount: poNumbers.length,
  });
  let downloadResult;
  try {
    downloadResult = await downloadPackingManifestPdfForGroupWithRetry({
      approvalQueue,
      config,
      downloadDirectory,
      detailUrl: linkInfo.href,
      groupNo: no,
      linkInfo,
      log,
      page: detailPage,
      poNumber,
      runId: activeRun.runId,
      progressDetails: {
        totalCount: groupTotal,
        completedCount: groupIndex,
        attemptedCount: poIndex + 1,
        currentPoIndex: poIndex + 1,
        totalPoCount: poNumbers.length,
      },
    });
  } finally {
    if (detailPage !== page && !detailPage.isClosed()) {
      await detailPage.close().catch(() => {});
    }
  }
  const attempt = {
    ok: true,
    no,
    poNumber,
    poFilterFilled: true,
    ...fillResult,
    linkInfo,
    ...downloadResult,
  };
  log("Packing List NO group downloaded.", {
    runId: activeRun.runId,
    no,
    poNumber,
    filePath: downloadResult.filePath,
  });
  await showPackingListAutomationBadge(page, `NO ${no} 已下载箱单`, {
    phase: "group-downloaded",
    no,
    poNumber,
    totalCount: groupTotal,
    completedCount: groupIndex + 1,
    successCount: groupIndex + 1,
    attemptedCount: poIndex + 1,
    currentPoIndex: poIndex + 1,
    totalPoCount: poNumbers.length,
  });

  return {
    ok: true,
    attempt,
    groupResult: {
      ok: true,
      no,
      poNumbers,
      attemptedPoNumbers: [poNumber],
      successfulPoNumber: poNumber,
      attemptedPoCount: 1,
      totalPoCount: poNumbers.length,
      attempts: [attempt],
      fileName: downloadResult.fileName,
      filePath: downloadResult.filePath,
      downloadSource: downloadResult.downloadSource,
    },
    session,
  };
}

export async function recordPackingListPoAttemptError(options) {
  const {
    activeRun,
    downloadDirectory,
    error,
    group,
    groupIndex,
    groupTotal,
    log = () => {},
    poIndex,
    session,
  } = options;
  const no = String(group?.no || "").trim();
  const poNumbers = Array.isArray(group?.poNumbers) ? group.poNumbers : [];
  const poNumber = String(poNumbers[poIndex] || "").trim();
  const message = error instanceof Error ? error.message : String(error || "");
  const page = session?.pageRef?.current || session?.page;
  const debugSnapshot = page && !page.isClosed()
    ? await writePackingManifestDebugSnapshot({
      downloadDirectory,
      no,
      page,
      poNumber,
      reason: message.includes("Apply") ? "apply-button-not-found" : "attempt-error",
      runId: activeRun.runId,
    }).catch((snapshotError) => ({
      error: snapshotError instanceof Error ? snapshotError.message : String(snapshotError || ""),
    }))
    : null;
  const attempt = {
    ok: false,
    no,
    poNumber,
    step: "download",
    error: message,
    debugSnapshot,
  };
  log("Packing List PO attempt failed, trying next PO in same NO group.", {
    runId: activeRun.runId,
    no,
    poNumber,
    message,
    debugSnapshot,
  });
  if (page && !page.isClosed()) {
    await showPackingListAutomationBadge(page, `PO ${poNumber} 下载失败，继续下一个`, {
      phase: "error",
      no,
      poNumber,
      totalCount: groupTotal,
      completedCount: groupIndex,
      failedCount: 1,
      attemptedCount: poIndex + 1,
      currentPoIndex: poIndex + 1,
      totalPoCount: poNumbers.length,
    });
  }
  return attempt;
}

export function buildPackingListAutoDownloadFailedGroupResult({ group, attempts = [] }) {
  const no = String(group?.no || "").trim();
  const poNumbers = Array.isArray(group?.poNumbers) ? group.poNumbers : [];
  return {
    ok: false,
    no,
    poNumbers,
    attemptedPoNumbers: attempts.map((item) => item.poNumber).filter(Boolean),
    failedPoNumbers: poNumbers,
    successfulPoNumber: "",
    attemptedPoCount: attempts.length,
    totalPoCount: poNumbers.length,
    attempts,
    error: `NO ${no} 中 ${poNumbers.length} 个 PO No1 均未成功下载箱单。`,
  };
}

export async function updatePackingListAutoDownloadGroupProgress(options) {
  const {
    activeRun,
    groupResults,
    groupTotal,
    session,
  } = options;
  const downloadedCount = groupResults.filter((item) => item.ok).length;
  const failedCount = groupResults.length - downloadedCount;
  const downloadedFilePaths = groupResults
    .filter((item) => item.ok && item.filePath)
    .map((item) => item.filePath);
  setRunProgress(activeRun, {
    phase: "下载箱单",
    message: `已处理 ${groupResults.length}/${groupTotal} 个 NO 批次，已下载 ${downloadedCount}，失败 ${failedCount}。`,
    completedCount: groupResults.length,
    downloadedCount,
    failedCount,
    downloadedFilePaths,
    lastDownloadedFilePath: downloadedFilePaths[downloadedFilePaths.length - 1] || "",
    packingManifestOpened: true,
    currentPackingListNumbers: [],
    currentPoNumbers: [],
  });
  const page = session?.pageRef?.current || session?.page;
  if (page && !page.isClosed()) {
    await showPackingListAutomationBadge(page, `已处理 ${groupResults.length}/${groupTotal} 个 NO 批次`, {
      phase: "group-progress",
      totalCount: groupTotal,
      completedCount: groupResults.length,
      successCount: downloadedCount,
      failedCount,
    });
  }
}

export async function finalizePackingListAutoDownloadBrowserSession(options) {
  const {
    activeRun,
    config,
    groups,
    log = () => {},
    groupResults,
    safePageTitle,
    safePageUrl,
    session,
  } = options;
  const finalPage = session.pageRef?.current || session.page;
  const finalDownloadedFilePaths = groupResults
    .filter((item) => item.ok && item.filePath)
    .map((item) => item.filePath);
  await showPackingListAutomationBadge(finalPage, `自动下载箱单完成，已下载 ${finalDownloadedFilePaths.length}/${groups.length} 个 NO 批次`, {
    phase: failedCountFromGroupResults(groupResults) > 0 ? "completed-with-failures" : "complete",
    totalCount: groups.length,
    completedCount: groupResults.length,
    successCount: finalDownloadedFilePaths.length,
    failedCount: failedCountFromGroupResults(groupResults),
    meta: finalDownloadedFilePaths.slice(-2).map((filePath) => `保存 ${filePath}`),
    filePath: finalDownloadedFilePaths[finalDownloadedFilePaths.length - 1] || "",
  });
  const finalUrl = typeof safePageUrl === "function" ? safePageUrl(finalPage) : finalPage.url();
  const title = typeof safePageTitle === "function"
    ? await safePageTitle(finalPage)
    : await finalPage.title().catch(() => "");
  log("Packing List auto-download processed NO groups through LangGraph.", {
    runId: activeRun.runId,
    finalUrl,
    totalGroupCount: groups.length,
    downloadedGroupCount: groupResults.filter((item) => item.ok).length,
    failedGroupCount: groupResults.filter((item) => !item.ok).length,
  });

  if (config.keepBrowserOpenOnSuccessMs > 0) {
    await finalPage.waitForTimeout(extendPackingListWait(config.keepBrowserOpenOnSuccessMs)).catch(() => {});
  }

  return {
    packingManifestOpened: true,
    groupResults,
    authMethod: session.authMethod,
    finalUrl,
    title,
  };
}

export async function closePackingListAutoDownloadBrowserSession(session) {
  if (!session || typeof session !== "object") {
    return;
  }
  if (session.browserSession && typeof session.browserSession.close === "function") {
    await session.browserSession.close();
    return;
  }
  await session.context?.close().catch(() => {});
  await session.browser?.close().catch(() => {});
}

export function buildPackingListAutoDownloadResult(options) {
  const {
    activeRun,
    browserResult,
    inputFileName,
    requestSession,
    runState,
  } = options;
  const groups = Array.isArray(runState?.allGroups) ? runState.allGroups : (Array.isArray(runState?.groups) ? runState.groups : []);
  const poNumbers = Array.isArray(runState?.totalPoNumbers) ? runState.totalPoNumbers : (Array.isArray(runState?.poNumbers) ? runState.poNumbers : []);
  const downloadedPackingListCount = browserResult.groupResults.filter((item) => item.ok).length;
  const failedPackingListCount = browserResult.groupResults.length - downloadedPackingListCount;
  const downloadedFilePaths = browserResult.groupResults
    .filter((item) => item.ok && item.filePath)
    .map((item) => item.filePath);
  const failedPackingLists = browserResult.groupResults
    .filter((item) => !item.ok)
    .map((item) => normalizeFailedPackingListResult(item));
  const firstSuccessfulAttempt = browserResult.groupResults
    .flatMap((group) => group.attempts || [])
    .find((attempt) => attempt.ok);

  return {
    ok: failedPackingListCount === 0,
    statusCode: failedPackingListCount === 0 ? 200 : 207,
    runId: activeRun.runId,
    generatedAt: runState.generatedAt,
    stage: "自动下载箱单 PDF 下载",
    message: failedPackingListCount === 0
      ? `自动下载箱单完成，已下载 ${downloadedPackingListCount}/${groups.length} 个 NO 批次。`
      : `自动下载箱单未全部完成，已下载 ${downloadedPackingListCount}/${groups.length} 个 NO 批次，失败 ${failedPackingListCount} 个。`,
    detail: "当前按 NO 批次处理：同一 NO 下 PO No1 逐个搜索，任意一个 PO 搜到 PackingManifest 并保存 PDF 后，该 NO 批次即算成功。",
    inputFileName,
    inputMode: "packing-list-auto-download",
    automationImplemented: true,
    downloadImplemented: true,
    searchStepImplemented: true,
    downloadConcurrency: resolvePackingListDownloadConcurrency(options),
    downloadDirectory: options.downloadDirectory,
    selectedDownloadDirectory: options.selectedDownloadDirectory || options.downloadDirectory,
    downloadFolderName: options.downloadFolderName || path.basename(options.downloadDirectory || ""),
    homeOpened: true,
    packingManifestOpened: browserResult.packingManifestOpened,
    poFilterFilled: browserResult.groupResults.some((item) => item.attempts?.some((attempt) => attempt.poFilterFilled)),
    flexViewPostObserved: browserResult.groupResults.some((item) => item.attempts?.some((attempt) => attempt.flexViewPostObserved)),
    flexViewPostStatus: firstSuccessfulAttempt?.flexViewPostStatus || 0,
    flexViewPostUrl: firstSuccessfulAttempt?.flexViewPostUrl || "",
    authMethod: browserResult.authMethod || requestSession.authMethod,
    finalUrl: browserResult.finalUrl,
    title: browserResult.title,
    searchedPoNumber: firstSuccessfulAttempt?.poNumber || poNumbers[0],
    totalGroupCount: groups.length,
    totalPoCount: poNumbers.length,
    totalPackingListCount: groups.length,
    downloadedPackingListCount,
    downloadedPoCount: downloadedPackingListCount,
    completedPoCount: downloadedPackingListCount,
    failedPackingListCount,
    failedPoCount: failedPackingListCount,
    failedPackingLists,
    failedNoBatches: failedPackingLists,
    downloadedFilePaths,
    firstDownloadedFilePath: downloadedFilePaths[0] || "",
    groupResults: browserResult.groupResults,
    poNumbers,
    progress: activeRun?.progress || null,
  };
}

async function openPackingManifestAndDownloadGroups(options) {
  const {
    activeRun,
    browserEngines,
    buildVisibleBrowserLaunchOptions,
    config,
    createBrowserSession,
    credentials,
    downloadDirectory,
    ensureLoggedIn,
    groups,
    allGroups = groups,
    headless,
    log,
    requestSession,
    safePageTitle,
    safePageUrl,
    skippedGroupResults = [],
  } = options;
  const engine = browserEngines?.[config.browser] || browserEngines?.chromium;
  if (!engine) {
    throw new Error("自动下载箱单无法打开浏览器：未找到可用 Playwright 浏览器引擎。");
  }

  const loginOrigin = requestSession?.loginOrigin || resolveLoginOrigin(config.loginUrl);
  const homeUrl = new URL(INFORNEXUS_HOME_PATH, loginOrigin).toString();
  const packingManifestUrl = new URL(PACKING_MANIFEST_VIEW_PATH, loginOrigin).toString();
  let authMethod = requestSession?.authMethod || "request-login";
  const launchOptions = {
    slowMo: Number(config.packingListSlowMo ?? 0),
    ...(config.launchOptions && typeof config.launchOptions === "object" ? config.launchOptions : {}),
    headless: toBoolean(headless, config.headless),
  };
  const browserLaunchOptions = typeof buildVisibleBrowserLaunchOptions === "function"
    ? buildVisibleBrowserLaunchOptions(launchOptions, config.browser)
    : launchOptions;

  let browser = null;
  let browserSession = null;
  let context = null;
  let page = null;
  let browserLoginCompleted = false;
  const groupResults = [];
  try {
    if (typeof createBrowserSession === "function") {
      browserSession = await createBrowserSession({
        browserEngines,
        buildVisibleBrowserLaunchOptions,
        config,
        contextOptions: {
          acceptDownloads: true,
          viewport: null,
        },
        launchOptions,
        log,
        purpose: "packing-list-auto-download",
        runContext: activeRun?.browserRunContext || {
          automationId: "packing-list-auto-download",
          browserMode: activeRun?.browserMode,
          headless: toBoolean(headless, config.headless),
          runId: activeRun?.runId,
        },
      });
      browser = browserSession.browser;
      context = browserSession.context;
      page = browserSession.page;
      attachActiveRunBrowserSession(activeRun, {
        browser,
        browserSession,
        context,
        page,
      });
    } else {
      throw new Error("Shared browser session factory is required for Packing List auto-download automation.");
    }
    await addRequestSessionCookiesToContext(context, requestSession, loginOrigin);
    page.setDefaultTimeout(config.navigationTimeoutMs);
    page.setDefaultNavigationTimeout(config.navigationTimeoutMs);
    await showPackingListAutomationBadge(page, "正在打开箱单查询页", {
      phase: "open-home",
      totalCount: groups.length,
      completedCount: 0,
    });

    setRunProgress(activeRun, {
      phase: "打开箱单页面",
      message: "正在打开 PackingManifestView.jsp；如未登录会自动登录。",
      currentPackingListNumbers: [groups[0]?.no || ""].filter(Boolean),
      currentPoNumbers: groups[0]?.poNumbers?.slice(0, 1) || [],
    });
    await navigateToInforHomeWithRetry({
      activeRun,
      config,
      homeUrl,
      log,
      page,
      scope: "run-initial-home",
    });
    await waitForPageSettled(page, config);
    await showPackingListAutomationBadge(page, "正在确认 Infor Nexus 登录状态", {
      phase: "login-check",
      totalCount: groups.length,
      completedCount: 0,
    });

    if (await needsInforNexusLogin(page)) {
      if (typeof ensureLoggedIn !== "function") {
        throw new Error("自动下载箱单浏览器会话未登录，且缺少 ensureLoggedIn 登录辅助。");
      }
      log("Packing List auto-download request cookies did not open home; using visible login fallback.", {
        runId: activeRun.runId,
        url: page.url(),
      });
      authMethod = "browser-login-fallback";
      await page.goto(config.loginUrl || `${loginOrigin}/`, {
        waitUntil: "domcontentloaded",
        timeout: Math.min(Number(config.navigationTimeoutMs) || 30000, PACKING_MANIFEST_BOOTSTRAP_NAVIGATION_WAIT_MS),
      });
      await showPackingListAutomationBadge(page, "正在登录 Infor Nexus", {
        phase: "browser-login",
        totalCount: groups.length,
        completedCount: 0,
      });
      await ensureLoggedIn(page, credentials);
      browserLoginCompleted = true;
      if (config.postLoginWaitMs > 0) {
        await page.waitForTimeout(extendPackingListWait(Math.min(config.postLoginWaitMs, 150))).catch(() => {});
      }
      await navigateToInforHomeWithRetry({
        activeRun,
        config,
        homeUrl,
        log,
        page,
        scope: "run-post-login-home",
      });
      await waitForPageSettled(page, config);
      await navigateToPackingManifestWithRetry({
        activeRun,
        config,
        log,
        page,
        packingManifestUrl,
        scope: "post-login",
      });
      await showPackingListAutomationBadge(page, "登录完成，正在进入箱单页面", {
        phase: "home-opened",
        totalCount: groups.length,
        completedCount: 0,
      });
    }

    if (await needsInforNexusLogin(page)) {
      throw new Error("自动下载箱单打开主页后仍停留在 Infor Nexus 登录页，请检查账号或 Access Code 状态。");
    }

    setRunProgress(activeRun, {
      phase: "打开箱单页面",
      message: "正在打开 PackingManifestView.jsp。",
      homeOpened: true,
      currentPackingListNumbers: [groups[0]?.no || ""].filter(Boolean),
      currentPoNumbers: groups[0]?.poNumbers?.slice(0, 1) || [],
    });
    if (!isPackingManifestViewUrl(page.url())) {
      await navigateToPackingManifestWithRetry({
        activeRun,
        config,
        log,
        page,
        packingManifestUrl,
        scope: "initial-query-page",
      });
    }
    await showPackingListAutomationBadge(page, "已打开箱单查询页", {
      phase: "packing-manifest",
      totalCount: groups.length,
      completedCount: 0,
    });
    if (await needsInforNexusLogin(page) && typeof ensureLoggedIn === "function") {
      authMethod = "browser-login-fallback";
      if (!browserLoginCompleted) {
        await ensureLoggedIn(page, credentials);
        browserLoginCompleted = true;
        if (config.postLoginWaitMs > 0) {
          await page.waitForTimeout(extendPackingListWait(Math.min(config.postLoginWaitMs, 150))).catch(() => {});
        }
      }
      await navigateToPackingManifestWithRetry({
        activeRun,
        config,
        log,
        page,
        packingManifestUrl,
        scope: "post-login-reopen",
      });
      await showPackingListAutomationBadge(page, "已重新打开箱单查询页", {
        phase: "packing-manifest",
        totalCount: groups.length,
        completedCount: 0,
      });
    }
    if (await needsInforNexusLogin(page)) {
      throw new Error("Infor Nexus 登录会话已失效：打开箱单页面时返回登录页。");
    }

    await warmUpPackingManifestSearchReady({
      activeRun,
      config,
      log,
      packingManifestUrl,
      page,
      scope: "main-session",
    });

    const pageRef = { current: page };
    const requestedDownloadConcurrency = resolvePackingListDownloadConcurrency(options);
    const singlePageBrowserSession = isSinglePageBrowserSession(browserSession);
    const downloadConcurrency = singlePageBrowserSession ? 1 : requestedDownloadConcurrency;
    if (singlePageBrowserSession && requestedDownloadConcurrency > 1 && typeof log === "function") {
      log("Packing List embedded browser uses a single visible page; download workers are serialized.", {
        requestedDownloadConcurrency,
        runId: activeRun?.runId,
      });
    }
    if (downloadConcurrency > 1 && groups.length > 1) {
      const concurrentResults = await processPackingManifestGroupsWithConcurrency({
        activeRun,
        allGroups,
        config,
        context,
        downloadConcurrency,
        downloadDirectory,
        groups,
        log,
        mainPageRef: pageRef,
        packingManifestUrl,
        skippedGroupResults,
        workflowOptions: options,
      });
      groupResults.push(...concurrentResults);
      page = pageRef.current || page;
    } else {
      for (let index = 0; index < groups.length; index += 1) {
        const group = groups[index];
        const result = await processPackingManifestGroup({
          activeRun,
          config,
          context,
          downloadDirectory,
          group,
          groupIndex: index,
          groupTotal: groups.length,
          allowNewPage: !singlePageBrowserSession,
          log,
          pageRef,
          packingManifestUrl,
        });
        page = pageRef.current || page;
        groupResults.push(result);
        await reportPackingManifestGroupBatchProgress({
          activeRun,
          allGroups,
          groupResult: result,
          groupResults,
          groupTotal: groups.length,
          page,
          skippedGroupResults,
          workflowOptions: options,
        });
      }
    }

    const finalPage = pageRef.current || page;
    const finalDownloadedFilePaths = groupResults
      .filter((item) => item.ok && item.filePath)
      .map((item) => item.filePath);
    await showPackingListAutomationBadge(finalPage, `自动下载箱单完成，已下载 ${finalDownloadedFilePaths.length}/${groups.length} 个 NO 批次`, {
      phase: failedCountFromGroupResults(groupResults) > 0 ? "completed-with-failures" : "complete",
      totalCount: groups.length,
      completedCount: groupResults.length,
      successCount: finalDownloadedFilePaths.length,
      failedCount: failedCountFromGroupResults(groupResults),
      meta: finalDownloadedFilePaths.slice(-2).map((filePath) => `保存 ${filePath}`),
      filePath: finalDownloadedFilePaths[finalDownloadedFilePaths.length - 1] || "",
    });
    const finalUrl = typeof safePageUrl === "function" ? safePageUrl(finalPage) : finalPage.url();
    const title = typeof safePageTitle === "function"
      ? await safePageTitle(finalPage)
      : await finalPage.title().catch(() => "");
    log("Packing List auto-download processed NO groups.", {
      runId: activeRun.runId,
      finalUrl,
      totalGroupCount: groups.length,
      downloadedGroupCount: groupResults.filter((item) => item.ok).length,
      failedGroupCount: groupResults.filter((item) => !item.ok).length,
    });

    if (config.keepBrowserOpenOnSuccessMs > 0) {
      await page.waitForTimeout(extendPackingListWait(config.keepBrowserOpenOnSuccessMs)).catch(() => {});
    }

    return {
      packingManifestOpened: true,
      groupResults,
      authMethod,
      finalUrl,
      downloadConcurrency,
      title,
    };
  } catch (error) {
    await persistPackingListAutoDownloadCheckpoint(options, {
      allGroups,
      groupResults: [
        ...skippedGroupResults,
        ...groupResults,
      ],
      status: "interrupted",
      message: error instanceof Error ? error.message : String(error || "Packing list automation interrupted."),
    });
    if (page && config.keepBrowserOpenOnErrorMs > 0) {
      await page.waitForTimeout(extendPackingListWait(config.keepBrowserOpenOnErrorMs)).catch(() => {});
    }
    throw error;
  } finally {
    if (browserSession && typeof browserSession.close === "function") {
      await browserSession.close();
    } else {
      await context?.close().catch(() => {});
      await browser?.close().catch(() => {});
    }
  }
}

export async function runPackingManifestWorkerPool(options = {}) {
  const items = Array.isArray(options.items) ? options.items : [];
  const maxItemAttempts = Math.max(1, Math.min(3, Number(options.maxItemAttempts) || 1));
  const workerCount = Math.min(
    Math.max(1, Number(options.workerCount) || 1),
    items.length,
  );
  const orderedResults = Array.isArray(options.results)
    ? options.results
    : new Array(items.length);
  const workQueue = items.map((item, itemIndex) => ({
    item,
    itemAttempt: 1,
    itemIndex,
  }));
  let processedQueueCount = 0;

  const runWorker = async (workerIndex) => {
    let worker = null;
    try {
      worker = await options.createWorker?.({ workerCount, workerIndex });
      while (true) {
        const workItem = workQueue.shift();
        if (!workItem) {
          break;
        }
        const queueIndex = processedQueueCount;
        processedQueueCount += 1;
        const previousResult = orderedResults[workItem.itemIndex];
        const result = await options.processItem({
          item: workItem.item,
          itemAttempt: workItem.itemAttempt,
          itemIndex: workItem.itemIndex,
          maxItemAttempts,
          previousResult,
          queueIndex,
          requeued: workItem.itemAttempt > 1,
          worker,
          workerCount,
          workerIndex,
        });
        orderedResults[workItem.itemIndex] = result;
        const shouldRetry = workItem.itemAttempt < maxItemAttempts
          && Boolean(await options.shouldRetryItem?.({
            item: workItem.item,
            itemAttempt: workItem.itemAttempt,
            itemIndex: workItem.itemIndex,
            maxItemAttempts,
            result,
            worker,
            workerCount,
            workerIndex,
          }));
        if (shouldRetry) {
          await options.onItemRetry?.({
            item: workItem.item,
            itemAttempt: workItem.itemAttempt,
            itemIndex: workItem.itemIndex,
            maxItemAttempts,
            nextItemAttempt: workItem.itemAttempt + 1,
            result,
            worker,
            workerCount,
            workerIndex,
          });
          workQueue.push({
            item: workItem.item,
            itemAttempt: workItem.itemAttempt + 1,
            itemIndex: workItem.itemIndex,
          });
        }
      }
    } finally {
      await options.disposeWorker?.({ worker, workerCount, workerIndex });
    }
  };

  await Promise.all(Array.from({ length: workerCount }, (_item, index) => runWorker(index)));
  return orderedResults.filter((item) => item !== undefined);
}

async function processPackingManifestGroupsWithConcurrency(options) {
  const {
    activeRun,
    allGroups,
    config,
    context,
    downloadConcurrency,
    downloadDirectory,
    groups,
    log,
    mainPageRef,
    packingManifestUrl,
    skippedGroupResults,
    workflowOptions,
  } = options;
  const workerCount = Math.max(1, Math.min(downloadConcurrency, groups.length));
  const orderedResults = new Array(groups.length);
  const activeWorkers = new Map();
  const approvalQueue = createPackingManifestApprovalQueue();
  let persistQueue = Promise.resolve();

  const getCompletedResults = () => orderedResults.filter(Boolean);
  const getWorkerStates = () => Array.from(activeWorkers.values()).filter((item) => item && typeof item === "object");
  const buildGlobalProgressPatch = (patch = {}) => {
    const completedResults = getCompletedResults();
    const downloadedCount = completedResults.filter((item) => item.ok).length;
    const failedCount = completedResults.length - downloadedCount;
    const workerStates = getWorkerStates();
    return {
      phase: "并发下载箱单",
      message: `箱单下载并发 ${workerCount} 路执行中，已处理 ${completedResults.length}/${groups.length} 个 NO 批次，已下载 ${downloadedCount}，失败 ${failedCount}。`,
      ...patch,
      completedCount: completedResults.length,
      downloadedCount,
      failedCount,
      activeCount: workerStates.length,
      concurrencyCount: workerCount,
      downloadConcurrency: workerCount,
      packingManifestOpened: true,
      currentPackingListNumbers: workerStates.map((item) => item.no).filter(Boolean),
      currentPoNumbers: workerStates.map((item) => item.poNumber).filter(Boolean),
    };
  };

  const reportProgress = (patch = {}) => {
    setRunProgress(activeRun, buildGlobalProgressPatch(patch));
  };

  const broadcastBadge = async (message, details = {}) => {
    const pages = typeof context?.pages === "function"
      ? context.pages().filter((item) => item && !item.isClosed?.())
      : [];
    await Promise.all(pages.map((item) => showPackingListAutomationBadge(item, message, details).catch(() => {})));
  };

  const createProgressScope = (workerIndex) => ({
    updateWorker(details = {}) {
      const current = activeWorkers.get(workerIndex);
      if (!current) return;
      const no = String(details.no || details.currentNo || current.no || "").trim();
      const poNumber = String(details.poNumber || details.currentPo || current.poNumber || "").trim();
      activeWorkers.set(workerIndex, { ...current, no, poNumber });
    },
    decorateRunPatch(patch = {}) {
      const no = Array.isArray(patch.currentPackingListNumbers) ? patch.currentPackingListNumbers[0] : "";
      const poNumber = Array.isArray(patch.currentPoNumbers) ? patch.currentPoNumbers[0] : "";
      this.updateWorker({ no, poNumber });
      return buildGlobalProgressPatch(patch);
    },
    decorateBadgeDetails(details = {}) {
      this.updateWorker(details);
      const snapshot = buildGlobalProgressPatch();
      return {
        ...details,
        totalCount: groups.length,
        completedCount: snapshot.completedCount,
        successCount: snapshot.downloadedCount,
        downloadedCount: snapshot.downloadedCount,
        failedCount: snapshot.failedCount,
        activeCount: snapshot.activeCount,
        concurrencyCount: workerCount,
        downloadConcurrency: workerCount,
        meta: [
          `并发 ${snapshot.activeCount}/${workerCount}`,
          ...(Array.isArray(details.meta) ? details.meta : []),
        ],
      };
    },
    async broadcast(message, details = {}) {
      const normalizedDetails = details.concurrencyCount
        ? details
        : this.decorateBadgeDetails(details);
      await broadcastBadge(message, normalizedDetails);
    },
  });

  reportProgress();
  const mainPage = mainPageRef?.current;
  if (mainPage && !mainPage.isClosed()) {
    await broadcastBadge(`箱单下载已开启 ${workerCount} 并发`, {
      phase: "concurrent-workers",
      totalCount: groups.length,
      completedCount: 0,
      activeCount: 0,
      concurrencyCount: workerCount,
    });
  }

  const persistCompletedResult = (result) => {
    persistQueue = persistQueue.then(async () => {
      await reportPackingManifestGroupBatchProgress({
        activeRun,
        allGroups,
        activeCount: getWorkerStates().length,
        concurrencyCount: workerCount,
        groupResult: result,
        groupResults: orderedResults.filter(Boolean),
        groupTotal: groups.length,
        page: mainPageRef?.current,
        skippedGroupResults,
        workflowOptions,
      });
      const completedResults = getCompletedResults();
      const downloadedCount = completedResults.filter((item) => item.ok).length;
      const failedCount = completedResults.length - downloadedCount;
      await broadcastBadge(`已处理 ${completedResults.length}/${groups.length} 个 NO 批次`, {
        phase: "group-progress",
        totalCount: groups.length,
        completedCount: completedResults.length,
        successCount: downloadedCount,
        failedCount,
        activeCount: getWorkerStates().length,
        concurrencyCount: workerCount,
      });
    });
    return persistQueue;
  };

  await runPackingManifestWorkerPool({
    items: groups,
    maxItemAttempts: PACKING_MANIFEST_GROUP_MAX_ATTEMPTS,
    workerCount,
    results: orderedResults,
    createWorker: async ({ workerIndex }) => {
      const workerPageRef = { current: null };
      workerPageRef.current = await preparePackingManifestPage(
        await context.newPage(),
        config,
        `箱单下载 worker ${workerIndex + 1}/${workerCount} 已启动`,
      );
      await navigateToPackingManifestWithRetry({
        activeRun,
        config,
        log,
        page: workerPageRef.current,
        packingManifestUrl,
        scope: `worker-${workerIndex + 1}`,
      });
      await warmUpPackingManifestSearchReady({
        activeRun,
        config,
        log,
        packingManifestUrl,
        page: workerPageRef.current,
        scope: `worker-${workerIndex + 1}`,
      });
      return workerPageRef;
    },
    processItem: async ({
      item: group,
      itemAttempt,
      itemIndex: groupIndex,
      maxItemAttempts,
      previousResult,
      worker: workerPageRef,
      workerIndex,
    }) => {
      activeWorkers.set(workerIndex, { no: group?.no || `#${groupIndex + 1}`, poNumber: "" });
      reportProgress({
        message: `箱单下载并发 ${workerCount} 路执行中，worker ${workerIndex + 1} 正在处理 NO ${group?.no || groupIndex + 1}（整单第 ${itemAttempt}/${maxItemAttempts} 次）。`,
      });
      const progressScope = createProgressScope(workerIndex);
      await progressScope.broadcast(`worker ${workerIndex + 1} 正在处理 NO ${group?.no || groupIndex + 1}（第 ${itemAttempt}/${maxItemAttempts} 次）`, {
        phase: itemAttempt > 1 ? "worker-group-retry" : "worker-group-start",
        no: group?.no || "",
        totalCount: groups.length,
      });

      let rawResult;
      try {
        rawResult = await processPackingManifestGroup({
          activeRun,
          approvalQueue,
          config,
          context,
          downloadDirectory,
          exclusivePage: true,
          group,
          groupIndex,
          groupTotal: groups.length,
          log,
          pageRef: workerPageRef,
          packingManifestUrl,
          progressScope,
        });
      } catch (error) {
        rawResult = {
          ok: false,
          no: String(group?.no || ""),
          poNumbers: Array.isArray(group?.poNumbers) ? group.poNumbers : [],
          attempts: [],
          error: error instanceof Error ? error.message : String(error || "Packing List group failed."),
          step: "group-execution",
        };
      }
      const previousRetryHistory = Array.isArray(previousResult?.queueRetryHistory)
        ? previousResult.queueRetryHistory
        : [];
      const queueRetryHistory = itemAttempt > 1 && previousResult
        ? [
            ...previousRetryHistory,
            {
              attempt: Number(previousResult.executionAttempt || itemAttempt - 1),
              error: previousResult.error || "",
              ok: Boolean(previousResult.ok),
              recordedAt: new Date().toISOString(),
            },
          ]
        : previousRetryHistory;
      const result = {
        ...rawResult,
        executionAttempt: itemAttempt,
        executionAttemptsAllowed: maxItemAttempts,
        queueRetryHistory,
        retriedFromQueue: itemAttempt > 1,
        retryScheduled: !rawResult?.ok && itemAttempt < maxItemAttempts,
        retryExhausted: !rawResult?.ok && itemAttempt >= maxItemAttempts,
      };
      orderedResults[groupIndex] = result;
      activeWorkers.delete(workerIndex);
      await persistCompletedResult(result);
      return result;
    },
    shouldRetryItem: ({ result }) => !result?.ok,
    onItemRetry: async ({ item: group, itemAttempt, nextItemAttempt, result }) => {
      log("Packing List NO exhausted internal retries; recorded failure and requeued at the tail.", {
        runId: activeRun.runId,
        no: group?.no || "",
        failedExecutionAttempt: itemAttempt,
        nextExecutionAttempt: nextItemAttempt,
        message: result?.error || "",
      });
      await broadcastBadge(
        `NO ${group?.no || ""} 内部重试仍失败，已记录并放回待执行队列（${nextItemAttempt}/${PACKING_MANIFEST_GROUP_MAX_ATTEMPTS}）`,
        {
          phase: "group-requeued",
          no: group?.no || "",
          totalCount: groups.length,
          concurrencyCount: workerCount,
        },
      );
    },
    disposeWorker: async ({ worker: workerPageRef, workerIndex }) => {
      activeWorkers.delete(workerIndex);
      if (workerPageRef?.current && !workerPageRef.current.isClosed()) {
        await workerPageRef.current.close().catch(() => {});
      }
    },
  });
  await persistQueue;
  return orderedResults.filter(Boolean);
}

async function reportPackingManifestGroupBatchProgress(options) {
  const {
    activeRun,
    activeCount = 0,
    allGroups,
    concurrencyCount = 1,
    groupResult,
    groupResults,
    groupTotal,
    page,
    skippedGroupResults,
    workflowOptions,
  } = options;
  const downloadedCount = groupResults.filter((item) => item.ok).length;
  const failedCount = groupResults.length - downloadedCount;
  const downloadedFilePaths = groupResults
    .filter((item) => item.ok && item.filePath)
    .map((item) => item.filePath);
  const message = `已处理 ${groupResults.length}/${groupTotal} 个 NO 批次，已下载 ${downloadedCount}，失败 ${failedCount}。`;

  setRunProgress(activeRun, {
    phase: "下载箱单",
    message,
    completedCount: groupResults.length,
    downloadedCount,
    failedCount,
    activeCount,
    concurrencyCount,
    downloadConcurrency: concurrencyCount,
    downloadedFilePaths,
    lastDownloadedFilePath: downloadedFilePaths[downloadedFilePaths.length - 1] || "",
    packingManifestOpened: true,
    currentPackingListNumbers: [],
    currentPoNumbers: [],
  });
  await persistPackingListAutoDownloadCheckpoint(workflowOptions, {
    allGroups,
    groupResult,
    groupResults: [
      ...skippedGroupResults,
      ...groupResults,
    ],
    // A per-group failure is still an in-progress checkpoint. Marking it as
    // partial here prematurely closes the attempt while other workers run.
    status: "running",
    message,
  });
  if (page && !page.isClosed()) {
    await showPackingListAutomationBadge(page, `已处理 ${groupResults.length}/${groupTotal} 个 NO 批次`, {
      phase: "group-progress",
      totalCount: groupTotal,
      completedCount: groupResults.length,
      successCount: downloadedCount,
      failedCount,
      activeCount,
      concurrencyCount,
    });
  }
}

async function processPackingManifestGroup(options) {
  const {
    activeRun,
    allowNewPage = true,
    approvalQueue = null,
    config,
    context,
    downloadDirectory,
    exclusivePage = false,
    group,
    groupIndex,
    groupTotal,
    log,
    pageRef,
    packingManifestUrl,
    progressScope = null,
  } = options;
  const no = String(group?.no || "").trim();
  const poNumbers = Array.isArray(group?.poNumbers) ? group.poNumbers : [];
  const attempts = [];
  const attemptedDetailIdentities = new Set();
  const updateProgress = (patch = {}) => {
    setRunProgress(
      activeRun,
      progressScope?.decorateRunPatch
        ? progressScope.decorateRunPatch(patch)
        : patch,
    );
  };
  const showProgressBadge = async (target, message, details = {}) => {
    const normalizedDetails = progressScope?.decorateBadgeDetails
      ? progressScope.decorateBadgeDetails(details)
      : details;
    try {
      if (progressScope?.broadcast) {
        await progressScope.broadcast(message, normalizedDetails);
        return;
      }
      if (!target || target.isClosed?.()) {
        return;
      }
      await showPackingListAutomationBadge(target, message, normalizedDetails);
    } catch (error) {
      log("Packing List progress badge update skipped.", {
        runId: activeRun?.runId || "",
        message: error instanceof Error ? error.message : String(error || ""),
      });
    }
  };

  for (let poIndex = 0; poIndex < poNumbers.length; poIndex += 1) {
    const poNumber = String(poNumbers[poIndex] || "").trim();
    if (!poNumber) continue;
    let attemptDetailPage = null;

    updateProgress({
      phase: "搜索箱单",
      message: `正在处理 NO ${no} (${groupIndex + 1}/${groupTotal})，搜索 PO ${poNumber} (${poIndex + 1}/${poNumbers.length})。`,
      currentPackingListNumbers: [no],
      currentPoNumbers: [poNumber],
    });

    try {
      let page = await ensurePackingManifestWorkingPage({
        activeRun,
        allowNewPage,
        config,
        context,
        exclusivePage,
        log,
        pageRef,
      });
      await showProgressBadge(page, `正在搜索 PO ${poNumber}`, {
        phase: "search-po",
        no,
        poNumber,
        totalCount: groupTotal,
        completedCount: groupIndex,
        attemptedCount: poIndex + 1,
        currentPoIndex: poIndex + 1,
        totalPoCount: poNumbers.length,
      });
      updateProgress({
        phase: "打开箱单筛选",
        message: `NO ${no} / PO ${poNumber}: 正在打开筛选面板。`,
        currentPackingListNumbers: [no],
        currentPoNumbers: [poNumber],
      });
      await resetPackingManifestSearchPageAfterFailedAttempt({
        activeRun,
        attempts,
        config,
        groupIndex,
        groupTotal,
        log,
        no,
        page,
        packingManifestUrl,
        poIndex,
        poNumber,
        poNumbers,
      });
      await openPackingManifestSearchPage(page, packingManifestUrl, config, poNumber);
      await showProgressBadge(page, `正在定位 PO ${poNumber} 输入框`, {
        phase: "locate-po-input",
        no,
        poNumber,
        totalCount: groupTotal,
        completedCount: groupIndex,
        attemptedCount: poIndex + 1,
        currentPoIndex: poIndex + 1,
        totalPoCount: poNumbers.length,
      });
      updateProgress({
        phase: "定位 PO 输入框",
        message: `NO ${no} / PO ${poNumber}: 正在定位 PO Number(s) 输入框。`,
        currentPackingListNumbers: [no],
        currentPoNumbers: [poNumber],
      });
      const poInput = await resolvePackingManifestPoInput(page, config);
      await showProgressBadge(page, `正在填写 PO ${poNumber} 并点击 Apply`, {
        phase: "fill-po",
        no,
        poNumber,
        totalCount: groupTotal,
        completedCount: groupIndex,
        attemptedCount: poIndex + 1,
        currentPoIndex: poIndex + 1,
        totalPoCount: poNumbers.length,
      });
      updateProgress({
        phase: "填写 PO",
        message: `NO ${no} / PO ${poNumber}: 正在填写 PO 并点击 Apply。`,
        currentPackingListNumbers: [no],
        currentPoNumbers: [poNumber],
      });
      let fillResult = null;
      const maxFilterAttempts = 2;
      for (let filterAttempt = 1; filterAttempt <= maxFilterAttempts; filterAttempt += 1) {
        const currentPoInput = filterAttempt === 1
          ? poInput
          : await resolvePackingManifestPoInput(page, config);
        fillResult = await fillPackingManifestPoFilter(page, currentPoInput, poNumber, config);
        if (!isPackingManifestFilterStillPending(fillResult)) {
          break;
        }
        log("Packing List PO filter did not apply to current PO; retrying from a clean query page.", {
          runId: activeRun.runId,
          no,
          poNumber,
          filterAttempt,
          reason: fillResult.searchOutcome?.reason || "",
        });
        await showProgressBadge(page, `PO ${poNumber} filter not applied; retry ${filterAttempt}/${maxFilterAttempts}`, {
          phase: "retry-po-filter",
          no,
          poNumber,
          totalCount: groupTotal,
          completedCount: groupIndex,
          attemptedCount: poIndex + 1,
          currentPoIndex: poIndex + 1,
          totalPoCount: poNumbers.length,
        });
        if (filterAttempt >= maxFilterAttempts) {
          break;
        }
        await navigateToPackingManifestWithRetry({
          activeRun,
          config,
          log,
          maxAttempts: 1,
          page,
          packingManifestUrl,
          scope: "po-filter-reset",
        }).catch(() => null);
        await openPackingManifestSearchPage(page, packingManifestUrl, config, poNumber);
      }
      if (isPackingManifestFilterStillPending(fillResult)) {
        const debugSnapshot = await writePackingManifestDebugSnapshot({
          downloadDirectory,
          no,
          page,
          poNumber,
          reason: "po-filter-not-applied",
          runId: activeRun.runId,
        }).catch((error) => ({
          error: error instanceof Error ? error.message : String(error || ""),
        }));
        attempts.push({
          ok: false,
          no,
          poNumber,
          poFilterFilled: true,
          ...fillResult,
          debugSnapshot,
          step: "po-filter-apply",
          noResults: false,
          error: `PO ${poNumber} filter was not applied after ${maxFilterAttempts} attempts.`,
        });
        continue;
      }
      await showProgressBadge(page, `PO ${poNumber} 已 Apply，正在读取结果`, {
        phase: "wait-result",
        no,
        poNumber,
        totalCount: groupTotal,
        completedCount: groupIndex,
        attemptedCount: poIndex + 1,
        currentPoIndex: poIndex + 1,
        totalPoCount: poNumbers.length,
      });
      updateProgress({
        phase: "等待箱单结果",
        message: `NO ${no} / PO ${poNumber}: Apply 已触发，正在读取查询结果。`,
        currentPackingListNumbers: [no],
        currentPoNumbers: [poNumber],
      });
      if (page.isClosed()) {
        page = await ensurePackingManifestWorkingPage({
          activeRun,
          allowNewPage,
          config,
          context,
          exclusivePage,
          log,
          pageRef,
        });
      }
      const preferredResultLinkInfo = fillResult.searchOutcome?.linkInfo || fillResult.responseLinkInfo;
      let openResult = !fillResult.responseLinkInfo?.href && fillResult.searchOutcome?.notFound
        ? {
            page,
            linkInfo: null,
            notFound: true,
            reason: fillResult.searchOutcome.reason || "no-results",
          }
        : await openFirstPackingManifestSearchResult(
            page,
            preferredResultLinkInfo,
            config,
            poNumber,
          );
      if (openResult?.pageClosed || page.isClosed()) {
        page = await ensurePackingManifestWorkingPage({
          activeRun,
          allowNewPage,
          config,
          context,
          exclusivePage,
          log,
          pageRef,
        });
        openResult = await openFirstPackingManifestSearchResult(page, null, config, poNumber);
      }
      if (!openResult?.linkInfo) {
        const noResults = Boolean(openResult?.notFound) || await hasNoPackingManifestResults(page, poNumber).catch(() => false);
        const linkDiagnostics = await collectPackingManifestResultLinkDiagnostics(page);
        const debugSnapshot = await writePackingManifestDebugSnapshot({
          downloadDirectory,
          no,
          page,
          poNumber,
          reason: noResults ? "no-results" : "result-link-not-found",
          runId: activeRun.runId,
        }).catch((error) => ({
          error: error instanceof Error ? error.message : String(error || ""),
        }));
        log(noResults ? "Packing List search returned no results." : "Packing List result link not found after search.", {
          runId: activeRun.runId,
          no,
          poNumber,
          finalUrl: page.isClosed() ? "page-closed" : page.url(),
          linkDiagnosticsCount: linkDiagnostics.length,
          debugSnapshot,
        });
        await showProgressBadge(page, noResults
          ? `PO ${poNumber} 搜索为空，继续下一个`
          : `PO ${poNumber} 未找到详情链接，继续下一个`, {
          phase: noResults ? "no-results" : "result-link-not-found",
          no,
          poNumber,
          totalCount: groupTotal,
          completedCount: groupIndex,
          attemptedCount: poIndex + 1,
          currentPoIndex: poIndex + 1,
          totalPoCount: poNumbers.length,
        });
        attempts.push({
          ok: false,
          no,
          poNumber,
          poFilterFilled: true,
          ...fillResult,
          linkDiagnostics,
          debugSnapshot,
          step: "search-result",
          noResults,
          error: noResults
            ? `PO ${poNumber} 搜索为空，已记录并继续下一个 PO。`
            : `PO ${poNumber} 未搜到 PackingManifest 结果。`,
        });
        continue;
      }

      const linkInfo = openResult.linkInfo;
      const detailIdentity = buildPackingManifestDetailIdentity(linkInfo);
      if (detailIdentity && attemptedDetailIdentities.has(detailIdentity)) {
        const duplicateError = `PO ${poNumber} 指向本组已经尝试过的同一箱单详情，已跳过重复打开。`;
        attempts.push({
          ok: false,
          no,
          poNumber,
          poFilterFilled: true,
          ...fillResult,
          linkInfo,
          step: "duplicate-detail",
          duplicateDetail: true,
          error: duplicateError,
        });
        log("Packing List duplicate detail skipped within the same NO group.", {
          runId: activeRun.runId,
          no,
          poNumber,
          detailIdentity,
          href: linkInfo.href || linkInfo.rawHref || "",
        });
        continue;
      }
      if (detailIdentity) {
        attemptedDetailIdentities.add(detailIdentity);
      }
      log("Packing List result link found.", {
        runId: activeRun.runId,
        no,
        poNumber,
        href: linkInfo.href || linkInfo.rawHref || "",
        source: linkInfo.source || "",
        text: linkInfo.text || "",
      });
      updateProgress({
        phase: "审批箱单",
        message: `NO ${no} 的 PO ${poNumber} 已搜到结果，正在进入详情页并点击 Approve。`,
        currentPackingListNumbers: [no],
        currentPoNumbers: [poNumber],
      });
      const detailPage = openResult.page || page;
      attemptDetailPage = detailPage;
      await showProgressBadge(detailPage, `已搜到 PO ${poNumber}，准备点击 Approve`, {
        phase: "approve-packing-list",
        no,
        poNumber,
        totalCount: groupTotal,
        completedCount: groupIndex,
        attemptedCount: poIndex + 1,
        currentPoIndex: poIndex + 1,
        totalPoCount: poNumbers.length,
      });
      log("Packing List detail request prepared.", {
        runId: activeRun.runId,
        no,
        poNumber,
        url: linkInfo.href || "",
        browserUrl: detailPage.url(),
      });
      const downloadResult = await downloadPackingManifestPdfForGroupWithRetry({
        approvalQueue,
        config,
        downloadDirectory,
        detailUrl: linkInfo.href,
        groupNo: no,
        linkInfo,
        log,
        page: detailPage,
        poNumber,
        runId: activeRun.runId,
      });
      const attempt = {
        ok: true,
        no,
        poNumber,
        poFilterFilled: true,
        ...fillResult,
        linkInfo,
        ...downloadResult,
      };
      attempts.push(attempt);
      log("Packing List NO group downloaded.", {
        runId: activeRun.runId,
        no,
        poNumber,
        filePath: downloadResult.filePath,
      });
      await showProgressBadge(detailPage, `NO ${no} 已下载箱单`, {
        phase: "group-downloaded",
        no,
        poNumber,
        totalCount: groupTotal,
        completedCount: groupIndex + 1,
        successCount: groupIndex + 1,
        attemptedCount: poIndex + 1,
        currentPoIndex: poIndex + 1,
        totalPoCount: poNumbers.length,
      });
      if (detailPage !== page && !detailPage.isClosed()) {
        await detailPage.close().catch(() => {});
      }
      return {
        ok: true,
        no,
        poNumbers,
        attemptedPoNumbers: attempts.map((item) => item.poNumber).filter(Boolean),
        successfulPoNumber: poNumber,
        attemptedPoCount: attempts.length,
        totalPoCount: poNumbers.length,
        attempts,
        fileName: downloadResult.fileName,
        filePath: downloadResult.filePath,
        downloadSource: downloadResult.downloadSource,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error || "");
      if (isPackingManifestSessionExpiredError(message)) {
        log("Packing List session expired; stopping workers at the latest checkpoint.", {
          runId: activeRun.runId,
          no,
          poNumber,
          message,
        });
        throw error;
      }
      const page = pageRef?.current;
      const debugSnapshot = page && !page.isClosed()
        ? await writePackingManifestDebugSnapshot({
          downloadDirectory,
          no,
          page,
          poNumber,
          reason: message.includes("Apply") ? "apply-button-not-found" : "attempt-error",
          runId: activeRun.runId,
        }).catch((snapshotError) => ({
          error: snapshotError instanceof Error ? snapshotError.message : String(snapshotError || ""),
        }))
        : null;
      attempts.push({
        ok: false,
        no,
        poNumber,
        step: "download",
        error: message,
        debugSnapshot,
      });
      log("Packing List PO attempt failed, trying next PO in same NO group.", {
        runId: activeRun.runId,
        no,
        poNumber,
        message,
        debugSnapshot,
      });
      if (page && !page.isClosed()) {
        await showProgressBadge(page, `PO ${poNumber} 下载失败，继续下一个`, {
          phase: "error",
          no,
          poNumber,
          totalCount: groupTotal,
          completedCount: groupIndex,
          failedCount: 1,
          attemptedCount: poIndex + 1,
          currentPoIndex: poIndex + 1,
          totalPoCount: poNumbers.length,
        });
      }
    } finally {
      const workerPage = pageRef?.current;
      if (attemptDetailPage
        && attemptDetailPage !== workerPage
        && !attemptDetailPage.isClosed?.()) {
        await attemptDetailPage.close().catch(() => {});
      }
    }
  }

  return {
    ok: false,
    no,
    poNumbers,
    attemptedPoNumbers: attempts.map((item) => item.poNumber).filter(Boolean),
    failedPoNumbers: poNumbers,
    successfulPoNumber: "",
    attemptedPoCount: attempts.length,
    totalPoCount: poNumbers.length,
    attempts,
    error: `NO ${no} 下 ${poNumbers.length} 个 PO No1 均未成功下载箱单。`,
  };
}

function buildPackingListResumePlan({ checkpoint, groups, mode }) {
  const normalizedMode = normalizePackingListResumeMode(mode || checkpoint?.mode);
  if (!checkpoint || normalizedMode === "new" || normalizedMode === "restart") {
    return {
      mode: normalizedMode,
      groups,
      skippedGroupResults: [],
      previousGroupResults: [],
    };
  }

  const previousGroupResults = Array.isArray(checkpoint.groupResults)
    ? checkpoint.groupResults.filter((item) => item && typeof item === "object")
    : [];
  const items = Array.isArray(checkpoint.items)
    ? checkpoint.items.filter((item) => item && typeof item === "object")
    : [];
  const itemStatusByNo = new Map();
  const latestResultByNo = new Map();
  const successfulNos = new Set();
  const failedNos = new Set();

  for (const item of items) {
    const no = String(item.no || item.groupKey || "").trim();
    const status = String(item.status || "").trim().toLowerCase();
    if (!no) continue;
    itemStatusByNo.set(no, status);
  }
  for (const groupResult of previousGroupResults) {
    const no = String(groupResult.no || "").trim();
    if (!no) continue;
    latestResultByNo.set(no, groupResult);
  }
  for (const [no, status] of itemStatusByNo) {
    if (["failed", "error", "interrupted"].includes(status)) {
      failedNos.add(no);
    }
    if (status === "success" && !latestResultByNo.get(no)?.ok) {
      // A success marker without its durable group result cannot be safely skipped.
      // Treat the inconsistent item as failed so both continue and retry-failed modes rerun it.
      failedNos.add(no);
    }
  }
  for (const [no, groupResult] of latestResultByNo) {
    if (groupResult.ok && !failedNos.has(no)) {
      successfulNos.add(no);
    } else if (!groupResult.ok) {
      failedNos.add(no);
      successfulNos.delete(no);
    }
  }

  const skippedGroupResults = groups
    .map((group) => latestResultByNo.get(String(group?.no || "").trim()))
    .filter((item) => item?.ok && successfulNos.has(String(item.no || "").trim()))
    .map((item) => ({ ...item, resumedFromCheckpoint: true }));
  const runnableGroups = groups.filter((group) => {
    const no = String(group?.no || "").trim();
    if (!no) return true;
    if (normalizedMode === "retry-failed") {
      return failedNos.has(no);
    }
    return !successfulNos.has(no);
  });

  return {
    mode: normalizedMode,
    groups: runnableGroups,
    skippedGroupResults,
    previousGroupResults,
  };
}

function normalizePackingListResumeMode(mode) {
  const value = String(mode || "").trim().toLowerCase();
  return ["continue", "retry-failed", "restart", "new"].includes(value) ? value : "new";
}

function collectPackingListPoNumbers(groups) {
  const seen = new Set();
  const values = [];
  for (const group of groups || []) {
    for (const poNumber of group?.poNumbers || []) {
      const normalized = String(poNumber || "").trim();
      if (!normalized || seen.has(normalized)) continue;
      seen.add(normalized);
      values.push(normalized);
    }
  }
  return values;
}

export async function persistPackingListAutoDownloadCheckpoint(options, input = {}) {
  const checkpointConfig = options?.checkpoint;
  if (!checkpointConfig?.enabled || !checkpointConfig.backendBaseUrl || !checkpointConfig.batchId) {
    return {
      ok: true,
      skipped: true,
      reason: "checkpoint-disabled",
      writes: 0,
      retries: 0,
      pendingCount: 0,
      persistedPdfCount: 0,
    };
  }
  const stateKey = buildPackingListCheckpointPersistenceStateKey(checkpointConfig);
  const state = getPackingListCheckpointPersistenceState(stateKey);
  const operation = state.queue.then(() => persistPackingListAutoDownloadCheckpointNow({
    checkpointConfig,
    input,
    options,
    state,
    stateKey,
  }));
  state.queue = operation.then(() => undefined, () => undefined);
  return operation;
}

async function persistPackingListAutoDownloadCheckpointNow({
  checkpointConfig,
  input,
  options,
  state,
  stateKey,
}) {
  const allGroups = Array.isArray(input.allGroups) ? input.allGroups : [];
  const groupResults = Array.isArray(input.groupResults) ? input.groupResults : [];
  const fullCheckpoint = buildPackingListAutoDownloadCheckpointSnapshot({
    allGroups,
    groupResults,
    mode: checkpointConfig.mode || options?.resumeMode || "continue",
    message: input.message || input.result?.message || "",
    result: input.result || null,
    status: input.status || "running",
  });
  const backendBaseUrl = String(checkpointConfig.backendBaseUrl || "").replace(/\/+$/, "");
  let url = "";
  const currentGroupResult = input.groupResult && typeof input.groupResult === "object"
    ? input.groupResult
    : null;
  if (currentGroupResult) {
    rememberPendingPackingListCheckpointResult(state, currentGroupResult);
  }
  if (input.result) {
    for (const groupResult of groupResults) {
      if (groupResult?.ok && groupResult?.filePath && !groupResult?.resumedFromCheckpoint) {
        const pdfKey = buildPackingListCheckpointPdfKey(groupResult);
        if (!state.persistedPdfKeys.has(pdfKey)) {
          rememberPendingPackingListCheckpointResult(state, groupResult);
        }
      }
    }
  }

  const startedWrites = state.writes;
  const startedRetries = state.retries;
  try {
    let parsedBackendBaseUrl;
    try {
      parsedBackendBaseUrl = new URL(backendBaseUrl);
    } catch {
      throw new Error("Packing List checkpoint 后端地址必须是绝对 HTTP(S) URL。");
    }
    if (!["http:", "https:"].includes(parsedBackendBaseUrl.protocol)) {
      throw new Error("Packing List checkpoint 后端地址必须是绝对 HTTP(S) URL。");
    }
    const checkpointPath = String(checkpointConfig.checkpointPath || "").trim();
    if (checkpointPath) {
      if (
        !checkpointPath.startsWith("/api/automation-executor/")
        || !checkpointPath.endsWith("/checkpoint")
        || checkpointPath.includes("?")
        || checkpointPath.includes("#")
        || checkpointPath.includes("\\")
      ) {
        throw new Error("Packing List checkpoint 执行器路径不受信任。");
      }
      url = `${backendBaseUrl}${checkpointPath}`;
    } else {
      url = `${backendBaseUrl}/api/automation/packing-list-auto-download/batches/${encodeURIComponent(checkpointConfig.batchId)}/checkpoint`;
    }

    for (const [no, pendingGroupResult] of Array.from(state.pendingResults.entries())) {
      const signature = buildPackingListCheckpointResultSignature(pendingGroupResult);
      const pdfKey = buildPackingListCheckpointPdfKey(pendingGroupResult);
      const needsPdf = Boolean(
        pendingGroupResult?.ok
          && pendingGroupResult?.filePath
          && !pendingGroupResult?.resumedFromCheckpoint
          && !state.persistedPdfKeys.has(pdfKey),
      );
      const needsResult = state.persistedResultSignatures.get(no) !== signature;
      if (!needsPdf && !needsResult) {
        state.pendingResults.delete(no);
        continue;
      }

      const files = needsPdf
        ? await buildPackingListAutoDownloadCheckpointFiles({ groupResult: pendingGroupResult }, { requirePdf: true })
        : [];
      const payload = buildPackingListCheckpointRequestPayload({
        checkpoint: buildPackingListIncrementalCheckpointSnapshot(fullCheckpoint, pendingGroupResult),
        checkpointConfig,
        files,
        groupResult: pendingGroupResult,
        input,
        options,
        result: null,
        status: input.result ? "running" : (input.status || "running"),
      });
      const responsePayload = await postPackingListCheckpointWithRetry({
        checkpointConfig,
        options,
        payload,
        state,
        url,
      });
      if (files.length > 0 && (!Array.isArray(responsePayload.storedFiles) || responsePayload.storedFiles.length < files.length)) {
        const error = new Error(`checkpoint acknowledgement omitted stored PDF for NO ${no}`);
        error.retryable = true;
        throw error;
      }
      state.persistedResultSignatures.set(no, signature);
      if (needsPdf) {
        state.persistedPdfKeys.add(pdfKey);
      }
      if (state.pendingResults.get(no) === pendingGroupResult) {
        state.pendingResults.delete(no);
      }
    }

    if (input.result || !currentGroupResult) {
      const files = await buildPackingListAutoDownloadCheckpointFiles({ result: input.result || null });
      const payload = buildPackingListCheckpointRequestPayload({
        checkpoint: fullCheckpoint,
        checkpointConfig,
        files,
        groupResult: null,
        input,
        options,
        result: input.result || null,
        status: input.status || "running",
      });
      const responsePayload = await postPackingListCheckpointWithRetry({
        checkpointConfig,
        options,
        payload,
        state,
        url,
      });
      verifyPackingListCheckpointSummaryAcknowledgement(responsePayload, fullCheckpoint, input);
    }

    state.lastError = "";
    const terminal = Boolean(input.result) && ["success", "partial", "failed"].includes(String(input.status || "").toLowerCase());
    const result = {
      ok: true,
      skipped: false,
      backendOrigin: readPackingListCheckpointBackendOrigin(checkpointConfig.backendBaseUrl),
      writes: state.writes - startedWrites,
      retries: state.retries - startedRetries,
      totalWrites: state.writes,
      totalRetries: state.retries,
      pendingCount: state.pendingResults.size,
      persistedPdfCount: state.persistedPdfKeys.size,
    };
    if (terminal && state.pendingResults.size === 0) {
      packingListCheckpointPersistenceStates.delete(stateKey);
    }
    return result;
  } catch (error) {
    state.lastError = error instanceof Error ? error.message : String(error || "checkpoint persistence failed");
    options?.log?.("Packing List direct checkpoint persistence failed.", {
      backendOrigin: readPackingListCheckpointBackendOrigin(checkpointConfig.backendBaseUrl),
      batchId: checkpointConfig.batchId,
      attemptId: checkpointConfig.attemptId,
      message: state.lastError,
      pendingCount: state.pendingResults.size,
    });
    return {
      ok: false,
      skipped: false,
      backendOrigin: readPackingListCheckpointBackendOrigin(checkpointConfig.backendBaseUrl),
      error: state.lastError,
      writes: state.writes - startedWrites,
      retries: state.retries - startedRetries,
      totalWrites: state.writes,
      totalRetries: state.retries,
      pendingCount: state.pendingResults.size,
      persistedPdfCount: state.persistedPdfKeys.size,
    };
  }
}

function buildPackingListCheckpointPersistenceStateKey(checkpointConfig) {
  return [
    String(checkpointConfig.backendBaseUrl || "").replace(/\/+$/, ""),
    String(checkpointConfig.batchId || ""),
    String(checkpointConfig.attemptId || ""),
  ].join("|");
}

function getPackingListCheckpointPersistenceState(stateKey) {
  let state = packingListCheckpointPersistenceStates.get(stateKey);
  if (!state) {
    state = {
      lastError: "",
      pendingResults: new Map(),
      persistedPdfKeys: new Set(),
      persistedResultSignatures: new Map(),
      queue: Promise.resolve(),
      retries: 0,
      writes: 0,
    };
    packingListCheckpointPersistenceStates.set(stateKey, state);
  }
  return state;
}

function rememberPendingPackingListCheckpointResult(state, groupResult) {
  const no = String(groupResult?.no || "").trim();
  if (no) {
    state.pendingResults.set(no, groupResult);
  }
}

function buildPackingListCheckpointResultSignature(groupResult) {
  return JSON.stringify({
    error: groupResult?.error || "",
    executionAttempt: Number(groupResult?.executionAttempt || 0),
    filePath: groupResult?.filePath || "",
    ok: Boolean(groupResult?.ok),
    queueRetryHistory: groupResult?.queueRetryHistory || [],
    retryExhausted: Boolean(groupResult?.retryExhausted),
    retryScheduled: Boolean(groupResult?.retryScheduled),
    successfulPoNumber: groupResult?.successfulPoNumber || "",
  });
}

function buildPackingListCheckpointPdfKey(groupResult) {
  return `${String(groupResult?.no || "").trim()}|${String(groupResult?.filePath || "").trim()}`;
}

function buildPackingListIncrementalCheckpointSnapshot(fullCheckpoint, groupResult) {
  const no = String(groupResult?.no || "").trim();
  const snapshot = {
    ...fullCheckpoint,
    items: (fullCheckpoint.items || []).filter((item) => String(item?.no || "").trim() === no),
    groupResults: [groupResult],
  };
  delete snapshot.result;
  return snapshot;
}

function buildPackingListCheckpointRequestPayload({
  checkpoint,
  checkpointConfig,
  files,
  groupResult,
  input,
  options,
  result,
  status,
}) {
  return {
    runId: checkpointConfig.runId || options?.activeRun?.runId || "",
    attemptId: checkpointConfig.attemptId || "",
    mode: checkpointConfig.mode || options?.resumeMode || "continue",
    status,
    message: input.message || input.result?.message || "",
    checkpoint,
    groupResult,
    result,
    files,
  };
}

async function postPackingListCheckpointWithRetry({
  checkpointConfig,
  options,
  payload,
  state,
  url,
}) {
  const request = checkpointConfig.fetch || options?.checkpointFetch || globalThis.fetch;
  if (typeof request !== "function") {
    throw new Error("checkpoint fetch implementation is unavailable");
  }
  const configuredAttempts = Number(checkpointConfig.maxAttempts || PACKING_LIST_CHECKPOINT_MAX_ATTEMPTS);
  const configuredAttemptLimit = Math.max(1, Math.min(
    5,
    Number.isFinite(configuredAttempts) ? Math.floor(configuredAttempts) : PACKING_LIST_CHECKPOINT_MAX_ATTEMPTS,
  ));
  const maxAttempts = payload.result ? configuredAttemptLimit : Math.min(2, configuredAttemptLimit);
  const configuredRequestTimeoutMs = Number(checkpointConfig.requestTimeoutMs);
  const requestTimeoutMs = Number.isFinite(configuredRequestTimeoutMs)
    ? Math.max(1000, Math.min(10000, configuredRequestTimeoutMs))
    : PACKING_LIST_CHECKPOINT_REQUEST_WAIT_MS;
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const controller = typeof AbortController === "function" ? new AbortController() : null;
      const headers = { "Content-Type": "application/json" };
      const checkpointToken = String(checkpointConfig.checkpointToken || "").trim();
      if (checkpointToken) {
        headers["X-TOS-Automation-Checkpoint-Token"] = checkpointToken;
      }
      const requestResult = await waitForAsyncResult(() => request(url, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        ...(controller ? { signal: controller.signal } : {}),
      }), requestTimeoutMs);
      if (requestResult.timedOut) {
        controller?.abort();
        const error = new Error(`checkpoint request timed out after ${requestTimeoutMs}ms`);
        error.retryable = true;
        throw error;
      }
      if (requestResult.error) {
        throw requestResult.error;
      }
      const response = requestResult.value;
      const textResult = await waitForAsyncResult(
        () => response.text(),
        requestTimeoutMs,
      );
      if (textResult.timedOut) {
        controller?.abort();
        const error = new Error(`checkpoint acknowledgement timed out after ${requestTimeoutMs}ms`);
        error.retryable = true;
        throw error;
      }
      if (textResult.error) {
        throw textResult.error;
      }
      const text = String(textResult.value || "");
      if (!response.ok) {
        const error = new Error(`checkpoint HTTP ${response.status}: ${text.slice(0, 300)}`);
        error.statusCode = response.status;
        error.retryable = response.status === 408 || response.status === 425 || response.status === 429 || response.status >= 500;
        throw error;
      }
      let responsePayload = {};
      if (text) {
        try {
          responsePayload = JSON.parse(text);
        } catch {
          throw new Error("checkpoint returned a non-JSON acknowledgement");
        }
      }
      if (responsePayload.ok === false) {
        throw new Error("checkpoint backend rejected the persistence request");
      }
      state.writes += 1;
      return responsePayload;
    } catch (error) {
      lastError = error;
      const retryable = error?.retryable !== false
        && ![400, 401, 403, 404, 409, 422].includes(Number(error?.statusCode || 0));
      if (!retryable || attempt >= maxAttempts) {
        break;
      }
      state.retries += 1;
      const configuredDelay = Number(checkpointConfig.retryDelayMs);
      const retryDelayMs = Number.isFinite(configuredDelay)
        ? Math.max(0, configuredDelay)
        : PACKING_LIST_CHECKPOINT_RETRY_DELAYS_MS[Math.min(attempt - 1, PACKING_LIST_CHECKPOINT_RETRY_DELAYS_MS.length - 1)];
      if (retryDelayMs > 0) {
        await delay(retryDelayMs);
      }
    }
  }
  throw lastError || new Error("checkpoint persistence failed");
}

function verifyPackingListCheckpointSummaryAcknowledgement(responsePayload, checkpoint, input) {
  const batch = responsePayload?.batch;
  if (!batch || typeof batch !== "object") {
    throw new Error("checkpoint acknowledgement omitted the batch record");
  }
  const expectedTotal = Number(checkpoint?.totalCount || 0);
  const actualTotal = Number(batch.totalCount ?? batch.checkpoint?.totalCount ?? 0);
  if (expectedTotal > 0 && actualTotal !== expectedTotal) {
    throw new Error(`checkpoint acknowledgement total mismatch: expected ${expectedTotal}, received ${actualTotal}`);
  }
  if (input.result) {
    const expectedCompleted = Number(checkpoint?.completedCount || 0);
    const expectedFailed = Number(checkpoint?.failedCount || 0);
    const actualCompleted = Number(batch.completedCount ?? batch.checkpoint?.completedCount ?? 0);
    const actualFailed = Number(batch.failedCount ?? batch.checkpoint?.failedCount ?? 0);
    if (actualCompleted !== expectedCompleted || actualFailed !== expectedFailed) {
      throw new Error(
        `checkpoint acknowledgement count mismatch: expected ${expectedCompleted}/${expectedFailed}, received ${actualCompleted}/${actualFailed}`,
      );
    }
  }
}

function readPackingListCheckpointBackendOrigin(backendBaseUrl) {
  try {
    return new URL(String(backendBaseUrl || "")).origin;
  } catch {
    return String(backendBaseUrl || "").replace(/\/+$/, "");
  }
}

function buildPackingListAutoDownloadCheckpointSnapshot({
  allGroups,
  groupResults,
  mode,
  message,
  result,
  status,
}) {
  const resultByNo = new Map();
  for (const groupResult of groupResults || []) {
    const no = String(groupResult?.no || "").trim();
    if (!no) continue;
    resultByNo.set(no, groupResult);
  }
  const items = (allGroups || []).map((group) => {
    const no = String(group?.no || "").trim();
    const groupResult = resultByNo.get(no);
    if (!groupResult) {
      return {
        no,
        status: "pending",
        message: "",
        poNumbers: group?.poNumbers || [],
      };
    }
    return {
      no,
      status: groupResult.ok ? "success" : "failed",
      message: groupResult.error || "",
      poNumbers: groupResult.poNumbers || group?.poNumbers || [],
      successfulPoNumber: groupResult.successfulPoNumber || "",
      downloadedFilePath: groupResult.filePath || "",
      updatedAt: new Date().toISOString(),
    };
  });
  const completedCount = items.filter((item) => item.status === "success").length;
  const failedCount = items.filter((item) => item.status === "failed").length;
  const totalCount = items.length;
  return {
    mode,
    status: status || (result?.ok ? "success" : (failedCount > 0 ? "partial" : "running")),
    message: message || "",
    totalCount,
    completedCount,
    failedCount,
    pendingCount: Math.max(0, totalCount - completedCount - failedCount),
    items,
    groupResults,
    result: result || null,
    updatedAt: new Date().toISOString(),
  };
}

async function buildPackingListAutoDownloadCheckpointFiles(input = {}, options = {}) {
  const files = [];
  const groupResult = input.groupResult;
  if (groupResult?.ok && groupResult.filePath) {
    const content = await readFile(groupResult.filePath).catch((error) => {
      if (options.requirePdf) {
        throw new Error(
          `cannot archive downloaded PDF for NO ${groupResult.no || "unknown"}: ${error instanceof Error ? error.message : String(error || "read failed")}`,
        );
      }
      return null;
    });
    if (content) {
      files.push({
        fileName: groupResult.fileName || `Packing list ${groupResult.no || "download"}.pdf`,
        fileRole: "packing_list_pdf",
        contentType: "application/pdf",
        contentBase64: content.toString("base64"),
        idempotencyKey: `packing-list-${String(groupResult.no || "download").trim()}`,
      });
    }
  }
  if (input.result) {
    const resultContent = Buffer.from(JSON.stringify(input.result, null, 2), "utf8");
    files.push({
      fileName: "result.json",
      fileRole: "result_json",
      contentType: "application/json; charset=utf-8",
      contentBase64: resultContent.toString("base64"),
      idempotencyKey: "final-result",
    });
  }
  return files;
}

function failedCountFromGroupResults(groupResults = []) {
  return Array.isArray(groupResults) ? groupResults.filter((item) => !item?.ok).length : 0;
}

function normalizeFailedPackingListResult(item) {
  const attempts = Array.isArray(item?.attempts) ? item.attempts : [];
  const attemptedPoNumbers = attempts.map((attempt) => attempt?.poNumber).filter(Boolean);
  return {
    no: item?.no || "",
    poNumbers: Array.isArray(item?.poNumbers) ? item.poNumbers : [],
    attemptedPoNumbers,
    failedPoNumbers: Array.isArray(item?.failedPoNumbers) ? item.failedPoNumbers : (Array.isArray(item?.poNumbers) ? item.poNumbers : attemptedPoNumbers),
    attemptedPoCount: item?.attemptedPoCount || attemptedPoNumbers.length,
    totalPoCount: item?.totalPoCount || (Array.isArray(item?.poNumbers) ? item.poNumbers.length : 0),
    error: item?.error || attempts.find((attempt) => attempt?.error)?.error || "",
    attempts: attempts.map((attempt) => ({
      no: attempt?.no || item?.no || "",
      poNumber: attempt?.poNumber || "",
      step: attempt?.step || "",
      noResults: Boolean(attempt?.noResults),
      error: attempt?.error || "",
      debugSnapshot: attempt?.debugSnapshot || null,
      linkDiagnostics: attempt?.linkDiagnostics || [],
    })),
  };
}

async function ensurePackingManifestWorkingPage({ activeRun, allowNewPage = true, config, context, exclusivePage = false, log, pageRef }) {
  let page = pageRef?.current || null;
  if (page && !page.isClosed()) {
    return preparePackingManifestPage(page, config);
  }
  if (!context) {
    throw new Error("自动下载箱单浏览器页面已关闭，且无法重新打开。");
  }

  if (!exclusivePage || !allowNewPage) {
    page = await findReusablePackingManifestPage(context);
    if (page) {
      page = await preparePackingManifestPage(page, config);
      if (pageRef) {
        pageRef.current = page;
      }
      if (typeof log === "function") {
        log("Packing List browser page handle was closed; reattached to an existing Infor page.", {
          runId: activeRun?.runId,
          url: page.url(),
        });
      }
      return page;
    }
  }

  if (!allowNewPage) {
    throw new Error("Embedded automation browser page was closed and cannot create another visible tab.");
  }

  page = await preparePackingManifestPage(await context.newPage(), config);
  if (pageRef) {
    pageRef.current = page;
  }
  if (typeof log === "function") {
    log("Packing List browser page was closed; opened a fresh search page.", {
      runId: activeRun?.runId,
    });
  }
  return page;
}

async function preparePackingManifestPage(page, config, message = "自动下载箱单运行中") {
  page.setDefaultTimeout(config.navigationTimeoutMs);
  page.setDefaultNavigationTimeout(config.navigationTimeoutMs);
  await showPackingListAutomationBadge(page, message, {
    phase: "running",
  });
  return page;
}

async function findReusablePackingManifestPage(context) {
  const pages = typeof context?.pages === "function"
    ? context.pages().filter((item) => item && !item.isClosed())
    : [];
  const reversed = [...pages].reverse();
  return reversed.find((item) => /network\.infornexus\.com/i.test(item.url()))
    || reversed.find((item) => item.url() !== "about:blank")
    || reversed[0]
    || null;
}

async function resetPackingManifestSearchPageAfterFailedAttempt(options) {
  const {
    activeRun = null,
    attempts = [],
    config,
    groupIndex = 0,
    groupTotal = 0,
    log = () => {},
    no = "",
    page,
    packingManifestUrl,
    poIndex = 0,
    poNumber = "",
    poNumbers = [],
  } = options;
  if (!Array.isArray(attempts) || attempts.length === 0 || !page || page.isClosed()) {
    return false;
  }
  await showPackingListAutomationBadge(page, `上一 PO 未成功，正在重新进入查询页处理 ${poNumber}`, {
    phase: "reset-search-page",
    no,
    poNumber,
    totalCount: groupTotal,
    completedCount: groupIndex,
    attemptedCount: poIndex + 1,
    currentPoIndex: poIndex + 1,
    totalPoCount: poNumbers.length,
  });
  await navigateToPackingManifestWithRetry({
    activeRun,
    config,
    log,
    page,
    packingManifestUrl,
    scope: "reset-after-failed-po",
  });
  return true;
}

export async function navigateToInforHomeWithRetry(options = {}) {
  const {
    config = {},
    homeUrl,
    log = () => {},
    maxAttempts = PACKING_MANIFEST_BOOTSTRAP_MAX_ATTEMPTS,
    page,
    scope = "open-home",
    sleep = delay,
  } = options;
  const attemptLimit = Math.max(1, Math.min(3, Number(maxAttempts) || PACKING_MANIFEST_BOOTSTRAP_MAX_ATTEMPTS));
  const configuredAttemptTimeoutMs = Number(config.packingManifestBootstrapNavigationAttemptTimeoutMs);
  const defaultAttemptTimeoutMs = Math.min(
    Number(config.navigationTimeoutMs) || 30000,
    PACKING_MANIFEST_BOOTSTRAP_NAVIGATION_WAIT_MS,
  );
  const timeoutMs = Number.isFinite(configuredAttemptTimeoutMs)
    ? Math.max(2500, Math.min(15000, configuredAttemptTimeoutMs))
    : defaultAttemptTimeoutMs;
  let lastError = null;

  for (let attempt = 1; attempt <= attemptLimit; attempt += 1) {
    try {
      await page.goto(homeUrl, {
        waitUntil: "domcontentloaded",
        timeout: timeoutMs,
      });
      return {
        attempts: attempt,
        recoveredAfterTimeout: false,
        url: page.url(),
      };
    } catch (error) {
      lastError = error;
      const currentUrl = String(page?.url?.() || "");
      if (isCommittedInforNexusNavigation(currentUrl, homeUrl)) {
        log("Packing List Infor home navigation timed out after the route committed; continuing.", {
          attempt,
          runId: options.activeRun?.runId || "",
          scope,
          timeoutMs,
          url: currentUrl,
        });
        return {
          attempts: attempt,
          recoveredAfterTimeout: true,
          url: currentUrl,
        };
      }
      if (page?.isClosed?.()) {
        throw error;
      }
      if (attempt >= attemptLimit) {
        break;
      }
      log("Packing List Infor home navigation failed; retrying with a short delay.", {
        attempt,
        maxAttempts: attemptLimit,
        message: error instanceof Error ? error.message : String(error || ""),
        runId: options.activeRun?.runId || "",
        scope,
        timeoutMs,
        url: currentUrl,
      });
      await sleep(Math.min(1000, PACKING_MANIFEST_BOOTSTRAP_RETRY_DELAY_MS * attempt));
    }
  }

  const terminalError = lastError instanceof Error
    ? lastError
    : new Error(String(lastError || "Infor Nexus home navigation failed."));
  terminalError.retryable = true;
  terminalError.checkpointStatus = "interrupted";
  terminalError.stage = "open-home";
  throw terminalError;
}

function isCommittedInforNexusNavigation(currentUrl, targetUrl) {
  try {
    const current = new URL(String(currentUrl || ""));
    const target = new URL(String(targetUrl || ""));
    return current.origin === target.origin
      && /^https?:$/i.test(current.protocol)
      && current.pathname !== "/";
  } catch {
    return false;
  }
}

export async function navigateToPackingManifestWithRetry(options) {
  const {
    config = {},
    log = () => {},
    maxAttempts = 2,
    page,
    packingManifestUrl,
    scope = "packing-manifest",
    sleep = delay,
  } = options;
  const attemptLimit = Math.max(1, Math.min(3, Number(maxAttempts) || 2));
  const configuredAttemptTimeoutMs = Number(config.packingManifestNavigationAttemptTimeoutMs);
  const timeoutMs = Number.isFinite(configuredAttemptTimeoutMs)
    ? Math.max(2500, Math.min(10000, configuredAttemptTimeoutMs))
    : 6000;
  let lastError = null;

  for (let attempt = 1; attempt <= attemptLimit; attempt += 1) {
    try {
      await page.goto(packingManifestUrl, {
        waitUntil: "domcontentloaded",
        timeout: timeoutMs,
      });
      await waitForPageSettled(page, config);
      if (await isBrowserLoginPage(page)) {
        throw new Error("Infor Nexus login session expired while opening PackingManifestView.jsp.");
      }
      return {
        attempts: attempt,
        recoveredAfterTimeout: false,
        url: page.url(),
      };
    } catch (error) {
      lastError = error;
      const message = error instanceof Error ? error.message : String(error || "");
      if (page?.isClosed?.()) {
        throw error;
      }

      const sameTargetNavigationInterrupted = isSameTargetNavigationInterruptedError(
        message,
        packingManifestUrl,
      );
      if (sameTargetNavigationInterrupted) {
        // Infor Nexus can issue its own redirect to PackingManifestView.jsp while
        // Playwright is still awaiting the explicit goto. Let that navigation
        // commit instead of starting another goto that interrupts it again.
        if (typeof page.waitForURL === "function") {
          await page.waitForURL(
            (url) => isSameNavigationTarget(url.toString(), packingManifestUrl),
            {
              timeout: Math.min(timeoutMs, extendPackingListWait(3000)),
              waitUntil: "commit",
            },
          ).catch(() => null);
        }
        await waitForPageSettled(page, config);
      }

      // Infor Nexus sometimes keeps loading secondary resources after the
      // document and PO filter are already usable. A Playwright navigation
      // timeout in that state is not a business failure.
      if (isPackingManifestViewUrl(page.url()) && !(await isBrowserLoginPage(page))) {
        const filterReady = await hasReadyPackingManifestPoInput(page).catch(() => false);
        if (filterReady || sameTargetNavigationInterrupted) {
          log("Packing List query-page navigation committed after a transient navigation error; continuing.", {
            attempt,
            filterReady,
            interruptedBySameTarget: sameTargetNavigationInterrupted,
            message,
            runId: options.activeRun?.runId || "",
            scope,
            url: page.url(),
          });
          return {
            attempts: attempt,
            recoveredAfterNavigationInterruption: sameTargetNavigationInterrupted,
            recoveredAfterTimeout: /timeout/i.test(message),
            url: page.url(),
          };
        }
      }

      if (isPackingManifestSessionExpiredError(message)) {
        throw error;
      }
      if (attempt >= attemptLimit) {
        break;
      }
      log("Packing List query-page navigation failed; retrying.", {
        attempt,
        maxAttempts: attemptLimit,
        message,
        runId: options.activeRun?.runId || "",
        scope,
        url: page.url(),
      });
      await sleep(Math.min(900, 250 * attempt));
    }
  }

  throw lastError || new Error("PackingManifestView.jsp navigation failed.");
}

async function openPackingManifestSearchPage(page, packingManifestUrl, config, poNumber = "") {
  await showPackingListAutomationBadge(page, "正在确认箱单查询页", {
    phase: "open-packing-manifest",
  });
  if (isPackingManifestViewUrl(page.url()) && !(await isBrowserLoginPage(page))) {
    if (poNumber) {
      await clearMismatchedPackingManifestPoFilterChip(page, poNumber);
    }
    if (await hasReadyPackingManifestPoInput(page)) {
      await showPackingListAutomationBadge(page, "箱单查询页已就绪", {
        phase: "packing-manifest-ready",
      });
      return;
    }
    if (await openPackingManifestFilterPanel(page)) {
      await page.waitForTimeout(extendPackingListWait(120)).catch(() => {});
      if (await hasReadyPackingManifestPoInput(page)) {
        await showPackingListAutomationBadge(page, "箱单查询页已就绪", {
          phase: "packing-manifest-ready",
        });
        return;
      }
    }
    await showPackingListAutomationBadge(page, "箱单筛选面板未就绪，快速重新进入查询页", {
      phase: "open-packing-manifest",
    });
    await navigateToPackingManifestWithRetry({
      config,
      page,
      packingManifestUrl,
      scope: "filter-panel-not-ready",
    });
    return;
  }

  await navigateToPackingManifestWithRetry({
    config,
    page,
    packingManifestUrl,
    scope: "po-search-page",
  });
  await showPackingListAutomationBadge(page, "箱单查询页已就绪", {
    phase: "packing-manifest-ready",
  });
  if (await isBrowserLoginPage(page)) {
    throw new Error("Infor Nexus 登录会话已失效：返回箱单查询页时进入登录页。");
  }
}

async function ensurePackingManifestSearchReady(page, packingManifestUrl, config) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await openPackingManifestSearchPage(page, packingManifestUrl, config);
    if (await hasReadyPackingManifestPoInput(page)) {
      return true;
    }
    await openPackingManifestFilterPanel(page);
    await page.waitForTimeout(extendPackingListWait(150)).catch(() => {});
    if (await hasReadyPackingManifestPoInput(page)) {
      return true;
    }
    if (isPackingManifestViewUrl(page.url()) && !(await isBrowserLoginPage(page))) {
      continue;
    }
    await navigateToPackingManifestWithRetry({
      config,
      page,
      packingManifestUrl,
      scope: "po-search-ready-retry",
    });
  }
  await resolvePackingManifestPoInput(page, config);
  return true;
}

async function warmUpPackingManifestSearchReady(options) {
  const {
    activeRun,
    config,
    log = () => {},
    packingManifestUrl,
    page,
    scope = "main",
  } = options;
  try {
    await ensurePackingManifestSearchReady(page, packingManifestUrl, config);
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error || "");
    log("Packing List search warm-up did not find the PO filter; continuing with per-PO retry.", {
      runId: activeRun?.runId || "",
      scope,
      url: page && !page.isClosed?.() ? page.url() : "",
      message,
    });
    if (page && !page.isClosed?.()) {
      await showPackingListAutomationBadge(page, "Packing list query page warm-up skipped; worker will retry per PO", {
        phase: "packing-manifest-warmup-skipped",
      }).catch(() => {});
    }
    return false;
  }
}

async function hasReadyPackingManifestPoInput(page) {
  for (const root of [page, ...page.frames()]) {
    const input = await locatePackingManifestPoInputInFilterPanel(root).catch(() => null);
    if (input && await isLocatorVisible(input, 150)) {
      return true;
    }
  }
  return false;
}

async function clearMismatchedPackingManifestPoFilterChip(page, poNumber) {
  const expected = String(poNumber || "").trim();
  if (!expected) return false;
  if (await hasPackingManifestPoFilterChip(page, expected).catch(() => false)) {
    return false;
  }

  let cleared = false;
  for (const root of [page, ...page.frames()]) {
    const didClear = await root.evaluate((targetPo) => {
      const normalize = (value) => String(value || "").replace(/\s+/g, " ").trim();
      const visible = (element) => {
        if (!element) return false;
        const rect = element.getBoundingClientRect();
        const style = window.getComputedStyle(element);
        return rect.width > 0
          && rect.height > 0
          && style.visibility !== "hidden"
          && style.display !== "none";
      };
      const chip = Array.from(document.querySelectorAll("button, span, div"))
        .filter(visible)
        .find((element) => {
          const text = normalize(element.textContent);
          return /PO Number\(s\)\s+contains/i.test(text) && !text.includes(targetPo);
        });
      if (!chip) return false;
      const closeIcon = chip.querySelector('use[href*="icon-close"], use[xlink\\:href*="icon-close"], svg.icon-close');
      const closeButton = closeIcon?.closest("button, [role='button'], span, div")
        || Array.from(chip.querySelectorAll("button, [role='button'], span, svg"))
          .reverse()
          .find(visible);
      if (closeButton) {
        closeButton.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window }));
        closeButton.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, view: window }));
        closeButton.click();
        return true;
      }
      chip.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true }));
      return false;
    }, expected).catch(() => false);
    if (didClear) {
      cleared = true;
      await page.waitForTimeout(extendPackingListWait(180)).catch(() => {});
      break;
    }
  }
  return cleared;
}

async function openPackingManifestFilterPanel(page) {
  for (const root of [page, ...page.frames()]) {
    const clicked = await root.evaluate(() => {
      const visible = (element) => {
        if (!element) return false;
        const rect = element.getBoundingClientRect();
        const style = window.getComputedStyle(element);
        return rect.width > 0
          && rect.height > 0
          && style.visibility !== "hidden"
          && style.display !== "none";
      };
      const buttons = Array.from(document.querySelectorAll("button, [role='button']"))
        .filter((element) => visible(element) && !element.disabled);
      const scoreButton = (element) => {
        const text = String(element.textContent || "").replace(/\s+/g, " ").trim();
        const title = String(element.getAttribute("title") || "");
        const aria = String(element.getAttribute("aria-label") || "");
        const dataName = String(element.getAttribute("data-buttonname") || "");
        const html = String(element.innerHTML || "");
        if (/constraintApplyButton/i.test(dataName) || /^Apply$/i.test(text)) return 0;
        if (/^\+\s*Filter$/i.test(text)) return 140;
        if (/^Filter$/i.test(text)) return 120;
        if (/\$filter|filterButton/i.test(dataName)) return 105;
        if (/icon-filter/i.test(html)) return 95;
        if (/^Filter$/i.test(title) || /^Filter$/i.test(aria)) return 90;
        if (/Filter/i.test(`${title} ${aria} ${dataName}`)) return 60;
        return 0;
      };
      const candidate = buttons
        .map((element) => ({ element, score: scoreButton(element) }))
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score)[0]?.element;
      if (!candidate) return false;
      candidate.scrollIntoView({ block: "center", inline: "center" });
      candidate.click();
      return true;
    }).catch(() => false);
    if (clicked) {
      return true;
    }
  }
  return false;
}

async function resolvePackingManifestResultLink(page, poNumber, config) {
  const deadline = Date.now() + PACKING_MANIFEST_RESULT_WAIT_MS;
  while (Date.now() < deadline) {
    const roots = [page, ...page.frames()];
    for (const root of roots) {
      const domLink = await findPackingManifestDocumentLink(root);
      if (domLink) {
        return domLink;
      }
      const candidates = [
        root.locator('td.preserveLineBreaks.first-cell-content a:not(.folderIconHoverLink)[href*="PageResolver.jsp"][href*="pageResolverType=OrdersViewDocumentResolver"][href*="docType=PackingManifest"]').filter({ hasText: /^\s*\d+\s*$/ }).first(),
        root.locator('a:not(.folderIconHoverLink)[href*="PageResolver.jsp"][href*="pageResolverType=OrdersViewDocumentResolver"][href*="docType=PackingManifest"]').filter({ hasText: /^\s*\d+\s*$/ }).first(),
        root.locator('a:not(.folderIconHoverLink)[href*="PageResolver.jsp"][href*="pageResolverType=OrdersViewDocumentResolver"][href*="docType=PackingManifest"]').first(),
        root.locator('td.first-cell-content a[href*="docType=PackingManifest"]').first(),
        root.locator('a[href*="PageResolver.jsp"][href*="docType=PackingManifest"]').first(),
        root.locator('a[href*="docType=PackingManifest"]').first(),
        root.locator('a[href*="PackingManifest"]').first(),
      ];
      for (const candidate of candidates) {
        if (await isLocatorVisible(candidate, 500)) {
          return candidate;
        }
      }
    }
    await page.waitForTimeout(extendPackingListWait(200)).catch(() => {});
  }
  return null;
}

async function resolvePackingManifestResultLinkInfo(page, poNumber, config) {
  const deadline = Date.now() + PACKING_MANIFEST_RESULT_WAIT_MS;
  while (Date.now() < deadline) {
    for (const root of [page, ...page.frames()]) {
      const linkInfo = await readPackingManifestLinkFromActiveDom(root, poNumber).catch(() => null);
      if (linkInfo?.href) {
        return linkInfo;
      }
    }
    await page.waitForTimeout(extendPackingListWait(200)).catch(() => {});
  }
  return null;
}

async function waitForPreferredPackingManifestDomLinkInfo(
  page,
  poNumber = "",
  timeoutMs = extendPackingListWait(1500),
  expectedCandidateCount = 0,
) {
  const deadline = Date.now() + Math.max(200, Number(timeoutMs) || 1500);
  const requiredCount = Math.max(0, Number(expectedCandidateCount) || 0);
  let stableSignature = "";
  let stableSince = 0;
  while (Date.now() < deadline) {
    if (page.isClosed()) {
      return null;
    }
    for (const root of [page, ...page.frames()]) {
      const outcome = await readPackingManifestSearchOutcome(root, poNumber).catch(() => null);
      const linkInfo = outcome?.linkInfo;
      const candidateCount = Math.max(0, Number(outcome?.matchingCandidateCount) || 0);
      if (!linkInfo?.href || (requiredCount > 1 && candidateCount < requiredCount)) {
        continue;
      }
      const signature = [
        linkInfo.href,
        linkInfo.status || "",
        candidateCount,
        outcome?.pendingCandidateCount || 0,
      ].join("|");
      if (signature !== stableSignature) {
        stableSignature = signature;
        stableSince = Date.now();
        continue;
      }
      if (Date.now() - stableSince >= 120) {
        return linkInfo;
      }
    }
    await page.waitForTimeout(extendPackingListWait(60)).catch(() => {});
  }
  return null;
}

async function openFirstPackingManifestSearchResult(page, responseLinkInfo, config, poNumber = "") {
  if (page.isClosed()) {
    return null;
  }

  const responseLink = responseLinkInfo?.href || responseLinkInfo?.rawHref
    ? {
        ...responseLinkInfo,
        href: new URL(responseLinkInfo.href || responseLinkInfo.rawHref, page.url()).toString(),
        source: responseLinkInfo.source || "flex-view-response",
      }
    : null;
  if (responseLink?.href) {
    const responseCandidateCount = Math.max(1, Number(responseLink.responseCandidateCount) || 1);
    const requiresDomConfirmation = Boolean(responseLink.requiresDomConfirmation)
      || responseCandidateCount > 1;
    if (requiresDomConfirmation) {
      const preferredDomLink = await waitForPreferredPackingManifestDomLinkInfo(
        page,
        poNumber,
        Math.min(Number(config.navigationTimeoutMs) || 30000, extendPackingListWait(1800)),
        responseCandidateCount,
      ).catch(() => null);
      return {
        page,
        linkInfo: preferredDomLink?.href ? preferredDomLink : null,
        reason: preferredDomLink?.href ? "" : "multiple-results-dom-confirmation-failed",
      };
    }
    if (/^(Pending|Active)$/i.test(String(responseLink.status || ""))) {
      return {
        page,
        linkInfo: responseLink,
      };
    }
    const preferredDomLink = await waitForPreferredPackingManifestDomLinkInfo(
      page,
      poNumber,
      700,
      1,
    ).catch(() => null);
    return {
      page,
      linkInfo: preferredDomLink?.href ? preferredDomLink : responseLink,
    };
  }

  if (await hasNoPackingManifestResults(page, poNumber).catch(() => false)) {
    return {
      page,
      linkInfo: null,
      notFound: true,
      reason: "no-results",
    };
  }

  const linkInfo = await waitForAndNavigatePackingManifestResultInPage(page, config, poNumber);
  if (linkInfo?.notFound) {
    return {
      page,
      linkInfo: null,
      notFound: true,
      reason: linkInfo.reason || "no-results",
    };
  }
  if (linkInfo?.pageClosed) {
    return {
      page,
      linkInfo: null,
      pageClosed: true,
      reason: linkInfo.reason || "page-closed",
    };
  }
  if (!linkInfo?.href) {
    return null;
  }
  return {
    page,
    linkInfo,
  };
}

async function waitForAndNavigatePackingManifestResultInPage(page, config, poNumber = "") {
  const timeout = Math.min(Number(config.navigationTimeoutMs) || 30000, PACKING_MANIFEST_RESULT_WAIT_MS);
  const deadline = Date.now() + timeout;
  let linkInfo = null;

  while (Date.now() < deadline) {
    if (page.isClosed()) {
      return {
        pageClosed: true,
        reason: "page-closed-during-result-wait",
      };
    }

    for (const root of [page, ...page.frames()]) {
      const outcome = await readPackingManifestSearchOutcome(root, poNumber).catch(() => null);
      if (outcome?.notFound) {
        return outcome;
      }
      if (outcome?.linkInfo?.href) {
        linkInfo = outcome.linkInfo;
        break;
      }
    }

    if (linkInfo?.href) {
      break;
    }

    await page.waitForTimeout(extendPackingListWait(150)).catch(() => {});
  }

  if (linkInfo?.notFound) {
    return linkInfo;
  }
  if (linkInfo?.pageClosed) {
    return linkInfo;
  }
  if (!linkInfo?.href) {
    return null;
  }

  const detailUrl = new URL(linkInfo.href, page.url()).toString();
  return {
    ...linkInfo,
    href: detailUrl,
  };
}

async function clickExactPackingManifestResultAnchor(page, linkInfo, config) {
  const rawHref = String(linkInfo?.rawHref || linkInfo?.href || "");
  const linkText = String(linkInfo?.text || "").replace(/\s+/g, " ").trim();
  const hrefFolderId = rawHref.match(/folderId=(\d{6,})/i)?.[1] || linkText;
  const exactAnchorSelector = [
    "#active",
    "td.preserveLineBreaks.first-cell-content",
    "a[href*=\"PageResolver.jsp\"]",
    "[href*=\"pageResolverType=OrdersViewDocumentResolver\"]",
    "[href*=\"docType=PackingManifest\"]",
    ":not(.folderIconHoverLink)",
  ].join(" ");

  for (const root of [page, ...page.frames()]) {
    const anchors = root.locator(exactAnchorSelector);
    const count = await anchors.count().catch(() => 0);
    for (let index = 0; index < count; index += 1) {
      const anchor = anchors.nth(index);
      const text = await anchor.innerText({
        timeout: extendPackingListWait(300),
      }).catch(() => "");
      const normalizedText = String(text || "").replace(/\s+/g, " ").trim();
      if (hrefFolderId && normalizedText && normalizedText !== hrefFolderId) {
        continue;
      }
      await anchor.click({
        timeout: Math.min(Number(config.navigationTimeoutMs) || 30000, extendPackingListWait(3000)),
      });
      return true;
    }
  }
  return false;
}

async function extractPackingManifestResultLinkInfoFromResponse(response, baseUrl, poNumber = "") {
  const outcome = await extractPackingManifestSearchOutcomeFromResponse(response, baseUrl, poNumber);
  return outcome?.linkInfo || null;
}

export async function extractPackingManifestSearchOutcomeFromResponse(response, baseUrl, poNumber = "") {
  if (!response) return null;
  const variants = await readResponseTextVariants(response);
  const expectedPo = String(poNumber || "").trim();
  for (const text of variants) {
    const linkInfo = extractPackingManifestResultLinkInfoFromText(text, baseUrl, expectedPo);
    if (linkInfo?.href) {
      return {
        linkInfo: {
          ...linkInfo,
          source: "flex-view-response",
          flexViewResponseUrl: response.url?.() || "",
        },
        resultFreshnessSource: "flex-view-response",
      };
    }
  }
  const noResults = variants.some((text) => /\bNo\s+Results\b/i.test(htmlDecode(String(text || ""))));
  if (noResults) {
    return {
      notFound: true,
      poNumber: expectedPo,
      reason: "no-results-flex-view-response",
      resultFreshnessSource: "flex-view-response",
      source: "no-results-flex-view-response",
    };
  }
  return null;
}

async function readResponseTextVariants(response) {
  const variants = [];
  const push = (value) => {
    const text = String(value || "");
    if (text && !variants.includes(text)) {
      variants.push(text);
    }
  };

  const bodyResult = await waitForAsyncResult(
    () => response.body(),
    PACKING_MANIFEST_RESPONSE_BODY_WAIT_MS,
  );
  if (bodyResult.timedOut) {
    return variants;
  }
  if (bodyResult.error) {
    throw bodyResult.error;
  }
  const buffer = Buffer.from(bodyResult.value || []);
  push(buffer.toString("utf8"));
  for (const inflate of [inflateSync, unzipSync]) {
    try {
      push(inflate(buffer).toString("utf8"));
    } catch {
      // FlexView usually arrives as text, but some deployments wrap the RPC body.
    }
  }
  return variants;
}

function extractPackingManifestResultLinkInfoFromText(text, baseUrl, poNumber = "") {
  const variants = [
    String(text || ""),
    htmlDecode(String(text || "")),
    safeDecodeURIComponent(String(text || "")),
    htmlDecode(safeDecodeURIComponent(String(text || ""))),
  ].filter(Boolean);

  for (const variant of variants) {
    const hrefs = findPackingManifestPageResolverHrefs(variant);
    const selection = selectPreferredPackingManifestResponseCandidate(variant, hrefs, poNumber);
    if (selection.candidate) {
      return buildPackingManifestLinkInfoFromHref(selection.candidate, baseUrl, "response-href", {
        status: selection.status,
        preferredStatus: /^Pending$/i.test(selection.status) ? "Pending" : "",
        responseCandidateCount: selection.candidateCount,
        requiresDomConfirmation: selection.candidateCount > 1,
      });
    }
  }

  for (const variant of variants) {
    const folderIds = findPackingManifestFolderIds(variant);
    const selection = selectPreferredPackingManifestResponseCandidate(variant, folderIds, poNumber);
    if (selection.candidate) {
      const href = `PageResolver.jsp?pageResolverType=OrdersViewDocumentResolver&folderId=${selection.candidate}&docType=PackingManifest`;
      return buildPackingManifestLinkInfoFromHref(href, baseUrl, "response-folder-id", {
        status: selection.status,
        preferredStatus: /^Pending$/i.test(selection.status) ? "Pending" : "",
        responseCandidateCount: selection.candidateCount,
        requiresDomConfirmation: selection.candidateCount > 1,
      });
    }
  }
  return null;
}

export function choosePreferredPackingManifestResponseCandidate(text, candidates, poNumber = "") {
  return selectPreferredPackingManifestResponseCandidate(text, candidates, poNumber).candidate;
}

function selectPreferredPackingManifestResponseCandidate(text, candidates, poNumber = "") {
  const records = buildPackingManifestResponseCandidateRecords(text, candidates);
  const expectedPo = String(poNumber || "").trim();
  const matchingCandidates = expectedPo
    ? records.filter((record) => packingManifestCandidateMatchesPo(record.context, expectedPo))
    : records;
  const pendingCandidate = matchingCandidates.find((record) => /^Pending$/i.test(record.status));
  if (pendingCandidate) {
    return {
      candidate: pendingCandidate.candidate,
      candidateCount: matchingCandidates.length,
      status: "Pending",
    };
  }
  if (matchingCandidates.length === 1) {
    return {
      candidate: matchingCandidates[0].candidate,
      candidateCount: 1,
      status: matchingCandidates[0].status,
    };
  }
  return {
    candidate: "",
    candidateCount: matchingCandidates.length,
    status: "",
  };
}

function findPackingManifestPageResolverHref(text) {
  return findPackingManifestPageResolverHrefs(text)[0] || "";
}

function findPackingManifestPageResolverHrefs(text) {
  const patterns = [
    /href\s*=\s*\\?["']([^"']*PageResolver\.jsp[^"']*OrdersViewDocumentResolver[^"']*docType=PackingManifest[^"']*)\\?["']/gi,
    /\\?["']([^"']*PageResolver\.jsp[^"']*OrdersViewDocumentResolver[^"']*docType=PackingManifest[^"']*)\\?["']/gi,
    /\b(PageResolver\.jsp\?[^"'<>\\\s]*OrdersViewDocumentResolver[^"'<>\\\s]*docType=PackingManifest[^"'<>\\\s]*)/gi,
    /\b(\/en\/trade\/PageResolver\.jsp\?[^"'<>\\\s]*OrdersViewDocumentResolver[^"'<>\\\s]*docType=PackingManifest[^"'<>\\\s]*)/gi,
  ];
  const hrefs = [];
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    for (const match of String(text || "").matchAll(pattern)) {
      if (match?.[1]) {
        const href = cleanExtractedHref(match[1]);
        if (href && !hrefs.includes(href)) {
          hrefs.push(href);
        }
      }
    }
  }
  return hrefs;
}

function findPackingManifestFolderId(text) {
  return findPackingManifestFolderIds(text)[0] || "";
}

function findPackingManifestFolderIds(text) {
  if (!/docType=PackingManifest|OrdersViewDocumentResolver|PackingManifest/i.test(text)) {
    return [];
  }
  const patterns = [
    /folderId(?:=|%3D|\\?["']?\s*:\s*\\?["']?)(\d{6,})/gi,
    /ManifestFolder\?key=(\d{6,})/gi,
    /Packing\s*List\s*Ref\s*Number[\s\S]{0,500}?(\d{6,})/gi,
  ];
  const folderIds = [];
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    for (const match of String(text || "").matchAll(pattern)) {
      if (match?.[1] && !folderIds.includes(match[1])) {
        folderIds.push(match[1]);
      }
    }
  }
  return folderIds;
}

function buildPackingManifestResponseCandidateRecords(text, candidates) {
  const haystack = String(text || "");
  const lowerHaystack = haystack.toLowerCase();
  const list = Array.from(new Set(Array.from(candidates || []).filter(Boolean)));
  const positioned = list.map((candidate, order) => {
    const value = String(candidate);
    let index = haystack.indexOf(value);
    if (index < 0) {
      const folderId = extractFolderIdFromPackingManifestCandidate(value);
      index = folderId ? haystack.indexOf(folderId) : -1;
    }
    return {
      candidate,
      index,
      order,
    };
  }).filter((record) => record.index >= 0)
    .sort((left, right) => (left.index - right.index) || (left.order - right.order));

  return positioned.map((record, index) => {
    const nextIndex = positioned[index + 1]?.index ?? haystack.length;
    const rowStart = lowerHaystack.lastIndexOf("<tr", record.index);
    const rowEndStart = lowerHaystack.indexOf("</tr", record.index);
    const rowEnd = rowEndStart >= 0 ? lowerHaystack.indexOf(">", rowEndStart) + 1 : -1;
    const hasEnclosingRow = rowStart >= 0
      && rowEnd > record.index
      && (index === 0 || rowStart >= positioned[index - 1].index);
    const context = hasEnclosingRow
      ? haystack.slice(rowStart, rowEnd)
      : haystack.slice(record.index, Math.min(nextIndex, record.index + 1200));
    const statuses = Array.from(context.matchAll(/\b(Pending|Active)\b/gi))
      .map((match) => /^Pending$/i.test(match[1]) ? "Pending" : "Active");
    const uniqueStatuses = Array.from(new Set(statuses));
    return {
      ...record,
      context,
      status: uniqueStatuses.length === 1 ? uniqueStatuses[0] : "",
    };
  });
}

function packingManifestCandidateMatchesPo(text, poNumber = "") {
  const expectedPo = String(poNumber || "").trim();
  if (!expectedPo) return true;
  const exactPoPattern = new RegExp(`(^|[^0-9A-Za-z])${escapeRegExp(expectedPo)}(?=$|[^0-9A-Za-z])`);
  return exactPoPattern.test(String(text || ""));
}

function extractFolderIdFromPackingManifestCandidate(candidate) {
  const value = cleanExtractedHref(candidate);
  try {
    return new URL(value, "https://network.infornexus.com/en/trade/PackingManifestView.jsp").searchParams.get("folderId") || "";
  } catch {
    const match = value.match(/(?:folderId=|ManifestFolder\?key=)(\d{6,})/i);
    return match?.[1] || "";
  }
}

function buildPackingManifestLinkInfoFromHref(href, baseUrl, source, metadata = {}) {
  const rawHref = cleanExtractedHref(href);
  const absoluteHref = new URL(rawHref, baseUrl || "https://network.infornexus.com/en/trade/PackingManifestView.jsp").toString();
  const folderId = new URL(absoluteHref).searchParams.get("folderId") || "";
  return {
    href: absoluteHref,
    rawHref,
    text: folderId,
    className: "",
    source,
    ...metadata,
  };
}

function cleanExtractedHref(value) {
  return htmlDecode(String(value || ""))
    .replace(/\\u0026/g, "&")
    .replace(/\\\//g, "/")
    .replace(/\\"/g, "\"")
    .replace(/\\'/g, "'")
    .trim()
    .replace(/\\+$/g, "")
    .replace(/["']+$/g, "")
    .trim();
}

function safeDecodeURIComponent(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

async function readPackingManifestLinkFromActiveDom(root, poNumber = "") {
  const outcome = await readPackingManifestSearchOutcome(root, poNumber).catch(() => null);
  return outcome?.linkInfo || null;
}

async function readPackingManifestSearchOutcome(root, poNumber = "") {
  const outcome = await root.evaluate((searchedPoNumber) => {
    const active = document.querySelector("#active") || document;
    const normalizedPo = String(searchedPoNumber || "").trim();
    const normalizeText = (value) => String(value || "").replace(/\s+/g, " ").trim();
    const activeText = normalizeText(active?.innerText);
    const bodyClone = document.body?.cloneNode(true);
    bodyClone?.querySelectorAll?.("#tos-packing-list-auto-download-badge, #tos-packing-list-auto-download-progress")
      ?.forEach((element) => element.remove());
    const bodyText = String((bodyClone || document.body)?.innerText || "").replace(/\s+/g, " ").trim();
    const hasCurrentPoInPage = !normalizedPo
      || activeText.includes(normalizedPo)
      || bodyText.includes(`PO Number(s) contains ${normalizedPo}`)
      || bodyText.includes(`PO Number(s) contains ${normalizedPo} `);
    const isPendingStatus = (value) => /^Pending$/i.test(normalizeText(value));
    const isRecognizedStatus = (value) => /^(Pending|Active)$/i.test(normalizeText(value));
    const isPageResolverAnchor = (anchor) => {
      const href = `${anchor.getAttribute("href") || ""} ${anchor.href || ""}`;
      const linkText = normalizeText(anchor.textContent);
      const className = String(anchor.className || "");
      return !className.includes("folderIconHoverLink")
        && href.includes("PageResolver.jsp")
        && href.includes("OrdersViewDocumentResolver")
        && href.includes("docType=PackingManifest")
        && /^\d+$/.test(linkText);
    };
    const buildPageResolverLinkInfo = (anchor, source, status, rowIndex) => ({
      href: anchor.href || anchor.getAttribute("href") || "",
      rawHref: anchor.getAttribute("href") || "",
      text: normalizeText(anchor.textContent),
      className: String(anchor.className || ""),
      source,
      status: normalizeText(status),
      preferredStatus: isPendingStatus(status) ? "Pending" : "",
      rowIndex,
    });
    const buildFolderLinkInfo = (folderAnchor, source, status, rowIndex) => {
      const match = String(folderAnchor?.getAttribute("href") || folderAnchor?.href || "").match(/ManifestFolder\?key=(\d{6,})/i);
      if (!match?.[1]) {
        return null;
      }
      return {
        href: new URL(`PageResolver.jsp?pageResolverType=OrdersViewDocumentResolver&folderId=${match[1]}&docType=PackingManifest`, window.location.href).toString(),
        rawHref: `PageResolver.jsp?pageResolverType=OrdersViewDocumentResolver&folderId=${match[1]}&docType=PackingManifest`,
        text: match[1],
        className: String(folderAnchor?.className || ""),
        source,
        status: normalizeText(status),
        preferredStatus: isPendingStatus(status) ? "Pending" : "",
        rowIndex,
      };
    };
    const readLinkInfoFromRow = (row, status, rowIndex, sourcePrefix) => {
      const cells = Array.from(row.cells || row.querySelectorAll("td"));
      const firstCell = row.querySelector("td.preserveLineBreaks.first-cell-content") || cells[0] || row;
      const anchors = Array.from(firstCell.querySelectorAll("a[href]"));
      const pageResolverAnchor = anchors.find(isPageResolverAnchor);
      if (pageResolverAnchor) {
        return buildPageResolverLinkInfo(pageResolverAnchor, `${sourcePrefix}-page-resolver-dom-outcome`, status, rowIndex);
      }
      const folderAnchor = anchors.find((anchor) => `${anchor.getAttribute("href") || ""} ${anchor.href || ""}`.includes("ManifestFolder?key="));
      return buildFolderLinkInfo(folderAnchor, `${sourcePrefix}-manifest-folder-dom-outcome`, status, rowIndex);
    };
    const tables = Array.from(active.querySelectorAll(".flexresults table, table"));
    for (const table of tables) {
      const headerElements = Array.from(table.querySelectorAll("thead th"));
      const headers = headerElements.map((header) => normalizeText(
        header.querySelector(".header-text")?.textContent || header.textContent || header.innerText,
      ));
      const statusIndex = headers.findIndex((text) => /^Packing List Status$/i.test(text));
      const poIndex = headers.findIndex((text) => /^PO Number\(s\)$/i.test(text));
      const rows = Array.from(table.querySelectorAll("tbody tr")).filter((row) => !row.classList.contains("noresults"));
      const candidates = [];
      rows.forEach((row, rowIndex) => {
        const rowText = normalizeText(row.textContent || row.innerText);
        const cells = Array.from(row.cells || row.querySelectorAll("td"));
        const indexedStatus = statusIndex >= 0 ? normalizeText(cells[statusIndex]?.textContent) : "";
        const status = isRecognizedStatus(indexedStatus)
          ? indexedStatus
          : normalizeText(cells.find((cell) => isRecognizedStatus(cell.textContent))?.textContent);
        const poCellText = poIndex >= 0 ? normalizeText(cells[poIndex]?.textContent) : rowText;
        const poNumbers = Array.from(new Set(poCellText.match(/[A-Za-z0-9][A-Za-z0-9_-]*/g) || []));
        const rowMatchesPo = !normalizedPo || poNumbers.includes(normalizedPo);
        if (!rowMatchesPo) {
          return;
        }
        const linkInfo = readLinkInfoFromRow(row, status, rowIndex, isPendingStatus(status)
          ? "pending-status-row"
          : "result-row");
        if (linkInfo?.href) {
          candidates.push({
            linkInfo,
            pending: isPendingStatus(status),
            poNumbers,
            rowText,
            status: normalizeText(status),
          });
        }
      });
      if (candidates.length > 0) {
        return {
          rowCandidates: candidates,
        };
      }
    }

    const anchors = Array.from(active.querySelectorAll("a[href]"));
    const pageResolverAnchors = anchors.filter(isPageResolverAnchor);
    if (pageResolverAnchors.length > 1) {
      return {
        pendingApply: true,
        reason: "multiple-results-status-unresolved",
        matchingCandidateCount: pageResolverAnchors.length,
        poNumber: normalizedPo,
      };
    }
    const pageResolverAnchor = pageResolverAnchors[0];
    if (pageResolverAnchor) {
      if (normalizedPo && !activeText.includes(normalizedPo)) {
        return {
          pendingApply: true,
          reason: "result-does-not-match-po",
          text: activeText.slice(0, 300),
          poNumber: normalizedPo,
        };
      }
      return {
        linkInfo: buildPageResolverLinkInfo(pageResolverAnchor, "page-resolver-dom-outcome", "", -1),
        matchingCandidateCount: 1,
      };
    }

    const folderAnchors = anchors.filter((anchor) => {
      const href = `${anchor.getAttribute("href") || ""} ${anchor.href || ""}`;
      return href.includes("ManifestFolder?key=");
    });
    if (folderAnchors.length > 1) {
      return {
        pendingApply: true,
        reason: "multiple-folder-results-status-unresolved",
        matchingCandidateCount: folderAnchors.length,
        poNumber: normalizedPo,
      };
    }
    const folderAnchor = folderAnchors[0];
    const folderLinkInfo = buildFolderLinkInfo(folderAnchor, "manifest-folder-dom-outcome", "", -1);
    if (folderLinkInfo?.href) {
      if (normalizedPo && !activeText.includes(normalizedPo)) {
        return {
          pendingApply: true,
          reason: "folder-result-does-not-match-po",
          text: activeText.slice(0, 300),
          poNumber: normalizedPo,
        };
      }
      return {
        linkInfo: folderLinkInfo,
        matchingCandidateCount: 1,
      };
    }

    const noResultCell = active.querySelector(".flexresults tbody tr.noresults td") || active.querySelector("tr.noresults td");
    const noResultText = String(noResultCell?.textContent || "").replace(/\s+/g, " ").trim();
    const hasApplyPrompt = /^Please apply filter criteria$/i.test(noResultText);
    const hasNoResults = /^No Results$/i.test(noResultText);
    if (hasNoResults) {
      if (!hasCurrentPoInPage) {
        return {
          pendingApply: true,
          reason: "no-results-does-not-match-po",
          text: bodyText.slice(0, 300),
          activeText: activeText.slice(0, 300),
          poNumber: normalizedPo,
        };
      }
      return {
        notFound: true,
        reason: "no-results-dom",
        text: noResultText,
        source: "no-results-dom",
        poNumber: normalizedPo,
      };
    }

    return {
      pendingApply: hasApplyPrompt,
      text: noResultText,
      poNumber: normalizedPo,
    };
  }, poNumber);

  if (!Array.isArray(outcome?.rowCandidates)) {
    return outcome;
  }
  const preferred = choosePreferredPackingManifestRowCandidate(outcome.rowCandidates, poNumber);
  const matchingCandidateCount = outcome.rowCandidates.length;
  const pendingCandidateCount = outcome.rowCandidates.filter((candidate) => /^Pending$/i.test(candidate.status)).length;
  const recognizedStatusCount = outcome.rowCandidates.filter((candidate) => /^(Pending|Active)$/i.test(candidate.status)).length;
  if (!preferred?.linkInfo?.href) {
    return {
      pendingApply: true,
      reason: "result-status-not-ready",
      matchingCandidateCount,
      pendingCandidateCount,
      recognizedStatusCount,
      poNumber: String(poNumber || "").trim(),
    };
  }
  return {
    linkInfo: preferred.linkInfo,
    matchingCandidateCount,
    pendingCandidateCount,
    recognizedStatusCount,
    resultStatuses: outcome.rowCandidates.map((candidate) => candidate.status).filter(Boolean),
  };
}

export function choosePreferredPackingManifestRowCandidate(candidates, poNumber = "") {
  const list = Array.from(candidates || []).filter((candidate) => candidate?.linkInfo?.href);
  const expectedPo = String(poNumber || "").trim();
  const matching = expectedPo
    ? list.filter((candidate) => {
        const poNumbers = Array.isArray(candidate.poNumbers) ? candidate.poNumbers.map(String) : [];
        if (poNumbers.length > 0) {
          return poNumbers.includes(expectedPo);
        }
        const exactPoPattern = new RegExp(`(^|[^0-9A-Za-z])${escapeRegExp(expectedPo)}(?=$|[^0-9A-Za-z])`);
        return exactPoPattern.test(String(candidate.rowText || ""));
      })
    : list;
  const pending = matching.find((candidate) => /^Pending$/i.test(String(candidate.status || "").trim()));
  if (pending) {
    return pending;
  }
  if (matching.length > 1 && matching.some((candidate) => !/^(Pending|Active)$/i.test(String(candidate.status || "").trim()))) {
    return null;
  }
  return matching[0] || null;
}

function isPackingManifestFilterStillPending(fillResult) {
  if (!fillResult) return true;
  if (fillResult.searchOutcome?.pendingApply) return true;
  if (fillResult.searchOutcome?.notFound) return false;
  if (fillResult.searchOutcome?.linkInfo?.href) return false;
  if (fillResult.responseLinkInfo?.href) return false;
  return !fillResult.filterApplied;
}

async function findPackingManifestDocumentLink(root) {
  const links = root.locator("#active td.preserveLineBreaks.first-cell-content a[href]");
  const index = await links.evaluateAll((anchors) => anchors.findIndex((anchor) => {
    const href = `${anchor.getAttribute("href") || ""} ${anchor.href || ""}`;
    const text = String(anchor.textContent || "").replace(/\s+/g, " ").trim();
    const className = String(anchor.className || "");
    return !className.includes("folderIconHoverLink")
      && href.includes("PageResolver.jsp")
      && href.includes("OrdersViewDocumentResolver")
      && href.includes("docType=PackingManifest")
      && /^\d+$/.test(text);
  })).catch(() => -1);
  return index >= 0 ? links.nth(index) : null;
}

async function hasNoPackingManifestResults(page, poNumber) {
  for (const root of [page, ...page.frames()]) {
    const outcome = await readPackingManifestSearchOutcome(root, poNumber).catch(() => null);
    if (outcome?.notFound) {
      return true;
    }
  }
  return false;
}

async function collectPackingManifestResultLinkDiagnostics(page) {
  const diagnostics = [];
  for (const root of [page, ...page.frames()]) {
    const frameUrl = typeof root.url === "function" ? root.url() : page.url();
    const locatorLinks = await root.locator("a[href]").evaluateAll((anchors) => anchors
      .map((anchor) => ({
        text: String(anchor.textContent || "").replace(/\s+/g, " ").trim(),
        href: anchor.getAttribute("href") || "",
        absoluteHref: anchor.href || "",
        className: anchor.className || "",
      }))
      .filter((item) => /PageResolver|PackingManifest|ManifestFolder/i.test(`${item.href} ${item.absoluteHref} ${item.text}`))
      .slice(0, 20)).catch(() => []);
    const links = await root.locator("body").first().evaluate(() => Array
      .from(document.querySelectorAll("a[href]"))
      .map((anchor) => ({
        text: String(anchor.textContent || "").replace(/\s+/g, " ").trim(),
        href: anchor.getAttribute("href") || "",
        absoluteHref: anchor.href || "",
        className: anchor.className || "",
      }))
      .filter((item) => /PageResolver|PackingManifest|ManifestFolder/i.test(`${item.href} ${item.absoluteHref} ${item.text}`))
      .slice(0, 20)).catch(() => []);
    diagnostics.push(...locatorLinks.map((item) => ({ frameUrl, source: "locator", ...item })));
    diagnostics.push(...links.map((item) => ({ frameUrl, source: "querySelector", ...item })));
  }
  return diagnostics.slice(0, 30);
}

async function writePackingManifestDebugSnapshot(options) {
  const {
    no,
    page,
    poNumber,
    reason,
    runId,
  } = options;
  const debugDirectory = resolvePackingManifestDebugDirectory(runId);
  await mkdir(debugDirectory, { recursive: true });
  const baseName = sanitizeFileName(`${runId || "run"}-${no || "no"}-${poNumber || "po"}-${reason || "debug"}`) || "packing-list-debug";
  const jsonPath = path.join(debugDirectory, `${baseName}.json`);
  const screenshotPath = path.join(debugDirectory, `${baseName}.png`);
  const snapshot = {
    generatedAt: new Date().toISOString(),
    reason,
    runId,
    no,
    poNumber,
    pageClosed: page.isClosed(),
  };

  if (!page.isClosed()) {
    Object.assign(snapshot, await page.evaluate(() => {
      const active = document.querySelector("#active") || document;
      const bodyText = String(document.body?.innerText || "");
      return {
        url: window.location.href,
        title: document.title,
        readyState: document.readyState,
        bodyText: bodyText.slice(0, 5000),
        activeText: String(active?.innerText || "").slice(0, 5000),
        activeHtml: String(active?.outerHTML || document.documentElement?.outerHTML || "").slice(0, 40000),
        links: Array.from(document.querySelectorAll("a[href]")).map((anchor) => ({
          text: String(anchor.textContent || "").replace(/\s+/g, " ").trim(),
          href: anchor.getAttribute("href") || "",
          absoluteHref: anchor.href || "",
          className: String(anchor.className || ""),
          html: String(anchor.outerHTML || "").slice(0, 500),
        })).filter((item) => /PageResolver|PackingManifest|ManifestFolder|571/i.test(`${item.text} ${item.href} ${item.absoluteHref} ${item.html}`)).slice(0, 80),
        clickables: Array.from(document.querySelectorAll("button, a, [role='button'], .btn, input[type='button'], input[type='submit'], span, div"))
          .map((element) => {
            const rect = element.getBoundingClientRect();
            return {
              tagName: String(element.tagName || ""),
              text: String(element.textContent || element.value || element.getAttribute("aria-label") || element.getAttribute("title") || "").replace(/\s+/g, " ").trim().slice(0, 160),
              className: String(element.className || "").slice(0, 200),
              id: String(element.id || ""),
              role: String(element.getAttribute("role") || ""),
              title: String(element.getAttribute("title") || ""),
              dataButtonName: String(element.getAttribute("data-buttonname") || ""),
              type: String(element.getAttribute("type") || ""),
              visible: rect.width > 0 && rect.height > 0,
              rect: {
                left: Math.round(rect.left),
                top: Math.round(rect.top),
                right: Math.round(rect.right),
                bottom: Math.round(rect.bottom),
                width: Math.round(rect.width),
                height: Math.round(rect.height),
              },
              html: String(element.outerHTML || "").slice(0, 600),
            };
          })
          .filter((item) => /Apply|Cancel|Filter|PO Number/i.test(`${item.text} ${item.className} ${item.id} ${item.title} ${item.dataButtonName} ${item.html}`))
          .slice(0, 120),
        filterCandidates: Array.from(document.querySelectorAll(".popover, .dropdown, .modal, .dialog, .filter, .constraint, [role='dialog'], div"))
          .map((element) => {
            const rect = element.getBoundingClientRect();
            return {
              tagName: String(element.tagName || ""),
              className: String(element.className || "").slice(0, 200),
              id: String(element.id || ""),
              text: String(element.textContent || "").replace(/\s+/g, " ").trim().slice(0, 500),
              visible: rect.width > 0 && rect.height > 0,
              rect: {
                left: Math.round(rect.left),
                top: Math.round(rect.top),
                right: Math.round(rect.right),
                bottom: Math.round(rect.bottom),
                width: Math.round(rect.width),
                height: Math.round(rect.height),
              },
              html: String(element.outerHTML || "").slice(0, 1200),
            };
          })
          .filter((item) => item.visible && /Filter|PO Number|Apply/i.test(`${item.text} ${item.className} ${item.html}`))
          .slice(0, 80),
      };
    }));
    await page.screenshot({ path: screenshotPath, fullPage: true }).catch(() => {});
    snapshot.screenshotPath = screenshotPath;
  }

  await writeFile(jsonPath, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
  return {
    jsonPath,
    screenshotPath: snapshot.screenshotPath || "",
    linkCount: Array.isArray(snapshot.links) ? snapshot.links.length : 0,
    url: snapshot.url || "",
    pageClosed: snapshot.pageClosed,
  };
}

function resolvePackingManifestDebugDirectory(runId = "") {
  const appDataRoot = process.env.APPDATA
    ? path.join(process.env.APPDATA, "TOS-Automation-Helper", "automation-apps", "shipping-automation-demo")
    : "";
  const roots = [
    process.env.TMS_PLAYWRIGHT_DATA_DIR,
    process.env.TOS_AUTOMATION_APP_DATA_DIR,
    appDataRoot,
    process.cwd(),
  ].map((item) => String(item || "").trim()).filter(Boolean);
  const root = roots[0] || process.cwd();
  const runFolder = sanitizeFileName(String(runId || "run")) || "run";
  return path.join(root, "run-artifacts", "packing-list-debug", runFolder);
}

async function openPackingManifestDetail(page, resultLink, config, linkInfo = null) {
  const href = String(linkInfo?.href || await resultLink.getAttribute("href").catch(() => "") || "").trim();
  const linkText = String(linkInfo?.text || "").trim();
  if (href) {
    const beforeUrl = page.url();
    const detailUrl = new URL(href, beforeUrl).toString();
    await forceNavigatePackingManifestDocumentLink(page, resultLink, detailUrl, config);
    await page.waitForLoadState("domcontentloaded", {
      timeout: Math.min(Number(config.navigationTimeoutMs) || 30000, PACKING_MANIFEST_DETAIL_NAVIGATION_WAIT_MS),
    }).catch(() => {});
    await waitForPageSettled(page, config);

    if (await isStillOnPackingManifestResultsPage(page, beforeUrl)) {
      throw new Error(`已找到箱单详情链接 ${linkText || href}，但点击后仍停留在搜索结果页：${detailUrl}`);
    }
    if (await isBrowserLoginPage(page)) {
      throw new Error("Infor Nexus 登录会话已失效：打开箱单详情时返回登录页。");
    }
    return page;
  }

  const popupPromise = page.waitForEvent("popup", {
    timeout: extendPackingListWait(3000),
  }).catch(() => null);
  await Promise.all([
    page.waitForNavigation({
      waitUntil: "domcontentloaded",
      timeout: Math.min(Number(config.navigationTimeoutMs) || 30000, PACKING_MANIFEST_DETAIL_NAVIGATION_WAIT_MS),
    }).catch(() => null),
    clickResultLinkWithFallback(resultLink, config),
  ]);
  const popup = await popupPromise;
  const detailPage = popup || page;
  await detailPage.waitForLoadState("domcontentloaded", {
    timeout: Math.min(Number(config.navigationTimeoutMs) || 30000, PACKING_MANIFEST_DETAIL_NAVIGATION_WAIT_MS),
  }).catch(() => {});
  await waitForPageSettled(detailPage, config);
  if (await isBrowserLoginPage(detailPage)) {
    throw new Error("Infor Nexus 登录会话已失效：打开箱单详情时返回登录页。");
  }
  return detailPage;
}

async function openPackingManifestDetailByUrl(page, linkInfo, config, log = null) {
  const href = String(linkInfo?.href || linkInfo?.rawHref || "").trim();
  if (!href) {
    throw new Error("PackingManifest result link href is empty.");
  }
  const beforeUrl = page.url();
  const detailUrl = new URL(href, beforeUrl).toString();
  const urlChangePromise = page.waitForURL((url) => !isPackingManifestResultsUrl(url.toString()), {
    timeout: extendPackingListWait(2000),
  }).catch(() => null);
  await page.evaluate((url) => {
    window.location.assign(url);
  }, detailUrl).catch(() => null);
  await urlChangePromise;
  if (isPackingManifestResultsUrl(page.url())) {
    try {
      await page.goto(detailUrl, {
        waitUntil: "domcontentloaded",
        timeout: Math.min(Number(config.navigationTimeoutMs) || 30000, PACKING_MANIFEST_DETAIL_NAVIGATION_WAIT_MS),
      });
    } catch (error) {
      const currentUrl = page.isClosed?.() ? "" : page.url();
      if (!isCommittedPackingManifestDetailUrl(currentUrl, detailUrl)) {
        throw error;
      }
      log?.("Packing List detail navigation timed out after the target URL committed; continuing on the loaded detail page.", {
        detailUrl,
        currentUrl,
        message: error instanceof Error ? error.message : String(error || ""),
      });
    }
  }
  await page.waitForLoadState("domcontentloaded", {
    timeout: Math.min(Number(config.navigationTimeoutMs) || 30000, PACKING_MANIFEST_DETAIL_NAVIGATION_WAIT_MS),
  }).catch(() => {});
  await waitForPageSettled(page, config);
  if (await isStillOnPackingManifestResultsPage(page, beforeUrl)) {
    throw new Error(`PackingManifest detail link stayed on results page: ${linkInfo?.text || href} -> ${detailUrl}`);
  }
  if (await isBrowserLoginPage(page)) {
    throw new Error("Infor Nexus login session expired while opening PackingManifest detail.");
  }
  return page;
}

async function forceNavigatePackingManifestDocumentLink(page, resultLink, detailUrl, config) {
  const quickTimeout = extendPackingListWait(2000);
  await resultLink.scrollIntoViewIfNeeded({
    timeout: extendPackingListWait(1000),
  }).catch(() => {});

  const urlChangePromise = page.waitForURL((url) => !isPackingManifestResultsUrl(url.toString()), {
    timeout: quickTimeout,
  }).catch(() => null);

  const openedUrl = await resultLink.evaluate((element, fallbackUrl) => {
    const anchor = element.closest('a[href*="PageResolver.jsp"][href*="docType=PackingManifest"]') || element;
    const url = anchor.href || anchor.getAttribute("href") || fallbackUrl;
    if (anchor instanceof HTMLAnchorElement) {
      anchor.target = "_self";
    }
    try {
      window.top.location.assign(url);
    } catch {
      window.location.assign(url);
    }
    return url;
  }, detailUrl).catch(async () => {
    await page.evaluate((url) => {
      window.location.assign(url);
    }, detailUrl).catch(() => null);
    return detailUrl;
  });

  await urlChangePromise;
  if (!isPackingManifestResultsUrl(page.url())) {
    return openedUrl || detailUrl;
  }

  await page.goto(openedUrl || detailUrl, {
    waitUntil: "domcontentloaded",
    timeout: Math.min(Number(config.navigationTimeoutMs) || 30000, PACKING_MANIFEST_DETAIL_NAVIGATION_WAIT_MS),
  });
  await page.waitForURL((url) => !isPackingManifestResultsUrl(url.toString()), {
    timeout: quickTimeout,
  }).catch(() => null);
  return openedUrl || detailUrl;
}

async function clickPackingManifestDocumentLink(page, resultLink, href, linkText, config) {
  const timeout = Math.min(config.navigationTimeoutMs, extendPackingListWait(8000));
  await resultLink.scrollIntoViewIfNeeded({
    timeout: extendPackingListWait(3000),
  }).catch(() => {});

  try {
    await resultLink.click({ timeout });
    return "locator-click";
  } catch {
    // Some Infor Nexus grid links are visible, but pointer clicks may only select
    // the row. Invoke the anchor itself before falling back to a page-level lookup.
  }

  try {
    await resultLink.evaluate((element) => {
      if (element instanceof HTMLAnchorElement) {
        element.target = "_self";
      }
      element.scrollIntoView({ block: "center", inline: "center" });
      element.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, cancelable: true, view: window }));
      element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window }));
      element.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, view: window }));
      element.click();
    });
    return "locator-dom-click";
  } catch {
    // Final fallback below locates the exact PageResolver anchor again in the page.
  }

  if (!href) {
    throw new Error("PackingManifest result was found, but its detail href is empty.");
  }

  const clicked = await page.evaluate(({ href: targetHref, text }) => {
    const normalizeHref = (value) => String(value || "").replace(/&amp;/g, "&");
    const wanted = normalizeHref(targetHref);
    const wantedText = String(text || "").trim();
    const anchors = Array.from(document.querySelectorAll("a[href]"));
    const anchor = anchors.find((item) => {
      const attributeHref = item.getAttribute("href") || "";
      const itemHref = normalizeHref(item.href || attributeHref);
      const itemText = String(item.textContent || "").replace(/\s+/g, " ").trim();
      const hrefMatches = itemHref === wanted
        || itemHref.endsWith(wanted)
        || wanted.endsWith(attributeHref);
      const textMatches = !wantedText || itemText === wantedText;
      return hrefMatches && textMatches;
    });
    if (!anchor) return false;
    if (anchor instanceof HTMLAnchorElement) {
      anchor.target = "_self";
    }
    anchor.scrollIntoView({ block: "center", inline: "center" });
    anchor.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, cancelable: true, view: window }));
    anchor.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window }));
    anchor.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, view: window }));
    anchor.click();
    return true;
  }, { href, text: linkText }).catch(() => false);

  if (!clicked) {
    throw new Error(`PackingManifest detail link could not be clicked: ${linkText || href}`);
  }
  return "page-dom-click";
}

async function clickResultLinkWithFallback(resultLink, config) {
  try {
    await resultLink.click({
      timeout: Math.min(config.navigationTimeoutMs, extendPackingListWait(8000)),
    });
    return;
  } catch {
    await resultLink.evaluate((element) => {
      element.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, cancelable: true, view: window }));
      element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window }));
      element.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, view: window }));
      element.click();
    });
  }
}

async function isStillOnPackingManifestResultsPage(page, beforeUrl) {
  const currentUrl = page.url();
  if (!isPackingManifestResultsUrl(currentUrl) && currentUrl !== beforeUrl) {
    return false;
  }
  const hasViewPdfAction = await page
    .locator('a[href="javascript:loadPDF();"], a[href*="loadPDF"]')
    .first()
    .count()
    .catch(() => 0);
  if (hasViewPdfAction > 0) {
    return false;
  }
  const hasResultLink = await page
    .locator('a[href*="PageResolver.jsp"][href*="docType=PackingManifest"]')
    .first()
    .count()
    .catch(() => 0);
  return hasResultLink > 0 || isPackingManifestResultsUrl(currentUrl);
}

function isPackingManifestResultsUrl(value) {
  return String(value || "").includes("/PackingManifestView.jsp");
}

export function isCommittedPackingManifestDetailUrl(currentUrl, targetUrl) {
  try {
    const current = new URL(String(currentUrl || ""));
    const target = new URL(String(targetUrl || ""));
    const currentFolderId = current.searchParams.get("folderId") || "";
    const targetFolderId = target.searchParams.get("folderId") || "";
    return current.origin === target.origin
      && current.pathname === target.pathname
      && /\/PageResolver\.jsp$/i.test(current.pathname)
      && current.searchParams.get("pageResolverType") === "OrdersViewDocumentResolver"
      && current.searchParams.get("docType") === "PackingManifest"
      && Boolean(currentFolderId)
      && currentFolderId === targetFolderId;
  } catch {
    return false;
  }
}

export function buildPackingManifestDetailIdentity(linkInfo) {
  const value = String(linkInfo?.href || linkInfo?.rawHref || "").trim();
  if (!value) {
    return "";
  }
  try {
    const url = new URL(value, "https://network.infornexus.com/en/trade/PackingManifestView.jsp");
    const folderId = url.searchParams.get("folderId") || "";
    if (folderId) {
      return `folder:${folderId}`;
    }
    url.hash = "";
    url.searchParams.sort();
    return url.toString();
  } catch {
    return value.replace(/\s+/g, " ").trim().toLowerCase();
  }
}

function isPackingManifestViewUrl(value) {
  return String(value || "").includes("/PackingManifestView.jsp");
}

function isSameTargetNavigationInterruptedError(message, targetUrl) {
  const match = String(message || "").match(
    /Navigation to "([^"]+)" is interrupted by another navigation to "([^"]+)"/i,
  );
  return Boolean(
    match
      && isSameNavigationTarget(match[1], match[2])
      && isSameNavigationTarget(match[2], targetUrl),
  );
}

function isSameNavigationTarget(left, right) {
  try {
    const leftUrl = new URL(String(left || ""));
    const rightUrl = new URL(String(right || ""));
    leftUrl.hash = "";
    rightUrl.hash = "";
    return leftUrl.toString() === rightUrl.toString();
  } catch {
    return String(left || "").trim() === String(right || "").trim();
  }
}

function isRecoverableNavigationError(message) {
  return /net::ERR_ABORTED|frame was detached|Execution context was destroyed|Navigation failed because page was closed/i
    .test(String(message || ""));
}

function isPackingManifestSessionExpiredError(message) {
  return /Infor Nexus.*login session expired|login session expired|登录会话.*失效|进入登录页/i
    .test(String(message || ""));
}

export function isRetryablePackingManifestDownloadError(error) {
  const message = error instanceof Error ? error.message : String(error || "");
  if (!message || isPackingManifestSessionExpiredError(message)) {
    return false;
  }
  if (/page.*closed|browser.*closed|context.*closed|Target page.*closed/i.test(message)) {
    return false;
  }
  if (/\b(?:401|403)\b|forbidden|permission\s+denied|not\s+authori[sz]ed|access\s+denied|无权限|权限不足/i.test(message)) {
    return false;
  }
  return isRetryableInforNexusError(error)
    || /approval-|Approve|View PDF|PackingManifest detail page|result.*not.*ready|PDF.*(?:response|download|address|url|timed?\s*out|not.*ready|响应|下载|地址|超时|未就绪)|(?:response|download|address|url|timed?\s*out).*(?:PDF)|不是有效\s*PDF|PDF\s*返回内容不是/i.test(message);
}

export async function runPackingManifestDownloadWithRetry(operation, options = {}) {
  if (typeof operation !== "function") {
    throw new TypeError("Packing Manifest retry operation must be a function.");
  }
  const maxAttempts = Math.max(1, Number(options.maxAttempts) || PACKING_MANIFEST_DOWNLOAD_MAX_ATTEMPTS);
  const isRetryable = typeof options.isRetryable === "function"
    ? options.isRetryable
    : isRetryablePackingManifestDownloadError;
  const sleep = typeof options.sleep === "function" ? options.sleep : delay;
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const value = await operation({ attempt, lastError });
      return {
        value,
        attemptCount: attempt,
        retried: attempt > 1,
        previousError: attempt > 1
          ? (lastError instanceof Error ? lastError.message : String(lastError || ""))
          : "",
      };
    } catch (error) {
      lastError = error;
      if (attempt >= maxAttempts || !isRetryable(error)) {
        throw error;
      }
      await options.onRetry?.({
        attempt,
        error,
        nextAttempt: attempt + 1,
      });
      const retryDelayMs = typeof options.retryDelayMs === "function"
        ? options.retryDelayMs(attempt)
        : options.retryDelayMs ?? (400 * attempt);
      await sleep(Math.max(0, Number(retryDelayMs) || 0));
    }
  }
  throw lastError || new Error("Packing List PDF download retry exhausted without an error.");
}

async function downloadPackingManifestPdfForGroupWithRetry(options) {
  const retryResult = await runPackingManifestDownloadWithRetry(
    () => downloadPackingManifestPdfForGroup(options),
    {
      maxAttempts: PACKING_MANIFEST_DOWNLOAD_MAX_ATTEMPTS,
      isRetryable: isRetryablePackingManifestDownloadError,
      onRetry: async ({ attempt, error, nextAttempt }) => {
        options?.log?.("Packing List detail approval/PDF step hit a transient error; retrying the same PO once.", {
          runId: options?.runId || "",
          no: options?.groupNo || "",
          poNumber: options?.poNumber || "",
          failedAttempt: attempt,
          nextAttempt,
          message: error instanceof Error ? error.message : String(error || ""),
        });
        if (options?.detailUrl && options?.page && !options.page.isClosed?.()) {
          try {
            const retryUrl = new URL(options.detailUrl, options.page.url()).toString();
            await options.page.goto(retryUrl, {
              waitUntil: "domcontentloaded",
              timeout: Math.min(
                Number(options?.config?.navigationTimeoutMs) || 30000,
                PACKING_MANIFEST_DETAIL_NAVIGATION_WAIT_MS,
              ),
            }).catch(() => null);
            await options.page.waitForTimeout(extendPackingListWait(80)).catch(() => {});
          } catch {
            // The retry itself will surface a definitive error if the page cannot recover.
          }
        }
      },
    },
  );
  return {
    ...retryResult.value,
    downloadAttemptCount: retryResult.attemptCount,
    downloadRetried: retryResult.retried,
    downloadPreviousError: retryResult.previousError,
  };
}

export async function resolvePackingManifestApproval(options = {}) {
  const {
    approvalQueue = null,
    config = {},
    detectAlreadyApproved = detectStablePackingManifestAlreadyApproved,
    ensureApproval = ensurePackingManifestApproval,
    now = Date.now,
    page,
  } = options;
  const approvalStartedAt = now();
  const alreadyApprovedState = await detectAlreadyApproved(page);
  let approvalResult = alreadyApprovedState.alreadyApproved
    ? {
      approved: true,
      clicked: false,
      alreadyApproved: true,
      attempts: 0,
      okClicked: false,
      okRequired: false,
      okSource: alreadyApprovedState.source,
      source: alreadyApprovedState.source || "already-approved",
    }
    : null;
  if (!approvalResult) {
    approvalResult = approvalQueue?.runExclusive
      ? await approvalQueue.runExclusive(() => ensureApproval(page, config))
      : await ensureApproval(page, config);
  }
  return {
    ...approvalResult,
    approvalDurationMs: Math.max(0, now() - approvalStartedAt),
  };
}

async function downloadPackingManifestPdfForGroup(options) {
  const {
    approvalQueue = null,
    config,
    downloadDirectory,
    detailUrl = "",
    groupNo,
    linkInfo = null,
    log = () => {},
    page,
  } = options;
  await mkdir(downloadDirectory, { recursive: true });
  const baseName = sanitizeFileName(`Packing list ${groupNo}.pdf`) || "Packing list.pdf";
  const fileName = await nextAvailableFileName(downloadDirectory, baseName);
  const filePath = path.join(downloadDirectory, fileName);
  let downloadPage = page;
  let context = downloadPage.context();
  let popup = null;
  let closePopupWhenObserved = false;
  const absoluteDetailUrl = detailUrl
    ? new URL(detailUrl, downloadPage.url()).toString()
    : "";

  try {

  if (
    absoluteDetailUrl
    && isPackingManifestResultsUrl(downloadPage.url())
    && String(linkInfo?.preferredStatus || "").toLowerCase() !== "pending"
  ) {
    const requestStartedAt = Date.now();
    const approvedRequestResult = await downloadApprovedPackingManifestPdfByDetailRequest({
      context,
      detailUrl: absoluteDetailUrl,
      fileName,
      filePath,
      linkInfo,
      referer: downloadPage.url(),
    });
    if (approvedRequestResult) {
      return withPackingManifestApprovalInfo(approvedRequestResult, {
        approved: true,
        alreadyApproved: true,
        attempts: 0,
        clicked: false,
        okClicked: false,
        okRequired: false,
        source: "approved-detail-request",
        approvalDurationMs: Math.max(0, Date.now() - requestStartedAt),
      });
    }
  }

  if (absoluteDetailUrl && isPackingManifestResultsUrl(downloadPage.url())) {
    downloadPage = await openPackingManifestDetailByUrl(downloadPage, {
      ...linkInfo,
      href: absoluteDetailUrl,
      rawHref: absoluteDetailUrl,
    }, config, log);
    context = downloadPage.context();
  }

  if (isPackingManifestResultsUrl(downloadPage.url())) {
    throw new Error(`PackingManifest detail page was not opened; refusing to look for View PDF on the results page: ${absoluteDetailUrl || "missing detail url"}`);
  }

  const approvalResult = await resolvePackingManifestApproval({
    approvalQueue,
    config,
    page: downloadPage,
  });
  if (!approvalResult.approved) {
    throw new Error(`箱单详情页未完成可验证的 Approve，已停止下载 PDF。原因：${approvalResult.source || "approval-not-verified"}`);
  }
  context = downloadPage.context();

  const directRequestResult = absoluteDetailUrl
    ? await downloadPackingManifestPdfByDetailRequest({
      context,
      detailUrl: absoluteDetailUrl,
      fileName,
      filePath,
      linkInfo,
      referer: downloadPage.url(),
    })
    : null;
  if (directRequestResult) {
    return withPackingManifestApprovalInfo(directRequestResult, approvalResult);
  }

  const directPdfUrl = await resolvePackingManifestPdfUrlFromDetailPage(downloadPage);
  if (directPdfUrl) {
    const directFetchResult = await fetchAndSavePackingManifestPdfUrl({
      context,
      fileName,
      filePath,
      pdfUrl: directPdfUrl,
      referer: downloadPage.url(),
      source: "packing-manifest-pdf-request",
    });
    if (directFetchResult) {
      return withPackingManifestApprovalInfo(directFetchResult, approvalResult);
    }
  }

  const mainPdfResponsePromise = downloadPage.waitForResponse((response) => (
    isLikelyPackingManifestPdfResponse(response)
  ), {
    timeout: Math.min(PACKING_MANIFEST_PDF_WAIT_MS, extendPackingListWait(6000)),
  }).catch(() => null);
  const mainDownloadPromise = downloadPage.waitForEvent("download", {
    timeout: Math.min(PACKING_MANIFEST_PDF_WAIT_MS, extendPackingListWait(6000)),
  }).catch(() => null);

  const viewPdfItem = await openPackingManifestViewPdfMenuItem(downloadPage, config);
  const popupPromise = downloadPage.waitForEvent("popup", {
    timeout: extendPackingListWait(6000),
  })
    .then((candidate) => {
      if (candidate) {
        popup = candidate;
        if (closePopupWhenObserved && !candidate.isClosed?.()) {
          candidate.close().catch(() => {});
        }
      }
      return candidate;
    })
    .catch(() => null);
  const popupDownloadPromise = popupPromise.then((candidate) => (
    candidate
      ? candidate.waitForEvent("download", {
          timeout: extendPackingListWait(6000),
        }).catch(() => null)
      : null
  ));
  const popupPdfResponsePromise = popupPromise.then((candidate) => (
    candidate
      ? candidate.waitForResponse((response) => isLikelyPackingManifestPdfResponse(response), {
        timeout: Math.min(PACKING_MANIFEST_PDF_WAIT_MS, extendPackingListWait(6000)),
      }).catch(() => null)
      : null
  ));
  await viewPdfItem.click({
    timeout: Math.min(Number(config.navigationTimeoutMs) || 30000, extendPackingListWait(4000)),
  });
  popup = await Promise.race([
    popupPromise,
    delay(PACKING_MANIFEST_POPUP_FAST_WAIT_MS).then(() => null),
  ]);
  if (popup) {
    await popup.waitForLoadState("domcontentloaded", {
      timeout: Math.min(Number(config.navigationTimeoutMs) || 30000, extendPackingListWait(5000)),
    }).catch(() => {});
  }

  const neverCaptured = new Promise(() => {});
  const captureWhenPresent = (promise, kind) => promise.then((value) => (
    value ? { kind, value } : neverCaptured
  ));
  const capturedPdf = await Promise.race([
    captureWhenPresent(mainDownloadPromise, "download"),
    captureWhenPresent(popupDownloadPromise, "download"),
    captureWhenPresent(mainPdfResponsePromise, "response"),
    captureWhenPresent(popupPdfResponsePromise, "response"),
    delay(extendPackingListWait(6000)).then(() => null),
  ]);
  if (capturedPdf?.kind === "download") {
    return withPackingManifestApprovalInfo(
      await saveDownloadAs(capturedPdf.value, filePath, fileName, "playwright-download"),
      approvalResult,
    );
  }

  if (capturedPdf?.kind === "response") {
    const responseResult = await trySavePackingManifestPdfResponse({
      context,
      fileName,
      filePath,
      response: capturedPdf.value,
    });
    if (responseResult) {
      return withPackingManifestApprovalInfo(responseResult, approvalResult);
    }
  }

  if (!popup) {
    popup = await Promise.race([
      popupPromise,
      delay(extendPackingListWait(80)).then(() => null),
    ]);
  }
  const pdfViewerPage = popup || downloadPage;
  if (pdfViewerPage) {
    await waitForPdfViewerSurface(pdfViewerPage, 2000);
    const viewerDownload = await triggerPdfViewerSaveDownload(pdfViewerPage, config);
    if (viewerDownload) {
      return withPackingManifestApprovalInfo(
        await saveDownloadAs(viewerDownload, filePath, fileName, "pdf-viewer-save-button"),
        approvalResult,
      );
    }

    const embedSrc = await findPdfEmbedSource(pdfViewerPage, 2000);
    if (embedSrc && embedSrc !== "about:blank") {
      const pdfUrl = new URL(embedSrc, pdfViewerPage.url()).toString();
      const fetchResult = await fetchAndSavePackingManifestPdfUrl({
        context,
        fileName,
        filePath,
        pdfUrl,
        source: "pdf-embed-src",
      });
      if (fetchResult) {
        return withPackingManifestApprovalInfo(fetchResult, approvalResult);
      }
    }
  }

  throw new Error("已点击 View PDF，但未能捕获 PDF 下载、PDF 响应或可保存的 PDF 地址。");
  } finally {
    closePopupWhenObserved = true;
    if (popup && popup !== downloadPage && !popup.isClosed?.()) {
      await popup.close().catch(() => {});
    }
  }
}

async function ensurePackingManifestApproval(page, config) {
  const maxAttempts = 2;
  const approvalDeadline = Date.now() + PACKING_MANIFEST_APPROVAL_TOTAL_WAIT_MS;
  const remainingApprovalMs = () => Math.max(0, approvalDeadline - Date.now());
  let lastResult = {
    approved: false,
    clicked: false,
    source: "approval-not-attempted",
  };
  let approveClickedOnce = false;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const beforeState = await detectStablePackingManifestAlreadyApproved(page);
    if (beforeState.alreadyApproved) {
      return {
        approved: true,
        clicked: approveClickedOnce,
        alreadyApproved: !approveClickedOnce,
        attempts: attempt,
        okClicked: false,
        okRequired: false,
        okSource: beforeState.source,
        source: `already-approved:${beforeState.source}`,
      };
    }
    if (approveClickedOnce && beforeState.completed) {
      return {
        approved: true,
        clicked: true,
        attempts: attempt,
        okClicked: false,
        okRequired: false,
        okSource: beforeState.source,
        source: beforeState.source,
      };
    }

    if (remainingApprovalMs() <= 0) {
      break;
    }
    const clickResult = approveClickedOnce
      ? {
          clicked: true,
          found: true,
          source: "approve-clicked-on-previous-attempt",
        }
      : await approvePackingManifestDetailIfPresent(
        page,
        config,
        Math.min(PACKING_MANIFEST_APPROVE_ACTION_WAIT_MS, remainingApprovalMs()),
      );
    if (clickResult.alreadyApproved) {
      return {
        approved: true,
        clicked: approveClickedOnce,
        alreadyApproved: !approveClickedOnce,
        attempts: attempt,
        okClicked: false,
        okRequired: false,
        okSource: clickResult.source || "already-approved-during-approve-wait",
        source: clickResult.source || "already-approved-during-approve-wait",
      };
    }
    if (!clickResult.clicked) {
      lastResult = {
        approved: false,
        clicked: approveClickedOnce,
        attempts: attempt,
        source: clickResult.source || "approve-click-failed",
      };
      await delay(Math.min(
        extendPackingListWait(600),
        extendPackingListWait(250 * attempt),
        remainingApprovalMs(),
      ));
      continue;
    }

    approveClickedOnce = true;
    const confirmationResult = await confirmPackingManifestApprovalIfNeeded(
      page,
      config,
      Math.min(PACKING_MANIFEST_APPROVAL_CONFIRM_WAIT_MS, remainingApprovalMs()),
    );
    if (!confirmationResult.ok) {
      lastResult = {
        approved: false,
        clicked: true,
        attempts: attempt,
        okClicked: Boolean(confirmationResult.clicked),
        okRequired: Boolean(confirmationResult.required),
        okSource: confirmationResult.source || "",
        source: confirmationResult.source || "approve-confirmation-failed",
      };
      await delay(Math.min(
        extendPackingListWait(700),
        extendPackingListWait(300 * attempt),
        remainingApprovalMs(),
      ));
      continue;
    }

    const verifiedState = await waitForPackingManifestApprovalVerified(
      page,
      config,
      Math.min(PACKING_MANIFEST_APPROVAL_VERIFY_WAIT_MS, remainingApprovalMs()),
    );
    if (verifiedState.completed) {
      return {
        approved: true,
        clicked: true,
        attempts: attempt,
        okClicked: Boolean(confirmationResult.clicked),
        okRequired: Boolean(confirmationResult.required),
        okSource: confirmationResult.source || "",
        source: verifiedState.source || confirmationResult.source || clickResult.source || "approval-verified",
      };
    }

    lastResult = {
      approved: false,
      clicked: true,
      attempts: attempt,
      okClicked: Boolean(confirmationResult.clicked),
      okRequired: Boolean(confirmationResult.required),
      okSource: confirmationResult.source || "",
      source: `approval-postcondition-not-met:${verifiedState.source || "unknown"}`,
    };
    await delay(Math.min(
      extendPackingListWait(700),
      extendPackingListWait(300 * attempt),
      remainingApprovalMs(),
    ));
  }

  return lastResult;
}

export function createPackingManifestApprovalQueue() {
  let tail = Promise.resolve();
  let pendingCount = 0;

  return {
    async runExclusive(task) {
      const queuedAt = Date.now();
      const previous = tail;
      let release = () => {};
      tail = new Promise((resolve) => {
        release = resolve;
      });
      pendingCount += 1;
      await previous;
      pendingCount = Math.max(0, pendingCount - 1);
      const startedAt = Date.now();
      try {
        const result = await task();
        return {
          ...result,
          queueWaitMs: startedAt - queuedAt,
          approvalExecutionMs: Date.now() - startedAt,
        };
      } finally {
        release();
      }
    },
    get pendingCount() {
      return pendingCount;
    },
  };
}

async function waitForPackingManifestApprovalVerified(
  page,
  config,
  maxWaitMs = PACKING_MANIFEST_APPROVAL_VERIFY_WAIT_MS,
) {
  const timeoutMs = Math.max(0, Math.min(
    Number(config.navigationTimeoutMs) || 30000,
    PACKING_MANIFEST_APPROVAL_VERIFY_WAIT_MS,
    Number(maxWaitMs) || 0,
  ));
  const deadline = Date.now() + timeoutMs;
  let lastState = {
    completed: false,
    source: "approval-outcome-not-ready",
  };
  while (Date.now() < deadline) {
    lastState = await detectPackingManifestApprovalCompletedWithoutOk(page);
    if (lastState.completed) {
      return lastState;
    }
    await delay(extendPackingListWait(250));
  }
  return lastState;
}

async function approvePackingManifestDetailIfPresent(
  page,
  config,
  maxWaitMs = PACKING_MANIFEST_APPROVE_ACTION_WAIT_MS,
) {
  if (!page || page.isClosed?.()) {
    return { clicked: false, source: "page-closed" };
  }

  const deadline = Date.now() + Math.max(0, Math.min(
    Number(config.navigationTimeoutMs) || 30000,
    PACKING_MANIFEST_APPROVE_ACTION_WAIT_MS,
    Number(maxWaitMs) || 0,
  ));
  let lastFoundSource = "";

  while (Date.now() < deadline) {
    const completedState = await detectStablePackingManifestAlreadyApproved(page);
    if (completedState.alreadyApproved) {
      return {
        alreadyApproved: true,
        clicked: false,
        found: false,
        source: completedState.source || "already-approved-during-approve-wait",
      };
    }
    const roots = [page, ...page.frames()];
    for (const root of roots) {
      const clickResult = await clickPackingManifestApproveButtonInRoot(page, root);
      if (clickResult.clicked) {
        await Promise.race([
          page.waitForLoadState("domcontentloaded", {
            timeout: Math.min(
              Number(config.navigationTimeoutMs) || 30000,
              extendPackingListWait(1200),
            ),
          }).catch(() => null),
          delay(extendPackingListWait(1200)),
        ]);
        await page.waitForTimeout(extendPackingListWait(80)).catch(() => {});
        return clickResult;
      }
      if (clickResult.found) {
        lastFoundSource = clickResult.source || "approve-button-found-not-clicked";
      }
    }
    await delay(extendPackingListWait(250));
  }

  return {
    clicked: false,
    source: lastFoundSource || "approve-button-not-present",
  };
}

async function confirmPackingManifestApprovalIfNeeded(
  page,
  config,
  maxWaitMs = PACKING_MANIFEST_APPROVAL_CONFIRM_WAIT_MS,
) {
  if (!page || page.isClosed?.()) {
    return { ok: false, clicked: false, required: false, source: "page-closed" };
  }

  const startedAt = Date.now();
  const deadline = Date.now() + Math.max(0, Math.min(
    Number(config.navigationTimeoutMs) || 30000,
    PACKING_MANIFEST_APPROVAL_CONFIRM_WAIT_MS,
    Number(maxWaitMs) || 0,
  ));
  let lastFoundSource = "";

  while (Date.now() < deadline) {
    const roots = [page, ...page.frames()];
    for (const root of roots) {
      const clickResult = await clickPackingManifestApprovalOkButtonInRoot(page, root);
      if (clickResult.clicked) {
        const settled = await waitForPackingManifestApprovalOkSettled(
          page,
          config,
          Math.max(0, deadline - Date.now()),
        );
        if (settled) {
          return {
            ...clickResult,
            ok: true,
            required: true,
            settled: true,
          };
        }
        return {
          ok: false,
          clicked: false,
          required: true,
          found: true,
          source: `approval-ok-clicked-but-dialog-still-visible:${clickResult.source || "unknown"}`,
        };
      }
      if (clickResult.found) {
        lastFoundSource = clickResult.source || "approval-ok-found-not-clicked";
      }
    }

    if (Date.now() - startedAt >= 1200) {
      const directApproval = await detectPackingManifestApprovalCompletedWithoutOk(page);
      if (directApproval.completed) {
        return {
          ok: true,
          clicked: false,
          required: false,
          settled: true,
          source: directApproval.source || "approval-completed-without-ok",
        };
      }
    }
    await delay(extendPackingListWait(250));
  }

  return {
    ok: false,
    clicked: false,
    required: Boolean(lastFoundSource),
    source: lastFoundSource || "approval-ok-button-not-present",
  };
}

export function isPackingManifestApprovalStateAlreadyApproved(state = {}) {
  return !state.approvalActionVisible
    && !state.approvalDialogVisible
    && Boolean(
      state.approvedStatusVisible
        || state.reopenActionVisible,
    );
}

export function isPackingManifestApprovalStateCompleted(state = {}) {
  return isPackingManifestApprovalStateAlreadyApproved(state);
}

async function detectStablePackingManifestAlreadyApproved(page) {
  const firstState = await detectPackingManifestApprovalCompletedWithoutOk(page);
  if (!firstState.alreadyApproved) {
    return firstState;
  }
  await delay(PACKING_MANIFEST_ALREADY_APPROVED_STABILITY_MS);
  const confirmedState = await detectPackingManifestApprovalCompletedWithoutOk(page);
  if (confirmedState.alreadyApproved) {
    return confirmedState;
  }
  return {
    ...confirmedState,
    alreadyApproved: false,
    completed: false,
    source: "already-approved-state-not-stable",
  };
}

async function detectPackingManifestApprovalCompletedWithoutOk(page) {
  if (!page || page.isClosed?.()) {
    return { alreadyApproved: false, completed: false, source: "page-closed" };
  }

  const roots = [page, ...page.frames()];
  const combinedState = {
    detailReady: false,
    approvalActionVisible: false,
    approvalDialogVisible: false,
    approvedStatusVisible: false,
    reopenActionVisible: false,
    approvalHistoryVisible: false,
  };

  for (const root of roots) {
    const state = await root.evaluate(() => {
      const normalizeText = (value) => String(value || "").replace(/\s+/g, " ").trim();
      const isVisible = (element) => {
        if (!element) return false;
        const style = window.getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        return style.display !== "none"
          && style.visibility !== "hidden"
          && Number(style.opacity) !== 0
          && rect.width > 0
          && rect.height > 0;
      };
      const buttons = Array.from(document.querySelectorAll('input[type="button"], input[type="submit"], button'));
      const approvalCandidates = [
        ...buttons,
        ...Array.from(document.querySelectorAll('[role="button"]')),
      ];
      const actionElements = [...buttons, ...Array.from(document.querySelectorAll("a"))];
      const approvalVisible = approvalCandidates.some((element) => {
        const value = normalizeText(element.value || element.textContent).toLowerCase();
        return value === "approve"
          && !element.disabled
          && isVisible(element);
      });
      const reopenVisible = actionElements.some((element) => (
        normalizeText(element.value || element.textContent).toLowerCase() === "reopen"
        && !element.disabled
        && isVisible(element)
      ));
      const approvalHistory = Array.from(document.querySelectorAll("tr")).some((row) => {
        const cells = Array.from(row.querySelectorAll("th, td"));
        return cells.length >= 3
          && cells.some((cell) => /^Approve$/i.test(normalizeText(cell.textContent)));
      });
      const modalSelector = "#MB_windowwrapper, #MB_window, #MB_frame, #MB_content, form#PasswordSignDoc";
      const modalRoots = Array.from(document.querySelectorAll(modalSelector));
      const modalVisible = modalRoots.some((element) => isVisible(element));
      const genericOkVisible = buttons.some((element) => (
        normalizeText(element.value || element.textContent).toLowerCase() === "ok"
        && Boolean(element.closest(modalSelector))
        && !element.disabled
        && isVisible(element)
      ));
      const bodyText = normalizeText(document.body?.innerText);
      const statusApproved = /successfully\s+approved|has\s+been\s+approved|document\s+(?:is|was)\s+approved|status\s*:\s*approved|approved\s+by/i.test(bodyText);
      const pdfActionReady = Boolean(document.querySelector(
        'a[href="javascript:loadPDF();"], a[href*="loadPDF"], button[title*="Print / PDF"], a[title*="Print / PDF"]',
      )) || /Print\s*\/\s*PDF/i.test(bodyText);
      const detailSurfaceReady = pdfActionReady
        || /Packing\s+List|Packing\s+Manifest/i.test(bodyText);
      return {
        approvalVisible,
        approvalDialogVisible: modalVisible || genericOkVisible,
        approvalHistory,
        detailSurfaceReady,
        reopenVisible,
        statusApproved,
      };
    }).catch(() => null);
    if (!state) {
      continue;
    }
    combinedState.detailReady = combinedState.detailReady || state.detailSurfaceReady;
    combinedState.approvalActionVisible = combinedState.approvalActionVisible || state.approvalVisible;
    combinedState.approvalDialogVisible = combinedState.approvalDialogVisible || state.approvalDialogVisible;
    combinedState.approvedStatusVisible = combinedState.approvedStatusVisible || state.statusApproved;
    combinedState.reopenActionVisible = combinedState.reopenActionVisible || state.reopenVisible;
    combinedState.approvalHistoryVisible = combinedState.approvalHistoryVisible || state.approvalHistory;
  }

  const alreadyApproved = isPackingManifestApprovalStateAlreadyApproved(combinedState);
  const completed = isPackingManifestApprovalStateCompleted(combinedState);
  return {
    ...combinedState,
    alreadyApproved,
    completed,
    source: combinedState.approvedStatusVisible
      ? "approval-completed-without-ok:approved-status"
      : combinedState.reopenActionVisible
        ? "already-approved:reopen-action"
        : combinedState.approvalDialogVisible
          ? "approval-dialog-visible"
          : combinedState.approvalActionVisible
            ? "approve-action-still-visible"
            : combinedState.approvalHistoryVisible
              ? "approval-history-present"
              : completed
                ? "approval-completed-without-ok:approve-action-gone"
                : "approval-outcome-not-ready",
  };
}

async function clickPackingManifestApproveButtonInRoot(page, root) {
  if (!root || page.isClosed?.()) {
    return { clicked: false, found: false, source: "page-closed" };
  }

  const dialogHandler = (dialog) => {
    dialog.accept().catch(() => {});
  };
  page.once("dialog", dialogHandler);
  try {
    const locatorCandidates = [
      {
        label: "signDoc-input",
        locator: root.locator('input[type="button"][value="Approve"][onclick*="signDoc"], input[type="submit"][value="Approve"][onclick*="signDoc"]'),
      },
      {
        label: "styled-approve-input",
        locator: root.locator('input[type="button"][value="Approve"].styledActionButton, input[type="submit"][value="Approve"].styledActionButton'),
      },
      {
        label: "approve-role-button",
        locator: root.getByRole("button", { name: /^Approve$/i }),
      },
    ];
    for (const candidate of locatorCandidates) {
      const count = Math.min(await candidate.locator.count().catch(() => 0), 8);
      for (let index = 0; index < count; index += 1) {
        const locator = candidate.locator.nth(index);
        const visible = await locator.isVisible({
          timeout: extendPackingListWait(300),
        }).catch(() => false);
        const enabled = await locator.isEnabled({
          timeout: extendPackingListWait(300),
        }).catch(() => false);
        if (!visible || !enabled) {
          continue;
        }
        try {
          await locator.scrollIntoViewIfNeeded({
            timeout: extendPackingListWait(1000),
          }).catch(() => {});
          await locator.click({ timeout: extendPackingListWait(3500) });
          return {
            clicked: true,
            found: true,
            source: `approve-playwright-click:${candidate.label}`,
          };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error || "");
          if (isRecoverableNavigationError(message)) {
            return {
              clicked: true,
              found: true,
              source: `approve-playwright-navigation:${candidate.label}`,
            };
          }
        }
      }
    }

    return await root.evaluate(() => {
      const candidates = Array.from(document.querySelectorAll('input[type="button"], button'))
        .map((element) => {
          const value = String(element.value || element.textContent || "").trim();
          const onclick = String(element.getAttribute("onclick") || "");
          const className = String(element.className || "");
          const source = element.outerHTML
            ? element.outerHTML.replace(/\s+/g, " ").slice(0, 220)
            : "approve-button";
          return {
            element,
            value,
            onclick,
            className,
            source,
          };
        })
        .filter((item) => (
          item.value.toLowerCase() === "approve"
          && (
            /signDoc\s*\(/i.test(item.onclick)
            || /\bstyledActionButton\b/i.test(item.className)
          )
        ));

      if (candidates.length === 0) {
        return { clicked: false, found: false, source: "approve-button-not-present" };
      }

      const isUsable = (element) => {
        if (!element || element.disabled) {
          return false;
        }
        const style = window.getComputedStyle(element);
        if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
          return false;
        }
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      const target = candidates.find((item) => isUsable(item.element)) || candidates[0];
      if (target.element.disabled) {
        return { clicked: false, found: true, source: "approve-button-disabled" };
      }

      try {
        window.isReauthRequiredToSign = false;
      } catch {
        // The Infor page owns this flag; ignore if the browser blocks assignment.
      }
      target.element.scrollIntoView({ block: "center", inline: "center" });
      target.element.focus?.();
      target.element.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, cancelable: true, view: window }));
      target.element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window }));
      target.element.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, view: window }));
      target.element.click();
      return { clicked: true, found: true, source: target.source || "approve-button" };
    });
  } catch (error) {
    return {
      clicked: false,
      found: false,
      source: `approve-click-evaluate-failed:${error?.message || error}`,
    };
  } finally {
    page.off?.("dialog", dialogHandler);
  }
}

async function clickPackingManifestApprovalOkButtonInRoot(page, root) {
  if (!root || page.isClosed?.()) {
    return { clicked: false, found: false, source: "page-closed" };
  }

  const exactSelectors = [
    '#MB_windowwrapper #MB_window #MB_frame #MB_content form#PasswordSignDoc td.okButton input[type="button"][value="Ok"][onclick*="doSignSubmit"]',
    '#MB_windowwrapper #MB_window #MB_frame #MB_content input[type="button"][value="Ok"][onclick*="doSignSubmit"]',
    '#MB_frame #MB_content form#PasswordSignDoc td.okButton input[type="button"][value="Ok"]',
    '#MB_frame #MB_content input[type="button"][value="Ok"][onclick*="doSignSubmit"]',
    'form#PasswordSignDoc input[type="button"][value="Ok"][onclick*="doSignSubmit"]',
  ];

  const dialogHandler = (dialog) => {
    dialog.accept().catch(() => {});
  };
  page.on?.("dialog", dialogHandler);
  try {
    for (const selector of exactSelectors) {
      const locator = root.locator(selector).first();
      const count = await locator.count().catch(() => 0);
      if (count <= 0) {
        continue;
      }
      try {
        await locator.scrollIntoViewIfNeeded({
          timeout: extendPackingListWait(800),
        }).catch(() => {});
        await locator.click({
          timeout: extendPackingListWait(1800),
          force: true,
        });
        return {
          clicked: true,
          found: true,
          source: `approval-ok-locator:${selector}`,
        };
      } catch (error) {
        // Try the next exact selector, then fall back to an in-page click below.
      }
    }

    const modalEvaluateResult = await root.evaluate(() => {
      const modalRoots = Array.from(document.querySelectorAll("#MB_windowwrapper, #MB_window, #MB_frame, #MB_content, form#PasswordSignDoc"));
      const searchRoots = modalRoots.length > 0 ? modalRoots : [document];
      const candidates = [];
      for (const searchRoot of searchRoots) {
        candidates.push(...Array.from(searchRoot.querySelectorAll('form#PasswordSignDoc td.okButton input[type="button"][value="Ok"], input[type="button"][value="Ok"][onclick*="doSignSubmit"], button')));
      }

      const uniqueCandidates = Array.from(new Set(candidates))
        .map((element) => {
          const value = String(element.value || element.textContent || "").trim();
          const onclick = String(element.getAttribute("onclick") || "");
          const className = String(element.className || "");
          const source = element.outerHTML
            ? element.outerHTML.replace(/\s+/g, " ").slice(0, 220)
            : "approval-ok-modal-button";
          return {
            element,
            value,
            onclick,
            className,
            source,
          };
        })
        .filter((item) => (
          item.value.toLowerCase() === "ok"
          && (
            /doSignSubmit\s*\(/i.test(item.onclick)
            || item.element.closest?.("form#PasswordSignDoc")
            || item.element.closest?.("td.okButton")
          )
        ));

      if (uniqueCandidates.length === 0) {
        return { clicked: false, found: false, source: "approval-ok-modal-button-not-present" };
      }

      const isUsable = (element) => {
        if (!element || element.disabled) {
          return false;
        }
        const style = window.getComputedStyle(element);
        if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
          return false;
        }
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      const target = uniqueCandidates.find((item) => isUsable(item.element)) || uniqueCandidates[0];
      if (target.element.disabled) {
        return { clicked: false, found: true, source: "approval-ok-modal-button-disabled" };
      }

      target.element.scrollIntoView({ block: "center", inline: "center" });
      target.element.focus?.();
      target.element.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, cancelable: true, view: window }));
      target.element.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, cancelable: true, view: window }));
      target.element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window }));
      target.element.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, view: window }));
      target.element.click();
      return { clicked: true, found: true, source: target.source || "approval-ok-modal-button" };
    }).catch((error) => ({
      clicked: false,
      found: false,
      source: `approval-ok-modal-evaluate-failed:${error?.message || error}`,
    }));
    if (modalEvaluateResult.clicked || modalEvaluateResult.found) {
      return modalEvaluateResult;
    }

    return await root.evaluate(() => {
      const candidates = Array.from(document.querySelectorAll('input[type="button"], button'))
        .map((element) => {
          const value = String(element.value || element.textContent || "").trim();
          const onclick = String(element.getAttribute("onclick") || "");
          const className = String(element.className || "");
          const source = element.outerHTML
            ? element.outerHTML.replace(/\s+/g, " ").slice(0, 220)
            : "approval-ok-button";
          return {
            element,
            value,
            onclick,
            className,
            source,
          };
        })
        .filter((item) => (
          item.value.toLowerCase() === "ok"
          && (
            /doSignSubmit\s*\(/i.test(item.onclick)
            || (
              /\bstyledActionButton\b/i.test(item.className)
              && /\bMB_focusable\b/i.test(item.className)
            )
          )
        ));

      if (candidates.length === 0) {
        return { clicked: false, found: false, source: "approval-ok-button-not-present" };
      }

      const isUsable = (element) => {
        if (!element || element.disabled) {
          return false;
        }
        const style = window.getComputedStyle(element);
        if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
          return false;
        }
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      const target = candidates.find((item) => isUsable(item.element)) || candidates[0];
      if (target.element.disabled) {
        return { clicked: false, found: true, source: "approval-ok-button-disabled" };
      }

      target.element.scrollIntoView({ block: "center", inline: "center" });
      target.element.focus?.();
      target.element.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, cancelable: true, view: window }));
      target.element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window }));
      target.element.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, view: window }));
      target.element.click();
      return { clicked: true, found: true, source: target.source || "approval-ok-button" };
    });
  } catch (error) {
    return {
      clicked: false,
      found: false,
      source: `approval-ok-click-evaluate-failed:${error?.message || error}`,
    };
  } finally {
    page.off?.("dialog", dialogHandler);
  }
}

async function waitForPackingManifestApprovalOkSettled(
  page,
  config,
  maxWaitMs = PACKING_MANIFEST_APPROVAL_CONFIRM_WAIT_MS,
) {
  if (!page || page.isClosed?.()) {
    return false;
  }

  const timeoutMs = Math.max(0, Math.min(
    Number(config.navigationTimeoutMs) || 30000,
    PACKING_MANIFEST_APPROVAL_CONFIRM_WAIT_MS,
    Number(maxWaitMs) || 0,
  ));
  if (timeoutMs <= 0) {
    return false;
  }
  const settled = await Promise.race([
    page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: timeoutMs }).catch(() => null),
    waitForPackingManifestApprovalOkButtonGone(page, timeoutMs).catch(() => null),
    delay(timeoutMs).then(() => false),
  ]);
  await page.waitForTimeout(extendPackingListWait(120)).catch(() => {});
  if (settled === false) {
    return false;
  }
  return !(await hasVisiblePackingManifestApprovalOkButton(page).catch(() => false));
}

async function waitForPackingManifestApprovalOkButtonGone(page, timeoutMs) {
  const deadline = Date.now() + Math.max(Number(timeoutMs) || 0, 0);
  while (Date.now() < deadline) {
    const stillVisible = await hasVisiblePackingManifestApprovalOkButton(page).catch(() => false);
    if (!stillVisible) {
      return true;
    }
    await delay(extendPackingListWait(250));
  }
  return false;
}

async function hasVisiblePackingManifestApprovalOkButton(page) {
  if (!page || page.isClosed?.()) {
    return false;
  }

  const roots = [page, ...page.frames()];
  for (const root of roots) {
    const visible = await root.evaluate(() => {
      const candidates = Array.from(document.querySelectorAll('input[type="button"], button'))
        .filter((element) => {
          const value = String(element.value || element.textContent || "").trim();
          const onclick = String(element.getAttribute("onclick") || "");
          const className = String(element.className || "");
          return value.toLowerCase() === "ok"
            && (
              /doSignSubmit\s*\(/i.test(onclick)
              || (
                /\bstyledActionButton\b/i.test(className)
                && /\bMB_focusable\b/i.test(className)
              )
            );
        });
      return candidates.some((element) => {
        if (!element || element.disabled) {
          return false;
        }
        const style = window.getComputedStyle(element);
        if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
          return false;
        }
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      });
    }).catch(() => false);
    if (visible) {
      return true;
    }
  }
  return false;
}

function withPackingManifestApprovalInfo(result, approvalResult) {
  return {
    ...result,
    approvalClicked: Boolean(approvalResult?.clicked),
    approvalVerified: Boolean(approvalResult?.approved),
    approvalAttempts: Number(approvalResult?.attempts || 0),
    approvalDurationMs: Number(approvalResult?.approvalDurationMs || 0),
    approvalExecutionMs: Number(approvalResult?.approvalExecutionMs || 0),
    approvalQueueWaitMs: Number(approvalResult?.queueWaitMs || 0),
    approvalAlreadyCompleted: Boolean(approvalResult?.alreadyApproved),
    approvalSource: approvalResult?.source || "",
    approvalOkClicked: Boolean(approvalResult?.okClicked),
    approvalOkRequired: Boolean(approvalResult?.okRequired),
    approvalOkSource: approvalResult?.okSource || "",
  };
}

async function resolvePackingManifestPdfUrlFromDetailPage(page) {
  return page.evaluate(() => {
    const candidates = [];
    const pushText = (text) => {
      const value = String(text || "");
      if (value) candidates.push(value);
    };

    try {
      if (typeof window.loadPDF === "function") {
        pushText(String(window.loadPDF));
      }
    } catch {
      // Some deployments wrap document functions; continue with DOM/script scan.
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
        return new URL(directUrlMatch[0].replace(/&amp;/g, "&"), window.location.href).toString();
      }

      const documentPdfMatch = text.match(/loadDocumentPDF\s*\(\s*["']PackingManifest["']\s*,\s*["']?(\d{6,})["']?\s*\)/i);
      if (documentPdfMatch?.[1]) {
        return new URL(
          `PackingManifestPDF.jsp?key=${documentPdfMatch[1]}&OrderAssignment=&OrderAssignmentTYPE=`,
          window.location.href,
        ).toString();
      }
    }
    return "";
  }).catch(() => "");
}

async function openPackingManifestViewPdfMenuItem(page, config) {
  const deadline = Date.now() + extendPackingListWait(2500);
  const existingItem = await findVisibleViewPdfMenuItem(page, deadline);
  if (existingItem) {
    return existingItem;
  }

  const printPdfButton = page.locator('button[title="Print / PDF"], button').filter({ hasText: /Print\s*\/\s*PDF/i }).first();
  if (await isLocatorVisible(
    printPdfButton,
    Math.max(0, Math.min(extendPackingListWait(500), deadline - Date.now())),
  )) {
    await printPdfButton.click({
      timeout: Math.max(
        1,
        Math.min(
          Number(config.navigationTimeoutMs) || 30000,
          extendPackingListWait(800),
          deadline - Date.now(),
        ),
      ),
    });
    const viewPdf = await findVisibleViewPdfMenuItem(page, deadline);
    if (viewPdf) {
      return viewPdf;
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
      if (Date.now() >= deadline) break;
      const count = Math.min(await group.count().catch(() => 0), 12);
      for (let index = count - 1; index >= 0; index -= 1) {
        if (Date.now() >= deadline) break;
        const candidate = group.nth(index);
        if (!await isLocatorVisible(
          candidate,
          Math.max(0, Math.min(extendPackingListWait(120), deadline - Date.now())),
        )) {
          continue;
        }
        await candidate.click({
          timeout: Math.max(
            1,
            Math.min(
              Number(config.navigationTimeoutMs) || 30000,
              extendPackingListWait(600),
              deadline - Date.now(),
            ),
          ),
        }).catch(() => {});
        const menuItem = await findVisibleViewPdfMenuItem(page, deadline);
        if (menuItem) {
          return menuItem;
        }
      }
    }
  }

  throw new Error("未找到箱单详情页的 View PDF 下拉菜单项。");
}

async function findVisibleViewPdfMenuItem(
  page,
  deadline = Date.now() + extendPackingListWait(1200),
) {
  for (const root of [page, ...page.frames()]) {
    const candidates = [
      root.locator('a[href="javascript:loadPDF();"]').first(),
      root.locator('a[href*="loadPDF"]').filter({ hasText: /^View PDF$/i }).first(),
      root.locator('a[role="menuitem"], li[role="none"] a, a').filter({ hasText: /^View PDF$/i }).first(),
    ];
    for (const item of candidates) {
      if (Date.now() >= deadline) {
        return null;
      }
      if (await isLocatorVisible(
        item,
        Math.max(0, Math.min(extendPackingListWait(150), deadline - Date.now())),
      )) {
        return item;
      }
    }
  }
  return null;
}

function isLikelyPackingManifestPdfResponse(response) {
  const headers = response.headers();
  const contentType = String(headers["content-type"] || "").toLowerCase();
  const url = response.url().toLowerCase();
  return contentType.includes("pdf")
    || (url.includes("pdf") && (url.includes("packing") || url.includes("manifest") || url.includes("dyncon")));
}

async function clickPdfViewerSaveButton(page, config) {
  const deadline = Date.now() + extendPackingListWait(1500);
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
    if (Date.now() >= deadline) {
      break;
    }
    const locator = page.locator(selector).first();
    if (await isLocatorVisible(
      locator,
      Math.max(0, Math.min(extendPackingListWait(150), deadline - Date.now())),
    )) {
      await locator.click({
        timeout: Math.max(
          1,
          Math.min(
            Number(config.navigationTimeoutMs) || 30000,
            extendPackingListWait(500),
            deadline - Date.now(),
          ),
        ),
      }).catch(() => {});
      return true;
    }
  }
  return false;
}

async function triggerPdfViewerSaveDownload(page, config) {
  const deadline = Date.now() + extendPackingListWait(4500);
  const downloadPromise = page.waitForEvent("download", {
    timeout: Math.min(PACKING_MANIFEST_PDF_WAIT_MS, extendPackingListWait(5000)),
  }).catch(() => null);

  const clickedSave = await clickPdfViewerSaveButton(page, config);
  if (clickedSave) {
    const download = await Promise.race([
      downloadPromise,
      delay(Math.max(0, Math.min(extendPackingListWait(1200), deadline - Date.now()))).then(() => null),
    ]);
    if (download) {
      return download;
    }
  }

  await page.keyboard.press("Control+S").catch(() => {});
  let download = await Promise.race([
    downloadPromise,
    delay(Math.max(0, Math.min(extendPackingListWait(1200), deadline - Date.now()))).then(() => null),
  ]);
  if (download) {
    return download;
  }

  for (const point of (await buildPdfViewerSaveClickPoints(page)).slice(0, 2)) {
    if (Date.now() >= deadline) {
      break;
    }
    await page.mouse.click(point.x, point.y).catch(() => {});
    download = await Promise.race([
      downloadPromise,
      delay(Math.max(0, Math.min(extendPackingListWait(900), deadline - Date.now()))).then(() => null),
    ]);
    if (download) {
      return download;
    }
  }

  download = await Promise.race([
    downloadPromise,
    delay(Math.max(0, deadline - Date.now())).then(() => null),
  ]);
  return download;
}

async function waitForPdfViewerSurface(page, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const hasViewer = await page.evaluate(() => {
      const text = String(document.body?.innerText || "");
      return Boolean(document.querySelector('embed[type="application/pdf"], iframe[src*="pdf"], iframe[src*=".pdf"]'))
        || /This file has limited permissions|Reopen|View Permissions|Save|Download/i.test(text);
    }).catch(() => false);
    if (hasViewer) {
      return true;
    }
    await page.waitForTimeout(extendPackingListWait(250)).catch(() => {});
  }
  return false;
}

async function buildPdfViewerSaveClickPoints(page) {
  const viewport = page.viewportSize?.() || { width: 1280, height: 800 };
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
      x: Math.max(8, Math.min(Math.round(x), viewport.width - 8)),
      y: Math.max(8, Math.min(Math.round(y), viewport.height - 8)),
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
  add(viewport.width - 90, 118);
  add(viewport.width - 280, 118);
  add(1064, 118);
  add(1038, 118);
  return points;
}

async function findPdfEmbedSource(page, timeoutMs = extendPackingListWait(1000)) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const src = await page.locator('embed[type="application/pdf"], iframe[src*=".pdf"], iframe[src*="pdf"]')
      .first()
      .getAttribute("src", { timeout: extendPackingListWait(500) })
      .catch(() => "");
    if (src && src !== "about:blank") {
      return src;
    }
    await page.waitForTimeout(extendPackingListWait(300)).catch(() => {});
  }
  return "";
}

async function saveDownloadAs(download, filePath, fileName, source) {
  const saveResult = await waitForAsyncResult(
    () => download.saveAs(filePath),
    PACKING_MANIFEST_DOWNLOAD_SAVE_WAIT_MS,
  );
  if (saveResult.timedOut) {
    await Promise.race([
      Promise.resolve().then(() => download.cancel?.()).catch(() => {}),
      delay(extendPackingListWait(500)),
    ]);
    await unlink(filePath).catch(() => {});
    throw new Error(`浏览器保存箱单 PDF 超过 ${PACKING_MANIFEST_DOWNLOAD_SAVE_WAIT_MS}ms，已取消并快速重试：${fileName}`);
  }
  if (saveResult.error) {
    throw saveResult.error;
  }
  const buffer = await readFile(filePath);
  if (!isPdfBuffer(buffer)) {
    await unlink(filePath).catch(() => {});
    const preview = buffer.toString("utf8", 0, Math.min(buffer.length, 180));
    throw new Error(`浏览器保存的箱单文件不是有效 PDF：${fileName} ${preview}`);
  }
  return {
    fileName,
    filePath,
    downloadSource: source,
    size: buffer.length,
  };
}

async function trySavePackingManifestPdfResponse(options) {
  const {
    context,
    fileName,
    filePath,
    response,
  } = options;
  const bodyResult = await waitForAsyncResult(
    () => response.body(),
    PACKING_MANIFEST_RESPONSE_BODY_WAIT_MS,
  );
  if (bodyResult.timedOut) {
    return null;
  }
  if (bodyResult.error) {
    throw bodyResult.error;
  }
  const buffer = Buffer.from(bodyResult.value || []);
  if (isPdfBuffer(buffer)) {
    await writeFile(filePath, buffer);
    return {
      fileName,
      filePath,
      downloadSource: "pdf-response",
      pdfUrl: response.url(),
      size: buffer.length,
    };
  }

  const html = buffer.toString("utf8");
  const embeddedUrl = extractPdfUrlFromHtml(html, response.url());
  if (embeddedUrl) {
    return fetchAndSavePackingManifestPdfUrl({
      context,
      fileName,
      filePath,
      pdfUrl: embeddedUrl,
      source: "pdf-response-embed-src",
    });
  }
  return null;
}

async function fetchAndSavePackingManifestPdfUrl(options) {
  const {
    context,
    fileName,
    filePath,
    pdfUrl,
    referer = "",
    source,
  } = options;
  const response = await context.request.get(pdfUrl, {
    headers: {
      Accept: "application/pdf,application/octet-stream,*/*",
      ...(referer ? { Referer: referer } : {}),
    },
    timeout: Math.min(PACKING_MANIFEST_PDF_WAIT_MS, extendPackingListWait(8000)),
  }).catch(() => null);
  if (!response) {
    return null;
  }
  const bodyResult = await waitForAsyncResult(
    () => response.body(),
    PACKING_MANIFEST_RESPONSE_BODY_WAIT_MS,
  );
  if (bodyResult.timedOut) {
    return null;
  }
  if (bodyResult.error) {
    throw bodyResult.error;
  }
  const buffer = Buffer.from(bodyResult.value || []);
  if (!isPdfBuffer(buffer)) {
    return null;
  }
  await writeFile(filePath, buffer);
  return {
    fileName,
    filePath,
    downloadSource: source,
    pdfUrl,
    size: buffer.length,
  };
}

function extractPdfUrlFromHtml(html, baseUrl) {
  const patterns = [
    /\bsrc\s*=\s*["']([^"']+\.pdf[^"']*)["']/i,
    /\bsrc\s*=\s*["']([^"']*PackingManifestPDF\.jsp[^"']*)["']/i,
    /\bhref\s*=\s*["']([^"']*PackingManifestPDF\.jsp[^"']*)["']/i,
  ];
  for (const pattern of patterns) {
    const match = String(html || "").match(pattern);
    const rawUrl = match?.[1] ? htmlDecode(match[1]) : "";
    if (rawUrl && rawUrl !== "about:blank") {
      return new URL(rawUrl, baseUrl).toString();
    }
  }
  return "";
}

async function writePdfBuffer(filePath, buffer, sourceUrl) {
  if (!buffer?.length) {
    throw new Error(`PDF 响应为空：${sourceUrl || "unknown source"}`);
  }
  if (!isPdfBuffer(buffer)) {
    const preview = Buffer.from(buffer).toString("utf8", 0, Math.min(buffer.length, 180));
    throw new Error(`View PDF 返回内容不是 PDF：${sourceUrl || ""} ${preview}`);
  }
  await writeFile(filePath, buffer);
}

function isPdfBuffer(buffer) {
  return Buffer.from(buffer || []).subarray(0, 4).toString("utf8") === "%PDF";
}

async function readLocatorLinkInfo(locator) {
  return locator.evaluate((element) => ({
    href: element.href || element.getAttribute("href") || "",
    text: element.textContent?.replace(/\s+/g, " ").trim() || "",
  })).catch(() => ({
    href: "",
    text: "",
  }));
}

async function createPackingListHomeRequestSession(options) {
  const credentials = options.credentials || {};
  const config = options.config || {};
  const log = typeof options.log === "function" ? options.log : () => {};
  const runId = String(options.runId || "");
  const jar = createCookieJar();
  const loginOrigin = resolveLoginOrigin(config.loginUrl);
  const entryUrl = config.loginUrl || `${loginOrigin}/`;
  const loginUrl = new URL(INFORNEXUS_LOGIN_PATH, loginOrigin).toString();
  const homeUrl = new URL(INFORNEXUS_HOME_PATH, loginOrigin).toString();

  const entryResponse = await requestWithCookieJar(entryUrl, {
    headers: buildBrowserHeaders({
      accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    }),
    jar,
    redirect: "manual",
  });
  const entryHtml = await entryResponse.text().catch(() => "");

  const loginBody = buildLoginFormBody(credentials, entryHtml);
  const loginResponse = await requestWithCookieJar(loginUrl, {
    method: "POST",
    headers: buildBrowserHeaders({
      accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
      contentType: "application/x-www-form-urlencoded",
      origin: loginOrigin,
      referer: `${loginOrigin}/`,
    }),
    body: loginBody,
    jar,
    redirect: "manual",
  });

  const loginText = await loginResponse.text().catch(() => "");
  if (!hasRequiredInforNexusSessionCookies(jar)) {
    throw buildRequestLoginFailureError(loginResponse, loginText);
  }

  const location = loginResponse.headers.get("location") || "";
  const redirectedUrl = location ? new URL(location, loginUrl).toString() : homeUrl;
  await requestWithCookieJar(redirectedUrl, {
    headers: buildBrowserHeaders({
      accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      referer: `${loginOrigin}/`,
    }),
    jar,
    redirect: "manual",
  }).catch(() => null);

  const homeResponse = await requestWithCookieJar(homeUrl, {
    headers: buildBrowserHeaders({
      accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
      referer: redirectedUrl,
    }),
    jar,
    redirect: "manual",
  });
  const homeHtml = await homeResponse.text().catch(() => "");
  if (homeResponse.status >= 400 || (homeResponse.status >= 300 && homeResponse.status < 400)) {
    throw new Error(`Infor Nexus 主页请求失败：HTTP ${homeResponse.status}。${stripHtmlForMessage(homeHtml).slice(0, 240)}`);
  }
  if (isLikelyLoginPage(homeHtml)) {
    throw new Error("Infor Nexus 登录会话已失效：打开主页时返回登录页。请重新登录后再试。");
  }

  log("Packing List auto-download request login reached Infor Nexus home.", {
    runId,
    cookieNames: jar.names(),
    finalUrl: homeUrl,
  });

  return {
    cookieHeader: jar.header(),
    cookieJar: jar,
    cookieMap: jar.entries(),
    loginOrigin,
    sToken: jar.get("sToken"),
    finalUrl: homeUrl,
    title: "",
    method: "request-login",
    authMethod: "request-login",
  };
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

function canUseBrowserLoginFallback(options) {
  const engine = options.browserEngines?.[options.config?.browser] || options.browserEngines?.chromium;
  return Boolean(engine && typeof options.ensureLoggedIn === "function");
}

async function addRequestSessionCookiesToContext(context, requestSession, loginOrigin) {
  const cookieMap = requestSession?.cookieMap || {};
  const cookies = Object.entries(cookieMap)
    .filter(([name]) => String(name || "").trim())
    .map(([name, value]) => ({
      name: String(name).trim(),
      value: String(value ?? ""),
      url: loginOrigin,
    }));
  if (cookies.length > 0) {
    await context.addCookies(cookies);
  }
}

async function resolvePackingManifestPoInput(page, config) {
  const deadline = Date.now()
    + Math.min(Number(config.navigationTimeoutMs) || 30000, extendPackingListWait(4500));
  let lastError = "";

  while (Date.now() < deadline) {
    const roots = [page, ...page.frames()];
    for (const root of roots) {
      try {
        const input = await locatePackingManifestPoInputInFilterPanel(root);
        if (input) {
          return input;
        }
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error || "");
      }
    }
    await page.waitForTimeout(extendPackingListWait(100)).catch(() => {});
  }

  throw new Error(`未找到箱单页面的 PO Number(s) contains 输入框。${lastError ? `最后一次等待信息：${lastError}` : ""}`);
}

async function locatePackingManifestPoInputInFilterPanel(root) {
  const token = `tos-packing-list-po-input-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const found = await root.evaluate((marker) => {
    const searchRoot = document;
    const normalize = (value) => String(value || "").replace(/\s+/g, " ").trim();
    const visible = (element) => {
      if (!element) return false;
      const rect = element.getBoundingClientRect();
      const style = window.getComputedStyle(element);
      return rect.width > 0
        && rect.height > 0
        && style.visibility !== "hidden"
        && style.display !== "none";
    };
    const isTextInput = (element) => {
      if (!element || element.tagName !== "INPUT") return false;
      const type = String(element.getAttribute("type") || "text").toLowerCase();
      return type !== "hidden" && !element.disabled && visible(element);
    };
    const firstVisibleInput = (container) => Array
      .from(container.querySelectorAll("input"))
      .find(isTextInput);
    const isPoContainsLabel = (element) => {
      const text = normalize(element.textContent);
      return /PO Number\(s\)/i.test(text)
        && /\bcontains\b/i.test(text)
        && text.length <= 80
        && visible(element);
    };

    const labels = Array
      .from(searchRoot.querySelectorAll("label, span, div"))
      .filter(isPoContainsLabel)
      .filter((element) => !element.closest("table, thead, tbody, tr, th, td"))
      .sort((a, b) => {
        const ar = a.getBoundingClientRect();
        const br = b.getBoundingClientRect();
        return (ar.top - br.top) || (ar.left - br.left);
      });

    for (const label of labels) {
      let container = label;
      for (let depth = 0; container && depth < 5; depth += 1) {
        const insideInput = firstVisibleInput(container);
        if (insideInput) {
          insideInput.setAttribute("data-tos-packing-list-po-input", marker);
          return true;
        }
        container = container.parentElement;
      }

      const labelRect = label.getBoundingClientRect();
      const nearbyInput = Array
        .from(searchRoot.querySelectorAll("input"))
        .filter(isTextInput)
        .map((input) => ({
          input,
          rect: input.getBoundingClientRect(),
        }))
        .filter(({ rect }) => rect.top >= labelRect.top - 4 && rect.top - labelRect.bottom <= 90)
        .filter(({ rect }) => rect.right >= labelRect.left - 30 && rect.left <= labelRect.right + 380)
        .sort((a, b) => (a.rect.top - b.rect.top) || (a.rect.left - b.rect.left))[0]?.input;
      if (nearbyInput) {
        nearbyInput.setAttribute("data-tos-packing-list-po-input", marker);
        return true;
      }
    }

    return false;
  }, token).catch(() => false);

  if (!found) {
    return null;
  }
  const locator = root.locator(`input[data-tos-packing-list-po-input="${token}"]`).first();
  await locator.waitFor({
    state: "visible",
    timeout: extendPackingListWait(300),
  });
  return locator;
}

async function fillPackingManifestPoFilter(page, input, poNumber, config) {
  await input.click({
    timeout: Math.min(config.navigationTimeoutMs, extendPackingListWait(900)),
  }).catch(() => {});
  await input.press(process.platform === "darwin" ? "Meta+A" : "Control+A", {
    timeout: Math.min(Number(config.navigationTimeoutMs) || 30000, extendPackingListWait(800)),
  }).catch(() => {});
  await input.press("Backspace", {
    timeout: Math.min(Number(config.navigationTimeoutMs) || 30000, extendPackingListWait(800)),
  }).catch(() => {});
  await input.type(poNumber, {
    delay: 8,
    timeout: Math.min(Number(config.navigationTimeoutMs) || 30000, extendPackingListWait(1800)),
  }).catch(async () => {
    await input.fill(poNumber, {
      timeout: Math.min(Number(config.navigationTimeoutMs) || 30000, extendPackingListWait(1200)),
    });
  }).catch(async () => {
    await input.evaluate((element, value) => {
      element.focus();
      element.value = "";
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.value = value;
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
      element.blur();
    }, poNumber, { timeout: extendPackingListWait(1200) });
  });
  await dispatchInputEvents(input);
  await commitPackingManifestPoInput(input, page);

  const poValue = await verifyLocatorValueStable(input, poNumber, {
    label: `Packing List PO Number(s) ${poNumber}`,
    settleMs: extendPackingListWait(80),
    timeoutMs: extendPackingListWait(800),
  }).catch(async () => {
    await fillLocatorAndVerify(input, poNumber, {
      label: `Packing List PO Number(s) ${poNumber}`,
      settleMs: extendPackingListWait(80),
      timeoutMs: Math.min(Number(config.navigationTimeoutMs) || 30000, extendPackingListWait(1800)),
    });
    await dispatchInputEvents(input);
    await commitPackingManifestPoInput(input, page);
    return verifyLocatorValueStable(input, poNumber, {
      label: `Packing List PO Number(s) ${poNumber}`,
      settleMs: extendPackingListWait(80),
      timeoutMs: extendPackingListWait(800),
    });
  });
  const actualValue = poValue.actual;
  if (actualValue.trim() !== poNumber) {
    throw new Error(`箱单 PO Number(s) 输入框填入失败：期望 ${poNumber}，当前为 ${actualValue || "空值"}。`);
  }

  const resultFingerprintBeforeApply = await readPackingManifestResultsFingerprint(page);
  const responseState = {
    outcome: null,
    response: null,
  };
  const responsePromise = waitForFlexViewPost(
    page,
    Math.min(FLEX_VIEW_POST_WAIT_MS, extendPackingListWait(6000)),
  )
    .then(async (response) => {
      if (response) {
        responseState.response = response;
        responseState.outcome = await extractPackingManifestSearchOutcomeFromResponse(
          response,
          page.url(),
          poNumber,
        ).catch(() => null);
      }
      return response;
    });
  const freshnessOptions = {
    authoritativeOutcome: () => responseState.outcome,
    previousResultFingerprint: resultFingerprintBeforeApply,
  };
  let applyClicked = false;
  let earlyOutcome = null;
  try {
    applyClicked = await clickPackingManifestApplyButton(page, config);
  } catch (error) {
    earlyOutcome = await waitForPackingManifestSearchOutcome(
      page,
      poNumber,
      900,
      freshnessOptions,
    ).catch(() => null);
    const hasCurrentChip = await hasPackingManifestPoFilterChip(page, poNumber).catch(() => false);
    if (earlyOutcome?.notFound || earlyOutcome?.linkInfo?.href || hasCurrentChip) {
      applyClicked = true;
    } else {
      throw error;
    }
  }
  if (!applyClicked) {
    throw new Error("箱单页面精确 Apply 按钮点击失败。");
  }
  const firstOutcome = earlyOutcome
    || await waitForPackingManifestSearchOutcome(
      page,
      poNumber,
      PACKING_MANIFEST_APPLY_RESULT_FAST_WAIT_MS,
      freshnessOptions,
    ).catch(() => null);
  const outcome = (firstOutcome?.linkInfo?.href || firstOutcome?.notFound)
    ? firstOutcome
    : await waitForPackingManifestSearchOutcome(
      page,
      poNumber,
      PACKING_MANIFEST_RESULT_WAIT_MS,
      freshnessOptions,
    ).catch(() => firstOutcome);

  const response = responseState.response || await Promise.race([
    responsePromise,
    delay(extendPackingListWait(80)).then(() => null),
  ]).catch(() => null);
  if (response) {
    await waitForPageSettled(page, config);
  }
  const responseLinkInfo = responseState.outcome?.linkInfo
    || await extractPackingManifestResultLinkInfoFromResponse(response, page.url(), poNumber).catch(() => null);
  const filterApplied = Boolean(responseLinkInfo?.href)
    || (!outcome?.pendingApply
      && (Boolean(outcome?.notFound)
        || Boolean(outcome?.linkInfo?.href)
        || await hasPackingManifestPoFilterChip(page, poNumber)));

  return {
    applyClicked,
    flexViewPostObserved: Boolean(response),
    flexViewPostStatus: response?.status?.() || 0,
    flexViewPostUrl: response?.url?.() || "",
    filterApplied,
    inputValueAfterApply: actualValue,
    responseLinkInfo,
    searchOutcome: outcome,
  };
}

async function clickPackingManifestApplyButton(page, config) {
  const exactApplySelector = "button.btn.btn-primary[title='Apply'][data-buttonname='constraintApplyButton']";
  const directClicked = await clickExactApplyButtonInDom(page, exactApplySelector).catch(() => false);
  if (directClicked) {
    return true;
  }

  const deadline = Date.now()
    + Math.min(Number(config.navigationTimeoutMs) || 30000, extendPackingListWait(1200));
  let lastError = "";
  while (Date.now() < deadline) {
    for (const root of [page, ...page.frames()]) {
      const applyButtons = root.locator(exactApplySelector);
      const count = Math.min(await applyButtons.count().catch(() => 0), 8);
      for (let index = count - 1; index >= 0; index -= 1) {
        const applyButton = applyButtons.nth(index);
        try {
          await applyButton.click({
            force: true,
            timeout: extendPackingListWait(350),
          });
          return true;
        } catch (error) {
          lastError = error instanceof Error ? error.message : String(error || "");
        }
      }
      const textApplyButtons = root.locator("button.btn-primary, button").filter({ hasText: /^Apply$/ });
      const textCount = Math.min(await textApplyButtons.count().catch(() => 0), 10);
      for (let index = textCount - 1; index >= 0; index -= 1) {
        const applyButton = textApplyButtons.nth(index);
        try {
          await applyButton.click({
            force: true,
            timeout: extendPackingListWait(500),
          });
          return true;
        } catch (error) {
          lastError = error instanceof Error ? error.message : String(error || "");
        }
      }
      const applyText = root.getByText(/^Apply$/).last();
      try {
        await applyText.click({
          force: true,
          timeout: extendPackingListWait(500),
        });
        return true;
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error || "");
      }
    }
    await page.waitForTimeout(extendPackingListWait(80)).catch(() => {});
  }
  throw new Error(`未找到箱单页面精确 Apply 按钮：button.btn.btn-primary[title='Apply'][data-buttonname='constraintApplyButton']。${lastError ? `最后一次等待信息：${lastError}` : ""}`);
}

async function clickExactApplyButtonInDom(page, exactApplySelector) {
  for (const root of [page, ...page.frames()]) {
    const clicked = await root.evaluate((selector) => {
      const isVisible = (element) => {
        const style = window.getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        return style.display !== "none"
          && style.visibility !== "hidden"
          && Number(style.opacity || "1") > 0
          && rect.width > 0
          && rect.height > 0;
      };
      const normalize = (value) => String(value || "").replace(/\s+/g, " ").trim();
      const isClickable = (element) => {
        if (!element) return false;
        const tagName = String(element.tagName || "").toLowerCase();
        const className = String(element.className || "");
        const role = String(element.getAttribute?.("role") || "");
        return tagName === "button"
          || tagName === "a"
          || role === "button"
          || className.includes("btn");
      };
      const clickableAncestor = (element) => {
        let current = element;
        while (current && current !== document.documentElement) {
          if (isClickable(current)) return current;
          current = current.parentElement;
        }
        return element;
      };
      const clickElement = (element) => {
        if (!element || element.disabled) return false;
        element.scrollIntoView({ block: "center", inline: "center" });
        for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"]) {
          element.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
        }
        element.click();
        return true;
      };
      const isFilterApplyElement = (element) => {
        const text = normalize(element.textContent || element.value || element.getAttribute("aria-label") || element.getAttribute("title"));
        const className = String(element.className || "");
        if (text !== "Apply" || element.disabled || !isVisible(element)) return false;
        if (!className.includes("btn-primary") && !className.includes("primary")) return false;
        const container = element.closest(".popover, .dropdown, .modal, .dialog, .filter, .constraint, [role='dialog'], body");
        const containerText = normalize(container?.textContent || "");
        return /Filter/i.test(containerText) && /PO Number\(s\)/i.test(containerText);
      };
      const buttons = Array.from(document.querySelectorAll(selector));
      const button = buttons.find((candidate) => !candidate.disabled && isVisible(candidate))
        || Array.from(document.querySelectorAll("button, a, [role='button'], .btn, input[type='button'], input[type='submit'], span, div"))
          .find(isFilterApplyElement)
        || buttons.find((candidate) => !candidate.disabled)
        || null;
      if (button && clickElement(clickableAncestor(button))) {
        return true;
      }

      const filterContainers = Array.from(document.querySelectorAll(".popover, .dropdown, .modal, .dialog, .filter, .constraint, [role='dialog'], div"))
        .map((element) => ({
          element,
          rect: element.getBoundingClientRect(),
          text: normalize(element.textContent || ""),
        }))
        .filter(({ rect, text }) => rect.width > 250
          && rect.height > 180
          && rect.right > 0
          && rect.bottom > 0
          && rect.left < window.innerWidth
          && rect.top < window.innerHeight
          && /Filter/i.test(text)
          && /PO Number\(s\)/i.test(text)
          && /\bApply\b/i.test(text))
        .sort((a, b) => (a.rect.width * a.rect.height) - (b.rect.width * b.rect.height));

      for (const { rect } of filterContainers.slice(0, 3)) {
        const points = [
          { x: rect.right - 72, y: rect.bottom - 46 },
          { x: rect.right - 88, y: rect.bottom - 48 },
          { x: rect.right - 56, y: rect.bottom - 50 },
        ];
        for (const point of points) {
          const x = Math.max(8, Math.min(window.innerWidth - 8, point.x));
          const y = Math.max(8, Math.min(window.innerHeight - 8, point.y));
          const target = clickableAncestor(document.elementFromPoint(x, y));
          const targetText = normalize(target?.textContent || target?.value || target?.getAttribute?.("aria-label") || target?.getAttribute?.("title") || "");
          if (target && /Apply/i.test(targetText) && clickElement(target)) {
            return true;
          }
        }
      }
      return false;
    }, exactApplySelector).catch(() => false);
    if (clicked) {
      return true;
    }
  }
  return false;
}

export function isPackingManifestSearchResultFresh(options = {}) {
  const previousFingerprint = String(options.previousResultFingerprint || "");
  const currentFingerprint = String(options.currentResultFingerprint || "");
  return Boolean(currentFingerprint && currentFingerprint !== previousFingerprint);
}

async function readPackingManifestResultsFingerprint(page) {
  if (!page || page.isClosed?.()) {
    return "";
  }
  const fingerprints = [];
  const roots = [page, ...page.frames()];
  for (let index = 0; index < roots.length; index += 1) {
    const root = roots[index];
    const fingerprint = await root.evaluate(() => {
      const active = document.querySelector("#active") || document;
      const normalizeText = (value) => String(value || "").replace(/\s+/g, " ").trim();
      const resultTables = Array.from(active.querySelectorAll(".flexresults table"));
      const fallbackTables = Array.from(active.querySelectorAll("table")).filter((table) => (
        Boolean(table.querySelector("tr.noresults, a[href*='PageResolver.jsp'][href*='docType=PackingManifest'], a[href*='ManifestFolder?key=']"))
        || /Packing\s+List\s+Status/i.test(normalizeText(table.textContent))
      ));
      const surfaces = resultTables.length > 0
        ? resultTables
        : fallbackTables.length > 0
          ? fallbackTables
          : Array.from(active.querySelectorAll(".flexresults"));
      return surfaces.map((surface) => {
        const clone = surface.cloneNode(true);
        clone.querySelectorAll?.("#tos-packing-list-auto-download-badge, #tos-packing-list-auto-download-progress")
          ?.forEach((element) => element.remove());
        const text = normalizeText(clone.textContent || clone.innerText);
        const links = Array.from(clone.querySelectorAll?.("a[href]") || [])
          .map((anchor) => normalizeText(`${anchor.textContent || ""}|${anchor.getAttribute("href") || ""}`))
          .filter(Boolean);
        return `${text}::${links.join("|")}`;
      }).filter(Boolean).join("||");
    }).catch(() => "");
    if (fingerprint) {
      fingerprints.push(`${index}:${fingerprint}`);
    }
  }
  return fingerprints.join("\n--frame--\n");
}

async function waitForPackingManifestSearchOutcome(
  page,
  poNumber,
  timeoutMs = PACKING_MANIFEST_RESULT_WAIT_MS,
  options = {},
) {
  const deadline = Date.now() + Math.max(100, Number(timeoutMs) || PACKING_MANIFEST_RESULT_WAIT_MS);
  const freshnessRequired = Object.prototype.hasOwnProperty.call(options, "previousResultFingerprint");
  const previousResultFingerprint = String(options.previousResultFingerprint || "");
  const readOption = (value, fallback) => {
    try {
      return typeof value === "function" ? value() : value;
    } catch {
      return fallback;
    }
  };
  let lastOutcome = null;
  let expectedCandidateCount = 0;
  let stableDomSignature = "";
  let stableDomSince = 0;
  while (Date.now() < deadline) {
    const authoritativeOutcome = readOption(options.authoritativeOutcome, null);
    expectedCandidateCount = Math.max(
      expectedCandidateCount,
      Number(authoritativeOutcome?.responseCandidateCount) || 0,
      Number(authoritativeOutcome?.linkInfo?.responseCandidateCount) || 0,
    );
    if (authoritativeOutcome?.notFound) {
      return authoritativeOutcome;
    }
    if (
      authoritativeOutcome?.linkInfo?.href
      && !authoritativeOutcome.linkInfo.requiresDomConfirmation
      && expectedCandidateCount <= 1
    ) {
      return authoritativeOutcome;
    }
    for (const root of [page, ...page.frames()]) {
      const outcome = await readPackingManifestSearchOutcome(root, poNumber).catch(() => null);
      if (outcome?.notFound || outcome?.linkInfo?.href) {
        if (
          outcome?.linkInfo?.href
          && expectedCandidateCount > 1
          && Number(outcome?.matchingCandidateCount || 0) < expectedCandidateCount
        ) {
          lastOutcome = {
            pendingApply: true,
            poNumber: String(poNumber || "").trim(),
            reason: "waiting-for-all-result-rows",
            expectedCandidateCount,
            matchingCandidateCount: Number(outcome?.matchingCandidateCount || 0),
          };
          continue;
        }
        if (!freshnessRequired) {
          if (outcome?.linkInfo?.href) {
            const signature = [
              outcome.linkInfo.href,
              outcome.linkInfo.status || "",
              outcome.matchingCandidateCount || 0,
              outcome.pendingCandidateCount || 0,
            ].join("|");
            if (signature !== stableDomSignature) {
              stableDomSignature = signature;
              stableDomSince = Date.now();
              lastOutcome = outcome;
              continue;
            }
            if (Date.now() - stableDomSince < 120) {
              lastOutcome = outcome;
              continue;
            }
          }
          return outcome;
        }
        const currentResultFingerprint = await readPackingManifestResultsFingerprint(page);
        const fresh = isPackingManifestSearchResultFresh({
          previousResultFingerprint,
          currentResultFingerprint,
        });
        if (fresh) {
          const signature = [
            outcome.linkInfo?.href || "no-results",
            outcome.linkInfo?.status || "",
            outcome.matchingCandidateCount || 0,
            outcome.pendingCandidateCount || 0,
            currentResultFingerprint,
          ].join("|");
          if (outcome?.linkInfo?.href && signature !== stableDomSignature) {
            stableDomSignature = signature;
            stableDomSince = Date.now();
            lastOutcome = outcome;
            continue;
          }
          if (outcome?.linkInfo?.href && Date.now() - stableDomSince < 120) {
            lastOutcome = outcome;
            continue;
          }
          return {
            ...outcome,
            resultFingerprintChanged: Boolean(
              currentResultFingerprint
                && currentResultFingerprint !== previousResultFingerprint,
            ),
            resultFreshnessSource: "result-fingerprint-changed",
          };
        }
        lastOutcome = {
          pendingApply: true,
          poNumber: String(poNumber || "").trim(),
          reason: "result-not-refreshed",
          staleOutcomeReason: outcome.reason || outcome.linkInfo?.source || "stale-result",
        };
        continue;
      }
      if (outcome?.pendingApply) {
        lastOutcome = outcome;
      }
    }
    await page.waitForTimeout(extendPackingListWait(60)).catch(() => {});
  }
  return lastOutcome;
}

async function hasPackingManifestPoFilterChip(page, poNumber) {
  const expected = String(poNumber || "").trim();
  if (!expected) return false;
  const pattern = new RegExp(`PO\\s*Number\\(s\\)\\s*contains\\s*${escapeRegExp(expected)}`, "i");
  for (const root of [page, ...page.frames()]) {
    const text = await root.locator("body").first().innerText({
      timeout: extendPackingListWait(500),
    }).catch(() => "");
    if (text.includes(expected) && pattern.test(text)) {
      return true;
    }
  }
  return false;
}

async function dispatchInputEvents(input) {
  await input.evaluate((element) => {
    element.focus();
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new KeyboardEvent("keyup", { key: "0", bubbles: true, cancelable: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    element.dispatchEvent(new FocusEvent("blur", { bubbles: true }));
  }, undefined, { timeout: extendPackingListWait(600) }).catch(() => {});
}

async function commitPackingManifestPoInput(input, page) {
  await input.press("Tab", { timeout: extendPackingListWait(800) }).catch(async () => {
    await input.evaluate((element) => {
      element.blur();
    }, undefined, { timeout: extendPackingListWait(600) }).catch(() => {});
  });
  await page.waitForTimeout(extendPackingListWait(80)).catch(() => {});
}

function waitForFlexViewPost(page, timeoutMs) {
  return page.waitForResponse((response) => {
    const request = response.request();
    return request.method() === "POST" && response.url().includes(FLEX_VIEW_RPC_PATH);
  }, {
    timeout: timeoutMs,
  }).catch(() => null);
}

async function waitForPageSettled(page, config) {
  await page.waitForLoadState("domcontentloaded", {
    timeout: Math.min(Number(config.navigationTimeoutMs) || 30000, extendPackingListWait(5000)),
  }).catch(() => {});
  await page.waitForTimeout(extendPackingListWait(80)).catch(() => {});
}

async function isBrowserLoginPage(page) {
  const url = page.url();
  if (/\/login\.jsp(?:[?#]|$)/i.test(url)) {
    return true;
  }
  return page.evaluate(() => {
    const text = document.body?.innerText || "";
    return /User\s*ID|Password|Log\s*In/i.test(text)
      && /login\.jsp|e-Identity|Access Code/i.test(document.documentElement?.innerHTML || "");
  }).catch(() => false);
}

async function needsInforNexusLogin(page) {
  const url = String(page.url() || "");
  if (/___bounce=1/i.test(url)) {
    return true;
  }
  return isBrowserLoginPage(page);
}

async function isLocatorVisible(locator, timeoutMs) {
  try {
    await locator.waitFor({ state: "visible", timeout: timeoutMs });
    return true;
  } catch {
    return false;
  }
}

function delay(timeoutMs) {
  return new Promise((resolve) => {
    setTimeout(resolve, timeoutMs);
  });
}

async function waitForAsyncResult(operation, timeoutMs) {
  const operationResult = Promise.resolve()
    .then(operation)
    .then(
      (value) => ({ value, error: null, timedOut: false }),
      (error) => ({ value: undefined, error, timedOut: false }),
    );
  let timeoutId;
  const timeoutResult = new Promise((resolve) => {
    timeoutId = setTimeout(() => resolve({
      value: undefined,
      error: null,
      timedOut: true,
    }), Math.max(0, Number(timeoutMs) || 0));
  });
  const result = await Promise.race([operationResult, timeoutResult]);
  clearTimeout(timeoutId);
  return result;
}

function sanitizeFileName(value) {
  return String(value || "")
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
}

async function nextAvailableFileName(directory, fileName) {
  const parsed = path.parse(fileName);
  let candidate = fileName;
  let index = 1;
  while (await fileExists(path.join(directory, candidate))) {
    candidate = `${parsed.name}-${index}${parsed.ext}`;
    index += 1;
  }
  return candidate;
}

async function fileExists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function setRunProgress(activeRun, patch) {
  if (!activeRun || typeof activeRun !== "object") {
    return;
  }
  activeRun.progress = {
    ...(activeRun.progress || {}),
    ...(patch || {}),
    updatedAt: new Date().toISOString(),
  };
}

function resolveLoginOrigin(loginUrl) {
  try {
    const parsed = new URL(loginUrl || "https://network.infornexus.com");
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return "https://network.infornexus.com";
  }
}

function buildLoginFormBody(credentials, loginPageHtml = "") {
  const discoveredFields = extractLoginFormFields(loginPageHtml);
  const form = new URLSearchParams(discoveredFields);
  const username = String(credentials?.username || "");
  const password = String(credentials?.password || "");
  const usernameFields = findLoginFieldNames(discoveredFields, {
    fallback: ["username", "userName", "userId", "login", "j_username"],
    pattern: /(^|_)(user(name|id)?|login|j_username)$/i,
  });
  const passwordFields = findLoginFieldNames(discoveredFields, {
    fallback: ["password", "j_password"],
    pattern: /(password|j_password|passwd|pwd)$/i,
  });

  for (const field of usernameFields) {
    form.set(field, username);
  }
  for (const field of passwordFields) {
    form.set(field, password);
  }
  form.set("Login", "Log In");
  form.set("submit", "Log In");
  return form.toString();
}

function extractLoginFormFields(html) {
  const fields = [];
  const inputPattern = /<input\b[^>]*>/gi;
  const matches = String(html || "").match(inputPattern) || [];
  for (const inputHtml of matches) {
    const name = readHtmlAttribute(inputHtml, "name");
    if (!name) continue;
    const value = readHtmlAttribute(inputHtml, "value");
    fields.push([name, value]);
  }
  return fields;
}

function readHtmlAttribute(html, name) {
  const pattern = new RegExp(`\\b${escapeRegExp(name)}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i");
  const match = String(html || "").match(pattern);
  if (!match) return "";
  return htmlDecode(match[2] ?? match[3] ?? match[4] ?? "");
}

function htmlDecode(value) {
  return String(value || "")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function findLoginFieldNames(discoveredFields, options) {
  const names = discoveredFields
    .map(([name]) => String(name || ""))
    .filter((name) => options.pattern.test(name));
  const merged = [...names, ...(options.fallback || [])];
  return Array.from(new Set(merged.filter(Boolean)));
}

function buildBrowserHeaders(options = {}) {
  const headers = {
    Accept: options.accept || "*/*",
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8,en-GB;q=0.7,en-US;q=0.6",
    "Cache-Control": "max-age=0",
    "User-Agent": DEFAULT_USER_AGENT,
    "Upgrade-Insecure-Requests": "1",
  };

  if (options.contentType) {
    headers["Content-Type"] = options.contentType;
  }
  if (options.origin) {
    headers.Origin = options.origin;
  }
  if (options.referer) {
    headers.Referer = options.referer;
  }
  return headers;
}

async function requestWithCookieJar(url, options = {}) {
  const jar = options.jar;
  const headers = {
    ...(options.headers || {}),
  };
  const cookieHeader = jar?.header?.() || "";
  if (cookieHeader) {
    headers.Cookie = cookieHeader;
  }

  const configuredTimeoutMs = Number(options.timeoutMs);
  const timeoutMs = Number.isFinite(configuredTimeoutMs)
    ? Math.max(1000, Math.min(10000, configuredTimeoutMs))
    : PACKING_MANIFEST_HTTP_REQUEST_WAIT_MS;
  const controller = new AbortController();
  const abortFromParent = () => controller.abort(options.signal?.reason);
  if (options.signal?.aborted) {
    abortFromParent();
  } else {
    options.signal?.addEventListener?.("abort", abortFromParent, { once: true });
  }
  const timeoutId = setTimeout(() => controller.abort(
    new Error(`Infor Nexus request timed out after ${timeoutMs}ms`),
  ), timeoutMs);
  try {
    const response = await fetch(url, {
      method: options.method || "GET",
      headers,
      body: options.body,
      redirect: options.redirect || "manual",
      signal: controller.signal,
    });
    jar?.storeFromHeaders?.(response.headers);
    return response;
  } finally {
    clearTimeout(timeoutId);
    options.signal?.removeEventListener?.("abort", abortFromParent);
  }
}

function createCookieJar() {
  const cookies = new Map();

  return {
    set(name, value) {
      const cookieName = String(name || "").trim();
      if (!cookieName) return;
      cookies.set(cookieName, String(value ?? ""));
    },
    get(name) {
      return cookies.get(name) || "";
    },
    has(name) {
      return cookies.has(name);
    },
    header() {
      return Array.from(cookies.entries())
        .map(([name, value]) => `${name}=${value}`)
        .join("; ");
    },
    names() {
      return Array.from(cookies.keys());
    },
    entries() {
      return Object.fromEntries(cookies.entries());
    },
    storeFromHeaders(headers) {
      for (const value of readSetCookieHeaders(headers)) {
        const parsed = parseSetCookie(value);
        if (parsed?.name) {
          cookies.set(parsed.name, parsed.value);
        }
      }
    },
  };
}

function readSetCookieHeaders(headers) {
  if (!headers) return [];
  if (typeof headers.getSetCookie === "function") {
    return headers.getSetCookie();
  }

  const raw = headers.get("set-cookie");
  if (!raw) return [];
  return splitCombinedSetCookieHeader(raw);
}

function splitCombinedSetCookieHeader(value) {
  const parts = [];
  let current = "";
  let inExpires = false;

  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    const tail = value.slice(index, index + 8).toLowerCase();
    if (tail === "expires=") {
      inExpires = true;
    }
    if (inExpires && char === ";") {
      inExpires = false;
    }
    if (!inExpires && char === "," && /\s*[^=;,\s]+=/.test(value.slice(index + 1, index + 80))) {
      if (current.trim()) parts.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }

  if (current.trim()) parts.push(current.trim());
  return parts;
}

function parseSetCookie(value) {
  const firstPart = String(value || "").split(";")[0] || "";
  const separatorIndex = firstPart.indexOf("=");
  if (separatorIndex <= 0) return null;
  return {
    name: firstPart.slice(0, separatorIndex).trim(),
    value: firstPart.slice(separatorIndex + 1).trim(),
  };
}

function hasRequiredInforNexusSessionCookies(jar) {
  return Boolean(jar?.has?.("userToken") && jar?.has?.("JSESSIONID"));
}

function buildRequestLoginFailureError(response, html) {
  if (isAccessCodeChallengePage(html)) {
    return new Error("Infor Nexus 登录需要 Access Code：账号进入 e-Identity 验证流程。请检查 User ID / Password 是否正确，或联系管理员确认账号权限。");
  }
  if (isLikelyLoginPage(html)) {
    return new Error("Infor Nexus 登录失败：登录请求返回登录页，未建立下载会话。请检查 User ID / Password，或确认账号是否需要 Access Code。");
  }
  const status = Number(response?.status || 0);
  if (status >= 400) {
    return new Error(`Infor Nexus 登录请求失败：HTTP ${status}。${stripHtmlForMessage(html).slice(0, 160)}`);
  }
  return new Error("Infor Nexus 登录未建立下载会话：缺少 userToken/JSESSIONID cookies。请重新登录，或联系管理员确认账号状态。");
}

function isLikelyLoginPage(html) {
  const normalized = String(html || "").toLowerCase();
  return normalized.includes("login.jsp")
    && normalized.includes("password")
    && !normalized.includes("homepage.jsp");
}

function isAccessCodeChallengePage(html) {
  const text = stripHtmlForMessage(html);
  return /Access Code/i.test(text)
    && /(e-Identity|without providing an Access Code|required to log in)/i.test(text);
}

function stripHtmlForMessage(value) {
  return String(value || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeRegExp(value) {
  return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
