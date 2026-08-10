const FEEDBACK_TYPE_LABELS = Object.freeze({
  "validation-error": "校验错误",
  "page-error": "页面错误",
  warning: "警告",
  "runtime-error": "运行错误",
});

const DESCRIPTION_VARIABLE_PATTERNS = Object.freeze([
  [/\b\d{4}[-/]\d{1,2}[-/]\d{1,2}\b/g, "<DATE>"],
  [/\b\d{1,2}[-/]\d{1,2}[-/]\d{2,4}\b/g, "<DATE>"],
  [/(\bPO(?:\s*#\s*|\s+))[A-Z0-9_-]+/gi, "$1<PO>"],
  [/(\bLine\s*(?:Number|No\.?|#)?\s*)\d+/gi, "$1<LINE>"],
  [/(\b(?:Invoice|Shipment|Manifest|Equipment)\s*(?:Number|No\.?|#|ID)?\s*)[A-Z0-9_-]+/gi, "$1<ID>"],
]);

export async function readInforNexusDocumentFeedback(page) {
  const extracted = await page.evaluate(() => {
    const normalize = (value) => String(value || "").replace(/\s+/g, " ").trim();
    const unique = (values) => [...new Set(values.map(normalize).filter(Boolean))];
    const isVisible = (element) => {
      if (!element) return false;
      const style = window.getComputedStyle(element);
      if (style.display === "none" || style.visibility === "hidden") return false;
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    const validationErrors = [];
    for (const table of document.querySelectorAll("table.reviewtablebordercolor")) {
      if (!/validation\s+errors?/i.test(normalize(table.innerText))) continue;
      for (const row of table.querySelectorAll("tr")) {
        const cells = Array.from(row.children)
          .filter((cell) => /^(TD|TH)$/i.test(cell.tagName))
          .map((cell) => normalize(cell.innerText));
        if (cells.length < 2 || /validation\s+errors?/i.test(cells.join(" "))) continue;
        const message = normalize(cells.slice(1).join(" "));
        if (message) validationErrors.push(message);
      }
    }

    const warningHeadingPattern = /please\s+review\s+the\s+following\s+warning\(s\)\s+on\s+this\s+document/i;
    const warningTables = Array.from(document.querySelectorAll("table")).filter((table) => {
      if (!warningHeadingPattern.test(normalize(table.innerText))) return false;
      return !Array.from(table.querySelectorAll("table")).some(
        (child) => warningHeadingPattern.test(normalize(child.innerText)),
      );
    });
    const warnings = [];
    for (const table of warningTables) {
      for (const row of table.querySelectorAll("tr")) {
        const cells = Array.from(row.children)
          .filter((cell) => /^(TD|TH)$/i.test(cell.tagName))
          .map((cell) => normalize(cell.innerText));
        const message = normalize(cells.join(" "));
        if (!message || warningHeadingPattern.test(message)) continue;
        warnings.push(message.replace(/^\d+\s*:\s*/, ""));
      }
    }

    const pageErrors = [];
    const errorSelector = [
      '[role="alert"]',
      ".errorMessage",
      ".errormessage",
      ".error-message",
      ".message-error",
      ".alert-danger",
      ".x-window",
      ".x-message-box",
    ].join(",");
    for (const element of document.querySelectorAll(errorSelector)) {
      if (!isVisible(element)) continue;
      if (element.closest("table.reviewtablebordercolor")) continue;
      const message = normalize(element.innerText || element.textContent);
      if (!message || message.length > 2000) continue;
      if (!/(error|failed|invalid|unable|attention\s+required|not\s+committed)/i.test(message)) continue;
      pageErrors.push(message);
    }

    return {
      validationErrors: unique(validationErrors),
      warnings: unique(warnings),
      pageErrors: unique(pageErrors),
    };
  });

  return buildInforNexusDocumentFeedback(extracted);
}

export function buildInforNexusDocumentFeedback(value = {}) {
  const validationErrors = uniqueFeedbackMessages(value.validationErrors);
  const validationGroups = groupInforNexusValidationDescriptions(validationErrors);
  const warnings = uniqueFeedbackMessages(value.warnings);
  const pageErrors = uniqueFeedbackMessages(value.pageErrors);
  const type = validationErrors.length > 0
    ? "validation-error"
    : pageErrors.length > 0
      ? "page-error"
      : warnings.length > 0
        ? "warning"
        : "";

  return {
    type,
    typeLabel: formatInforNexusFeedbackType(type),
    hasBlockingError: validationErrors.length > 0 || pageErrors.length > 0,
    validationErrors,
    validationGroups,
    warnings,
    pageErrors,
    message: formatInforNexusDocumentFeedback({ validationErrors, validationGroups, warnings, pageErrors }),
  };
}

export function formatInforNexusDocumentFeedback(value = {}) {
  const lines = [];
  const validationGroups = Array.isArray(value.validationGroups)
    ? value.validationGroups
    : groupInforNexusValidationDescriptions(value.validationErrors);
  validationGroups.forEach((group, index) => {
    const countText = group.count > 1 ? `（同类 ${group.count} 行）` : "";
    lines.push(`校验错误 ${index + 1}: ${group.representative}${countText}`);
  });
  uniqueFeedbackMessages(value.pageErrors).forEach((message, index) => {
    lines.push(`页面错误 ${index + 1}: ${message}`);
  });
  uniqueFeedbackMessages(value.warnings).forEach((message, index) => {
    lines.push(`警告 ${index + 1}: ${message}`);
  });
  return lines.join("\n");
}

export function normalizeInforNexusValidationDescriptionSignature(value) {
  let normalized = String(value || "").replace(/\s+/g, " ").trim();
  for (const [pattern, replacement] of DESCRIPTION_VARIABLE_PATTERNS) {
    normalized = normalized.replace(pattern, replacement);
  }
  return normalized
    .replace(/\s+/g, " ")
    .replace(/\s+([,.;:])/g, "$1")
    .trim()
    .toLowerCase();
}

export function groupInforNexusValidationDescriptions(values) {
  const groupsBySignature = new Map();
  for (const message of uniqueFeedbackMessages(values)) {
    const signature = normalizeInforNexusValidationDescriptionSignature(message);
    if (!signature) continue;
    const existing = groupsBySignature.get(signature);
    if (existing) {
      existing.messages.push(message);
      existing.count += 1;
      continue;
    }
    groupsBySignature.set(signature, {
      signature,
      representative: message,
      count: 1,
      messages: [message],
    });
  }
  return [...groupsBySignature.values()];
}

export function formatInforNexusFeedbackType(type) {
  return FEEDBACK_TYPE_LABELS[String(type || "").trim()] || "";
}

function uniqueFeedbackMessages(values) {
  return [...new Set((Array.isArray(values) ? values : [])
    .map((value) => String(value || "").replace(/\s+/g, " ").trim())
    .filter(Boolean))];
}
