const TERMINAL_SUCCESS_STATUSES = new Set(["success", "completed", "skipped"]);
const RETRYABLE_FAILURE_STATUSES = new Set(["failed", "error", "interrupted"]);
const TERMINAL_BATCH_STATUSES = new Set(["success", "partial", "failed", "interrupted"]);

export function createShippingCheckpointState(options = {}) {
  const automationId = String(options.automationId || "shipping-automation").trim();
  const runId = String(options.runId || "").trim();
  const checkpointConfig = options.checkpointConfig && typeof options.checkpointConfig === "object"
    ? options.checkpointConfig
    : {};
  const batchId = String(checkpointConfig.batchId || options.batchId || "").trim();
  const attemptId = String(checkpointConfig.attemptId || options.attemptId || "").trim();
  const mode = normalizeShippingResumeMode(
    checkpointConfig.mode || options.resumeMode || "new",
  );
  const previousCheckpoint = checkpointConfig.snapshot && typeof checkpointConfig.snapshot === "object"
    ? checkpointConfig.snapshot
    : options.resumeCheckpoint && typeof options.resumeCheckpoint === "object"
      ? options.resumeCheckpoint
      : {};
  const previousItems = mode === "new" || mode === "restart"
    ? new Map()
    : indexCheckpointItems(previousCheckpoint.items);
  const poRows = Array.isArray(options.poRows) ? options.poRows : [];
  const equipmentBatches = Array.isArray(options.equipmentBatches) ? options.equipmentBatches : [];
  const items = new Map();

  for (const poRow of poRows) {
    const plannedItem = buildPoCheckpointItem(poRow);
    items.set(plannedItem.itemKey, mergePlannedCheckpointItem(plannedItem, previousItems));
  }
  for (const equipmentBatch of equipmentBatches) {
    const plannedItem = buildEquipmentCheckpointItem(equipmentBatch);
    items.set(plannedItem.itemKey, mergePlannedCheckpointItem(plannedItem, previousItems));
  }

  const enabled = Boolean(
    checkpointConfig.enabled
      && checkpointConfig.backendBaseUrl
      && batchId
      && attemptId,
  );
  const persistenceOptions = {
    automationId,
    runId,
    batchId,
    attemptId,
    mode,
    checkpointConfig,
    log: options.log,
  };

  return {
    automationId,
    attemptId,
    batchId,
    enabled,
    mode,
    async initialize(message = "Shipping 批次已规划，准备执行。") {
      const checkpoint = buildSnapshot(items, {
        automationId,
        attemptId,
        batchId,
        message,
        mode,
        runId,
        status: "running",
      });
      if (enabled) {
        await persistShippingCheckpoint(persistenceOptions, {
          status: "running",
          message,
          checkpoint,
        });
      }
      return checkpoint;
    },
    getPoRowsToRun() {
      return poRows.filter((poRow) => shouldRunCheckpointItem(items.get(buildPoItemKey(poRow)), mode));
    },
    getEquipmentBatchesToRun() {
      return equipmentBatches.filter((batch) => (
        shouldRunCheckpointItem(items.get(buildEquipmentItemKey(batch)), mode)
      ));
    },
    getPreviousPoResults() {
      return collectPreviousResults(items, "po", mode);
    },
    getPreviousEquipmentResults() {
      return collectPreviousResults(items, "equipment", mode);
    },
    getResumeSkippedCount() {
      return Array.from(items.values()).filter((item) => !shouldRunCheckpointItem(item, mode)).length;
    },
    async recordPoResult(poRow, result, message = "") {
      const itemKey = buildPoItemKey(poRow);
      return recordItem(items, itemKey, result, {
        enabled,
        message,
        persistenceOptions,
      });
    },
    async recordEquipmentResult(batch, result, message = "") {
      const itemKey = buildEquipmentItemKey(batch);
      return recordItem(items, itemKey, result, {
        enabled,
        message,
        persistenceOptions,
      });
    },
    async finalize(result, requestedStatus = "success", message = "") {
      const counts = countCheckpointItems(items);
      const status = resolveFinalCheckpointStatus(requestedStatus, counts);
      const checkpoint = buildSnapshot(items, {
        automationId,
        attemptId,
        batchId,
        message,
        mode,
        runId,
        status,
      });
      if (enabled) {
        await persistShippingCheckpoint(persistenceOptions, {
          status,
          message,
          checkpoint,
          result,
        });
      }
      return checkpoint;
    },
    snapshot(status = "running", message = "") {
      return buildSnapshot(items, {
        automationId,
        attemptId,
        batchId,
        message,
        mode,
        runId,
        status: resolveFinalCheckpointStatus(status, countCheckpointItems(items)),
      });
    },
  };
}

