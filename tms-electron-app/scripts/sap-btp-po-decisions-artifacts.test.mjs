import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import test from "node:test";

const executorRoot = path.resolve(
  "tms-electron-app/automation-apps/microsoft-login-n8n-demo"
);
const require = createRequire(path.join(executorRoot, "package.json"));
const xlsx = require("../playwright-console/node_modules/xlsx");

process.env.TMS_EXECUTOR_DISABLE_LISTEN = "1";
const { exportFailedRowsToXlsx } = await import(
  "../automation-apps/microsoft-login-n8n-demo/server.mjs"
);

test("failed workbook keeps the original schema and only includes failed source rows", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "tos-po-decision-artifacts-"));
  try {
    const sourceWorkbook = xlsx.utils.book_new();
    const sourceSheet = xlsx.utils.aoa_to_sheet([
      ["Case Number", "PO", "Decision"],
      ["GTS-1", "0000000001", "Reject"],
      ["GTS-2", "0000000002", "Resolved"],
      ["GTS-3", "0000000003", "Reject"],
    ]);
    sourceSheet["!cols"] = [{ wch: 18 }, { wch: 14 }, { wch: 12 }];
    sourceSheet["!autofilter"] = { ref: "A1:C4" };
    xlsx.utils.book_append_sheet(sourceWorkbook, sourceSheet, "Ticket");
    xlsx.utils.book_append_sheet(
      sourceWorkbook,
      xlsx.utils.aoa_to_sheet([["Template Version", "1.0"]]),
      "Instructions"
    );
    const sourceBuffer = xlsx.write(sourceWorkbook, { type: "buffer", bookType: "xlsx" });
    const outputPath = path.join(tempDir, "failed.xlsx");

    await exportFailedRowsToXlsx(
      [{ rowIndex: 3 }, { rowIndex: 4 }],
      outputPath,
      { fileBase64: sourceBuffer.toString("base64"), sheetName: "Ticket" }
    );

    const output = xlsx.read(await readFile(outputPath), { type: "buffer", cellStyles: true });
    assert.deepEqual(output.SheetNames, ["Ticket", "Instructions"]);
    assert.deepEqual(
      xlsx.utils.sheet_to_json(output.Sheets.Ticket, { header: 1, raw: false }),
      [
        ["Case Number", "PO", "Decision"],
        ["GTS-2", "0000000002", "Resolved"],
        ["GTS-3", "0000000003", "Reject"],
      ]
    );
    assert.deepEqual(
      xlsx.utils.sheet_to_json(output.Sheets.Instructions, { header: 1, raw: false }),
      [["Template Version", "1.0"]]
    );
    assert.equal(output.Sheets.Ticket["!autofilter"].ref, "A1:C3");
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});
