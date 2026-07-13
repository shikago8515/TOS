const MIN_BUSINESS_YEAR = 2000;
const MAX_BUSINESS_YEAR = 2100;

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
