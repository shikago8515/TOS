import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const serverSource = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");

test("browser automation status badge never intercepts third-party page clicks", () => {
  const functionStart = serverSource.indexOf("async function injectAutomationBadge(");
  assert.ok(functionStart >= 0, "automation badge injector must exist");

  const functionEnd = serverSource.indexOf("\nasync function ", functionStart + 1);
  const functionSource = serverSource.slice(
    functionStart,
    functionEnd >= 0 ? functionEnd : serverSource.length,
  );

  assert.match(functionSource, /"pointer-events:none"/);
  assert.match(functionSource, /root\.style\.pointerEvents = "none"/);
  assert.doesNotMatch(functionSource, /pointer-events:auto/);
  assert.doesNotMatch(functionSource, /addEventListener\("pointerdown"/);
});
