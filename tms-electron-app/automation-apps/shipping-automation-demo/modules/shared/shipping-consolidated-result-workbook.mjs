import {
  groupInforNexusValidationDescriptions,
} from "./infornexus-document-feedback.mjs";

export const SHIPPING_RESULT_SHEET_NAME = "自动化结果";
export const SHIPPING_CARTON_RANGE_CHECK_SHEET_NAME = "Cartons核对结果";

const RESULT_HEADERS = Object.freeze([
  "设备ID",
  "PO号",
  "发票号",
  "处理方式",
  "最终状态",
  "Shipment Scan",
  "PDF文件",
  "Approve",
  "Approve报错描述",
  "错误/说明",
]);

const CARTON_RANGE_CHECK_HEADERS = Object.freeze([
  "核对结果",
  "PO NUMBER",
  "Excel行号",
  "change equipment ID",
  "Excel cartons",
  "应有箱号",
  "浏览器 Range 原文",
  "浏览器展开箱号",
  "浏览器唯一箱数",
  "缺失箱号",
  "超出箱号",
  "重复/交叉箱号",
  "Range格式异常",
  "核对说明",
  "提示",
  "浏览器结果行数",
  "匹配PO行数",
  "Shipment处理结果",
  "Shipment失败原因",
  "QTY",
  "PODD DATE",
  "inv number",
  "remark",
]);

const DESCRIPTION_PALETTE = Object.freeze([
  { fill: "FFFFC7CE", font: "FF9C0006" },
  { fill: "FFFCE4D6", font: "FF833C0C" },
  { fill: "FFFFF2CC", font: "FF7F6000" },
  { fill: "FFE2F0D9", font: "FF375623" },
  { fill: "FFDDEBF7", font: "FF1F4E78" },
  { fill: "FFE4DFEC", font: "FF5F497A" },
  { fill: "FFD9EAD3", font: "FF274E13" },
  { fill: "FFF4CCCC", font: "FF660000" },
  { fill: "FFCFE2F3", font: "FF134F5C" },
  { fill: "FFD9D2E9", font: "FF351C75" },
  { fill: "FFFCE5CD", font: "FF783F04" },
  { fill: "FFC9DAF8", font: "FF073763" },
]);

export async function createShippingConsolidatedResultWorkbookBuffer(options = {}) {
  const { sourceWorkbookBuffer, result, poRows, cartonRangeCheckRows, xlsx, exceljs } = options;
  if (!Buffer.isBuffer(sourceWorkbookBuffer) || sourceWorkbookBuffer.length === 0) {
    throw new Error("Shipping result workbook requires the original uploaded workbook buffer.");
  }
  if (!xlsx || !exceljs) {
    throw new Error("Shipping result workbook dependencies are incomplete.");
  }

  const workbook = xlsx.read(sourceWorkbookBuffer, {
    type: "buffer",
    cellDates: true,
    cellStyles: true,
  });
  removeWorksheet(workbook, SHIPPING_RESULT_SHEET_NAME);
  removeWorksheet(workbook, SHIPPING_CARTON_RANGE_CHECK_SHEET_NAME);
  const resultRows = buildShippingAutomationResultRows(result, poRows);
  const displayRows = resultRows.map((row) => RESULT_HEADERS.map((header) => row[header] ?? ""));
  const worksheet = xlsx.utils.aoa_to_sheet([RESULT_HEADERS, ...displayRows]);
  xlsx.utils.book_append_sheet(workbook, worksheet, SHIPPING_RESULT_SHEET_NAME);
  const cartonRows = Array.isArray(cartonRangeCheckRows) ? cartonRangeCheckRows : [];
  const cartonDisplayRows = cartonRows.map((row) => CARTON_RANGE_CHECK_HEADERS.map((header) => row?.[header] ?? ""));
  const cartonWorksheet = xlsx.utils.aoa_to_sheet([CARTON_RANGE_CHECK_HEADERS, ...cartonDisplayRows]);
  cartonWorksheet["!autofilter"] = { ref: `A1:W${Math.max(1, cartonDisplayRows.length + 1)}` };
  xlsx.utils.book_append_sheet(workbook, cartonWorksheet, SHIPPING_CARTON_RANGE_CHECK_SHEET_NAME);

  const convertedBuffer = xlsx.write(workbook, {
    type: "buffer",
    bookType: "xlsx",
    cellStyles: true,
  });
  return styleShippingAutomationResultWorkbook(convertedBuffer, resultRows, cartonRows, exceljs);
}

