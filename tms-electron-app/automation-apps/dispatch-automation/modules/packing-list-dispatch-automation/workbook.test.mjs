import assert from "node:assert/strict";

import { validatePackingListWorkbookPayload } from "./workbook.mjs";

const workbook = validatePackingListWorkbookPayload({
  fileName: "dispatch-source.xlsm",
  fileBase64: Buffer.from("macro-enabled workbook").toString("base64"),
}, {
  normalizeUploadFileName: (body) => body.fileName,
  xlsx: {
    read: () => ({
      SheetNames: ["Dispatch"],
      Sheets: { Dispatch: {} },
    }),
    utils: {
      sheet_to_json: () => [{ "inv number": "INV-001", "PO NUMBER": "PO-001" }],
    },
  },
});

assert.equal(workbook.inputFileName, "dispatch-source.xlsm");
assert.deepEqual(workbook.poNumbers, ["PO-001"]);
assert.deepEqual(workbook.groups.map((group) => group.no), ["INV-001"]);
