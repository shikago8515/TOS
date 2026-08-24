import assert from "node:assert/strict";
import test from "node:test";

import {
  assertInforNexusRunCanStart,
  findConflictingInforNexusRun,
  isInforNexusExclusiveRun,
} from "./infornexus-run-coordinator.mjs";

test("classifies visible Infor Nexus workflows but not TradeBeyond inspection runs", () => {
  for (const action of [
    "run-xinlongtai-shipping-file",
    "run-xo-tc-inv-file",
    "run-tc-inv-request-file",
    "run-po-auto-download-file",
    "run-packing-list-auto-download-file",
    "run-dispatch-automation-file",
    "open-infornexus-home",
  ]) {
    assert.equal(isInforNexusExclusiveRun({ action }), true, action);
  }
  assert.equal(isInforNexusExclusiveRun({ action: "run-inspection-report-auto-download-file" }), false);
});

test("allows different Infor Nexus modules to run concurrently", () => {
  const activeRuns = new Map([
    ["shipping-1", { runId: "shipping-1", action: "run-xinlongtai-shipping-file" }],
  ]);
  const conflict = findConflictingInforNexusRun(activeRuns, { action: "run-xo-tc-inv-file" });
  assert.equal(conflict, null);

  assert.doesNotThrow(
    () => assertInforNexusRunCanStart(activeRuns, { action: "run-xo-tc-inv-file" }),
  );
});

test("rejects a duplicate run from the same Infor Nexus module", () => {
  const activeRuns = new Map([
    ["shipping-1", { runId: "shipping-1", action: "run-xinlongtai-shipping-file" }],
  ]);
  const conflict = findConflictingInforNexusRun(activeRuns, { action: "RUN-XINLONGTAI-SHIPPING-FILE" });
  assert.equal(conflict.runId, "shipping-1");

  assert.throws(
    () => assertInforNexusRunCanStart(activeRuns, { action: "run-xinlongtai-shipping-file" }),
    (error) => {
      assert.equal(error.statusCode, 409);
      assert.equal(error.code, "INFOR_NEXUS_EXECUTOR_BUSY");
      assert.match(error.message, /同一自动化模块已有任务在执行/);
      return true;
    },
  );
});

test("allows unrelated TradeBeyond work while Infor Nexus is active", () => {
  const activeRuns = new Map([
    ["shipping-1", { runId: "shipping-1", action: "run-xinlongtai-shipping-file" }],
  ]);
  assert.doesNotThrow(() => assertInforNexusRunCanStart(
    activeRuns,
    { action: "run-inspection-report-auto-download-file" },
  ));
});
