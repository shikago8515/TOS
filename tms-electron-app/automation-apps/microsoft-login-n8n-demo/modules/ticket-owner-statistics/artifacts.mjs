import { writeFileSync } from "node:fs";
import { mkdir as mkdirAsync, writeFile as writeFileAsync } from "node:fs/promises";
import path from "node:path";
import { TICKET_OWNER_COLUMNS, toTicketOwnerWorkbookRows } from "./ticket-fields.mjs";

const WORKSHEET_NAME = "Ticket ownership";
const SUMMARY_WORKSHEET_NAME = "执行汇总";
const FAILURE_WORKSHEET_NAME = "失败记录";
const WORKBOOK_FILE_NAME = "Ticket ownership.xlsx";
const FAILURE_COLUMNS = Object.freeze([
  "Case Number",
  "Task Type",
  "Request",
  "PO Number",
  "Failure Code",
  "Failure Reason",
  "Status",
]);
const TASK_TYPE_IMPLEMENTATION_STATUS = Object.freeze([
  { taskType: "Provide Feedback", status: "已做" },
  { taskType: "Review Main Ticket Resolution", status: "已做" },
  { taskType: "Review Sub-Ticket Resolution", status: "已做" },
  { taskType: "Handle Request", status: "已做" },
  { taskType: "Provide Final Cost", status: "未做" },
  { taskType: "Proceed with Request", status: "已做" },
  { taskType: "Update System and Proceed with Request", status: "已做" },
  { taskType: "Provide Information", status: "已做" },
]);

export async function persistTicketOwnerStatisticsArtifacts(deps, result) {
  if (!deps?.artifactsDir) {
    throw new Error("ticket-owner-statistics artifact dependency is missing: artifactsDir");
  }
  if (!deps?.xlsx?.utils || typeof deps.xlsx.writeFile !== "function") {
    throw new Error("ticket-owner-statistics artifact dependency is missing: xlsx");
  }

  await mkdirAsync(deps.artifactsDir, { recursive: true });

  const runId = createRunId("ticket-owner-statistics");
  const resultJsonName = `${runId}-ticket-ownership.json`;
  const resultExcelName = `${runId}-ticket-ownership.xlsx`;
  const latestJsonName = "last-ticket-ownership.json";
  const latestExcelName = "last-ticket-ownership.xlsx";
  const resultJsonPath = path.join(deps.artifactsDir, resultJsonName);
  const resultExcelPath = path.join(deps.artifactsDir, resultExcelName);
  const latestResultJsonPath = path.join(deps.artifactsDir, latestJsonName);
  const latestResultExcelPath = path.join(deps.artifactsDir, latestExcelName);

  const payload = {
    ...result,
    generatedWorkbookName: WORKBOOK_FILE_NAME,
  };
  await writeFileAsync(resultJsonPath, JSON.stringify(payload, null, 2), "utf8");
  await writeFileAsync(latestResultJsonPath, JSON.stringify(payload, null, 2), "utf8");
  writeTicketOwnerWorkbook(deps.xlsx, resultExcelPath, result.rows, result);
  writeTicketOwnerWorkbook(deps.xlsx, latestResultExcelPath, result.rows, result);

  return {
    runId,
    resultJsonPath,
    resultExcelPath,
    latestResultJsonPath,
    latestResultExcelPath,
    rowCount: Array.isArray(result.rows) ? result.rows.length : 0,
    workbookFileName: WORKBOOK_FILE_NAME,
    downloadUrls: {
      resultJsonUrl: `/artifacts/${resultJsonName}`,
      resultExcelUrl: `/artifacts/${resultExcelName}`,
      latestResultJsonUrl: `/artifacts/${latestJsonName}`,
      latestResultExcelUrl: `/artifacts/${latestExcelName}`,
    },
  };
}

export function writeTicketOwnerWorkbook(xlsx, outputXlsxPath, rows, result = {}) {
  const workbookRows = toTicketOwnerWorkbookRows(rows);
  const executionSummary = buildTicketOwnerExecutionSummary(result, workbookRows);
  const failureRows = buildTicketOwnerFailureRows(result?.failedTickets);
  writeStyledTicketOwnerWorkbook(outputXlsxPath, workbookRows, executionSummary, failureRows);
}

