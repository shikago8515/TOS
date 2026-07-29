import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const DEFAULT_TARGET = "/opt/tos/tms-electron-app/automation-apps/microsoft-login-n8n-demo/modules/ticket-owner-statistics/task-center-page.mjs";

export function patchTaskCenterSource(input) {
  let source = String(input || "");
  const lineEnding = source.includes("\r\n") ? "\r\n" : "\n";

  const readyStart = source.indexOf("const TASK_CENTER_READY_SELECTORS = [");
  const readyEnd = readyStart >= 0 ? source.indexOf("];", readyStart) : -1;
  if (readyStart < 0 || readyEnd < 0) {
    throw new Error("n8n Task Center patch: ready selector block was not found.");
  }
  const readyBlock = source.slice(readyStart, readyEnd + 2);
  const patchedReadyBlock = readyBlock.replace(
    /^\s*"\[id\*='inboxTable'\]",\r?\n/m,
    ""
  );
  source = source.slice(0, readyStart) + patchedReadyBlock + source.slice(readyEnd + 2);

  const unsafeGoCheck = 'const hasFilterControls = lowered.includes("go") || lowered.includes("adapt filters");';
  const safeGoCheck = 'const hasFilterControls = /\\bgo\\b/i.test(bodyText) || lowered.includes("adapt filters");';
  if (source.includes(unsafeGoCheck)) {
    source = source.replace(unsafeGoCheck, safeGoCheck);
  } else if (!source.includes(safeGoCheck)) {
    throw new Error("n8n Task Center patch: Go filter readiness check was not found.");
  }

  const popupStart = source.indexOf("async function openTaskTypePopup");
  if (popupStart < 0) {
    throw new Error("n8n Task Center patch: task type popup function was not found.");
  }
  const popupTail = source.slice(popupStart);
  if (!popupTail.includes("!await anyVisible(page, filterArrowSelectors)")) {
    const marker = `${lineEnding}${lineEnding}  if (await anyVisible(page, filterArrowSelectors)) {`;
    const markerOffset = popupTail.indexOf(marker);
    if (markerOffset < 0) {
      throw new Error("n8n Task Center patch: filter control insertion point was not found.");
    }
    const waitBlock = [
      "  if (",
      "    !await anyVisible(page, filterArrowSelectors) &&",
      "    !await anyVisible(page, filterFieldSelectors)",
      "  ) {",
      "    await waitForAny(",
      "      page,",
      "      [...filterArrowSelectors, ...filterFieldSelectors],",
      "      normalizeBrowserPageTimeoutMs(timeoutMs)",
      "    ).catch((error) => {",
      "      if (isTicketOwnerBrowserInterruption(error, page)) {",
      "        throw error;",
      "      }",
      "    });",
      "  }",
    ].join(lineEnding);
    const insertionAt = popupStart + markerOffset + lineEnding.length * 2;
    source = source.slice(0, insertionAt) + waitBlock + lineEnding + lineEnding + source.slice(insertionAt);
  }

  return source;
}

async function main() {
  const target = process.argv[2] || DEFAULT_TARGET;
  const before = await readFile(target, "utf8");
  const after = patchTaskCenterSource(before);
  if (after !== before) {
    await writeFile(target, after, "utf8");
  }
}

const entryPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (entryPath && entryPath === path.resolve(fileURLToPath(import.meta.url))) {
  await main();
}
