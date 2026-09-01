import { readFile } from "node:fs/promises";
import { createPackingListDispatchAutomationRequestSession } from "./request-session.mjs";
import {
  ensureDispatchLoggedIn,
  formatDispatchPageState,
  inspectInforNexusPageState,
  needsDispatchLogin,
} from "./login.mjs";
import { showPackingListAutomationBadge } from "./progress-overlay.mjs";

export const GOODS_DISPATCH_WORKFLOW_ID = "goods-dispatch-preview-validate-approve";
export const GOODS_DISPATCH_WORKFLOW_VERSION = 2;
export const GOODS_DISPATCH_PO_FILTER_LABEL_PATTERN = /^PO\s*Number\(s\)(?:\s+contains)?$/i;

const INFOR_NEXUS_HOME_PATH = "/en/trade/Homepage.jsp?nav=Homenav";
const GOODS_DISPATCH_VIEW_PATH = "/en/trade/GoodsDispatchView.jsp";
const GOODS_DISPATCH_NAV_SELECTOR = "#navmenu__inprogressgoodsdispatch";
const DEFAULT_NAVIGATION_TIMEOUT_MS = 30000;
const SEARCH_RESULT_TIMEOUT_MS = 8000;
const GOODS_DISPATCH_APPROVE_TRANSITION_TIMEOUT_MS = 12000;
const GOODS_DISPATCH_CONFIRMATION_TIMEOUT_MS = 6000;

export async function runGoodsDispatchApprovalWorkflow(options) {
  const prepared = prepareGoodsDispatchApprovalRun(options);
  const requestSession = await createPackingListDispatchAutomationRequestSession({
    ...options,
    groups: prepared.groups,
  });
  const session = await openGoodsDispatchBrowserSession({
    ...options,
    allGroups: prepared.allGroups,
    groups: prepared.groups,
    initialGroupResults: prepared.resumePlan.previousGroupResults,
    requestSession,
  });
  let groupResults = [...prepared.resumePlan.previousGroupResults];

  try {
    for (let groupIndex = 0; groupIndex < prepared.groups.length; groupIndex += 1) {
      const group = prepared.groups[groupIndex];
      let groupResult;
      try {
        groupResult = await processGoodsDispatchGroup({
          ...options,
          completedOffset: prepared.resumePlan.previousGroupResults.filter((item) => item?.ok).length,
          group,
          groupIndex,
          groupTotal: prepared.allGroups.length,
          session,
        });
      } catch (error) {
        groupResult = buildFailedGroupResult(group, error);
        options.log?.("Goods Dispatch group failed.", {
          runId: options.activeRun?.runId,
          no: group?.no || "",
          message: groupResult.error,
        });
      }

      groupResults = mergeGoodsDispatchGroupResults(prepared.allGroups, [...groupResults, groupResult]);
      updateDispatchProgress(options.activeRun, prepared.allGroups, groupResults, {
        phase: groupResult.ok ? "记录 Dispatch 结果" : "Dispatch 单据处理失败",
        message: buildGroupProgressMessage(groupResult),
        currentPackingListNumbers: [group?.no || ""].filter(Boolean),
        currentPoNumbers: group?.poNumbers?.slice(0, 1) || [],
      });
      await persistGoodsDispatchCheckpoint(options, {
        allGroups: prepared.allGroups,
        groupResult: groupResults.find((item) => item?.no === groupResult?.no) || groupResult,
        groupResults,
        message: buildGroupProgressMessage(groupResult),
        status: "running",
      });
    }

    const orderedResults = mergeGoodsDispatchGroupResults(prepared.allGroups, groupResults);
    const result = buildGoodsDispatchApprovalResult({
      ...options,
      authMethod: session.authMethod,
      dispatchNavClicked: session.dispatchNavClicked,
      finalUrl: safePageUrl(options, session.page),
      generatedAt: prepared.generatedAt,
      groupResults: orderedResults,
      homeOpened: true,
      resumeMode: prepared.resumeMode,
      totalGroups: prepared.allGroups,
      workbook: options.workbook,
    });
    updateDispatchProgress(options.activeRun, prepared.allGroups, orderedResults, {
      phase: result.ok ? "completed" : "partial",
      message: result.message,
      currentPackingListNumbers: [],
      currentPoNumbers: [],
    });
    result.progress = options.activeRun?.progress || result.progress;
    return result;
  } catch (error) {
    await persistGoodsDispatchCheckpoint(options, {
      allGroups: prepared.allGroups,
      groupResults: mergeGoodsDispatchGroupResults(prepared.allGroups, groupResults),
      message: error instanceof Error ? error.message : String(error || "Dispatch 自动化已中断。"),
      status: "interrupted",
    });
    throw error;
  } finally {
    await session.context?.close().catch(() => {});
    await session.browser?.close().catch(() => {});
  }
}

export function prepareGoodsDispatchApprovalRun(options) {
  const groups = Array.isArray(options.workbook?.groups) ? options.workbook.groups : [];
  if (groups.length === 0) {
    const error = new Error("Dispatch 自动化 Excel 中没有可用于查询的 PO 号和单号。");
    error.statusCode = 400;
    throw error;
  }
  const resumePlan = buildGoodsDispatchResumePlan({
    checkpoint: options.resumeCheckpoint || options.checkpoint?.snapshot || options.checkpoint,
    groups,
    mode: options.resumeMode,
  });
  const generatedAt = new Date().toISOString();
  updateDispatchProgress(options.activeRun, groups, resumePlan.skippedGroupResults, {
    phase: "初始化 Dispatch 自动化",
    message: `已读取 ${groups.length} 个单号，准备处理 ${resumePlan.groups.length} 个。`,
    pendingGroupCount: resumePlan.groups.length,
    skippedGroupCount: resumePlan.skippedGroupResults.length,
    currentPackingListNumbers: [resumePlan.groups[0]?.no || ""].filter(Boolean),
    currentPoNumbers: resumePlan.groups[0]?.poNumbers?.slice(0, 1) || [],
  });
  return {
    allGroups: groups,
    generatedAt,
    groups: resumePlan.groups,
    resumeMode: resumePlan.mode,
    resumePlan,
    skippedGroupResults: resumePlan.skippedGroupResults,
  };
}

