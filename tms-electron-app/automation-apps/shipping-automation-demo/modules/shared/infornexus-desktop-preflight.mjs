import { existsSync } from "node:fs";
import path from "node:path";

export const DESKTOP_UTILITY_TIMEOUT_CODE = "INFORNEXUS_DESKTOP_UTILITY_TIMEOUT";
export const WEB_EXTENSION_PREFLIGHT_CODE = "INFORNEXUS_WEB_EXTENSION_PREFLIGHT";

export function assertInforNexusDesktopBridgeInstallationReady(options = {}) {
  const extensionPath = String(options.extensionPath || "").trim();
  const missingFiles = ["manifest.json", "content.js", "webextensioncomm.js"]
    .filter((fileName) => !extensionPath || !existsSync(path.join(extensionPath, fileName)));
  const diagnostics = options.diagnostics && typeof options.diagnostics === "object"
    ? options.diagnostics
    : {};
  let message = "";
  if (String(options.browserName || "").toLowerCase() !== "chromium") {
    message = "YUEN TAI+XO 定时任务必须使用 Chromium/Chrome 才能加载 Infor Nexus Web Extension。";
  } else if (options.browserLaunchOptions?.headless) {
    message = "YUEN TAI+XO 定时任务必须使用可视 Chrome，不能使用无头浏览器。";
  } else if (missingFiles.length > 0) {
    message = `Infor Nexus Web Extension 不完整，缺少：${missingFiles.join(", ")}。请更新 TOS 小助手业务模块。`;
  } else if (!diagnostics.nativeHostRegistered) {
    message = "Infor Nexus Web Extension 已找到，但 Desktop Utility Native Messaging 未注册。请启动或修复 Desktop Utility 后重试。";
  }
  if (!message) {
    options.log?.("Infor Nexus Web Extension installation preflight passed.", {
      extensionPath,
      activeBrowser: diagnostics.activeBrowser,
      nativeHostRegistered: diagnostics.nativeHostRegistered,
    });
    return diagnostics;
  }
  const error = new Error(message);
  error.code = WEB_EXTENSION_PREFLIGHT_CODE;
  error.desktopBridge = diagnostics;
  throw error;
}

export async function waitForInforNexusDesktopBridgeReady(options = {}) {
  const page = options.page;
  const timeoutMs = Math.max(1000, Number(options.timeoutMs || 30000));
  const startedAt = Date.now();
  let lastProbe = null;
  while (Date.now() - startedAt < timeoutMs) {
    const frameProbes = [];
    for (const frame of page.frames()) {
      const probe = await frame.evaluate(() => {
        const extensionApi = window.WebExtensionCommFn;
        if (!extensionApi || typeof extensionApi.getInstance !== "function") {
          return { scriptLoaded: false, currentPort: "" };
        }
        try {
          const instance = extensionApi.getInstance("PackByScan");
          return {
            scriptLoaded: true,
            currentPort: String(instance?.getCurrentPort?.() || ""),
          };
        } catch (error) {
          return {
            scriptLoaded: true,
            currentPort: "",
            error: error instanceof Error ? error.message : String(error || ""),
          };
        }
      }).catch(() => ({ scriptLoaded: false, currentPort: "" }));
      frameProbes.push(probe);
    }
    const scriptLoaded = frameProbes.some((probe) => probe.scriptLoaded);
    const currentPort = frameProbes.map((probe) => String(probe.currentPort || "")).find(Boolean) || "";
    const connectionIssue = typeof options.getConnectionIssue === "function"
      ? await options.getConnectionIssue(page)
      : null;
    lastProbe = { scriptLoaded, currentPort, connectionIssue };
    if (scriptLoaded && currentPort) {
      options.log?.("Infor Nexus Web Extension and Desktop Utility runtime preflight passed.", {
        currentPort,
        waitedMs: Date.now() - startedAt,
      });
      return lastProbe;
    }
    await page.waitForTimeout(500).catch(() => {});
  }

  const extensionLoaded = Boolean(lastProbe?.scriptLoaded);
  const message = extensionLoaded
    ? String(options.desktopUtilityErrorMessage || "").trim()
      || "Infor Nexus Web Extension 已加载，但未连接 Desktop Utility。"
    : "Infor Nexus Web Extension 没有注入 Print-Scan-Ship 页面，请更新小助手业务模块并重新创建定时任务。";
  const error = new Error(message);
  error.code = extensionLoaded ? DESKTOP_UTILITY_TIMEOUT_CODE : WEB_EXTENSION_PREFLIGHT_CODE;
  error.desktopUtility = lastProbe;
  throw error;
}
