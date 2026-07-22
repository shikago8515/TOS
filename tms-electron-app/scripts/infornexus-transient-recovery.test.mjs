import assert from "node:assert/strict";
import test from "node:test";

import {
  extractTransientInforNexusGatewayStatus,
  getInforNexusRetryDelayMs,
  isRetryableInforNexusHttpStatus,
  isTransientInforNexusGatewayText,
  runWithInforNexusTransientRetry,
} from "../automation-apps/shipping-automation-demo/modules/shared/infornexus-transient-recovery.mjs";

test("recognizes Infor Nexus and Cloudflare transient gateway responses", () => {
  for (const status of [408, 425, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524]) {
    assert.equal(isRetryableInforNexusHttpStatus(status), true, `HTTP ${status}`);
  }
  assert.equal(isRetryableInforNexusHttpStatus(400), false);
  assert.equal(isRetryableInforNexusHttpStatus(403), false);
  assert.equal(isTransientInforNexusGatewayText("Bad gateway Error code 502 Host Error"), true);
  assert.equal(extractTransientInforNexusGatewayStatus("Bad gateway Error code 502 Host Error"), 502);
  assert.equal(isTransientInforNexusGatewayText("504 Gateway Time-out"), true);
  assert.equal(extractTransientInforNexusGatewayStatus("504 Gateway Time-out"), 504);
  assert.equal(isTransientInforNexusGatewayText("Packing List - Preview"), false);
});

test("uses bounded backoff delays", () => {
  assert.deepEqual(
    [1, 2, 3, 4].map((attempt) => getInforNexusRetryDelayMs(attempt, 0)),
    [600, 1200, 2500, 5000],
  );
});

test("two transient 502 responses recover on the third PDF request", async () => {
  const attempts = [];
  const retries = [];
  const delays = [];

  const result = await runWithInforNexusTransientRetry(
    async (attempt) => {
      attempts.push(attempt);
      if (attempt <= 2) {
        const error = new Error("Bad gateway Error code 502 Host Error");
        error.httpStatus = 502;
        error.retryable = true;
        throw error;
      }
      return Buffer.from("%PDF-1.7\nmock");
    },
    {
      maxAttempts: 4,
      getDelayMs: (attempt) => getInforNexusRetryDelayMs(attempt, 0),
      onRetry: async (info) => retries.push(info),
      sleep: async (delayMs) => delays.push(delayMs),
    },
  );

  assert.equal(result.subarray(0, 4).toString(), "%PDF");
  assert.deepEqual(attempts, [1, 2, 3]);
  assert.deepEqual(delays, [600, 1200]);
  assert.deepEqual(retries.map((item) => item.httpStatus), [502, 502]);
});

test("does not retry permanent authorization errors", async () => {
  let attempts = 0;
  await assert.rejects(
    runWithInforNexusTransientRetry(
      async () => {
        attempts += 1;
        const error = new Error("HTTP 403");
        error.httpStatus = 403;
        throw error;
      },
      {
        maxAttempts: 4,
        sleep: async () => {},
      },
    ),
    /HTTP 403/,
  );
  assert.equal(attempts, 1);
});