export function buildTicketOwnerFailureRows(failedTickets = []) {
  return (Array.isArray(failedTickets) ? failedTickets : []).map((item) => ({
    "Case Number": String(item?.caseNumber || item?.["Case Number"] || "").trim(),
    "Task Type": String(item?.taskType || item?.["Task Type"] || "").trim(),
    Request: String(item?.request || item?.Request || "").trim(),
    "PO Number": String(item?.poNumber || item?.["PO Number"] || "").trim(),
    "Failure Code": String(item?.failureCode || "DETAIL_COLLECTION_FAILED").trim(),
    "Failure Reason": String(item?.message || item?.reason || "详情页采集失败").trim(),
    Status: "未完成",
  }));
}

export function buildTicketOwnerExecutionSummary(result = {}, workbookRows = []) {
  const normalizedWorkbookRows = Array.isArray(workbookRows) ? workbookRows : [];
  const exportedRowCount = normalizedWorkbookRows.length;
  const exportedTicketCount = new Set(
    normalizedWorkbookRows.map((row, index) => {
      const caseNumber = String(row?.["Case Number"] || "").trim().toLowerCase();
      const taskType = String(row?.["Task Type"] || "").trim().toLowerCase();
      return caseNumber && taskType ? `${caseNumber}|${taskType}` : `row-${index + 1}`;
    })
  ).size;
  const filteredTicketCount = firstNonNegativeInteger(
    result?.candidateCoverage?.filteredCount,
    result?.odataLookup?.filteredTotalCount,
    result?.filteredTotalCount
  );
  const failedTicketCount = firstNonNegativeInteger(result?.failedTicketCount) || 0;
  const processedTicketCount = exportedTicketCount + failedTicketCount;
  const systemTicketCount = Math.max(
    processedTicketCount,
    filteredTicketCount ?? 0
  );
  const resultSelectedTaskTypes = [...new Set(
    (Array.isArray(result?.selectedTaskTypes) ? result.selectedTaskTypes : [])
      .map((value) => String(value || "").trim())
      .filter(Boolean)
  )];
  const selectedTaskTypes = resultSelectedTaskTypes.length > 0
    ? resultSelectedTaskTypes
    : [...new Set(
      normalizedWorkbookRows
        .map((row) => String(row?.["Task Type"] || "").trim())
        .filter(Boolean)
    )];

  return {
    systemTicketCount,
    exportedTicketCount,
    exportedRowCount,
    notExportedTicketCount: Math.max(0, systemTicketCount - exportedTicketCount),
    selectedTaskTypes,
    implementationStatus: TASK_TYPE_IMPLEMENTATION_STATUS.map((item) => ({ ...item })),
  };
}

function writeStyledTicketOwnerWorkbook(outputXlsxPath, workbookRows, executionSummary, failureRows = []) {
  const hasFailureSheet = failureRows.length > 0;
  const maxRow = Math.max(workbookRows.length + 1, 1);
  const tableRef = `A1:${columnName(TICKET_OWNER_COLUMNS.length)}${maxRow}`;
  const files = new Map([
    ["[Content_Types].xml", buildContentTypesXml(hasFailureSheet)],
    ["_rels/.rels", buildRootRelsXml()],
    ["docProps/app.xml", buildAppXml(hasFailureSheet)],
    ["docProps/core.xml", buildCoreXml()],
    ["xl/workbook.xml", buildWorkbookXml(hasFailureSheet)],
    ["xl/_rels/workbook.xml.rels", buildWorkbookRelsXml(hasFailureSheet)],
    ["xl/styles.xml", buildStylesXml()],
    ["xl/worksheets/sheet1.xml", buildWorksheetXml(workbookRows, tableRef)],
    ["xl/worksheets/sheet2.xml", buildSummaryWorksheetXml(executionSummary)],
    ["xl/worksheets/_rels/sheet1.xml.rels", buildSheetRelsXml()],
    ["xl/tables/table1.xml", buildTableXml(tableRef)],
  ]);
  if (hasFailureSheet) {
    files.set("xl/worksheets/sheet3.xml", buildFailureWorksheetXml(failureRows));
  }
  writeFileSync(outputXlsxPath, buildZip(files));
}

