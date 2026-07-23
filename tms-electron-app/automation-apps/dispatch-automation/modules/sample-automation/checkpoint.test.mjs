import assert from "node:assert/strict";
import test from "node:test";

import {
  createSampleCheckpointClient,
  normalizeLoopbackBackendBaseUrl,
  normalizeSampleCheckpointConfig,
} from "./checkpoint.mjs";

test("checkpoint backend only accepts machine-local loopback URLs", () => {
  assert.equal(normalizeLoopbackBackendBaseUrl("http://127.0.0.1:8000/"), "http://127.0.0.1:8000");
  assert.equal(normalizeLoopbackBackendBaseUrl("http://localhost:8000"), "http://localhost:8000");
  assert.equal(normalizeLoopbackBackendBaseUrl("https://example.com/tos"), "");
  assert.equal(normalizeSampleCheckpointConfig({
    checkpointEnabled: true,
    backendBaseUrl: "https://example.com/tos",
    batchId: "batch-1",
  }).enabled, false);
});

test("checkpoint client writes one row result and a final result to the dedicated sample batch", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({
      url: String(url),
      body: JSON.parse(String(options?.body || "{}")),
    });
    return {
      ok: true,
      status: 200,
      text: async () => "",
    };
  };
  try {
    const client = createSampleCheckpointClient({
      enabled: true,
      backendBaseUrl: "http://127.0.0.1:8000",
      batchId: "sample-pdf-1",
      attemptId: "sample-attempt-1",
      runId: "run-1",
      mode: "new",
    });

    await client.writeItem({ rowIndex: 2, poNo: "0902806223", ok: true });
    await client.finalize({ ok: true, completedPoCount: 1, failedPoCount: 0, message: "done" });

    assert.equal(requests.length, 2);
    assert.match(requests[0].url, /sample-pdf-1\/checkpoint$/);
    assert.equal(requests[0].body.itemResult.rowIndex, 2);
    assert.equal(requests[1].body.status, "success");
    assert.equal(requests[1].body.result.completedPoCount, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
