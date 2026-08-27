import assert from "node:assert/strict";
import test from "node:test";

import {
  createShippingCheckpointState,
  persistShippingResultArtifacts,
} from "./shipping-checkpoint.mjs";

test("new Shipping batch checkpoints 150 business items without changing their order", async () => {
  const poRows = Array.from({ length: 120 }, (_, index) => ({
    rowIndex: index + 2,
    poNo: `PO-${String(index + 1).padStart(3, "0")}`,
    changeEquipmentId: `EQ-${Math.floor(index / 4) + 1}`,
  }));
  const equipmentBatches = Array.from({ length: 30 }, (_, index) => ({
    changeEquipmentId: `EQ-${index + 1}`,
    poNos: poRows.slice(index * 4, index * 4 + 4).map((row) => row.poNo),
  }));
  const requests = [];
  const state = createShippingCheckpointState({
    automationId: "shipping-automation",
    runId: "run-150",
    resumeMode: "new",
    poRows,
    equipmentBatches,
    checkpointConfig: {
      enabled: true,
      backendBaseUrl: "http://127.0.0.1:8000",
      batchId: "ship-batch-150",
      attemptId: "ship-attempt-1",
      fetch: createCheckpointFetch(requests, "ship-batch-150"),
    },
  });

  await state.initialize();
  assert.deepEqual(state.getPoRowsToRun().map((row) => row.poNo), poRows.map((row) => row.poNo));
  for (const poRow of state.getPoRowsToRun()) {
    await state.recordPoResult(poRow, { ...poRow, ok: true });
  }
  for (const batch of state.getEquipmentBatchesToRun()) {
    await state.recordEquipmentResult(batch, {
      changeEquipmentId: batch.changeEquipmentId,
      poNos: batch.poNos,
      ok: true,
    });
  }
  const checkpoint = await state.finalize({ ok: true, totalCheckpointItemCount: 150 }, "success");

  assert.equal(checkpoint.status, "success");
  assert.equal(checkpoint.totalCount, 150);
  assert.equal(checkpoint.completedCount, 150);
  assert.equal(checkpoint.failedCount, 0);
  assert.equal(checkpoint.pendingCount, 0);
  assert.equal(requests.length, 152);
  assert.equal(requests.filter((body) => body.itemResult?.kind === "po").length, 120);
  assert.equal(requests.filter((body) => body.itemResult?.kind === "equipment").length, 30);
});

test("retry-failed runs only failed PO and equipment items from the previous batch", () => {
  const poRows = [
    { rowIndex: 2, poNo: "PO-OK", changeEquipmentId: "EQ-1" },
    { rowIndex: 3, poNo: "PO-FAILED", changeEquipmentId: "EQ-2" },
    { rowIndex: 4, poNo: "PO-PENDING", changeEquipmentId: "EQ-3" },
  ];
  const equipmentBatches = [
    { changeEquipmentId: "EQ-1", poNos: ["PO-OK"] },
    { changeEquipmentId: "EQ-2", poNos: ["PO-FAILED"] },
  ];
  const snapshot = {
    items: [
      checkpointItem("po:2:PO-OK", "po", "success", { ok: true, poNo: "PO-OK" }),
      checkpointItem("po:3:PO-FAILED", "po", "failed", { ok: false, poNo: "PO-FAILED" }),
      checkpointItem("po:4:PO-PENDING", "po", "pending", null),
      checkpointItem("equipment:EQ-1", "equipment", "success", { ok: true, changeEquipmentId: "EQ-1" }),
      checkpointItem("equipment:EQ-2", "equipment", "failed", { ok: false, changeEquipmentId: "EQ-2" }),
    ],
  };
  const state = createShippingCheckpointState({
    automationId: "xinlongtai-shipping-automation",
    resumeMode: "retry-failed",
    poRows,
    equipmentBatches,
    checkpointConfig: { snapshot },
  });

  assert.deepEqual(state.getPoRowsToRun().map((row) => row.poNo), ["PO-FAILED"]);
  assert.deepEqual(
    state.getEquipmentBatchesToRun().map((batch) => batch.changeEquipmentId),
    ["EQ-2"],
  );
  assert.deepEqual(state.getPreviousPoResults().map((result) => result.poNo), ["PO-OK"]);
  assert.deepEqual(
    state.getPreviousEquipmentResults().map((result) => result.changeEquipmentId),
    ["EQ-1"],
  );
});

