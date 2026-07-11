import assert from "node:assert";
import test from "node:test";
import { createRunQueue } from "../automation-apps/playwright-console/lib/browser/run-queue.mjs";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("run queue serializes tasks with the same key and exposes queued state", async () => {
  const queue = createRunQueue();
  const firstGate = deferred();
  const events = [];

  const first = queue.run("po-auto-download", async () => {
    events.push("first-start");
    await firstGate.promise;
    events.push("first-end");
    return "first";
  }, {
    moduleId: "po-auto-download",
  });

  const second = queue.run("po-auto-download", async () => {
    events.push("second-start");
    return "second";
  }, {
    moduleId: "po-auto-download",
  });

  await new Promise((resolve) => setImmediate(resolve));

  const runningSummary = queue.getSummary();
  assert.equal(runningSummary.activeCount, 1);
  assert.equal(runningSummary.queuedCount, 1);
  assert.equal(runningSummary.queued[0].queuePosition, 1);
  assert.deepEqual(events, ["first-start"]);

  firstGate.resolve();

  assert.equal(await first, "first");
  assert.equal(await second, "second");
  assert.deepEqual(events, ["first-start", "first-end", "second-start"]);
  assert.equal(queue.getSummary().activeCount, 0);
  assert.equal(queue.getSummary().queuedCount, 0);
});

test("run queue allows different keys to run concurrently", async () => {
  const queue = createRunQueue();
  const gate = deferred();
  const events = [];

  const first = queue.run("sap-btp-login", async () => {
    events.push("sap-start");
    await gate.promise;
    events.push("sap-end");
  });

  const second = queue.run("ticket-owner-statistics", async () => {
    events.push("ticket-start");
  });

  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(queue.getSummary().activeCount, 1);
  assert.deepEqual(events, ["sap-start", "ticket-start"]);

  gate.resolve();
  await Promise.all([first, second]);
});

test("run queue cancels queued runs by run id without cancelling running work", async () => {
  const queue = createRunQueue();
  const firstGate = deferred();
  const events = [];

  const first = queue.run("packing-list-auto-download", async () => {
    events.push("first-start");
    await firstGate.promise;
    events.push("first-end");
    return "first";
  }, {
    runId: "running-run",
  });

  const second = queue.run("packing-list-auto-download", async () => {
    events.push("second-start");
    return "second";
  }, {
    runId: "queued-run",
  });

  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(queue.cancelQueuedRun("running-run"), null);

  const cancelled = queue.cancelQueuedRun("queued-run", {
    reason: "desktop-child-browser-stop",
    resolveValue: (result) => ({
      statusCode: 200,
      body: result,
    }),
  });

  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.queued, true);
  assert.equal(cancelled.runId, "queued-run");
  assert.equal(queue.getSummary().queuedCount, 0);
  assert.deepEqual(events, ["first-start"]);
  assert.deepEqual(await second, {
    statusCode: 200,
    body: cancelled,
  });

  firstGate.resolve();

  assert.equal(await first, "first");
  assert.deepEqual(events, ["first-start", "first-end"]);
});

test("run queue queued cancel rejects with structured cancellation details by default", async () => {
  const queue = createRunQueue();
  const firstGate = deferred();

  const first = queue.run("ticket-owner-statistics", async () => {
    await firstGate.promise;
  });
  const second = queue.run("ticket-owner-statistics", async () => "second", {
    runId: "queued-ticket-run",
  });

  await new Promise((resolve) => setImmediate(resolve));

  const cancelled = queue.cancelQueuedRun("queued-ticket-run", {
    reason: "desktop-child-browser-stop",
  });

  assert.equal(cancelled.runId, "queued-ticket-run");
  await assert.rejects(second, (error) => {
    assert.equal(error.name, "RunQueueCancelledError");
    assert.equal(error.code, "RUN_QUEUE_CANCELLED");
    assert.equal(error.statusCode, 200);
    assert.equal(error.details.runId, "queued-ticket-run");
    return true;
  });

  firstGate.resolve();
  await first;
});
