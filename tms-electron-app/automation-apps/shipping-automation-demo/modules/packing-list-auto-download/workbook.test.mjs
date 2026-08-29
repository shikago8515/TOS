import assert from "node:assert/strict";

import { validatePackingListWorkbookPayload } from "./workbook.mjs";

const workbook = validatePackingListWorkbookPayload({
  fileName: "packing-list-source.xlsm",
  fileBase64: Buffer.from("macro-enabled workbook").toString("base64"),
}, {
  normalizeUploadFileName: (body) => body.fileName,
  xlsx: {
    read: () => ({
      SheetNames: ["Packing List"],
      Sheets: { "Packing List": {} },
    }),
    utils: {
      sheet_to_json: () => [{ "Invoice#": "INV-001", "PO Number": "PO-001" }],
    },
  },
});

assert.equal(workbook.inputFileName, "packing-list-source.xlsm");
assert.deepEqual(workbook.poNumbers, ["PO-001"]);
assert.deepEqual(workbook.groups.map((group) => group.no), ["INV-001"]);