export async function persistShippingResultArtifacts(options = {}, input = {}) {
  const checkpointConfig = options.checkpointConfig && typeof options.checkpointConfig === "object"
    ? options.checkpointConfig
    : {};
  const automationId = String(options.automationId || "shipping-automation").trim();
  const batchId = String(checkpointConfig.batchId || options.batchId || "").trim();
  const attemptId = String(checkpointConfig.attemptId || options.attemptId || "").trim();
  if (!checkpointConfig.enabled || !checkpointConfig.backendBaseUrl || !batchId || !attemptId) {
    return null;
  }
  return persistShippingCheckpoint({
    automationId,
    runId: String(options.runId || "").trim(),
    batchId,
    attemptId,
    mode: normalizeShippingResumeMode(checkpointConfig.mode || options.resumeMode || "new"),
    checkpointConfig,
    log: options.log,
  }, {
    status: String(input.status || "failed").trim(),
    message: String(input.message || "").trim(),
    checkpoint: input.checkpoint && typeof input.checkpoint === "object" ? input.checkpoint : {},
    result: input.result && typeof input.result === "object" ? input.result : null,
    files: Array.isArray(input.files) ? input.files : [],
  });
}

export function buildPoItemKey(poRow) {
  const rowIndex = Number(poRow?.rowIndex || 0);
  const poNo = String(poRow?.poNo || "").trim();
  return `po:${rowIndex}:${poNo}`;
}

export function buildEquipmentItemKey(batch) {
  return `equipment:${String(batch?.changeEquipmentId || "").trim()}`;
}

export function normalizeShippingResumeMode(value) {
  const mode = String(value || "").trim().toLowerCase();
  return ["new", "continue", "retry-failed", "restart"].includes(mode) ? mode : "continue";
}

export function shouldRunCheckpointItem(item, mode) {
  const normalizedMode = normalizeShippingResumeMode(mode);
  if (normalizedMode === "new" || normalizedMode === "restart") return true;
  const status = String(item?.status || "pending").trim().toLowerCase();
  if (normalizedMode === "retry-failed") return RETRYABLE_FAILURE_STATUSES.has(status);
  return !TERMINAL_SUCCESS_STATUSES.has(status);
}

async function recordItem(items, itemKey, result, options) {
  const existing = items.get(itemKey);
  if (!existing) {
    throw new Error(`Shipping checkpoint item is not planned: ${itemKey}`);
  }
  const normalizedResult = result && typeof result === "object" ? result : {};
  const status = normalizedResult.ok
    ? "success"
    : normalizedResult.skipped || normalizedResult.outcome === "business-data-empty"
      ? "skipped"
      : "failed";
  const updatedItem = {
    ...existing,
    status,
    message: String(
      options.message
      || normalizedResult.error
      || normalizedResult.message
      || "",
    ).trim(),
    result: normalizedResult,
    updatedAt: new Date().toISOString(),
  };
  items.set(itemKey, updatedItem);
  const counts = countCheckpointItems(items);
  const checkpoint = {
    totalCount: counts.total,
    completedCount: counts.completed,
    failedCount: counts.failed,
    pendingCount: counts.pending,
  };
  if (options.enabled) {
    try {
      await persistShippingCheckpoint(options.persistenceOptions, {
        status: "running",
        message: updatedItem.message,
        checkpoint,
        itemResult: updatedItem,
      });
    } catch (error) {
      if (error && typeof error === "object") {
        error.shippingCheckpointPersistenceFailed = true;
      }
      throw error;
    }
  }
  return updatedItem;
}

