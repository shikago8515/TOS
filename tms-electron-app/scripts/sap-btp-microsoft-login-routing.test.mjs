import assert from "node:assert/strict";
import test from "node:test";
import {
  fillCredentialFieldWithTransitionRecovery,
  isGenericLoginFormRoute,
  LOGIN_FORM_ROUTES,
  normalizeCredentialFillTimeoutMs,
  resolveLoginFormRoute,
} from "../automation-apps/microsoft-login-n8n-demo/modules/sap-btp-login/login-form-routing.mjs";

const MICROSOFT_PASSWORD_URL =
  "https://login.microsoftonline.com/tenant/saml2?SAMLRequest=example";

test("Microsoft password state wins when the email form was just replaced", () => {
  const route = resolveLoginFormRoute({
    url: MICROSOFT_PASSWORD_URL,
    microsoftEmailVisible: false,
    microsoftPasswordVisible: true,
    genericEmailVisible: true,
    genericPasswordVisible: true,
  });

  assert.equal(route, LOGIN_FORM_ROUTES.MICROSOFT_PASSWORD);
  assert.equal(isGenericLoginFormRoute(route), false);
});

test("Microsoft navigation state never falls through to the generic Adidas form", () => {
  assert.equal(
    resolveLoginFormRoute({
      url: MICROSOFT_PASSWORD_URL,
      genericEmailVisible: true,
    }),
    LOGIN_FORM_ROUTES.MICROSOFT_EMAIL
  );
  assert.equal(
    resolveLoginFormRoute({ url: MICROSOFT_PASSWORD_URL }),
    LOGIN_FORM_ROUTES.MICROSOFT_TRANSITION
  );
});

test("generic login prioritizes an already-visible password field", () => {
  assert.equal(
    resolveLoginFormRoute({
      url: "https://sso.example.test/login",
      genericEmailVisible: true,
      genericPasswordVisible: true,
    }),
    LOGIN_FORM_ROUTES.GENERIC_PASSWORD
  );
});

test("stale email locator recovers when Microsoft has reached the password page", async () => {
  let receivedTimeout = 0;
  const locator = {
    async fill(_value, options) {
      receivedTimeout = options.timeout;
      throw new Error("locator.fill timed out while waiting for input[type='email']");
    },
  };

  const result = await fillCredentialFieldWithTransitionRecovery({
    locator,
    value: "account@example.test",
    expectedRoute: LOGIN_FORM_ROUTES.MICROSOFT_EMAIL,
    readCurrentRoute: async () => LOGIN_FORM_ROUTES.MICROSOFT_PASSWORD,
    timeoutMs: 45000,
  });

  assert.equal(receivedTimeout, 3000);
  assert.deepEqual(result, {
    filled: false,
    transitioned: true,
    route: LOGIN_FORM_ROUTES.MICROSOFT_PASSWORD,
  });
});

test("credential fill preserves real errors when the page did not change", async () => {
  const expectedError = new Error("field is disabled");
  const locator = {
    async fill() {
      throw expectedError;
    },
  };

  await assert.rejects(
    fillCredentialFieldWithTransitionRecovery({
      locator,
      value: "account@example.test",
      expectedRoute: LOGIN_FORM_ROUTES.MICROSOFT_EMAIL,
      readCurrentRoute: async () => LOGIN_FORM_ROUTES.MICROSOFT_EMAIL,
      timeoutMs: 45000,
    }),
    (error) => error === expectedError
  );
});

test("credential field fill timeout is kept short and bounded", () => {
  assert.equal(normalizeCredentialFillTimeoutMs(45000), 3000);
  assert.equal(normalizeCredentialFillTimeoutMs(1200), 1200);
  assert.equal(normalizeCredentialFillTimeoutMs(100), 500);
});
