"use strict";

const { spawn } = require("node:child_process");
const { mkdir, writeFile } = require("node:fs/promises");
const http = require("node:http");
const https = require("node:https");
const path = require("node:path");

const EXECUTOR_INHERITED_ENV_KEYS = Object.freeze([
  "PATH",
  "HOME",
  "LANG",
  "LANGUAGE",
  "LC_ALL",
  "LC_CTYPE",
  "TZ",
  "TMPDIR",
  "TMP",
  "TEMP",
  "XDG_CACHE_HOME",
  "XDG_CONFIG_HOME",
  "PLAYWRIGHT_BROWSERS_PATH",
  "PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD",
  "TOS_CHROMIUM_EXECUTABLE_PATH",
]);
const MAX_TRANSIENT_BROWSER_ATTEMPTS = 3;
const TRANSIENT_BROWSER_RETRY_DELAY_MS = 2000;
const UNLIMITED_TICKET_COUNT = Number.MAX_SAFE_INTEGER;
const DEFAULT_EXECUTION_TIMEOUT_MS = 12 * 60 * 60 * 1000;
const MAX_EXECUTION_TIMEOUT_MS = 24 * 60 * 60 * 1000;


async function runScheduledTicketJob({ jobId, log = () => {} }) {
  const config = readConfig();
  let resolvedJobId = String(jobId || "").trim();
  let child = null;
  try {
    if (!resolvedJobId) {
      const claimed = await claimBackendJob(config);
      resolvedJobId = String(claimed.job?.jobId || "").trim();
      if (!resolvedJobId) {
        return {
          ok: true,
          skipped: true,
          status: "idle",
          message: claimed.message || "当前没有到期任务。",
        };
      }
    }

    const jobPayload = await readBackendJobPayload(config, resolvedJobId);
    await prepareExecutorConfig(config);
    child = startExecutor(config, log);
    await waitForExecutor(config, child);
    const executorPayload = {
      ...(jobPayload.payload || {}),
      maxTicketCount: normalizeTicketLimitForExecutor(
        jobPayload.payload?.maxTicketCount
      ),
      backendBaseUrl: config.backendBaseUrl,
      checkpoint: {
        ...(jobPayload.payload?.checkpoint || {}),
        backendBaseUrl: config.backendBaseUrl,
      },
    };
    log(
      `[ticket-playwright] auxiliary workbooks: `
      + `release=${countWorkbookPayloads(executorPayload, "releaseLookupFiles", "releaseLookupFileBase64")}, `
      + `factoryPrice=${countWorkbookPayloads(executorPayload, "factoryPriceFiles", "factoryPriceFileBase64")}`
    );
    let result = null;
    for (
      let browserAttempt = 1;
      browserAttempt <= MAX_TRANSIENT_BROWSER_ATTEMPTS;
      browserAttempt += 1
    ) {
      const response = await fetchWithTimeout(
        `${config.executorUrl}/api/run-ticket-owner-statistics`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Executor-Token": config.internalExecutorToken,
          },
          body: JSON.stringify(executorPayload),
        },
        config.executionTimeoutMs
      );
      const raw = await response.text();
      result = sanitizeExecutorResult(
        parseExecutorResult(raw, response.status)
      );
      if (
        !isTransientBrowserResult(result)
        || browserAttempt >= MAX_TRANSIENT_BROWSER_ATTEMPTS
      ) {
        break;
      }
      log(
        `[ticket-playwright] transient browser failure; rebuilding session `
        + `(${browserAttempt}/${MAX_TRANSIENT_BROWSER_ATTEMPTS})`
      );
      await stopExecutor(child);
      child = null;
      await delay(TRANSIENT_BROWSER_RETRY_DELAY_MS);
      child = startExecutor(config, log);
      await waitForExecutor(config, child);
    }
    const completion = await completeBackendJob(config, resolvedJobId, result);
    return {
      ok: completion.ok,
      jobId: resolvedJobId,
      runId: jobPayload.runId || "",
      recipientEmail: String(jobPayload.notificationEmail || "").trim(),
      status: completion.job?.status || (result.ok ? "success" : "failed"),
      message: completion.job?.message || result.message || "",
      rowCount: Number(completion.job?.resultSummary?.rowCount || 0),
      failedTicketCount: Number(completion.job?.resultSummary?.failedTicketCount || 0),
      files: (completion.files || []).map((file) => ({
        fileRole: file.fileRole,
        fileName: file.originalFilename || file.fileName || "",
        downloadPath: file.downloadPath || "",
      })),
    };
  } catch (error) {
    if (resolvedJobId) {
      await completeBackendJob(config, resolvedJobId, {
        ok: false,
        loginSuccess: false,
        message: error?.message || "服务器定时采集失败。",
        scheduledNodeFailure: true,
      }).catch(() => {});
    }
    throw error;
  } finally {
    await stopExecutor(child);
  }
}


