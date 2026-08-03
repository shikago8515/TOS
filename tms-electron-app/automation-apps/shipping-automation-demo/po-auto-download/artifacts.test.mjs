import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { persistPoAutoDownloadArtifacts } from "./artifacts.mjs";

test("copies downloaded Invoice PDFs into executor artifacts for backend archiving", async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "tos-po-artifacts-"));
  const downloadDirectory = path.join(tempRoot, "downloads");
  const artifactsDir = path.join(tempRoot, "artifacts");
  const sourcePdfPath = path.join(downloadDirectory, "TC Invoice 88001.pdf");
  const pdfBytes = Buffer.from("%PDF-invoice-88001");
  await mkdir(downloadDirectory, { recursive: true });
  await writeFile(sourcePdfPath, pdfBytes);

  const result = {
    runId: "run-88",
    ok: true,
    invoiceResults: [{
      ok: true,
      rowIndex: 2,
      invoiceNumber: "88001",
      fileName: "TC Invoice 88001.pdf",
      filePath: sourcePdfPath,
      size: pdfBytes.length,
    }],
  };

  try {
    const artifacts = await persistPoAutoDownloadArtifacts({
      artifactsDir,
      result,
      rows: [{ rowIndex: 2, invoiceNumber: "88001", status: "active" }],
      runId: "run-88",
      xlsx: createXlsxStub(),
    });

    const archivedPdf = artifacts.downloadUrls.invoicePdfFiles[0];
    assert.equal(archivedPdf.fileName, "TC Invoice 88001.pdf");
    assert.equal(archivedPdf.contentType, "application/pdf");
    assert.match(archivedPdf.url, /^\/artifacts\/run-88-invoice-pdf-01-TC-Invoice-88001\.pdf$/);
    assert.deepEqual(await readFile(path.join(artifactsDir, archivedPdf.artifactFileName)), pdfBytes);
    assert.equal(result.invoicePdfArtifactFiles.length, 1);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

function createXlsxStub() {
  return {
    utils: {
      book_new: () => ({}),
      json_to_sheet: () => ({}),
      book_append_sheet: () => {},
    },
    write: () => Buffer.from("xlsx"),
  };
}
