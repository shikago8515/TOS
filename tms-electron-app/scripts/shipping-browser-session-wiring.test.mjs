import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const electronRoot = path.resolve(path.dirname(__filename), "..");
const serverPath = path.join(
  electronRoot,
  "automation-apps",
  "shipping-automation-demo",
  "server.mjs",
);

function factoryCallBlock(source, factoryName) {
  const start = source.indexOf(`${factoryName}({`);
  assert.notEqual(start, -1, `shipping server must create ${factoryName}`);
  const end = source.indexOf("\n});", start);
  assert.notEqual(end, -1, `shipping server must close ${factoryName} dependency block`);
  return source.slice(start, end);
}

test("shipping server injects the shared browser session factory into browser modules", async () => {
  const source = await readFile(serverPath, "utf8");

  assert.ok(
    source.includes('import { createBrowserSession } from "./shared/browser-session-factory.mjs";'),
    "shipping server must import its module-local shared browser session factory",
  );

  for (const factoryName of [
    "createInfornexusAutoAddManualSessionManager",
    "createPoAutoDownloadAutomation",
    "createTcInvAutomation",
    "createPackingListAutoDownloadAutomation",
  ]) {
    assert.match(
      factoryCallBlock(source, factoryName),
      /\n\s*createBrowserSession,/,
      `${factoryName} must receive createBrowserSession`,
    );
  }
});
