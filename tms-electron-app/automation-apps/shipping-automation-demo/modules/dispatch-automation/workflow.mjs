import { showBrowserIdentityBadge, showBrowserProgress } from "../../shared/browser-progress-overlay.mjs";

const INFORNEXUS_HOME_PATH = "/en/trade/Homepage.jsp?nav=Homenav";

export async function runDispatchAutomationWorkflow(options) {
  const {
    activeRun,
    browserEngines,
    buildVisibleBrowserLaunchOptions,
    config,
    credentials,
    ensureLoggedIn,
    headless,
    inputFileName = "",
    log = () => {},
    safePageTitle,
    safePageUrl,
  } = options;

  const startedAt = new Date().toISOString();
  const engine = browserEngines?.[config.browser] || browserEngines?.chromium;
  if (!engine) {
    const error = new Error("Dispatch 自动化无法打开浏览器：未找到可用 Playwright 浏览器引擎。");
    error.statusCode = 500;
    throw error;
  }
  if (typeof ensureLoggedIn !== "function") {
    const error = new Error("Dispatch 自动化缺少 Infor Nexus 登录辅助。");
    error.statusCode = 500;
    throw error;
  }

  const loginOrigin = resolveLoginOrigin(config.loginUrl);
  const homeUrl = new URL(INFORNEXUS_HOME_PATH, loginOrigin).toString();
  const launchOptions = {
    slowMo: config.slowMo,
    ...(config.launchOptions && typeof config.launchOptions === "object" ? config.launchOptions : {}),
    headless: resolveRunHeadless(headless, config),
  };
  const browserLaunchOptions = typeof buildVisibleBrowserLaunchOptions === "function"
    ? buildVisibleBrowserLaunchOptions(launchOptions, config.browser)
    : launchOptions;

  let browser = null;
  let context = null;
  let page = null;
  let stage = "打开 Infor Nexus 登录页";
  try {
    setRunProgress(activeRun, {
      phase: stage,
      message: "正在启动浏览器并打开 Infor Nexus。",
      totalCount: 1,
      completedCount: 0,
    });

    browser = await engine.launch(browserLaunchOptions);
    context = await browser.newContext({
      viewport: null,
      acceptDownloads: true,
    });
    page = await context.newPage();
    page.setDefaultTimeout(config.navigationTimeoutMs);
    page.setDefaultNavigationTimeout(config.navigationTimeoutMs);

    await showDispatchBadge(page, "正在打开 Infor Nexus 登录页", {
      phase: "open-login",
      inputFileName,
      completedCount: 0,
    });
    await page.goto(config.loginUrl || `${loginOrigin}/`, {
      waitUntil: "domcontentloaded",
      timeout: config.navigationTimeoutMs,
    });

    stage = "登录 Infor Nexus";
    setRunProgress(activeRun, {
      phase: stage,
      message: "正在确认登录状态；如未登录会自动输入账号密码。",
      totalCount: 1,
      completedCount: 0,
    });
    await showDispatchBadge(page, "正在登录 Infor Nexus", {
      phase: "login",
      inputFileName,
      completedCount: 0,
    });
    await ensureLoggedIn(page, credentials);
    if (config.postLoginWaitMs > 0) {
      await page.waitForTimeout(Math.min(config.postLoginWaitMs, 500)).catch(() => {});
    }

    stage = "打开 Infor Nexus 主页";
    setRunProgress(activeRun, {
      phase: stage,
      message: "登录完成，正在进入 Infor Nexus 主页。",
      totalCount: 1,
      completedCount: 0,
      homeOpened: false,
    });
    await showDispatchBadge(page, "登录完成，正在打开 Infor Nexus 主页", {
      phase: "open-home",
      inputFileName,
      completedCount: 0,
    });
    await page.goto(homeUrl, {
      waitUntil: "domcontentloaded",
      timeout: config.navigationTimeoutMs,
    });
    await waitForInforNexusHome(page, config.navigationTimeoutMs);

    setRunProgress(activeRun, {
      phase: "主页已打开",
      message: "Dispatch 自动化已登录并停在 Infor Nexus 主页；后续业务流程待补充。",
      totalCount: 1,
      completedCount: 1,
      homeOpened: true,
      percent: 100,
    });
    await showDispatchBadge(page, "Dispatch 自动化已打开 Infor Nexus 主页", {
      phase: "complete",
      inputFileName,
      completedCount: 1,
      percent: 100,
    });

    if (config.keepBrowserOpenOnSuccessMs > 0) {
      await page.waitForTimeout(config.keepBrowserOpenOnSuccessMs).catch(() => {});
    }

    return {
      ok: true,
      statusCode: 200,
      runId: activeRun.runId,
      generatedAt: new Date().toISOString(),
      startedAt,
      inputFileName,
      inputMode: "dispatch-automation",
      automationImplemented: false,
      loginSuccess: true,
      homeOpened: true,
      finalUrl: safePageUrl?.(page) || page.url(),
      title: typeof safePageTitle === "function" ? await safePageTitle(page) : "",
      message: "Dispatch 自动化已登录并打开 Infor Nexus 主页，后续业务流程待补充。",
      progress: activeRun.progress || null,
    };
  } catch (error) {
    setRunProgress(activeRun, {
      phase: "失败",
      message: error instanceof Error ? error.message : String(error || ""),
      totalCount: 1,
      completedCount: 0,
      failedCount: 1,
      percent: 8,
    });
    await showDispatchBadge(page, error instanceof Error ? error.message : "Dispatch 自动化执行失败", {
      phase: "failed",
      failedCount: 1,
    }).catch(() => {});
    if (page && config.keepBrowserOpenOnErrorMs > 0) {
      await page.waitForTimeout(config.keepBrowserOpenOnErrorMs).catch(() => {});
    }
    log("Dispatch automation failed.", {
      runId: activeRun?.runId,
      stage,
      error: error instanceof Error ? error.message : String(error || ""),
    });
    throw error;
  } finally {
    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
  }
}

