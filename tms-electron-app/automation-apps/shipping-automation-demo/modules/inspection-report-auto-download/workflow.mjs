import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";

const CHECKPOINT_MAX_ATTEMPTS = 3;
const CHECKPOINT_RETRY_DELAYS_MS = [250, 750];
const CHECKPOINT_REQUEST_TIMEOUT_MS = 4000;
const checkpointStates = new Map();

export async function prepareInspectionReportAutoDownloadRun(options) {
  const activeRun = options.activeRun;
  const downloadDirectory = options.downloadDirectory;
  const workbook = options.workbook;
  const groups = Array.isArray(workbook?.groups) ? workbook.groups : [];
  const poNumbers = Array.isArray(workbook?.poNumbers) ? workbook.poNumbers : [];
  const resumePlan = buildResumePlan({
    checkpoint: options.resumeCheckpoint || options.checkpoint?.snapshot || options.checkpoint,
    groups,
    mode: options.resumeMode,
  });

  if (groups.length === 0 || poNumbers.length === 0) {
    const error = new Error("验货报告下载任务中没有可用于查询的 PO。");
    error.statusCode = 400;
    throw error;
  }

  await mkdir(downloadDirectory, { recursive: true });
  setRunProgress(activeRun, {
    phase: "准备下载任务",
    message: "正在准备验货报告下载任务。",
    downloadDirectory,
    selectedDownloadDirectory: options.selectedDownloadDirectory || downloadDirectory,
    downloadFolderName: options.downloadFolderName || path.basename(downloadDirectory),
    totalCount: groups.length,
    totalGroupCount: groups.length,
    totalPoCount: poNumbers.length,
    pendingGroupCount: resumePlan.groups.length,
    skippedGroupCount: resumePlan.skippedGroupResults.length,
    currentInspectionReportNumbers: [],
    currentPoNumbers: resumePlan.groups[0]?.poNumbers?.slice(0, 1) || [],
  });

  return {
    generatedAt: new Date().toISOString(),
    allGroups: groups,
    groups: resumePlan.groups,
    poNumbers: collectPoNumbers(resumePlan.groups),
    totalPoNumbers: poNumbers,
    resumePlan,
    skippedGroupResults: resumePlan.skippedGroupResults,
  };
}

export async function persistInspectionReportAutoDownloadCheckpoint(options, input = {}) {
  const checkpointConfig = options?.checkpoint;
  if (!checkpointConfig?.enabled || !checkpointConfig.backendBaseUrl || !checkpointConfig.batchId) {
    return {
      ok: true,
      skipped: true,
      reason: "checkpoint-disabled",
      writes: 0,
      retries: 0,
      pendingCount: 0,
      persistedPdfCount: 0,
    };
  }

  const stateKey = buildStateKey(checkpointConfig);
  const state = getCheckpointState(stateKey);
  const operation = state.queue.then(() => persistCheckpointNow({
    checkpointConfig,
    input,
    options,
    state,
    stateKey,
  }));
  state.queue = operation.then(() => undefined, () => undefined);
  return operation;
}

