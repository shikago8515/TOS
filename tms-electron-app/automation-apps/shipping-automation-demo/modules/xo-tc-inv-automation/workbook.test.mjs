import assert from "node:assert/strict";
import test from "node:test";

import { parseTcInvWorkbookPayload } from "./workbook.mjs";

function createFakeXlsx(rows) {
  return {
    read() {
      return {
        SheetNames: ["SOR"],
        Sheets: {
          SOR: {},
        },
      };
    },
    utils: {
      sheet_to_json() {
        return rows;
      },
    },
  };
}

test("parses Submission as the XO TC INV handover date", () => {
  const rows = [
    [],
    [],
    [],
    [],
    [],
    [],
    ["ZEQS", "Eqv Ocean Rate per CBM"],
    [],
    [
      "Submission",
      "LO",
      "Seller",
      "Factory Code",
      "Customer no.",
      "PO no.",
      "Inv No",
      "Charge Code",
      "Remark",
      "upcharge $ total",
      "Ticket No.",
    ],
    [
      "2026-07-08T00:00:00",
      "Cambodia",
      "",
      "3LP001",
      "",
      "0902793377",
      "17-07-26-1575",
      "ZEQS",
      "",
      1306.89,
      "",
    ],
  ];

  const result = parseTcInvWorkbookPayload(
    {
      fileBase64: Buffer.from("fake workbook").toString("base64"),
      fileName: "PO issue list IDD 06-JUL-26(1).xlsx",
    },
    { xlsx: createFakeXlsx(rows) },
  );

  assert.equal(result.firstInvoiceNumber, "17-07-26-1575");
  assert.equal(result.firstPoddDate, "2026-07-08");
  assert.equal(result.poddDatesByInvoice["17-07-26-1575"], "2026-07-08");
  assert.equal(result.adjustmentsByInvoice["17-07-26-1575"].chargeCode, "ZEQS");
  assert.equal(result.adjustmentsByInvoice["17-07-26-1575"].zeqsInputValue, "1306.89");
});

test("recognizes the uploaded SOR ZDOC amount instead of treating it as no-charge", () => {
  const rows = [
    ["SOR"],
    ["Note"],
    ["ZDOC", "$100 (PO qty per invoice less than 300PCs)"],
    [],
    [
      "Submission",
      "LO",
      "Seller",
      "Factory Code",
      "Customer no.",
      "PO no.",
      "Inv No",
      "Charge Code",
      "Remark",
      "upcharge $ total",
      "Ticket No.",
    ],
    ["2026-07-20", "Cambodia", "", "3LP001", "", "0902600236", "17-07-26-1718", "ZDOC", "", 100, ""],
    ["2026-07-20", "Cambodia", "", "3LP001", "", "0902600295", "", "", "", "", ""],
    ["2026-07-20", "Cambodia", "", "3LP001", "", "0902600250", "17-07-26-1719", "", "", "", ""],
  ];

  const result = parseTcInvWorkbookPayload(
    {
      fileBase64: Buffer.from("fake workbook").toString("base64"),
      fileName: "PO issue list IDD 0720_1of5.xlsx",
    },
    { xlsx: createFakeXlsx(rows) },
  );

  const chargedInvoice = result.adjustmentsByInvoice["17-07-26-1718"];
  assert.equal(chargedInvoice.hasZdocAmount, true);
  assert.equal(chargedInvoice.zdocInputValue, "100.00");
  assert.equal(chargedInvoice.noCharge, false);
  assert.equal(chargedInvoice.skipBuild, false);
  assert.deepEqual(chargedInvoice.chargeCodes, ["ZDOC"]);
  assert.deepEqual(chargedInvoice.poNumbers, ["0902600236", "0902600295"]);

  const emptyInvoice = result.adjustmentsByInvoice["17-07-26-1719"];
  assert.equal(emptyInvoice.noCharge, true);
  assert.equal(emptyInvoice.skipBuild, true);
});

test("aggregates ZADD ZDOC and ZEQS separately for one invoice", () => {
  const rows = [
    ["Inv No", "Charge Code", "upcharge $ total", "PO no.", "Submission"],
    ["INV-MULTI-001", "ZADD", 25.5, "PO-1", "2026-07-20"],
    ["", "ZDOC", 100, "PO-2", "2026-07-20"],
    ["", "ZEQS", 300.25, "PO-3", "2026-07-20"],
  ];

  const result = parseTcInvWorkbookPayload(
    {
      fileBase64: Buffer.from("fake workbook").toString("base64"),
      fileName: "multi-charge.xlsx",
    },
    { xlsx: createFakeXlsx(rows) },
  );
  const adjustments = result.adjustmentsByInvoice["INV-MULTI-001"];

  assert.deepEqual(adjustments.chargeCodes, ["ZADD", "ZDOC", "ZEQS"]);
  assert.equal(adjustments.zaddPlusOtherCostInputValue, "25.50");
  assert.equal(adjustments.zdocInputValue, "100.00");
  assert.equal(adjustments.zeqsInputValue, "300.25");
  assert.equal(adjustments.upchargeInputValue, "425.75");
  assert.equal(adjustments.noCharge, false);
});

test("stops before browser automation when a non-empty unsupported charge is present", () => {
  const rows = [
    ["Inv No", "Charge Code", "upcharge $ total"],
    ["INV-UNSUPPORTED-001", "ZEQT", 20],
  ];

  assert.throws(
    () => parseTcInvWorkbookPayload(
      {
        fileBase64: Buffer.from("fake workbook").toString("base64"),
        fileName: "unsupported-charge.xlsx",
      },
      { xlsx: createFakeXlsx(rows) },
    ),
    /未支持的费用类型：ZEQT.*避免漏加金额/,
  );
});

test("keeps the historical execution path tolerant when an invoice PODD is missing", () => {
  const rows = [
    ["Inv No", "Charge Code", "upcharge $ total", "PO no.", "Submission"],
    ["INV-MISSING-DATE-001", "ZEQS", 20, "PO-1", ""],
  ];

  const result = parseTcInvWorkbookPayload(
    {
      fileBase64: Buffer.from("fake workbook").toString("base64"),
      fileName: "missing-podd.xlsx",
    },
    { xlsx: createFakeXlsx(rows) },
  );

  assert.equal(result.invoiceNumbers[0], "INV-MISSING-DATE-001");
  assert.equal(Object.hasOwn(result, "validation"), false);
});

test("stops before browser automation when an invoice PODD is missing during preflight", () => {
  const rows = [
    ["Inv No", "Charge Code", "upcharge $ total", "PO no.", "Submission"],
    ["INV-MISSING-DATE-001", "ZEQS", 20, "PO-1", ""],
  ];

  assert.throws(
    () => parseTcInvWorkbookPayload(
      {
        fileBase64: Buffer.from("fake workbook").toString("base64"),
        fileName: "missing-podd.xlsx",
        preflightOnly: true,
      },
      { xlsx: createFakeXlsx(rows) },
    ),
    (error) => {
      assert.equal(error.statusCode, 400);
      assert.equal(error.code, "XO_TC_INV_WORKBOOK_VALIDATION_FAILED");
      assert.match(error.message, /发票 INV-MISSING-DATE-001 的交期不能为空/);
      assert.match(error.message, /任务尚未启动/);
      return true;
    },
  );
});
