export const LOGIN_FORM_ROUTES = Object.freeze({
  SIGNED_IN: "signed-in",
  MICROSOFT_EMAIL: "microsoft-email",
  MICROSOFT_PASSWORD: "microsoft-password",
  MICROSOFT_TRANSITION: "microsoft-transition",
  GENERIC_EMAIL: "generic-email",
  GENERIC_PASSWORD: "generic-password",
  UNKNOWN: "unknown",
});

export const MICROSOFT_EMAIL_SELECTORS = Object.freeze([
  "input[name='loginfmt']",
]);

export const MICROSOFT_PASSWORD_SELECTORS = Object.freeze([
  "input[name='passwd']:not([aria-hidden='true']):not(.moveOffScreen)",
]);

export const MICROSOFT_PRIMARY_SUBMIT_SELECTORS = Object.freeze([
  "#idSIButton9",
]);

export const GENERIC_EMAIL_SELECTORS = Object.freeze([
  "input[type='email']",
  "input[placeholder*='example.com']",
  "input[placeholder*='someone']",
  "input[name='username']",
  "input[name='login']",
  "input[id*='user']",
]);

export const GENERIC_PASSWORD_SELECTORS = Object.freeze([
  "input[type='password']:not([aria-hidden='true']):not(.moveOffScreen)",
  "input[name='password']:not([aria-hidden='true']):not(.moveOffScreen)",
  "input[id*='password']:not([aria-hidden='true']):not(.moveOffScreen)",
]);

const EMAIL_ROUTES = new Set([
  LOGIN_FORM_ROUTES.MICROSOFT_EMAIL,
  LOGIN_FORM_ROUTES.GENERIC_EMAIL,
]);

const PASSWORD_ROUTES = new Set([
  LOGIN_FORM_ROUTES.MICROSOFT_PASSWORD,
  LOGIN_FORM_ROUTES.GENERIC_PASSWORD,
]);

export function isMicrosoftLoginUrl(value) {
  try {
    const hostname = new URL(String(value || "")).hostname.toLowerCase();
    return (
      hostname === "login.microsoftonline.com" ||
      hostname.endsWith(".login.microsoftonline.com")
    );
  } catch {
    return false;
  }
}

export function resolveLoginFormRoute(state = {}) {
  if (state.signedInVisible) {
    return LOGIN_FORM_ROUTES.SIGNED_IN;
  }

  const microsoftUrl = isMicrosoftLoginUrl(state.url);

  // Password always wins over email. Microsoft can replace the email form with
  // the password form between Playwright's visibility check and fill call.
  if (state.microsoftPasswordVisible || (microsoftUrl && state.genericPasswordVisible)) {
    return LOGIN_FORM_ROUTES.MICROSOFT_PASSWORD;
  }
  if (state.microsoftEmailVisible || (microsoftUrl && state.genericEmailVisible)) {
    return LOGIN_FORM_ROUTES.MICROSOFT_EMAIL;
  }
  if (microsoftUrl) {
    return LOGIN_FORM_ROUTES.MICROSOFT_TRANSITION;
  }
  if (state.genericPasswordVisible) {
    return LOGIN_FORM_ROUTES.GENERIC_PASSWORD;
  }
  if (state.genericEmailVisible) {
    return LOGIN_FORM_ROUTES.GENERIC_EMAIL;
  }
  return LOGIN_FORM_ROUTES.UNKNOWN;
}

export function isGenericLoginFormRoute(route) {
  return (
    route === LOGIN_FORM_ROUTES.GENERIC_EMAIL ||
    route === LOGIN_FORM_ROUTES.GENERIC_PASSWORD
  );
}

export function normalizeCredentialFillTimeoutMs(navigationTimeoutMs) {
  const parsed = Number(navigationTimeoutMs);
  const bounded = Number.isFinite(parsed) && parsed > 0 ? parsed : 3000;
  return Math.max(500, Math.min(bounded, 3000));
}

export function isRecoverableLoginFormTransition(previousRoute, currentRoute) {
  if (previousRoute === currentRoute || currentRoute === LOGIN_FORM_ROUTES.UNKNOWN) {
    return false;
  }
  if (currentRoute === LOGIN_FORM_ROUTES.SIGNED_IN) {
    return true;
  }
  if (EMAIL_ROUTES.has(previousRoute)) {
    return (
      PASSWORD_ROUTES.has(currentRoute) ||
      currentRoute === LOGIN_FORM_ROUTES.MICROSOFT_TRANSITION
    );
  }
  if (PASSWORD_ROUTES.has(previousRoute)) {
    return currentRoute === LOGIN_FORM_ROUTES.MICROSOFT_TRANSITION;
  }
  return false;
}

export async function fillCredentialFieldWithTransitionRecovery({
  locator,
  resolveLocator,
  value,
  expectedRoute,
  readCurrentRoute,
  timeoutMs,
  waitForStability = async () => {},
  maxAttempts = 3,
}) {
  const boundedTimeoutMs = normalizeCredentialFillTimeoutMs(timeoutMs);
  const boundedAttempts = Math.max(1, Math.min(Number(maxAttempts) || 1, 3));
  const acquireLocator = typeof resolveLocator === "function"
    ? resolveLocator
    : async () => locator;
  let lastError = null;

  for (let attempt = 1; attempt <= boundedAttempts; attempt += 1) {
    const currentLocator = await acquireLocator();
    if (!currentLocator) {
      lastError = new Error("Credential field is no longer available.");
    } else {
      try {
        if (attempt > 1 && typeof currentLocator.pressSequentially === "function") {
          await currentLocator.click({ timeout: boundedTimeoutMs });
          await currentLocator.fill("", { timeout: boundedTimeoutMs });
          await currentLocator.pressSequentially(value, { delay: 20 });
        } else {
          await currentLocator.fill(value, { timeout: boundedTimeoutMs });
        }

        // Microsoft can re-render the form immediately after fill() resolves.
        // Re-acquire the live field and verify its DOM value before submit is allowed.
        await waitForStability();
        const currentRoute = await readCurrentRoute();
        if (isRecoverableLoginFormTransition(expectedRoute, currentRoute)) {
          return {
            filled: false,
            transitioned: true,
            route: currentRoute,
            attempts: attempt,
          };
        }

        const verificationLocator = await acquireLocator();
        if (!verificationLocator) {
          lastError = new Error("Credential field was replaced before verification.");
          continue;
        }
        const actualValue = await verificationLocator.inputValue({ timeout: boundedTimeoutMs });
        if (actualValue === value) {
          return {
            filled: true,
            transitioned: false,
            route: expectedRoute,
            attempts: attempt,
            readbackVerified: true,
          };
        }
        lastError = new Error("Credential field value did not remain stable.");
      } catch (error) {
        lastError = error;
        const currentRoute = await readCurrentRoute();
        if (isRecoverableLoginFormTransition(expectedRoute, currentRoute)) {
          return {
            filled: false,
            transitioned: true,
            route: currentRoute,
            attempts: attempt,
          };
        }
      }
    }
  }

  const error = new Error("Credential field could not be verified before submit.");
  error.code = "CREDENTIAL_FIELD_READBACK_FAILED";
  error.lastFailureName = lastError?.name || "Error";
  throw error;
}
