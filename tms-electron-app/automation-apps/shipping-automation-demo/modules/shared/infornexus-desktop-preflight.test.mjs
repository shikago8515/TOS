import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  assertInforNexusDesktopBridgeInstallationReady,
  DESKTOP_UTILITY_TIMEOUT_CODE,
  waitForInforNexusDesktopBridgeReady,
  WEB_EXTENSION_PREFLIGHT_CODE,
} from "./infornexus-desktop-preflight.mjs";

test("installation preflight requires visible Chromium, complete extension and native host", () => {
  const extensionPath = mkdtempSync(path.join(os.tmpdir(), "tos-infor-extension-"));
  try {
    for (const fileName of ["manifest.json", "content.js", "webextensioncomm.js"]) {
      writeFileSync(path.join(extensionPath, fileName), fileName, "utf8");
    }
    assert.doesNotThrow(() => assertInforNexusDesktopBridgeInstallationReady({
      browserName: "chromium",
      browserLaunchOptions: { headless: false },
      extensionPath,
      diagnostics: { nativeHostRegistered: true, activeBrowser: "chrome" },
    }));
    assert.throws(() => assertInforNexusDesktopBridgeInstallationReady({
      browserName: "chromium",
      browserLaunchOptions: { headless: true },
      extensionPath,
      diagnostics: { nativeHostRegistered: true },
    }), error => error.code === WEB_EXTENSION_PREFLIGHT_CODE);
  } finally {
    rmSync(extensionPath, { recursive: true, force: true });
  }
});

test("runtime preflight confirms the injected extension has a Desktop Utility port", async () => {
  const page = createPage([
    { scriptLoaded: true, currentPort: "" },
    { scriptLoaded: true, currentPort: "49621" },
  ]);
  const result = await waitForInforNexusDesktopBridgeReady({
    page,
    timeoutMs: 2000,
    getConnectionIssue: async () => ({ detected: false, text: "" }),
  });
  assert.equal(result.currentPort, "49621");
});

test("runtime preflight reports Desktop Utility when extension loads without a port", async () => {
  const page = createPage([{ scriptLoaded: true, currentPort: "" }]);
  await assert.rejects(
    waitForInforNexusDesktopBridgeReady({
      page,
      timeoutMs: 1000,
      desktopUtilityErrorMessage: "Desktop Utility 未连接。",
    }),
    error => error.code === DESKTOP_UTILITY_TIMEOUT_CODE && /Desktop Utility/.test(error.message),
  );
});

function createPage(probes) {
  let index = 0;
  return {
    frames() {
      return [{
        async evaluate() {
          const probe = probes[Math.min(index, probes.length - 1)];
          index += 1;
          return probe;
        },
      }];
    },
    async waitForTimeout() {
      await new Promise(resolve => setTimeout(resolve, 10));
    },
  };
}
