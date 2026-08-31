const MIN_BUSINESS_YEAR = 2000;
const MAX_BUSINESS_YEAR = 2100;
const DEFAULT_AUTOMATION_ID = "shipping-automation";
const XINLONGTAI_AUTOMATION_ID = "xinlongtai-shipping-automation";
const PROFILE_LABELS = Object.freeze({
  "dispatch-automation": "样品自动化",
  "shipping-automation": "VENT",
  "xinlongtai-shipping-automation": "YUEN TAI+XO",
});

const REQUIRED_FIELD_RULES = Object.freeze([
  Object.freeze({ key: "changeEquipmentId", column: "change equipment ID" }),
  Object.freeze({ key: "poNo", column: "PO NUMBER" }),
  Object.freeze({ key: "issueDate", column: "PODD DATE" }),
  Object.freeze({ key: "invoiceNumber", column: "inv number" }),
]);
const BUSINESS_FIELD_KEYS = Object.freeze([
  ...REQUIRED_FIELD_RULES.map((rule) => rule.key),
  "cartons",
]);

export function parseXinlongtaiBusinessDate(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return buildDateParts(value.getFullYear(), value.getMonth() + 1, value.getDate());
  }

  const raw = String(value ?? "").trim();
  if (!raw || /^\d+(?:\.\d+)?$/.test(raw)) {
    return null;
  }

  const normalizedRaw = raw
    .replace(/年/g, "/")
    .replace(/月/g, "/")
    .replace(/日/g, "")
    .trim();
  const yearFirst = normalizedRaw.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (yearFirst) {
    return buildDateParts(
      Number(yearFirst[1]),
      Number(yearFirst[2]),
      Number(yearFirst[3]),
    );
  }

  const monthFirst = normalizedRaw.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (monthFirst) {
    return buildDateParts(
      Number(monthFirst[3]),
      Number(monthFirst[1]),
      Number(monthFirst[2]),
    );
  }

  const monthFirstShortYear = normalizedRaw.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2})$/);
  if (monthFirstShortYear) {
    return buildDateParts(
      2000 + Number(monthFirstShortYear[3]),
      Number(monthFirstShortYear[1]),
      Number(monthFirstShortYear[2]),
    );
  }

  return null;
}

export function assertValidXinlongtaiWorkbookRows(rows) {
  const validationErrors = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const rawValue = String(row?.issueDate ?? "").trim();
    if (parseXinlongtaiBusinessDate(rawValue)) {
      continue;
    }
    validationErrors.push({
      rowIndex: Number(row?.rowIndex || 0),
      column: "PODD DATE",
      value: rawValue,
      reason: rawValue ? "不是有效日期" : "不能为空",
    });
  }

  if (validationErrors.length === 0) {
    return;
  }

  const visibleErrors = validationErrors.slice(0, 6).map((item) => {
    const valueText = item.value ? `当前值“${truncateValue(item.value)}”${item.reason}` : item.reason;
    return `第 ${item.rowIndex || "?"} 行“${item.column}”${valueText}`;
  });
  const remainingCount = Math.max(0, validationErrors.length - visibleErrors.length);
  const remainingText = remainingCount > 0 ? `；另有 ${remainingCount} 处错误` : "";
  const error = new Error(
    `新龙泰 Excel 数据校验失败：${visibleErrors.join("；")}${remainingText}。`
    + "请填写 yyyy/M/d 或 M/d/yy 格式，例如 2026/7/10 或 7/10/26。任务尚未启动，Infor Nexus 未执行。",
  );
  error.statusCode = 400;
  error.code = "XINLONGTAI_WORKBOOK_VALIDATION_FAILED";
  error.validationErrors = validationErrors;
  throw error;
}

export function validateShippingWorkbookRows(rows, options = {}) {
  const automationId = String(options?.automationId || DEFAULT_AUTOMATION_ID).trim() || DEFAULT_AUTOMATION_ID;
  const businessRows = (Array.isArray(rows) ? rows : []).filter(isShippingBusinessRow);
  const validationErrors = [];

  for (const row of businessRows) {
    for (const rule of REQUIRED_FIELD_RULES) {
      if (automationId === XINLONGTAI_AUTOMATION_ID && rule.key === "invoiceNumber") {
        continue;
      }
      const rawValue = String(row?.[rule.key] ?? "").trim();
      if (!rawValue) {
        validationErrors.push(createValidationError(row, rule.column, rawValue, "不能为空"));
      }
    }

    const cartons = String(row?.cartons ?? "").trim();
    if (cartons && !isPositiveInteger(cartons)) {
      validationErrors.push(createValidationError(row, "cartons", cartons, "必须是大于 0 的整数"));
    }

    const issueDate = String(row?.issueDate ?? "").trim();
    if (issueDate && !parseXinlongtaiBusinessDate(issueDate)) {
      validationErrors.push(createValidationError(row, "PODD DATE", issueDate, "不是有效日期"));
    }
  }

  collectEquipmentGroupValidation(businessRows, validationErrors, {
    requireInvoiceNumberPerGroup: automationId === XINLONGTAI_AUTOMATION_ID,
  });

  return {
    ok: validationErrors.length === 0,
    automationId,
    automationLabel: PROFILE_LABELS[automationId] || automationId,
    rowCount: businessRows.length,
    errorCount: validationErrors.length,
    requiredFields: REQUIRED_FIELD_RULES.map((rule) => rule.column),
    errors: validationErrors,
  };
}

