import { existsSync, statSync } from "node:fs";
import { open, readFile } from "node:fs/promises";
import path from "node:path";

import { persistShippingResultArtifacts } from "./shipping-checkpoint.mjs";

const MAX_CHECKPOINT_FILE_BYTES = 64 * 1024 * 1024;
const MAX_EXECUTION_LOG_BYTES = 2 * 1024 * 1024;

export async function persistScheduledShippingArtifacts(options = {}) {
  const result = options.result;
  const runOptions = options.runOptions || {};
  const checkpointConfig = runOptions.checkpoint;
  if (!result || !checkpointConfig?.enabled) return null;

  const files = [];
  const resultExcelPath = String(result?.artifacts?.resultExcelPath || "").trim();
  if (resultExcelPath && existsSync(resultExcelPath)) {
    files.push(await buildCheckpointFile(
      resultExcelPath,
      result.ok ? "result_excel" : "failure_excel",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ));
  }
  const screenshotPath = String(result?.artifacts?.latestScreenshotPath || "").trim();
  if (screenshotPath && existsSync(screenshotPath)) {
    files.push(await buildCheckpointFile(
      screenshotPath,
      "screenshot",
      /\.jpe?g$/i.test(screenshotPath) ? "image/jpeg" : "image/png",
    ));
  }
  const executionLogPath = String(runOptions.scheduledExecutionLogPath || "").trim();
  if (path.basename(executionLogPath).toLowerCase() === "shipping-automation-demo.log"
    && existsSync(executionLogPath)) {
    files.push(await buildCheckpointFile(
      executionLogPath,
      "execution_log",
      "text/plain; charset=utf-8",
      MAX_EXECUTION_LOG_BYTES,
    ));
  }

  const persistenceOptions = {
    automationId: runOptions.automationId,
    runId: runOptions.backendRunId,
    batchId: runOptions.batchId,
    attemptId: runOptions.attemptId,
    resumeMode: runOptions.resumeMode,
    checkpointConfig,
    log: options.log,
  };
  const status = String(result?.checkpoint?.status || (result.ok ? "success" : "failed"));
  try {
    const response = await persistShippingResultArtifacts(persistenceOptions, {
      status,
      message: result.message || "",
      checkpoint: result.checkpoint || {},
      result,
      files,
    });
    result.serverArchive = {
      ok: true,
      fileCount: files.length,
      storedFiles: Array.isArray(response?.files) ? response.files.length : files.length,
    };
    return response;
  } catch (error) {
    const archiveMessage = error instanceof Error ? error.message : String(error || "北京归档失败。");
    result.ok = false;
    result.serverArchive = { ok: false, fileCount: files.length, message: archiveMessage };
    result.message = `${String(result.message || "").trim()} 本地结果文件已保留，但北京历史归档失败：${archiveMessage}`.trim();
    await persistShippingResultArtifacts(persistenceOptions, {
      status: "failed",
      message: result.message,
      checkpoint: {
        ...(result.checkpoint || {}),
        status: "failed",
        message: result.message,
        updatedAt: new Date().toISOString(),
      },
      result,
      files: [],
    }).catch(() => {});
    return null;
  }
}

async function buildCheckpointFile(
  filePath,
  fileRole,
  contentType,
  maximumBytes = MAX_CHECKPOINT_FILE_BYTES,
) {
  const resolvedPath = path.resolve(filePath);
  const size = statSync(resolvedPath).size;
  const start = Math.max(0, size - maximumBytes);
  let content;
  if (start > 0) {
    const handle = await open(resolvedPath, "r");
    try {
      content = Buffer.alloc(size - start);
      await handle.read(content, 0, content.length, start);
    } finally {
      await handle.close();
    }
  } else {
    content = await readFile(resolvedPath);
  }
  return {
    fileRole,
    fileName: path.basename(resolvedPath),
    contentType,
    contentBase64: content.toString("base64"),
  };
}
