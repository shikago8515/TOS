import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const projectRoot = path.resolve(".");
const moduleRoot = path.join(
  projectRoot,
  "tms-electron-app/automation-apps/microsoft-login-n8n-demo"
);
const runtimeRoot = await mkdtemp(path.join(os.tmpdir(), "sap-btp-artifacts-"));
process.env.TMS_EXECUTOR_DISABLE_LISTEN = "1";
process.env.TMS_PLAYWRIGHT_DATA_DIR = runtimeRoot;

const server = await import(
  `${pathToFileURL(path.join(moduleRoot, "server.mjs")).href}?artifact-test=${Date.now()}`
);
const requireFromModule = createRequire(path.join(moduleRoot, "package.json"));
const xlsx = requireFromModule("xlsx");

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

  const workbook = xlsx.readFile(artifacts.resultExcelPath);
  assert.deepEqual(workbook.SheetNames, [
    "执行结果",
    "A-Review Sub-Ticket Resolution",
  ]);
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
