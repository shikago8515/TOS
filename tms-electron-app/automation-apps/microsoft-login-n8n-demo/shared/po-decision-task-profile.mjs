export const HANDLE_REQUEST_TASK_TYPE = "Handle Request";

export const PO_DECISION_TASK_INTERACTION_MODES = Object.freeze({
  DECISION_CHILD_ROW: "decision-child-row",
  HANDLE_REQUEST_FEEDBACK_PARENT_ROW: "handle-request-feedback-parent-row",
});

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

  if (["accept", "resolve", "resolved"].includes(normalized)) return "Accept";
  if (normalized === "reject") return "Reject";
  return String(requestedDecision ?? "").trim();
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
