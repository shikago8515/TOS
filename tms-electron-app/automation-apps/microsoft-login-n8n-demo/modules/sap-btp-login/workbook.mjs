import { PO_DECISION_TASK_INTERACTION_MODES } from "../../shared/po-decision-task-profile.mjs";

export function normalizeSapBtpTaskWorkbookRows(rows) {
  return (Array.isArray(rows) ? rows : [])
    .map((row, index) => ({
      rowIndex: resolveSourceRowIndex(row, index),
      caseNumber: String(row?.["Case Number"] ?? "").trim(),
      taskTypeHint: String(row?.["Task Type"] ?? "").trim(),
      po: normalizePoValue(readFirstNonBlank(row, ["PO", "PO Number"])),
      decision: normalizeDecisionValue(row?.["Decision"]),
      rejectionReason: String(row?.["Rejection Reason"] ?? "").trim(),
      comment: String(row?.["Comment"] ?? "").trim(),
      feedbackPodd: String(row?.["Feedback PODD"] ?? "").trim(),
      feedbackLpd: String(row?.["Feedback LPD"] ?? "").trim(),
      drcPoddVsPosdd: String(row?.["DRCs (PODD vs POSDD)"] ?? "").trim(),
      drcLpdVsFpd: String(row?.["DRCs (LPD Vs FPD)"] ?? "").trim(),
      cost: String(row?.["Cost"] ?? "").trim(),
      originalRow: row,
    }))
    .filter((entry) => entry.caseNumber);
}

export function validateSapBtpCaseEntriesForTaskProfile(entries, taskProfile) {
  const sourceEntries = Array.isArray(entries) ? entries : [];
  if (
    taskProfile?.interactionMode ===
    PO_DECISION_TASK_INTERACTION_MODES.PROCEED_WITH_REQUEST_CONFIRMATION
  ) {
    return {
      ok: sourceEntries.length > 0,
      missingRows: [],
      error: sourceEntries.length > 0 ? "" : "Excel 中没有可执行的 Case Number。",
    };
  }

  if (isProvideFeedbackInteractionMode(taskProfile?.interactionMode)) {
    return validateProvideFeedbackEntries(sourceEntries, taskProfile);
  }

  const missingRows = sourceEntries
    .map((entry) => {
      const missingColumns = [];
      if (!entry?.po) missingColumns.push("PO");
      if (!entry?.decision) missingColumns.push("Decision");
      return {
        rowIndex: Number(entry?.rowIndex || 0),
        missingColumns,
      };
    })
    .filter((entry) => entry.missingColumns.length > 0);

  if (missingRows.length === 0) {
    return {
      ok: sourceEntries.length > 0,
      missingRows: [],
      error: sourceEntries.length > 0 ? "" : "Excel 中没有可执行的 Case Number。",
    };
  }

  const rowSummary = missingRows
    .map((entry) => `${entry.rowIndex || "未知"}（${entry.missingColumns.join("、")}）`)
    .join("，");
  return {
    ok: false,
    missingRows,
    error:
      `Task Type "${String(taskProfile?.taskType || "unknown").trim()}" 需要 Excel 同时填写 ` +
      `PO 和 Decision；缺少字段的 Excel 行：${rowSummary}。` +
      "Proceed with Request 类型仅需要 Case Number。",
  };
}

export function scoreSapBtpTaskWorksheetHeaders(headers) {
  const normalizedHeaders = new Set(
    (Array.isArray(headers) ? headers : [])
      .map(normalizeHeaderKey)
      .filter(Boolean)
  );
  if (!normalizedHeaders.has("casenumber")) return -1;

  let score = 1;
  if (normalizedHeaders.has("decision")) score += 4;
  if (normalizedHeaders.has("po") || normalizedHeaders.has("ponumber")) score += 2;
  if (normalizedHeaders.has("rejectionreason")) score += 2;
  if (normalizedHeaders.has("comment")) score += 1;
  if (normalizedHeaders.has("feedbackpodd")) score += 2;
  if (normalizedHeaders.has("feedbacklpd")) score += 2;
  if (normalizedHeaders.has("drcspoddvsposdd")) score += 2;
  if (normalizedHeaders.has("drcslpdvsfpd")) score += 2;
  if (normalizedHeaders.has("cost")) score += 1;
  return score;
}

