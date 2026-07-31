import { createRequire } from "node:module";

import {
  ensureDispatchLoggedIn,
  inspectInforNexusPageState,
} from "../modules/packing-list-dispatch-automation/login.mjs";

const username = String(process.env.TOS_DISPATCH_TEST_USERNAME || "").trim();
const password = String(process.env.TOS_DISPATCH_TEST_PASSWORD || "");
const loginUrl = String(
  process.env.TOS_DISPATCH_TEST_LOGIN_URL || "https://network.infornexus.com",
).trim();
const headless = String(process.env.TOS_DISPATCH_TEST_HEADLESS || "false").toLowerCase() !== "false";

if (!username || !password) {
  throw new Error("Missing TOS_DISPATCH_TEST_USERNAME or TOS_DISPATCH_TEST_PASSWORD.");
}

const sharedRequire = createRequire(
  new URL("../../playwright-console/package.json", import.meta.url),
);
const { chromium } = sharedRequire("playwright");

const browser = await chromium.launch({
  channel: "msedge",
  headless,
});
const context = await browser.newContext({ viewport: null });
const page = await context.newPage();
page.setDefaultTimeout(45000);
page.setDefaultNavigationTimeout(45000);

try {
  await page.goto(loginUrl, {
    waitUntil: "domcontentloaded",
    timeout: 45000,
  });
  await page.locator("body").waitFor({ state: "visible", timeout: 15000 });

  const before = await inspectInforNexusPageState(page);
  const controls = await collectLoginControlDiagnostics(page);
  console.log(JSON.stringify({
    phase: "before-login",
    state: before,
    controls,
  }));

  await ensureDispatchLoggedIn(page, { username, password }, {
    timeoutMs: 45000,
    log(message, details = {}) {
      console.log(JSON.stringify({ phase: "login-log", message, details }));
    },
  });

  const after = await inspectInforNexusPageState(page);
  if (!after.loggedInShell) {
    throw new Error(`Login smoke test did not reach the Infor Nexus shell: ${JSON.stringify(after)}`);
  }
  console.log(JSON.stringify({
    ok: true,
    phase: "after-login",
    state: after,
  }));
} catch (error) {
  console.error(JSON.stringify({
    ok: false,
    error: error instanceof Error ? error.message : String(error || ""),
    state: await inspectInforNexusPageState(page).catch(() => null),
    controls: await collectLoginControlDiagnostics(page).catch(() => []),
  }));
  process.exitCode = 1;
} finally {
  await context.close().catch(() => {});
  await browser.close().catch(() => {});
}

async function collectLoginControlDiagnostics(sourcePage) {
  const rows = [];
  for (const frame of sourcePage.frames()) {
    const controls = await frame.locator("button, input[type='submit'], input[type='button'], [role='button']")
      .evaluateAll((elements) => elements.slice(0, 30).map((element) => ({
        tag: element.tagName,
        type: element.getAttribute("type") || "",
        id: element.id || "",
        name: element.getAttribute("name") || "",
        role: element.getAttribute("role") || "",
        text: String(element.textContent || "").trim().slice(0, 120),
        ariaLabel: element.getAttribute("aria-label") || "",
        valueLabel: element.getAttribute("value") || "",
        visible: Boolean(element.getBoundingClientRect().width && element.getBoundingClientRect().height),
      })))
      .catch(() => []);
    rows.push({
      frameUrl: frame.url(),
      controls,
    });
  }
  return rows;
}
