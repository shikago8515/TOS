import assert from "node:assert";
import test from "node:test";
import {
  attachActiveRunBrowserSession,
  cancelActiveRunBrowserSession,
  hasActiveRunBrowserSession,
  markActiveRunCancelRequested,
} from "../automation-apps/playwright-console/lib/browser/active-run-browser-session.mjs";

test("active run browser handles stay out of public JSON and close on cancel", async () => {
  const activeRun = { runId: "run-1" };
  let closed = false;

  attachActiveRunBrowserSession(activeRun, {
    browserSession: {
      close: async () => {
        closed = true;
      },
    },
  });

  assert.equal(hasActiveRunBrowserSession(activeRun), true);
  assert.equal(JSON.stringify(activeRun).includes("__tosActiveRunBrowserHandles"), false);

  const result = await cancelActiveRunBrowserSession(activeRun, "test-cancel");

  assert.equal(result.success, true);
  assert.equal(result.closedBrowser, true);
  assert.equal(closed, true);
  assert.equal(activeRun.cancelRequested, true);
  assert.equal(activeRun.cancelReason, "test-cancel");
  assert.equal(activeRun.status, "cancelled");
});

test("pre-requested cancellation closes as soon as browser handles attach", async () => {
  const activeRun = { runId: "run-2" };
  let closed = false;

  markActiveRunCancelRequested(activeRun, "queued-cancel");
  attachActiveRunBrowserSession(activeRun, {
    browserSession: {
      close: async () => {
        closed = true;
      },
    },
  });

  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(closed, true);
  assert.equal(activeRun.status, "cancelled");
});
