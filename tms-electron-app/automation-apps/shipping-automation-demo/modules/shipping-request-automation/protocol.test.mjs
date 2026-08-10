import assert from "node:assert/strict";
import test from "node:test";
import {
  buildChangeEquipmentUpdate,
  buildCreateShipmentQuery,
  buildCreateShipmentQueryByPo,
  buildCreateShipmentUpdate,
  buildShipmentScanQuery,
  extractPackByScanSessionToken,
  findPackingManifestKey,
  isPackByScanUpdateSuccessful,
  summarizePackByScanBootstrap,
} from "./protocol.mjs";

test("PackByScan bootstrap token is extracted without exposing it in diagnostics", () => {
  const source = 'window.bootstrap={"sToken":"private-token-123456789","module":"PackByScan"};';
  assert.equal(extractPackByScanSessionToken(source), "private-token-123456789");
  const summary = summarizePackByScanBootstrap(source);
  assert.equal(summary.hasSTokenMarker, true);
  assert.doesNotMatch(summary.excerpt, /private-token/);
});

test("PackByScan token is extracted from TradeCard bootstrap assignments", () => {
  const source = '__TC_djb.userData = "public";\n__TC_djb.sessionToken = "private-session-token";';
  assert.equal(extractPackByScanSessionToken(source), "private-session-token");
  const assignments = summarizePackByScanBootstrap(source).assignments;
  assert.deepEqual(assignments.map(({ name, valueLength }) => ({ name, valueLength })), [
    { name: "userData", valueLength: 6 },
    { name: "sessionToken", valueLength: 21 },
  ]);
});

test("shipping request scan query preserves PO leading zeroes", () => {
  const query = buildShipmentScanQuery("0902792857");
  assert.equal(query.poNum, "0902792857");
  assert.equal(query.task, "shipUnScan");
});

test("shipping request change equipment payload is built from query revisions", () => {
  const payload = buildChangeEquipmentUpdate({
    queryResult: { $c: [{
      $t: "CartonRangeJM",
      $k: 123,
      count: 2,
      modifyRevision: 31,
      lpnFrom: "001",
      lpnTo: "002",
      lpnSerialFrom: 1,
      lpnSerialTo: 2,
      capabilityLkUp: "cap",
      metadata: { bits: {}, facts: { OLD: { yes: "0" } }, adjs: {} },
    }] },
  }, "3335", { updateId: 88 });
  const update = payload.$c[0];
  assert.equal(update.updateId, 88);
  assert.equal(update.updateTask, 19);
  assert.equal(update.updateEntry.$c[0].updatedAt, 31);
  assert.deepEqual(update.updateEntry.$c[0].metadata.facts.EQUPMENTNUM, { 3335: "0-1" });
});

test("shipping request create payload is built from equipment query IDs", () => {
  const query = buildCreateShipmentQuery("3335");
  assert.equal(query.task, "manifest");
  assert.equal(query.equipmentRef, "3335");
  const payload = buildCreateShipmentUpdate({
    queryResult: { $c: [{
      $t: "EquipmentJM",
      poNums: "0902792849",
      cleanPlanRef: "plan",
      execEquipment: { $c: [{ execEquipmentUID: 11, packingExecUID: 22, cleanPlanRef: "plan" }] },
    }] },
  }, ["0902792849"], { updateId: 99 });
  assert.equal(payload.$c[0].updateId, 99);
  assert.equal(payload.$c[0].updateTask, 4);
  assert.deepEqual(payload.$c[0].updateEntry.$c[0], {
    $t: "PackingManifestCreateEntryJM",
    refId: 11,
    execEquipment: {
      $t: "ExecutionEquipmentJM",
      execEquipmentUID: 11,
      packingExecUID: 22,
      cleanPlanRef: "plan",
    },
    customGrouping: null,
    poNums: "0902792849",
  });
});

test("shipping request create fallback queries one exact PO without an equipment filter", () => {
  assert.deepEqual(buildCreateShipmentQueryByPo("0902792853"), {
    ...buildCreateShipmentQuery(""),
    poNum: "0902792853",
    equipmentRef: null,
  });
});

test("shipping request protocol recognizes success and manifest keys", () => {
  assert.equal(isPackByScanUpdateSuccessful({ $s: 200, conflictCount: 0 }), true);
  assert.equal(findPackingManifestKey({ redirectUrl: "/en/trade/PackingManifest?key=589513054818" }), "589513054818");
  assert.equal(findPackingManifestKey({ packingManifestUID: 589513054818 }), "589513054818");
});