export function assertValidShippingWorkbookRows(rows, options = {}) {
  const validation = validateShippingWorkbookRows(rows, options);
  if (validation.ok) {
    return validation;
  }

  const visibleErrors = validation.errors.slice(0, 8).map((item) => {
    const valueText = item.value ? `当前值“${truncateValue(item.value)}”${item.reason}` : item.reason;
    return `第 ${item.rowIndex || "?"} 行“${item.column}”${valueText}`;
  });
  const remainingCount = Math.max(0, validation.errors.length - visibleErrors.length);
  const remainingText = remainingCount > 0 ? `；另有 ${remainingCount} 处错误` : "";
  const invoiceRequirementText = validation.automationId === XINLONGTAI_AUTOMATION_ID
    ? "同一 change equipment ID 组内至少填写一个 inv number"
    : "每行填写 inv number";
  const error = new Error(
    `${validation.automationLabel} Excel 前置校验未通过：${visibleErrors.join("；")}${remainingText}。`
    + `请补齐 change equipment ID、PO NUMBER、PODD DATE；${invoiceRequirementText}；cartons 如填写必须是大于 0 的整数。日期填写 yyyy/M/d 或 M/d/yy，例如 2026/7/10 或 7/10/26。任务尚未启动，Infor Nexus 未执行。`,
  );
  error.statusCode = 400;
  error.code = validation.automationId === "xinlongtai-shipping-automation"
    ? "XINLONGTAI_WORKBOOK_VALIDATION_FAILED"
    : "SHIPPING_WORKBOOK_VALIDATION_FAILED";
  error.validation = validation;
  error.validationErrors = validation.errors;
  throw error;
}

function isShippingBusinessRow(row) {
  return BUSINESS_FIELD_KEYS.some((key) => String(row?.[key] ?? "").trim());
}

function createValidationError(row, column, value, reason) {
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

function collectEquipmentGroupValidation(rows, validationErrors, options = {}) {
  const groups = new Map();
  for (const row of rows) {
    const changeEquipmentId = String(row?.changeEquipmentId || "").trim();
    if (!changeEquipmentId) continue;
    const group = groups.get(changeEquipmentId) || {
      invoiceNumber: "",
      issueDate: "",
      firstRow: row,
    };
    const invoiceNumber = String(row?.invoiceNumber || "").trim();
    const issueDate = String(row?.issueDate || "").trim();
    if (invoiceNumber && group.invoiceNumber && invoiceNumber !== group.invoiceNumber) {
      validationErrors.push(createValidationError(
        row,
        "inv number",
        invoiceNumber,
        `与同一 change equipment ID ${changeEquipmentId} 的发票号“${group.invoiceNumber}”不一致`,
      ));
    }
    if (issueDate && group.issueDate) {
      const normalizedCurrent = parseXinlongtaiBusinessDate(issueDate)?.normalized || issueDate;
      const normalizedPrevious = parseXinlongtaiBusinessDate(group.issueDate)?.normalized || group.issueDate;
      if (normalizedCurrent !== normalizedPrevious) {
        validationErrors.push(createValidationError(
          row,
          "PODD DATE",
          issueDate,
          `与同一 change equipment ID ${changeEquipmentId} 的日期“${group.issueDate}”不一致`,
        ));
      }
    }
    if (invoiceNumber && !group.invoiceNumber) group.invoiceNumber = invoiceNumber;
    if (issueDate && !group.issueDate) group.issueDate = issueDate;
    groups.set(changeEquipmentId, group);
  }

  if (options.requireInvoiceNumberPerGroup) {
    for (const [changeEquipmentId, group] of groups) {
      if (!group.invoiceNumber) {
        validationErrors.push(createValidationError(
          group.firstRow,
          "inv number",
          "",
          `同一 change equipment ID ${changeEquipmentId} 组内至少填写一个 inv number`,
        ));
      }
    }
  }
}

function buildDateParts(year, month, day) {
  if (!Number.isInteger(year)
    || !Number.isInteger(month)
    || !Number.isInteger(day)
    || year < MIN_BUSINESS_YEAR
    || year > MAX_BUSINESS_YEAR) {
    return null;
  }
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() + 1 !== month || date.getDate() !== day) {
    return null;
  }
  return {
    year,
    month,
    day,
    normalized: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
  };
}

function truncateValue(value) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  return text.length > 40 ? `${text.slice(0, 37)}...` : text;
}
