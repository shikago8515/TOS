import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const desktopRoot = fileURLToPath(new URL("..", import.meta.url));
const moduleRoot = path.join(
  desktopRoot,
  "automation-apps/microsoft-login-n8n-demo"
);
const runtimeRoot = await mkdtemp(path.join(os.tmpdir(), "sap-btp-artifacts-"));
process.env.TMS_EXECUTOR_DISABLE_LISTEN = "1";
process.env.TMS_PLAYWRIGHT_DATA_DIR = runtimeRoot;

const server = await import(
  `${pathToFileURL(path.join(moduleRoot, "server.mjs")).href}?artifact-test=${Date.now()}`
);
const requireFromModule = createRequire(path.join(moduleRoot, "package.json"));
const requireFromDesktop = createRequire(path.join(desktopRoot, "package.json"));
const xlsx = requireFromModule("xlsx");
const exceljs = requireFromDesktop("exceljs");

test.after(async () => {
  await rm(runtimeRoot, { recursive: true, force: true });
});

test("PO Decision result filename uses Beijing date and the real Case Number", () => {
  const names = server.buildPoDecisionArtifactNames(
    [{ caseNumber: "GTS86340-1" }],
    new Date("2026-07-17T02:00:00.000Z")
  );
  assert.equal(names.resultFileName, "2026-07-17-GTS86340-1-结果.xlsx");
  assert.equal(names.failedFileName, "2026-07-17-GTS86340-1-失败数据.xlsx");
});