function buildResumePlan({ checkpoint, groups, mode }) {
  const normalizedMode = normalizeResumeMode(mode || checkpoint?.mode);
  if (!checkpoint || normalizedMode === "new" || normalizedMode === "restart") {
    return {
      mode: normalizedMode,
      groups,
      skippedGroupResults: [],
      previousGroupResults: [],
    };
  }

  const previousGroupResults = Array.isArray(checkpoint.groupResults)
    ? checkpoint.groupResults.filter((item) => item && typeof item === "object")
    : [];
  const items = Array.isArray(checkpoint.items)
    ? checkpoint.items.filter((item) => item && typeof item === "object")
    : [];
  const itemStatusByNo = new Map();
  const resultByNo = new Map();
  const successfulNos = new Set();
  const failedNos = new Set();

  for (const item of items) {
    const no = String(item.no || item.groupKey || "").trim();
    if (no) itemStatusByNo.set(no, String(item.status || "").trim().toLowerCase());
  }
  for (const groupResult of previousGroupResults) {
    const no = String(groupResult.no || "").trim();
    if (no) resultByNo.set(no, groupResult);
  }
  for (const [no, status] of itemStatusByNo) {
    if (["failed", "error", "interrupted"].includes(status)) failedNos.add(no);
    if (status === "success" && !resultByNo.get(no)?.ok) failedNos.add(no);
  }
  for (const [no, groupResult] of resultByNo) {
    if (groupResult.ok && !failedNos.has(no)) {
      successfulNos.add(no);
    } else if (!groupResult.ok) {
      failedNos.add(no);
      successfulNos.delete(no);
    }
  }

  const skippedGroupResults = groups
    .map((group) => resultByNo.get(String(group?.no || "").trim()))
    .filter((item) => item?.ok && successfulNos.has(String(item.no || "").trim()))
    .map((item) => ({ ...item, resumedFromCheckpoint: true }));
  const runnableGroups = groups.filter((group) => {
    const no = String(group?.no || "").trim();
    if (!no) return true;
    if (normalizedMode === "retry-failed") return failedNos.has(no);
    return !successfulNos.has(no);
  }).map((group) => {
    const no = String(group?.no || "").trim();
    const resumeGroupResult = resultByNo.get(no);
    return resumeGroupResult && !resumeGroupResult.ok
      ? { ...group, resumeGroupResult }
      : group;
  });

  return {
    mode: normalizedMode,
    groups: runnableGroups,
    skippedGroupResults,
    previousGroupResults,
  };
}

function normalizeResumeMode(value) {
  const mode = String(value || "").trim().toLowerCase();
  return ["continue", "retry-failed", "restart", "new"].includes(mode) ? mode : "new";
}

function collectPoNumbers(groups) {
  const seen = new Set();
  const poNumbers = [];
  for (const group of groups || []) {
    for (const value of group?.poNumbers || []) {
      const poNumber = String(value || "").trim();
      if (!poNumber || seen.has(poNumber)) continue;
      seen.add(poNumber);
      poNumbers.push(poNumber);
    }
  }
  return poNumbers;
}

