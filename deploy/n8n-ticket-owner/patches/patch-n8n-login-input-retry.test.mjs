import assert from "node:assert/strict";
import test from "node:test";

import { patchLoginInputRetrySource } from "./patch-n8n-login-input-retry.mjs";

const SOURCE = `
async function demo(page, username, password, microsoftEmailSelectors, microsoftPasswordSelectors) {
  await page.fill("input[name='loginfmt']", username);
  await page.fill("input[name='passwd']", password);
}

async function fillAdidasLoginIfPresent(page, username, password, options, selectors) {
  const emailSelectors = selectors.emailSelectors;
  const passwordSelectors = selectors.passwordSelectors;
  const email = {};
  const passwordInput = {};
  await resolveMatchLocator(email).fill(username);
  await resolveMatchLocator(passwordInput).fill(password);
}
`;

test("n8n login patch retries inputs that Microsoft replaces during rendering", () => {
  const patched = patchLoginInputRetrySource(SOURCE);
  assert.match(patched, /async function fillLoginInputWithRetry/);
  assert.match(
    patched,
    /fillLoginInputWithRetry\(page, microsoftEmailSelectors, username, 30000\)/
  );
  assert.match(
    patched,
    /fillLoginInputWithRetry\(page, microsoftPasswordSelectors, password, 30000\)/
  );
  assert.match(
    patched,
    /fillLoginInputWithRetry\(page, emailSelectors, username, 30000\)/
  );
  assert.match(
    patched,
    /fillLoginInputWithRetry\(page, passwordSelectors, password, 30000\)/
  );
  assert.doesNotMatch(patched, /resolveMatchLocator\(email\)\.fill/);
});

test("n8n login patch is idempotent", () => {
  const once = patchLoginInputRetrySource(SOURCE);
  assert.equal(patchLoginInputRetrySource(once), once);
});
