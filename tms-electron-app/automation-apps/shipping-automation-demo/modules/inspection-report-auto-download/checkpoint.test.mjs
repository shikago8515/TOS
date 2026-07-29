import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { persistInspectionReportAutoDownloadCheckpoint } from "./workflow.mjs";

test("persists each completed PO once and keeps an interrupted summary resumable", async () => {
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), "tos-irad-checkpoint-"));
  const pdfPath = path.join(tempDirectory, "0902769037.pdf");
  await writeFile(pdfPath, Buffer.from("%PDF-1.7\ncheckpoint test PDF", "ascii"));
  const requests = [];
  const checkpointFetch = async (_url, init) => {
    const payload = JSON.parse(init.body);
    requests.push(payload);
    return {
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({
          ok: true,
          batch: {
            totalCount: payload.checkpoint.totalCount,
            completedCount: payload.checkpoint.completedCount,
            failedCount: payload.checkpoint.failedCount,
          },
          storedFiles: (payload.files || []).map((file, index) => ({
            id: index + 1,
            originalFilename: file.fileName,
          })),
        });
      },
    };
  };
  const allGroups = [
    { no: "0902769037", poNumbers: ["0902769037"] },
    { no: "0902768928", poNumbers: ["0902768928"] },
  ];
  const completedGroup = {
    no: "0902769037",
    ok: true,
    poNumber: "0902769037",
    poNumbers: ["0902769037"],
    filePath: pdfPath,
    fileResults: [{
      fileName: path.basename(pdfPath),
      filePath: pdfPath,
      reportNo: "QCR2607-1",
      size: 29,
    }],
  };
  const options = {
    activeRun: { runId: "run-1" },
    checkpointFetch,
    checkpoint: {
      enabled: true,
      backendBaseUrl: "http://127.0.0.1:8000",
      batchId: "irad-1",
      attemptId: "attempt-1",
      runId: "run-1",
      mode: "continue",
      retryDelayMs: 0,
    },
  };

  try {
    const first = await persistInspectionReportAutoDownloadCheckpoint(options, {
      allGroups,
      groupResult: completedGroup,
      groupResults: [completedGroup],
      status: "running",
      message: "first PO complete",
    });
    assert.equal(first.ok, true);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].files.length, 1);
    assert.equal(
      requests[0].files[0].idempotencyKey,
      "inspection-report-0902769037-QCR2607-1",
    );
    assert.equal(requests[0].checkpoint.completedCount, 1);
    assert.equal(requests[0].checkpoint.pendingCount, 1);

    const duplicate = await persistInspectionReportAutoDownloadCheckpoint(options, {
      allGroups,
      groupResult: completedGroup,
      groupResults: [completedGroup],
      status: "running",
      message: "duplicate callback",
    });
    assert.equal(duplicate.ok, true);
    assert.equal(duplicate.writes, 0);
    assert.equal(requests.length, 1);

    const interrupted = await persistInspectionReportAutoDownloadCheckpoint(options, {
      allGroups,
      groupResults: [completedGroup],
      result: {
        ok: false,
        status: "interrupted",
        downloadedInspectionReportCount: 1,
        failedInspectionReportCount: 0,
        totalGroupCount: 2,
      },
      status: "interrupted",
      message: "browser closed",
    });
    assert.equal(interrupted.ok, true);
    assert.equal(requests.length, 2);
    assert.equal(requests[1].status, "interrupted");
    assert.equal(requests[1].checkpoint.completedCount, 1);
    assert.equal(requests[1].checkpoint.pendingCount, 1);
    assert.equal(requests[1].files[0].idempotencyKey, "final-result");
  } finally {
    await rm(tempDirectory, {
      force: true,
      recursive: true,
      maxRetries: 5,
      retryDelay: 50,
    });
  }
});
