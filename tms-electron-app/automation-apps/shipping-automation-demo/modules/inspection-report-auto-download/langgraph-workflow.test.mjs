import assert from "node:assert/strict";
import test from "node:test";

import {
  resolveInspectionReportLangGraphStatus,
  runInspectionReportAutoDownloadLangGraphWorkflow,
} from "./langgraph-workflow.mjs";

const baseOptions = {
  checkpoint: { enabled: true },
  downloadConcurrency: 6,
};

test("propagates failed and interrupted terminal statuses instead of rewriting them as partial", async () => {
  for (const status of ["failed", "interrupted"]) {
    const result = await runInspectionReportAutoDownloadLangGraphWorkflow(baseOptions, {
      runWorkflow: async () => ({
        ok: false,
        status,
        message: `${status} result`,
        groupResults: [],
      }),
    });

    assert.equal(result.langGraph.status, status);
    assert.equal(result.langGraph.events[0].status, status);
  }
});

test("attaches an interrupted LangGraph terminal event when the workflow throws", async () => {
  const interruption = Object.assign(new Error("executor stopped"), {
    checkpointStatus: "interrupted",
    inspectionReportCheckpoint: {
      groupResults: [{ no: "PO-1", ok: true }],
    },
  });

  await assert.rejects(
    runInspectionReportAutoDownloadLangGraphWorkflow(baseOptions, {
      runWorkflow: async () => {
        throw interruption;
      },
    }),
    (error) => {
      assert.equal(error, interruption);
      assert.equal(error.langGraph.status, "interrupted");
      assert.equal(error.langGraph.currentNode, "handle-interruption");
      assert.equal(error.langGraph.events[0].status, "interrupted");
      return true;
    },
  );
});

test("derives partial only when completion exists without an explicit terminal status", () => {
  assert.equal(resolveInspectionReportLangGraphStatus({ ok: true }), "success");
  assert.equal(resolveInspectionReportLangGraphStatus({ ok: false }), "failed");
  assert.equal(
    resolveInspectionReportLangGraphStatus({
      ok: false,
      downloadedInspectionReportCount: 1,
    }),
    "partial",
  );
  assert.equal(
    resolveInspectionReportLangGraphStatus({
      ok: false,
      checkpointStatus: "interrupted",
      downloadedInspectionReportCount: 1,
    }),
    "interrupted",
  );
});