async function persistCheckpointNow({
  checkpointConfig,
  input,
  options,
  state,
  stateKey,
}) {
  const allGroups = Array.isArray(input.allGroups) ? input.allGroups : [];
  const groupResults = Array.isArray(input.groupResults) ? input.groupResults : [];
  const fullCheckpoint = buildCheckpointSnapshot({
    allGroups,
    groupResults,
    mode: checkpointConfig.mode || options?.resumeMode || "continue",
    message: input.message || input.result?.message || "",
    priorSnapshot: checkpointConfig.snapshot,
    result: input.result || null,
    status: input.status || "running",
  });
  const currentGroupResult = input.groupResult && typeof input.groupResult === "object"
    ? input.groupResult
    : null;

  if (currentGroupResult) rememberPendingResult(state, currentGroupResult);
  if (input.result) {
    for (const groupResult of groupResults) {
      if (!groupResult?.ok || groupResult?.resumedFromCheckpoint) continue;
      const pdfKeys = buildPdfKeys(groupResult);
      if (pdfKeys.some((key) => !state.persistedPdfKeys.has(key))) {
        rememberPendingResult(state, groupResult);
      }
    }
  }

  const backendBaseUrl = String(checkpointConfig.backendBaseUrl || "").replace(/\/+$/, "");
  const url = buildCheckpointUrl(backendBaseUrl, checkpointConfig, checkpointConfig.batchId);
  const startedWrites = state.writes;
  const startedRetries = state.retries;

  try {
    for (const [no, pendingGroupResult] of Array.from(state.pendingResults.entries())) {
      const signature = buildResultSignature(pendingGroupResult);
      const pdfKeys = buildPdfKeys(pendingGroupResult);
      const needsPdf = Boolean(
        pdfKeys.length > 0
          && !pendingGroupResult?.resumedFromCheckpoint
          && pdfKeys.some((key) => !state.persistedPdfKeys.has(key)),
      );
      const needsResult = state.persistedResultSignatures.get(no) !== signature;
      if (!needsPdf && !needsResult) {
        state.pendingResults.delete(no);
        continue;
      }

      const files = needsPdf
        ? await buildCheckpointFiles({ groupResult: pendingGroupResult }, { requirePdf: true })
        : [];
      const incrementalCheckpoint = buildIncrementalSnapshot(fullCheckpoint, pendingGroupResult);
      await postCheckpointFilesIndividually({
        checkpoint: incrementalCheckpoint,
        checkpointConfig,
        files,
        input,
        options,
        state,
        url,
      });
      const payload = buildCheckpointPayload({
        checkpoint: incrementalCheckpoint,
        checkpointConfig,
        files: [],
        groupResult: pendingGroupResult,
        input,
        options,
        result: null,
        status: input.result ? "running" : (input.status || "running"),
      });
      const responsePayload = await postCheckpointWithRetry({
        checkpointConfig,
        options,
        payload,
        state,
        url,
      });
      verifyCheckpointAcknowledgement(responsePayload, incrementalCheckpoint, { result: null });

      state.persistedResultSignatures.set(no, signature);
      for (const key of pdfKeys) state.persistedPdfKeys.add(key);
      if (state.pendingResults.get(no) === pendingGroupResult) state.pendingResults.delete(no);
    }

    if (input.result || !currentGroupResult) {
      const files = await buildCheckpointFiles({ result: input.result || null });
      await postCheckpointFilesIndividually({
        checkpoint: fullCheckpoint,
        checkpointConfig,
        files,
        input,
        options,
        state,
        url,
      });
      const payload = buildCheckpointPayload({
        checkpoint: fullCheckpoint,
        checkpointConfig,
        files: [],
        groupResult: null,
        input,
        options,
        result: input.result || null,
        status: input.status || "running",
      });
      const responsePayload = await postCheckpointWithRetry({
        checkpointConfig,
        options,
        payload,
        state,
        url,
      });
      verifyCheckpointAcknowledgement(responsePayload, fullCheckpoint, input);
    }

    state.lastError = "";
    const terminal = Boolean(input.result)
      && ["success", "partial", "failed", "interrupted"].includes(
        String(input.status || "").toLowerCase(),
      );
    const result = {
      ok: true,
      skipped: false,
      backendOrigin: readBackendOrigin(checkpointConfig.backendBaseUrl),
      writes: state.writes - startedWrites,
      retries: state.retries - startedRetries,
      totalWrites: state.writes,
      totalRetries: state.retries,
      pendingCount: state.pendingResults.size,
      persistedPdfCount: state.persistedPdfKeys.size,
    };
    if (terminal && state.pendingResults.size === 0) checkpointStates.delete(stateKey);
    return result;
  } catch (error) {
    state.lastError = error instanceof Error
      ? error.message
      : String(error || "checkpoint persistence failed");
    options?.log?.("Inspection Report checkpoint persistence failed.", {
      backendOrigin: readBackendOrigin(checkpointConfig.backendBaseUrl),
      batchId: checkpointConfig.batchId,
      attemptId: checkpointConfig.attemptId,
      message: state.lastError,
      pendingCount: state.pendingResults.size,
    });
    return {
      ok: false,
      skipped: false,
      backendOrigin: readBackendOrigin(checkpointConfig.backendBaseUrl),
      error: state.lastError,
      writes: state.writes - startedWrites,
      retries: state.retries - startedRetries,
      totalWrites: state.writes,
      totalRetries: state.retries,
      pendingCount: state.pendingResults.size,
      persistedPdfCount: state.persistedPdfKeys.size,
    };
  }
}

async function postCheckpointFilesIndividually({
  checkpoint,
  checkpointConfig,
  files,
  input,
  options,
  state,
  url,
}) {
  for (const file of files || []) {
    const payload = buildCheckpointPayload({
      checkpoint,
      checkpointConfig,
      files: [file],
      groupResult: null,
      input,
      options,
      result: null,
      status: "running",
    });
    const responsePayload = await postCheckpointWithRetry({
      checkpointConfig,
      options,
      payload,
      state,
      url,
    });
    if (!Array.isArray(responsePayload.storedFiles) || responsePayload.storedFiles.length < 1) {
      const error = new Error(
        `checkpoint acknowledgement omitted stored file ${String(file?.fileName || "unknown")}`,
      );
      error.retryable = true;
      throw error;
    }
  }
}

