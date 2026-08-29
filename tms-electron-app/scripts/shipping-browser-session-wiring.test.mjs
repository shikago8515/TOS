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
  const source = (await readFile(serverPath, "utf8")).replaceAll("\r\n", "\n");

  assert.ok(
    source.includes('import { createBrowserSession } from "./shared/browser-session-factory.mjs";'),
    "shipping server must import its module-local shared browser session factory",
  );
  assert.ok(
    source.includes('import { cancelActiveRunBrowserSession } from "./shared/active-run-browser-session.mjs";'),
    "shipping server must import the shared active-run cancellation helper",
  );
  assert.match(
    source,
    /runCancelRouteMatch[\s\S]*activeRuns\.get\(runId\)[\s\S]*cancelActiveRunBrowserSession\(/,
    "shipping server must expose the run cancellation route against the registered active run",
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

test("shipping server keeps module-local dependencies and preserves pre-page workflow errors", async () => {
  const source = (await readFile(serverPath, "utf8")).replaceAll("\r\n", "\n");
  const dependencyResolverStart = source.indexOf("function requireExecutorDependency(packageName)");
  const dependencyResolverEnd = source.indexOf("\n}\n\nconst VISIBLE_CHROMIUM_WINDOW_ARGS", dependencyResolverStart);
  assert.notEqual(dependencyResolverStart, -1, "shipping server must define its runtime dependency resolver");
  assert.notEqual(dependencyResolverEnd, -1, "shipping dependency resolver must have a stable boundary");
  const dependencyResolver = source.slice(dependencyResolverStart, dependencyResolverEnd);

  assert.ok(
    dependencyResolver.indexOf("requireLocal(packageName)") < dependencyResolver.indexOf("requireShared(packageName)"),
    "the hot-update module must remain self-contained before using the shared fallback",
  );
  assert.match(
    source,
    /if \(!page\) \{\s*log\("Shipping workflow failed before browser page creation\.", \{/,
    "pre-page workflow failures must retain their raw error in the module log",
  );

  const lifecycleStart = source.indexOf("function hasPageLifecycleEnded(page, lifecycle)");
  const lifecycleEnd = source.indexOf("function describeLifecycleEvents", lifecycleStart);
  assert.notEqual(lifecycleStart, -1, "shipping server must define lifecycle termination detection");
  assert.notEqual(lifecycleEnd, -1, "shipping lifecycle termination helper must have a stable boundary");
  assert.doesNotMatch(
    source.slice(lifecycleStart, lifecycleEnd),
    /!page/,
    "an absent page before launch completes is not evidence that a browser was closed",
  );

  const updateActiveRunStart = source.indexOf("function updateActiveRun(runId, patch = {})");
  const updateActiveRunEnd = source.indexOf("\n}\n\nfunction recordCompletedRun", updateActiveRunStart);
  assert.notEqual(updateActiveRunStart, -1, "shipping server must define active-run updates");
  assert.notEqual(updateActiveRunEnd, -1, "shipping active-run update helper must have a stable boundary");
  assert.match(
    source.slice(updateActiveRunStart, updateActiveRunEnd),
    /Object\.assign\(activeRun, patch/,
    "active-run updates must preserve non-enumerable browser handles used by cancellation",
  );
});
