export const HANDLE_REQUEST_TASK_TYPE = "Handle Request";
export const PROVIDE_FEEDBACK_TASK_TYPE = "Provide Feedback";
export const PROCEED_WITH_REQUEST_TASK_TYPE = "Proceed with Request";

export const PO_DECISION_TASK_INTERACTION_MODES = Object.freeze({
  DECISION_CHILD_ROW: "decision-child-row",
  HANDLE_REQUEST_FEEDBACK_PARENT_ROW: "handle-request-feedback-parent-row",
  PROVIDE_FEEDBACK_CASE_ACTION: "provide-feedback-case-action",
  PROVIDE_FEEDBACK_ACCEPT: "provide-feedback-accept",
  PROVIDE_FEEDBACK_REJECT: "provide-feedback-reject",
  PROCEED_WITH_REQUEST_CONFIRMATION: "proceed-with-request-confirmation",
});

const PROCEED_WITH_REQUEST_ACTION_STEPS = Object.freeze([
  Object.freeze({
    id: "open-confirmation",
    text: "Proceed With Request",
    progressMessage: "正在点击 Proceed With Request",
    waitTimeoutMs: 60000,
    selectors: Object.freeze([
      '[id="__button16-content"]',
      '[id="__button16-inner"]',
      '[id="__button16"]',
      "span.sapMBtnContent:has(> bdi)",
      "span.sapMBtnInner:has(bdi)",
      "button:has(bdi)",
      "[role='button']:has(bdi)",
    ]),
  }),
  Object.freeze({
    id: "confirm-request",
    text: "Proceed with Request",
    progressMessage: "正在确认 Proceed with Request",
    waitTimeoutMs: 60000,
    selectors: Object.freeze([
      '[id="__component1---ObjectPage--dialogButtonSubmit-content"]',
      '[id="__component1---ObjectPage--dialogButtonSubmit-inner"]',
      '[id="__component1---ObjectPage--dialogButtonSubmit"]',
      '[id$="--dialogButtonSubmit-content"]',
      '[id$="--dialogButtonSubmit-inner"]',
      '[id$="--dialogButtonSubmit"]',
      ".sapMDialog span.sapMBtnContent:has(> bdi)",
      ".sapMDialog span.sapMBtnInner:has(bdi)",
      ".sapMDialog button:has(bdi)",
      ".sapMDialog [role='button']:has(bdi)",
    ]),
  }),
  Object.freeze({
    id: "acknowledge-completion",
    text: "OK",
    progressMessage: "请求正在提交，等待完成提示",
    waitTimeoutMs: 120000,
    selectors: Object.freeze([
      '[id="__mbox-btn-0-content"]',
      '[id="__mbox-btn-0-inner"]',
      '[id="__mbox-btn-0"]',
      '[id^="__mbox-btn-"][id$="-content"]',
      '[id^="__mbox-btn-"][id$="-inner"]',
      ".sapMDialog span.sapMBtnContent:has(> bdi)",
      ".sapMDialog span.sapMBtnInner:has(bdi)",
      ".sapMDialog button:has(bdi)",
      ".sapMDialog [role='button']:has(bdi)",
    ]),
  }),
]);

