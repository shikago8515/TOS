import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const DEFAULT_TARGET =
  "/opt/tos/tms-electron-app/automation-apps/microsoft-login-n8n-demo/server.mjs";

const HELPER = `async function fillLoginInputWithRetry(page, selectors, value, timeoutMs = 30000) {
  const deadline = Date.now() + Math.max(5000, Math.min(Number(timeoutMs) || 30000, 60000));
  let lastError = null;

  while (Date.now() < deadline) {
    const match = await firstVisibleTarget(page, selectors).catch((error) => {
      lastError = error;
      return null;
    });
    if (match) {
      try {
        await resolveMatchLocator(match).fill(value, { timeout: 3000 });
        return;
      } catch (error) {
        lastError = error;
        if (/target page.*closed|browser has been closed|context has been closed/i.test(String(error?.message || ""))) {
          throw error;
        }
      }
    }
    await pageWait(page, 250);
  }

  if (lastError) {
    throw lastError;
  }
  throw new Error("Login input disappeared before it could be filled.");
}

`;

export function patchLoginInputRetrySource(input) {
  let source = String(input || "");

  const helperMarker = "async function fillLoginInputWithRetry(";
  if (!source.includes(helperMarker)) {
    const insertionMarker = "async function fillAdidasLoginIfPresent(";
    const insertionAt = source.indexOf(insertionMarker);
    if (insertionAt < 0) {
      throw new Error("n8n login patch: login helper insertion point was not found.");
    }
    source = source.slice(0, insertionAt) + HELPER + source.slice(insertionAt);
  }

  source = replaceRequired(
    source,
    'await page.fill("input[name=\'loginfmt\']", username);',
    "await fillLoginInputWithRetry(page, microsoftEmailSelectors, username, 30000);",
    "Microsoft email fill"
  );
  source = replaceRequired(
    source,
    'await page.fill("input[name=\'passwd\']", password);',
    "await fillLoginInputWithRetry(page, microsoftPasswordSelectors, password, 30000);",
    "Microsoft password fill"
  );
  source = replaceRequired(
    source,
    "await resolveMatchLocator(email).fill(username);",
    "await fillLoginInputWithRetry(page, emailSelectors, username, 30000);",
    "enterprise email fill"
  );
  source = replaceRequired(
    source,
    "await resolveMatchLocator(passwordInput).fill(password);",
    "await fillLoginInputWithRetry(page, passwordSelectors, password, 30000);",
    "enterprise password fill"
  );

  return source;
}

function replaceRequired(source, before, after, label) {
  if (source.includes(before)) {
    return source.replace(before, after);
  }
  if (source.includes(after)) {
    return source;
  }
  throw new Error(`n8n login patch: ${label} was not found.`);
}

async function main() {
  const target = process.argv[2] || DEFAULT_TARGET;
  const before = await readFile(target, "utf8");
  const after = patchLoginInputRetrySource(before);
  if (after !== before) {
    await writeFile(target, after, "utf8");
  }
}

const entryPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (entryPath && entryPath === path.resolve(fileURLToPath(import.meta.url))) {
  await main();
}
