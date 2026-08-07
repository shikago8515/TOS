import { summarizeTicketExecutionRows } from "./batch-result-workbook.mjs";
import { centerWorksheetCells } from "./exceljs-cell-alignment.mjs";
import {
  createTaskTypeResultSheetName,
  groupExecutionRowsByTaskType,
  TASK_TYPE_RESULT_SHEET_HEADERS,
} from "./result-workbook.mjs";

const COLORS = Object.freeze({
  darkBlue: "FF1F4E78",
  blue: "FF4472C4",
  lightBlue: "FFD9EAF7",
  greenFill: "FFE2F0D9",
  greenFont: "FF375623",
  redFill: "FFF4CCCC",
  softRedFill: "FFFCE4D6",
  redFont: "FF9C0006",
  yellowFill: "FFFFE699",
  yellowFont: "FF9C6500",
  grayFill: "FFF2F2F2",
  black: "FF1F1F1F",
  white: "FFFFFFFF",
});

export async function writePoDecisionResultWorkbook(
  exceljs,
  outputPath,
  executionRows,
  metadata = {}
) {
  if (!exceljs?.Workbook) {
    throw new Error("PO Decision result workbook requires ExcelJS.");
  }
  const rows = Array.isArray(executionRows) ? executionRows : [];
  const workbook = new exceljs.Workbook();
  workbook.creator = "TOS 本机小助手";
  workbook.created = metadata.generatedAt instanceof Date
    ? metadata.generatedAt
    : new Date();
  workbook.title = "SAP BTP PO Decision 执行结果";
  workbook.subject = "SAP BTP Ticket 批量执行汇总与逐项结果";

  const summary = appendSummaryWorksheet(workbook, rows, metadata);
  appendExecutionWorksheet(workbook, rows);
  appendTaskTypeWorksheets(workbook, rows);
  await workbook.xlsx.writeFile(outputPath);
  return summary;
}

