import assert from "node:assert";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(__filename), "..");
const automationAppsRoot = path.join(repoRoot, "automation-apps");
const approvedBrowserOwners = new Set([
  "dispatch-automation/infornexus-auto-add-page.mjs",
  "dispatch-automation/modules/dispatch-automation/workflow.mjs",
  "dispatch-automation/modules/packing-list-auto-download/workflow.mjs",
  "dispatch-automation/modules/packing-list-dispatch-automation/goods-dispatch-workflow.mjs",
  "dispatch-automation/modules/sample-automation/core-workflow.mjs",
  "dispatch-automation/modules/tc-inv-automation/workflow.mjs",
  "dispatch-automation/modules/xo-tc-inv-automation/workflow.mjs",
  "dispatch-automation/po-auto-download/po-auto-download.mjs",
  "dispatch-automation/scripts/live-login-smoke.mjs",
  "dispatch-automation/server.mjs",
  "microsoft-login-n8n-demo/shared/browser-session-factory.mjs",
  "microsoft-login-n8n-demo/shared/browser-session-recovery.mjs",
  "playwright-console/lib/browser/browser-session-factory.mjs",
  "shipping-automation-demo/modules/dispatch-automation/workflow.mjs",
  "shipping-automation-demo/modules/xo-tc-inv-automation/workflow.mjs",
  "shipping-automation-demo/server.mjs",
  "shipping-automation-demo/shared/browser-session-factory.mjs",
]);
const browserLaunchPattern = /\.(?:launch|launchPersistentContext|connectOverCDP)\s*\(/;

async function listSourceFiles(root) {
  const entries = await readdir(root, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "build") continue;

    const fullPath = path.join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...await listSourceFiles(fullPath));
      continue;
    }

    if (/\.(?:mjs|js|cjs)$/.test(entry.name)) {
      files.push(fullPath);
    }
  }

  return files;
}

function relativeSourcePath(filePath) {
  return path.normalize(path.relative(automationAppsRoot, filePath)).replace(/\\/g, "/");
}

const sourceFiles = await listSourceFiles(automationAppsRoot);
const sourceFilesByRelativePath = new Map(
  sourceFiles.map((filePath) => [relativeSourcePath(filePath), filePath]),
);

test("direct browser launches stay inside the reviewed lifecycle-owner set", async () => {
  const violations = [];

  for (const filePath of sourceFiles) {
    const relativePath = relativeSourcePath(filePath);
    if (approvedBrowserOwners.has(relativePath)) continue;
    if (/\.test\.(?:mjs|js|cjs)$/.test(relativePath)) continue;

    const source = await readFile(filePath, "utf8");
    if (browserLaunchPattern.test(source)) {
      violations.push(relativePath);
    }
  }

  assert.deepEqual(violations, []);

  for (const owner of approvedBrowserOwners) {
    assert.ok(sourceFilesByRelativePath.has(owner), `approved browser owner is missing: ${owner}`);
    assert.match(
      await readFile(sourceFilesByRelativePath.get(owner), "utf8"),
      browserLaunchPattern,
      `approved browser owner no longer launches a browser: ${owner}`,
    );
  }
});