export function normalizeTaskCenterTaskType(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

export function extractTaskCenterTaskType(
  rowText,
  caseNumber,
  knownTaskTypes = []
) {
  const text = normalizeTaskCenterTaskType(rowText);
  const expectedCase = normalizeCaseNumber(caseNumber);
  if (!text || !expectedCase || !rowContainsExactCase(text, expectedCase)) {
    return "";
  }

  const candidates = Array.from(new Set(
    (Array.isArray(knownTaskTypes) ? knownTaskTypes : [])
      .map(normalizeTaskCenterTaskType)
      .filter(Boolean)
  )).sort((left, right) => right.length - left.length);
  const lowerText = text.toLowerCase();
  const knownMatch = candidates.find((candidate) => {
    const escaped = escapeRegExp(candidate.toLowerCase());
    return new RegExp(`(^|[^a-z0-9])${escaped}(?=$|[^a-z0-9])`, "i").test(lowerText);
  });
  if (knownMatch) return knownMatch;

  const escapedCase = escapeRegExp(expectedCase);
  const suffixMatch = text.match(
    new RegExp(`${escapedCase}\\s*(?:-|–|—|:)\\s*(.+)$`, "i")
  );
  return normalizeTaskCenterTaskType(suffixMatch?.[1] || "")
    .replace(/\s+(?:Release|Open in App|在应用中打开)\s*$/i, "")
    .trim();
}

export function resolvePoDecisionTaskProfile(taskType) {
  const normalizedTaskType = normalizeTaskCenterTaskType(taskType);
  const isHandleRequest = normalizedTaskType.toLowerCase() ===
    HANDLE_REQUEST_TASK_TYPE.toLowerCase();
  const isProvideFeedback = normalizedTaskType.toLowerCase() ===
    PROVIDE_FEEDBACK_TASK_TYPE.toLowerCase();
  const isProceedWithRequest = normalizedTaskType.toLowerCase() ===
    PROCEED_WITH_REQUEST_TASK_TYPE.toLowerCase();

  if (isHandleRequest) {
    return {
      taskType: HANDLE_REQUEST_TASK_TYPE,
      interactionMode:
        PO_DECISION_TASK_INTERACTION_MODES.HANDLE_REQUEST_FEEDBACK_PARENT_ROW,
      columnRole: "Feedback",
      columnIdHint: "feedback_ID",
      rowLevel: "1",
      requiresParentExpansion: false,
      availableOptions: ["Reject", "Resolved"],
    };
  }

  if (isProvideFeedback) {
    return {
      taskType: PROVIDE_FEEDBACK_TASK_TYPE,
      interactionMode:
        PO_DECISION_TASK_INTERACTION_MODES.PROVIDE_FEEDBACK_CASE_ACTION,
      columnRole: "Case Action",
      columnIdHint: "actionDialog",
      rowLevel: "",
      requiresParentExpansion: false,
      availableOptions: ["Accept", "Reject"],
      requestedValueAliases: {
        accept: "Accept",
        reject: "Reject",
      },
      requiredInputColumnsByDecision: {
        Accept: [
          "Decision",
          "Feedback PODD",
          "Feedback LPD",
          "DRCs (PODD vs POSDD)",
          "DRCs (LPD Vs FPD)",
          "Cost",
        ],
        Reject: ["Decision", "Rejection Reason", "Comment"],
      },
    };
  }

  if (isProceedWithRequest) {
    return {
      taskType: PROCEED_WITH_REQUEST_TASK_TYPE,
      interactionMode:
        PO_DECISION_TASK_INTERACTION_MODES.PROCEED_WITH_REQUEST_CONFIRMATION,
      columnRole: "Case Action",
      columnIdHint: "dialogButtonSubmit",
      rowLevel: "",
      requiresParentExpansion: false,
      availableOptions: ["Proceed With Request", "Proceed with Request", "OK"],
      actionSteps: PROCEED_WITH_REQUEST_ACTION_STEPS,
    };
  }

  return {
    taskType: normalizedTaskType,
    interactionMode: PO_DECISION_TASK_INTERACTION_MODES.DECISION_CHILD_ROW,
    columnRole: "Decision",
    columnIdHint: "decision_ID",
    rowLevel: "2",
    requiresParentExpansion: true,
    availableOptions: ["Accept", "Reject"],
  };
}

export function resolvePoDecisionTaskUiValue(taskType, requestedDecision) {
  const profile = resolvePoDecisionTaskProfile(taskType);
  const normalized = String(requestedDecision ?? "").trim().toLowerCase();
  if (
    profile.interactionMode ===
    PO_DECISION_TASK_INTERACTION_MODES.HANDLE_REQUEST_FEEDBACK_PARENT_ROW
  ) {
    if (["accept", "resolve", "resolved"].includes(normalized)) return "Resolved";
    if (normalized === "reject") return "Reject";
    return String(requestedDecision ?? "").trim();
  }

  if (
    profile.interactionMode ===
    PO_DECISION_TASK_INTERACTION_MODES.PROVIDE_FEEDBACK_CASE_ACTION
  ) {
    if (normalized === "accept") return "Accept";
    if (normalized === "reject") return "Reject";
    return String(requestedDecision ?? "").trim();
  }

  if (["accept", "resolve", "resolved"].includes(normalized)) return "Accept";
  if (normalized === "reject") return "Reject";
  return String(requestedDecision ?? "").trim();
}

export function resolvePoDecisionTaskActionProfile(taskProfile, requestedDecision) {
  if (
    taskProfile?.interactionMode !==
    PO_DECISION_TASK_INTERACTION_MODES.PROVIDE_FEEDBACK_CASE_ACTION
  ) {
    return taskProfile;
  }

  const normalizedDecision = String(requestedDecision ?? "").trim().toLowerCase();
  if (normalizedDecision === "accept") {
    return {
      ...taskProfile,
      interactionMode: PO_DECISION_TASK_INTERACTION_MODES.PROVIDE_FEEDBACK_ACCEPT,
      availableOptions: ["Accept"],
    };
  }
  if (normalizedDecision === "reject") {
    return {
      ...taskProfile,
      interactionMode: PO_DECISION_TASK_INTERACTION_MODES.PROVIDE_FEEDBACK_REJECT,
      availableOptions: ["Reject"],
    };
  }
  return taskProfile;
}

function normalizeCaseNumber(value) {
  return String(value ?? "")
    .replace(/\u00ad/g, "")
    .replace(/\s+/g, "")
    .trim()
    .toUpperCase();
}

function rowContainsExactCase(rowText, expectedCase) {
  const normalizedText = String(rowText ?? "")
    .replace(/\u00ad/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase();
  const escaped = escapeRegExp(expectedCase);
  return new RegExp(`(^|[^A-Z0-9-])${escaped}(?=$|[^A-Z0-9-])`).test(normalizedText);
}

function escapeRegExp(value) {
  return String(value ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