function validateProvideFeedbackEntries(sourceEntries, taskProfile) {
  if (sourceEntries.length === 0) {
    return {
      ok: false,
      missingRows: [],
      error: "Excel 中没有可执行的 Case Number。",
    };
  }

  const invalidRows = sourceEntries.map((entry) => {
    const missingColumns = [];
    if (!entry?.decision) missingColumns.push("Decision");
    const normalizedDecision = String(entry?.decision || "").trim().toLowerCase();
    if (normalizedDecision === "reject") {
      if (!entry?.rejectionReason) missingColumns.push("Rejection Reason");
      if (!entry?.comment) missingColumns.push("Comment");
    } else if (normalizedDecision === "accept") {
      if (!entry?.feedbackPodd) missingColumns.push("Feedback PODD");
      if (!entry?.feedbackLpd) missingColumns.push("Feedback LPD");
      if (!entry?.drcPoddVsPosdd) missingColumns.push("DRCs (PODD vs POSDD)");
      if (!entry?.drcLpdVsFpd) missingColumns.push("DRCs (LPD Vs FPD)");
      if (!entry?.cost) missingColumns.push("Cost");
    }
    const unsupportedDecision = Boolean(
      normalizedDecision && !["accept", "reject"].includes(normalizedDecision)
    );
    return {
      rowIndex: Number(entry?.rowIndex || 0),
      missingColumns,
      unsupportedDecision,
    };
  }).filter((entry) => entry.missingColumns.length > 0 || entry.unsupportedDecision);

  if (invalidRows.length > 0) {
    const rowSummary = invalidRows.map((entry) => {
      const problems = [...entry.missingColumns];
      if (entry.unsupportedDecision) problems.push("Decision 仅支持 Accept 或 Reject");
      return `${entry.rowIndex || "未知"}（${problems.join("、")}）`;
    }).join("，");
    return {
      ok: false,
      missingRows: invalidRows,
      error:
        `Task Type "${String(taskProfile?.taskType || "Provide Feedback").trim()}" ` +
        "需要按 Decision 填写对应字段：Reject 填 Rejection Reason 和 Comment；" +
        "Accept 必填 Feedback PODD、Feedback LPD、两个 DRC 和 Cost，Comment 选填；" +
        `Excel 行：${rowSummary}。`,
    };
  }

  const actionPayloads = new Set(sourceEntries.map((entry) => {
    const decision = String(entry.decision || "").trim().toLowerCase();
    return JSON.stringify(decision === "accept"
      ? {
          decision,
          feedbackPodd: normalizeComparable(entry.feedbackPodd),
          feedbackLpd: normalizeComparable(entry.feedbackLpd),
          drcPoddVsPosdd: normalizeComparable(entry.drcPoddVsPosdd),
          drcLpdVsFpd: normalizeComparable(entry.drcLpdVsFpd),
          cost: normalizeComparable(entry.cost),
          comment: normalizeMultilineComparable(entry.comment),
        }
      : {
          decision,
          rejectionReason: normalizeComparable(entry.rejectionReason),
          comment: normalizeMultilineComparable(entry.comment),
        });
  }));
  if (actionPayloads.size > 1) {
    return {
      ok: false,
      missingRows: [],
      error:
        "同一个 Provide Feedback Case 只能提交一次操作；相同 Case Number 的 " +
        "Decision 及该 Decision 对应的输入字段必须一致。",
    };
  }

  return { ok: true, missingRows: [], error: "" };
}

function isProvideFeedbackInteractionMode(interactionMode) {
  return [
    PO_DECISION_TASK_INTERACTION_MODES.PROVIDE_FEEDBACK_CASE_ACTION,
    PO_DECISION_TASK_INTERACTION_MODES.PROVIDE_FEEDBACK_ACCEPT,
    PO_DECISION_TASK_INTERACTION_MODES.PROVIDE_FEEDBACK_REJECT,
  ].includes(interactionMode);
}

function normalizeComparable(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim().toLocaleLowerCase("en-US");
}

function normalizeMultilineComparable(value) {
  return String(value ?? "").replace(/\r\n/g, "\n").trim();
}

function resolveSourceRowIndex(row, index) {
  const worksheetRow = Number(row?.__rowNum__);
  return Number.isInteger(worksheetRow) && worksheetRow >= 0 ? worksheetRow + 1 : index + 2;
}

function normalizeDecisionValue(value) {
  const normalized = String(value ?? "").trim().toLowerCase();
  if (normalized === "accept") return "Accept";
  if (normalized === "reject") return "Reject";
  return String(value ?? "").trim();
}

function normalizePoValue(value) {
  const normalized = String(value ?? "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "")
    .replace(/^O/, "0");

  return /^\d+(\.0+)?$/.test(normalized)
    ? normalized.replace(/\.0+$/, "")
    : normalized;
}

function readFirstNonBlank(row, keys) {
  for (const key of keys) {
    const value = row?.[key];
    if (String(value ?? "").trim()) return value;
  }
  return "";
}

function normalizeHeaderKey(value) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
}
