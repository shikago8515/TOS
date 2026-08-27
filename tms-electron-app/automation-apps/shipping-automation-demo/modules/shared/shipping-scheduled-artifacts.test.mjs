import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { persistScheduledShippingArtifacts } from "./shipping-scheduled-artifacts.mjs";

test("scheduled Shipping archives result Excel, screenshot and bounded executor log", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "tos-shipping-artifacts-"));
  try {
    const excelPath = path.join(root, "result.xlsx");
    const screenshotPath = path.join(root, "failure.png");
    const logPath = path.join(root, "shipping-automation-demo.log");
    writeFileSync(excelPath, Buffer.from("PK-result-workbook"));
    writeFileSync(screenshotPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    writeFileSync(logPath, "executor failure log", "utf8");
    const requests = [];
    const result = {
      ok: false,
      message: "failed",
      checkpoint: { status: "failed" },
      artifacts: { resultExcelPath: excelPath, latestScreenshotPath: screenshotPath },
    };
    await persistScheduledShippingArtifacts({
      result,
      runOptions: {
        automationId: "xinlongtai-shipping-automation",
        backendRunId: "run-1",
        batchId: "batch-1",
        attemptId: "attempt-1",
        resumeMode: "new",
        scheduledExecutionLogPath: logPath,
        checkpoint: {
          enabled: true,
          backendBaseUrl: "https://example.test/tos/desktop-api",
          checkpointPath: "/api/automation-executor/xinlongtai-shipping-automation/batches/batch-1/checkpoint",
          checkpointToken: "checkpoint-secret",
          batchId: "batch-1",
          attemptId: "attempt-1",
          maxAttempts: 1,
          fetch: async (_url, init) => {
            const body = JSON.parse(init.body);
            requests.push(body);
            return {
              ok: true,
              status: 200,
              async text() {
                return JSON.stringify({
                  ok: true,
                  batch: { batchId: "batch-1", status: body.status },
                  files: body.files,
                });
              },
            };
          },
        },
      },
    });

    assert.deepEqual(
      requests[0].files.map(file => file.fileRole),
      ["failure_excel", "screenshot", "execution_log"],
    );
    assert.equal(result.serverArchive.ok, true);
    assert.equal(result.serverArchive.fileCount, 3);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
