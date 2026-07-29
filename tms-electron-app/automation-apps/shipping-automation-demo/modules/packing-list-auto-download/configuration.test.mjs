import assert from "node:assert/strict";
import { resolvePackingListDownloadConcurrency } from "./workflow.mjs";
import {
  extendPackingListWait,
  PACKING_LIST_WAIT_EXTENSION_MS,
} from "./timing.mjs";

assert.equal(PACKING_LIST_WAIT_EXTENSION_MS, 1000);
assert.equal(extendPackingListWait(0), 1000);
assert.equal(extendPackingListWait(350), 1350);
assert.equal(extendPackingListWait("4500"), 5500);

assert.equal(resolvePackingListDownloadConcurrency(), 4);
assert.equal(resolvePackingListDownloadConcurrency({ downloadConcurrency: 1 }), 4);
assert.equal(resolvePackingListDownloadConcurrency({ downloadConcurrency: 4 }), 4);
assert.equal(resolvePackingListDownloadConcurrency({ downloadConcurrency: 8 }), 4);
assert.equal(resolvePackingListDownloadConcurrency({ downloadConcurrency: "invalid" }), 4);

console.log("packing-list-auto-download configuration tests passed");
