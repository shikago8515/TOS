import { createHash } from "node:crypto";

export const PO_DECISION_CHECKPOINT_SCHEMA_VERSION = 2;

export function groupPoDecisionEntries(caseEntries) {
  const caseGroups = [];
  const groupedEntries = new Map();
  for (const entry of Array.isArray(caseEntries) ? caseEntries : []) {
    const caseNumber = String(entry?.caseNumber || "").trim();
    if (!caseNumber) {
      continue;
    }
    if (!groupedEntries.has(caseNumber)) {
      groupedEntries.set(caseNumber, []);
      caseGroups.push({ caseNumber, entries: groupedEntries.get(caseNumber) });
    }
    groupedEntries.get(caseNumber).push(entry);
  }
  return caseGroups;
}

export function createPoDecisionBatchFingerprint(caseEntries, normalizeDecision = identity) {
  const canonicalRows = (Array.isArray(caseEntries) ? caseEntries : []).map((entry) => ({
    caseNumber: String(entry?.caseNumber || "").trim(),
    po: String(entry?.po || "").trim(),
    decision: normalizeDecision(entry?.decision),
    rejectionReason: String(entry?.rejectionReason || "").trim(),
    comment: String(entry?.comment || "").replace(/\r\n/g, "\n").trim(),
  }));
  return sha256(canonicalRows);
}

export function createPoDecisionCaseSignature(group, normalizeDecision = identity) {
  return sha256({
    caseNumber: String(group?.caseNumber || "").trim(),
    entries: (Array.isArray(group?.entries) ? group.entries : []).map((entry) => ({
      po: String(entry?.po || "").trim(),
      decision: normalizeDecision(entry?.decision),
      rejectionReason: String(entry?.rejectionReason || "").trim(),
      comment: String(entry?.comment || "").replace(/\r\n/g, "\n").trim(),
    })),
  });
}

export function createPoDecisionCheckpointState(caseEntries, normalizeDecision = identity) {
  const now = new Date().toISOString();
  return {
    schemaVersion: PO_DECISION_CHECKPOINT_SCHEMA_VERSION,
    fingerprint: createPoDecisionBatchFingerprint(caseEntries, normalizeDecision),
    inputRowCount: Array.isArray(caseEntries) ? caseEntries.length : 0,
    createdAt: now,
    updatedAt: now,
    completedCases: {},
  };
}

export function isPoDecisionCheckpointStateValid(state, fingerprint) {
  return Boolean(
    state &&
    state.schemaVersion === PO_DECISION_CHECKPOINT_SCHEMA_VERSION &&
    state.fingerprint === fingerprint &&
    state.completedCases &&
    typeof state.completedCases === "object"
  );
}

export function isPoDecisionCaseCheckpointComplete(state, group, normalizeDecision = identity) {
  const completed = state?.completedCases?.[group?.caseNumber];
  return Boolean(
    completed &&
    completed.signature === createPoDecisionCaseSignature(group, normalizeDecision)
  );
}

export function markPoDecisionCaseCheckpointComplete(
  state,
  group,
  saveVerificationMode,
  normalizeDecision = identity
) {
  state.completedCases[group.caseNumber] = {
    signature: createPoDecisionCaseSignature(group, normalizeDecision),
    completedAt: new Date().toISOString(),
    rowCount: group.entries.length,
    saveVerificationMode: String(saveVerificationMode || ""),
  };
  state.updatedAt = new Date().toISOString();
  return state.completedCases[group.caseNumber];
}

function sha256(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function identity(value) {
  return String(value ?? "").trim();
}
