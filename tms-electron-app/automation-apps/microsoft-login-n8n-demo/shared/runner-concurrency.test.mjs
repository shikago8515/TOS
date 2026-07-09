import assert from "node:assert/strict";
import { test } from "node:test";

import { createDirectRouteHandler } from "./direct-runner.mjs";
import { createLocalWorkbookRouteHandler } from "./local-file-runner.mjs";

test("direct route handler allows concurrent runs", async () => {
  const activeRuns = new Map();
  let entered = 0;
  const deps = createMockDeps(activeRuns);
  const handler = createDirectRouteHandler(deps, {
    moduleDefinition: { id: "ticket-owner-statistics" },
    runWorkflow: async ({ reportProgress }) => {
      entered += 1;
      reportProgress({ phase: "running", percent: 50 });
      await delay(30);
      return { ok: true, generatedAt: new Date().toISOString() };
    },
    buildLastRun: ({ result }) => result,
  });

  const left = {};
  const right = {};
  await Promise.all([handler({}, left), handler({}, right)]);

  assert.equal(entered, 2);
  assert.deepEqual([left.status, right.status], [200, 200]);
  assert.equal(activeRuns.size, 0);
});

test("local workbook route handler allows concurrent runs", async () => {
  const activeRuns = new Map();
  let entered = 0;
  const deps = createMockDeps(activeRuns);
  const handler = createLocalWorkbookRouteHandler(deps, {
    moduleDefinition: { id: "sap-btp-login" },
    runWorkflow: async () => {
      entered += 1;
      await delay(30);
      return { ok: true, generatedAt: new Date().toISOString() };
    },
    buildLastRun: ({ result }) => result,
  });

  const left = {};
  const right = {};
  await Promise.all([handler({}, left), handler({}, right)]);

  assert.equal(entered, 2);
  assert.deepEqual([left.status, right.status], [200, 200]);
  assert.notEqual(left.payload.runId, right.payload.runId);
  assert.equal(activeRuns.size, 0);
});

function createMockDeps(activeRuns) {
  let runIndex = 0;
  return {
    authorize: () => {},
    createRunId: (moduleId) => `${moduleId}-${++runIndex}`,
    extractRowsFromWorkbookPayload: () => [{ A: 1 }],
    normalizeRunOptions: () => ({ browser: "chromium" }),
    normalizeUploadFileName: () => "input.xlsx",
    persistRunArtifacts: async (_result, _rows, runId) => ({ runId }),
    readJsonBody: async () => ({}),
    registerActiveRun: (run) => {
      activeRuns.set(run.runId, run);
      return run;
    },
    sendJson: (res, status, payload) => {
      res.status = status;
      res.payload = payload;
    },
    setActiveRun: (run) => {
      if (!run) {
        activeRuns.clear();
        return null;
      }
      activeRuns.set(run.runId, run);
      return run;
    },
    setLastRun: () => {},
    unregisterActiveRun: (runId) => activeRuns.delete(runId),
    updateActiveRun: (runId, patch) => {
      activeRuns.set(runId, { ...activeRuns.get(runId), ...patch });
    },
  };
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
