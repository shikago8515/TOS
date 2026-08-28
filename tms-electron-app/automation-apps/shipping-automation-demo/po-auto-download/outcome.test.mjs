import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { summarizePoAutoDownloadOutcome } from "./outcome.mjs";
import {
  buildInvoicePdfFileName,
  filterPoAutoDownloadRetryRows,
  findValidExistingInvoicePdf,
} from "./po-auto-download.mjs";

test("does not count rows skipped before download as failures", () => {
  const outcome = summarizePoAutoDownloadOutcome(
    [{ rowIndex: 2 }, { rowIndex: 3 }],
    [{ ok: true }, { ok: true }],
  );

  assert.deepEqual(outcome, {
    activeCount: 2,
    downloadedPoCount: 2,
    failedPoCount: 0,
    ok: true,
    statusCode: 200,
  });
});

test("reports partial completion when an active Invoice fails", () => {
  const outcome = summarizePoAutoDownloadOutcome(
    [{ rowIndex: 2 }, { rowIndex: 3 }, { rowIndex: 4 }],
    [{ ok: true }, { ok: false }, { ok: true }],
  );

  assert.equal(outcome.downloadedPoCount, 2);
  assert.equal(outcome.failedPoCount, 1);
  assert.equal(outcome.ok, false);
  assert.equal(outcome.statusCode, 207);
});

test("treats a workbook with no active or new Invoice rows as fully skipped", () => {
  const outcome = summarizePoAutoDownloadOutcome([], []);

  assert.equal(outcome.failedPoCount, 0);
  assert.equal(outcome.ok, true);
  assert.equal(outcome.statusCode, 200);
});

test("filters a retry request to only the failed workbook rows", () => {
  const rows = [
    { rowIndex: 2, invoiceNumber: "INV-1" },
    { rowIndex: 3, invoiceNumber: "INV-2" },
    { rowIndex: 4, invoiceNumber: "INV-3" },
  ];

  assert.deepEqual(
    filterPoAutoDownloadRetryRows(rows, {
      retryOnly: true,
      retryItems: [
        { rowIndex: 3, invoiceNumber: "INV-2" },
        { rowIndex: 4, invoiceNumber: "INV-3" },
      ],
    }),
    rows.slice(1),
  );
});

test("rejects retry items that no longer match the uploaded workbook", () => {
  const rows = [
    { rowIndex: 2, invoiceNumber: "INV-1" },
    { rowIndex: 3, invoiceNumber: "INV-2" },
  ];

  assert.throws(
    () => filterPoAutoDownloadRetryRows(rows, {
      retryOnly: true,
      retryItems: [{ rowIndex: 3, invoiceNumber: "INV-OTHER" }],
    }),
    /no longer matches Invoice/,
  );
});

test("rejects a retry request when any requested workbook row is missing", () => {
  const rows = [{ rowIndex: 2, invoiceNumber: "INV-1" }];

  assert.throws(
    () => filterPoAutoDownloadRetryRows(rows, {
      retryOnly: true,
      retryItems: [
        { rowIndex: 2, invoiceNumber: "INV-1" },
        { rowIndex: 3, invoiceNumber: "INV-2" },
      ],
    }),
    /row 3 was not found/,
  );
});

test("reuses an existing valid canonical Invoice PDF but rejects a damaged file", async () => {
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), "tos-po-retry-"));
  const pdfPath = path.join(tempDirectory, "TC Invoice INV-1.pdf");
  try {
    await writeFile(pdfPath, Buffer.from("%PDF-1.7\nexisting invoice\n%%EOF\n"));
    const existing = await findValidExistingInvoicePdf(tempDirectory, "INV-1");
    assert.equal(existing.filePath, pdfPath);
    assert.equal(existing.size, 32);

    await writeFile(pdfPath, Buffer.from("%PDF-1.7\npartial download without trailer"));
    assert.equal(await findValidExistingInvoicePdf(tempDirectory, "INV-1"), null);
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
});

test("adds a stable hash when unsafe Invoice values would collide as file names", () => {
  const slashName = buildInvoicePdfFileName("INV/1");
  const colonName = buildInvoicePdfFileName("INV:1");

  assert.notEqual(slashName, colonName);
  assert.match(slashName, /^TC Invoice INV_1-[a-f0-9]{10}\.pdf$/);
  assert.match(colonName, /^TC Invoice INV_1-[a-f0-9]{10}\.pdf$/);
});
