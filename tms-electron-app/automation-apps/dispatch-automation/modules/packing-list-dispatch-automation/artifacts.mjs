import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const RESULT_JSON_CONTENT_TYPE = "application/json";
const RESULT_EXCEL_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export async function persistGoodsDispatchApprovalArtifacts(options) {
  const {
    artifactsDir,
    result,
    runId,
    xlsx,
  } = options;
  if (!artifactsDir || !xlsx?.utils || typeof xlsx.write !== "function") {
    throw new Error("Dispatch 自动化无法生成结果文件：缺少 artifactsDir 或 xlsx 依赖。");
  }

  await mkdir(artifactsDir, { recursive: true });
  const safeRunId = sanitizeFileSegment(runId || result?.runId || "dispatch-approval");
  const resultJsonName = `${safeRunId}-dispatch-approval-result.json`;
  const resultExcelName = `${safeRunId}-dispatch-approval-result.xlsx`;
  const resultJsonPath = path.join(artifactsDir, resultJsonName);
  const resultExcelPath = path.join(artifactsDir, resultExcelName);

  await writeFile(resultJsonPath, JSON.stringify(result, null, 2), "utf8");
  await writeGoodsDispatchResultWorkbook(resultExcelPath, result, xlsx);

  return {
    archivedByCheckpoint: false,
    downloadUrls: {
      resultJsonUrl: `/artifacts/${resultJsonName}`,
      resultExcelUrl: `/artifacts/${resultExcelName}`,
    },
    files: [
      {
        fileName: resultExcelName,
        filePath: resultExcelPath,
        fileRole: "result_excel",
        contentType: RESULT_EXCEL_CONTENT_TYPE,
      },
      {
        fileName: resultJsonName,
        filePath: resultJsonPath,
        fileRole: "result_json",
        contentType: RESULT_JSON_CONTENT_TYPE,
      },
    ],
    resultExcelPath,
    resultJsonPath,
  };
}

export function buildGoodsDispatchResultWorkbookRows(result) {
  const groups = Array.isArray(result?.groupResults) ? result.groupResults : [];
  return groups.map((item) => ({
    "单号": String(item?.no || "").trim(),
    "是否点击validate": item?.found === false ? "" : formatClicked(item?.validateClicked),
    "是否点击approve": item?.found === false ? "" : formatClicked(item?.approveClicked),
  }));
}

async function writeGoodsDispatchResultWorkbook(targetPath, result, xlsx) {
  const workbook = xlsx.utils.book_new();
  const rows = buildGoodsDispatchResultWorkbookRows(result);
  const worksheet = xlsx.utils.json_to_sheet(rows, {
    header: ["单号", "是否点击validate", "是否点击approve"],
  });
  worksheet["!cols"] = [
    { wch: 28 },
    { wch: 20 },
    { wch: 20 },
  ];
  xlsx.utils.book_append_sheet(workbook, worksheet, "结果");
  const buffer = xlsx.write(workbook, {
    bookType: "xlsx",
    type: "buffer",
  });
  await writeFile(targetPath, buffer);
}

function formatClicked(value) {
  return value === true ? "是" : "否";
}

function sanitizeFileSegment(value) {
  return String(value || "dispatch-approval")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "dispatch-approval";
}