function buildStateKey(checkpointConfig) {
  return [
    String(checkpointConfig.backendBaseUrl || "").replace(/\/+$/, ""),
    String(checkpointConfig.batchId || ""),
    String(checkpointConfig.attemptId || ""),
  ].join("|");
}

function getCheckpointState(stateKey) {
  let state = checkpointStates.get(stateKey);
  if (!state) {
    state = {
      lastError: "",
      pendingResults: new Map(),
      persistedPdfKeys: new Set(),
      persistedResultSignatures: new Map(),
      queue: Promise.resolve(),
      retries: 0,
      writes: 0,
    };
    checkpointStates.set(stateKey, state);
  }
  return state;
}

function rememberPendingResult(state, groupResult) {
  const no = String(groupResult?.no || "").trim();
  if (no) state.pendingResults.set(no, groupResult);
}

function buildResultSignature(groupResult) {
  return JSON.stringify({
    error: groupResult?.error || "",
    filePath: groupResult?.filePath || "",
    fileResults: Array.isArray(groupResult?.fileResults)
      ? groupResult.fileResults.map((file) => ({
          filePath: file?.filePath || "",
          reportNo: file?.reportNo || "",
          size: Number(file?.size || 0),
        }))
      : [],
    ok: Boolean(groupResult?.ok),
    retryPending: Boolean(groupResult?.retryPending),
    retryQueueAttempts: Number(groupResult?.retryQueueAttempts || 0),
    pendingReportNumbers: Array.isArray(groupResult?.pendingReports)
      ? groupResult.pendingReports.map((item) => item?.reportNo || "").filter(Boolean)
      : [],
    successfulPoNumber: groupResult?.successfulPoNumber || "",
  });
}

function buildPdfKeys(groupResult) {
  const no = String(groupResult?.no || "").trim();
  const filePaths = Array.isArray(groupResult?.fileResults)
    ? groupResult.fileResults.map((file) => String(file?.filePath || "").trim()).filter(Boolean)
    : [String(groupResult?.filePath || "").trim()].filter(Boolean);
  return filePaths.map((filePath) => `${no}|${filePath}`);
}

function buildIncrementalSnapshot(fullCheckpoint, groupResult) {
  const no = String(groupResult?.no || "").trim();
  const sourceItem = (fullCheckpoint.items || []).find(
    (item) => String(item?.no || "").trim() === no,
  );
  const item = sourceItem || {
    no,
    status: groupResult?.retryPending ? "pending" : (groupResult?.ok ? "success" : "failed"),
    message: groupResult?.error || "",
    poNumbers: groupResult?.poNumbers || [],
  };
  const snapshot = {
    ...fullCheckpoint,
    items: [item],
    groupResults: [groupResult],
  };
  delete snapshot.result;
  return snapshot;
}

function buildCheckpointPayload({
  checkpoint,
  checkpointConfig,
  files,
  groupResult,
  input,
  options,
  result,
  status,
}) {
  return {
    runId: checkpointConfig.runId || options?.activeRun?.runId || "",
    attemptId: checkpointConfig.attemptId || "",
    mode: checkpointConfig.mode || options?.resumeMode || "continue",
    status,
    message: input.message || input.result?.message || "",
    checkpoint,
    groupResult,
    result,
    files,
  };
}

