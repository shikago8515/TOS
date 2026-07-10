import { runDispatchAutomationWorkflow } from "./workflow.mjs";

export const moduleDefinition = {
  id: "dispatch-automation",
  title: "Dispatch 自动化",
  frontendEntryId: "dispatch-automation",
  routePaths: ["/run-dispatch-automation-file", "/api/run-dispatch-automation-file"],
};

export function isDispatchAutomationRoute(requestPath) {
  return moduleDefinition.routePaths.includes(requestPath);
}

export function createDispatchAutomation(deps) {
  const {
    config,
    log,
    normalizeUploadFileName,
    recordCompletedRun,
    registerActiveRun,
    resolveCredentials,
    unregisterActiveRun,
  } = deps;

  async function handleRequest(body) {
    let credentials = null;
    let inputFileName = "";
    try {
      credentials = resolveCredentials(body);
      inputFileName = normalizeUploadFileName(body);
    } catch (error) {
      const formatted = formatDispatchAutomationError(error);
      return {
        statusCode: formatted.statusCode,
        body: {
          ok: false,
          generatedAt: new Date().toISOString(),
          stage: formatted.stage,
          message: formatted.message,
          detail: formatted.detail,
          inputMode: "dispatch-automation",
          inputFileName,
          automationImplemented: false,
        },
      };
    }

    const headless = resolveRunHeadless(body, config);
    const downloadDirectory = resolveOptionalDirectory(body);
    const activeRun = registerActiveRun({
      action: "run-dispatch-automation-file",
      automationId: moduleDefinition.frontendEntryId,
      browser: config.browser,
      headless,
      inputFileName,
      inputMode: "dispatch-automation",
      downloadDirectory,
      progress: {
        phase: "准备 Dispatch 自动化",
        message: "正在准备登录 Infor Nexus 并进入主页。",
        totalCount: 1,
        completedCount: 0,
        updatedAt: new Date().toISOString(),
      },
    });

    try {
      const result = await runDispatchAutomationWorkflow({
        ...deps,
        activeRun,
        credentials,
        downloadDirectory,
        headless,
        inputFileName,
      });

      recordCompletedRun({
        runId: activeRun.runId,
        startedAt: activeRun.startedAt,
        finishedAt: result.generatedAt,
        ok: result.ok,
        finalUrl: result.finalUrl,
        headless,
        inputFileName,
        inputMode: "dispatch-automation",
        automationImplemented: false,
        loginSuccess: result.loginSuccess,
        homeOpened: result.homeOpened,
        progress: result.progress,
      });

      return {
        statusCode: result.statusCode,
        body: result,
      };
    } catch (error) {
      const formatted = formatDispatchAutomationError(error);
      const failedAt = new Date().toISOString();
      log("Dispatch automation failed before response.", {
        runId: activeRun.runId,
        message: formatted.message,
        stage: formatted.stage,
      });
      recordCompletedRun({
        runId: activeRun.runId,
        startedAt: activeRun.startedAt,
        finishedAt: failedAt,
        ok: false,
        status: "failed",
        headless,
        inputFileName,
        inputMode: "dispatch-automation",
        automationImplemented: false,
        stage: formatted.stage,
        message: formatted.message,
        detail: formatted.detail,
        progress: activeRun.progress || null,
      });
      return {
        statusCode: formatted.statusCode,
        body: {
          ok: false,
          runId: activeRun.runId,
          generatedAt: failedAt,
          stage: formatted.stage,
          message: formatted.message,
          detail: formatted.detail,
          inputFileName,
          inputMode: "dispatch-automation",
          automationImplemented: false,
          progress: activeRun.progress || null,
        },
      };
    } finally {
      unregisterActiveRun(activeRun.runId);
    }
  }

  return {
    handleRequest,
    moduleDefinition,
  };
}

function resolveRunHeadless(body, config) {
  const value = body?.headless;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["1", "true", "yes", "y", "on"].includes(normalized)) return true;
    if (["0", "false", "no", "n", "off"].includes(normalized)) return false;
  }
  return Boolean(config.headless);
}

function resolveOptionalDirectory(body) {
  return String(
    body?.downloadDirectory
      || body?.saveDirectory
      || body?.outputDirectory
      || "",
  ).trim();
}

function formatDispatchAutomationError(error) {
  const statusCode = Number(error?.statusCode || error?.status || 500);
  const message = error instanceof Error ? error.message : String(error || "Dispatch 自动化执行失败。");
  return {
    statusCode: Number.isFinite(statusCode) ? statusCode : 500,
    stage: String(error?.stage || "Dispatch 自动化"),
    message,
    detail: String(error?.stack || message),
  };
}