export function appendSummaryWorksheet(workbook, executionRows, metadata = {}) {
  const summary = summarizeTicketExecutionRows(executionRows);
  const worksheet = workbook.addWorksheet("执行汇总", {
    properties: { defaultRowHeight: 20, tabColor: { argb: COLORS.blue } },
    views: [{ state: "frozen", ySplit: 8, activeCell: "A9", showGridLines: true }],
  });
  worksheet.columns = [
    { width: 22 },
    { width: 31 },
    { width: 22 },
    { width: 16 },
    { width: 16 },
    { width: 64 },
  ];
  worksheet.addRows([
    ["SAP BTP Ticket 执行汇总", "", "", "", "", ""],
    [
      "批次状态",
      summary.batchStatusLabel,
      "生成时间",
      formatDateTime(metadata.generatedAt),
      "源文件",
      String(metadata.inputFileName || ""),
    ],
    [],
    ["Ticket 总数", "已完成", "未完成", "完成率", "", ""],
    [
      summary.totalTicketCount,
      summary.completedTicketCount,
      summary.incompleteTicketCount,
      summary.completionRate,
      "",
      "",
    ],
    [],
    ["未完成 Ticket 明细", "", "", "", "", ""],
    ["Case Number", "Task Type", "PO", "状态", "搜索/执行次数", "未完成原因"],
  ]);
  worksheet.mergeCells("A1:F1");
  worksheet.mergeCells("A7:F7");
  worksheet.getRow(1).height = 30;
  worksheet.getRow(2).height = 24;
  worksheet.getRow(3).height = 8;
  worksheet.getRow(4).height = 24;
  worksheet.getRow(5).height = 30;
  worksheet.getRow(6).height = 8;
  worksheet.getRow(7).height = 25;
  worksheet.getRow(8).height = 26;

  styleCell(worksheet.getCell("A1"), {
    fill: COLORS.darkBlue,
    font: COLORS.white,
    bold: true,
    size: 16,
    horizontal: "center",
  });
  for (const address of ["A2", "C2", "E2"]) {
    styleCell(worksheet.getCell(address), {
      fill: COLORS.lightBlue,
      font: COLORS.black,
      bold: true,
      horizontal: "center",
    });
  }
  const statusColor = summary.batchStatus === "success"
    ? { fill: COLORS.greenFill, font: COLORS.greenFont }
    : summary.batchStatus === "partial"
      ? { fill: COLORS.yellowFill, font: COLORS.yellowFont }
      : { fill: COLORS.redFill, font: COLORS.redFont };
  styleCell(worksheet.getCell("B2"), {
    ...statusColor,
    bold: true,
    horizontal: "center",
  });
  for (const address of ["D2", "F2"]) {
    styleCell(worksheet.getCell(address), {
      fill: COLORS.grayFill,
      font: COLORS.black,
      wrapText: true,
    });
  }

  const kpiColors = [
    { fill: COLORS.lightBlue, font: COLORS.darkBlue },
    { fill: COLORS.greenFill, font: COLORS.greenFont },
    { fill: COLORS.redFill, font: COLORS.redFont },
    { fill: COLORS.yellowFill, font: COLORS.yellowFont },
  ];
  for (let column = 1; column <= 4; column += 1) {
    for (const row of [4, 5]) {
      styleCell(worksheet.getCell(row, column), {
        ...kpiColors[column - 1],
        bold: true,
        size: row === 5 ? 15 : 11,
        horizontal: "center",
      });
    }
  }
  worksheet.getCell("D5").numFmt = "0%";
  styleCell(worksheet.getCell("A7"), {
    fill: COLORS.blue,
    font: COLORS.white,
    bold: true,
  });
  styleHeaderRow(worksheet.getRow(8));

  if (summary.incompleteTickets.length > 0) {
    for (const ticket of summary.incompleteTickets) {
      const row = worksheet.addRow([
        ticket.caseNumber,
        ticket.taskType,
        ticket.po,
        ticket.statusLabel,
        ticket.attemptCount,
        ticket.reason,
      ]);
      row.height = 34;
      row.eachCell({ includeEmpty: true }, (cell, column) => {
        styleCell(cell, {
          fill: COLORS.softRedFill,
          font: COLORS.redFont,
          bold: column === 1 || column === 4,
          horizontal: "center",
          vertical: "middle",
          wrapText: true,
        });
      });
    }
    worksheet.autoFilter = {
      from: "A8",
      to: `F${8 + summary.incompleteTickets.length}`,
    };
  } else {
    const row = worksheet.addRow(["无", "", "", "全部完成", "", "本批次没有未完成 Ticket。"]);
    row.height = 30;
    row.eachCell({ includeEmpty: true }, (cell, column) => {
      styleCell(cell, {
        fill: COLORS.greenFill,
        font: COLORS.greenFont,
        bold: column === 1 || column === 4,
        horizontal: "center",
        wrapText: true,
      });
    });
  }
  centerWorksheetCells(worksheet);
  return summary;
}

export function appendExecutionWorksheet(workbook, executionRows) {
  const worksheet = workbook.addWorksheet("执行结果", {
    properties: { defaultRowHeight: 20 },
    views: [{ state: "frozen", ySplit: 1, activeCell: "A2", showGridLines: true }],
  });
  worksheet.columns = [
    { width: 12 },
    { width: 20 },
    { width: 18 },
    { width: 16 },
    { width: 16 },
    { width: 12 },
    { width: 12 },
    { width: 14 },
    { width: 52 },
  ];
  worksheet.addRow([
    "Excel 行号",
    "Case Number",
    "PO",
    "请求 Decision",
    "页面回显",
    "Save",
    "结果",
    "重试次数",
    "说明",
  ]);
  styleHeaderRow(worksheet.getRow(1));
  worksheet.getRow(1).height = 26;

  for (const item of executionRows) {
    const row = worksheet.addRow([
      item.rowIndex,
      String(item.caseNumber || ""),
      String(item.po || ""),
      item.decision,
      item.preSaveObservedDecision,
      item.saveVerified ? "成功" : "失败",
      formatExecutionStatus(item.status),
      countRetries(item),
      item.reason,
    ]);
    row.height = 30;
    const palette = statusPalette(item.status);
    for (const column of [2, 7, 9]) {
      styleCell(row.getCell(column), {
        ...palette,
        bold: column !== 9,
        horizontal: "center",
        vertical: "middle",
        wrapText: true,
      });
    }
    styleCell(row.getCell(6), {
      fill: item.saveVerified ? COLORS.greenFill : COLORS.softRedFill,
      font: item.saveVerified ? COLORS.greenFont : COLORS.redFont,
      bold: true,
      horizontal: "center",
    });
  }
  if (executionRows.length > 0) {
    worksheet.autoFilter = { from: "A1", to: `I${executionRows.length + 1}` };
  }
  centerWorksheetCells(worksheet);
}