function buildCheckpointUrl(backendBaseUrl, checkpointConfig, batchId) {
  let parsed;
  try {
    parsed = new URL(backendBaseUrl);
  } catch {
    throw new Error("验货报告断点后端地址必须是绝对 HTTP(S) URL。");
  }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error("验货报告断点后端地址必须是绝对 HTTP(S) URL。");
  }
  const checkpointPath = String(checkpointConfig?.checkpointPath || "").trim();
  if (!checkpointPath) {
    return `${backendBaseUrl}/api/automation/inspection-report-auto-download/batches/${encodeURIComponent(batchId)}/checkpoint`;
  }
  if (
    !checkpointPath.startsWith("/api/automation-executor/")
    || !checkpointPath.endsWith("/checkpoint")
    || checkpointPath.includes("?")
    || checkpointPath.includes("#")
    || checkpointPath.includes("\\")
  ) {
    throw new Error("验货报告断点执行器路径不受信任。");
  }
  return `${backendBaseUrl}${checkpointPath}`;
}

async function postCheckpointWithRetry({
  checkpointConfig,
  options,
  payload,
  state,
  url,
}) {
  const request = checkpointConfig.fetch || options?.checkpointFetch || globalThis.fetch;
  if (typeof request !== "function") throw new Error("checkpoint fetch implementation is unavailable");

  const configuredAttempts = Number(checkpointConfig.maxAttempts || CHECKPOINT_MAX_ATTEMPTS);
  const attemptLimit = Math.max(
    1,
    Math.min(5, Number.isFinite(configuredAttempts) ? Math.floor(configuredAttempts) : CHECKPOINT_MAX_ATTEMPTS),
  );
  const maxAttempts = payload.result ? attemptLimit : Math.min(2, attemptLimit);
  const configuredTimeout = Number(checkpointConfig.requestTimeoutMs);
  const timeoutMs = Number.isFinite(configuredTimeout)
    ? Math.max(1000, Math.min(10000, configuredTimeout))
    : CHECKPOINT_REQUEST_TIMEOUT_MS;
  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const controller = typeof AbortController === "function" ? new AbortController() : null;
      const headers = { "Content-Type": "application/json" };
      const checkpointToken = String(checkpointConfig.checkpointToken || "").trim();
      if (checkpointToken) {
        headers["X-TOS-Automation-Checkpoint-Token"] = checkpointToken;
      }
      const responseResult = await waitForResult(() => request(url, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        ...(controller ? { signal: controller.signal } : {}),
      }), timeoutMs);
      if (responseResult.timedOut) {
        controller?.abort();
        const error = new Error(`checkpoint request timed out after ${timeoutMs}ms`);
        error.retryable = true;
        throw error;
      }
      if (responseResult.error) throw responseResult.error;

      const response = responseResult.value;
      const textResult = await waitForResult(() => response.text(), timeoutMs);
      if (textResult.timedOut) {
        controller?.abort();
        const error = new Error(`checkpoint acknowledgement timed out after ${timeoutMs}ms`);
        error.retryable = true;
        throw error;
      }
      if (textResult.error) throw textResult.error;
      const text = String(textResult.value || "");
      if (!response.ok) {
        const error = new Error(`checkpoint HTTP ${response.status}: ${text.slice(0, 300)}`);
        error.statusCode = response.status;
        error.retryable = [408, 425, 429].includes(response.status) || response.status >= 500;
        throw error;
      }

      let responsePayload = {};
      if (text) {
        try {
          responsePayload = JSON.parse(text);
        } catch {
          throw new Error("checkpoint returned a non-JSON acknowledgement");
        }
      }
      if (responsePayload.ok === false) throw new Error("checkpoint backend rejected the request");
      state.writes += 1;
      return responsePayload;
    } catch (error) {
      lastError = error;
      const statusCode = Number(error?.statusCode || 0);
      const retryable = error?.retryable !== false
        && ![400, 401, 403, 404, 409, 413, 422].includes(statusCode);
      if (!retryable || attempt >= maxAttempts) break;
      state.retries += 1;
      const configuredDelay = Number(checkpointConfig.retryDelayMs);
      const retryDelayMs = Number.isFinite(configuredDelay)
        ? Math.max(0, configuredDelay)
        : CHECKPOINT_RETRY_DELAYS_MS[Math.min(attempt - 1, CHECKPOINT_RETRY_DELAYS_MS.length - 1)];
      if (retryDelayMs > 0) await delay(retryDelayMs);
    }
  }
  throw lastError || new Error("checkpoint persistence failed");
}

