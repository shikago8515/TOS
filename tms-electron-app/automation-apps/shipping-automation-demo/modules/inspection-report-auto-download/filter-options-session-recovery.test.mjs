import assert from "node:assert/strict";
import test from "node:test";

import { createInspectionReportAutoDownloadAutomation } from "./index.mjs";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("filter options refresh the persistent TradeBeyond session once after a restarted helper returns an expired token", async () => {
  const originalFetch = globalThis.fetch;
  let authorizationReads = 0;
  let refreshed = false;
  globalThis.fetch = async (url) => {
    const requestUrl = String(url);
    if (!refreshed && requestUrl.includes("/api/")) {
      return jsonResponse({ message: "expired" }, 401);
    }
    if (requestUrl.includes("view")) return jsonResponse({ columns: [] });
    if (requestUrl.includes("inspectReport")) return jsonResponse({ content: [] });
    return jsonResponse({ workingFor: [] });
  };

  try {
    const manager = {
      baseUrl: "https://adidas.tradebeyond.com",
      async getRequestAuthorization(options) {
        authorizationReads += 1;
        if (options.forceBrowserRefresh) refreshed = true;
        return {
          headers: { Authorization: `Bearer token-${authorizationReads}` },
        };
      },
      async updateRequestAuthorization() {},
    };
    const automation = createInspectionReportAutoDownloadAutomation({
      config: { inspectionReportBaseUrl: "https://adidas.tradebeyond.com" },
      log() {},
      tradeBeyondSessionManager: manager,
    });

    const result = await automation.handleFilterOptions();

    assert.equal(result.statusCode, 200);
    assert.equal(result.body.ok, true);
    assert.equal(authorizationReads, 2);
    assert.equal(refreshed, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