export function buildGoodsDispatchResumePlan({ checkpoint, groups, mode }) {
  const normalizedMode = normalizeResumeMode(mode || checkpoint?.mode);
  const isCurrentWorkflow = checkpoint?.workflowId === GOODS_DISPATCH_WORKFLOW_ID
    && Number(checkpoint?.workflowVersion || 0) >= GOODS_DISPATCH_WORKFLOW_VERSION;
  if (!isCurrentWorkflow || normalizedMode === "new" || normalizedMode === "restart") {
    return {
      mode: normalizedMode,
      groups,
      previousGroupResults: [],
      skippedGroupResults: [],
    };
  }

  const previousGroupResults = Array.isArray(checkpoint?.groupResults)
    ? checkpoint.groupResults.filter(isGoodsDispatchGroupResult)
    : [];
  const items = Array.isArray(checkpoint?.items)
    ? checkpoint.items.filter((item) => item && typeof item === "object")
    : [];
  const successfulNos = new Set();
  const failedNos = new Set();
  for (const item of items) {
    const no = String(item?.no || item?.groupKey || "").trim();
    const status = String(item?.status || "").trim().toLowerCase();
    if (!no) continue;
    if (status === "success") successfulNos.add(no);
    if (["failed", "error", "interrupted"].includes(status)) failedNos.add(no);
  }
  for (const result of previousGroupResults) {
    const no = String(result?.no || "").trim();
    if (!no) continue;
    if (result.ok) successfulNos.add(no);
    else failedNos.add(no);
  }

  const skippedGroupResults = previousGroupResults
    .filter((item) => item?.ok && successfulNos.has(String(item?.no || "").trim()))
    .map((item) => ({ ...item, resumedFromCheckpoint: true }));
  const runnableGroups = groups.filter((group) => {
    const no = String(group?.no || "").trim();
    if (!no) return true;
    if (normalizedMode === "retry-failed") return failedNos.has(no);
    return !successfulNos.has(no);
  });
  return {
    mode: normalizedMode,
    groups: runnableGroups,
    previousGroupResults,
    skippedGroupResults,
  };
}

export function buildGoodsDispatchApprovalResult(options) {
  const groupResults = Array.isArray(options.groupResults) ? options.groupResults : [];
  const failedDispatches = groupResults.filter((item) => item?.ok === false);
  const foundDispatches = groupResults.filter((item) => item?.found === true);
  const notFoundDispatches = groupResults.filter((item) => item?.found === false);
  const validateClickedCount = groupResults.filter((item) => item?.validateClicked === true).length;
  const approveClickedCount = groupResults.filter((item) => item?.approveClicked === true).length;
  const completedDispatchCount = groupResults.filter((item) => item?.ok === true).length;
  const totalDispatchCount = Array.isArray(options.totalGroups) ? options.totalGroups.length : groupResults.length;
  const ok = failedDispatches.length === 0 && groupResults.length >= totalDispatchCount;
  const message = buildCompletionMessage({
    approveClickedCount,
    failedCount: failedDispatches.length,
    notFoundCount: notFoundDispatches.length,
    totalCount: totalDispatchCount,
    validateClickedCount,
  });
  return {
    ok,
    statusCode: ok ? 200 : 207,
    runId: options.activeRun?.runId || "",
    generatedAt: new Date().toISOString(),
    startedAt: options.generatedAt || "",
    automationImplemented: true,
    inputMode: "packing-list-dispatch-automation",
    workflowId: GOODS_DISPATCH_WORKFLOW_ID,
    workflowVersion: GOODS_DISPATCH_WORKFLOW_VERSION,
    inputFileName: options.inputFileName || options.workbook?.inputFileName || "",
    sheetName: options.workbook?.sheetName || "",
    authMethod: options.authMethod || "",
    homeOpened: Boolean(options.homeOpened),
    dispatchesOpened: true,
    dispatchNavClicked: Boolean(options.dispatchNavClicked),
    finalUrl: options.finalUrl || "",
    message,
    resumeMode: normalizeResumeMode(options.resumeMode),
    totalDispatchCount,
    totalGroupCount: totalDispatchCount,
    totalPoCount: Array.isArray(options.workbook?.poNumbers) ? options.workbook.poNumbers.length : 0,
    processedDispatchCount: groupResults.length,
    completedDispatchCount,
    failedDispatchCount: failedDispatches.length,
    foundDispatchCount: foundDispatches.length,
    notFoundDispatchCount: notFoundDispatches.length,
    validateClickedCount,
    approveClickedCount,
    groupResults,
    failedDispatches,
    progress: options.activeRun?.progress || null,
  };
}

export async function persistGoodsDispatchCheckpoint(options, input = {}) {
  const checkpointConfig = options?.checkpoint;
  if (!checkpointConfig?.enabled || !checkpointConfig.backendBaseUrl || !checkpointConfig.batchId) {
    return { enabled: false, ok: false, storedFiles: [] };
  }
  const allGroups = Array.isArray(input.allGroups) ? input.allGroups : [];
  const groupResults = Array.isArray(input.groupResults) ? input.groupResults : [];
  const result = input.result && typeof input.result === "object" ? input.result : null;
  const checkpoint = buildGoodsDispatchCheckpointSnapshot({
    allGroups,
    groupResults,
    message: input.message || result?.message || "",
    mode: checkpointConfig.mode || options.resumeMode || "continue",
    result,
    status: input.status || "running",
  });
  const payload = {
    runId: checkpointConfig.runId || options?.activeRun?.runId || "",
    attemptId: checkpointConfig.attemptId || "",
    mode: checkpointConfig.mode || options.resumeMode || "continue",
    status: input.status || "running",
    message: input.message || result?.message || "",
    checkpoint,
    groupResult: input.groupResult || null,
    result,
    files: await buildCheckpointFiles(input.files),
  };
  const url = resolveGoodsDispatchCheckpointUrl(checkpointConfig);
  try {
    const headers = { "Content-Type": "application/json" };
    const checkpointToken = String(checkpointConfig.checkpointToken || "").trim();
    if (checkpointToken) {
      headers["X-TOS-Automation-Checkpoint-Token"] = checkpointToken;
    }
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    });
    const raw = await response.text().catch(() => "");
    const responsePayload = raw ? JSON.parse(raw) : null;
    if (!response.ok) {
      throw new Error(`checkpoint HTTP ${response.status}: ${raw.slice(0, 300)}`);
    }
    return {
      enabled: true,
      ok: true,
      batch: responsePayload?.batch || null,
      storedFiles: Array.isArray(responsePayload?.storedFiles) ? responsePayload.storedFiles : [],
    };
  } catch (error) {
    options.log?.("Goods Dispatch checkpoint persistence failed.", {
      batchId: checkpointConfig.batchId,
      attemptId: checkpointConfig.attemptId,
      message: error instanceof Error ? error.message : String(error || ""),
    });
    return {
      enabled: true,
      ok: false,
      error: error instanceof Error ? error.message : String(error || ""),
      storedFiles: [],
    };
  }
}