function verifyCheckpointAcknowledgement(responsePayload, checkpoint, input) {
  const batch = responsePayload?.batch;
  if (!batch || typeof batch !== "object") {
    throw new Error("checkpoint acknowledgement omitted the batch record");
  }
  const expectedTotal = Number(checkpoint?.totalCount || 0);
  const actualTotal = Number(batch.totalCount ?? batch.checkpoint?.totalCount ?? 0);
  if (expectedTotal > 0 && actualTotal !== expectedTotal) {
    throw new Error(`checkpoint total mismatch: expected ${expectedTotal}, received ${actualTotal}`);
  }
  if (!input.result) return;
  const expectedCompleted = Number(checkpoint?.completedCount || 0);
  const expectedFailed = Number(checkpoint?.failedCount || 0);
  const actualCompleted = Number(batch.completedCount ?? batch.checkpoint?.completedCount ?? 0);
  const actualFailed = Number(batch.failedCount ?? batch.checkpoint?.failedCount ?? 0);
  if (actualCompleted !== expectedCompleted || actualFailed !== expectedFailed) {
    throw new Error(
      `checkpoint count mismatch: expected ${expectedCompleted}/${expectedFailed}, received ${actualCompleted}/${actualFailed}`,
    );
  }
}

function buildCheckpointSnapshot({
  allGroups,
  groupResults,
  mode,
  message,
  priorSnapshot,
  result,
  status,
}) {
  const normalizedMode = normalizeResumeMode(mode);
  const prior = (
    normalizedMode !== "restart"
    && priorSnapshot
    && typeof priorSnapshot === "object"
  ) ? priorSnapshot : {};
  const priorItems = Array.isArray(prior.items) ? prior.items : [];
  const priorGroupResults = Array.isArray(prior.groupResults) ? prior.groupResults : [];
  const resultByNo = new Map();
  for (const groupResult of priorGroupResults) {
    const no = String(groupResult?.no || "").trim();
    if (no) resultByNo.set(no, groupResult);
  }
  for (const groupResult of groupResults || []) {
    const no = String(groupResult?.no || "").trim();
    if (no) resultByNo.set(no, groupResult);
  }
  const currentResultNos = new Set(
    (groupResults || [])
      .map((groupResult) => String(groupResult?.no || "").trim())
      .filter(Boolean),
  );
  const itemByNo = new Map();
  for (const group of allGroups || []) {
    const no = String(group?.no || "").trim();
    if (!no) continue;
    const groupResult = currentResultNos.has(no) ? resultByNo.get(no) : null;
    if (!groupResult) {
      itemByNo.set(no, {
        no,
        status: "pending",
        message: "",
        poNumbers: group?.poNumbers || [],
      });
      continue;
    }
    itemByNo.set(no, {
      no,
      status: groupResult.retryPending ? "pending" : (groupResult.ok ? "success" : "failed"),
      message: groupResult.error || "",
      poNumbers: groupResult.poNumbers || group?.poNumbers || [],
      successfulPoNumber: groupResult.successfulPoNumber || "",
      downloadedFilePath: groupResult.filePath || "",
      updatedAt: new Date().toISOString(),
    });
  }
  for (const priorItem of priorItems) {
    const no = String(priorItem?.no || priorItem?.groupKey || "").trim();
    if (!no) continue;
    const currentItem = itemByNo.get(no);
    if (!currentItem) {
      itemByNo.set(no, { ...priorItem, no });
      continue;
    }
    if (
      String(priorItem?.status || "").trim().toLowerCase() === "success"
      && !currentResultNos.has(no)
    ) {
      itemByNo.set(no, {
        ...currentItem,
        ...priorItem,
        no,
        poNumbers: currentItem.poNumbers?.length
          ? currentItem.poNumbers
          : (priorItem.poNumbers || []),
      });
    }
  }
  const items = Array.from(itemByNo.values());
  const completedCount = items.filter((item) => item.status === "success").length;
  const failedCount = items.filter((item) => item.status === "failed").length;
  const totalCount = Math.max(
    items.length,
    nonnegativeInteger(prior.totalCount),
    nonnegativeInteger(result?.totalInspectionReportCount),
    nonnegativeInteger(result?.totalGroupCount),
    completedCount + failedCount,
  );
  return {
    ...prior,
    mode: normalizedMode,
    status: status || (result?.ok ? "success" : (failedCount > 0 ? "partial" : "running")),
    message: message || "",
    totalCount,
    completedCount,
    failedCount,
    pendingCount: Math.max(0, totalCount - completedCount - failedCount),
    items,
    groupResults: Array.from(resultByNo.values()),
    result: result || null,
    updatedAt: new Date().toISOString(),
  };
}