function countWorkbookPayloads(payload, listKey, singleBase64Key) {
  const files = Array.isArray(payload?.[listKey]) ? payload[listKey] : [];
  if (files.length) return files.length;
  return String(payload?.[singleBase64Key] || "").trim() ? 1 : 0;
}


function readConfig() {
  const backendBaseUrl = normalizeBaseUrl(
    process.env.TOS_BACKEND_INTERNAL_URL || "http://host.docker.internal/tos/desktop-api"
  );
  const schedulerToken = String(process.env.TOS_N8N_SERVICE_TOKEN || "").trim();
  const internalExecutorToken = String(process.env.TOS_INTERNAL_EXECUTOR_TOKEN || "").trim();
  const executorRoot = path.resolve(
    process.env.TOS_TICKET_EXECUTOR_ROOT ||
    "/opt/tos/tms-electron-app/automation-apps/microsoft-login-n8n-demo"
  );
  const dataRoot = path.resolve(process.env.TOS_TICKET_EXECUTOR_DATA_DIR || "/data/executor");
  const port = toPositiveInteger(process.env.TOS_INTERNAL_EXECUTOR_PORT, 3102);
  if (!schedulerToken || !internalExecutorToken) {
    throw new Error("n8n Ticket Playwright secrets are not configured.");
  }
  return {
    backendBaseUrl,
    schedulerToken,
    internalExecutorToken,
    executorRoot,
    dataRoot,
    port,
    executionTimeoutMs: toBoundedPositiveInteger(
      process.env.TOS_TICKET_EXECUTION_TIMEOUT_MS,
      DEFAULT_EXECUTION_TIMEOUT_MS,
      MAX_EXECUTION_TIMEOUT_MS
    ),
    executorUrl: `http://127.0.0.1:${port}`,
    loginUrl: String(process.env.TOS_TICKET_LOGIN_URL || "").trim(),
  };
}


async function prepareExecutorConfig(config) {
  await mkdir(config.dataRoot, { recursive: true });
  const payload = {
    host: "127.0.0.1",
    port: config.port,
    token: config.internalExecutorToken,
    ...(config.loginUrl ? { loginUrl: config.loginUrl } : {}),
    browser: "chromium",
    headless: true,
    slowMo: 0,
    navigationTimeoutMs: 300000,
    taskCenterLoadTimeoutMs: 300000,
    postLoginWaitMs: 1200,
    staySignedInAction: "no",
    keepBrowserOpenOnErrorMs: 0,
    launchOptions: {
      executablePath: String(
        process.env.TOS_CHROMIUM_EXECUTABLE_PATH || "/usr/bin/chromium"
      ).trim(),
      args: [
        "--disable-dev-shm-usage",
        "--disable-gpu",
      ],
    },
  };
  await writeFile(
    path.join(config.dataRoot, "executor.config.local.json"),
    `${JSON.stringify(payload, null, 2)}\n`,
    "utf8"
  );
}


function startExecutor(config, log) {
  const entry = path.join(config.executorRoot, "server.mjs");
  const child = spawn(process.execPath, [entry], {
    cwd: config.executorRoot,
    env: buildExecutorEnvironment(config),
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (chunk) => log(`[ticket-playwright] ${String(chunk).trimEnd()}`));
  child.stderr?.on("data", (chunk) => log(`[ticket-playwright] ${String(chunk).trimEnd()}`));
  child.once("error", (error) => {
    child.startError = error;
    log(`[ticket-playwright] failed to start: ${error?.message || error}`);
  });
  return child;
}


function buildExecutorEnvironment(config) {
  // Do not expose n8n credentials, database settings, or service tokens to the
  // browser child process. Authentication is delivered through its private
  // runtime config and one job payload instead.
  const environment = {};
  for (const key of EXECUTOR_INHERITED_ENV_KEYS) {
    if (process.env[key] !== undefined) {
      environment[key] = String(process.env[key]);
    }
  }
  return {
    ...environment,
    TMS_PLAYWRIGHT_HOST: "127.0.0.1",
    TMS_PLAYWRIGHT_PORT: String(config.port),
    TMS_PLAYWRIGHT_DATA_DIR: config.dataRoot,
    TOS_AUTOMATION_APP_ID: "ticket-owner-scheduled-n8n",
    TOS_AUTOMATION_MODULE_SOURCE: "n8n-playwright-node",
  };
}


async function waitForExecutor(config, child) {
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    if (child?.startError) throw child.startError;
    if (child?.exitCode !== null) {
      throw new Error(`n8n 内部 Playwright 执行器提前退出（exit ${child.exitCode}）。`);
    }
    try {
      const health = await fetchJson(`${config.executorUrl}/api/health`, {}, 3000);
      if (health?.ok) return;
    } catch {
      // The child process is still starting.
    }
    await delay(750);
  }
  throw new Error("n8n 内部 Playwright 执行器启动超时。");
}


async function claimBackendJob(config) {
  return await fetchJson(
    `${config.backendBaseUrl}/api/automation/ticket-owner-statistics/scheduler/jobs/claim`,
    {
      method: "POST",
      headers: {
        "X-TOS-Scheduler-Token": config.schedulerToken,
      },
    },
    30000
  );
}


