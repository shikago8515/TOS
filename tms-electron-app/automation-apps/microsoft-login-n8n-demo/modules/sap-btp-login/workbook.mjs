import { PO_DECISION_TASK_INTERACTION_MODES } from "../../shared/po-decision-task-profile.mjs";

export function normalizeSapBtpTaskWorkbookRows(rows) {
  return (Array.isArray(rows) ? rows : [])
    .map((row, index) => ({
      rowIndex: resolveSourceRowIndex(row, index),
      caseNumber: String(row?.["Case Number"] ?? "").trim(),
      taskTypeHint: String(row?.["Task Type"] ?? "").trim(),
      po: normalizePoValue(readFirstNonBlank(row, ["PO", "PO Number"])),
      decision: normalizeDecisionValue(row?.["Decision"]),
      rejectionReason: String(row?.["Rejection Reason"] ?? "").trim(),
      comment: String(row?.["Comment"] ?? "").trim(),
      originalRow: row,
    }))
    .filter((entry) => entry.caseNumber);
}

export function validateSapBtpCaseEntriesForTaskProfile(entries, taskProfile) {
  const sourceEntries = Array.isArray(entries) ? entries : [];
  if (
    taskProfile?.interactionMode ===
    PO_DECISION_TASK_INTERACTION_MODES.PROCEED_WITH_REQUEST_CONFIRMATION
  ) {
    return {
      ok: sourceEntries.length > 0,
      missingRows: [],
      error: sourceEntries.length > 0 ? "" : "Excel 中没有可执行的 Case Number。",
    };
  }

  if (
    taskProfile?.interactionMode ===
    PO_DECISION_TASK_INTERACTION_MODES.PROVIDE_FEEDBACK_REJECT
  ) {
    return validateProvideFeedbackRejectEntries(sourceEntries, taskProfile);
  }

  const missingRows = sourceEntries
    .map((entry) => {
      const missingColumns = [];
      if (!entry?.po) missingColumns.push("PO");
      if (!entry?.decision) missingColumns.push("Decision");
      return {
        rowIndex: Number(entry?.rowIndex || 0),
        missingColumns,
      };
    })
    .filter((entry) => entry.missingColumns.length > 0);

  if (missingRows.length === 0) {
    return {
      ok: sourceEntries.length > 0,
      missingRows: [],
      error: sourceEntries.length > 0 ? "" : "Excel 中没有可执行的 Case Number。",
    };
  }

  const rowSummary = missingRows
    .map((entry) => `${entry.rowIndex || "未知"}（${entry.missingColumns.join("、")}）`)
    .join("，");
  return {
    ok: false,
    missingRows,
    error:
      `Task Type "${String(taskProfile?.taskType || "unknown").trim()}" 需要 Excel 同时填写 ` +
      `PO 和 Decision；缺少字段的 Excel 行：${rowSummary}。` +
      "Proceed with Request 类型仅需要 Case Number。",
  };
}

export function scoreSapBtpTaskWorksheetHeaders(headers) {
  const normalizedHeaders = new Set(
    (Array.isArray(headers) ? headers : [])
      .map(normalizeHeaderKey)
      .filter(Boolean)
  );
  if (!normalizedHeaders.has("casenumber")) return -1;

  let score = 1;
  if (normalizedHeaders.has("decision")) score += 4;
  if (normalizedHeaders.has("po") || normalizedHeaders.has("ponumber")) score += 2;
  if (normalizedHeaders.has("rejectionreason")) score += 2;
  if (normalizedHeaders.has("comment")) score += 1;
  return score;
}

function validateProvideFeedbackRejectEntries(sourceEntries, taskProfile) {
  if (sourceEntries.length === 0) {
    return {
      ok: false,
      missingRows: [],
      error: "Excel 中没有可执行的 Case Number。",
    };
  }

  const invalidRows = sourceEntries.map((entry) => {
    const missingColumns = [];
    if (!entry?.decision) missingColumns.push("Decision");
    if (!entry?.rejectionReason) missingColumns.push("Rejection Reason");
    if (!entry?.comment) missingColumns.push("Comment");
    const unsupportedDecision = entry?.decision &&
      String(entry.decision).trim().toLowerCase() !== "reject";
    return {
      rowIndex: Number(entry?.rowIndex || 0),
      missingColumns,
      unsupportedDecision,
    };
  }).filter((entry) => entry.missingColumns.length > 0 || entry.unsupportedDecision);

  if (invalidRows.length > 0) {
    const rowSummary = invalidRows.map((entry) => {
      const problems = [...entry.missingColumns];
      if (entry.unsupportedDecision) problems.push("Decision 当前仅支持 Reject");
      return `${entry.rowIndex || "未知"}（${problems.join("、")}）`;
    }).join("，");
    return {
      ok: false,
      missingRows: invalidRows,
      error:
        `Task Type "${String(taskProfile?.taskType || "Provide Feedback").trim()}" ` +
        `需要 Decision=Reject，并填写 Rejection Reason 和 Comment；Excel 行：${rowSummary}。`,
    };
  }

  const actionPayloads = new Set(sourceEntries.map((entry) => {
    return JSON.stringify({
      decision: String(entry.decision || "").trim().toLowerCase(),
      rejectionReason: String(entry.rejectionReason || "").trim().toLowerCase(),
      comment: String(entry.comment || "").replace(/\r\n/g, "\n").trim(),
    });
  }));
  if (actionPayloads.size > 1) {
    return {
      ok: false,
      missingRows: [],
      error:
        "同一个 Provide Feedback Case 只能提交一次 Reject；相同 Case Number 的 " +
        "Decision、Rejection Reason 和 Comment 必须一致。",
    };
  }

  return { ok: true, missingRows: [], error: "" };
}

function resolveSourceRowIndex(row, index) {
  const worksheetRow = Number(row?.__rowNum__);
  return Number.isInteger(worksheetRow) && worksheetRow >= 0 ? worksheetRow + 1 : index + 2;
}

function normalizeDecisionValue(value) {
  const normalized = String(value ?? "").trim().toLowerCase();
  if (normalized === "accept") return "Accept";
  if (normalized === "reject") return "Reject";
  return String(value ?? "").trim();
}

function normalizePoValue(value) {
  const normalized = String(value ?? "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "")
    .replace(/^O/, "0");

  return /^\d+(\.0+)?$/.test(normalized)
    ? normalized.replace(/\.0+$/, "")
    : normalized;
}

function readFirstNonBlank(row, keys) {
  for (const key of keys) {
    const value = row?.[key];
    if (String(value ?? "").trim()) return value;
  }
  return "";
}

function normalizeHeaderKey(value) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
}
