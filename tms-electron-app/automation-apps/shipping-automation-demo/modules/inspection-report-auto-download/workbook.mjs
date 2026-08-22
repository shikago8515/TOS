const PO_HEADER_ALIASES = new Set([
  "po",
  "po#",
  "pono",
  "pono1",
  "ponos",
  "ponumber",
  "ponumber1",
  "ponumbers",
  "purchaseorder",
  "purchaseorderno",
  "purchaseordernumber",
  "customerpo",
  "customerpono",
  "customerponumber",
  "po号",
  "po号码",
  "po编号",
  "客户po",
  "客户po号",
  "采购订单",
  "采购订单号",
  "订单号",
]);

export function validateInspectionReportWorkbookPayload(body, deps) {
  const inputSourceMode = normalizeInspectionReportInputSourceMode(
    body?.inputSourceMode ?? body?.sourceMode,
  );
  const manualPoNumbers = normalizeManualPoNumbers(
    body?.poNumbers ?? body?.manualPoNumbers ?? body?.manualPoInput,
  );
  const uploadedFileName = deps.normalizeUploadFileName(body);
  const hasWorkbook = Boolean(
    String(body?.fileBase64 || body?.fileContentBase64 || "").trim(),
  );
  if (inputSourceMode === "manual-po" && hasWorkbook) {
    const error = new Error("手动 PO 模式不能同时上传 Excel 文件。");
    error.statusCode = 400;
    throw error;
  }
  if (inputSourceMode === "excel" && manualPoNumbers.length) {
    const error = new Error("Excel 模式不能同时提交手动 PO。");
    error.statusCode = 400;
    throw error;
  }
  if (inputSourceMode === "excel" && !hasWorkbook) {
    const error = new Error("Excel 模式必须上传包含 PO 列的 Excel 文件。");
    error.statusCode = 400;
    throw error;
  }
  const dateFilterMode = normalizeInspectionReportDateFilterMode(body?.dateFilterMode);
  const reportDateFrom = normalizeInspectionReportDate(body?.reportDateFrom, "开始日期");
  const reportDateTo = normalizeInspectionReportDate(body?.reportDateTo, "结束日期");
  const inspectors = normalizeInspectionReportFilterValues(body?.inspectors ?? body?.inspectorNames);
  const factories = normalizeInspectionReportFactories(body?.factories ?? body?.factorySelections);
  const filterFields = normalizeInspectionReportFilterFields(body?.filterFields);
  if (inputSourceMode === "report-date") {
    if (hasWorkbook || manualPoNumbers.length) {
      const error = new Error("按 Report Date 下载不能同时上传 Excel 或输入 PO。");
      error.statusCode = 400;
      throw error;
    }
    if (!factories.length) {
      const error = new Error("请至少选择一个 TradeBeyond 工厂。");
      error.statusCode = 400;
      throw error;
    }
    if (dateFilterMode === "range" && (!reportDateFrom || !reportDateTo)) {
      const error = new Error("按日期区间筛选时，请同时选择开始日期和结束日期。");
      error.statusCode = 400;
      throw error;
    }
    if (reportDateFrom && reportDateTo && reportDateFrom >= reportDateTo) {
      const error = new Error("Report Date 结束日期必须晚于开始日期。");
      error.statusCode = 400;
      throw error;
    }
    return {
      inputFileName: "report-date-query.json",
      inputSourceMode,
      dateFilterMode,
      reportDateFrom,
      reportDateTo,
      inspectors,
      factories,
      filterFields,
      byteLength: 0,
      firstNo: "",
      firstPoNumber: "",
      groups: [],
      manualPoNumbers: [],
      poNumbers: [],
      rowCount: 0,
      rows: [],
      sheetName: "",
    };
  }

  const inputFileName = uploadedFileName || (manualPoNumbers.length ? "manual-po-list.json" : "");
  const xlsx = deps.xlsx;
  if (hasWorkbook && (!xlsx?.read || !xlsx?.utils?.sheet_to_json)) {
    const error = new Error("自动下载验货报告执行器缺少 Excel 解析能力，请确认 xlsx 依赖已注入。");
    error.statusCode = 500;
    throw error;
  }

  let workbookBuffer = Buffer.alloc(0);
  let sheetName = manualPoNumbers.length ? "Manual PO" : "";
  let workbookRows = [];
  if (hasWorkbook) {
    workbookBuffer = assertWorkbookPayload(body, uploadedFileName);
    let workbook;
    try {
      workbook = xlsx.read(workbookBuffer, { type: "buffer" });
    } catch (error) {
      const parseError = new Error(`自动下载验货报告 Excel 解析失败：${error.message || error}`);
      parseError.statusCode = 400;
      throw parseError;
    }

    sheetName = resolveWorksheetName(workbook, body?.sheetName);
    if (!sheetName) {
      const error = new Error("自动下载验货报告 Excel 中没有可读取的工作表。请上传包含 PO 号的 .xlsx 或 .xls 文件。");
      error.statusCode = 400;
      throw error;
    }
    const worksheet = workbook.Sheets[sheetName];
    const rawRows = xlsx.utils.sheet_to_json(worksheet, {
      defval: "",
      raw: false,
    });
    workbookRows = normalizeRows(rawRows);
    if (!workbookRows.length && !manualPoNumbers.length) {
      const error = new Error("自动下载验货报告 Excel 没有可执行的数据行。请确认文件包含 PO 号。");
      error.statusCode = 400;
      throw error;
    }
  }

  if (!hasWorkbook && !manualPoNumbers.length) {
    const error = new Error("请手动输入至少一个 PO，或上传包含 PO 号的 Excel 文件。");
    error.statusCode = 400;
    throw error;
  }

  const manualRows = manualPoNumbers.map((poNumber, index) => ({
    rowIndex: index + 1,
    no: poNumber,
    noSourceHeader: "Manual PO",
    nonEmptyCellCount: 1,
    originalRow: { PO: poNumber },
    poNumber,
    poNumbers: [poNumber],
    poSourceHeader: "Manual PO",
  }));
  const rows = [...manualRows, ...workbookRows];
  const poNumbers = collectPoNumbers(rows);
  if (!poNumbers.length) {
    const error = new Error("自动下载验货报告 Excel 未找到有效 PO 号。请确认第一行表头包含 PO、PO Number、PO# 或 PO号。");
    error.statusCode = 400;
    throw error;
  }

  const groups = collectPoGroups(rows, poNumbers);

  return {
    inputFileName,
    inputSourceMode: inputSourceMode || (
      hasWorkbook
        ? manualPoNumbers.length ? "manual-and-excel" : "excel"
        : "manual-po"
    ),
    reportDateFrom: "",
    reportDateTo: "",
    dateFilterMode: "after",
    inspectors: [],
    factories: [],
    filterFields: {},
    byteLength: workbookBuffer.length || Buffer.byteLength(JSON.stringify(manualPoNumbers)),
    firstNo: groups[0]?.no || "",
    firstPoNumber: poNumbers[0],
    groups,
    manualPoNumbers,
    poNumbers,
    rowCount: rows.length,
    rows,
    sheetName,
  };
}

