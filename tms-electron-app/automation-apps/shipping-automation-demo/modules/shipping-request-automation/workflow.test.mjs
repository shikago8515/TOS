import assert from "node:assert/strict";
import test from "node:test";
import {
  buildRequestCartonRangeCheck,
  collectShippingRequestBatches,
} from "./workflow.mjs";

test("shipping request batches preserve sea PO numbers and group equipment", () => {
  const batches = collectShippingRequestBatches([
    { rowIndex: 2, poNo: "0902792849", changeEquipmentId: "3335", cartons: "10" },
    { rowIndex: 3, poNo: "0902792848", changeEquipmentId: "3335", cartons: "12" },
  ]);
  assert.equal(batches.length, 1);
  assert.deepEqual(batches[0].poNos, ["0902792849", "0902792848"]);
});

test("shipping request carton range check compares RPC range counts", () => {
  const result = buildRequestCartonRangeCheck(
    { rowIndex: 2, poNo: "0902792857", cartons: "6" },
    [{ count: 2 }, { count: 3 }, { count: 1 }],
  );
  assert.equal(result.rangeMatched, true);
  assert.deepEqual(result.browserRangeValues, ["1-2", "3-5", "6"]);
  assert.equal(result.browserUniqueCartonCount, 6);
});