function buildPoCheckpointItem(poRow) {
  const poNo = String(poRow?.poNo || "").trim();
  return {
    itemKey: buildPoItemKey(poRow),
    kind: "po",
    label: `PO ${poNo}`,
    no: poNo,
    poNo,
    rowIndex: Number(poRow?.rowIndex || 0),
    changeEquipmentId: String(poRow?.changeEquipmentId || "").trim(),
    status: "pending",
    message: "",
  };
}

function buildEquipmentCheckpointItem(batch) {
  const changeEquipmentId = String(batch?.changeEquipmentId || "").trim();
  const poNos = Array.isArray(batch?.poNos)
    ? batch.poNos.map((value) => String(value || "").trim()).filter(Boolean)
    : [];
  return {
    itemKey: buildEquipmentItemKey(batch),
    kind: "equipment",
    label: `设备 ${changeEquipmentId}`,
    no: changeEquipmentId,
    changeEquipmentId,
    poNos,
    status: "pending",
    message: "",
  };
}

function mergePlannedCheckpointItem(plannedItem, previousItems) {
  const previousItem = previousItems.get(plannedItem.itemKey);
  if (!previousItem) return plannedItem;
  return {
    ...plannedItem,
    ...previousItem,
    itemKey: plannedItem.itemKey,
    kind: plannedItem.kind,
    label: plannedItem.label,
  };
}

function indexCheckpointItems(rawItems) {
  const indexed = new Map();
  for (const item of Array.isArray(rawItems) ? rawItems : []) {
    if (!item || typeof item !== "object") continue;
    const key = String(item.itemKey || item.key || "").trim();
    if (key) indexed.set(key, item);
  }
  return indexed;
}

function collectPreviousResults(items, kind, mode) {
  return Array.from(items.values())
    .filter((item) => item.kind === kind && !shouldRunCheckpointItem(item, mode))
    .filter((item) => TERMINAL_SUCCESS_STATUSES.has(String(item.status || "").toLowerCase()))
    .map((item) => item.result)
    .filter((result) => result && typeof result === "object");
}

function buildSnapshot(items, input) {
  const counts = countCheckpointItems(items);
  return {
    automationId: input.automationId,
    batchId: input.batchId,
    attemptId: input.attemptId,
    runId: input.runId,
    mode: input.mode,
    status: input.status,
    message: input.message,
    totalCount: counts.total,
    completedCount: counts.completed,
    failedCount: counts.failed,
    pendingCount: counts.pending,
    items: Array.from(items.values()),
    updatedAt: new Date().toISOString(),
  };
}

function countCheckpointItems(items) {
  const values = Array.from(items.values());
  const completed = values.filter((item) => (
    TERMINAL_SUCCESS_STATUSES.has(String(item.status || "").toLowerCase())
  )).length;
  const failed = values.filter((item) => (
    RETRYABLE_FAILURE_STATUSES.has(String(item.status || "").toLowerCase())
  )).length;
  return {
    total: values.length,
    completed,
    failed,
    pending: Math.max(0, values.length - completed - failed),
  };
}

function resolveFinalCheckpointStatus(requestedStatus, counts) {
  const raw = String(requestedStatus || "").trim().toLowerCase();
  if (raw === "interrupted") return "interrupted";
  if (counts.total > 0 && counts.completed >= counts.total && counts.failed <= 0) return "success";
  if (raw === "failed") return counts.completed > 0 ? "partial" : "failed";
  if (counts.completed > 0) return "partial";
  if (TERMINAL_BATCH_STATUSES.has(raw)) return raw;
  return "running";
}