async function readBackendJobPayload(config, jobId) {
  return await fetchJson(
    `${config.backendBaseUrl}/api/automation/ticket-owner-statistics/scheduler/jobs/${encodeURIComponent(jobId)}/payload`,
    {
      method: "GET",
      headers: {
        "X-TOS-Scheduler-Token": config.schedulerToken,
      },
    },
    30000
  );
}


async function completeBackendJob(config, jobId, result) {
  return await fetchJson(
    `${config.backendBaseUrl}/api/automation/ticket-owner-statistics/scheduler/jobs/${encodeURIComponent(jobId)}/complete`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-TOS-Scheduler-Token": config.schedulerToken,
      },
      body: JSON.stringify({ result }),
    },
    120000
  );
}


async function stopExecutor(child) {
  if (!child || child.exitCode !== null) return;
  child.kill("SIGTERM");
  await waitForChildExit(child, 5000);
  if (child.exitCode === null) {
    child.kill("SIGKILL");
    await waitForChildExit(child, 2000);
  }
}


function waitForChildExit(child, timeoutMs) {
  if (!child || child.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.off("exit", finish);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    child.once("exit", finish);
  });
}


function parseExecutorResult(raw, status) {
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {
      ok: false,
      loginSuccess: false,
      message: `Playwright executor returned invalid JSON (HTTP ${status}).`,
    };
  }
}


function sanitizeExecutorResult(value) {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeExecutorResult(item));
  }
  if (!value || typeof value !== "object") return value;

  const sanitized = {};
  for (const [key, item] of Object.entries(value)) {
    if (/(password|secret|token|cookie)/i.test(key)) continue;
    sanitized[key] = sanitizeExecutorResult(item);
  }
  return sanitized;
}

function isTransientBrowserResult(result) {
  if (!result || result.ok === true) return false;
  const diagnostics = [
    result.message,
    result.finalUrl,
    result.title,
    result.pageTextSnippet,
    result.visibleError,
  ].map((value) => String(value || "")).join("\n");
  return /chrome-error:\/\/|ERR_(?:TIMED_OUT|CONNECTION_|NETWORK_CHANGED|NAME_NOT_RESOLVED)|site can.?t be reached|took too long to respond|timed out after \d+\s*ms/i
    .test(diagnostics);
}


async function fetchWithTimeout(url, options = {}, timeoutMs = 30000) {
  const target = new URL(url);
  const transport = target.protocol === "https:" ? https : http;
  const effectiveTimeoutMs = toPositiveInteger(timeoutMs, 30000);

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener?.("abort", abortRequest);
      callback(value);
    };
    const fail = (error) => finish(reject, error);
    const request = transport.request(
      target,
      {
        method: options.method || "GET",
        headers: options.headers || {},
        agent: false,
      },
      (incoming) => {
        const chunks = [];
        incoming.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
        incoming.on("aborted", () => {
          fail(new Error(`Executor response was interrupted for ${target.origin}.`));
        });
        incoming.on("error", fail);
        incoming.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          const status = Number(incoming.statusCode || 0);
          finish(resolve, {
            ok: status >= 200 && status < 300,
            status,
            headers: incoming.headers,
            text: async () => raw,
          });
        });
      }
    );
    const abortRequest = () => {
      request.destroy(new Error(`Executor request was aborted for ${target.origin}.`));
    };
    const timer = setTimeout(() => {
      request.destroy(
        new Error(`Executor request timed out after ${effectiveTimeoutMs} ms.`)
      );
    }, effectiveTimeoutMs);

    request.on("error", fail);
    options.signal?.addEventListener?.("abort", abortRequest, { once: true });
    if (options.body !== undefined && options.body !== null) {
      request.write(options.body);
    }
    request.end();
  });
}


async function fetchJson(url, options = {}, timeoutMs = 30000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
  const raw = await response.text();
  let payload = {};
  try {
    payload = raw ? JSON.parse(raw) : {};
  } catch {
    payload = {};
  }
  if (!response.ok) {
    throw new Error(String(payload.detail || payload.message || `HTTP ${response.status}`));
  }
  return payload;
}


function normalizeBaseUrl(value) {
  return String(value || "").trim().replace(/\/+$/, "");
}


function toPositiveInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}


function toBoundedPositiveInteger(value, fallback, maximum) {
  return Math.min(toPositiveInteger(value, fallback), maximum);
}


function normalizeTicketLimitForExecutor(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0
    ? Math.floor(parsed)
    : UNLIMITED_TICKET_COUNT;
}


function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}


module.exports = {
  _fetchWithTimeout: fetchWithTimeout,
  _isTransientBrowserResult: isTransientBrowserResult,
  _normalizeTicketLimitForExecutor: normalizeTicketLimitForExecutor,
  _readConfig: readConfig,
  runScheduledTicketJob,
};
