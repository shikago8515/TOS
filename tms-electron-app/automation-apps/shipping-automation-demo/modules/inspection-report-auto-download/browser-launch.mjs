export const INSPECTION_REPORT_BROWSER_ENGINE = "chromium";
export const INSPECTION_REPORT_BROWSER_CHANNEL = "chrome";

export function buildInspectionReportChromeLaunchOptions(baseOptions = {}, overrides = {}) {
  return {
    ...(baseOptions && typeof baseOptions === "object" ? baseOptions : {}),
    ...(overrides && typeof overrides === "object" ? overrides : {}),
    // Playwright 仍使用 Chromium 引擎，但固定启动本机 Google Chrome，
    // 不继承整个小助手默认的 msedge channel。
    channel: INSPECTION_REPORT_BROWSER_CHANNEL,
  };
}
