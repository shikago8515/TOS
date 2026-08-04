const INVALID_SHEET_NAME_CHARACTERS = /[\\/?*\[\]:]/g;

export const TASK_TYPE_RESULT_SHEET_HEADERS = Object.freeze([
  "Excel 行号",
  "Case Number",
  "Task Type",
  "PO",
  "请求 Decision",
  "Rejection Reason",
  "Comment",
  "页面结果",
  "提交 / Save",
  "执行结果",
  "重试次数",
  "说明",
]);

export function groupExecutionRowsByTaskType(executionRows) {
  const groups = [];
  const byNormalizedTaskType = new Map();

  for (const row of Array.isArray(executionRows) ? executionRows : []) {
    const taskType = String(row?.taskType || "").replace(/\s+/g, " ").trim();
    if (!taskType) continue;
    const key = taskType.toLocaleLowerCase("en-US");
    let group = byNormalizedTaskType.get(key);
    if (!group) {
      group = { taskType, rows: [] };
      byNormalizedTaskType.set(key, group);
      groups.push(group);
    }
    group.rows.push(row);
  }

  return groups;
}

export function toExcelColumnLabel(index) {
  let value = Number(index) + 1;
  if (!Number.isInteger(value) || value < 1) return "A";
  let label = "";
  while (value > 0) {
    value -= 1;
    label = String.fromCharCode(65 + (value % 26)) + label;
    value = Math.floor(value / 26);
  }
  return label;
}

export function createTaskTypeResultSheetName(index, taskType, usedNames = new Set()) {
  const prefix = toExcelColumnLabel(index);
  const normalizedTaskType = String(taskType || "Task Type")
    .replace(INVALID_SHEET_NAME_CHARACTERS, " ")
    .replace(/\s+/g, " ")
    .trim() || "Task Type";
  const base = `${prefix}-${normalizedTaskType}`.slice(0, 31);
  let candidate = base;
  let suffixIndex = 2;
  while (usedNames.has(candidate.toLocaleLowerCase("en-US"))) {
    const suffix = `-${suffixIndex}`;
    candidate = `${base.slice(0, 31 - suffix.length)}${suffix}`;
    suffixIndex += 1;
  }
  usedNames.add(candidate.toLocaleLowerCase("en-US"));
  return candidate;
}

export function appendTaskTypeResultSheets(xlsx, workbook, executionRows) {
  const groups = groupExecutionRowsByTaskType(executionRows);
  const usedNames = new Set(
    (Array.isArray(workbook?.SheetNames) ? workbook.SheetNames : [])
      .map((name) => String(name).toLocaleLowerCase("en-US"))
  );
  const appended = [];

  groups.forEach((group, index) => {
    const sheetName = createTaskTypeResultSheetName(index, group.taskType, usedNames);
    const sheetRows = [
      [...TASK_TYPE_RESULT_SHEET_HEADERS],
      ...group.rows.map(buildTaskTypeResultRow),
    ];
    const worksheet = xlsx.utils.aoa_to_sheet(sheetRows);
    applyTaskTypeWorksheetLayout(xlsx, worksheet, group.rows);
    xlsx.utils.book_append_sheet(workbook, worksheet, sheetName);
    appended.push({ sheetName, taskType: group.taskType, rowCount: group.rows.length });
  });

  return appended;
}

function buildTaskTypeResultRow(row) {
  return [
    Number(row?.rowIndex || 0),
    String(row?.caseNumber || ""),
    String(row?.taskType || ""),
    String(row?.po || ""),
    String(row?.decision || ""),
    String(row?.rejectionReason || ""),
    String(row?.comment || ""),
    String(row?.preSaveObservedDecision || row?.selectedDecision || ""),
    row?.saved || row?.saveVerified ? "成功" : row?.status === "skipped" ? "已保存" : "失败",
    formatExecutionStatus(row?.status),
    Number(row?.retryCount || 0) +
      Math.max(0, Number(row?.preSaveReadbackAttempts || 0) - 1) +
      Number(row?.preSaveRepairAttempts || 0),
    String(row?.reason || ""),
  ];
}

function formatExecutionStatus(status) {
  if (status === "success") return "成功";
  if (status === "skipped") return "断点跳过";
  if (status === "failed") return "失败";
  return "等待";
}

function applyTaskTypeWorksheetLayout(xlsx, worksheet, rows) {
  worksheet["!cols"] = [
    { wch: 12 },
    { wch: 20 },
    { wch: 30 },
    { wch: 18 },
    { wch: 18 },
    { wch: 34 },
    { wch: 52 },
    { wch: 20 },
    { wch: 14 },
    { wch: 14 },
    { wch: 14 },
    { wch: 56 },
  ];
  worksheet["!rows"] = [{ hpt: 26 }];
  worksheet["!freeze"] = { xSplit: 0, ySplit: 1, topLeftCell: "A2", activePane: "bottomLeft" };
  if (worksheet["!ref"]) {
    const range = xlsx.utils.decode_range(worksheet["!ref"]);
    worksheet["!autofilter"] = {
      ref: xlsx.utils.encode_range({ s: range.s, e: { r: range.s.r, c: range.e.c } }),
    };
  }

  for (let column = 0; column < TASK_TYPE_RESULT_SHEET_HEADERS.length; column += 1) {
    const cell = worksheet[xlsx.utils.encode_cell({ r: 0, c: column })];
    if (!cell) continue;
    cell.s = {
      font: { bold: true, color: { rgb: "FFFFFFFF" } },
      fill: { patternType: "solid", fgColor: { rgb: "FF1F4E78" } },
      alignment: { vertical: "center", horizontal: "center", wrapText: true },
    };
  }

  rows.forEach((row, rowOffset) => {
    const resultCell = worksheet[xlsx.utils.encode_cell({ r: rowOffset + 1, c: 9 })];
    if (!resultCell) return;
    const color = row?.status === "success"
      ? { fill: "FFE2F0D9", font: "FF375623" }
      : row?.status === "skipped"
        ? { fill: "FFDDEBF7", font: "FF1F4E78" }
        : { fill: "FFFCE4D6", font: "FFC00000" };
    resultCell.s = {
      font: { bold: true, color: { rgb: color.font } },
      fill: { patternType: "solid", fgColor: { rgb: color.fill } },
      alignment: { vertical: "center", horizontal: "center" },
    };
  });
}