function resolveGoodsDispatchCheckpointUrl(checkpointConfig) {
  const backendBaseUrl = String(checkpointConfig.backendBaseUrl || "").replace(/\/+$/, "");
  let parsed;
  try {
    parsed = new URL(backendBaseUrl);
  } catch {
    throw new Error("Dispatch checkpoint 后端地址必须是绝对 HTTP(S) URL。");
  }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error("Dispatch checkpoint 后端地址必须是绝对 HTTP(S) URL。");
  }
  const checkpointPath = String(checkpointConfig.checkpointPath || "").trim();
  if (!checkpointPath) {
    return `${backendBaseUrl}/api/automation/packing-list-dispatch-automation/batches/${encodeURIComponent(checkpointConfig.batchId)}/checkpoint`;
  }
  if (
    !checkpointPath.startsWith("/api/automation-executor/")
    || !checkpointPath.endsWith("/checkpoint")
    || checkpointPath.includes("?")
    || checkpointPath.includes("#")
    || checkpointPath.includes("\\")
  ) {
    throw new Error("Dispatch checkpoint 执行器路径不受信任。");
  }
  return `${backendBaseUrl}${checkpointPath}`;
}

export function buildGoodsDispatchCheckpointSnapshot({ allGroups, groupResults, message, mode, result, status }) {
  const resultByNo = new Map();
  for (const groupResult of groupResults || []) {
    const no = String(groupResult?.no || "").trim();
    if (no) resultByNo.set(no, groupResult);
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
      found: groupResult.found,
      validateClicked: groupResult.validateClicked,
      approveClicked: groupResult.approveClicked,
      updatedAt: groupResult.finishedAt || new Date().toISOString(),
    };
  });
  const completedCount = items.filter((item) => item.status === "success").length;
  const failedCount = items.filter((item) => item.status === "failed").length;
  const totalCount = items.length;
  return {
    workflowId: GOODS_DISPATCH_WORKFLOW_ID,
    workflowVersion: GOODS_DISPATCH_WORKFLOW_VERSION,
    mode: normalizeResumeMode(mode),
    status: status || (result?.ok ? "success" : (failedCount > 0 ? "partial" : "running")),
    message: message || "",
    totalCount,
    completedCount,
    failedCount,
    pendingCount: Math.max(0, totalCount - completedCount - failedCount),
    items,
    groupResults,
    result,
    updatedAt: new Date().toISOString(),
  };
}

async function openGoodsDispatchBrowserSession(options) {
  const {
    activeRun,
    browserEngines,
    buildVisibleBrowserLaunchOptions,
    config,
    credentials,
    groups,
    allGroups = groups,
    headless,
    initialGroupResults = [],
    log = () => {},
    requestSession,
  } = options;
  const engine = browserEngines?.[config.browser] || browserEngines?.chromium;
  if (!engine) {
    throw new Error("Dispatch 自动化无法打开浏览器：未找到可用 Playwright 浏览器引擎。");
  }
  const loginOrigin = requestSession?.loginOrigin || resolveLoginOrigin(config.loginUrl);
  const homeUrl = new URL(INFOR_NEXUS_HOME_PATH, loginOrigin).toString();
  const goodsDispatchUrl = new URL(GOODS_DISPATCH_VIEW_PATH, loginOrigin).toString();
  let authMethod = requestSession?.authMethod || "request-login";
  const navigationTimeoutMs = getNavigationTimeout(config);
  const progressGroups = Array.isArray(allGroups) ? allGroups : groups;
  const launchOptions = {
    slowMo: Number(config.goodsDispatchSlowMo ?? config.packingListSlowMo ?? 0),
    ...(config.launchOptions && typeof config.launchOptions === "object" ? config.launchOptions : {}),
    headless: toBoolean(headless, config.headless),
  };
  const browserLaunchOptions = typeof buildVisibleBrowserLaunchOptions === "function"
    ? buildVisibleBrowserLaunchOptions(launchOptions, config.browser)
    : launchOptions;
  let browser;
  let context;
  let page;
  try {
    browser = await engine.launch(browserLaunchOptions);
    context = await browser.newContext({ viewport: null, acceptDownloads: false });
    await addRequestSessionCookiesToContext(context, requestSession, loginOrigin);
    page = await context.newPage();
    page.setDefaultTimeout(navigationTimeoutMs);
    page.setDefaultNavigationTimeout(navigationTimeoutMs);
    updateDispatchProgress(activeRun, progressGroups, initialGroupResults, {
      phase: "登录 Infor Nexus",
      message: "正在打开 Infor Nexus 主页。",
    });
    await showPackingListAutomationBadge(page, "正在打开 Infor Nexus 主页", {
      phase: "open-home",
      totalCount: progressGroups.length,
      completedCount: initialGroupResults.filter((item) => item?.ok).length,
    });
    await page.goto(homeUrl, { waitUntil: "domcontentloaded", timeout: navigationTimeoutMs });
    await waitForPageSettled(page, config);
    if (requestSession?.forceBrowserLogin || await needsDispatchLogin(page)) {
      authMethod = "browser-login-fallback";
      log("Dispatch request session did not reach the home shell; starting Packing List compatible browser login.", {
        runId: activeRun?.runId,
        requestLoginError: requestSession?.requestLoginError || "",
        url: page.url(),
      });
      await page.goto(config.loginUrl || `${loginOrigin}/`, {
        waitUntil: "domcontentloaded",
        timeout: navigationTimeoutMs,
      });
      await ensureDispatchLoggedIn(page, credentials, {
        log,
        timeoutMs: navigationTimeoutMs,
      });
      if (Number(config.postLoginWaitMs) > 0) {
        await page.waitForTimeout(Math.min(Number(config.postLoginWaitMs), 1500)).catch(() => {});
      }
      await page.goto(homeUrl, { waitUntil: "domcontentloaded", timeout: navigationTimeoutMs });
      await waitForPageSettled(page, config);
    }
    const homeState = await inspectInforNexusPageState(page);
    if (homeState.loginRequired || !homeState.loggedInShell) {
      throw new Error(`Dispatch Infor Nexus 登录后未进入业务主页。页面状态：${formatDispatchPageState(homeState)}`);
    }

    updateDispatchProgress(activeRun, progressGroups, initialGroupResults, {
      phase: "进入 Dispatches",
      message: "正在从主页选择 Dispatches。",
      homeOpened: true,
    });
    const dispatchNavClicked = await openGoodsDispatchesFromHome(page, goodsDispatchUrl, config);
    await showPackingListAutomationBadge(page, "已进入 Dispatches，准备搜索", {
      phase: "dispatches-opened",
      totalCount: progressGroups.length,
      completedCount: initialGroupResults.filter((item) => item?.ok).length,
    });
    return {
      authMethod,
      browser,
      context,
      dispatchNavClicked,
      goodsDispatchUrl,
      page,
    };
  } catch (error) {
    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
    throw error;
  }
}

