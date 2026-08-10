"use strict";

const assert = require("node:assert/strict");
const { mkdtemp, readFile, rm, writeFile } = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const {
  _fetchWithTimeout,
  _isTransientBrowserResult,
  _normalizeTicketLimitForExecutor,
  _readConfig,
  runScheduledTicketJob,
} = require("./runner");


function restoreEnvironment(name, value) {
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
}


test("long executor request uses the explicit timeout instead of fetch header limits", async () => {
  const server = http.createServer((_request, response) => {
    setTimeout(() => {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ ok: true }));
    }, 80);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();

  try {
    const response = await _fetchWithTimeout(
      `http://127.0.0.1:${address.port}/slow`,
      { method: "POST", body: "{}" },
      500
    );
    assert.equal(response.status, 200);
    assert.deepEqual(JSON.parse(await response.text()), { ok: true });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});


test("long executor request still honors its configured timeout", async () => {
  const server = http.createServer((_request, response) => {
    setTimeout(() => response.end("{}"), 200);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();

  try {
    await assert.rejects(
      _fetchWithTimeout(
        `http://127.0.0.1:${address.port}/timeout`,
        { method: "POST", body: "{}" },
        30
      ),
      /timed out after 30 ms/
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("retries only transient browser and network failures", () => {
  assert.equal(_isTransientBrowserResult({
    ok: false,
    finalUrl: "chrome-error://chromewebdata/",
    pageTextSnippet: "This site can’t be reached ERR_TIMED_OUT",
  }), true);
  assert.equal(_isTransientBrowserResult({
    ok: false,
    message: "Timed out after 20000ms.",
  }), true);
  assert.equal(_isTransientBrowserResult({
    ok: false,
    message: "request-first OData lookup missing: Request, PO Number",
  }), false);
  assert.equal(_isTransientBrowserResult({ ok: true }), false);
});


test("zero ticket limit means all Task Center tasks without a configured cap", () => {
  assert.equal(_normalizeTicketLimitForExecutor(0), Number.MAX_SAFE_INTEGER);
  assert.equal(_normalizeTicketLimitForExecutor(undefined), Number.MAX_SAFE_INTEGER);
  assert.equal(_normalizeTicketLimitForExecutor(250), 250);
});

test("unlimited jobs have a twelve-hour default execution window", () => {
  const previous = {
    scheduler: process.env.TOS_N8N_SERVICE_TOKEN,
    executor: process.env.TOS_INTERNAL_EXECUTOR_TOKEN,
    timeout: process.env.TOS_TICKET_EXECUTION_TIMEOUT_MS,
  };
  process.env.TOS_N8N_SERVICE_TOKEN = "scheduler-test-token";
  process.env.TOS_INTERNAL_EXECUTOR_TOKEN = "executor-test-token";
  delete process.env.TOS_TICKET_EXECUTION_TIMEOUT_MS;
  try {
    assert.equal(_readConfig().executionTimeoutMs, 12 * 60 * 60 * 1000);
    process.env.TOS_TICKET_EXECUTION_TIMEOUT_MS = String(48 * 60 * 60 * 1000);
    assert.equal(_readConfig().executionTimeoutMs, 24 * 60 * 60 * 1000);
  } finally {
    restoreEnvironment("TOS_N8N_SERVICE_TOKEN", previous.scheduler);
    restoreEnvironment("TOS_INTERNAL_EXECUTOR_TOKEN", previous.executor);
    restoreEnvironment("TOS_TICKET_EXECUTION_TIMEOUT_MS", previous.timeout);
  }
});


test("returns idle without starting Playwright when no schedule is due", async () => {
  const requests = [];
  const server = http.createServer((request, response) => {
    requests.push({
      method: request.method,
      url: request.url,
      token: request.headers["x-tos-scheduler-token"],
    });
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({
      ok: true,
      job: null,
      message: "当前没有到期任务。",
    }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const previous = {
    backend: process.env.TOS_BACKEND_INTERNAL_URL,
    scheduler: process.env.TOS_N8N_SERVICE_TOKEN,
    executor: process.env.TOS_INTERNAL_EXECUTOR_TOKEN,
  };
  process.env.TOS_BACKEND_INTERNAL_URL = `http://127.0.0.1:${address.port}`;
  process.env.TOS_N8N_SERVICE_TOKEN = "scheduler-test-token";
  process.env.TOS_INTERNAL_EXECUTOR_TOKEN = "executor-test-token";

  try {
    const result = await runScheduledTicketJob({});
    assert.deepEqual(result, {
      ok: true,
      skipped: true,
      status: "idle",
      message: "当前没有到期任务。",
    });
    assert.deepEqual(requests, [{
      method: "POST",
      url: "/api/automation/ticket-owner-statistics/scheduler/jobs/claim",
      token: "scheduler-test-token",
    }]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    restoreEnv("TOS_BACKEND_INTERNAL_URL", previous.backend);
    restoreEnv("TOS_N8N_SERVICE_TOKEN", previous.scheduler);
    restoreEnv("TOS_INTERNAL_EXECUTOR_TOKEN", previous.executor);
  }
});


test("claims a due job, runs the isolated executor, archives the result, and stops it", async () => {
  const requests = [];
  let completionBody = null;
  const backend = http.createServer(async (request, response) => {
    const body = await readRequestJson(request);
    requests.push({
      method: request.method,
      url: request.url,
      token: request.headers["x-tos-scheduler-token"],
    });

    if (request.method === "POST" && request.url === "/api/automation/ticket-owner-statistics/scheduler/jobs/claim") {
      return sendJson(response, 200, {
        ok: true,
        job: { jobId: "ticket-job-test" },
      });
    }
    if (request.method === "GET" && request.url === "/api/automation/ticket-owner-statistics/scheduler/jobs/ticket-job-test/payload") {
      return sendJson(response, 200, {
        ok: true,
        jobId: "ticket-job-test",
        runId: "run-test",
        notificationEmail: "reports@example.com",
        payload: {
          username: "ticket.user@example.com",
          password: "transient-password",
          maxTicketCount: 10,
          releaseLookupFiles: [{
            fileName: "PODD.xlsx",
            base64: "release-base64",
          }],
          factoryPriceFiles: [{
            fileName: "Factory Price.xlsx",
            base64: "factory-price-base64",
          }],
          checkpoint: {
            enabled: true,
            batchId: "batch-test",
            attemptId: "attempt-test",
          },
        },
      });
    }
    if (request.method === "POST" && request.url === "/api/automation/ticket-owner-statistics/scheduler/jobs/ticket-job-test/complete") {
      completionBody = body;
      return sendJson(response, 200, {
        ok: true,
        job: {
          status: "success",
          message: "定时采集完成。",
          resultSummary: {
            rowCount: 3,
            failedTicketCount: 0,
          },
        },
        files: [
          {
            fileRole: "result_excel",
            originalFilename: "Ticket ownership.xlsx",
            downloadPath: "/api/automation/runs/run-test/files/1/download",
          },
        ],
      });
    }
    return sendJson(response, 404, { detail: "not found" });
  });
  await new Promise((resolve) => backend.listen(0, "127.0.0.1", resolve));

  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "tos-ticket-n8n-test-"));
  const executorRoot = path.join(tempRoot, "executor");
  const dataRoot = path.join(tempRoot, "data");
  await require("node:fs/promises").mkdir(executorRoot, { recursive: true });
  await writeFile(
    path.join(executorRoot, "server.mjs"),
    fakeExecutorSource(),
    "utf8"
  );
  const executorPort = await reservePort();
  const previous = readTestEnv();
  const address = backend.address();
  process.env.TOS_BACKEND_INTERNAL_URL = `http://127.0.0.1:${address.port}`;
  process.env.TOS_N8N_SERVICE_TOKEN = "scheduler-test-token";
  process.env.TOS_INTERNAL_EXECUTOR_TOKEN = "executor-test-token";
  process.env.TOS_TICKET_EXECUTOR_ROOT = executorRoot;
  process.env.TOS_TICKET_EXECUTOR_DATA_DIR = dataRoot;
  process.env.TOS_INTERNAL_EXECUTOR_PORT = String(executorPort);
  process.env.N8N_ENCRYPTION_KEY = "must-not-reach-executor";
  process.env.N8N_USER_MANAGEMENT_JWT_SECRET = "must-not-reach-executor";
  process.env.AWS_SECRET_ACCESS_KEY = "must-not-reach-executor";
  process.env.PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = "1";
  process.env.TOS_CHROMIUM_EXECUTABLE_PATH = "/safe/chromium";
  process.env.HOME = tempRoot;
  process.env.LANG = "C.UTF-8";
  process.env.TZ = "Asia/Shanghai";

  try {
    const logs = [];
    const result = await runScheduledTicketJob({ log: (message) => logs.push(message) });
    assert.equal(result.ok, true);
    assert.equal(result.jobId, "ticket-job-test");
    assert.equal(result.runId, "run-test");
    assert.equal(result.recipientEmail, "reports@example.com");
    assert.equal(result.status, "success");
    assert.equal(result.rowCount, 3);
    assert.equal(result.failedTicketCount, 0);
    assert.deepEqual(result.files, [{
      fileRole: "result_excel",
      fileName: "Ticket ownership.xlsx",
      downloadPath: "/api/automation/runs/run-test/files/1/download",
    }]);
    assert.equal(completionBody.result.ok, true);
    assert.equal(completionBody.result.loginSuccess, true);
    assert.equal(completionBody.result.username, undefined);
    assert.equal(completionBody.result.password, undefined);
    assert.equal(completionBody.result.debug.password, undefined);
    assert.equal(completionBody.result.debug.internalToken, undefined);
    assert.deepEqual(
      requests.map((item) => `${item.method} ${item.url}`),
      [
        "POST /api/automation/ticket-owner-statistics/scheduler/jobs/claim",
        "GET /api/automation/ticket-owner-statistics/scheduler/jobs/ticket-job-test/payload",
        "POST /api/automation/ticket-owner-statistics/scheduler/jobs/ticket-job-test/complete",
      ]
    );
    assert.ok(requests.every((item) => item.token === "scheduler-test-token"));

    const executorConfig = JSON.parse(
      await readFile(path.join(dataRoot, "executor.config.local.json"), "utf8")
    );
    assert.equal(executorConfig.host, "127.0.0.1");
    assert.equal(executorConfig.port, executorPort);
    assert.equal(executorConfig.headless, true);
    assert.equal(executorConfig.username, undefined);
    assert.equal(executorConfig.password, undefined);
    const executorEnvironment = JSON.parse(
      await readFile(path.join(dataRoot, "executor.environment.json"), "utf8")
    );
    assert.equal(executorEnvironment.N8N_ENCRYPTION_KEY, undefined);
    assert.equal(executorEnvironment.N8N_USER_MANAGEMENT_JWT_SECRET, undefined);
    assert.equal(executorEnvironment.AWS_SECRET_ACCESS_KEY, undefined);
    assert.equal(executorEnvironment.TOS_N8N_SERVICE_TOKEN, undefined);
    assert.equal(executorEnvironment.TOS_INTERNAL_EXECUTOR_TOKEN, undefined);
    assert.equal(executorEnvironment.TOS_BACKEND_INTERNAL_URL, undefined);
    assert.equal(executorEnvironment.PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD, "1");
    assert.equal(executorEnvironment.TOS_CHROMIUM_EXECUTABLE_PATH, "/safe/chromium");
    assert.equal(executorEnvironment.PATH, process.env.PATH);
    assert.equal(executorEnvironment.HOME, tempRoot);
    assert.equal(executorEnvironment.LANG, "C.UTF-8");
    assert.equal(executorEnvironment.TZ, "Asia/Shanghai");
    assert.equal(executorEnvironment.TMS_PLAYWRIGHT_HOST, "127.0.0.1");
    assert.equal(executorEnvironment.TMS_PLAYWRIGHT_PORT, String(executorPort));
    assert.equal(executorEnvironment.TMS_PLAYWRIGHT_DATA_DIR, dataRoot);
    assert.equal(executorEnvironment.TOS_AUTOMATION_APP_ID, "ticket-owner-scheduled-n8n");
    assert.equal(executorEnvironment.TOS_AUTOMATION_MODULE_SOURCE, "n8n-playwright-node");
    const executorAuxiliary = JSON.parse(
      await readFile(path.join(dataRoot, "executor.auxiliary.json"), "utf8")
    );
    assert.deepEqual(executorAuxiliary, {
      releaseLookupFiles: [{ fileName: "PODD.xlsx", base64: "release-base64" }],
      factoryPriceFiles: [{ fileName: "Factory Price.xlsx", base64: "factory-price-base64" }],
    });
    assert.ok(logs.includes("[ticket-playwright] auxiliary workbooks: release=1, factoryPrice=1"));
    await assertPortClosed(executorPort);
  } finally {
    restoreTestEnv(previous);
    await new Promise((resolve) => backend.close(resolve));
    await rm(tempRoot, { recursive: true, force: true });
  }
});


function restoreEnv(key, value) {
  if (value === undefined) {
    delete process.env[key];
    return;
  }
  process.env[key] = value;
}


function readTestEnv() {
  const keys = [
    "TOS_BACKEND_INTERNAL_URL",
    "TOS_N8N_SERVICE_TOKEN",
    "TOS_INTERNAL_EXECUTOR_TOKEN",
    "TOS_TICKET_EXECUTOR_ROOT",
    "TOS_TICKET_EXECUTOR_DATA_DIR",
    "TOS_INTERNAL_EXECUTOR_PORT",
    "N8N_ENCRYPTION_KEY",
    "N8N_USER_MANAGEMENT_JWT_SECRET",
    "AWS_SECRET_ACCESS_KEY",
    "PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD",
    "TOS_CHROMIUM_EXECUTABLE_PATH",
    "HOME",
    "LANG",
    "TZ",
  ];
  return Object.fromEntries(keys.map((key) => [key, process.env[key]]));
}


function restoreTestEnv(previous) {
  for (const [key, value] of Object.entries(previous)) {
    restoreEnv(key, value);
  }
}


async function readRequestJson(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}


function sendJson(response, status, payload) {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(payload));
}


async function reservePort() {
  const server = http.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}


async function assertPortClosed(port) {
  await new Promise((resolve) => setTimeout(resolve, 80));
  await new Promise((resolve, reject) => {
    const request = http.get(`http://127.0.0.1:${port}/api/health`);
    request.once("response", () => reject(new Error("executor was not stopped")));
    request.once("error", () => resolve());
    request.setTimeout(500, () => {
      request.destroy();
      resolve();
    });
  });
}


function fakeExecutorSource() {
  return `
import http from "node:http";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const port = Number(process.env.TMS_PLAYWRIGHT_PORT);
const dataRoot = String(process.env.TMS_PLAYWRIGHT_DATA_DIR || "");
const config = JSON.parse(
  readFileSync(path.join(dataRoot, "executor.config.local.json"), "utf8")
);
const token = String(config.token || "");
writeFileSync(
  path.join(dataRoot, "executor.environment.json"),
  JSON.stringify(process.env),
  "utf8"
);
const server = http.createServer(async (request, response) => {
  if (request.method === "GET" && request.url === "/api/health") {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ ok: true }));
    return;
  }
  if (request.method === "POST" && request.url === "/api/run-ticket-owner-statistics") {
    if (request.headers["x-executor-token"] !== token) {
      response.writeHead(401, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ ok: false }));
      return;
    }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    writeFileSync(
      path.join(dataRoot, "executor.auxiliary.json"),
      JSON.stringify({
        releaseLookupFiles: payload.releaseLookupFiles,
        factoryPriceFiles: payload.factoryPriceFiles
      }),
      "utf8"
    );
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({
      ok: true,
      loginSuccess: true,
      backendBaseUrl: payload.backendBaseUrl,
      checkpoint: payload.checkpoint,
      ticketOwnerStatistics: {
        rowCount: 3,
        failedTicketCount: 0
      },
      debug: {
        password: "must-not-be-archived",
        internalToken: "must-not-be-archived"
      },
      rows: [
        { "Case Number": "GTS-1" },
        { "Case Number": "GTS-2" },
        { "Case Number": "GTS-3" }
      ]
    }));
    return;
  }
  response.writeHead(404);
  response.end();
});

server.listen(port, "127.0.0.1");
const stop = () => server.close(() => process.exit(0));
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
`;
}
