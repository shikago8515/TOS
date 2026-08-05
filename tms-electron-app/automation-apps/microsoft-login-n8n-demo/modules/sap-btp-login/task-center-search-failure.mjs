export const TASK_CENTER_SEARCH_FAILURE_CODES = Object.freeze({
  CASE_NOT_FOUND: "TASK_CENTER_CASE_NOT_FOUND",
  TASK_TYPE_NOT_RESOLVED: "TASK_CENTER_TASK_TYPE_NOT_RESOLVED",
});

export function createTaskCenterSearchFailure(options = {}) {
  const caseNumber = String(options.caseNumber || "").trim();
  const attemptCount = Math.max(1, Number(options.attemptCount) || 1);
  const code = options.code === TASK_CENTER_SEARCH_FAILURE_CODES.TASK_TYPE_NOT_RESOLVED
    ? TASK_CENTER_SEARCH_FAILURE_CODES.TASK_TYPE_NOT_RESOLVED
    : TASK_CENTER_SEARCH_FAILURE_CODES.CASE_NOT_FOUND;
  const userMessage = code === TASK_CENTER_SEARCH_FAILURE_CODES.TASK_TYPE_NOT_RESOLVED
    ? `Task Center 已找到 Case ${caseNumber}，但连续 ${attemptCount} 次仍无法识别 Task Type，因此未进入子页面。`
    : `Task Center 连续搜索 ${attemptCount} 次仍未找到 Case ${caseNumber}；请确认任务是否分配给当前账号，或是否属于当前筛选的 Task Type。`;
  const error = new Error(userMessage);
  error.name = "TaskCenterSearchFailure";
  error.code = code;
  error.caseNumber = caseNumber;
  error.attemptCount = attemptCount;
  error.userMessage = userMessage;
  error.lastSearchError = String(options.lastSearchError || "").trim();
  error.diagnosticPath = String(options.diagnosticPath || "").trim();
  return error;
}

export function isTaskCenterSearchFailure(error) {
  return Boolean(
    error &&
      error.name === "TaskCenterSearchFailure" &&
      Object.values(TASK_CENTER_SEARCH_FAILURE_CODES).includes(error.code)
  );
}

export function buildTaskCenterSearchFailureCaseResult(group, error) {
  if (!isTaskCenterSearchFailure(error)) {
    throw new TypeError("A structured Task Center search failure is required.");
  }

  const caseNumber = String(group?.caseNumber || error.caseNumber || "").trim();
  const entries = Array.isArray(group?.entries) ? group.entries : [];
  const attemptCount = Math.max(1, Number(error.attemptCount) || 1);
  const failureReason = String(error.userMessage || error.message || "Task Center search failed.");

  return {
    caseNumber,
    searchFailed: true,
    searchAttempts: attemptCount,
    failureCode: error.code,
    failureReason,
    rowResults: entries.map((entry) => ({
      rowIndex: entry.rowIndex,
      po: entry.po,
      decision: entry.decision,
      taskType: entry.taskType || "",
      ok: false,
      selectionVerified: false,
      skipped: true,
      attemptCount,
      retryCount: Math.max(0, attemptCount - 1),
      failureCode: error.code,
      error: failureReason,
    })),
    viewportBatchResults: [],
    saveResult: {
      clicked: false,
      skipped: true,
      submitted: false,
      verified: false,
      error: failureReason,
    },
  };
}