export function buildShippingAutomationResultRows(result = {}, poRows = []) {
  const inputRows = Array.isArray(poRows) ? poRows : [];
  const poResults = Array.isArray(result?.poResults) ? result.poResults : [];
  const createShipmentResults = Array.isArray(result?.createShipmentResults)
    ? result.createShipmentResults
    : [];
  const poResultByRowIndex = new Map(poResults.map((item) => [Number(item?.rowIndex || 0), item]));
  const createByEquipment = new Map(createShipmentResults.map((item) => [normalizeText(item?.changeEquipmentId), item]));
  const inputByEquipment = new Map();

  for (const row of inputRows) {
    const equipmentId = normalizeText(row?.changeEquipmentId) || `未填写（Excel第${Number(row?.rowIndex || 0)}行）`;
    const rows = inputByEquipment.get(equipmentId) || [];
    rows.push(row);
    inputByEquipment.set(equipmentId, rows);
  }
  for (const equipmentId of createByEquipment.keys()) {
    if (equipmentId && !inputByEquipment.has(equipmentId)) inputByEquipment.set(equipmentId, []);
  }

  const output = [];
  for (const [equipmentId, equipmentRows] of inputByEquipment.entries()) {
    const createResult = createByEquipment.get(equipmentId) || null;
    const approve = createResult?.shippingApproveResult || null;
    const validationGroups = getApproveValidationGroups(approve);
    const baseRow = buildEquipmentResultRow({
      equipmentId,
      equipmentRows,
      createResult,
      approve,
      poResultByRowIndex,
      result,
    });

    if (validationGroups.length === 0) {
      output.push({ ...baseRow, descriptionSignature: "" });
      continue;
    }
    for (const group of validationGroups) {
      output.push({
        ...baseRow,
        "Approve报错描述": `${group.representative}${group.count > 1 ? `（同类 ${group.count} 行）` : ""}`,
        descriptionSignature: group.signature,
      });
    }
  }
  return output;
}

export function buildShippingDescriptionColorMap(rows = []) {
  const colorBySignature = new Map();
  for (const row of rows) {
    const signature = normalizeText(row?.descriptionSignature);
    if (!signature || colorBySignature.has(signature)) continue;
    colorBySignature.set(signature, DESCRIPTION_PALETTE[colorBySignature.size % DESCRIPTION_PALETTE.length]);
  }
  return colorBySignature;
}

function buildEquipmentResultRow({ equipmentId, equipmentRows, createResult, approve, poResultByRowIndex, result }) {
  const relatedPoResults = equipmentRows
    .map((row) => poResultByRowIndex.get(Number(row?.rowIndex || 0)))
    .filter(Boolean);
  const poNumbers = uniqueText([
    ...equipmentRows.map((row) => row?.poNo),
    ...(Array.isArray(createResult?.poNos) ? createResult.poNos : []),
  ]);
  const invoiceNumbers = uniqueText(equipmentRows.map((row) => (
    row?.invoiceNumber || readObjectValue(row?.originalRow, ["inv number", "invoice number", "invoice no", "invoice"])
  )));
  const businessDataEmpty = relatedPoResults.some(isBusinessDataEmptyResult) || isBusinessDataEmptyResult(createResult);
  const shipmentScan = formatShipmentScanStatus(relatedPoResults, equipmentRows.length, businessDataEmpty);
  const approveStatus = formatApproveStatus(approve, businessDataEmpty);
  const previewPdf = createResult?.previewPdfDownloadResult || null;
  const feedback = approve?.feedback || {};
  const notes = [];
  uniqueText(feedback?.pageErrors).forEach((message) => notes.push(`页面错误：${message}`));
  uniqueText(feedback?.warnings).forEach((message) => notes.push(`警告：${message}`));
  for (const poResult of relatedPoResults) {
    if (!poResult?.ok && !isBusinessDataEmptyResult(poResult) && poResult?.error) notes.push(normalizeText(poResult.error));
  }
  if (createResult?.error && !isBusinessDataEmptyResult(createResult)) notes.push(normalizeText(createResult.error));
  if (businessDataEmpty) notes.push("业务数据为空，已跳过并继续下一项。");
  if (!approve?.succeeded && approve?.feedbackMessage && getApproveValidationGroups(approve).length === 0) {
    notes.push(normalizeText(approve.feedbackMessage));
  }

  return {
    "设备ID": equipmentId,
    "PO号": poNumbers.join(", "),
    "发票号": invoiceNumbers.join(", "),
    "处理方式": formatShipmentAction(result?.shipmentScanAction),
    "最终状态": formatFinalStatus({ approve, businessDataEmpty, createResult, relatedPoResults }),
    "Shipment Scan": shipmentScan,
    "PDF文件": normalizeText(previewPdf?.artifactFileName || previewPdf?.fileName),
    Approve: approveStatus,
    "Approve报错描述": "",
    "错误/说明": uniqueText(notes).join("\n"),
  };
}

