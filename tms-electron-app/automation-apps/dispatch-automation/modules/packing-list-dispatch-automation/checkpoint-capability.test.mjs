import assert from "node:assert/strict";
import test from "node:test";

import { persistGoodsDispatchCheckpoint } from "./goods-dispatch-workflow.mjs";

test("goods dispatch checkpoint uses the scoped capability", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url, init });
    return {
      ok: true,
      async text() { return JSON.stringify({ ok: true, batch: {}, storedFiles: [] }); },
    };
  };
  try {
    const checkpointPath = "/api/automation-executor/packing-list-dispatch-automation/batches/dispatch-capability/checkpoint";
    const result = await persistGoodsDispatchCheckpoint({
      activeRun: { runId: "run-dispatch" },
      resumeMode: "new",
      checkpoint: {
        enabled: true,
        backendBaseUrl: "https://beijing.example/tos/desktop-api",
        checkpointPath,
        checkpointToken: "toscp1.goods-dispatch-capability",
        batchId: "dispatch-capability",
        attemptId: "attempt-dispatch",
        runId: "run-dispatch",
        mode: "new",
      },
    }, {
      allGroups: [{ no: "NO-1", poNumbers: ["PO-1"] }],
      groupResults: [],
      status: "running",
    });

    assert.equal(result.ok, true);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, `https://beijing.example/tos/desktop-api${checkpointPath}`);
    assert.equal(
      requests[0].init.headers["X-TOS-Automation-Checkpoint-Token"],
      "toscp1.goods-dispatch-capability",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
