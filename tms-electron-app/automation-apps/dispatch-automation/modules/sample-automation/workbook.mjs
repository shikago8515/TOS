const REQUIRED_FIELDS = Object.freeze([
  Object.freeze({ key: "changeEquipmentId", column: "change equipment ID" }),
  Object.freeze({ key: "poNo", column: "PO NUMBER" }),
  Object.freeze({ key: "issueDate", column: "PODD DATE" }),
  Object.freeze({ key: "invoiceNumber", column: "inv number" }),
]);
const BUSINESS_FIELD_KEYS = Object.freeze([
  ...REQUIRED_FIELDS.map((field) => field.key),
  "cartons",
]);

export function validateSampleAutomationWorkbookRows(rows) {
  const businessRows = (Array.isArray(rows) ? rows : []).filter((row) => BUSINESS_FIELD_KEYS.some(
    (key) => String(row?.[key] ?? "").trim(),
  ));
  const errors = [];

  for (const row of businessRows) {
    for (const field of REQUIRED_FIELDS) {
      const value = String(row?.[field.key] ?? "").trim();
      if (!value) errors.push(createError(row, field.column, value, "不能为空"));
    }

    const cartons = String(row?.cartons ?? "").trim();
    if (cartons && !isPositiveInteger(cartons)) {
      errors.push(createError(row, "cartons", cartons, "必须是大于 0 的整数"));
    }

    const issueDate = String(row?.issueDate ?? "").trim();
    if (issueDate && !parseBusinessDate(issueDate)) {
      errors.push(createError(row, "PODD DATE", issueDate, "不是有效日期"));
    }
  }

  return {
    ok: errors.length === 0,
    automationId: "dispatch-automation",
    automationLabel: "样品自动化",
    rowCount: businessRows.length,
    errorCount: errors.length,
    requiredFields: REQUIRED_FIELDS.map((field) => field.column),
    errors,
  };
}

export function assertValidSampleAutomationWorkbookRows(rows) {
  const validation = validateSampleAutomationWorkbookRows(rows);
  if (validation.ok) return validation;

  const visibleErrors = validation.errors.slice(0, 8).map((item) => {
    const valueText = item.value ? `当前值“${truncateValue(item.value)}”${item.reason}` : item.reason;
    return `第 ${item.rowIndex || "?"} 行“${item.column}”${valueText}`;
  });
  const remainingCount = Math.max(0, validation.errorCount - visibleErrors.length);
  const remainingText = remainingCount > 0 ? `；另有 ${remainingCount} 处错误` : "";
  const error = new Error(
    `样品自动化 Excel 前置校验未通过：${visibleErrors.join("；")}${remainingText}。`
    + "请补齐 change equipment ID、PO NUMBER、PODD DATE、inv number；cartons 如填写必须是大于 0 的整数。任务尚未启动，Infor Nexus 未执行。",
  );
  error.statusCode = 400;
  error.code = "SAMPLE_AUTOMATION_WORKBOOK_VALIDATION_FAILED";
  error.validation = validation;
  throw error;
}

function createError(row, column, value, reason) {
  return {
    rowIndex: Number(row?.rowIndex || 0),
    column,
    value: String(value ?? "").trim(),
    reason,
  };
}

function isPositiveInteger(value) {
  const normalized = String(value || "").replace(/,/g, "").trim();
  return /^\d+$/.test(normalized) && Number(normalized) > 0;
}

function parseBusinessDate(value) {
  const raw = String(value ?? "").trim()
    .replace(/年/g, "/")
    .replace(/月/g, "/")
    .replace(/日/g, "");
  if (!raw || /^\d+(?:\.\d+)?$/.test(raw)) return null;
  const yearFirst = raw.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (yearFirst) return buildDate(Number(yearFirst[1]), Number(yearFirst[2]), Number(yearFirst[3]));
  const monthFirst = raw.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/);
  if (!monthFirst) return null;
  const rawYear = Number(monthFirst[3]);
  const year = rawYear < 100 ? 2000 + rawYear : rawYear;
  return buildDate(year, Number(monthFirst[1]), Number(monthFirst[2]));
}

function buildDate(year, month, day) {
  if (year < 2000 || year > 2100) return null;
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() + 1 !== month || date.getDate() !== day) return null;
  return date;
}

function truncateValue(value) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  return text.length > 40 ? `${text.slice(0, 37)}...` : text;
}
