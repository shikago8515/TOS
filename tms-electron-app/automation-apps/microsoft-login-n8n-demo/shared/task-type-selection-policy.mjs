export const PO_DECISION_EXCLUDED_TASK_TYPE = "Initiate Cancellation Request";

export function buildPoDecisionTaskTypeSelectionPlan(optionTexts) {
  const select = [];
  const deselect = [];
  const ignored = [];
  const seen = new Set();

  for (const rawValue of Array.isArray(optionTexts) ? optionTexts : []) {
    const value = normalizeTaskTypeText(rawValue);
    const comparable = normalizeComparableTaskType(value);
    if (!value || !comparable || seen.has(comparable)) {
      continue;
    }
    seen.add(comparable);

    if (isSelectAllTaskTypeOption(value)) {
      ignored.push(value);
    } else if (isExcludedPoDecisionTaskType(value)) {
      deselect.push(value);
    } else {
      select.push(value);
    }
  }

  return { select, deselect, ignored };
}

export function isExcludedPoDecisionTaskType(value) {
  return normalizeComparableTaskType(value) === normalizeComparableTaskType(
    PO_DECISION_EXCLUDED_TASK_TYPE
  );
}

export function isSelectAllTaskTypeOption(value) {
  const normalized = normalizeComparableTaskType(value);
  return (
    normalized === "all" ||
    normalized === "select all" ||
    normalized.startsWith("select all (") ||
    normalized.includes("全选")
  );
}

function normalizeTaskTypeText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function normalizeComparableTaskType(value) {
  return normalizeTaskTypeText(value).toLowerCase();
}