function nonnegativeInteger(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.trunc(number)) : 0;
}

async function buildCheckpointFiles(input = {}, options = {}) {
  const files = [];
  const groupResult = input.groupResult;
  const fileResults = Array.isArray(groupResult?.fileResults) && groupResult.fileResults.length > 0
    ? groupResult.fileResults
    : groupResult?.ok
      ? [{
          fileName: groupResult.fileName,
          filePath: groupResult.filePath,
          reportNo: groupResult.reportNumbers?.[0] || "",
        }]
      : [];

  for (let index = 0; index < fileResults.length; index += 1) {
    const fileResult = fileResults[index];
    if (!fileResult?.filePath) continue;
    const content = await readFile(fileResult.filePath).catch((error) => {
      if (options.requirePdf) {
        throw new Error(
          `cannot archive downloaded PDF for PO ${groupResult.no || "unknown"}: ${
            error instanceof Error ? error.message : String(error || "read failed")
          }`,
        );
      }
      return null;
    });
    if (!content) continue;
    const identity = String(
      fileResult.reportNo || `${groupResult.no || "download"}-${index + 1}`,
    ).trim();
    files.push({
      fileName: fileResult.fileName || path.basename(fileResult.filePath),
      fileRole: "inspection_report_pdf",
      contentType: "application/pdf",
      contentBase64: content.toString("base64"),
      idempotencyKey: `inspection-report-${String(groupResult.no || "download").trim()}-${identity}`,
    });
  }

  if (input.result) {
    const resultExcelPath = String(input.result?.resultExcelPath || "").trim();
    if (resultExcelPath) {
      const resultExcelContent = await readFile(resultExcelPath);
      files.push({
        fileName: String(input.result?.resultExcelFileName || path.basename(resultExcelPath) || "inspection-report-result.xlsx"),
        fileRole: "result_excel",
        contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        contentBase64: resultExcelContent.toString("base64"),
        idempotencyKey: "final-result-excel",
      });
    }
    const resultContent = Buffer.from(JSON.stringify(input.result, null, 2), "utf8");
    files.push({
      fileName: "result.json",
      fileRole: "result_json",
      contentType: "application/json; charset=utf-8",
      contentBase64: resultContent.toString("base64"),
      idempotencyKey: "final-result",
    });
  }
  return files;
}

function readBackendOrigin(backendBaseUrl) {
  try {
    return new URL(String(backendBaseUrl || "")).origin;
  } catch {
    return String(backendBaseUrl || "").replace(/\/+$/, "");
  }
}

function setRunProgress(activeRun, patch) {
  if (!activeRun || typeof activeRun !== "object") return;
  activeRun.progress = {
    ...(activeRun.progress || {}),
    ...(patch || {}),
    updatedAt: new Date().toISOString(),
  };
}

function waitForResult(operation, timeoutMs) {
  const operationResult = Promise.resolve()
    .then(operation)
    .then(
      (value) => ({ value, error: null, timedOut: false }),
      (error) => ({ value: undefined, error, timedOut: false }),
    );
  let timer;
  const timeoutResult = new Promise((resolve) => {
    timer = setTimeout(() => resolve({
      value: undefined,
      error: null,
      timedOut: true,
    }), timeoutMs);
  });
  return Promise.race([operationResult, timeoutResult]).finally(() => clearTimeout(timer));
}

function delay(timeoutMs) {
  return new Promise((resolve) => setTimeout(resolve, timeoutMs));
}
