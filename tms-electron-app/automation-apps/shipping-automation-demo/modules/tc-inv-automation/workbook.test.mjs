import assert from "node:assert/strict";
import test from "node:test";

import { parseTcInvWorkbookPayload } from "./workbook.mjs";

function parseRows(rows, bodyOverrides = {}) {
  return parseTcInvWorkbookPayload(
    {
      fileBase64: Buffer.from("fake TC INV workbook").toString("base64"),
      fileName: "tc-inv.xlsx",
      ...bodyOverrides,
    },
    {
      xlsx: {
        read() {
          return {
            SheetNames: ["1L8006"],
            Sheets: { "1L8006": {} },
          };
        },
        utils: {
          sheet_to_json() {
            return rows;
          },
        },
      },
    },
  );
}

test("combines ZADD and the historical OTHER column for one invoice", () => {
  const result = parseRows([
    { "Invoice#": "10-07-26-0901", ZADD: "$10.10", OTHER: "$2.25", PODD: "2026-07-15" },
    { "Invoice#": "", ZADD: "$5.05", OTHER: "$1.15", PODD: "" },
    { "Invoice#": "TOTAL", ZADD: "$15.15", OTHER: "$3.40", PODD: "" },
  ]);

  assert.deepEqual(result.adjustmentsByInvoice["10-07-26-0901"], {
    zaddAmount: 15.15,
    hasZaddAmount: true,
    otherCostAmount: 3.4,
    hasOtherCostAmount: true,
    zaddPlusOtherCostAmount: 18.55,
    zaddPlusOtherCostInputValue: "18.55",
    hasZaddPlusOtherCostAmount: true,
    zdocAmount: 0,
    zdocInputValue: "",
    hasZdocAmount: false,
    zeqsAmount: 0,
    zeqsInputValue: "",
    hasZeqsAmount: false,
  });
});

test("recognizes qualified ZADD headers and prefers the non-empty matching column", () => {
  const result = parseRows([
    {
      "Invoice#": "10-07-26-0902",
      ZADD: "",
      "ZADD Amount (USD)": "1,234.56 USD",
      "Other Cost (USD)": "10.00",
      PODD: "2026-07-15",
    },
    {
      "Invoice#": "Grand Total:",
      ZADD: "",
      "ZADD Amount (USD)": "1,234.56 USD",
      "Other Cost (USD)": "10.00",
    },
  ]);

  const adjustment = result.adjustmentsByInvoice["10-07-26-0902"];
  assert.equal(adjustment.zaddAmount, 1234.56);
  assert.equal(adjustment.otherCostAmount, 10);
  assert.equal(adjustment.zaddPlusOtherCostInputValue, "1244.56");
  assert.equal(adjustment.hasZaddPlusOtherCostAmount, true);
});

test("uses a Grand Total row once instead of adding detail and total together", () => {
  const result = parseRows([
    { "Invoice#": "10-07-26-0903", "ZADD USD": "20.00", PODD: "2026-07-15" },
    { "Invoice#": "", "ZADD USD": "30.00" },
    { "Invoice#": "Grand Total", "ZADD USD": "50.00" },
  ]);

  const adjustment = result.adjustmentsByInvoice["10-07-26-0903"];
  assert.equal(adjustment.zaddAmount, 50);
  assert.equal(adjustment.zaddPlusOtherCostInputValue, "50.00");
});

test("keeps ZADD, ZDOC and ZEQS totals isolated across adjacent invoices", () => {
  const result = parseRows([
    { "Invoice#": "10-07-26-0904", ZADD: "10", ZDOC: "", ZEQS: "", PODD: "2026-07-15" },
    { "Invoice#": "TOTAL", ZADD: "10", ZDOC: "", ZEQS: "" },
    { "Invoice#": "10-07-26-0905", ZADD: "", ZDOC: "20", ZEQS: "30", PODD: "2026-07-16" },
    { "Invoice#": "TOTAL", ZADD: "", ZDOC: "20", ZEQS: "30" },
  ]);

  assert.equal(result.adjustmentsByInvoice["10-07-26-0904"].zaddPlusOtherCostInputValue, "10.00");
  assert.equal(result.adjustmentsByInvoice["10-07-26-0904"].zdocInputValue, "");
  assert.equal(result.adjustmentsByInvoice["10-07-26-0905"].zaddPlusOtherCostInputValue, "");
  assert.equal(result.adjustmentsByInvoice["10-07-26-0905"].zdocInputValue, "20.00");
  assert.equal(result.adjustmentsByInvoice["10-07-26-0905"].zeqsInputValue, "30.00");
});

test("parses 500 invoices with qualified amount headers", () => {
  const rows = Array.from({ length: 500 }, (_, index) => ({
    "Invoice#": `INV-${String(index + 1).padStart(4, "0")}`,
    PODD: "2026-07-15",
    "ZADD Amount (USD)": String(index + 1),
    "Other Cost USD": "0.50",
    "ZDOC Charges": "2.00",
    "ZEQS Value": "3.25",
  }));
  const result = parseRows(rows);

  assert.equal(result.invoiceNumbers.length, 500);
  for (let index = 0; index < 500; index += 1) {
    const invoiceNumber = `INV-${String(index + 1).padStart(4, "0")}`;
    const adjustment = result.adjustmentsByInvoice[invoiceNumber];
    assert.equal(adjustment.zaddPlusOtherCostInputValue, (index + 1.5).toFixed(2));
    assert.equal(adjustment.zdocInputValue, "2.00");
    assert.equal(adjustment.zeqsInputValue, "3.25");
  }
});

test("keeps the historical execution path tolerant when an invoice PODD is missing", () => {
  const result = parseRows([
    { "Invoice#": "10-07-26-0999", ZADD: "10", PODD: "" },
  ]);

  assert.equal(result.invoiceNumbers[0], "10-07-26-0999");
  assert.equal(Object.hasOwn(result, "validation"), false);
});

test("blocks an invoice whose PODD is missing during preflight", () => {
  assert.throws(
    () => parseRows([
      { "Invoice#": "10-07-26-0999", ZADD: "10", PODD: "" },
    ], { preflightOnly: true }),
    (error) => {
      assert.equal(error.statusCode, 400);
      assert.equal(error.code, "TC_INV_WORKBOOK_VALIDATION_FAILED");
      assert.match(error.message, /发票 10-07-26-0999 的交期不能为空/);
      assert.match(error.message, /任务尚未启动/);
      return true;
    },
  );
});
