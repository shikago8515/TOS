export const PO_DECISION_VIEWPORT_BATCH_SIZE = 10;
export const PO_DECISION_VIEWPORT_MAX_ATTEMPTS = 3;

export function createPoDecisionViewportBatches(entries) {
  const source = Array.isArray(entries) ? entries : [];
  const batches = [];
  for (let index = 0; index < source.length; index += PO_DECISION_VIEWPORT_BATCH_SIZE) {
    batches.push(source.slice(index, index + PO_DECISION_VIEWPORT_BATCH_SIZE));
  }
  return batches;
}

export function resolvePoDecisionUiValue(value) {
  const normalized = String(value ?? "").trim().toLowerCase();
  if (["accept", "resolve", "resolved"].includes(normalized)) {
    return "Accept";
  }
  if (normalized === "reject") {
    return "Reject";
  }
  return String(value ?? "").trim();
}

export function createPoDecisionViewportBatchState(entries, batchIndex = 0) {
  const source = Array.isArray(entries) ? entries : [];
  return {
    batchIndex,
    batchNumber: batchIndex + 1,
    maxBatchSize: PO_DECISION_VIEWPORT_BATCH_SIZE,
    status: source.length > 0 ? "pending" : "complete",
    entries: source.map((entry, index) => ({
      key: createEntryKey(entry, index),
      rowIndex: Number(entry?.rowIndex || 0),
      po: String(entry?.po || "").trim(),
      requestedDecision: String(entry?.decision || "").trim(),
      expectedDecision: resolvePoDecisionUiValue(entry?.decision),
      selectedDecision: "",
      availableOptions: [],
      status: "pending",
      attempts: 0,
      selectionVerified: false,
      verificationMode: "",
      error: "",
    })),
  };
}

export function markPoDecisionViewportEntryProcessing(state, entry) {
  const item = findBatchEntry(state, entry);
  if (!item) {
    throw new Error(`PO Decision viewport state entry not found: ${entry?.po || "unknown"}`);
  }
  item.status = "processing";
  item.attempts += 1;
  item.error = "";
  state.status = "processing";
  return item;
}

export function recordPoDecisionViewportEntryResult(state, entry, result = {}) {
  const item = findBatchEntry(state, entry);
  if (!item) {
    throw new Error(`PO Decision viewport state entry not found: ${entry?.po || "unknown"}`);
  }

  const selectedDecision = resolvePoDecisionUiValue(result.selectedDecision);
  const expectedDecision = resolvePoDecisionUiValue(item.expectedDecision);
  const exactValueVerified = Boolean(
    result.selectionVerified &&
    selectedDecision &&
    selectedDecision === expectedDecision
  );

  item.selectedDecision = selectedDecision;
  item.availableOptions = Array.isArray(result.availableOptions)
    ? result.availableOptions.map((option) => String(option || "").trim()).filter(Boolean)
    : [];
  item.selectionVerified = exactValueVerified;
  item.verificationMode = exactValueVerified
    ? String(result.verificationMode || "decision-input-value")
    : "";
  item.status = exactValueVerified ? "verified" : "failed";
  item.error = exactValueVerified
    ? ""
    : String(result.error || `Decision did not echo ${expectedDecision || "the requested value"}.`);

  state.status = isPoDecisionViewportBatchComplete(state) ? "complete" : "incomplete";
  return item;
}

export function isPoDecisionViewportBatchComplete(state) {
  const entries = Array.isArray(state?.entries) ? state.entries : [];
  return entries.length > 0 && entries.every((entry) => {
    return entry.status === "verified" &&
      entry.selectionVerified === true &&
      resolvePoDecisionUiValue(entry.selectedDecision) ===
        resolvePoDecisionUiValue(entry.expectedDecision);
  });
}

export function listPoDecisionViewportRetryEntries(
  state,
  sourceEntries,
  maxAttempts = PO_DECISION_VIEWPORT_MAX_ATTEMPTS
) {
  const entries = Array.isArray(sourceEntries) ? sourceEntries : [];
  const normalizedMaxAttempts = Math.max(1, Number(maxAttempts) || PO_DECISION_VIEWPORT_MAX_ATTEMPTS);
  return entries.filter((entry) => {
    const item = findBatchEntry(state, entry);
    return Boolean(
      item &&
      item.selectionVerified !== true &&
      item.attempts < normalizedMaxAttempts
    );
  });
}

