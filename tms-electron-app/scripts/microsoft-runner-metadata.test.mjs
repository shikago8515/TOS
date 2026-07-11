import assert from "node:assert";
import test from "node:test";
import { createDirectRouteHandler } from "../automation-apps/microsoft-login-n8n-demo/shared/direct-runner.mjs";
import { createLocalWorkbookRouteHandler } from "../automation-apps/microsoft-login-n8n-demo/shared/local-file-runner.mjs";
import { attachActiveRunMetadata } from "../automation-apps/playwright-console/lib/browser/browser-run-context.mjs";

function createDeps(body = {}) {
  const state = {
    activeRun: null,
    lastRun: null,
    response: null,
  };

  return {
    state,
    deps: {
      attachActiveRunMetadata,
      authorize: () => undefined,
      clearActiveRun: () => {
        state.activeRun = null;
      },
      extractRowsFromWorkbookPayload: () => [{ caseNumber: "C1" }],
      getActiveRun: () => state.activeRun,
      normalizeRunOptions: (requestBody) => ({
        browser: "chromium",
        browserMode: requestBody.browserMode,
        headless: false,
      }),
      normalizeUploadFileName: () => "input.xlsx",
      persistRunArtifacts: async () => ({ resultJsonPath: "result.json" }),
      readJsonBody: async () => body,
      sendJson: (_res, statusCode, payload) => {
        state.response = { payload, statusCode };
      },
      setActiveRun: (run) => {
        state.activeRun = {
          ...run,
          runId: "run-shared",
          browserRunContext: {
            browserMode: run.browserMode,
            embedded: {
              sessionId: "session-shared",
              tabId: "browser:session-shared",
              partition: "hermes-automation-session-shared",
              url: "data:text/html,shared",
            },
            profile: {
              mode: "ephemeral",
            },
          },
          effectiveBrowserMode: "embedded",
        };
        return state.activeRun;
      },
      setLastRun: (run) => {
        state.lastRun = run;
      },
    },
  };
}

test("local workbook runner includes browser metadata in response and lastRun", async () => {
  const { deps, state } = createDeps({ browserMode: "embedded_if_available" });
  const handler = createLocalWorkbookRouteHandler(deps, {
    moduleDefinition: {
      id: "sap-btp-login",
      title: "SAP BTP Login",
    },
    runWorkflow: async () => ({
      ok: true,
      generatedAt: "2026-07-05T00:00:00.000Z",
      finalUrl: "https://example.test",
    }),
    buildLastRun: ({ result }) => ({
      finishedAt: result.generatedAt,
      finalUrl: result.finalUrl,
      moduleId: "sap-btp-login",
    }),
  });

  await handler({}, {});

  assert.equal(state.response.statusCode, 200);
  assert.equal(state.response.payload.browserMode, "embedded_if_available");
  assert.equal(state.response.payload.effectiveBrowserMode, "embedded");
  assert.equal(state.response.payload.browserSessionId, "session-shared");
  assert.equal(state.lastRun.browserTabId, "browser:session-shared");
});

test("direct runner includes browser metadata in response and lastRun", async () => {
  const { deps, state } = createDeps({ browserMode: "embedded" });
  const handler = createDirectRouteHandler(deps, {
    moduleDefinition: {
      id: "ticket-owner-statistics",
      title: "Ticket Owner Statistics",
    },
    runWorkflow: async () => ({
      ok: true,
      generatedAt: "2026-07-05T00:00:00.000Z",
      finalUrl: "https://example.test/tickets",
    }),
    buildLastRun: ({ result }) => ({
      finishedAt: result.generatedAt,
      finalUrl: result.finalUrl,
      moduleId: "ticket-owner-statistics",
    }),
  });

  await handler({}, {});

  assert.equal(state.response.statusCode, 200);
  assert.equal(state.response.payload.browserMode, "embedded");
  assert.equal(state.response.payload.effectiveBrowserMode, "embedded");
  assert.equal(state.response.payload.browserSessionId, "session-shared");
  assert.equal(state.lastRun.browserPartition, "hermes-automation-session-shared");
});