export function normalizeInspectionReportInputSourceMode(value) {
  const normalized = String(value || "").trim().toLowerCase().replaceAll("_", "-");
  const aliases = {
    date: "report-date",
    reportdate: "report-date",
    manual: "manual-po",
    "manual-po-list": "manual-po",
    "excel-and-manual": "manual-and-excel",
  };
  const resolved = aliases[normalized] || normalized;
  return ["manual-po", "excel", "manual-and-excel", "report-date"].includes(resolved)
    ? resolved
    : "";
}

export function normalizeInspectionReportDate(value, label = "日期") {
  const normalized = String(value || "").trim();
  if (!normalized) return "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
    const error = new Error(`Report Date ${label}格式必须为 YYYY-MM-DD。`);
    error.statusCode = 400;
    throw error;
  }
  const parsed = new Date(`${normalized}T00:00:00`);
  if (
    Number.isNaN(parsed.getTime())
    || parsed.getFullYear() !== Number(normalized.slice(0, 4))
    || parsed.getMonth() + 1 !== Number(normalized.slice(5, 7))
    || parsed.getDate() !== Number(normalized.slice(8, 10))
  ) {
    const error = new Error(`Report Date ${label}无效。`);
    error.statusCode = 400;
    throw error;
  }
  return normalized;
}

export function normalizeInspectionReportDateFilterMode(value) {
  return String(value || "").trim().toLowerCase() === "range" ? "range" : "after";
}

export function normalizeInspectionReportFilterValues(value) {
  const values = Array.isArray(value) ? value : [value];
  const seen = new Set();
  return values.map((item) => String(item?.name || item?.label || item || "")
    .replace(/[\r\n]/g, " ")
    .replace(/;\s*(?:,|\|\|)\s*;/g, " ")
    .replace(/\s+/g, " ")
    .trim())
    .filter((item) => item && item.length <= 200 && !seen.has(item) && seen.add(item));
}

export function normalizeInspectionReportFactories(value) {
  return normalizeInspectionReportFilterValues(value);
}