function getApproveValidationGroups(approve) {
  const groups = approve?.feedback?.validationGroups;
  if (Array.isArray(groups) && groups.length > 0) {
    return groups.map((group) => ({
      signature: normalizeText(group?.signature),
      representative: normalizeText(group?.representative),
      count: Math.max(1, Number(group?.count || 1)),
    })).filter((group) => group.signature && group.representative);
  }
  return groupInforNexusValidationDescriptions(approve?.feedback?.validationErrors);
}

async function styleShippingAutomationResultWorkbook(buffer, resultRows, cartonRows, exceljs) {
  const workbook = new exceljs.Workbook();
  await workbook.xlsx.load(buffer);
  const worksheet = workbook.getWorksheet(SHIPPING_RESULT_SHEET_NAME);
  if (!worksheet) return Buffer.from(buffer);

  worksheet.views = [{ state: "frozen", ySplit: 1 }];
  worksheet.autoFilter = { from: "A1", to: `J${Math.max(1, worksheet.rowCount)}` };
  worksheet.getRow(1).height = 28;
  worksheet.getRow(1).eachCell((cell) => {
    cell.font = { name: "Microsoft YaHei", size: 11, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F4E78" } };
    cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
  });

  const widths = [16, 26, 23, 27, 16, 17, 38, 14, 86, 72];
  widths.forEach((width, index) => { worksheet.getColumn(index + 1).width = width; });
  const colorBySignature = buildShippingDescriptionColorMap(resultRows);
  for (let rowNumber = 2; rowNumber <= worksheet.rowCount; rowNumber += 1) {
    const row = worksheet.getRow(rowNumber);
    const resultRow = resultRows[rowNumber - 2] || {};
    row.height = calculateRowHeight(row);
    row.eachCell({ includeEmpty: true }, (cell) => {
      cell.font = { name: "Microsoft YaHei", size: 10, color: { argb: "FF1F2937" } };
      cell.alignment = { horizontal: "left", vertical: "top", wrapText: true };
      cell.border = {
        top: { style: "thin", color: { argb: "FFD9E2F3" } },
        left: { style: "thin", color: { argb: "FFD9E2F3" } },
        bottom: { style: "thin", color: { argb: "FFD9E2F3" } },
        right: { style: "thin", color: { argb: "FFD9E2F3" } },
      };
    });
    applyStatusStyle(row.getCell(5), normalizeText(resultRow["最终状态"]));
    applyStatusStyle(row.getCell(6), normalizeText(resultRow["Shipment Scan"]));
    applyStatusStyle(row.getCell(8), normalizeText(resultRow.Approve));
    const palette = colorBySignature.get(normalizeText(resultRow.descriptionSignature));
    if (palette) {
      row.getCell(9).fill = { type: "pattern", pattern: "solid", fgColor: { argb: palette.fill } };
      row.getCell(9).font = { name: "Microsoft YaHei", size: 10, bold: true, color: { argb: palette.font } };
    }
  }
  styleCartonRangeCheckWorksheet(
    workbook.getWorksheet(SHIPPING_CARTON_RANGE_CHECK_SHEET_NAME),
    cartonRows,
  );
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function styleCartonRangeCheckWorksheet(worksheet, cartonRows = []) {
  if (!worksheet) return;
  worksheet.views = [{ state: "frozen", ySplit: 1, xSplit: 2 }];
  worksheet.autoFilter = { from: "A1", to: `W${Math.max(1, worksheet.rowCount)}` };
  worksheet.getRow(1).height = 30;
  worksheet.getRow(1).eachCell((cell) => {
    cell.font = { name: "Microsoft YaHei", size: 10, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F4E78" } };
    cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
  });

  const widths = [12, 16, 11, 22, 14, 15, 34, 24, 17, 18, 18, 22, 21, 46, 28, 18, 14, 20, 52, 12, 14, 21, 24];
  widths.forEach((width, index) => { worksheet.getColumn(index + 1).width = width; });
  for (let rowNumber = 2; rowNumber <= worksheet.rowCount; rowNumber += 1) {
    const row = worksheet.getRow(rowNumber);
    const sourceRow = cartonRows[rowNumber - 2] || {};
    row.height = calculateCartonRangeRowHeight(row);
    row.eachCell({ includeEmpty: true }, (cell, columnNumber) => {
      cell.font = { name: "Microsoft YaHei", size: 10, color: { argb: "FF1F2937" } };
      cell.alignment = {
        horizontal: [3, 5, 9, 16, 17, 20].includes(columnNumber) ? "right" : "left",
        vertical: "top",
        wrapText: true,
      };
      cell.border = {
        top: { style: "thin", color: { argb: "FFD9E2F3" } },
        left: { style: "thin", color: { argb: "FFD9E2F3" } },
        bottom: { style: "thin", color: { argb: "FFD9E2F3" } },
        right: { style: "thin", color: { argb: "FFD9E2F3" } },
      };
    });
    applyCartonRangeStatusStyle(row.getCell(1), sourceRow["核对结果"]);
    applyCartonRangeStatusStyle(row.getCell(18), sourceRow["Shipment处理结果"]);
  }
}

function applyCartonRangeStatusStyle(cell, rawStatus) {
  const status = normalizeText(rawStatus);
  const palette = /匹配|成功/.test(status)
    ? { fill: "FFC6EFCE", font: "FF006100" }
    : /未校验|跳过/.test(status)
      ? { fill: "FFFFEB9C", font: "FF9C6500" }
      : /不匹配|失败|异常/.test(status)
        ? { fill: "FFFFC7CE", font: "FF9C0006" }
        : null;
  if (!palette) return;
  cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: palette.fill } };
  cell.font = { name: "Microsoft YaHei", size: 10, bold: true, color: { argb: palette.font } };
}

function calculateCartonRangeRowHeight(row) {
  let lines = 1;
  for (const columnNumber of [7, 8, 10, 11, 12, 13, 14, 15, 19, 23]) {
    const value = normalizeText(row.getCell(columnNumber).value);
    const divisor = [14, 19].includes(columnNumber) ? 42 : 30;
    lines = Math.max(lines, value.split("\n").length, Math.ceil(value.length / divisor));
  }
  return Math.min(100, Math.max(22, lines * 16));
}

function applyStatusStyle(cell, status) {
  const palette = /完成|成功/.test(status)
    ? { fill: "FFC6EFCE", font: "FF006100" }
    : /为空|跳过/.test(status)
      ? { fill: "FFFFEB9C", font: "FF9C6500" }
      : /失败|报错/.test(status)
        ? { fill: "FFFFC7CE", font: "FF9C0006" }
        : null;
  if (!palette) return;
  cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: palette.fill } };
  cell.font = { name: "Microsoft YaHei", size: 10, bold: true, color: { argb: palette.font } };
}