test("continue runs failed and pending items while skipping successful items", () => {
  const poRows = [
    { rowIndex: 2, poNo: "PO-OK" },
    { rowIndex: 3, poNo: "PO-FAILED" },
    { rowIndex: 4, poNo: "PO-PENDING" },
  ];
  const snapshot = {
    items: [
      checkpointItem("po:2:PO-OK", "po", "success", { ok: true, poNo: "PO-OK" }),
      checkpointItem("po:3:PO-FAILED", "po", "failed", { ok: false, poNo: "PO-FAILED" }),
      checkpointItem("po:4:PO-PENDING", "po", "pending", null),
    ],
  };
  const state = createShippingCheckpointState({
    resumeMode: "continue",
    poRows,
    checkpointConfig: { snapshot },
  });

  assert.deepEqual(
    state.getPoRowsToRun().map((row) => row.poNo),
    ["PO-FAILED", "PO-PENDING"],
  );
});

test("executor checkpoint capability uses the narrow route and never leaks into the JSON body", async () => {
  const observed = [];
  const state = createShippingCheckpointState({
    automationId: "xinlongtai-shipping-automation",
    runId: "run-capability",
    poRows: [{ rowIndex: 2, poNo: "PO-001" }],
    checkpointConfig: {
      enabled: true,
      backendBaseUrl: "https://example.test/tos/desktop-api",
      checkpointPath: "/api/automation-executor/xinlongtai-shipping-automation/batches/batch-capability/checkpoint",
      checkpointToken: "secret-capability-token",
      batchId: "batch-capability",
      attemptId: "attempt-capability",
      maxAttempts: 1,
      fetch: async (url, init) => {
        observed.push({ url, init });
        const body = JSON.parse(init.body);
        return {
          ok: true,
          status: 200,
          async text() {
            return JSON.stringify({
              ok: true,
              batch: {
                batchId: "batch-capability",
                ...body.checkpoint,
                checkpoint: body.checkpoint,
              },
            });
          },
        };
      },
    },
  });

  await state.initialize();

  assert.equal(observed.length, 1);
  assert.equal(
    observed[0].url,
    "https://example.test/tos/desktop-api/api/automation-executor/xinlongtai-shipping-automation/batches/batch-capability/checkpoint",
  );
  assert.equal(
    observed[0].init.headers["X-TOS-Automation-Checkpoint-Token"],
    "secret-capability-token",
  );
  assert.doesNotMatch(observed[0].init.body, /secret-capability-token/);
});

test("scheduled artifact persistence sends files through the same scoped checkpoint capability", async () => {
  const observed = [];
  await persistShippingResultArtifacts({
    automationId: "xinlongtai-shipping-automation",
    runId: "scheduled-run",
    batchId: "scheduled-batch",
    attemptId: "scheduled-attempt",
    checkpointConfig: {
      enabled: true,
      backendBaseUrl: "https://example.test/tos/desktop-api",
      checkpointPath: "/api/automation-executor/xinlongtai-shipping-automation/batches/scheduled-batch/checkpoint",
      checkpointToken: "checkpoint-secret",
      maxAttempts: 1,
      fetch: async (url, init) => {
        observed.push({ url, init, body: JSON.parse(init.body) });
        return {
          ok: true,
          status: 200,
          async text() {
            return JSON.stringify({
              ok: true,
              batch: { batchId: "scheduled-batch", status: "failed" },
              files: [{ fileRole: "failure_excel" }],
            });
          },
        };
      },
    },
  }, {
    status: "failed",
    message: "business failure",
    checkpoint: { status: "failed" },
    result: { ok: false },
    files: [{
      fileName: "failure.xlsx",
      fileRole: "failure_excel",
      contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      contentBase64: Buffer.from("PK-test").toString("base64"),
    }],
  });

  assert.equal(observed.length, 1);
  assert.equal(observed[0].body.files[0].fileRole, "failure_excel");
  assert.equal(observed[0].init.headers["X-TOS-Automation-Checkpoint-Token"], "checkpoint-secret");
  assert.doesNotMatch(observed[0].init.body, /checkpoint-secret/);
});

function checkpointItem(itemKey, kind, status, result) {
  return { itemKey, kind, status, result };
}

function createCheckpointFetch(requests, batchId) {
  return async (_url, init) => {
    const body = JSON.parse(init.body);
    requests.push(body);
    return {
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({
          ok: true,
          batch: {
            batchId,
            ...body.checkpoint,
            checkpoint: body.checkpoint,
          },
        });
      },
    };
  };
}
