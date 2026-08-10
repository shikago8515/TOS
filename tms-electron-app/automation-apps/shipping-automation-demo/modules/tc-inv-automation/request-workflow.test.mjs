import assert from "node:assert/strict";
import test from "node:test";
import {
  buildTcInvRequestAdjustmentOverrides,
  buildTcInvRequestDateOverrides,
  findTcInvInvoiceResolverLink,
  findTcInvRequestPdfUrl,
  verifyTcInvRequestAdjustmentFields,
} from "./request-workflow.mjs";

test("TC INV request mode maps an ISO PODD date to legacy FCR fields", () => {
  assert.deepEqual(buildTcInvRequestDateOverrides("2026-07-22"), {
    CommercialInvoice_reference__27_propertyValue_month: "7",
    CommercialInvoice_reference__27_propertyValue_day: "22",
    CommercialInvoice_reference__27_propertyValue_year: "2026",
    CommercialInvoice_reference__27_propertyValuefullString: "7/22/2026",
    CommercialInvoice_reference__27_propertyValue: "2026-07-22",
  });
});

test("TC INV request mode writes the same physical adjustment rows as click mode", () => {
  const fields = [2, 3, 4].map((index) => ({ name: `CommercialInvoice_adjustment__${index}_applyAs`, value: "" }));
  const overrides = buildTcInvRequestAdjustmentOverrides({
    hasZaddPlusOtherCostAmount: true,
    zaddPlusOtherCostInputValue: "12.34",
    hasZdocAmount: true,
    zdocInputValue: "5",
    hasZeqsAmount: false,
  }, fields);
  assert.equal(overrides.CommercialInvoice_adjustment__2_applyAs, "Fee");
  assert.equal(overrides.CommercialInvoice_adjustment__2_reason_code, "ZADD");
  assert.equal(overrides.CommercialInvoice_adjustment__2_amount_value, "12.34");
  assert.equal(overrides.CommercialInvoice_adjustment__3_reason_code, "ZDOC");
  assert.equal("CommercialInvoice_adjustment__4_applyAs" in overrides, false);
});

test("TC INV request mode selects the exact invoice resolver link", () => {
  const link = findTcInvInvoiceResolverLink([
    { text: "17-07-26-1716", href: "https://network.infornexus.com/en/trade/PageResolver?pageResolverType=InvoicePageResolver&destination=CommercialInvoice&originKey=1" },
    { text: "17-07-26-1717", href: "https://network.infornexus.com/en/trade/PageResolver?pageResolverType=InvoicePageResolver&destination=CommercialInvoice&originKey=2" },
  ], "17-07-26-1717");
  assert.equal(link.text, "17-07-26-1717");
});

test("TC INV request mode extracts dyncon PDF URL from legacy javascript wrapper", () => {
  const url = findTcInvRequestPdfUrl("", [{
    href: "javascript:rs('pdf', '/dyncon/?topicName=ADIDAS_CUSTOMS_INVOICE_PDF&rootId=123&renderType=PDF&type=CommercialInvoice&isHuman=true%27,%20750,%20480,%200);",
  }]);
  assert.equal(
    url,
    "/dyncon/?topicName=ADIDAS_CUSTOMS_INVOICE_PDF&rootId=123&renderType=PDF&type=CommercialInvoice&isHuman=true",
  );
});

test("TC INV request mode prefers the ADIDAS financial PDF over the customs placeholder", () => {
  const url = findTcInvRequestPdfUrl("", [
    { href: "javascript:rs('pdf', '/dyncon/?topicName=ADIDAS_CUSTOMS_INVOICE_PDF&rootId=123&pmId=1&renderType=PDF&type=CommercialInvoice&isHuman=true', 750, 480, 0);" },
    { href: "javascript:rs('pdf', '/dyncon/?topicName=ADIDAS_FINANCIAL_INVOICE_PDF&rootId=123&pmId=1&renderType=PDF&type=CommercialInvoice&isHuman=true', 750, 480, 0);" },
  ]);
  assert.equal(
    url,
    "/dyncon/?topicName=ADIDAS_FINANCIAL_INVOICE_PDF&rootId=123&pmId=1&renderType=PDF&type=CommercialInvoice&isHuman=true",
  );
});

test("TC INV request mode verifies fee values returned by the Build form", () => {
  const fields = [
    { name: "CommercialInvoice_adjustment__2_applyAs", value: "Fee" },
    { name: "CommercialInvoice_adjustment__2_reason_code", value: "ZADD" },
    { name: "CommercialInvoice_adjustment__2_amount_value", value: "539.00" },
  ];
  assert.equal(verifyTcInvRequestAdjustmentFields({
    hasZaddPlusOtherCostAmount: true,
    zaddPlusOtherCostInputValue: "$539",
  }, fields), true);
  assert.throws(() => verifyTcInvRequestAdjustmentFields({
    hasZaddPlusOtherCostAmount: true,
    zaddPlusOtherCostInputValue: "539",
  }, fields.map((field) => field.name.endsWith("_reason_code") ? { ...field, value: "" } : field)), /readback mismatch/i);
});

test("TC INV request mode verifies a persisted fee after Infor Nexus compacts it to row 1", () => {
  const fields = [
    { name: "CommercialInvoice_adjustment__1_applyAs", value: "Fee" },
    { name: "CommercialInvoice_adjustment__1_adjustmentReference", value: "ZADD" },
    { name: "CommercialInvoice_adjustment__1_reason_code", value: "ZADD" },
    { name: "CommercialInvoice_adjustment__1_amount_value", value: "539" },
    { name: "CommercialInvoice_adjustment__2_applyAs", value: "" },
  ];
  assert.equal(verifyTcInvRequestAdjustmentFields({
    hasZaddPlusOtherCostAmount: true,
    zaddPlusOtherCostInputValue: "539.00",
  }, fields), true);
});

test("TC INV request mode reuses an existing compacted adjustment row on retry", () => {
  const fields = [
    { name: "CommercialInvoice_adjustment__1_applyAs", value: "Fee" },
    { name: "CommercialInvoice_adjustment__1_adjustmentReference", value: "ZDOC" },
    { name: "CommercialInvoice_adjustment__1_reason_code", value: "ZDOC" },
    { name: "CommercialInvoice_adjustment__1_amount_value", value: "100" },
    { name: "CommercialInvoice_adjustment__2_applyAs", value: "" },
    { name: "CommercialInvoice_adjustment__3_applyAs", value: "" },
  ];
  const overrides = buildTcInvRequestAdjustmentOverrides({
    hasZdocAmount: true,
    zdocInputValue: "100.00",
  }, fields);
  assert.equal(overrides.CommercialInvoice_adjustment__1_applyAs, "Fee");
  assert.equal(overrides.CommercialInvoice_adjustment__1_reason_code, "ZDOC");
  assert.equal(overrides.CommercialInvoice_adjustment__1_amount_value, "100.00");
  assert.equal("CommercialInvoice_adjustment__3_applyAs" in overrides, false);
});