test("a successful run creates one concise result workbook and no failed workbook or JSON", async () => {
  const caseNumber = "GTS86340-1";
  const po = "4502136409";
  const rows = [{
    __rowNum__: 1,
    "Case Number": caseNumber,
    "Task Type": "Review Sub-Ticket Resolution",
    PO: po,
    Decision: "Accept",
  }];
  const readback = {
    complete: true,
    pageIdentity: { caseNumberVisible: true },
    tableInventory: {
      expectedPoCount: 1,
      pageParentPoCount: 1,
      expectedPos: [po],
      pageParentPos: [po],
      missingExpectedPos: [],
      complete: true,
    },
  };
  const result = {
    ok: true,
    inputFileName: "input.xlsx",
    taskCenter: {
      searchedCases: [{
        caseNumber,
        taskType: "Review Sub-Ticket Resolution",
        rowResults: [{
          rowIndex: 2,
          po,
          decision: "Accept",
          ok: true,
          selectionVerified: true,
          selectedDecision: "Accept",
          verificationMode: "decision-input-value",
          preSaveObservedDecision: "Accept",
          preSaveReadbackVerified: true,
          preSaveReadbackAttempts: 2,
          preSaveRepairAttempts: 1,
          attemptCount: 1,
          retryCount: 0,
        }],
        viewportBatchResults: [{
          batchNumber: 1,
          totalCount: 1,
          verifiedCount: 1,
          expansionVerified: true,
          selectionComplete: true,
          complete: true,
          failedPos: [],
          preparation: {
            expansionVerification: {
              requestedCount: 1,
              verifiedCount: 1,
            },
          },
        }],
        preSaveReadback: readback,
        saveResult: { clicked: true, verified: true },
      }],
    },
  };

  const artifacts = await server.persistPoDecisionRunArtifacts(
    result,
    rows,
    "artifact-success-test",
    { fileName: "input.xlsx" }
  );

  assert.match(artifacts.resultFileName, /^\d{4}-\d{2}-\d{2}-GTS86340-1-结果\.xlsx$/);
  assert.equal(artifacts.failedRowCount, 0);
  assert.equal(artifacts.failedRowsFileName, "");
  assert.equal(artifacts.downloadUrls.failedRowsExcelUrl, "");
  assert.equal(Object.keys(artifacts.downloadUrls).some((key) => /json|csv/i.test(key)), false);

  const files = await readdir(path.join(runtimeRoot, "run-artifacts"));
  assert.deepEqual(files.filter((name) => name.endsWith(".json")), []);
  assert.deepEqual(files.filter((name) => name.includes("失败数据")), []);
  assert.deepEqual(files.filter((name) => name.endsWith(".xlsx")), [artifacts.resultFileName]);

  const workbook = xlsx.readFile(artifacts.resultExcelPath, { cellStyles: true });
  assert.deepEqual(workbook.SheetNames, [
    "执行汇总",
    "执行结果",
    "A-Review Sub-Ticket Resolution",
  ]);
  const summaryRows = xlsx.utils.sheet_to_json(workbook.Sheets["执行汇总"], {
    header: 1,
    defval: "",
  });
  assert.equal(summaryRows[0][0], "SAP BTP Ticket 执行汇总");
  assert.equal(summaryRows[1][1], "全部完成");
  assert.deepEqual(summaryRows[4].slice(0, 4), [1, 1, 0, 1]);
  const styledWorkbook = new exceljs.Workbook();
  await styledWorkbook.xlsx.readFile(artifacts.resultExcelPath);
  assert.equal(
    styledWorkbook.getWorksheet("执行汇总").getCell("B2").fill.fgColor.argb,
    "FFE2F0D9"
  );
  const executionRows = xlsx.utils.sheet_to_json(workbook.Sheets["执行结果"], {
    header: 1,
    defval: "",
  });
  assert.deepEqual(executionRows[0], [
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
  assert.equal(executionRows[1][1], caseNumber);
  assert.equal(String(executionRows[1][2]), po);
  assert.equal(executionRows[1][5], "成功");
  assert.equal(executionRows[1][6], "成功");
  assert.equal(executionRows[1][7], 2);

  const taskTypeRows = xlsx.utils.sheet_to_json(
    workbook.Sheets["A-Review Sub-Ticket Resolution"],
    { header: 1, defval: "" }
  );
  assert.equal(taskTypeRows.length, 2);
  assert.equal(taskTypeRows[1][1], caseNumber);
  assert.equal(taskTypeRows[1][2], "Review Sub-Ticket Resolution");
  assert.equal(String(taskTypeRows[1][3]), po);
  assert.equal(taskTypeRows[1][9], "成功");

  const resolved = server.resolveArtifactDownload(artifacts.downloadUrls.resultExcelUrl);
  assert.equal(resolved?.downloadName, artifacts.resultFileName);
  assert.equal(resolved?.filePath, artifacts.resultExcelPath);
});

test("a mixed run keeps the completed Ticket successful and records only the missing Ticket", async () => {
  const completedCase = "10734443";
  const missingCase = "10734520";
  const missingReason =
    `Task Center 连续搜索 3 次仍未找到 Case ${missingCase}；` +
    "请确认任务是否分配给当前账号，或是否属于当前筛选的 Task Type。";
  const rows = [
    {
      __rowNum__: 1,
      "Case Number": completedCase,
      "Task Type": "Provide Feedback",
      Decision: "Reject",
    },
    {
      __rowNum__: 2,
      "Case Number": missingCase,
      Decision: "Reject",
    },
  ];
  const result = {
    ok: false,
    inputFileName: "ticket-decision.xlsx",
    taskCenter: {
      batchStatus: "partial",
      completedRowCount: 1,
      failedRowCount: 1,
      searchedCases: [
        {
          caseNumber: completedCase,
          taskType: "Provide Feedback",
          rowResults: [{
            rowIndex: 2,
            decision: "Reject",
            taskType: "Provide Feedback",
            interactionMode: "provide-feedback-reject",
            ok: true,
            selectionVerified: true,
            selectedDecision: "Reject",
            preSaveObservedDecision: "Reject",
            preSaveReadbackVerified: true,
            attemptCount: 1,
            retryCount: 0,
          }],
          saveResult: { clicked: true, verified: true },
        },
        {
          caseNumber: missingCase,
          searchFailed: true,
          searchAttempts: 3,
          failureCode: "TASK_CENTER_CASE_NOT_FOUND",
          rowResults: [{
            rowIndex: 3,
            decision: "Reject",
            ok: false,
            skipped: true,
            attemptCount: 3,
            retryCount: 2,
            error: missingReason,
          }],
          saveResult: { clicked: false, skipped: true, verified: false, error: missingReason },
        },
      ],
    },
  };

  const artifacts = await server.persistPoDecisionRunArtifacts(
    result,
    rows,
    "artifact-partial-test",
    { fileName: "ticket-decision.xlsx" }
  );

  assert.equal(artifacts.failedRowCount, 1);
  assert.equal(result.batchSummary.batchStatus, "partial");
  assert.equal(result.batchSummary.totalTicketCount, 2);
  assert.equal(result.batchSummary.completedTicketCount, 1);
  assert.equal(result.batchSummary.incompleteTicketCount, 1);

  const workbook = xlsx.readFile(artifacts.resultExcelPath, { cellStyles: true });
  assert.deepEqual(workbook.SheetNames, [
    "执行汇总",
    "执行结果",
    "A-Provide Feedback",
  ]);
  const summaryRows = xlsx.utils.sheet_to_json(workbook.Sheets["执行汇总"], {
    header: 1,
    defval: "",
  });
  assert.equal(summaryRows[1][1], "部分完成");
  assert.deepEqual(summaryRows[4].slice(0, 4), [2, 1, 1, 0.5]);
  assert.equal(String(summaryRows[8][0]), missingCase);
  assert.equal(summaryRows[8][3], "未完成");
  assert.equal(summaryRows[8][4], 3);
  assert.match(summaryRows[8][5], /连续搜索 3 次仍未找到/);
  const styledWorkbook = new exceljs.Workbook();
  await styledWorkbook.xlsx.readFile(artifacts.resultExcelPath);
  assert.equal(
    styledWorkbook.getWorksheet("执行汇总").getCell("B2").fill.fgColor.argb,
    "FFFFE699"
  );
  assert.equal(
    styledWorkbook.getWorksheet("执行汇总").getCell("F9").fill.fgColor.argb,
    "FFFCE4D6"
  );
  assert.equal(
    styledWorkbook.getWorksheet("执行结果").getCell("G2").fill.fgColor.argb,
    "FFE2F0D9"
  );
  assert.equal(
    styledWorkbook.getWorksheet("执行结果").getCell("G3").fill.fgColor.argb,
    "FFFCE4D6"
  );

  const executionRows = xlsx.utils.sheet_to_json(workbook.Sheets["执行结果"], {
    header: 1,
    defval: "",
  });
  assert.equal(executionRows[1][1], completedCase);
  assert.equal(executionRows[1][6], "成功");
  assert.equal(executionRows[2][1], missingCase);
  assert.equal(executionRows[2][6], "失败");
  assert.match(executionRows[2][8], /连续搜索 3 次仍未找到/);
});
