import assert from "node:assert/strict";
import test from "node:test";

import { patchLoginInputRetrySource } from "./patch-n8n-login-input-retry.mjs";

const SOURCE = `
async function demo(page, username, password, microsoftEmailSelectors, microsoftPasswordSelectors) {
  if (await isVisible(page, "input[name='loginfmt']")) {
    await page.fill("input[name='loginfmt']", username);
    await clickFirstVisible(page, ["#idSIButton9", "input[type='submit']"]);
    await retryTransientAccountLookup(page);
  }

  await page.waitForLoadState("domcontentloaded").catch(() => {});
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (!(await isVisible(page, "input[name='passwd']"))) {
      break;
    }
    await page.fill("input[name='passwd']", password);
    await clickFirstVisible(page, ["#idSIButton9", "input[type='submit']"]);
    const stillOnPasswordPage = await isVisible(page, "input[name='passwd']");
    if (!stillOnPasswordPage) {
      break;
    }
  }
}

async function fillAdidasLoginIfPresent(page, username, password, options, selectors) {
  const emailSelectors = selectors.emailSelectors;
  const passwordSelectors = selectors.passwordSelectors;
  const signedInSelectors = selectors.signedInSelectors || [];
  const nextButtonSelectors = ["button[type='submit']"];
  const submitButtonSelectors = ["button[type='submit']"];
  let handled = false;

  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (await anyVisible(page, signedInSelectors)) {
      return handled;
    }

    const email = await firstVisibleTarget(page, emailSelectors);
    if (email) {
      await resolveMatchLocator(email).fill(username);
      await clickFirstVisible(page, nextButtonSelectors).catch(async () => {
        await page.keyboard.press("Enter").catch(() => {});
      });
      handled = true;
      await page.waitForLoadState("domcontentloaded").catch(() => {});
      await pageWait(page, 800);
      continue;
    }

    const passwordInput = await firstVisibleTarget(page, passwordSelectors);
    if (passwordInput) {
      await resolveMatchLocator(passwordInput).fill(password);
      await clickFirstVisible(page, submitButtonSelectors).catch(async () => {
        await page.keyboard.press("Enter").catch(() => {});
      });
      handled = true;
      await page.waitForLoadState("domcontentloaded").catch(() => {});
      await pageWait(page, 1000);
      continue;
    }

    break;
  }

  return handled;
}

async function retryTransientAccountLookup(page) {
  if (await isVisible(page, "input[name='passwd']")) {
    return;
  }
  const loginfmtVisible = await isVisible(page, "input[name='loginfmt']");
  return loginfmtVisible;
}
`;

