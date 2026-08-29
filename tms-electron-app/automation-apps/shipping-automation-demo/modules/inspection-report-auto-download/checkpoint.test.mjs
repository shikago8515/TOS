import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { normalizeCheckpointConfig } from "./index.mjs";
import { persistInspectionReportAutoDownloadCheckpoint } from "./workflow.mjs";

test("preserves the scoped checkpoint capability from the frontend request", () => {
  const checkpointPath = "/api/automation-executor/inspection-report-auto-download/batches/irad-capability/checkpoint";
  const checkpointToken = "toscp1.test-capability";
  const config = normalizeCheckpointConfig({
    checkpoint: {
      enabled: true,
      backendBaseUrl: "https://dongguan.example/tos/desktop-api",
      batchId: "irad-capability",
      attemptId: "attempt-capability",
      runId: "run-capability",
      checkpointPath,
      checkpointToken,
    },
  }, "executor-run");

  assert.equal(config.checkpointPath, checkpointPath);
  assert.equal(config.checkpointToken, checkpointToken);
});

test("uses the scoped executor checkpoint path and capability header", async () => {
  const requests = [];
  const checkpointPath = "/api/automation-executor/inspection-report-auto-download/batches/irad-capability/checkpoint";
  const checkpointToken = "toscp1.test-capability";
  const result = await persistInspectionReportAutoDownloadCheckpoint({
    activeRun: { runId: "run-capability" },
    checkpointFetch: async (url, init) => {
      requests.push({ url, init });
      const payload = JSON.parse(init.body);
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
            storedFiles: [],
          });
        },
      };
    },
    checkpoint: {
      enabled: true,
      backendBaseUrl: "https://beijing.example/tos/desktop-api",
      checkpointPath,
      checkpointToken,
      batchId: "irad-capability",
      attemptId: "attempt-capability",
      runId: "run-capability",
      mode: "new",
    },
  }, {
    allGroups: [{ no: "0902769037", poNumbers: ["0902769037"] }],
    groupResults: [],
    status: "running",
    message: "checkpoint capability acceptance",
  });

  assert.equal(result.ok, true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, `https://beijing.example/tos/desktop-api${checkpointPath}`);
  assert.equal(
    requests[0].init.headers["X-TOS-Automation-Checkpoint-Token"],
    checkpointToken,
  );
});

test("persists each completed PO once and keeps an interrupted summary resumable", async () => {
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), "tos-irad-checkpoint-"));
  const pdfPath = path.join(tempDirectory, "0902769037.pdf");
  const partialPdfPath = path.join(tempDirectory, "0902768928.pdf");
  const resultExcelPath = path.join(tempDirectory, "验货报告下载结果.xlsx");
  await writeFile(pdfPath, Buffer.from("%PDF-1.7\ncheckpoint test PDF", "ascii"));
  await writeFile(partialPdfPath, Buffer.from("%PDF-1.7\npartial checkpoint PDF", "ascii"));
  await writeFile(resultExcelPath, Buffer.from("PK\u0003\u0004checkpoint result workbook", "binary"));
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
    assert.equal(requests.length, 2);
    assert.equal(requests[0].files.length, 1);
    assert.equal(
      requests[0].files[0].idempotencyKey,
      "inspection-report-0902769037-QCR2607-1",
    );
    assert.equal(requests[1].files.length, 0);
    assert.equal(requests[1].checkpoint.completedCount, 1);
    assert.equal(requests[1].checkpoint.pendingCount, 1);

    const duplicate = await persistInspectionReportAutoDownloadCheckpoint(options, {
      allGroups,
      groupResult: completedGroup,
      groupResults: [completedGroup],
      status: "running",
      message: "duplicate callback",
    });
    assert.equal(duplicate.ok, true);
    assert.equal(duplicate.writes, 0);
    assert.equal(requests.length, 2);

    const partialGroup = {
      no: "0902768928",
      ok: false,
      poNumber: "0902768928",
      poNumbers: ["0902768928"],
      retryPending: true,
      fileResults: [{
        fileName: path.basename(partialPdfPath),
        filePath: partialPdfPath,
        reportNo: "QCR2607-2",
        size: 32,
      }],
      pendingReports: [{
        reportNo: "QCR2607-3",
        version: 2,
      }],
    };
    const partial = await persistInspectionReportAutoDownloadCheckpoint(options, {
      allGroups,
      groupResult: partialGroup,
      groupResults: [completedGroup, partialGroup],
      status: "running",
      message: "second PO waiting for retry",
    });
    assert.equal(partial.ok, true);
    assert.equal(requests.length, 4);
    assert.equal(requests[2].files.length, 1);
    assert.equal(
      requests[2].files[0].idempotencyKey,
      "inspection-report-0902768928-QCR2607-2",
    );
    assert.equal(requests[3].files.length, 0);
    assert.equal(requests[3].checkpoint.completedCount, 1);
    assert.equal(requests[3].checkpoint.failedCount, 0);
    assert.equal(requests[3].checkpoint.pendingCount, 1);
    assert.equal(requests[3].checkpoint.items[0].status, "pending");

    const interrupted = await persistInspectionReportAutoDownloadCheckpoint(options, {
      allGroups,
      groupResults: [completedGroup, partialGroup],
      result: {
        ok: false,
        status: "interrupted",
        downloadedInspectionReportCount: 1,
        failedInspectionReportCount: 0,
        resultExcelFileName: "验货报告下载结果.xlsx",
        resultExcelPath,
        totalGroupCount: 2,
      },
      status: "interrupted",
      message: "browser closed",
    });
    assert.equal(interrupted.ok, true);
    assert.equal(requests.length, 7);
    assert.equal(requests[6].status, "interrupted");
    assert.equal(requests[6].checkpoint.completedCount, 1);
    assert.equal(requests[6].checkpoint.pendingCount, 1);
    assert.deepEqual(
      requests.slice(4, 6).map((payload) => [
        payload.files[0].fileRole,
        payload.files[0].idempotencyKey,
      ]),
      [
        ["result_excel", "final-result-excel"],
        ["result_json", "final-result"],
      ],
    );
    assert.equal(
      requests.every((payload) => (payload.files || []).length <= 1),
      true,
      "every checkpoint request must carry at most one binary file",
    );
  } finally {
    await rm(tempDirectory, {
      force: true,
      recursive: true,
      maxRetries: 5,
      retryDelay: 50,
    });
  }
});
