export const PROCEED_WITH_REQUEST_UI_SHEET_NAME = "Proceed with Request";
export const PROCEED_WITH_REQUEST_UI_WORKFLOW_MODE = "proceed-with-request-ui";
export const PROCEED_WITH_REQUEST_UI_EXECUTION_MODE = "sap-ui-proceed-with-request";
export const PROCEED_WITH_REQUEST_UI_WORKFLOW_LABEL = "Proceed with Request 自动化";

export function isProceedWithRequestUiSheetName(value) {
  return normalizeSheetName(value) === normalizeSheetName(
    PROCEED_WITH_REQUEST_UI_SHEET_NAME
  );
}

export function findProceedWithRequestUiSheetName(sheetNames) {
  return (Array.isArray(sheetNames) ? sheetNames : []).find(
    isProceedWithRequestUiSheetName
  ) || "";
}

export function normalizeProceedWithRequestUiRows(rows) {
  return (Array.isArray(rows) ? rows : [])
    .map((row, index) => ({
      rowIndex: resolveSourceRowIndex(row, index),
      caseNumber: String(readCaseNumber(row) ?? "").trim(),
      taskTypeHint: PROCEED_WITH_REQUEST_UI_SHEET_NAME,
      po: "",
      decision: "",
      originalRow: row,
    }))
    .filter((entry) => entry.caseNumber);
}

export function validateProceedWithRequestUiRows(rows) {
  const entries = normalizeProceedWithRequestUiRows(rows);
  if (entries.length > 0) {
    return { ok: true, entries, error: "" };
  }

  return {
    ok: false,
    entries: [],
    error:
      `工作表“${PROCEED_WITH_REQUEST_UI_SHEET_NAME}”没有可执行的 Case Number。` +
      "此独立链路只读取 Case Number，其他列会被忽略。",
  };
}

function readCaseNumber(row) {
  if (!row || typeof row !== "object") return "";
  if (Object.hasOwn(row, "Case Number")) return row["Case Number"];

  const matchedKey = Object.keys(row).find((key) => {
    return normalizeHeaderKey(key) === "casenumber";
  });
  return matchedKey ? row[matchedKey] : "";
}

function resolveSourceRowIndex(row, index) {
  const worksheetRow = Number(row?.__rowNum__);
  return Number.isInteger(worksheetRow) && worksheetRow >= 0
    ? worksheetRow + 1
    : index + 2;
}

function normalizeSheetName(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim().toLocaleLowerCase("en-US");
}

function normalizeHeaderKey(value) {
  return String(value ?? "")
    .trim()
    .toLocaleLowerCase("en-US")
    .replace(/[\s_-]+/g, "");
}