test("n8n login patch retries inputs that Microsoft replaces during rendering", () => {
  const patched = patchLoginInputRetrySource(SOURCE);
  assert.match(patched, /skipSelectors = \[\]/);
  assert.match(
    patched,
    /microsoftEmailSelectors,\s+username,\s+30000,\s+microsoftPasswordSelectors/
  );
  assert.match(
    patched,
    /microsoftPasswordSelectors,\s+password,\s+30000,\s+\[\],\s+\["#idSIButton9"/
  );
  assert.match(
    patched,
    /emailSelectors,\s+username,\s+30000,\s+passwordSelectors/
  );
  assert.match(
    patched,
    /passwordSelectors,\s+password,\s+30000,\s+\[\],\s+submitButtonSelectors/
  );
  assert.doesNotMatch(patched, /resolveMatchLocator\(email\)\.fill/);
  assert.match(patched, /if \(emailFilled\) \{/);
  assert.match(
    patched,
    /anyVisible\(page, \["input\[name='loginfmt'\]", "input\[name='passwd'\]"\]\)/
  );
  assert.match(patched, /inputValue\(\{ timeout: 1000 \}\)/);
  assert.match(patched, /firstUsableLocator\(liveMatch\.target, selector\)/);
  assert.match(patched, /firstVisibleTarget\(page, microsoftEmailSelectors\)/);
  assert.match(patched, /firstVisibleTarget\(page, microsoftPasswordSelectors\)/);
  assert.doesNotMatch(
    patched,
    /isVisible\(page, "input\[name='(?:loginfmt|passwd)'\]"\)/
  );
});

test("n8n login patch is idempotent", () => {
  const once = patchLoginInputRetrySource(SOURCE);
  assert.equal(patchLoginInputRetrySource(once), once);
});

test("n8n login patch falls through to password when the email input becomes stale", async () => {
  const patched = patchLoginInputRetrySource(SOURCE);
  const emailSelectors = ["input[type='email']"];
  const passwordSelectors = ["input[type='password']"];
  const fills = [];
  let passwordAvailable = true;
  let targetReads = 0;

  const factory = new Function(
    "anyVisible",
    "firstVisibleTarget",
    "resolveMatchLocator",
    "firstUsableLocator",
    "clickFirstVisible",
    "pageWait",
    "isVisible",
    "retryTransientAccountLookup",
    `${patched}; return fillAdidasLoginIfPresent;`
  );
  const fillAdidasLoginIfPresent = factory(
    async (_page, selectors) => selectors === passwordSelectors,
    async (_page, selectors) => {
      targetReads += 1;
      assert.ok(targetReads < 20, "login retry should not spin after the password page appears");
      if (selectors === emailSelectors) return { kind: "email" };
      if (selectors === passwordSelectors && passwordAvailable) return { kind: "password" };
      return null;
    },
    (match) => ({
      async fill(value) {
        fills.push({ kind: match.kind, value });
      },
      async inputValue() {
        if (match.kind === "password") {
          passwordAvailable = false;
          return "secret";
        }
        return "user@example.com";
      },
    }),
    async () => ({ click: async () => {} }),
    async () => {},
    async () => {},
    async () => false,
    async () => {}
  );
  const page = {
    keyboard: { press: async () => {} },
    waitForLoadState: async () => {},
  };

  const handled = await fillAdidasLoginIfPresent(
    page,
    "user@example.com",
    "secret",
    {},
    { emailSelectors, passwordSelectors, signedInSelectors: [] }
  );

  assert.equal(handled, true);
  assert.deepEqual(fills, [{ kind: "password", value: "secret" }]);
});

test("n8n login patch upgrades the previous deployed retry helper", () => {
  const current = patchLoginInputRetrySource(SOURCE);
  const legacy = current
    .replace(",\n  skipSelectors = []", "")
    .replace(
      /    if \(\n      Array\.isArray\(skipSelectors\)[\s\S]*?      return false;\n    \}\n/,
      ""
    )
    .replace("        return true;", "        return;")
    .replace(
      /    const email = await firstVisibleTarget\(page, emailSelectors\);[\s\S]*?(?=    const passwordInput = await firstVisibleTarget\(page, passwordSelectors\);)/,
      [
        "    const email = await firstVisibleTarget(page, emailSelectors);",
        "    if (email) {",
        "      await fillLoginInputWithRetry(page, emailSelectors, username, 30000);",
        "      await clickFirstVisible(page, nextButtonSelectors);",
        "      handled = true;",
        "      continue;",
        "    }",
        "",
        "",
      ].join("\n")
    );

  const upgraded = patchLoginInputRetrySource(legacy);
  assert.match(upgraded, /skipSelectors = \[\]/);
  assert.match(upgraded, /if \(emailFilled\) \{/);
  assert.match(upgraded, /submitButtonSelectors\s+\);/);
  assert.equal(patchLoginInputRetrySource(upgraded), upgraded);
});

test("n8n login patch upgrades the password-transition image with live readback", () => {
  const current = patchLoginInputRetrySource(SOURCE);
  const previousImageSource = current.replace(
    /        await pageWait\(page, 100\);[\s\S]*?        lastError = new Error\("Login input was replaced before its value could be confirmed\."\);/,
    "        return true;"
  );

  assert.doesNotMatch(previousImageSource, /inputValue\(\{ timeout: 1000 \}\)/);
  const upgraded = patchLoginInputRetrySource(previousImageSource);
  assert.match(upgraded, /inputValue\(\{ timeout: 1000 \}\)/);
  assert.match(
    upgraded,
    /anyVisible\(page, \["input\[name='loginfmt'\]", "input\[name='passwd'\]"\]\)/
  );
  assert.match(upgraded, /submitSelectors = \[\]/);
  assert.equal(patchLoginInputRetrySource(upgraded), upgraded);
});
