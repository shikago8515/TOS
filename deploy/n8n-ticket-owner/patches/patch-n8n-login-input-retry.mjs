import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const DEFAULT_TARGET =
  "/opt/tos/tms-electron-app/automation-apps/microsoft-login-n8n-demo/server.mjs";

const HELPER = `async function fillLoginInputWithRetry(
  page,
  selectors,
  value,
  timeoutMs = 30000,
  skipSelectors = []
) {
  const deadline = Date.now() + Math.max(5000, Math.min(Number(timeoutMs) || 30000, 60000));
  let lastError = null;

  while (Date.now() < deadline) {
    if (
      Array.isArray(skipSelectors)
      && skipSelectors.length > 0
      && await anyVisible(page, skipSelectors).catch(() => false)
    ) {
      return false;
    }
    const match = await firstVisibleTarget(page, selectors).catch((error) => {
      lastError = error;
      return null;
    });
    if (match) {
      try {
        await resolveMatchLocator(match).fill(value, { timeout: 3000 });
        await pageWait(page, 100);
        const liveMatch = await firstVisibleTarget(page, selectors);
        const liveValue = liveMatch
          ? await resolveMatchLocator(liveMatch).inputValue({ timeout: 1000 }).catch(() => "")
          : "";
        if (liveValue === String(value)) {
          return true;
        }
        lastError = new Error("Login input was replaced before its value could be confirmed.");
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

const MICROSOFT_EMAIL_BLOCK = `  if (await isVisible(page, "input[name='loginfmt']")) {
    const microsoftEmailFilled = await fillLoginInputWithRetry(
      page,
      microsoftEmailSelectors,
      username,
      30000,
      microsoftPasswordSelectors
    );
    if (microsoftEmailFilled) {
      await clickFirstVisible(page, ["#idSIButton9", "input[type='submit']"]);
      await retryTransientAccountLookup(page);
    }
  }`;

const ADIDAS_EMAIL_BLOCK = `    if (await anyVisible(page, ["input[name='loginfmt']", "input[name='passwd']"])) {
      break;
    }

    const email = await firstVisibleTarget(page, emailSelectors);
    if (email) {
      const emailFilled = await fillLoginInputWithRetry(
        page,
        emailSelectors,
        username,
        30000,
        passwordSelectors
      );
      if (emailFilled) {
        await clickFirstVisible(page, nextButtonSelectors).catch(async () => {
          await page.keyboard.press("Enter").catch(() => {});
        });
        handled = true;
        await page.waitForLoadState("domcontentloaded").catch(() => {});
        await pageWait(page, 800);
        continue;
      }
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
  } else if (
    !source.includes("skipSelectors = []")
    || !source.includes("Login input was replaced before its value could be confirmed.")
  ) {
    source = source.replace(
      /async function fillLoginInputWithRetry[\s\S]*?(?=async function fillAdidasLoginIfPresent)/,
      HELPER
    );
  }

  source = replacePatternRequired(
    source,
    /  if \(await isVisible\(page, "input\[name='loginfmt'\]"\)\) \{[\s\S]*?\n  \}(?=\r?\n\r?\n  await page\.waitForLoadState)/,
    MICROSOFT_EMAIL_BLOCK,
    "Microsoft email branch"
  );
  source = replaceRequired(
    source,
    'await page.fill("input[name=\'passwd\']", password);',
    "await fillLoginInputWithRetry(page, microsoftPasswordSelectors, password, 30000);",
    "Microsoft password fill"
  );
  source = replacePatternRequired(
    source,
    /    const email = await firstVisibleTarget\(page, emailSelectors\);\r?\n    if \(email\) \{[\s\S]*?\n    \}\r?\n\r?\n(?=    const passwordInput = await firstVisibleTarget\(page, passwordSelectors\);)/,
    ADIDAS_EMAIL_BLOCK,
    "enterprise email branch"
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

function replacePatternRequired(source, pattern, after, label) {
  if (source.includes(after)) {
    return source;
  }
  if (pattern.test(source)) {
    return source.replace(pattern, after);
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
