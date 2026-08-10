import assert from "node:assert/strict";
import test from "node:test";
import {
  applyInforNexusFormOverrides,
  encodeInforNexusFormFields,
} from "./infornexus-request-session.mjs";

test("request form overrides preserve untouched duplicate fields", () => {
  const fields = applyInforNexusFormOverrides([
    { name: "Order", value: "1" },
    { name: "Order", value: "2" },
    { name: "userAction", value: "" },
    { name: "step", value: "" },
  ], { userAction: "validate", step: "Review" });
  assert.deepEqual(fields, [
    { name: "Order", value: "1" },
    { name: "Order", value: "2" },
    { name: "userAction", value: "validate" },
    { name: "step", value: "Review" },
  ]);
});

test("request form encoding preserves leading zeroes and duplicate names", () => {
  assert.equal(
    encodeInforNexusFormFields([
      { name: "poNo", value: "0902792857" },
      { name: "Order", value: "1" },
      { name: "Order", value: "2" },
    ]),
    "poNo=0902792857&Order=1&Order=2",
  );
});