function buildWorksheetXml(rows, tableRef) {
  const columnWidths = [16, 30, 34, 18, 22, 16, 16, 18, 16, 16, 22, 20, 20, 42];
  const columnsXml = TICKET_OWNER_COLUMNS.map((_, index) => (
    `<col min="${index + 1}" max="${index + 1}" width="${columnWidths[index] || 18}" customWidth="1"/>`
  )).join("");
  const allRows = [
    TICKET_OWNER_COLUMNS,
    ...rows.map((row) => TICKET_OWNER_COLUMNS.map((column) => row[column] ?? "")),
  ];
  const sheetRows = allRows.map((values, rowIndex) => {
    const rowNumber = rowIndex + 1;
    const styleIndex = rowIndex === 0 ? 1 : (rowIndex % 2 === 1 ? 2 : 3);
    const cells = values.map((value, columnIndex) => {
      const cellRef = `${columnName(columnIndex + 1)}${rowNumber}`;
      return `<c r="${cellRef}" t="inlineStr" s="${styleIndex}"><is><t>${xmlEscape(value)}</t></is></c>`;
    }).join("");
    return `<row r="${rowNumber}" spans="1:${TICKET_OWNER_COLUMNS.length}">${cells}</row>`;
  }).join("");

  return xmlDocument(`
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <dimension ref="${tableRef}"/>
  <sheetViews>
    <sheetView workbookViewId="0">
      <selection activeCell="A1" sqref="A1"/>
    </sheetView>
  </sheetViews>
  <sheetFormatPr defaultRowHeight="15"/>
  <cols>${columnsXml}</cols>
  <sheetData>${sheetRows}</sheetData>
  <autoFilter ref="${tableRef}"/>
  <tableParts count="1"><tablePart r:id="rId1"/></tableParts>
</worksheet>`);
}