async function processGoodsDispatchGroup(options) {
  const {
    activeRun,
    completedOffset = 0,
    config,
    group,
    groupIndex,
    groupTotal,
    session,
  } = options;
  const no = String(group?.no || "").trim();
  const poNumbers = Array.isArray(group?.poNumbers)
    ? group.poNumbers.map((value) => String(value || "").trim()).filter(Boolean)
    : [];
  const attempts = [];
  if (groupIndex > 0 || !isGoodsDispatchListUrl(session.page.url())) {
    await session.page.goto(session.goodsDispatchUrl, {
      waitUntil: "domcontentloaded",
      timeout: getNavigationTimeout(config),
    });
    await waitForPageSettled(session.page, config);
  }

  for (const poNumber of poNumbers) {
    updateDispatchProgress(activeRun, [], [], {
      phase: "搜索 Dispatch",
      message: `正在按 PO ${poNumber} 搜索单号 ${no || "-"}。`,
      currentPackingListNumbers: [no].filter(Boolean),
      currentPoNumbers: [poNumber],
    });
    await showPackingListAutomationBadge(session.page, `正在搜索 PO ${poNumber}`, {
      phase: "search-dispatch",
      totalCount: groupTotal,
      completedCount: Math.min(groupTotal, completedOffset + groupIndex),
      no,
      poNumber,
    });
    const searchResult = await searchGoodsDispatchByPo(session.page, poNumber, config);
    attempts.push({
      poNumber,
      found: Boolean(searchResult?.found),
      notFound: Boolean(searchResult?.notFound),
      error: searchResult?.error || "",
    });
    if (!searchResult?.found || !searchResult?.href) {
      continue;
    }

    await session.page.goto(searchResult.href, {
      waitUntil: "domcontentloaded",
      timeout: getNavigationTimeout(config),
    });
    await waitForPageSettled(session.page, config);
    updateDispatchProgress(activeRun, [], [], {
      phase: "打开 Preview",
      message: `已找到单号 ${no || "-"}，正在进入 Preview。`,
      currentPackingListNumbers: [no].filter(Boolean),
      currentPoNumbers: [poNumber],
    });
    const actionResult = await runPreviewValidateApprove(session.page, config, { no, poNumber });
    return {
      workflowId: GOODS_DISPATCH_WORKFLOW_ID,
      workflowVersion: GOODS_DISPATCH_WORKFLOW_VERSION,
      ok: !actionResult.error,
      no,
      poNumbers,
      attemptedPoNumbers: attempts.map((item) => item.poNumber),
      successfulPoNumber: poNumber,
      found: true,
      detailOpened: true,
      previewOpened: actionResult.previewOpened,
      validateClicked: actionResult.validateClicked,
      approveClicked: actionResult.approveClicked,
      alreadyApproved: actionResult.alreadyApproved,
      error: actionResult.error || "",
      attempts,
      finalUrl: session.page.url(),
      finishedAt: new Date().toISOString(),
    };
  }

  const unresolvedAttempt = attempts.find((item) => !item.notFound && item.error);
  if (unresolvedAttempt) {
    throw new Error(unresolvedAttempt.error);
  }

  return {
    workflowId: GOODS_DISPATCH_WORKFLOW_ID,
    workflowVersion: GOODS_DISPATCH_WORKFLOW_VERSION,
    ok: true,
    no,
    poNumbers,
    attemptedPoNumbers: attempts.map((item) => item.poNumber),
    successfulPoNumber: "",
    found: false,
    detailOpened: false,
    previewOpened: false,
    validateClicked: null,
    approveClicked: null,
    alreadyApproved: false,
    attempts,
    finalUrl: session.page.url(),
    finishedAt: new Date().toISOString(),
  };
}

async function openGoodsDispatchesFromHome(page, goodsDispatchUrl, config) {
  const navigationTimeoutMs = getNavigationTimeout(config);
  let nav = await findVisibleCssLocator(page, GOODS_DISPATCH_NAV_SELECTOR, 1400);
  if (!nav) {
    const applications = await findVisibleAction(page, "Applications", [
      "#navmenu__applications",
      "a[href*='Applications']",
    ], 1200);
    if (applications) {
      await clickAndSettle(page, applications, config);
    }
    nav = await findVisibleCssLocator(page, GOODS_DISPATCH_NAV_SELECTOR, 3500);
  }

  if (!nav) {
    nav = await findAttachedCssLocator(page, GOODS_DISPATCH_NAV_SELECTOR);
  }
  if (!nav) {
    throw new Error("Infor Nexus 主页未找到 Dispatches 菜单 #navmenu__inprogressgoodsdispatch。");
  }

  await clickAndSettle(page, nav, config);
  const navClicked = true;
  if (!isGoodsDispatchListUrl(page.url())) {
    await page.goto(goodsDispatchUrl, {
      waitUntil: "domcontentloaded",
      timeout: navigationTimeoutMs,
    });
    await waitForPageSettled(page, config);
  }
  if (!isGoodsDispatchListUrl(page.url())) {
    throw new Error("点击主页 Dispatches 后未进入 GoodsDispatchView.jsp。");
  }
  return navClicked;
}

async function searchGoodsDispatchByPo(page, poNumber, config) {
  let input = await resolveGoodsDispatchPoInput(page, 1600);
  if (!input) {
    await openGoodsDispatchFilter(page, config);
    input = await resolveGoodsDispatchPoInput(page, 4200);
  }
  if (!input) {
    throw new Error("未找到 Dispatches 页面 PO Number(s) contains 输入框。");
  }
  await fillGoodsDispatchPoInput(input, poNumber);
  const responsePromise = page.waitForResponse((response) => (
    response.request().method() === "POST" && /FlexViewRPC|GoodsDispatch/i.test(response.url())
  ), { timeout: 5000 }).catch(() => null);
  await clickGoodsDispatchApply(page, config);
  await Promise.race([
    responsePromise,
    page.waitForTimeout(650).then(() => null),
  ]).catch(() => null);
  await waitForPageSettled(page, config);
  const outcome = await waitForGoodsDispatchSearchOutcome(page, poNumber, SEARCH_RESULT_TIMEOUT_MS);
  if (outcome?.href) {
    return { found: true, notFound: false, ...outcome };
  }
  if (outcome?.notFound) {
    return { found: false, notFound: true };
  }
  return {
    found: false,
    notFound: false,
    error: `PO ${poNumber} 搜索后未识别到 Dispatch 结果。`,
  };
}

async function resolveGoodsDispatchPoInput(page, timeoutMs) {
  const deadline = Date.now() + Math.max(200, Number(timeoutMs) || 0);
  while (Date.now() < deadline) {
    for (const root of pageRoots(page)) {
      const input = await locatePoInputInRoot(root).catch(() => null);
      if (input) return input;
    }
    await page.waitForTimeout(100).catch(() => {});
  }
  return null;
}

