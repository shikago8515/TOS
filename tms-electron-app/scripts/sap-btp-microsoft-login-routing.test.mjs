import assert from "node:assert/strict";
import test from "node:test";
import {
  fillCredentialFieldWithTransitionRecovery,
  GENERIC_PASSWORD_SELECTORS,
  isGenericLoginFormRoute,
  LOGIN_FORM_ROUTES,
  MICROSOFT_PASSWORD_SELECTORS,
  MICROSOFT_PRIMARY_SUBMIT_SELECTORS,
  normalizeCredentialFillTimeoutMs,
  resolveLoginFormRoute,
} from "../automation-apps/microsoft-login-n8n-demo/modules/sap-btp-login/login-form-routing.mjs";
import {
  STAY_SIGNED_IN_PROMPT_SELECTORS,
} from "../automation-apps/microsoft-login-n8n-demo/modules/sap-btp-login/stay-signed-in-routing.mjs";

const MICROSOFT_PASSWORD_URL =
  "https://login.microsoftonline.com/tenant/saml2?SAMLRequest=example";

test("Microsoft password submit uses only the exact primary button id", () => {
  assert.deepEqual(MICROSOFT_PRIMARY_SUBMIT_SELECTORS, ["#idSIButton9"]);
});

test("Stay signed in detection never treats the generic Back button as a prompt", () => {
  assert.equal(STAY_SIGNED_IN_PROMPT_SELECTORS.includes("#idBtn_Back"), false);
  assert.equal(STAY_SIGNED_IN_PROMPT_SELECTORS.includes("#KmsiDescription"), true);
});

test("password selectors exclude Microsoft's pre-rendered off-screen field", () => {
  for (const selector of [...MICROSOFT_PASSWORD_SELECTORS, ...GENERIC_PASSWORD_SELECTORS]) {
    assert.match(selector, /:not\(\[aria-hidden='true'\]\)/);
    assert.match(selector, /:not\(\.moveOffScreen\)/);
  }
});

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
    attempts: 1,
  });
});

test("credential fill fails closed when the page did not change", async () => {
  const locator = {
    async fill() {
      throw new Error("field is disabled");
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
    (error) => error.code === "CREDENTIAL_FIELD_READBACK_FAILED"
  );
});

test("credential fill re-acquires the field and verifies stable DOM readback", async () => {
  const expectedValue = "account@example.test";
  let currentValue = "";
  let locatorGeneration = 0;
  let sequentialTypingCount = 0;
  const acquireLocator = async () => {
    locatorGeneration += 1;
    const generation = locatorGeneration;
    return {
      async click() {},
      async fill(value) {
        currentValue = value;
        if (generation === 1) {
          currentValue = "";
        }
      },
      async pressSequentially(value) {
        sequentialTypingCount += 1;
        currentValue = value;
      },
      async inputValue() {
        return currentValue;
      },
    };
  };

  const result = await fillCredentialFieldWithTransitionRecovery({
    resolveLocator: acquireLocator,
    value: expectedValue,
    expectedRoute: LOGIN_FORM_ROUTES.MICROSOFT_EMAIL,
    readCurrentRoute: async () => LOGIN_FORM_ROUTES.MICROSOFT_EMAIL,
    timeoutMs: 45000,
  });

  assert.equal(result.filled, true);
  assert.equal(result.readbackVerified, true);
  assert.equal(result.attempts, 2);
  assert.equal(sequentialTypingCount, 1);
  assert.equal(currentValue, expectedValue);
  assert.equal(JSON.stringify(result).includes(expectedValue), false);
});

test("credential fill never reports success when DOM readback stays empty", async () => {
  const locator = {
    async click() {},
    async fill() {},
    async pressSequentially() {},
    async inputValue() {
      return "";
    },
  };

  await assert.rejects(
    fillCredentialFieldWithTransitionRecovery({
      resolveLocator: async () => locator,
      value: "account@example.test",
      expectedRoute: LOGIN_FORM_ROUTES.MICROSOFT_EMAIL,
      readCurrentRoute: async () => LOGIN_FORM_ROUTES.MICROSOFT_EMAIL,
      timeoutMs: 45000,
    }),
    (error) => error.code === "CREDENTIAL_FIELD_READBACK_FAILED"
  );
});

test("credential field fill timeout is kept short and bounded", () => {
  assert.equal(normalizeCredentialFillTimeoutMs(45000), 3000);
  assert.equal(normalizeCredentialFillTimeoutMs(1200), 1200);
  assert.equal(normalizeCredentialFillTimeoutMs(100), 500);
});