function buildSummaryWorksheetXml(summary) {
  const selectedTaskTypes = summary.selectedTaskTypes.length > 0
    ? summary.selectedTaskTypes
    : ["未记录"];
  const selectedStartRow = 7;
  const selectedRows = selectedTaskTypes.map((taskType, index) => {
    const rowNumber = selectedStartRow + index;
    return `<row r="${rowNumber}" ht="21" customHeight="1">` +
      inlineStringCell(`A${rowNumber}`, taskType, 13) +
      inlineStringCell(`F${rowNumber}`, taskType === "未记录" ? "未记录" : "已勾选", taskType === "未记录" ? 15 : 16) +
      "</row>";
  });
  const designSectionRow = selectedStartRow + selectedTaskTypes.length + 1;
  const designHeaderRow = designSectionRow + 1;
  const designStartRow = designHeaderRow + 1;
  const designRows = summary.implementationStatus.map((item, index) => {
    const rowNumber = designStartRow + index;
    const statusStyle = item.status === "已做" ? 14 : 15;
    return `<row r="${rowNumber}" ht="21" customHeight="1">` +
      inlineStringCell(`A${rowNumber}`, item.taskType, 13) +
      inlineStringCell(`F${rowNumber}`, item.status, statusStyle) +
      "</row>";
  });
  const lastRow = designStartRow + summary.implementationStatus.length - 1;
  const mergedRanges = [
    "A1:F1",
    "A2:B2",
    "A3:B3",
    "C2:D2",
    "C3:D3",
    "E2:F2",
    "E3:F3",
    "A5:F5",
    "A6:E6",
    ...selectedTaskTypes.map((_, index) => {
      const rowNumber = selectedStartRow + index;
      return `A${rowNumber}:E${rowNumber}`;
    }),
    `A${designSectionRow}:F${designSectionRow}`,
    `A${designHeaderRow}:E${designHeaderRow}`,
    ...summary.implementationStatus.map((_, index) => {
      const rowNumber = designStartRow + index;
      return `A${rowNumber}:E${rowNumber}`;
    }),
  ];

  const rows = [
    `<row r="1" ht="30" customHeight="1">${inlineStringCell("A1", "Ticket 导出执行汇总", 4)}</row>`,
    `<row r="2" ht="22" customHeight="1">` +
      inlineStringCell("A2", "系统筛选 Ticket", 5) +
      inlineStringCell("C2", "成功导出", 7) +
      inlineStringCell("E2", "未导出", 9) +
      "</row>",
    `<row r="3" ht="34" customHeight="1">` +
      numberCell("A3", summary.systemTicketCount, 6) +
      numberCell("C3", summary.exportedTicketCount, 8) +
      formulaNumberCell("E3", "MAX(0,A3-C3)", summary.notExportedTicketCount, 10) +
      "</row>",
    `<row r="5" ht="24" customHeight="1">${inlineStringCell("A5", "本次筛选下拉框", 11)}</row>`,
    `<row r="6" ht="21" customHeight="1">` +
      inlineStringCell("A6", "Task Type", 12) +
      inlineStringCell("F6", "本次状态", 12) +
      "</row>",
    ...selectedRows,
    `<row r="${designSectionRow}" ht="24" customHeight="1">${inlineStringCell(`A${designSectionRow}`, "代码设计类型", 11)}</row>`,
    `<row r="${designHeaderRow}" ht="21" customHeight="1">` +
      inlineStringCell(`A${designHeaderRow}`, "Task Type", 12) +
      inlineStringCell(`F${designHeaderRow}`, "完成状态", 12) +
      "</row>",
    ...designRows,
  ].join("");
  const mergeCells = mergedRanges.map((ref) => `<mergeCell ref="${ref}"/>`).join("");

  return xmlDocument(`
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <dimension ref="A1:F${lastRow}"/>
  <sheetViews>
    <sheetView workbookViewId="0" showGridLines="0">
      <selection activeCell="A1" sqref="A1"/>
    </sheetView>
  </sheetViews>
  <sheetFormatPr defaultRowHeight="15"/>
  <cols>
    <col min="1" max="5" width="14" customWidth="1"/>
    <col min="6" max="6" width="16" customWidth="1"/>
  </cols>
  <sheetData>${rows}</sheetData>
  <mergeCells count="${mergedRanges.length}">${mergeCells}</mergeCells>
</worksheet>`);
}

function buildFailureWorksheetXml(failureRows) {
  const columnWidths = [18, 32, 32, 18, 26, 64, 14];
  const columnsXml = FAILURE_COLUMNS.map((_, index) => (
    `<col min="${index + 1}" max="${index + 1}" width="${columnWidths[index]}" customWidth="1"/>`
  )).join("");
  const allRows = [
    FAILURE_COLUMNS,
    ...failureRows.map((row) => FAILURE_COLUMNS.map((column) => row[column] ?? "")),
  ];
  const rowsXml = allRows.map((values, rowIndex) => {
    const rowNumber = rowIndex + 1;
    const styleIndex = rowIndex === 0 ? 1 : 17;
    const cells = values.map((value, columnIndex) => (
      `<c r="${columnName(columnIndex + 1)}${rowNumber}" t="inlineStr" s="${styleIndex}">` +
      `<is><t>${xmlEscape(value)}</t></is></c>`
    )).join("");
    return `<row r="${rowNumber}" ht="24" customHeight="1">${cells}</row>`;
  }).join("");
  const lastRow = Math.max(1, allRows.length);

  return xmlDocument(`
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <dimension ref="A1:G${lastRow}"/>
  <sheetViews><sheetView workbookViewId="0"><selection activeCell="A1" sqref="A1"/></sheetView></sheetViews>
  <sheetFormatPr defaultRowHeight="18"/>
  <cols>${columnsXml}</cols>
  <sheetData>${rowsXml}</sheetData>
  <autoFilter ref="A1:G${lastRow}"/>
</worksheet>`);
}

function inlineStringCell(reference, value, styleIndex) {
  return `<c r="${reference}" t="inlineStr" s="${styleIndex}"><is><t>${xmlEscape(value)}</t></is></c>`;
}

