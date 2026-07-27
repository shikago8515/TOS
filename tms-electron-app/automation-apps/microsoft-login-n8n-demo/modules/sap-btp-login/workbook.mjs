import { PO_DECISION_TASK_INTERACTION_MODES } from "../../shared/po-decision-task-profile.mjs";

export function normalizeSapBtpTaskWorkbookRows(rows) {
  return (Array.isArray(rows) ? rows : [])
    .map((row, index) => ({
      rowIndex: resolveSourceRowIndex(row, index),
      caseNumber: String(row?.["Case Number"] ?? "").trim(),
      po: normalizePoValue(row?.["PO"]),
      decision: normalizeDecisionValue(row?.["Decision"]),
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
