import assert from "node:assert/strict";
import test from "node:test";

import { normalizePackingListCheckpointConfig } from "./index.mjs";
import { persistPackingListAutoDownloadCheckpoint } from "./workflow.mjs";

test("packing list module forwards the scoped checkpoint capability from the frontend", () => {
  const result = normalizePackingListCheckpointConfig({
    backendBaseUrl: "http://172.16.8.13",
    backendRunId: "run-capability",
    batchId: "plad-capability",
    attemptId: "attempt-capability",
    checkpoint: {
      enabled: true,
      checkpointPath: "/api/automation-executor/packing-list-auto-download/batches/plad-capability/checkpoint",
      checkpointToken: "toscp1.packing-capability",
    },
  }, "local-run");

  assert.equal(
    result.checkpointPath,
    "/api/automation-executor/packing-list-auto-download/batches/plad-capability/checkpoint",
  );
  assert.equal(result.checkpointToken, "toscp1.packing-capability");
});

test("packing list checkpoint uses the scoped executor path and capability header", async () => {
  const requests = [];
  const checkpointPath = "/api/automation-executor/packing-list-auto-download/batches/plad-capability/checkpoint";
  const result = await persistPackingListAutoDownloadCheckpoint({
    activeRun: { runId: "run-capability" },
    checkpointFetch: async (url, init) => {
      requests.push({ url, init });
      const payload = JSON.parse(init.body);
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify({
            ok: true,
            batch: {
              totalCount: payload.checkpoint.totalCount,
              completedCount: payload.checkpoint.completedCount,
              failedCount: payload.checkpoint.failedCount,
            },
            storedFiles: [],
          });
        },
      };
    },
    checkpoint: {
      enabled: true,
      backendBaseUrl: "https://beijing.example/tos/desktop-api",
      checkpointPath,
      checkpointToken: "toscp1.packing-capability",
      batchId: "plad-capability",
      attemptId: "attempt-capability",
      runId: "run-capability",
      mode: "new",
    },
  }, {
    allGroups: [{ no: "NO-1", poNumbers: ["PO-1"] }],
    groupResults: [],
    status: "running",
    message: "checkpoint capability acceptance",
  });

  assert.equal(result.ok, true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, `https://beijing.example/tos/desktop-api${checkpointPath}`);
  assert.equal(
    requests[0].init.headers["X-TOS-Automation-Checkpoint-Token"],
    "toscp1.packing-capability",
  );
});
