const INFOR_NEXUS_ACTION_PATTERN = /(?:shipping|shipment|tc-inv|infornexus|po-auto-download|packing-list-auto-download|dispatch-automation)/i;

export function isInforNexusExclusiveRun(run) {
  return INFOR_NEXUS_ACTION_PATTERN.test(String(run?.action || ""));
}

export function findConflictingInforNexusRun(activeRuns, requestedRun) {
  if (!isInforNexusExclusiveRun(requestedRun)) return null;
  const requestedAction = normalizeInforNexusAction(requestedRun?.action);
  if (!requestedAction) return null;
  const runs = activeRuns instanceof Map
    ? Array.from(activeRuns.values())
    : Array.isArray(activeRuns)
      ? activeRuns
      : [];
  return runs.find((run) => (
    isInforNexusExclusiveRun(run)
    && normalizeInforNexusAction(run?.action) === requestedAction
  )) || null;
}

export function assertInforNexusRunCanStart(activeRuns, requestedRun) {
  const conflict = findConflictingInforNexusRun(activeRuns, requestedRun);
  if (!conflict) return;

  const action = String(conflict.action || "Infor Nexus 自动化").trim();
  const runId = String(conflict.runId || "").trim();
  const error = new Error(
    `本机自动化助手正在执行 ${action}${runId ? `（${runId}）` : ""}。`
    + "同一自动化模块已有任务在执行，请等待当前任务完成后重新执行。",
  );
  error.code = "INFOR_NEXUS_EXECUTOR_BUSY";
  error.statusCode = 409;
  error.conflictingRunId = runId;
  error.conflictingAction = action;
  throw error;
}

function normalizeInforNexusAction(value) {
  return String(value || "").trim().toLowerCase();
}
