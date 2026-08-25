import assert from "node:assert/strict";
import test from "node:test";

import { createTicketOwnerCheckpointWriter } from "./checkpoint.mjs";

test("ticket owner checkpoint uses a scoped executor capability when supplied", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url, init });
    return {
      ok: true,
      async json() { return { ok: true }; },
    };
  };
  try {
    const checkpointPath = "/api/automation-executor/ticket-owner-statistics/batches/ticket-batch/checkpoint";
    const writer = createTicketOwnerCheckpointWriter({
      checkpoint: {
        enabled: true,
        backendBaseUrl: "https://beijing.example/tos/desktop-api",
        batchId: "ticket-batch",
        attemptId: "ticket-attempt",
        checkpointPath,
        checkpointToken: "toscp1.ticket-capability",
      },
    });
    await writer.write({ status: "running", checkpoint: { totalCount: 1 } });

    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, `https://beijing.example/tos/desktop-api${checkpointPath}`);
    assert.equal(
      requests[0].init.headers["X-TOS-Automation-Checkpoint-Token"],
      "toscp1.ticket-capability",
    );
    assert.equal(String(requests[0].init.body).includes("ticket-capability"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