async function locatePoInputInRoot(root) {
  const marker = `tos-goods-dispatch-po-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const found = await root.evaluate(({ token, labelPatternSource }) => {
    const normalize = (value) => String(value || "").replace(/\s+/g, " ").trim();
    const poLabelPattern = new RegExp(labelPatternSource, "i");
    const visible = (element) => {
      if (!element || element.disabled) return false;
      const rect = element.getBoundingClientRect();
      const style = window.getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const inputs = Array.from(document.querySelectorAll("input")).filter((element) => {
      const type = String(element.getAttribute("type") || "text").toLowerCase();
      return type !== "hidden" && visible(element);
    });
    const labels = Array.from(document.querySelectorAll("label, span, div"))
      .filter((element) => visible(element))
      .filter((element) => poLabelPattern.test(normalize(element.textContent)))
      .sort((left, right) => {
        const a = left.getBoundingClientRect();
        const b = right.getBoundingClientRect();
        const areaDifference = (a.width * a.height) - (b.width * b.height);
        return areaDifference || (a.top - b.top) || (a.left - b.left);
      });
    for (const label of labels) {
      let container = label;
      for (let depth = 0; container && depth < 6; depth += 1) {
        const nested = inputs.find((element) => container.contains(element));
        if (nested) {
          nested.setAttribute("data-tos-goods-dispatch-po", token);
          return true;
        }
        container = container.parentElement;
      }
      const labelRect = label.getBoundingClientRect();
      const nearby = inputs
        .map((element) => ({ element, rect: element.getBoundingClientRect() }))
        .filter(({ rect }) => rect.top >= labelRect.top - 6 && rect.top - labelRect.bottom <= 100)
        .filter(({ rect }) => rect.right >= labelRect.left - 30 && rect.left <= labelRect.right + 420)
        .sort((a, b) => (a.rect.top - b.rect.top) || (a.rect.left - b.rect.left))[0]?.element;
      if (nearby) {
        nearby.setAttribute("data-tos-goods-dispatch-po", token);
        return true;
      }
    }
    const direct = inputs.find((element) => {
      const identity = normalize(`${element.name || ""} ${element.id || ""} ${element.getAttribute("aria-label") || ""} ${element.getAttribute("placeholder") || ""}`);
      return /purchase\s*order|po\s*number|po[_-]?no/i.test(identity);
    });
    if (direct) {
      direct.setAttribute("data-tos-goods-dispatch-po", token);
      return true;
    }
    return false;
  }, {
    token: marker,
    labelPatternSource: GOODS_DISPATCH_PO_FILTER_LABEL_PATTERN.source,
  }).catch(() => false);
  if (!found) return null;
  const locator = root.locator(`input[data-tos-goods-dispatch-po="${marker}"]`).first();
  return await isLocatorUsable(locator, 400) ? locator : null;
}

async function openGoodsDispatchFilter(page, config) {
  const filter = await findVisibleAction(page, "Filter", [
    "button[title='Filter']",
    "button[data-buttonname*='filter' i]",
    "a[title='Filter']",
  ], Math.min(getNavigationTimeout(config), 1800));
  if (filter) {
    await filter.click({ timeout: 1600 }).catch(async () => {
      await filter.evaluate((element) => element.click()).catch(() => {});
    });
    await page.waitForTimeout(180).catch(() => {});
  }
}

async function fillGoodsDispatchPoInput(input, poNumber) {
  await input.click({ timeout: 1000 }).catch(() => {});
  await input.fill(poNumber, { timeout: 1800 }).catch(async () => {
    await input.evaluate((element, value) => {
      element.focus();
      element.value = "";
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.value = value;
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
    }, poNumber);
  });
  await input.evaluate((element) => {
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    element.blur();
  }).catch(() => {});
  const actual = String(await input.inputValue().catch(() => "")).trim();
  if (actual !== poNumber) {
    throw new Error(`Dispatch PO 输入失败：期望 ${poNumber}，当前为 ${actual || "空值"}。`);
  }
}

async function clickGoodsDispatchApply(page, config) {
  const apply = await findVisibleAction(page, "Apply", [
    "button.btn.btn-primary[title='Apply'][data-buttonname='constraintApplyButton']",
    "button[title='Apply']",
    "input[type='button'][value='Apply']",
    "input[type='submit'][value='Apply']",
  ], Math.min(getNavigationTimeout(config), 2500));
  if (!apply) {
    throw new Error("未找到 Dispatches 筛选面板的 Apply 按钮。");
  }
  await apply.click({ force: true, timeout: 1800 }).catch(async () => {
    const clicked = await apply.evaluate((element) => {
      element.click();
      return true;
    }).catch(() => false);
    if (!clicked) throw new Error("Dispatches Apply 按钮点击失败。");
  });
}

async function waitForGoodsDispatchSearchOutcome(page, poNumber, timeoutMs) {
  const deadline = Date.now() + Math.max(500, Number(timeoutMs) || SEARCH_RESULT_TIMEOUT_MS);
  let lastOutcome = null;
  while (Date.now() < deadline) {
    for (const root of pageRoots(page)) {
      const outcome = await readGoodsDispatchSearchOutcome(root, poNumber).catch(() => null);
      if (outcome?.href || outcome?.notFound) return outcome;
      if (outcome) lastOutcome = outcome;
    }
    await page.waitForTimeout(120).catch(() => {});
  }
  return lastOutcome;
}

async function readGoodsDispatchSearchOutcome(root, poNumber) {
  return root.evaluate((searchedPo) => {
    const active = document.querySelector("#active") || document;
    const normalize = (value) => String(value || "").replace(/\s+/g, " ").trim();
    const po = normalize(searchedPo);
    const bodyText = normalize(document.body?.innerText);
    const hasCurrentFilter = !po
      || bodyText.includes(`PO Number(s) contains ${po}`)
      || bodyText.includes(`PO Number(s) Contains ${po}`);
    const visible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = window.getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const scoreAnchor = (anchor, rowText, firstCell) => {
      const rawHref = anchor.getAttribute("href") || "";
      const href = anchor.href || rawHref;
      const text = normalize(anchor.textContent);
      if (!rawHref || /^javascript:|^#|logout|Homepage\.jsp/i.test(rawHref) || !visible(anchor)) return -1;
      let score = 0;
      if (/GoodsDispatch/i.test(href)) score += 120;
      if (/PageResolver\.jsp/i.test(href)) score += 75;
      if (/OrdersViewDocumentResolver/i.test(href)) score += 35;
      if (/Dispatch/i.test(`${text} ${rowText}`)) score += 20;
      if (/^\d+$/.test(text)) score += 20;
      if (firstCell?.contains(anchor)) score += 18;
      if (/view|detail|open/i.test(text)) score += 8;
      return score;
    };
    const rows = Array.from(active.querySelectorAll(".flexresults tbody tr, table tbody tr"))
      .filter((row) => !row.classList.contains("noresults"));
    const candidates = [];
    for (const row of rows) {
      const rowText = normalize(row.textContent || row.innerText);
      if (po && !rowText.includes(po) && !hasCurrentFilter) continue;
      const firstCell = row.querySelector("td.preserveLineBreaks.first-cell-content") || row.querySelector("td") || row;
      for (const anchor of Array.from(row.querySelectorAll("a[href]"))) {
        const score = scoreAnchor(anchor, rowText, firstCell);
        if (score > 0) {
          candidates.push({
            href: anchor.href || anchor.getAttribute("href") || "",
            text: normalize(anchor.textContent),
            rowText: rowText.slice(0, 260),
            score,
          });
        }
      }
    }
    candidates.sort((a, b) => b.score - a.score);
    if (candidates[0]?.href) return candidates[0];

    const noResultCell = active.querySelector(".flexresults tbody tr.noresults td, tr.noresults td");
    const noResultText = normalize(noResultCell?.textContent);
    if (/^No Results$/i.test(noResultText) && hasCurrentFilter) {
      return { notFound: true, text: noResultText };
    }
    return {
      pending: /^Please apply filter criteria$/i.test(noResultText) || !hasCurrentFilter,
      text: noResultText,
    };
  }, poNumber);
}

async function runPreviewValidateApprove(page, config, identity) {
  const validateBeforePreview = await findNamedAction(page, "Validate", 350);
  const approveBeforePreview = await findNamedAction(page, "Approve", 350);
  let previewOpened = Boolean(validateBeforePreview || approveBeforePreview);
  if (!previewOpened) {
    const preview = await findPreviewStep(page, Math.min(getNavigationTimeout(config), 5000));
    if (!preview) {
      throw new Error(`单号 ${identity.no || "-"} 未找到 Preview 步骤。`);
    }
    await clickAndSettle(page, preview, config);
    previewOpened = true;
  }

  return {
    previewOpened,
    ...await runGoodsDispatchApprovalActionSequence({
      identity,
      onPhase: async (phase) => {
        await showPackingListAutomationBadge(page, phase === "validate" ? "正在点击 Validate" : "正在点击 Approve", {
          phase,
          no: identity.no,
          poNumber: identity.poNumber,
        });
      },
      findAction: (name, timeoutMs) => waitForNamedAction(page, name, timeoutMs),
      clickAction: (locator, name) => clickNamedAction(page, locator, config, name),
      confirmAction: (options) => clickApprovalConfirmation(page, config, options),
      isApproved: () => pageHasApprovedState(page),
    }),
  };
}

export async function runGoodsDispatchApprovalActionSequence(options = {}) {
  const {
    identity = {},
    findAction,
    clickAction,
    confirmAction,
    isApproved,
    onPhase = async () => {},
  } = options;
  if (
    typeof findAction !== "function"
    || typeof clickAction !== "function"
    || typeof confirmAction !== "function"
    || typeof isApproved !== "function"
  ) {
    throw new TypeError("Dispatch 审批动作序列缺少必要执行函数。");
  }

  let alreadyApproved = await isApproved();
  if (alreadyApproved) {
    return {
      validateClicked: false,
      approveClicked: false,
      alreadyApproved: true,
      error: "",
    };
  }

  await onPhase("validate");
  let validateClicked = false;
  let approveClicked = false;
  let actionError = "";
  let transitionError = "";
  let transitionResult = null;
  const validate = await findAction("Validate", 2600);
  if (validate) {
    await clickAction(validate, "Validate");
    validateClicked = true;
    try {
      // Infor Nexus may show PasswordSignDoc after Validate. Approve is not
      // rendered until this DOM confirmation is completed.
      transitionResult = await confirmAction({
        phase: "validate",
        timeoutMs: GOODS_DISPATCH_APPROVE_TRANSITION_TIMEOUT_MS,
        stopActionName: "Approve",
        stopWhenApproved: true,
      });
    } catch (error) {
      transitionError = error instanceof Error ? error.message : String(error || "Validate 确认失败。");
    }
  }

  await onPhase("approve");
  alreadyApproved = await isApproved();
  if (!alreadyApproved) {
    const approve = transitionResult?.nextAction || await findAction(
      "Approve",
      validateClicked
        ? (transitionResult?.clicked ? GOODS_DISPATCH_APPROVE_TRANSITION_TIMEOUT_MS : 1200)
        : 2200,
    );
    if (approve) {
      await clickAction(approve, "Approve");
      approveClicked = true;
      await confirmAction({
        phase: "approve",
        timeoutMs: GOODS_DISPATCH_CONFIRMATION_TIMEOUT_MS,
        stopWhenApproved: true,
      }).catch((error) => {
        actionError = error instanceof Error ? error.message : String(error || "Approve 确认失败。");
      });
    }
  }
  alreadyApproved = await isApproved();
  if (!actionError && !validateClicked && !approveClicked && !alreadyApproved) {
    actionError = `单号 ${identity.no || "-"} 已进入 Preview，但未找到可点击的 Validate 或 Approve。`;
  } else if (!actionError && validateClicked && !approveClicked && !alreadyApproved) {
    actionError = transitionError
      || `单号 ${identity.no || "-"} 已点击 Validate 并等待确认完成，但未找到可点击的 Approve。`;
  }
  return {
    validateClicked,
    approveClicked,
    alreadyApproved,
    error: actionError,
  };
}

async function findPreviewStep(page, timeoutMs) {
  const deadline = Date.now() + Math.max(300, Number(timeoutMs) || 0);
  while (Date.now() < deadline) {
    for (const root of pageRoots(page)) {
      const candidates = [
        root.locator("a[href*='jumpToStep'][href*='Review']").filter({ hasText: /Preview/i }).first(),
        root.locator("a[href*='jumpToStep'][href*='Preview']").first(),
        root.getByRole("link", { name: /^\s*Preview\s*$/i }).first(),
        root.getByRole("button", { name: /^\s*Preview\s*$/i }).first(),
        root.locator("a, button, [role='button'], span").filter({ hasText: /^\s*Preview\s*$/i }).first(),
      ];
      for (const candidate of candidates) {
        if (await isLocatorUsable(candidate, 160)) return candidate;
      }
    }
    await page.waitForTimeout(100).catch(() => {});
  }
  return null;
}

async function waitForNamedAction(page, name, timeoutMs) {
  const deadline = Date.now() + Math.max(200, Number(timeoutMs) || 0);
  while (Date.now() < deadline) {
    const action = await findNamedAction(page, name, 180);
    if (action) return action;
    await page.waitForTimeout(120).catch(() => {});
  }
  return null;
}

async function findNamedAction(page, name, probeTimeoutMs) {
  const escaped = cssAttributeValue(name);
  for (const root of pageRoots(page)) {
    const candidates = [
      root.locator(`input[type='button'][value='${escaped}'], input[type='submit'][value='${escaped}']`).first(),
      root.locator(`button[value='${escaped}'], button[title='${escaped}'], a[title='${escaped}']`).first(),
      root.locator(`[onclick*='${escaped}' i]`).filter({ hasText: new RegExp(`^\\s*${escapeRegExp(name)}\\s*$`, "i") }).first(),
      root.getByRole("button", { name: new RegExp(`^\\s*${escapeRegExp(name)}\\s*$`, "i") }).first(),
      root.getByRole("link", { name: new RegExp(`^\\s*${escapeRegExp(name)}\\s*$`, "i") }).first(),
    ];
    for (const candidate of candidates) {
      if (await isLocatorUsable(candidate, probeTimeoutMs)) return candidate;
    }
  }
  return null;
}

async function clickNamedAction(page, locator, config, actionName) {
  if (/^Approve$/i.test(String(actionName || ""))) {
    for (const root of pageRoots(page)) {
      await root.evaluate(() => {
        try {
          window.isReauthRequiredToSign = false;
        } catch {
          // Infor Nexus owns this optional flag.
        }
      }).catch(() => {});
    }
  }
  let dialogAccepted = false;
  const dialogHandler = async (dialog) => {
    dialogAccepted = true;
    await dialog.accept().catch(() => {});
  };
  page.on("dialog", dialogHandler);
  try {
    await clickAndSettle(page, locator, config);
  } finally {
    await page.waitForTimeout(dialogAccepted ? 250 : 120).catch(() => {});
    page.off("dialog", dialogHandler);
  }
}

async function clickApprovalConfirmation(page, config, options = {}) {
  const timeoutMs = Math.min(
    getNavigationTimeout(config),
    Math.max(300, Number(options.timeoutMs) || GOODS_DISPATCH_CONFIRMATION_TIMEOUT_MS),
  );
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (options.stopWhenApproved && await pageHasApprovedState(page)) {
      return {
        clicked: false,
        required: false,
        settled: true,
        source: "approval-state-ready",
      };
    }
    const candidate = await findApprovalConfirmationAction(page, 180);
    if (candidate) {
      await clickAndSettle(page, candidate, config);
      const settled = await waitForApprovalConfirmationSettled(page, config);
      if (!settled) {
        throw new Error(`${options.phase === "validate" ? "Validate" : "Approve"} 确认按钮已点击，但确认层未关闭。`);
      }
      return {
        clicked: true,
        required: true,
        settled: true,
        source: `dom-confirmation:${options.phase || "approval"}`,
      };
    }
    if (options.stopActionName) {
      const nextAction = await findNamedAction(page, options.stopActionName, 120);
      if (nextAction) {
        return {
          clicked: false,
          required: false,
          settled: true,
          nextAction,
          source: `next-action-ready:${options.stopActionName}`,
        };
      }
    }
    await page.waitForTimeout(120).catch(() => {});
  }
  return {
    clicked: false,
    required: false,
    settled: true,
    source: "dom-confirmation-not-required",
  };
}

async function findApprovalConfirmationAction(page, probeTimeoutMs) {
  for (const root of pageRoots(page)) {
    const candidates = [
      root.locator("#MB_windowwrapper form#PasswordSignDoc td.okButton input[type='button'][value='Ok' i], #MB_windowwrapper form#PasswordSignDoc input[type='button'][value='Ok' i], #MB_content input[type='button'][value='Ok' i][onclick*='doSignSubmit'], form#PasswordSignDoc input[type='button'][value='Ok' i]").first(),
      root.locator("[role='dialog'] button, .modal button, .dialog button").filter({ hasText: /^\s*(OK|Yes|Confirm|Approve)\s*$/i }).first(),
      root.locator("[role='dialog'] input[type='button'][value='OK' i], [role='dialog'] input[type='submit'][value='OK' i], [role='dialog'] input[type='button'][value='Yes' i], [role='dialog'] input[type='button'][value='Confirm' i], [role='dialog'] input[type='button'][value='Approve' i], .modal input[type='button'][value='OK' i], .modal input[type='button'][value='Yes' i], .modal input[type='button'][value='Confirm' i], .modal input[type='button'][value='Approve' i]").first(),
    ];
    for (const candidate of candidates) {
      if (await isLocatorUsable(candidate, probeTimeoutMs)) return candidate;
    }
  }
  return null;
}

async function waitForApprovalConfirmationSettled(page, config) {
  const deadline = Date.now() + Math.min(getNavigationTimeout(config), GOODS_DISPATCH_CONFIRMATION_TIMEOUT_MS);
  while (Date.now() < deadline) {
    if (!await findApprovalConfirmationAction(page, 100)) {
      return true;
    }
    await page.waitForTimeout(120).catch(() => {});
  }
  return false;
}

async function pageHasApprovedState(page) {
  for (const root of pageRoots(page)) {
    const approved = await root.evaluate(() => {
      const text = String(document.body?.innerText || "").replace(/\s+/g, " ");
      return /(?:Approval\s+Status|Goods\s+Dispatch\s+Status|Status)\s*:?\s*Approved\b/i.test(text)
        || /\bThis\s+(?:Goods\s+)?Dispatch\s+(?:has\s+been\s+)?Approved\b/i.test(text);
    }).catch(() => false);
    if (approved) return true;
  }
  return false;
}

async function findVisibleCssLocator(page, selector, timeoutMs) {
  const deadline = Date.now() + Math.max(200, Number(timeoutMs) || 0);
  while (Date.now() < deadline) {
    for (const root of pageRoots(page)) {
      const locator = root.locator(selector).first();
      if (await isLocatorUsable(locator, 150)) return locator;
    }
    await page.waitForTimeout(100).catch(() => {});
  }
  return null;
}

async function findAttachedCssLocator(page, selector) {
  for (const root of pageRoots(page)) {
    const locator = root.locator(selector).first();
    if (await locator.count().catch(() => 0)) return locator;
  }
  return null;
}

async function findVisibleAction(page, name, selectors, timeoutMs) {
  const deadline = Date.now() + Math.max(200, Number(timeoutMs) || 0);
  while (Date.now() < deadline) {
    for (const root of pageRoots(page)) {
      const candidates = [
        ...selectors.map((selector) => root.locator(selector).first()),
        root.getByRole("button", { name: new RegExp(`^\\s*${escapeRegExp(name)}\\s*$`, "i") }).first(),
        root.getByRole("link", { name: new RegExp(`^\\s*${escapeRegExp(name)}\\s*$`, "i") }).first(),
      ];
      for (const candidate of candidates) {
        if (await isLocatorUsable(candidate, 140)) return candidate;
      }
    }
    await page.waitForTimeout(90).catch(() => {});
  }
  return null;
}

async function clickAndSettle(page, locator, config) {
  const navigationPromise = page.waitForNavigation({
    waitUntil: "domcontentloaded",
    timeout: Math.min(getNavigationTimeout(config), 5000),
  }).catch(() => null);
  await locator.click({ timeout: Math.min(getNavigationTimeout(config), 4000) }).catch(async () => {
    const clicked = await locator.evaluate((element) => {
      element.scrollIntoView({ block: "center", inline: "center" });
      element.click();
      return true;
    }).catch(() => false);
    if (!clicked) throw new Error("页面操作按钮点击失败。");
  });
  await Promise.race([
    navigationPromise,
    page.waitForTimeout(420).then(() => null),
  ]).catch(() => null);
  await waitForPageSettled(page, config);
}

async function isLocatorUsable(locator, timeoutMs) {
  try {
    await locator.waitFor({ state: "visible", timeout: Math.max(50, Number(timeoutMs) || 0) });
    return await locator.isEnabled().catch(() => true);
  } catch {
    return false;
  }
}

function buildFailedGroupResult(group, error) {
  return {
    workflowId: GOODS_DISPATCH_WORKFLOW_ID,
    workflowVersion: GOODS_DISPATCH_WORKFLOW_VERSION,
    ok: false,
    no: String(group?.no || "").trim(),
    poNumbers: Array.isArray(group?.poNumbers) ? group.poNumbers : [],
    attemptedPoNumbers: [],
    successfulPoNumber: "",
    found: null,
    detailOpened: false,
    previewOpened: false,
    validateClicked: false,
    approveClicked: false,
    error: error instanceof Error ? error.message : String(error || "Dispatch 单据处理失败。"),
    finishedAt: new Date().toISOString(),
  };
}

export function mergeGoodsDispatchGroupResults(allGroups, results) {
  const byNo = new Map();
  for (const item of results || []) {
    const no = String(item?.no || "").trim();
    if (!no) continue;
    const previous = byNo.get(no);
    if (!previous) {
      byNo.set(no, item);
      continue;
    }
    byNo.set(no, {
      ...previous,
      ...item,
      found: previous.found === true || item.found === true
        ? true
        : (item.found === false || previous.found === false ? false : null),
      validateClicked: previous.validateClicked === true || item.validateClicked === true,
      approveClicked: previous.approveClicked === true || item.approveClicked === true,
      attemptedPoNumbers: Array.from(new Set([
        ...(Array.isArray(previous.attemptedPoNumbers) ? previous.attemptedPoNumbers : []),
        ...(Array.isArray(item.attemptedPoNumbers) ? item.attemptedPoNumbers : []),
      ])),
      attempts: [
        ...(Array.isArray(previous.attempts) ? previous.attempts : []),
        ...(Array.isArray(item.attempts) ? item.attempts : []),
      ],
    });
  }
  return (allGroups || []).map((group) => byNo.get(String(group?.no || "").trim())).filter(Boolean);
}

function updateDispatchProgress(activeRun, allGroups, groupResults, patch = {}) {
  if (!activeRun || typeof activeRun !== "object") return;
  const existing = activeRun.progress || {};
  const suppliedGroups = Array.isArray(allGroups) ? allGroups : [];
  const suppliedResults = Array.isArray(groupResults) ? groupResults : [];
  const totalCount = suppliedGroups.length > 0
    ? suppliedGroups.length
    : Number(existing.totalDispatchCount || existing.totalGroupCount || existing.totalCount || 0);
  const results = suppliedGroups.length > 0 || suppliedResults.length > 0
    ? suppliedResults
    : (Array.isArray(existing.groupResults) ? existing.groupResults : []);
  const completedCount = results.filter((item) => item?.ok === true).length;
  const failedCount = results.filter((item) => item?.ok === false).length;
  activeRun.progress = {
    ...existing,
    totalCount,
    totalGroupCount: totalCount,
    totalDispatchCount: totalCount,
    completedCount,
    completedDispatchCount: completedCount,
    processedDispatchCount: results.length,
    failedCount,
    failedDispatchCount: failedCount,
    validateClickedCount: results.filter((item) => item?.validateClicked === true).length,
    approveClickedCount: results.filter((item) => item?.approveClicked === true).length,
    notFoundDispatchCount: results.filter((item) => item?.found === false).length,
    groupResults: results,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
}

function buildGroupProgressMessage(result) {
  if (result?.ok === false) return `单号 ${result.no || "-"} 处理失败：${result.error || "未知错误"}`;
  if (result?.found === false) return `单号 ${result.no || "-"} 未搜索到结果，已留空并继续。`;
  return `单号 ${result?.no || "-"}：Validate ${result?.validateClicked ? "已点击" : "未点击"}，Approve ${result?.approveClicked ? "已点击" : "未点击"}。`;
}

function buildCompletionMessage({ approveClickedCount, failedCount, notFoundCount, totalCount, validateClickedCount }) {
  const base = `Dispatch 自动化已处理 ${totalCount} 个单号；Validate 已点击 ${validateClickedCount} 个，Approve 已点击 ${approveClickedCount} 个，未搜索到 ${notFoundCount} 个。`;
  return failedCount > 0 ? `${base} 另有 ${failedCount} 个处理失败，可从断点重试。` : base;
}

async function buildCheckpointFiles(files) {
  const output = [];
  for (const file of Array.isArray(files) ? files : []) {
    const filePath = String(file?.filePath || "").trim();
    if (!filePath) continue;
    const content = await readFile(filePath).catch(() => null);
    if (!content) continue;
    output.push({
      fileName: String(file?.fileName || "dispatch-result.bin"),
      fileRole: String(file?.fileRole || "result_file"),
      contentType: String(file?.contentType || "application/octet-stream"),
      contentBase64: content.toString("base64"),
    });
  }
  return output;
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
  if (cookies.length > 0) await context.addCookies(cookies);
}

async function waitForPageSettled(page, config) {
  await page.waitForLoadState("domcontentloaded", {
    timeout: Math.min(getNavigationTimeout(config), 5000),
  }).catch(() => {});
  await page.waitForTimeout(120).catch(() => {});
}

function pageRoots(page) {
  return [page, ...page.frames()];
}

function isGoodsDispatchListUrl(value) {
  return /\/en\/trade\/GoodsDispatchView\.jsp(?:[?#]|$)/i.test(String(value || ""));
}

function isGoodsDispatchGroupResult(value) {
  return value && typeof value === "object"
    && value.workflowId === GOODS_DISPATCH_WORKFLOW_ID
    && Number(value.workflowVersion || 0) >= GOODS_DISPATCH_WORKFLOW_VERSION;
}

function normalizeResumeMode(value) {
  const mode = String(value || "").trim().toLowerCase();
  return ["new", "restart", "continue", "retry-failed"].includes(mode) ? mode : "new";
}

function getNavigationTimeout(config) {
  const value = Number(config?.navigationTimeoutMs || DEFAULT_NAVIGATION_TIMEOUT_MS);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_NAVIGATION_TIMEOUT_MS;
}

function resolveLoginOrigin(loginUrl) {
  try {
    const parsed = new URL(loginUrl || "https://network.infornexus.com");
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return "https://network.infornexus.com";
  }
}

function safePageUrl(options, page) {
  if (typeof options.safePageUrl === "function") return options.safePageUrl(page);
  return String(page?.url?.() || "");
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

function escapeRegExp(value) {
  return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function cssAttributeValue(value) {
  return String(value || "").replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}
