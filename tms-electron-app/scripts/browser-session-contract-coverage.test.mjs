import assert from "node:assert";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(__filename), "..");
const automationAppsRoot = path.join(repoRoot, "automation-apps");
const allowedBrowserOwners = new Set([
  path.normalize("playwright-console/lib/browser/browser-session-factory.mjs"),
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

test("TOS automation modules route browser launches through the shared browser session factory", async () => {
  const violations = [];

  for (const filePath of await listSourceFiles(automationAppsRoot)) {
    const relativePath = relativeSourcePath(filePath);
    if (allowedBrowserOwners.has(path.normalize(relativePath))) continue;
    if (/\.test\.(?:mjs|js|cjs)$/.test(relativePath)) continue;

    const source = await readFile(filePath, "utf8");
    if (browserLaunchPattern.test(source)) {
      violations.push(relativePath);
    }
  }

  assert.deepEqual(violations, []);
});