async function persistShippingCheckpoint(options, input) {
  const backendBaseUrl = normalizeBackendBaseUrl(options.checkpointConfig.backendBaseUrl);
  const url = resolveCheckpointUrl(
    backendBaseUrl,
    options.checkpointConfig,
    options.automationId,
    options.batchId,
  );
  const body = {
    runId: options.runId,
    attemptId: options.attemptId,
    mode: options.mode,
    status: input.status,
    message: input.message || "",
    checkpoint: input.checkpoint || {},
    itemResult: input.itemResult || null,
    result: input.result || null,
    files: Array.isArray(input.files) ? input.files : [],
  };
  const responsePayload = await postCheckpointWithRetry(url, body, options.checkpointConfig);
  verifyCheckpointAcknowledgement(responsePayload, input.checkpoint, options.batchId);
  options.log?.("Shipping checkpoint persisted.", {
    automationId: options.automationId,
    batchId: options.batchId,
    attemptId: options.attemptId,
    status: input.status,
    itemKey: input.itemResult?.itemKey || "",
  });
  return responsePayload;
}

function normalizeBackendBaseUrl(value) {
  const normalized = String(value || "").trim().replace(/\/+$/, "");
  let parsed;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new Error("Shipping checkpoint 后端地址必须是绝对 HTTP(S) URL。");
  }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error("Shipping checkpoint 后端地址必须是绝对 HTTP(S) URL。");
  }
  return normalized;
}

function resolveCheckpointUrl(backendBaseUrl, checkpointConfig, automationId, batchId) {
  const checkpointPath = String(checkpointConfig.checkpointPath || "").trim();
  if (!checkpointPath) {
    return `${backendBaseUrl}/api/automation/${encodeURIComponent(automationId)}/batches/${encodeURIComponent(batchId)}/checkpoint`;
  }
  if (
    !checkpointPath.startsWith("/api/automation-executor/")
    || !checkpointPath.endsWith("/checkpoint")
    || checkpointPath.includes("?")
    || checkpointPath.includes("#")
    || checkpointPath.includes("\\")
  ) {
    throw new Error("Shipping checkpoint 执行器路径不受信任。");
  }
  return `${backendBaseUrl}${checkpointPath}`;
}

async function postCheckpointWithRetry(url, body, checkpointConfig) {
  const request = checkpointConfig.fetch || globalThis.fetch;
  if (typeof request !== "function") {
    throw new Error("Shipping checkpoint fetch implementation is unavailable.");
  }
  const maxAttempts = Math.max(1, Number(checkpointConfig.maxAttempts || 3));
  const timeoutMs = Math.max(1000, Number(checkpointConfig.requestTimeoutMs || 15000));
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timeout = setTimeout(() => controller?.abort(), timeoutMs);
    try {
      const headers = { "Content-Type": "application/json" };
      const checkpointToken = String(checkpointConfig.checkpointToken || "").trim();
      if (checkpointToken) {
        headers["X-TOS-Automation-Checkpoint-Token"] = checkpointToken;
      }
      const response = await request(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: controller?.signal,
      });
      const raw = await response.text();
      if (!response.ok) {
        throw new Error(`Shipping checkpoint HTTP ${response.status}: ${raw.slice(0, 300)}`);
      }
      const payload = raw ? JSON.parse(raw) : null;
      if (!payload?.ok) {
        throw new Error("Shipping checkpoint backend rejected the persistence request.");
      }
      return payload;
    } catch (error) {
      lastError = error;
      if (attempt >= maxAttempts) break;
      const delayMs = Math.max(50, Number(checkpointConfig.retryDelayMs || 300)) * attempt;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    } finally {
      clearTimeout(timeout);
    }
  }
  throw lastError || new Error("Shipping checkpoint persistence failed.");
}

function verifyCheckpointAcknowledgement(payload, checkpoint, expectedBatchId) {
  const batch = payload?.batch;
  if (!batch || String(batch.batchId || "") !== String(expectedBatchId || "")) {
    throw new Error("Shipping checkpoint acknowledgement omitted the batch record.");
  }
  for (const key of ["totalCount", "completedCount", "failedCount", "pendingCount"]) {
    if (checkpoint?.[key] === undefined) continue;
    const actual = Number(batch[key] ?? batch.checkpoint?.[key] ?? 0);
    const expected = Number(checkpoint[key] || 0);
    if (actual !== expected) {
      throw new Error(`Shipping checkpoint acknowledgement ${key} mismatch: expected ${expected}, received ${actual}`);
    }
  }
}
