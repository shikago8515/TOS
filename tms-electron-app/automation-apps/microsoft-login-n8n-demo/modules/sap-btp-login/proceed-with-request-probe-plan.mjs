import { PROCEED_WITH_REQUEST_TASK_TYPE } from "../../shared/po-decision-task-profile.mjs";

/**
 * Decide whether the expensive Task Center API discovery is needed.
 * Excel Task Type is only a routing hint; the real Task Center row remains
 * authoritative before any child-page action is executed.
 */
export function planProceedWithRequestApiProbe(caseEntries) {
  const entries = Array.isArray(caseEntries) ? caseEntries : [];
  const unknownCaseNumbers = [];
  const proceedCaseNumbers = [];

  for (const entry of entries) {
    const caseNumber = String(entry?.caseNumber || "").trim();
    const taskTypeHint = normalizeTaskType(entry?.taskTypeHint);
    if (!taskTypeHint) {
      unknownCaseNumbers.push(caseNumber);
      continue;
    }
    if (taskTypeHint === normalizeTaskType(PROCEED_WITH_REQUEST_TASK_TYPE)) {
      proceedCaseNumbers.push(caseNumber);
    }
  }

  return {
    required: unknownCaseNumbers.length > 0 || proceedCaseNumbers.length > 0,
    reason: unknownCaseNumbers.length > 0
      ? "task-type-unknown"
      : proceedCaseNumbers.length > 0
        ? "proceed-with-request-present"
        : "all-explicitly-non-proceed",
    unknownCaseNumbers: uniqueNonBlank(unknownCaseNumbers),
    proceedCaseNumbers: uniqueNonBlank(proceedCaseNumbers),
  };
}

function normalizeTaskType(value) {
  return String(value ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function uniqueNonBlank(values) {
  return [...new Set(values.filter(Boolean))];
}
