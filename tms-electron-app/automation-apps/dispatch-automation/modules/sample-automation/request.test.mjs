import assert from "node:assert/strict";
import test from "node:test";

import {
  normalizeSamplePdfPoRows,
  prepareSampleAutomationRequest,
} from "./request.mjs";

test("sample-only workbook mapping reads No. of Carton without changing the shared VENT parser", () => {
  const rows = normalizeSamplePdfPoRows([
    {
      poNo: "0902806223",
      cartons: "",
      issueDate: "2026-07-23",
      invoiceNumber: "INV-1111",
      originalRow: {
        "Purchase Order": "0902806223",
        "Change Equipment ID": "1111",
        "No. of Carton": "3",
      },
    },
    {
      poNo: "0902806246",
      cartons: "",
      originalRow: {
        "Purchase Order": "0902806246",
        "Change Equipment ID": "1111",
        "No. of Carton": "",
      },
    },
  ]);

  assert.deepEqual(rows.map((row) => row.cartons), ["3", ""]);
  assert.equal(rows[0].issueDate, "2026-07-23");
  assert.equal(rows[0].invoiceNumber, "INV-1111");
});

test("PDF summary request keeps its own input mode and local checkpoint context", () => {
  let extractOptions = null;
  const request = prepareSampleAutomationRequest({
    inputMode: "pdf-summary",
    checkpointEnabled: true,
    backendBaseUrl: "http://127.0.0.1:8000",
    backendRunId: "run-1",
    batchId: "batch-1",
    attemptId: "attempt-1",
    resumeMode: "new",
  }, {
    createShippingPreviewPdfRunDirectory: () => "",
    extractPoRowsFromWorkbookPayload: (_body, options) => {
      extractOptions = options;
      return [{
        poNo: "0902806223",
        changeEquipmentId: "1111",
        cartons: "",
        issueDate: "2026-07-23",
        invoiceNumber: "INV-1111",
        rowIndex: 2,
        originalRow: { "No. of Carton": "3" },
      }];
    },
    normalizeUploadFileName: () => "summary.xlsx",
    resolveCredentials: () => ({ username: "user", password: "password" }),
    resolveRunHeadless: () => true,
    resolveShippingPreviewPdfDownloadDirectory: () => "",
    shouldDownloadPreviewPdf: () => false,
  });

  assert.equal(request.inputMode, "pdf-summary");
  assert.equal(request.poRows[0].cartons, "3");
  assert.deepEqual(extractOptions, { isXinlongtaiWorkbook: false });
  assert.equal(Object.hasOwn(request, "validation"), false);
  assert.deepEqual(request.checkpoint, {
    enabled: true,
    backendBaseUrl: "http://127.0.0.1:8000",
    batchId: "batch-1",
    attemptId: "attempt-1",
    runId: "run-1",
    mode: "new",
  });
});
