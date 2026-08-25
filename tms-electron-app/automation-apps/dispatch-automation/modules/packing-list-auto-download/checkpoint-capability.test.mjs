import assert from "node:assert/strict";
import test from "node:test";

import { persistPackingListAutoDownloadCheckpoint } from "./workflow.mjs";

test("dispatch app packing list checkpoint uses the scoped capability", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url, init });
    return { ok: true, async text() { return JSON.stringify({ ok: true }); } };
  };
  try {
    const checkpointPath = "/api/automation-executor/packing-list-auto-download/batches/plad-dispatch/checkpoint";
    await persistPackingListAutoDownloadCheckpoint({
      activeRun: { runId: "run-dispatch" },
      checkpoint: {
        enabled: true,
        backendBaseUrl: "https://beijing.example/tos/desktop-api",
        checkpointPath,
        checkpointToken: "toscp1.dispatch-packing-capability",
        batchId: "plad-dispatch",
        attemptId: "attempt-dispatch",
        runId: "run-dispatch",
        mode: "new",
      },
    }, {
      allGroups: [{ no: "NO-1", poNumbers: ["PO-1"] }],
      groupResults: [],
      status: "running",
    });

    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, `https://beijing.example/tos/desktop-api${checkpointPath}`);
    assert.equal(
      requests[0].init.headers["X-TOS-Automation-Checkpoint-Token"],
      "toscp1.dispatch-packing-capability",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