function calculateRowHeight(row) {
  let lines = 1;
  for (const columnNumber of [2, 3, 9, 10]) {
    const value = normalizeText(row.getCell(columnNumber).value);
    lines = Math.max(lines, value.split("\n").length, Math.ceil(value.length / (columnNumber >= 9 ? 72 : 28)));
  }
  return Math.min(120, Math.max(22, lines * 17));
}

function formatShipmentScanStatus(poResults, expectedCount, businessDataEmpty) {
  if (businessDataEmpty) return "业务数据为空（已跳过）";
  if (poResults.length === 0) return expectedCount > 0 ? "未执行" : "";
  if (poResults.every((item) => item?.ok)) return "成功";
  if (poResults.some((item) => item?.ok)) return "部分成功";
  return "失败";
}

function formatApproveStatus(approve, businessDataEmpty) {
  if (businessDataEmpty) return "已跳过";
  if (approve?.succeeded) return "成功";
  if (approve?.attempted || approve?.clicked) return "失败";
  return "未执行";
}

function formatFinalStatus({ approve, businessDataEmpty, createResult, relatedPoResults }) {
  if (businessDataEmpty) return "业务数据为空（已跳过）";
  if (approve?.succeeded && relatedPoResults.every((item) => item?.ok)) return "完成";
  if (getApproveValidationGroups(approve).length > 0) return "Approve报错";
  if (createResult?.ok && relatedPoResults.every((item) => item?.ok)) return "完成";
  if (createResult || relatedPoResults.length > 0) return "失败";
  return "未执行";
}

function formatShipmentAction(value) {
  return normalizeText(value) === "remove-change-equipment-id"
    ? "Remove/Change Equipment ID"
    : "Assign Equipment ID";
}

function isBusinessDataEmptyResult(item) {
  return Boolean(item && !item.ok && (
    item.businessDataEmpty
    || item.skipped
    || item.outcome === "business-data-empty"
    || item.errorCode === "INFORNEXUS_BUSINESS_DATA_EMPTY"
  ));
}

function readObjectValue(value, candidateKeys) {
  if (!value || typeof value !== "object") return "";
  const normalizedCandidates = new Set(candidateKeys.map(normalizeHeader));
  const key = Object.keys(value).find((item) => normalizedCandidates.has(normalizeHeader(item)));
  return key ? value[key] : "";
}

function normalizeHeader(value) {
  return normalizeText(value).toLowerCase().replace(/[^a-z0-9]/g, "");
}

function uniqueText(values) {
  return [...new Set((Array.isArray(values) ? values : [])
    .map(normalizeText)
    .filter(Boolean))];
}

function normalizeText(value) {
  return String(value ?? "").replace(/\r/g, "").replace(/[ \t]+/g, " ").trim();
}

function removeWorksheet(workbook, sheetName) {
  if (!workbook?.Sheets || !Array.isArray(workbook?.SheetNames)) return;
  delete workbook.Sheets[sheetName];
  workbook.SheetNames = workbook.SheetNames.filter((name) => name !== sheetName);
}
