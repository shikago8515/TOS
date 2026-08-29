import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  persistInspectionReportAutoDownloadCheckpoint,
  prepareInspectionReportAutoDownloadRun,
} from "./workflow.mjs";

const workbook = {
  groups: [
    { no: "NO-001", poNumbers: ["PO-001"] },
    { no: "NO-002", poNumbers: ["PO-002"] },
    { no: "NO-003", poNumbers: ["PO-003"] },
  ],
  poNumbers: ["PO-001", "PO-002", "PO-003"],
};

const checkpoint = {
  mode: "continue",
  items: [
    { no: "NO-001", status: "success" },
    { no: "NO-002", status: "failed" },
    { no: "NO-003", status: "pending" },
  ],
  groupResults: [
    { no: "NO-001", ok: true, filePath: "Packing list NO-001.pdf" },
    { no: "NO-002", ok: false, error: "not found" },
  ],
};

async function prepareWithMode(resumeMode) {
  const downloadDirectory = await mkdtemp(path.join(os.tmpdir(), "tos-irad-resume-"));
  const activeRun = { runId: `run-${resumeMode}` };
  try {
    const result = await prepareInspectionReportAutoDownloadRun({
      activeRun,
      downloadDirectory,
      workbook,
      resumeMode,
      checkpoint: { snapshot: checkpoint },
    });
    return { activeRun, result };
  } finally {
    await rm(downloadDirectory, { recursive: true, force: true });
  }
}

const continued = await prepareWithMode("continue");
assert.deepEqual(continued.result.groups.map((item) => item.no), ["NO-002", "NO-003"]);
assert.deepEqual(continued.result.poNumbers, ["PO-002", "PO-003"]);
assert.equal(continued.result.skippedGroupResults.length, 1);
assert.equal(continued.activeRun.progress.pendingGroupCount, 2);
assert.equal(continued.activeRun.progress.skippedGroupCount, 1);

const retryFailed = await prepareWithMode("retry-failed");
assert.deepEqual(retryFailed.result.groups.map((item) => item.no), ["NO-002"]);
assert.deepEqual(retryFailed.result.poNumbers, ["PO-002"]);
assert.equal(retryFailed.result.skippedGroupResults.length, 1);
assert.equal(retryFailed.result.groups[0].resumeGroupResult.no, "NO-002");

const partialCheckpoint = {
  mode: "continue",
  items: [
    { no: "NO-001", status: "success" },
    { no: "NO-002", status: "pending" },
    { no: "NO-003", status: "pending" },
  ],
  groupResults: [
    { no: "NO-001", ok: true, filePath: "Packing list NO-001.pdf" },
    {
      no: "NO-002",
      ok: false,
      retryPending: true,
      fileResults: [{
        filePath: "PO-002.pdf",
        reportNo: "QCR-PO-002-A",
      }],
      pendingReports: [{
        reportNo: "QCR-PO-002-B",
        version: 2,
      }],
    },
  ],
};
const partialDownloadDirectory = await mkdtemp(path.join(os.tmpdir(), "tos-irad-partial-resume-"));
try {
  const partialResume = await prepareInspectionReportAutoDownloadRun({
    activeRun: { runId: "run-partial" },
    checkpoint: { snapshot: partialCheckpoint },
    downloadDirectory: partialDownloadDirectory,
    resumeMode: "continue",
    workbook,
  });
  assert.deepEqual(partialResume.groups.map((item) => item.no), ["NO-002", "NO-003"]);
  assert.deepEqual(
    partialResume.groups[0].resumeGroupResult.fileResults.map((item) => item.reportNo),
    ["QCR-PO-002-A"],
  );
} finally {
  await rm(partialDownloadDirectory, { recursive: true, force: true });
}

const restarted = await prepareWithMode("restart");
assert.deepEqual(restarted.result.groups.map((item) => item.no), ["NO-001", "NO-002", "NO-003"]);
assert.deepEqual(restarted.result.poNumbers, ["PO-001", "PO-002", "PO-003"]);
assert.equal(restarted.result.skippedGroupResults.length, 0);

const dateCheckpoint = {
  mode: "continue",
  status: "interrupted",
  totalCount: 15,
  completedCount: 2,
  failedCount: 0,
  pendingCount: 13,
  items: [
    { no: "PO-001", status: "success" },
    { no: "PO-002", status: "success" },
  ],
  groupResults: [
    { no: "PO-001", ok: true },
    { no: "PO-002", ok: true },
  ],
};
let persistedPayload = null;
const checkpointResult = await persistInspectionReportAutoDownloadCheckpoint({
  resumeMode: "continue",
  checkpoint: {
    enabled: true,
    backendBaseUrl: "http://127.0.0.1:18000",
    batchId: "date-batch-pre-discovery-failure",
    attemptId: "date-attempt-pre-discovery-failure",
    mode: "continue",
    snapshot: dateCheckpoint,
    maxAttempts: 1,
    fetch: async (_url, request) => {
      persistedPayload = JSON.parse(request.body);
      const persistedCheckpoint = persistedPayload.checkpoint;
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          ok: true,
          batch: {
            totalCount: persistedCheckpoint.totalCount,
            completedCount: persistedCheckpoint.completedCount,
            failedCount: persistedCheckpoint.failedCount,
            pendingCount: persistedCheckpoint.pendingCount,
            checkpoint: persistedCheckpoint,
          },
          storedFiles: (persistedPayload.files || []).map((file, index) => ({
            id: index + 1,
            originalFilename: file.fileName,
          })),
        }),
      };
    },
  },
}, {
  allGroups: [],
  groupResults: [],
  message: "fetch failed",
  result: {
    ok: false,
    message: "fetch failed",
    totalInspectionReportCount: 2,
    completedInspectionReportCount: 2,
  },
  status: "failed",
});

assert.equal(checkpointResult.ok, true);
assert.ok(persistedPayload);
assert.equal(persistedPayload.checkpoint.status, "failed");
assert.equal(persistedPayload.checkpoint.totalCount, 15);
assert.equal(persistedPayload.checkpoint.completedCount, 2);
assert.equal(persistedPayload.checkpoint.failedCount, 0);
assert.equal(persistedPayload.checkpoint.pendingCount, 13);
assert.deepEqual(persistedPayload.checkpoint.items, dateCheckpoint.items);
assert.deepEqual(persistedPayload.checkpoint.groupResults, dateCheckpoint.groupResults);

console.log("inspection-report-auto-download workflow resume tests passed");
