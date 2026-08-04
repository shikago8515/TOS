import { PO_DECISION_TASK_INTERACTION_MODES } from "../../shared/po-decision-task-profile.mjs";
import { submitProvideFeedbackReject } from "./provide-feedback-reject-page.mjs";

const DEFAULT_MAX_ATTEMPTS = 3;

export async function processProvideFeedbackRejectCase(
  page,
  openInAppRun,
  caseNumber,
  entries,
  timeoutMs,
  options = {}
) {
  const ensureOpenInAppRunActive = requireFunction(
    options.ensureOpenInAppRunActive,
    "ensureOpenInAppRunActive"
  );
  const showRunBadge = optionalAsyncFunction(options.showRunBadge);
  const showAutomationBadge = optionalAsyncFunction(options.showAutomationBadge);
  const onLog = typeof options.onLog === "function" ? options.onLog : () => {};
  const submitAction = typeof options.submitAction === "function"
    ? options.submitAction
    : submitProvideFeedbackReject;
  const maxAttempts = normalizePositiveInteger(
    options.maxAttempts,
    DEFAULT_MAX_ATTEMPTS
  );
  const sourceEntries = Array.isArray(entries) ? entries : [];
  const entry = sourceEntries[0];
  let actionResult = null;
  let lastError = null;
  let attemptCount = 0;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    attemptCount = attempt;
    const badgeMessage = attempt > 1
      ? `正在重试 Provide Feedback / Case ${caseNumber} 的 Reject（${attempt}/${maxAttempts}）`
      : `正在处理 Provide Feedback / Case ${caseNumber} 的 Reject`;
    const badgeDetails = {
      phase: attempt > 1
        ? "provide-feedback-reject-retry"
        : "provide-feedback-reject-processing",
      caseNumber,
      taskType: openInAppRun.taskType,
      interactionMode: PO_DECISION_TASK_INTERACTION_MODES.PROVIDE_FEEDBACK_REJECT,
      requestedDecision: entry?.decision,
      rejectionReason: entry?.rejectionReason,
      attempt,
      maxAttempts,
      progressCompletedCount: Number(options.completedRowCount || 0),
      progressTotalCount: Number(options.totalRowCount || sourceEntries.length),
    };
    await showRunBadge(badgeMessage, badgeDetails);
    await showAutomationBadge(openInAppRun.appPage, {
      title: "SAP BTP PO Decision 自动化",
      message: badgeMessage,
      details: badgeDetails,
    }).catch(() => {});

    try {
      openInAppRun = await ensureOpenInAppRunActive(
        page,
        openInAppRun,
        caseNumber,
        timeoutMs
      );
      actionResult = await submitAction(openInAppRun.appPage, entry, {
        caseNumber,
        timeoutMs,
        artifactsDir: options.artifactsDir,
      });
      break;
    } catch (error) {
      lastError = error;
      const submissionAttempted = error?.submissionAttempted === true;
      const retryScheduled = !submissionAttempted && attempt < maxAttempts;
      onLog("Provide Feedback Reject attempt failed.", {
        caseNumber,
        requestedDecision: entry?.decision,
        rejectionReason: entry?.rejectionReason,
        attempt,
        maxAttempts,
        submissionAttempted,
        retryScheduled,
        error: error?.message || "Provide Feedback Reject failed.",
      });
      await showRunBadge(
        retryScheduled
          ? `Case ${caseNumber} 的 Reject 本次失败，将自动重试`
          : `Case ${caseNumber} 的 Reject 未完成`,
        {
          ...badgeDetails,
          phase: retryScheduled
            ? "provide-feedback-reject-retry-scheduled"
            : "provide-feedback-reject-failed",
          submissionAttempted,
          retryScheduled,
          error: error?.message || "Provide Feedback Reject failed.",
        }
      );
      if (!retryScheduled) break;
    }
  }

  const complete = actionResult?.verified === true;
  const rowResults = sourceEntries.map((sourceEntry) => ({
    rowIndex: sourceEntry.rowIndex,
    po: sourceEntry.po,
    decision: sourceEntry.decision,
    rejectionReason: sourceEntry.rejectionReason,
    comment: sourceEntry.comment,
    taskType: openInAppRun.taskType,
    interactionMode: PO_DECISION_TASK_INTERACTION_MODES.PROVIDE_FEEDBACK_REJECT,
    targetColumn: "Case Action",
    ok: complete,
    selectionVerified: complete,
    selectedDecision: complete ? "Reject" : "",
    selectedUiValue: complete ? "Reject" : "",
    verificationMode: actionResult?.verificationMode || "",
    attemptCount,
    retryCount: Math.max(0, attemptCount - 1),
    submissionAttempted: actionResult?.submissionAttempted === true ||
      lastError?.submissionAttempted === true,
    error: complete
      ? ""
      : lastError?.message || "Provide Feedback Reject 未完成。",
  }));

  return {
    openInAppRun,
    rowResults,
    actionResult: actionResult || {
      clicked: lastError?.submissionAttempted === true,
      submitted: lastError?.submissionAttempted === true,
      verified: false,
      error: lastError?.message || "Provide Feedback Reject 未完成。",
    },
    completedCount: complete ? sourceEntries.length : 0,
    failedCount: complete ? 0 : sourceEntries.length,
    complete,
    abortReason: complete
      ? ""
      : lastError?.message || "Provide Feedback Reject 未完成。",
  };
}

