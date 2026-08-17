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

test("rejects a second Infor Nexus run with a user-facing 409 conflict", () => {
  const activeRuns = new Map([
    ["shipping-1", { runId: "shipping-1", action: "run-xinlongtai-shipping-file" }],
  ]);
  const conflict = findConflictingInforNexusRun(activeRuns, { action: "run-xo-tc-inv-file" });
  assert.equal(conflict.runId, "shipping-1");

  assert.throws(
    () => assertInforNexusRunCanStart(activeRuns, { action: "run-xo-tc-inv-file" }),
    (error) => {
      assert.equal(error.statusCode, 409);
      assert.equal(error.code, "INFOR_NEXUS_EXECUTOR_BUSY");
      assert.match(error.message, /一次只能控制一条 Infor Nexus 流程/);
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
