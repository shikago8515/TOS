import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  buildInvoicePdfFileName,
  buildPoAutoDownloadFailureDetails,
  persistPoAutoDownloadArtifacts,
  reuseOrCreateInvoicePdf,
  writeUniqueInvoicePdfFile,
} from "./artifacts.mjs";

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

test("reuses the valid suffix created after a damaged canonical PDF without adding another copy", async () => {
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), "tos-po-retry-suffix-"));
  const canonicalPath = path.join(tempDirectory, "TC Invoice INV-1.pdf");
  const unrelatedSuffixPath = path.join(tempDirectory, "TC Invoice INV-1-backup.pdf");
  const validPdfBytes = Buffer.from("%PDF-1.7\nrecovered invoice\n%%EOF\n");
  let createCount = 0;

  const retry = () => reuseOrCreateInvoicePdf({
    downloadDirectory: tempDirectory,
    invoiceNumber: "INV-1",
    create: async () => {
      createCount += 1;
      return writeUniqueInvoicePdfFile({
        downloadDirectory: tempDirectory,
        invoiceNumber: "INV-1",
        content: validPdfBytes,
      });
    },
  });

  try {
    await writeFile(canonicalPath, Buffer.from("%PDF-1.7\npartial download without trailer"));
    await writeFile(unrelatedSuffixPath, validPdfBytes);

    const firstRetry = await retry();
    assert.equal(firstRetry.fileName, "TC Invoice INV-1.__tos_copy__1.pdf");
    assert.equal(createCount, 1);
    const filesAfterFirstRetry = (await readdir(tempDirectory)).sort();

    const secondRetry = await retry();
    assert.equal(secondRetry.filePath, firstRetry.filePath);
    assert.equal(secondRetry.reusedExistingFile, true);
    assert.equal(createCount, 1);
    assert.deepEqual((await readdir(tempDirectory)).sort(), filesAfterFirstRetry);
    assert.deepEqual(await readFile(secondRetry.filePath), validPdfBytes);
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
});

test("does not treat another Invoice canonical PDF as a numeric suffix candidate", async () => {
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), "tos-po-collision-"));
  const damagedCanonicalPath = path.join(tempDirectory, "TC Invoice INV.pdf");
  const otherInvoiceCanonicalPath = path.join(tempDirectory, "TC Invoice INV-1.pdf");
  const invPdfBytes = Buffer.from("%PDF-1.7\ninvoice INV\n%%EOF\n");
  const otherInvoicePdfBytes = Buffer.from("%PDF-1.7\ninvoice INV-1\n%%EOF\n");
  let createCount = 0;

  const retry = () => reuseOrCreateInvoicePdf({
    downloadDirectory: tempDirectory,
    invoiceNumber: "INV",
    create: async () => {
      createCount += 1;
      return writeUniqueInvoicePdfFile({
        downloadDirectory: tempDirectory,
        invoiceNumber: "INV",
        content: invPdfBytes,
      });
    },
  });

  try {
    await writeFile(damagedCanonicalPath, Buffer.from("%PDF-1.7\ndamaged INV"));
    await writeFile(otherInvoiceCanonicalPath, otherInvoicePdfBytes);

    const firstRetry = await retry();
    assert.equal(firstRetry.fileName, "TC Invoice INV.__tos_copy__1.pdf");
    assert.notEqual(firstRetry.filePath, otherInvoiceCanonicalPath);
    assert.equal(createCount, 1);

    const secondRetry = await retry();
    assert.equal(secondRetry.filePath, firstRetry.filePath);
    assert.equal(secondRetry.reusedExistingFile, true);
    assert.equal(createCount, 1);
    assert.deepEqual(await readFile(otherInvoiceCanonicalPath), otherInvoicePdfBytes);
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
});

test("keeps the reserved copy marker out of canonical Invoice file names", () => {
  const fileName = buildInvoicePdfFileName("INV.__TOS_COPY__1");

  assert.doesNotMatch(fileName, /\.__tos_copy__/i);
  assert.match(fileName, /^TC Invoice INV_1-[a-f0-9]{10}\.pdf$/);
});

test("coalesces concurrent writes for the same Invoice into one valid PDF", async () => {
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), "tos-po-concurrent-"));
  const validPdfBytes = Buffer.from("%PDF-1.7\nconcurrent invoice\n%%EOF\n");
  let createCount = 0;

  const save = () => reuseOrCreateInvoicePdf({
    downloadDirectory: tempDirectory,
    invoiceNumber: "INV-CONCURRENT",
    create: async () => {
      createCount += 1;
      await new Promise((resolve) => setImmediate(resolve));
      return writeUniqueInvoicePdfFile({
        downloadDirectory: tempDirectory,
        invoiceNumber: "INV-CONCURRENT",
        content: validPdfBytes,
      });
    },
  });

  try {
    const results = await Promise.all([save(), save()]);
    assert.equal(createCount, 1);
    assert.equal(results[0].filePath, results[1].filePath);
    assert.equal(results.filter((item) => item.reusedExistingFile).length, 1);
    assert.deepEqual(await readdir(tempDirectory), ["TC Invoice INV-CONCURRENT.pdf"]);
    assert.deepEqual(await readFile(results[0].filePath), validPdfBytes);
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
});

test("keeps artifact creation for different Invoices parallel", async () => {
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), "tos-po-parallel-"));
  const validPdfBytes = Buffer.from("%PDF-1.7\nparallel invoices\n%%EOF\n");
  let enteredCreateCount = 0;
  let forcedRelease = false;
  let parallelCreationObserved = false;
  let releaseCreators;
  const creatorsReady = new Promise((resolve) => {
    releaseCreators = resolve;
  });
  const forceReleaseTimer = setTimeout(() => {
    forcedRelease = true;
    releaseCreators();
  }, 1000);

  const save = (invoiceNumber) => reuseOrCreateInvoicePdf({
    downloadDirectory: tempDirectory,
    invoiceNumber,
    create: async () => {
      enteredCreateCount += 1;
      if (enteredCreateCount === 2) {
        parallelCreationObserved = !forcedRelease;
        releaseCreators();
      }
      await creatorsReady;
      return writeUniqueInvoicePdfFile({
        downloadDirectory: tempDirectory,
        invoiceNumber,
        content: validPdfBytes,
      });
    },
  });

  try {
    const results = await Promise.all([save("INV-A"), save("INV-B")]);
    assert.equal(parallelCreationObserved, true);
    assert.notEqual(results[0].filePath, results[1].filePath);
    assert.deepEqual(
      (await readdir(tempDirectory)).sort(),
      ["TC Invoice INV-A.pdf", "TC Invoice INV-B.pdf"],
    );
  } finally {
    clearTimeout(forceReleaseTimer);
    await rm(tempDirectory, { recursive: true, force: true });
  }
});

test("keeps skipped rows out of the retryable failure list", () => {
  const details = buildPoAutoDownloadFailureDetails({
    invoiceResults: [
      { rowIndex: 2, invoiceNumber: "INV-1", ok: true },
      { rowIndex: 3, invoiceNumber: "INV-2", ok: false, error: "timeout" },
      { rowIndex: 4, invoiceNumber: "INV-3", ok: false, skipped: true, error: "STATUS is closed" },
    ],
  }, [
    { rowIndex: 2, invoiceNumber: "INV-1", status: "active" },
    { rowIndex: 3, invoiceNumber: "INV-2", status: "active" },
    { rowIndex: 4, invoiceNumber: "INV-3", status: "closed" },
  ]);

  assert.deepEqual(details.map((item) => item.invoiceNumber), ["INV-2"]);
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