export function normalizeInspectionReportFilterFields(value) {
  const source = value && typeof value === "object" ? value : {};
  const normalized = {};
  for (const key of ["reportDate", "inspectors", "factory"]) {
    const item = source[key];
    const fieldId = String(item?.fieldId || item || "").trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(fieldId)) continue;
    normalized[key] = {
      fieldId,
      label: String(item?.label || "").trim(),
      type: String(item?.type || "").trim(),
    };
  }
  return normalized;
}

function todayLocalIsoDate() {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function normalizeManualPoNumbers(value) {
  const values = Array.isArray(value) ? value : [value];
  const seen = new Set();
  const poNumbers = [];
  for (const source of values) {
    for (const item of String(source || "").split(/[\s,，;；|]+/)) {
      const poNumber = normalizePoNumber(item);
      if (!poNumber || seen.has(poNumber)) continue;
      seen.add(poNumber);
      poNumbers.push(poNumber);
    }
  }
  return poNumbers;
}

function assertWorkbookPayload(body, inputFileName) {
  const fileBase64 = String(body?.fileBase64 || body?.fileContentBase64 || "").trim();

  if (!fileBase64) {
    const error = new Error("请上传自动下载验货报告 Excel 文件。");
    error.statusCode = 400;
    throw error;
  }

  if (inputFileName && !/\.(xlsx|xls)$/i.test(inputFileName)) {
    const error = new Error("自动下载验货报告仅支持 .xlsx 或 .xls 文件。");
    error.statusCode = 400;
    throw error;
  }

  const normalizedBase64 = fileBase64.replace(/^data:.*;base64,/, "");
  const workbookBuffer = Buffer.from(normalizedBase64, "base64");
  if (!workbookBuffer.length) {
    const error = new Error("自动下载验货报告 Excel 文件内容为空，请重新上传。");
    error.statusCode = 400;
    throw error;
  }
  return workbookBuffer;
}

function resolveWorksheetName(workbook, preferredSheetName) {
  if (preferredSheetName && workbook?.SheetNames?.includes(preferredSheetName)) {
    return preferredSheetName;
  }
  return workbook?.SheetNames?.[0] || "";
}

function normalizeRows(rawRows) {
  const normalizedRows = [];
  rawRows.forEach((row, index) => {
    const normalized = normalizeInspectionReportRow(row, index + 2);
    if (normalized.nonEmptyCellCount === 0) {
      return;
    }
    normalizedRows.push(normalized);
  });
  return normalizedRows;
}

function normalizeInspectionReportRow(row, rowIndex) {
  const normalized = {};
  for (const [key, value] of Object.entries(row || {})) {
    const header = String(key || "").trim();
    if (!header) continue;
    normalized[header] = normalizeCellValue(value);
  }

  const poCell = findCellByAliases(normalized, PO_HEADER_ALIASES);
  const poNumbers = splitPoNumbers(poCell.value);
  return {
    rowIndex,
    no: poNumbers[0] || "",
    noSourceHeader: poCell.header,
    nonEmptyCellCount: Object.values(normalized).filter(Boolean).length,
    originalRow: normalized,
    poNumber: poNumbers[0] || "",
    poNumbers,
    poSourceHeader: poCell.header,
  };
}

function findCellByAliases(row, aliases) {
  for (const [key, value] of Object.entries(row)) {
    if (aliases.has(normalizeHeaderLabel(key))) {
      return { found: true, header: key, value };
    }
  }
  return { found: false, header: "", value: "" };
}

function splitPoNumbers(value) {
  return String(value || "")
    .split(/[,，;；\r\n]+/)
    .map((item) => normalizePoNumber(item))
    .filter(Boolean);
}

function collectPoNumbers(rows) {
  const seen = new Set();
  const poNumbers = [];
  for (const row of rows) {
    for (const poNumber of row.poNumbers || []) {
      if (seen.has(poNumber)) continue;
      seen.add(poNumber);
      poNumbers.push(poNumber);
    }
  }
  return poNumbers;
}

function collectPoGroups(rows, poNumbers) {
  return poNumbers.map((poNumber) => ({
    no: poNumber,
    poNumber,
    poNumbers: [poNumber],
    rows: rows.filter((row) => row.poNumbers.includes(poNumber)),
  }));
}

function normalizePoNumber(value) {
  const text = normalizeCellValue(value);
  if (!text || /^(total|subtotal|合计|总计|小计)$/i.test(text)) {
    return "";
  }
  return text;
}

function normalizeCellValue(value) {
  if (value == null) return "";
  return String(value).trim();
}

function normalizeHeaderLabel(value) {
  return String(value || "")
    .trim()
    .replace(/[＃#]/g, "#")
    .replace(/[\s_\-./:：()（）]+/g, "")
    .toLowerCase();
}
