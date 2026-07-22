export const TASK_CENTER_CASE_SEARCH_MAX_ATTEMPTS = 3;

export function normalizeTaskCenterCaseNumber(value) {
  return String(value ?? "")
    .replace(/\u00ad/g, "")
    .replace(/\s+/g, "")
    .trim()
    .toUpperCase();
}

export function taskCenterRowMatchesCaseNumber(rowText, caseNumber) {
  const expected = normalizeTaskCenterCaseNumber(caseNumber);
  if (!expected) return false;

  const normalizedText = String(rowText ?? "")
    .replace(/\u00ad/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase();
  const escaped = expected.replace(/[.*+?^$()|[\]\\{}]/g, "\\$&");
  return new RegExp(`(^|[^A-Z0-9-])${escaped}(?=$|[^A-Z0-9-])`).test(normalizedText);
}

export function evaluateTaskCenterCaseSearch(
  rowTexts,
  caseNumber,
  attempt,
  maxAttempts = TASK_CENTER_CASE_SEARCH_MAX_ATTEMPTS
) {
  const normalizedRows = Array.isArray(rowTexts)
    ? rowTexts.map((value) => String(value ?? "").trim()).filter(Boolean)
    : [];
  const normalizedAttempt = Math.max(1, Number(attempt) || 1);
  const normalizedMaxAttempts = Math.max(
    1,
    Number(maxAttempts) || TASK_CENTER_CASE_SEARCH_MAX_ATTEMPTS
  );
  const matchingRowText = normalizedRows.find((rowText) => {
    return taskCenterRowMatchesCaseNumber(rowText, caseNumber);
  }) || "";
  const pageMatchedCaseNumber = Boolean(matchingRowText);

  return {
    caseNumber: normalizeTaskCenterCaseNumber(caseNumber),
    attempt: normalizedAttempt,
    maxAttempts: normalizedMaxAttempts,
    rowCount: normalizedRows.length,
    rowTexts: normalizedRows,
    matchingRowText,
    pageMatchedCaseNumber,
    retryScheduled: !pageMatchedCaseNumber && normalizedAttempt < normalizedMaxAttempts,
  };
}
