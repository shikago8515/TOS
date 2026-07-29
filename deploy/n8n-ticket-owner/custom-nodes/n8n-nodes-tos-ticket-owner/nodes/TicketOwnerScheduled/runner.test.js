"use strict";

const assert = require("node:assert/strict");
const http = require("node:http");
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


function restoreEnv(key, value) {
  if (value === undefined) {
    delete process.env[key];
    return;
  }
  process.env[key] = value;
}
