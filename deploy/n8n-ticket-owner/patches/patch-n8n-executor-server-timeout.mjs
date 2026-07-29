import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const DEFAULT_TARGET = "/opt/tos/tms-electron-app/automation-apps/microsoft-login-n8n-demo/server.mjs";
const TIMEOUT_LINE = "server.requestTimeout = 0;";

export function patchExecutorServerTimeout(input) {
  const source = String(input || "");
  if (source.includes(TIMEOUT_LINE)) {
    return source;
  }
  const lineEnding = source.includes("\r\n") ? "\r\n" : "\n";
  const marker = `${lineEnding}});${lineEnding}${lineEnding}if (process.env.TMS_EXECUTOR_DISABLE_LISTEN !== "1") {`;
  const markerIndex = source.indexOf(marker);
  if (markerIndex < 0) {
    throw new Error("n8n executor timeout patch: HTTP server insertion point was not found.");
  }
  const insertionAt = markerIndex + lineEnding.length + 3 + lineEnding.length;
  return source.slice(0, insertionAt) +
    `${TIMEOUT_LINE}${lineEnding}${lineEnding}` +
    source.slice(insertionAt);
}

async function main() {
  const target = process.argv[2] || DEFAULT_TARGET;
  const before = await readFile(target, "utf8");
  const after = patchExecutorServerTimeout(before);
  if (after !== before) {
    await writeFile(target, after, "utf8");
  }
}

const entryPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (entryPath && entryPath === path.resolve(fileURLToPath(import.meta.url))) {
  await main();
}