function numberCell(reference, value, styleIndex) {
  return `<c r="${reference}" t="n" s="${styleIndex}"><v>${Number(value) || 0}</v></c>`;
}

function formulaNumberCell(reference, formula, value, styleIndex) {
  return `<c r="${reference}" s="${styleIndex}"><f>${xmlEscape(formula)}</f><v>${Number(value) || 0}</v></c>`;
}

function buildTableXml(ref) {
  const tableColumns = TICKET_OWNER_COLUMNS.map((name, index) => (
    `<tableColumn id="${index + 1}" name="${xmlEscape(name)}"/>`
  )).join("");
  return xmlDocument(`
<table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" id="1" name="TicketOwnership" displayName="TicketOwnership" ref="${ref}" totalsRowShown="0">
  <autoFilter ref="${ref}"/>
  <tableColumns count="${TICKET_OWNER_COLUMNS.length}">${tableColumns}</tableColumns>
  <tableStyleInfo name="TableStyleMedium2" showFirstColumn="0" showLastColumn="0" showRowStripes="1" showColumnStripes="0"/>
</table>`);
}

function buildStylesXml() {
  return xmlDocument(`
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="5">
    <font><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/></font>
    <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/><family val="2"/></font>
    <font><b/><sz val="16"/><color rgb="FFFFFFFF"/><name val="Calibri"/><family val="2"/></font>
    <font><b/><sz val="20"/><color rgb="FF1F1F1F"/><name val="Calibri"/><family val="2"/></font>
    <font><b/><sz val="11"/><color rgb="FF1F1F1F"/><name val="Calibri"/><family val="2"/></font>
  </fonts>
  <fills count="18">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF5B9BD5"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFDDEBF7"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFFFFFF"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF1F4E78"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF5B9BD5"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFD9EAF7"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF70AD47"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFE2F0D9"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFED7D31"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFCE4D6"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF2F75B5"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF4472C4"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFE2F0D9"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFFE699"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFDDEBF7"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF4CCCC"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="3">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FF000000"/></left>
      <right style="thin"><color rgb="FF000000"/></right>
      <top style="thin"><color rgb="FF000000"/></top>
      <bottom style="thin"><color rgb="FF000000"/></bottom>
      <diagonal/>
    </border>
    <border>
      <left style="thin"><color rgb="FFD9E2F3"/></left>
      <right style="thin"><color rgb="FFD9E2F3"/></right>
      <top style="thin"><color rgb="FFD9E2F3"/></top>
      <bottom style="thin"><color rgb="FFD9E2F3"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="18">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="49" fontId="0" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFill="1" applyBorder="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="49" fontId="0" fillId="4" borderId="1" xfId="0" applyNumberFormat="1" applyFill="1" applyBorder="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="2" fillId="5" borderId="0" xfId="0" applyFont="1" applyFill="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="1" fillId="6" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="3" fontId="3" fillId="7" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="1" fillId="8" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="3" fontId="3" fillId="9" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="1" fillId="10" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="3" fontId="3" fillId="11" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="1" fillId="12" borderId="0" xfId="0" applyFont="1" applyFill="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="1" fillId="13" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="49" fontId="0" fillId="4" borderId="2" xfId="0" applyNumberFormat="1" applyFill="1" applyBorder="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="4" fillId="14" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="4" fillId="15" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="4" fillId="16" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="49" fontId="4" fillId="17" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
  </cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
  <dxfs count="0"/>
  <tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/>
</styleSheet>`);
}

function buildContentTypesXml(hasFailureSheet = false) {
  const failureOverride = hasFailureSheet
    ? '<Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
    : "";
  return xmlDocument(`
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  <Override PartName="/xl/tables/table1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  ${failureOverride}
</Types>`);
}

function buildRootRelsXml() {
  return xmlDocument(`
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`);
}

function buildWorkbookRelsXml(hasFailureSheet = false) {
  const failureRelationship = hasFailureSheet
    ? '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>'
    : "";
  const stylesRelationshipId = hasFailureSheet ? "rId4" : "rId3";
  return xmlDocument(`
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  ${failureRelationship}
  <Relationship Id="${stylesRelationshipId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`);
}