export async function finalizeProvideFeedbackRejectCase(
  context,
  options = {}
) {
  const persistCheckpoint = requireFunction(
    options.persistCheckpoint,
    "persistCheckpoint"
  );
  const closeOpenInAppRun = requireFunction(
    options.closeOpenInAppRun,
    "closeOpenInAppRun"
  );
  const showRunBadge = optionalAsyncFunction(options.showRunBadge);
  const showAutomationBadge = optionalAsyncFunction(options.showAutomationBadge);
  const openInAppRun = context.openInAppRun;
  const group = context.group;
  const rowResults = Array.isArray(context.rowResults) ? context.rowResults : [];
  const taskProfile = context.taskProfile || {};
  const actionResult = context.workflowResult?.actionResult || {};
  const progress = context.progress || {};
  const preSaveReadback = {
    phase: "provide-feedback-reject-confirmed",
    caseNumber: group.caseNumber,
    complete: true,
    skipped: true,
    reason: "Provide Feedback Reject 弹窗已提交并关闭。",
    entries: rowResults.map((rowResult) => ({
      rowIndex: rowResult.rowIndex,
      po: rowResult.po,
      verified: rowResult.ok === true,
      interactionMode: taskProfile.interactionMode,
      actualUiValue: rowResult.selectedUiValue,
      rejectionReason: rowResult.rejectionReason,
      comment: rowResult.comment,
    })),
  };
  let saveResult = {
    ...actionResult,
    clicked: true,
    skipped: false,
    submitted: true,
    verified: true,
    verificationMode: actionResult.verificationMode ||
      "provide-feedback-reject-dialog-closed",
    preSaveReadbackVerified: true,
  };

  try {
    await persistCheckpoint(saveResult);
    await showRunBadge(`Case ${group.caseNumber} 已完成 Provide Feedback Reject`, {
      phase: "case-complete",
      caseNumber: group.caseNumber,
      taskType: taskProfile.taskType,
      interactionMode: taskProfile.interactionMode,
      caseCompletedCount: rowResults.length,
      caseTotalCount: rowResults.length,
      caseNumberCompletedCount: Number(progress.caseNumberCompletedCount || 0),
      caseNumberTotalCount: Number(progress.caseNumberTotalCount || 0),
      completedCount: Number(progress.completedCount || 0),
      failedCount: Number(progress.failedCount || 0),
      totalCount: Number(progress.totalCount || 0),
      progressCompletedCount: Number(progress.completedCount || 0),
      progressTotalCount: Number(progress.totalCount || 0),
    });
    await showAutomationBadge(openInAppRun.appPage, {
      title: "SAP BTP PO Decision 自动化",
      message: `Case ${group.caseNumber} 已提交 Reject，正在进入下一个 Case`,
      details: {
        phase: "case-complete",
        caseNumber: group.caseNumber,
        taskType: taskProfile.taskType,
        interactionMode: taskProfile.interactionMode,
      },
    }).catch(() => {});
    if (openInAppRun.openedIn === "popup") {
      await closeOpenInAppRun(openInAppRun);
    }
    return { ok: true, preSaveReadback, saveResult };
  } catch (error) {
    const message = error?.message ||
      `Case ${group.caseNumber} Provide Feedback Reject checkpoint failed.`;
    saveResult = {
      ...saveResult,
      clicked: true,
      submitted: true,
      verified: false,
      error: message,
    };
    return {
      ok: false,
      error: message,
      preSaveReadback,
      saveResult,
    };
  }
}

function requireFunction(value, name) {
  if (typeof value !== "function") {
    throw new Error(`Provide Feedback Reject workflow dependency is missing: ${name}`);
  }
  return value;
}

function optionalAsyncFunction(value) {
  return typeof value === "function" ? value : async () => {};
}

function normalizePositiveInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}
