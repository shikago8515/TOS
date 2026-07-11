import assert from "node:assert";
import test from "node:test";
import {
  applyBrowserModeFallbackMetadata,
  LOCAL_BROWSER_EXTENSION_FALLBACK_REASON,
  resolveLocalExtensionBrowserModePolicy,
} from "../automation-apps/shipping-automation-demo/shipping-browser-mode-policy.mjs";

test("Shipment Scan browser mode policy falls back to local when a local extension is required", () => {
  const policy = resolveLocalExtensionBrowserModePolicy({
    browserMode: "embedded_if_available",
    embedded: {
      sessionId: "session-1",
    },
  }, {
    requiresLocalBrowserExtension: true,
  });

  assert.equal(policy.requestedBrowserMode, "embedded_if_available");
  assert.equal(policy.browserModeFallbackReason, LOCAL_BROWSER_EXTENSION_FALLBACK_REASON);
  assert.equal(policy.runContext.browserMode, "local");
  assert.equal(policy.runContext.embedded.sessionId, "session-1");
});

test("Shipment Scan browser mode policy leaves local mode unchanged", () => {
  const policy = resolveLocalExtensionBrowserModePolicy({
    browserMode: "local",
  }, {
    requiresLocalBrowserExtension: true,
  });

  assert.equal(policy.requestedBrowserMode, "local");
  assert.equal(policy.browserModeFallbackReason, undefined);
  assert.equal(policy.runContext.browserMode, "local");
});

test("applyBrowserModeFallbackMetadata records public fallback metadata", () => {
  const activeRun = {
    browserMode: "embedded",
  };
  const policy = resolveLocalExtensionBrowserModePolicy(activeRun, {
    requiresLocalBrowserExtension: true,
  });

  applyBrowserModeFallbackMetadata(activeRun, policy);

  assert.equal(activeRun.browserMode, "local");
  assert.equal(activeRun.effectiveBrowserMode, "local");
  assert.equal(activeRun.requestedBrowserMode, "embedded");
  assert.equal(activeRun.browserModeFallbackReason, LOCAL_BROWSER_EXTENSION_FALLBACK_REASON);
  assert.equal(activeRun.browserRunContext.browserMode, "local");
});
