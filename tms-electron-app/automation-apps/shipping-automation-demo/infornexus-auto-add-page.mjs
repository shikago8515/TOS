import { spawn } from "node:child_process";
import { existsSync, renameSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { attachActiveRunBrowserSession } from "./shared/active-run-browser-session.mjs";

const INFORNEXUS_AUTO_ADD_ORIGIN = "https://network.infornexus.com";
const INFORNEXUS_AUTO_ADD_DOWNLOAD_ACTION_BINDING = "__tosInfornexusAutoAddDownloadAction";
const INFORNEXUS_AUTO_ADD_DOWNLOAD_NOTICE_ID = "tos-infornexus-auto-add-download-notice";

export const INFORNEXUS_AUTO_ADD_SEARCH_PATH =
  "/en/trade/Search.jsp?___bounce=1&userAction=search&unifiedUser=true&TradeSearchCriteria_newSearchParams_searchText=&refSearchUsed=true#searchResults";

export const INFORNEXUS_AUTO_ADD_SEARCH_URL =
  new URL(INFORNEXUS_AUTO_ADD_SEARCH_PATH, INFORNEXUS_AUTO_ADD_ORIGIN).toString();

export const INFORNEXUS_AUTO_ADD_SEARCH_INPUT_SELECTOR =
  '[name="tradecardForm"] [name="TradeSearchCriteria_newSearchParams_searchText"]';

export const INFORNEXUS_AUTO_ADD_SEARCH_BUTTON_SELECTOR = [
  '[name="tradecardForm"] input[value="Search"]',
  '[name="tradecardForm"] button:has-text("Search")',
  '[name="tradecardForm"] [role="button"]:has-text("Search")',
].join(", ");

export function resolveInfornexusAutoAddDownloadDirectory(configuredDirectory = "") {
  const configured = String(
    configuredDirectory || process.env.TMS_INFORNEXUS_AUTO_ADD_DOWNLOAD_DIR || "",
  ).trim();
  return configured ? path.resolve(configured) : "";
}

export async function configureInfornexusAutoAddNativeDownloads(context, page, options = {}) {
  if (!context || typeof context.newCDPSession !== "function") {
    throw new Error("Infornexus auto-add PDF downloads require a Chromium CDP session.");
  }

  const log = typeof options.log === "function" ? options.log : () => {};
  const downloadDirectory = resolveInfornexusAutoAddDownloadDirectory(options.downloadDirectory);
  const revealFileInFolder = typeof options.revealFileInFolder === "function"
    ? options.revealFileInFolder
    : revealInfornexusAutoAddDownloadInFolder;
  if (downloadDirectory) {
    await mkdir(downloadDirectory, { recursive: true });
  }

  if (typeof context.exposeBinding !== "function") {
    throw new Error("Infornexus auto-add download actions require BrowserContext.exposeBinding.");
  }

  const completedDownloads = new Map();
  await context.exposeBinding(
    INFORNEXUS_AUTO_ADD_DOWNLOAD_ACTION_BINDING,
    async (source, request = {}) => {
      let sourceOrigin = "";
      try {
        sourceOrigin = new URL(String(source?.page?.url?.() || "")).origin;
      } catch {
        sourceOrigin = "";
      }
      if (sourceOrigin !== INFORNEXUS_AUTO_ADD_ORIGIN) {
        throw new Error("The download action is only available on Infor Nexus pages.");
      }
      if (String(request?.action || "") !== "show-in-folder") {
        throw new Error("Unsupported Infornexus auto-add download action.");
      }

      const fileName = String(request?.fileName || "").trim();
      const download = completedDownloads.get(fileName);
      if (!download) {
        throw new Error("The requested Infornexus auto-add download is not available.");
      }
      assertInfornexusAutoAddDownloadPath(download.filePath, downloadDirectory);
      if (!existsSync(download.filePath)) {
        throw new Error(`Downloaded PDF no longer exists: ${download.fileName}`);
      }

      await revealFileInFolder(download.filePath);
      log("Opened the Infornexus auto-add PDF location in File Explorer.", {
        fileName: download.fileName,
        filePath: download.filePath,
      });
      return {
        ok: true,
        fileName: download.fileName,
      };
    },
  );

  const cdpSession = await context.newCDPSession(page);
  const targetDetails = await cdpSession.send("Target.getTargetInfo");
  const browserContextId = String(targetDetails?.targetInfo?.browserContextId || "").trim();
  if (!browserContextId) {
    await cdpSession.detach?.().catch(() => {});
    throw new Error("Unable to resolve the Chromium browser context for PDF downloads.");
  }

  const activeDownloads = new Map();
  cdpSession.on("Browser.downloadWillBegin", (event) => {
    const fileName = resolveInfornexusAutoAddDownloadFileName(event);
    const filePath = downloadDirectory ? path.join(downloadDirectory, fileName) : "";
    let preservedFilePath = "";

    if (filePath) {
      try {
        preservedFilePath = preserveExistingInfornexusAutoAddDownload(filePath);
      } catch (error) {
        log("Unable to preserve an existing Infornexus auto-add download before replacement.", {
          fileName,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    activeDownloads.set(String(event?.guid || ""), {
      fileName,
      filePath,
    });
    log("Infornexus auto-add PDF download started.", {
      fileName,
      filePath,
      downloadDirectoryMode: downloadDirectory ? "configured" : "browser-default",
      preservedFilePath,
    });
  });
  cdpSession.on("Browser.downloadProgress", (event) => {
    const guid = String(event?.guid || "");
    const download = activeDownloads.get(guid);
    if (!download || !["completed", "canceled"].includes(String(event?.state || ""))) {
      return;
    }

    activeDownloads.delete(guid);
    if (event.state === "completed") {
      const completedFilePath = resolveInfornexusAutoAddCompletedFilePath(
        event,
        download,
        downloadDirectory,
      );
      if (completedFilePath) {
        const completedDownload = {
          ...download,
          fileName: path.basename(completedFilePath) || download.fileName,
          filePath: completedFilePath,
        };
        completedDownloads.set(completedDownload.fileName, completedDownload);
        void showInfornexusAutoAddDownloadNotice(context, page, completedDownload, log);
      } else {
        log("Infornexus auto-add PDF completed without an observable local file path.", {
          fileName: download.fileName,
          downloadDirectoryMode: "browser-default",
        });
      }
    }
    log(
      event.state === "completed"
        ? "Infornexus auto-add PDF download completed."
        : "Infornexus auto-add PDF download was canceled.",
      {
        fileName: download.fileName,
        filePath: String(event?.filePath || download.filePath || ""),
        receivedBytes: Number(event?.receivedBytes || 0),
        state: event.state,
      },
    );
  });

  const downloadBehavior = {
    behavior: downloadDirectory ? "allow" : "default",
    browserContextId,
    eventsEnabled: true,
  };
  if (downloadDirectory) {
    downloadBehavior.downloadPath = downloadDirectory;
  }
  await cdpSession.send("Browser.setDownloadBehavior", downloadBehavior);
  context.on?.("close", () => {
    cdpSession.detach?.().catch(() => {});
  });

  return {
    browserContextId,
    downloadActionBinding: INFORNEXUS_AUTO_ADD_DOWNLOAD_ACTION_BINDING,
    downloadDirectory,
    downloadDirectoryMode: downloadDirectory ? "configured" : "browser-default",
    mode: "chromium-native",
  };
}

export function getInfornexusAutoAddSearchInput(page) {
  return page.locator(INFORNEXUS_AUTO_ADD_SEARCH_INPUT_SELECTOR).first();
}

export function getInfornexusAutoAddSearchButton(page) {
  return page.locator(INFORNEXUS_AUTO_ADD_SEARCH_BUTTON_SELECTOR).first();
}

export function resolveInfornexusAutoAddSearchUrl(loginUrl, searchUrl = "") {
  const loginOrigin = resolveInfornexusLoginOrigin(loginUrl);
  const rawSearchUrl = String(searchUrl || INFORNEXUS_AUTO_ADD_SEARCH_PATH).trim();
  const normalizedSearchUrl = rawSearchUrl === INFORNEXUS_AUTO_ADD_SEARCH_URL
    ? INFORNEXUS_AUTO_ADD_SEARCH_PATH
    : rawSearchUrl || INFORNEXUS_AUTO_ADD_SEARCH_PATH;
  const resolvedUrl = new URL(normalizedSearchUrl, loginOrigin);

  if (resolvedUrl.protocol !== "https:") {
    throw new Error(`Infornexus auto-add search URL must use https: ${resolvedUrl.toString()}`);
  }
  if (resolvedUrl.origin !== loginOrigin) {
    throw new Error(
      `Infornexus auto-add search URL must stay on login origin ${loginOrigin}: ${resolvedUrl.toString()}`,
    );
  }

  return resolvedUrl.toString();
}

export async function openInfornexusAutoAddSearchPage(page, options = {}) {
  const navigationTimeoutMs = Number(options?.navigationTimeoutMs || 45000);
  const postLoginWaitMs = Number(options?.postLoginWaitMs || 0);
  const targetUrl = resolveInfornexusAutoAddSearchUrl(options?.loginUrl, options?.searchUrl);

  await page.goto(targetUrl, {
    waitUntil: "domcontentloaded",
    timeout: navigationTimeoutMs,
  });

  if (typeof page.waitForLoadState === "function") {
    await page
      .waitForLoadState("domcontentloaded", { timeout: Math.min(navigationTimeoutMs, 5000) })
      .catch(() => {});
  }
  if (postLoginWaitMs > 0 && typeof page.waitForTimeout === "function") {
    await page.waitForTimeout(postLoginWaitMs);
  }

  return targetUrl;
}

export function createInfornexusAutoAddManualSessionManager(dependencies = {}) {
  const sessions = new Map();
  let lastSessionId = "";
  const log = typeof dependencies.log === "function" ? dependencies.log : () => {};
  const createManualSessionId = typeof dependencies.createManualSessionId === "function"
    ? dependencies.createManualSessionId
    : () => `manual-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const showAutomationBadge = typeof dependencies.showAutomationBadge === "function"
    ? dependencies.showAutomationBadge
    : async () => {};

  async function open(credentials, options = {}) {
    const config = dependencies.config || {};
    const browserName = String(config.browser || "chromium");
    const launchOptions = {
      slowMo: config.slowMo,
      ...(config.launchOptions || {}),
      headless: Boolean(options.headless),
    };
    const manualSessionId = createManualSessionId();
    const startedAt = new Date().toISOString();
    let browser = null;
    let browserSession = null;
    let context = null;
    let page = null;

    try {
      if (typeof dependencies.createBrowserSession === "function") {
        browserSession = await dependencies.createBrowserSession({
          browserEngines: dependencies.browserEngines,
          buildVisibleBrowserLaunchOptions: dependencies.buildVisibleBrowserLaunchOptions,
          config,
          contextOptions: {
            viewport: null,
          },
          launchOptions,
          log,
          purpose: "infornexus-auto-add-manual",
          runContext: options.browserRunContext || {
            automationId: "infornexus-auto-add-manual",
            browserMode: options.browserMode,
            headless: Boolean(options.headless),
            runId: manualSessionId,
          },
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
      } else {
        throw new Error("Shared browser session factory is required for Infor Nexus manual browser sessions.");
      }

      if (typeof page.setDefaultTimeout === "function") {
        page.setDefaultTimeout(Number(config.navigationTimeoutMs || 45000));
      }
      if (typeof page.setDefaultNavigationTimeout === "function") {
        page.setDefaultNavigationTimeout(Number(config.navigationTimeoutMs || 45000));
      }

      const showManualBadge = async (message, details = {}) => showAutomationBadge(page, {
        title: "Infor Nexus Auto Add 手动会话",
        message,
        details: {
          phase: "auto-add-manual",
          ...details,
        },
      });

      const session = {
        autoAddSearchUrl: "",
        browser,
        browserSession,
        closed: false,
        context,
        finalUrl: "",
        manualSessionId,
        page,
        startedAt,
        title: "",
      };
      bindSessionLifecycle(session);
      sessions.set(manualSessionId, session);
      lastSessionId = manualSessionId;

      await showManualBadge("正在打开 Infor Nexus 登录页", {
        phase: "open-login",
      });
      await page.goto(config.loginUrl || INFORNEXUS_AUTO_ADD_ORIGIN, {
        waitUntil: "domcontentloaded",
        timeout: Number(config.navigationTimeoutMs || 45000),
      });
      if (typeof dependencies.ensureLoggedIn !== "function") {
        throw new Error("Infornexus manual session requires ensureLoggedIn.");
      }
      await showManualBadge("正在确认 Infor Nexus 登录状态", {
        phase: "login",
      });
      await dependencies.ensureLoggedIn(page, credentials);
      if (Number(config.postLoginWaitMs || 0) > 0 && typeof page.waitForTimeout === "function") {
        await page.waitForTimeout(Number(config.postLoginWaitMs || 0));
      }

      await showManualBadge("登录完成，正在打开 Auto Add 查询页", {
        phase: "open-search",
      });
      const autoAddSearchUrl = await openInfornexusAutoAddSearchPage(page, {
        loginUrl: config.loginUrl,
        navigationTimeoutMs: Number(config.navigationTimeoutMs || 45000),
        postLoginWaitMs: Number(config.postLoginWaitMs || 0),
        searchUrl: config.autoAddSearchUrl,
      });
      session.autoAddSearchUrl = autoAddSearchUrl;
      session.finalUrl = getSafePageUrl(page);
      session.title = await getSafePageTitle(page);
      await showManualBadge("Auto Add 查询页已打开，等待手动操作", {
        phase: "ready",
      });

      if (typeof dependencies.onManualSessionReady === "function") {
        await dependencies.onManualSessionReady(session);
      }

      log("Opened Infornexus auto-add manual search session.", {
        autoAddSearchUrl,
        finalUrl: session.finalUrl,
        manualSessionId,
      });

      return {
        ok: true,
        loginSuccess: true,
        searchOpened: true,
        manualSessionId,
        autoAddSearchUrl,
        finalUrl: session.finalUrl,
        title: session.title,
        message: "Infor Nexus auto-add search page opened successfully.",
        generatedAt: new Date().toISOString(),
      };
    } catch (error) {
      await showAutomationBadge(page, {
        title: "Infor Nexus Auto Add 手动会话",
        message: "Auto Add 手动会话打开失败",
        details: {
          phase: "failed",
        },
      });
      sessions.delete(manualSessionId);
      if (lastSessionId === manualSessionId) {
        lastSessionId = latestOpenSession()?.manualSessionId || "";
      }
      if (browserSession && typeof browserSession.close === "function") {
        await browserSession.close();
      } else {
        await context?.close?.().catch(() => {});
        await browser?.close?.().catch(() => {});
      }
      throw error;
    }
  }

  async function close(reason = "manual-close", manualSessionId = "") {
    const session = manualSessionId
      ? sessions.get(String(manualSessionId))
      : latestOpenSession();
    if (!session) {
      return null;
    }

    await closeSession(session, reason);
    log("Closed Infornexus auto-add manual search session.", {
      manualSessionId: session.manualSessionId,
      reason,
    });
    return {
      manualSessionId: session.manualSessionId,
      reason,
    };
  }

  async function closeAll(reason = "manual-close-all") {
    const openSessions = Array.from(sessions.values());
    const closed = [];
    for (const session of openSessions) {
      const result = await close(reason, session.manualSessionId);
      if (result) {
        closed.push(result);
      }
    }
    return {
      count: closed.length,
      reason,
      sessions: closed,
    };
  }

  function getSessionSummary() {
    return summarizeSession(latestOpenSession());
  }

  function getSessionSummaries() {
    return Array.from(sessions.values())
      .map((session) => summarizeSession(session))
      .filter(Boolean);
  }

  function bindSessionLifecycle(session) {
    session.page?.on?.("close", () => markSessionClosed(session, "page-close"));
    session.page?.on?.("crash", () => markSessionClosed(session, "page-crash"));
    session.context?.on?.("close", () => markSessionClosed(session, "context-close"));
    session.browser?.on?.("disconnected", () => markSessionClosed(session, "browser-disconnected"));
  }

  function markSessionClosed(session, reason) {
    session.closed = true;
    session.closedAt = new Date().toISOString();
    session.closeReason = reason;
    sessions.delete(session.manualSessionId);
    if (lastSessionId === session.manualSessionId) {
      lastSessionId = latestOpenSession()?.manualSessionId || "";
    }
  }

  async function closeSession(session, reason) {
    session.closed = true;
    session.closedAt = new Date().toISOString();
    session.closeReason = reason;
    sessions.delete(session.manualSessionId);
    if (lastSessionId === session.manualSessionId) {
      lastSessionId = latestOpenSession()?.manualSessionId || "";
    }
    if (session.browserSession && typeof session.browserSession.close === "function") {
      await session.browserSession.close();
    } else {
      await session.context?.close?.().catch(() => {});
      await session.browser?.close?.().catch(() => {});
    }
  }

  function latestOpenSession() {
    if (lastSessionId && sessions.has(lastSessionId)) {
      return sessions.get(lastSessionId);
    }
    const allSessions = Array.from(sessions.values());
    return allSessions[allSessions.length - 1] || null;
  }

  function summarizeSession(session) {
    if (!session) {
      return null;
    }

    if (session.page?.isClosed?.()) {
      markSessionClosed(session, "page-closed");
      return null;
    }

    session.finalUrl = getSafePageUrl(session.page) || session.finalUrl;
    return {
      manualSessionId: session.manualSessionId,
      startedAt: session.startedAt,
      autoAddSearchUrl: session.autoAddSearchUrl,
      finalUrl: session.finalUrl,
      title: session.title,
    };
  }

  function getSafePageUrl(page) {
    if (typeof dependencies.safePageUrl === "function") {
      return String(dependencies.safePageUrl(page) || "");
    }
    return safePageUrl(page);
  }

  async function getSafePageTitle(page) {
    if (typeof dependencies.safePageTitle === "function") {
      return String(await dependencies.safePageTitle(page) || "");
    }
    return safePageTitle(page);
  }

  return {
    close,
    closeAll,
    getSessionSummary,
    getSessionSummaries,
    open,
  };
}

export async function collectInfornexusAutoAddSearchDiagnostics(page) {
  const [title, pageState] = await Promise.all([
    safePageTitle(page),
    page.evaluate((inputSelector) => {
      const candidates = Array.from(
        document.querySelectorAll('[name="TradeSearchCriteria_newSearchParams_searchText"]'),
      ).slice(0, 10).map((element) => {
        const rect = element.getBoundingClientRect();
        const style = window.getComputedStyle(element);
        const visible = Boolean(
          rect.width > 0
          && rect.height > 0
          && style.display !== "none"
          && style.visibility !== "hidden",
        );

        return {
          id: element.getAttribute("id") || "",
          name: element.getAttribute("name") || "",
          placeholder: element.getAttribute("placeholder") || "",
          title: element.getAttribute("title") || "",
          type: element.getAttribute("type") || "",
          formName: element.form?.getAttribute("name") || "",
          visible,
        };
      });

      return {
        hasTradecardForm: Boolean(document.querySelector('[name="tradecardForm"]')),
        targetInputCount: document.querySelectorAll(inputSelector).length,
        candidateCount: candidates.length,
        candidates,
      };
    }, INFORNEXUS_AUTO_ADD_SEARCH_INPUT_SELECTOR).catch((error) => ({
      hasTradecardForm: false,
      targetInputCount: 0,
      candidateCount: 0,
      candidates: [],
      error: error instanceof Error ? error.message : String(error),
    })),
  ]);

  return {
    url: safePageUrl(page),
    title,
    ...pageState,
  };
}

export function formatInfornexusAutoAddSearchDiagnostics(diagnostics, screenshotPath = "") {
  const candidates = Array.isArray(diagnostics?.candidates)
    ? diagnostics.candidates.map(formatCandidate).join("; ")
    : "";
  const parts = [
    "Diagnostics:",
    `url=${formatValue(diagnostics?.url)}`,
    `title=${formatValue(diagnostics?.title)}`,
    `screenshot=${formatValue(screenshotPath)}`,
    `tradecardForm=${Boolean(diagnostics?.hasTradecardForm)}`,
    `targetInputCount=${Number(diagnostics?.targetInputCount || 0)}`,
    `candidateCount=${Number(diagnostics?.candidateCount || 0)}`,
    `candidates=${candidates || "none"}`,
  ];

  if (diagnostics?.error) {
    parts.push(`diagnosticError=${formatValue(diagnostics.error)}`);
  }

  return parts.join(" ");
}

function resolveInfornexusAutoAddDownloadFileName(event) {
  const candidates = [String(event?.suggestedFilename || "")];
  try {
    const downloadUrl = new URL(String(event?.url || ""));
    candidates.push(downloadUrl.searchParams.get("filename") || "");
    candidates.push(decodeURIComponent(path.posix.basename(downloadUrl.pathname)));
  } catch {
    // The Chromium suggested filename remains the primary source.
  }

  for (const candidate of candidates) {
    const basename = path.posix.basename(String(candidate || "").replace(/\\/g, "/"));
    const safeName = basename
      .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, "_")
      .replace(/[. ]+$/g, "")
      .trim();
    if (safeName && safeName !== "." && safeName !== "..") {
      return safeName.slice(0, 180);
    }
  }

  return `infornexus-download-${Date.now()}.pdf`;
}

function preserveExistingInfornexusAutoAddDownload(filePath) {
  if (!existsSync(filePath)) {
    return "";
  }

  const parsed = path.parse(filePath);
  for (let index = 1; index < 10000; index += 1) {
    const preservedPath = path.join(parsed.dir, `${parsed.name} (${index})${parsed.ext}`);
    if (!existsSync(preservedPath)) {
      renameSync(filePath, preservedPath);
      return preservedPath;
    }
  }

  throw new Error(`Unable to preserve existing download after 9999 attempts: ${filePath}`);
}

function resolveInfornexusAutoAddCompletedFilePath(event, download, downloadDirectory) {
  const reportedFilePath = String(event?.filePath || "").trim();
  if (reportedFilePath) {
    return path.resolve(reportedFilePath);
  }
  if (downloadDirectory && download?.fileName) {
    return path.resolve(downloadDirectory, download.fileName);
  }
  return "";
}

function assertInfornexusAutoAddDownloadPath(filePath, downloadDirectory) {
  if (!path.isAbsolute(String(filePath || ""))) {
    throw new Error("Refusing to reveal a download without an absolute local file path.");
  }
  if (!downloadDirectory) {
    return;
  }

  const resolvedDirectory = path.resolve(downloadDirectory);
  const resolvedFilePath = path.resolve(filePath);
  const relativePath = path.relative(resolvedDirectory, resolvedFilePath);
  if (!relativePath || relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
    throw new Error("Refusing to reveal a file outside the Infornexus auto-add download directory.");
  }
}

async function revealInfornexusAutoAddDownloadInFolder(filePath) {
  if (process.platform !== "win32") {
    throw new Error("Showing a downloaded PDF in its folder is currently supported on Windows only.");
  }

  const explorerPath = process.env.SystemRoot
    ? path.join(process.env.SystemRoot, "explorer.exe")
    : "explorer.exe";
  await new Promise((resolve, reject) => {
    const child = spawn(explorerPath, [`/select,${filePath}`], {
      detached: true,
      shell: false,
      stdio: "ignore",
      windowsHide: false,
    });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

async function showInfornexusAutoAddDownloadNotice(context, initialPage, download, log) {
  const pages = typeof context.pages === "function" ? context.pages() : [initialPage];
  const candidates = Array.from(new Set([...(Array.isArray(pages) ? pages : []), initialPage])).filter(Boolean);
  let displayed = 0;

  for (const candidatePage of candidates) {
    if (candidatePage.isClosed?.()) {
      continue;
    }
    try {
      const pageUrl = new URL(String(candidatePage.url?.() || ""));
      if (pageUrl.origin !== INFORNEXUS_AUTO_ADD_ORIGIN) {
        continue;
      }
      await candidatePage.evaluate(
        ({ bindingName, fileName, noticeId }) => {
          document.getElementById(noticeId)?.remove();

          const host = document.createElement("div");
          host.id = noticeId;
          host.style.cssText = [
            "all:initial",
            "position:fixed",
            "right:20px",
            "bottom:20px",
            "z-index:2147483647",
            "font-family:'Microsoft YaHei UI','Segoe UI',sans-serif",
          ].join(";");
          const shadow = host.attachShadow({ mode: "open" });
          const panel = document.createElement("div");
          panel.style.cssText = [
            "box-sizing:border-box",
            "width:330px",
            "padding:16px",
            "border:1px solid #cbd5e1",
            "border-radius:12px",
            "background:#ffffff",
            "box-shadow:0 16px 36px rgba(15,23,42,.22)",
            "color:#0f172a",
          ].join(";");

          const header = document.createElement("div");
          header.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:12px";
          const title = document.createElement("strong");
          title.textContent = "PDF 已下载到本机";
          title.style.cssText = "font-size:15px;line-height:22px";
          const close = document.createElement("button");
          close.type = "button";
          close.textContent = "×";
          close.setAttribute("aria-label", "关闭下载提示");
          close.style.cssText = "border:0;background:transparent;color:#64748b;font-size:22px;line-height:22px;cursor:pointer";
          close.addEventListener("click", () => host.remove());
          header.append(title, close);

          const name = document.createElement("div");
          name.textContent = fileName;
          name.style.cssText = "margin-top:8px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#475569;font-size:13px";
          name.title = fileName;

          const action = document.createElement("button");
          action.type = "button";
          action.textContent = "在文件夹中显示";
          action.style.cssText = [
            "width:100%",
            "margin-top:14px",
            "padding:9px 14px",
            "border:0",
            "border-radius:8px",
            "background:#2563eb",
            "color:#ffffff",
            "font-size:14px",
            "font-weight:600",
            "cursor:pointer",
          ].join(";");
          const status = document.createElement("div");
          status.style.cssText = "min-height:18px;margin-top:8px;color:#64748b;font-size:12px;line-height:18px";

          action.addEventListener("click", async () => {
            action.disabled = true;
            action.style.opacity = ".68";
            status.textContent = "正在打开文件夹…";
            try {
              const invoke = window[bindingName];
              if (typeof invoke !== "function") {
                throw new Error("本机下载服务未连接");
              }
              await invoke({ action: "show-in-folder", fileName });
              status.textContent = "已打开文件夹并选中文件";
              window.setTimeout(() => host.remove(), 1800);
            } catch (error) {
              status.textContent = `打开失败：${error instanceof Error ? error.message : String(error)}`;
              action.disabled = false;
              action.style.opacity = "1";
            }
          });

          panel.append(header, name, action, status);
          shadow.append(panel);
          (document.body || document.documentElement).append(host);
        },
        {
          bindingName: INFORNEXUS_AUTO_ADD_DOWNLOAD_ACTION_BINDING,
          fileName: download.fileName,
          noticeId: INFORNEXUS_AUTO_ADD_DOWNLOAD_NOTICE_ID,
        },
      );
      displayed += 1;
    } catch (error) {
      log("Unable to show the Infornexus auto-add download notice on a page.", {
        fileName: download.fileName,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (displayed === 0) {
    log("Infornexus auto-add PDF completed without an available page for the download notice.", {
      fileName: download.fileName,
      filePath: download.filePath,
    });
  }
}

function formatCandidate(candidate) {
  return `{id=${formatValue(candidate?.id)}, name=${formatValue(candidate?.name)}, placeholder=${formatValue(candidate?.placeholder)}, title=${formatValue(candidate?.title)}, type=${formatValue(candidate?.type)}, form=${formatValue(candidate?.formName)}, visible=${Boolean(candidate?.visible)}}`;
}

function resolveInfornexusLoginOrigin(loginUrl) {
  const parsedUrl = new URL(String(loginUrl || INFORNEXUS_AUTO_ADD_ORIGIN).trim() || INFORNEXUS_AUTO_ADD_ORIGIN);
  if (parsedUrl.protocol !== "https:") {
    throw new Error(`Infornexus login URL must use https: ${parsedUrl.toString()}`);
  }
  return parsedUrl.origin;
}

function formatValue(value) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  return text || "(empty)";
}

function safePageUrl(page) {
  try {
    return String(page?.url?.() || "");
  } catch {
    return "";
  }
}

async function safePageTitle(page) {
  try {
    return String(await page?.title?.() || "");
  } catch {
    return "";
  }
}
