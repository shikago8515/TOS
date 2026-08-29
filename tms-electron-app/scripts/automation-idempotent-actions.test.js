import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  closeOwnedPage,
  fillLocatorAndVerify,
} from "../automation-apps/shipping-automation-demo/modules/shared/idempotent-actions.mjs";
import {
  isTcInvCommercialInvoiceUrl,
  isTcInvPageResolverUrl,
} from "../automation-apps/shipping-automation-demo/modules/tc-inv-automation/workflow.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, "../automation-apps/shipping-automation-demo");

test("idempotent fill retries until the value remains stable", async () => {
  let fillAttempt = 0;
  let readAttempt = 0;
  const locator = {
    waitFor: async () => {},
    scrollIntoViewIfNeeded: async () => {},
    focus: async () => {},
    fill: async () => {
      fillAttempt += 1;
      readAttempt = 0;
    },
    evaluate: async () => {},
    inputValue: async () => {
      readAttempt += 1;
      if (fillAttempt === 1 && readAttempt > 1) {
        return "";
      }
      return "0902600479";
    },
  };

  const result = await fillLocatorAndVerify(locator, "0902600479", {
    settleMs: 0,
  });

  assert.equal(fillAttempt, 2);
  assert.equal(result.attempt, 2);
  assert.equal(result.actual, "0902600479");
});

test("owned transient pages are closed without closing the workflow page", async () => {
  let closeCount = 0;
  const ownerPage = { isClosed: () => false };
  const popupPage = {
    isClosed: () => false,
    close: async () => {
      closeCount += 1;
    },
  };

  assert.equal(await closeOwnedPage(ownerPage, ownerPage), false);
  assert.equal(await closeOwnedPage(popupPage, ownerPage), true);
  assert.equal(closeCount, 1);
});

test("all production PDF download workflows validate PDF content and clean transient pages", async () => {
  const sources = Object.fromEntries(await Promise.all([
    ["xinlongtai", "server.mjs"],
    ["packing-list", "modules/packing-list-auto-download/workflow.mjs"],
    ["tc-inv", "modules/tc-inv-automation/workflow.mjs"],
    ["xo-tc-inv", "modules/xo-tc-inv-automation/workflow.mjs"],
    ["po-auto-download", "po-auto-download/po-auto-download.mjs"],
  ].map(async ([name, relativePath]) => [name, await readFile(path.join(appRoot, relativePath), "utf8")])));

  assert.match(sources.xinlongtai, /isPdfBuffer\(buffer\)/);
  assert.match(sources.xinlongtai, /closeCreateShipmentPreviewPopup/);
  assert.match(sources["packing-list"], /createPackingManifestApprovalQueue/);
  assert.match(sources["packing-list"], /approvalVerified/);
  assert.match(sources["packing-list"], /popup\.close/);
  assert.match(sources["packing-list"], /attemptDetailPage\.close/);
  assert.match(sources["tc-inv"], /isPdfBuffer\(buffer\)/);
  assert.match(sources["tc-inv"], /closeOwnedPage\(popupPage, page\)/);
  assert.match(sources["xo-tc-inv"], /isPdfBuffer\(buffer\)/);
  assert.match(sources["xo-tc-inv"], /closeOwnedPage\(popupPage, page\)/);
  assert.match(sources["po-auto-download"], /buffer\.subarray\(0, 5\)\.toString\("utf8"\) === "%PDF-"/);
  assert.match(sources["po-auto-download"], /buffer\.subarray\(Math\.max\(0, buffer\.length - 4096\)\)\.includes\(Buffer\.from\("%%EOF"\)\)/);
  assert.match(sources["po-auto-download"], /finally\s*\{/);
});

test("critical production form workflows require post-fill readback", async () => {
  const [serverSource, packingSource, releasedSource, unreleasedSource, tcSource, xoSource] = await Promise.all([
    readFile(path.join(appRoot, "server.mjs"), "utf8"),
    readFile(path.join(appRoot, "modules/packing-list-auto-download/workflow.mjs"), "utf8"),
    readFile(path.join(appRoot, "shipping2-released-bulk.mjs"), "utf8"),
    readFile(path.join(appRoot, "shipping2-unreleased-bulk.mjs"), "utf8"),
    readFile(path.join(appRoot, "modules/tc-inv-automation/workflow.mjs"), "utf8"),
    readFile(path.join(appRoot, "modules/xo-tc-inv-automation/workflow.mjs"), "utf8"),
  ]);

  assert.match(serverSource, /fillLocatorAndVerify\(invoiceInput/);
  assert.match(serverSource, /readCreateShipmentOriginDeclarationState/);
  assert.match(packingSource, /actualValue\.trim\(\) !== poNumber/);
  assert.match(releasedSource, /verifyReleasedBulkRowValues/);
  assert.match(unreleasedSource, /verifyUnreleasedBulkRowValues/);
  assert.match(tcSource, /fillLocatorAndVerify\(amountInput/);
  assert.match(xoSource, /applyAdjustmentRow as applySharedTcInvAdjustmentRow/);
  assert.match(xoSource, /applySharedTcInvAdjustmentRow\(page,/);
});

test("TC INV distinguishes PageResolver from a resolved CommercialInvoice page", () => {
  const pageResolverUrl = "https://network.infornexus.com/en/trade/PageResolver?pageResolverType=InvoicePageResolver&originType=Shipment&originKey=591565260977&destination=CommercialInvoice";
  const commercialInvoiceUrl = "https://network.infornexus.com/en/trade/CommercialInvoice?key=591564692717";

  assert.equal(isTcInvPageResolverUrl(pageResolverUrl), true);
  assert.equal(isTcInvCommercialInvoiceUrl(pageResolverUrl), false);
  assert.equal(isTcInvPageResolverUrl(commercialInvoiceUrl), false);
  assert.equal(isTcInvCommercialInvoiceUrl(commercialInvoiceUrl), true);
});

test("TC INV reopens a PageResolver invoice up to three times before recording failure", async () => {
  const tcSource = await readFile(
    path.join(appRoot, "modules/tc-inv-automation/workflow.mjs"),
    "utf8",
  );

  assert.match(tcSource, /TC_INV_DETAIL_PAGE_RESOLVER_MAX_RETRIES\s*=\s*3/);
  assert.match(tcSource, /waitForInvoiceDetailReady\(page, config\)/);
  assert.match(tcSource, /await waitForPageSettled\(page, config\);\s+return readInvoiceDetailReadiness\(page\);/);
  assert.match(tcSource, /if \(!lastReadiness\.pageResolver \|\| retriesExhausted\)/);
  assert.match(tcSource, /await openInvoicesPage\(page, config, log, runId\)/);
  assert.match(tcSource, /await applyInvoiceFilter\(page, invoiceNumber, config\)/);
  assert.match(tcSource, /CommercialInvoice\/Build\/Preview did not become ready/);
});