function buildSheetRelsXml() {
  return xmlDocument(`
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/table" Target="../tables/table1.xml"/>
</Relationships>`);
}

function buildWorkbookXml(hasFailureSheet = false) {
  const failureSheet = hasFailureSheet
    ? `<sheet name="${xmlEscape(FAILURE_WORKSHEET_NAME)}" sheetId="3" r:id="rId3"/>`
    : "";
  return xmlDocument(`
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <bookViews><workbookView xWindow="0" yWindow="0" windowWidth="16000" windowHeight="9000"/></bookViews>
  <sheets>
    <sheet name="${xmlEscape(WORKSHEET_NAME)}" sheetId="1" r:id="rId1"/>
    <sheet name="${xmlEscape(SUMMARY_WORKSHEET_NAME)}" sheetId="2" r:id="rId2"/>
    ${failureSheet}
  </sheets>
  <calcPr calcId="191029" fullCalcOnLoad="1"/>
</workbook>`);
}

function buildAppXml(hasFailureSheet = false) {
  const worksheetCount = hasFailureSheet ? 3 : 2;
  const failureTitle = hasFailureSheet
    ? `<vt:lpstr>${xmlEscape(FAILURE_WORKSHEET_NAME)}</vt:lpstr>`
    : "";
  return xmlDocument(`
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">
  <Application>TOS Automation</Application>
  <DocSecurity>0</DocSecurity>
  <ScaleCrop>false</ScaleCrop>
  <HeadingPairs><vt:vector size="2" baseType="variant"><vt:variant><vt:lpstr>Worksheets</vt:lpstr></vt:variant><vt:variant><vt:i4>${worksheetCount}</vt:i4></vt:variant></vt:vector></HeadingPairs>
  <TitlesOfParts><vt:vector size="${worksheetCount}" baseType="lpstr"><vt:lpstr>${xmlEscape(WORKSHEET_NAME)}</vt:lpstr><vt:lpstr>${xmlEscape(SUMMARY_WORKSHEET_NAME)}</vt:lpstr>${failureTitle}</vt:vector></TitlesOfParts>
</Properties>`);
}

function buildCoreXml() {
  const now = new Date().toISOString();
  return xmlDocument(`
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:creator>TOS Automation</dc:creator>
  <cp:lastModifiedBy>TOS Automation</cp:lastModifiedBy>
  <dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created>
  <dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified>
</cp:coreProperties>`);
}

function buildZip(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const [name, content] of files) {
    const nameBuffer = Buffer.from(name, "utf8");
    const data = Buffer.from(content, "utf8");
    const crc = crc32(data);
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(data.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(nameBuffer.length, 26);
    localHeader.writeUInt16LE(0, 28);
    localParts.push(localHeader, nameBuffer, data);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(data.length, 20);
    centralHeader.writeUInt32LE(data.length, 24);
    centralHeader.writeUInt16LE(nameBuffer.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    centralParts.push(centralHeader, nameBuffer);
    offset += localHeader.length + nameBuffer.length + data.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.size, 8);
  end.writeUInt16LE(files.size, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralDirectory, end]);
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let index = 0; index < buffer.length; index += 1) {
    crc = CRC32_TABLE[(crc ^ buffer[index]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function columnName(index) {
  let value = index;
  let name = "";
  while (value > 0) {
    const remainder = (value - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    value = Math.floor((value - 1) / 26);
  }
  return name;
}

function xmlDocument(body) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${body.trim()}`;
}

function xmlEscape(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function firstNonNegativeInteger(...values) {
  for (const value of values) {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return Math.floor(parsed);
    }
  }
  return null;
}

function createRunId(prefix) {
  const safePrefix = sanitizeFileSegment(prefix || "run");
  const randomPart = Math.random().toString(36).slice(2, 8);
  return `${safePrefix}-${Date.now().toString(36)}-${randomPart}`;
}

function sanitizeFileSegment(value) {
  return String(value || "")
    .trim()
    .replace(/[^a-z0-9._-]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "run";
}
