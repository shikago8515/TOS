import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dispatchRoot = path.join(root, "automation-apps", "dispatch-automation");

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), "utf8");
}

test("Dispatch packing-list is a physical module copy with its own route and checkpoint path", () => {
  const moduleRoot = path.join(dispatchRoot, "modules", "packing-list-dispatch-automation");
  const requiredFiles = [
    "index.mjs",
    "request-session.mjs",
    "goods-dispatch-workflow.mjs",
    "artifacts.mjs",
    "workbook.mjs",
    "progress-overlay.mjs",
    "langgraph-workflow.mjs",
  ];
  for (const fileName of requiredFiles) {
    assert.equal(fs.existsSync(path.join(moduleRoot, fileName)), true, `${fileName} must exist in the independent module`);
  }
  const indexSource = fs.readFileSync(path.join(moduleRoot, "index.mjs"), "utf8");
  const workflowSource = fs.readFileSync(path.join(moduleRoot, "goods-dispatch-workflow.mjs"), "utf8");
  assert.match(indexSource, /id: "packing-list-dispatch-automation"/);
  assert.match(indexSource, /\/api\/run-packing-list-dispatch-automation-file/);
  assert.match(workflowSource, /\/api\/automation\/packing-list-dispatch-automation\/batches/);
  assert.match(workflowSource, /#navmenu__inprogressgoodsdispatch/);
  assert.doesNotMatch(`${indexSource}\n${workflowSource}`, /\bpdf\b|downloadDirectory|PackingManifestView/i);
  assert.equal(fs.existsSync(path.join(moduleRoot, "workflow.mjs")), false);
  assert.equal(fs.existsSync(path.join(moduleRoot, "detail-request.mjs")), false);
  assert.equal(fs.existsSync(path.join(moduleRoot, "download-directory.mjs")), false);
  assert.doesNotMatch(`${indexSource}\n${workflowSource}`, /modules\/packing-list-auto-download|shipping-automation-demo/);
});

test("Sample automation is registered from its own multi-file module instead of the Shipping compatibility branch", () => {
  const moduleRoot = path.join(dispatchRoot, "modules", "sample-automation");
  for (const fileName of ["index.mjs", "module-definition.mjs", "request.mjs", "workflow.mjs", "result.mjs"]) {
    assert.equal(fs.existsSync(path.join(moduleRoot, fileName)), true, `${fileName} must exist in the sample module`);
  }
  const serverSource = fs.readFileSync(path.join(dispatchRoot, "server.mjs"), "utf8");
  const moduleSource = ["index.mjs", "module-definition.mjs", "request.mjs", "workflow.mjs", "result.mjs"]
    .map((fileName) => fs.readFileSync(path.join(moduleRoot, fileName), "utf8"))
    .join("\n");
  assert.match(serverSource, /from "\.\/modules\/sample-automation\/index\.mjs"/);
  assert.match(serverSource, /isSampleAutomationRoute\(requestPath\)/);
  assert.doesNotMatch(serverSource, /isDispatchShippingFileRequest/);
  assert.doesNotMatch(moduleSource, /shipping-automation-demo|\.\.\/\.\.\/\.\.\/shipping-automation/);
});

test("Sample automation uses direct authenticated Preview PDF download with visible browser progress", () => {
  const serverSource = fs.readFileSync(path.join(dispatchRoot, "server.mjs"), "utf8");
  const directRequestIndex = serverSource.indexOf('source: "preview-page-direct-request"');
  const toolbarFallbackIndex = serverSource.indexOf("downloadCreateShipmentPreviewPdfFromToolbar", directRequestIndex);

  assert.match(serverSource, /automationBadgeTitle: "\\u6837\\u54c1\\u81ea\\u52a8\\u5316"/);
  assert.match(serverSource, /preferDirectPreviewPdfRequest: true/);
  assert.match(serverSource, /batch\.preferDirectPreviewPdfRequest = Boolean\(runContext\?\.preferDirectPreviewPdfRequest\)/);
  assert.match(serverSource, /source: "preview-page-direct-request"/);
  assert.ok(directRequestIndex >= 0 && toolbarFallbackIndex > directRequestIndex);
  assert.match(serverSource, /phase: "preview-pdf-download"/);
  assert.match(serverSource, /"preview-pdf-download": 96/);
  assert.match(serverSource, /\\u6b63\\u5728\\u4e0b\\u8f7d Preview PDF/);
  assert.match(serverSource, /Preview PDF \\u4e0b\\u8f7d\\u6210\\u529f/);
});

test("Dispatch frontend and storage use only Dispatch-specific executor and batch identifiers", () => {
  const modelSource = read("../tms-frontend/src/pages/web-automation/webAutomationModel.ts");
  const workspaceSource = read("../tms-frontend/src/pages/packing-list-dispatch-automation/components/PackingListAutoDownloadWorkspace.vue");
  const apiSource = read("../tms-frontend/src/pages/packing-list-dispatch-automation/packingListDispatchAutomationApi.ts");
  const dispatchEntryStart = modelSource.indexOf("id: 'packing-list-dispatch-automation'");
  const dispatchEntry = modelSource.slice(dispatchEntryStart, dispatchEntryStart + 900);
  assert.match(dispatchEntry, /appId: 'dispatch-automation'/);
  assert.match(dispatchEntry, /buildAutomationProxyBaseUrl\('dispatch-automation'\)/);
  assert.doesNotMatch(dispatchEntry, /shipping-automation-demo/);
  assert.match(workspaceSource, /run-packing-list-dispatch-automation-file/);
  assert.match(apiSource, /\/api\/automation\/packing-list-dispatch-automation\/batches/);
  assert.doesNotMatch(`${workspaceSource}\n${apiSource}`, /\/api\/automation\/packing-list-auto-download\/batches/);
});