async function showDispatchBadge(page, message, details = {}) {
  if (!page) return;
  await Promise.all([
    showBrowserIdentityBadge(page, {
      id: "tos-dispatch-automation-identity",
      title: "TOS Dispatch 自动化",
      message,
      phase: details.phase || "running",
      meta: [details.inputFileName].filter(Boolean),
    }),
    showBrowserProgress(page, {
      id: "tos-dispatch-automation-progress",
      title: "TOS Dispatch 自动化",
      message,
      phase: details.phase || "running",
      totalCount: 1,
      completedCount: details.completedCount || 0,
      failedCount: details.failedCount || 0,
      percent: details.percent,
    }),
  ]);
}

async function waitForInforNexusHome(page, timeoutMs) {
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
        hasApplications: /\bAPPLICATIONS\b/i.test(bodyText) || Boolean(document.querySelector("#navmenu__applications")),
        hasLoginForm: Boolean(document.querySelector('input[placeholder="Username"], input[name*="user" i]')),
        isHome: /Homepage\.jsp/i.test(href) || /\bAPPLICATIONS\b/i.test(bodyText),
      };
    }).catch(() => null);
    lastState = state;
    if (state?.hasLoginForm) {
      throw new Error("Dispatch 自动化打开主页时返回登录页，请检查账号或会话状态。");
    }
    if (state?.isHome || state?.hasApplications) {
      return state;
    }
    await page.waitForTimeout(250).catch(() => {});
  }
  throw new Error(`Dispatch 自动化在 ${timeoutMs}ms 内未确认 Infor Nexus 主页。最后状态：${JSON.stringify(lastState || {})}`);
}

function setRunProgress(activeRun, progress) {
  if (!activeRun) return;
  activeRun.progress = {
    ...(activeRun.progress || {}),
    ...progress,
    updatedAt: new Date().toISOString(),
  };
}

function resolveLoginOrigin(loginUrl) {
  try {
    return new URL(loginUrl || "https://network.infornexus.com").origin;
  } catch {
    return "https://network.infornexus.com";
  }
}

function resolveRunHeadless(value, config) {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["1", "true", "yes", "y", "on"].includes(normalized)) return true;
    if (["0", "false", "no", "n", "off"].includes(normalized)) return false;
  }
  return Boolean(config.headless);
}
