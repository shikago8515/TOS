"use strict";

const assert = require("node:assert/strict");
const { mkdtemp, readFile, rm, writeFile } = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { runScheduledTicketJob } = require("./runner");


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
        payload: {
          username: "ticket.user@example.com",
          password: "transient-password",
          maxTicketCount: 10,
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

  try {
    const result = await runScheduledTicketJob({});
    assert.equal(result.ok, true);
    assert.equal(result.jobId, "ticket-job-test");
    assert.equal(result.runId, "run-test");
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

const port = Number(process.env.TMS_PLAYWRIGHT_PORT);
const token = String(process.env.TOS_INTERNAL_EXECUTOR_TOKEN || "");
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