export function summarizePoDecisionViewportBatch(state) {
  const entries = Array.isArray(state?.entries) ? state.entries : [];
  const verifiedEntries = entries.filter((entry) => entry.selectionVerified === true);
  const failedEntries = entries.filter((entry) => entry.status === "failed");
  const pendingEntries = entries.filter((entry) => !["verified", "failed"].includes(entry.status));
  const retryableEntries = entries.filter((entry) => {
    return entry.selectionVerified !== true &&
      entry.attempts < PO_DECISION_VIEWPORT_MAX_ATTEMPTS;
  });
  const exhaustedEntries = entries.filter((entry) => {
    return entry.selectionVerified !== true &&
      entry.attempts >= PO_DECISION_VIEWPORT_MAX_ATTEMPTS;
  });
  return {
    batchIndex: Number(state?.batchIndex || 0),
    batchNumber: Number(state?.batchNumber || 1),
    maxBatchSize: PO_DECISION_VIEWPORT_BATCH_SIZE,
    totalCount: entries.length,
    verifiedCount: verifiedEntries.length,
    failedCount: failedEntries.length,
    pendingCount: pendingEntries.length,
    retryableCount: retryableEntries.length,
    exhaustedCount: exhaustedEntries.length,
    maxAttempts: PO_DECISION_VIEWPORT_MAX_ATTEMPTS,
    complete: isPoDecisionViewportBatchComplete(state),
    failedPos: failedEntries.map((entry) => entry.po),
    pendingPos: pendingEntries.map((entry) => entry.po),
    retryablePos: retryableEntries.map((entry) => entry.po),
    exhaustedPos: exhaustedEntries.map((entry) => entry.po),
  };
}

export function summarizePoDecisionViewportExpansion(preparation, sourceEntries) {
  const expectedPos = Array.from(new Set(
    (Array.isArray(sourceEntries) ? sourceEntries : [])
      .map((entry) => normalizePo(entry?.po))
      .filter(Boolean)
  ));
  const outcomes = Array.isArray(preparation?.clickOutcomes)
    ? preparation.clickOutcomes
    : [];
  const outcomesByPo = new Map(
    outcomes
      .map((outcome) => [normalizePo(outcome?.po), outcome])
      .filter(([po]) => Boolean(po))
  );
  const verifiedPos = [];
  const missingPos = [];
  const failedPos = [];

  for (const po of expectedPos) {
    const outcome = outcomesByPo.get(po);
    if (!outcome) {
      missingPos.push(po);
      continue;
    }
    if (outcome.failed || (!outcome.clicked && !outcome.alreadyExpanded)) {
      failedPos.push(po);
      continue;
    }
    verifiedPos.push(po);
  }

  const requestedCount = Number(preparation?.requestedCount || 0);
  const expandedCount = Number(preparation?.expandedCount || 0);
  const complete = Boolean(
    expectedPos.length > 0 &&
    preparation?.atomicBrowserTask === true &&
    requestedCount === expectedPos.length &&
    expandedCount === expectedPos.length &&
    verifiedPos.length === expectedPos.length &&
    missingPos.length === 0 &&
    failedPos.length === 0
  );

  return {
    expectedCount: expectedPos.length,
    requestedCount,
    expandedCount,
    clickedCount: Number(preparation?.clickedCount || 0),
    alreadyExpandedCount: Number(preparation?.alreadyExpandedCount || 0),
    verifiedCount: verifiedPos.length,
    complete,
    expectedPos,
    verifiedPos,
    missingPos,
    failedPos,
  };
}

function findBatchEntry(state, entry) {
  const entries = Array.isArray(state?.entries) ? state.entries : [];
  const rowIndex = Number(entry?.rowIndex || 0);
  const po = String(entry?.po || "").trim();
  return entries.find((item) => {
    if (rowIndex > 0 && item.rowIndex > 0) {
      return item.rowIndex === rowIndex;
    }
    return item.po === po;
  });
}

function createEntryKey(entry, fallbackIndex) {
  const rowIndex = Number(entry?.rowIndex || 0);
  const po = String(entry?.po || "").trim();
  return `${rowIndex || fallbackIndex + 1}:${po}`;
}

function normalizePo(value) {
  const normalized = String(value ?? "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "")
    .replace(/^O/, "0");
  return /^\d+(\.0+)?$/.test(normalized)
    ? normalized.replace(/\.0+$/, "")
    : normalized;
}