export function appendTaskTypeWorksheets(workbook, executionRows) {
  const groups = groupExecutionRowsByTaskType(executionRows);
  const usedNames = new Set(
    workbook.worksheets.map((sheet) => sheet.name.toLocaleLowerCase("en-US"))
  );
  const appended = [];
  groups.forEach((group, index) => {
    const sheetName = createTaskTypeResultSheetName(index, group.taskType, usedNames);
    const worksheet = workbook.addWorksheet(sheetName, {
      properties: { defaultRowHeight: 20 },
      views: [{ state: "frozen", ySplit: 1, activeCell: "A2", showGridLines: true }],
    });
    worksheet.columns = [12, 20, 30, 18, 18, 34, 52, 20, 14, 14, 14, 56]
      .map((width) => ({ width }));
    worksheet.addRow([...TASK_TYPE_RESULT_SHEET_HEADERS]);
    styleHeaderRow(worksheet.getRow(1));
    worksheet.getRow(1).height = 26;
    for (const item of group.rows) {
      const row = worksheet.addRow([
        Number(item.rowIndex || 0),
        String(item.caseNumber || ""),
        String(item.taskType || ""),
        String(item.po || ""),
        String(item.decision || ""),
        String(item.rejectionReason || ""),
        String(item.comment || ""),
        String(item.preSaveObservedDecision || item.selectedDecision || ""),
        item.saved || item.saveVerified
          ? "成功"
          : item.status === "skipped"
            ? "已保存"
            : "失败",
        formatExecutionStatus(item.status),
        countRetries(item),
        String(item.reason || ""),
      ]);
      row.height = 30;
      const palette = statusPalette(item.status);
      for (const column of [2, 10, 12]) {
        styleCell(row.getCell(column), {
          ...palette,
          bold: column !== 12,
          horizontal: "center",
          vertical: "middle",
          wrapText: true,
        });
      }
    }
    if (group.rows.length > 0) {
      worksheet.autoFilter = { from: "A1", to: `L${group.rows.length + 1}` };
    }
    centerWorksheetCells(worksheet);
    appended.push({ sheetName, taskType: group.taskType, rowCount: group.rows.length });
  });
  return appended;
}

function styleHeaderRow(row) {
  row.eachCell({ includeEmpty: true }, (cell) => {
    styleCell(cell, {
      fill: COLORS.darkBlue,
      font: COLORS.white,
      bold: true,
      horizontal: "center",
      wrapText: true,
    });
  });
}

function styleCell(cell, options = {}) {
  cell.font = {
    name: "Aptos",
    size: Number(options.size || 11),
    bold: options.bold === true,
    color: { argb: options.font || COLORS.black },
  };
  if (options.fill) {
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: options.fill },
    };
  }
  cell.alignment = {
    horizontal: options.horizontal || "center",
    vertical: options.vertical || "middle",
    wrapText: options.wrapText === true,
  };
  cell.border = {
    top: { style: "thin", color: { argb: "FFD9D9D9" } },
    left: { style: "thin", color: { argb: "FFD9D9D9" } },
    bottom: { style: "thin", color: { argb: "FFD9D9D9" } },
    right: { style: "thin", color: { argb: "FFD9D9D9" } },
  };
}

function statusPalette(status) {
  if (status === "success") {
    return { fill: COLORS.greenFill, font: COLORS.greenFont };
  }
  if (status === "skipped") {
    return { fill: COLORS.lightBlue, font: COLORS.darkBlue };
  }
  return { fill: COLORS.softRedFill, font: COLORS.redFont };
}

function formatExecutionStatus(status) {
  if (status === "success") return "成功";
  if (status === "skipped") return "检查点跳过";
  if (status === "failed") return "失败";
  return "等待";
}

function countRetries(row) {
  return Number(row?.retryCount || 0) +
    Math.max(0, Number(row?.preSaveReadbackAttempts || 0) - 1) +
    Number(row?.preSaveRepairAttempts || 0);
}

function formatDateTime(value) {
  const date = value instanceof Date ? value : new Date(value || Date.now());
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(date).replaceAll("/", "-");
}
