import assert from "node:assert";
import test from "node:test";
import { attachActiveRunBrowserSession } from "../automation-apps/playwright-console/lib/browser/active-run-browser-session.mjs";
import {
  attachActiveRunMetadata,
  browserQueueMetadataFromBody,
  createBrowserRunContext,
  browserMetadataFromActiveRun,
  resolveBrowserRunId,
} from "../automation-apps/playwright-console/lib/browser/browser-run-context.mjs";

test("active run metadata reflects attached browser session effective mode", () => {
  const activeRun = {
    runId: "run-1",
    browserMode: "embedded_if_available",
    browserRunContext: {
      browserMode: "embedded_if_available",
      embedded: {
        sessionId: "session-1",
        tabId: "browser:session-1",
        partition: "hermes-automation-session-1",
        url: "data:text/html,target",
      },
      profile: {
        mode: "ephemeral",
      },
    },
  };

  attachActiveRunBrowserSession(activeRun, {
    browserSession: {
      runContext: {
        browserMode: "embedded_if_available",
        effectiveBrowserMode: "embedded",
        embedded: {
          sessionId: "session-1",
          tabId: "browser:session-1",
          partition: "hermes-automation-session-1",
          url: "data:text/html,target",
        },
        profile: {
          mode: "ephemeral",
        },
      },
    },
  });

  assert.equal(activeRun.effectiveBrowserMode, "embedded");
  assert.equal(activeRun.browserSessionId, "session-1");
  assert.equal(activeRun.browserTabId, "browser:session-1");
  assert.equal(JSON.stringify(activeRun).includes("__tosActiveRunBrowserHandles"), false);
});

test("attachActiveRunMetadata returns public browser metadata for completed results", () => {
  const activeRun = {
    runId: "run-2",
    browserMode: "embedded_if_available",
    browserModeFallbackReason: "requires-local-browser-extension",
    effectiveBrowserMode: "local",
    browserSessionId: "session-2",
    browserTabId: "browser:session-2",
    browserPartition: "hermes-automation-session-2",
    browserUrl: "data:text/html,target-2",
    browserProfileMode: "ephemeral",
    requestedBrowserMode: "embedded_if_available",
  };

  const metadata = browserMetadataFromActiveRun(activeRun);
  const result = attachActiveRunMetadata({
    ok: true,
    message: "done",
  }, activeRun);

  assert.deepEqual(metadata, {
    runId: "run-2",
    browserMode: "embedded_if_available",
    browserModeFallbackReason: "requires-local-browser-extension",
    effectiveBrowserMode: "local",
    browserSessionId: "session-2",
    browserTabId: "browser:session-2",
    browserPartition: "hermes-automation-session-2",
    browserUrl: "data:text/html,target-2",
    browserProfileMode: "ephemeral",
    requestedBrowserMode: "embedded_if_available",
  });
  assert.deepEqual(result, {
    ok: true,
    message: "done",
    ...metadata,
  });
});

test("createBrowserRunContext honors a full browserRunContext descriptor from request bodies", () => {
  const context = createBrowserRunContext({
    browserMode: "local",
    browserRunContext: {
      automationId: "frontend-automation",
      browserMode: "embedded_if_available",
      embedded: {
        cdpUrl: "http://127.0.0.1:9335",
        partition: "hermes-automation-session-3",
        sessionId: "session-3",
        tabId: "browser:session-3",
        url: "data:text/html,target-3",
      },
      profile: {
        mode: "persistent",
        profileId: "infornexus-main",
      },
      runId: "frontend-run",
    },
  }, {
    runId: "executor-run",
  });

  assert.equal(context.runId, "executor-run");
  assert.equal(context.automationId, "frontend-automation");
  assert.equal(context.browserMode, "embedded_if_available");
  assert.equal(context.embedded.sessionId, "session-3");
  assert.equal(context.embedded.cdpUrl, "http://127.0.0.1:9335");
  assert.equal(context.profile.mode, "persistent");
  assert.equal(context.profile.profileId, "infornexus-main");
});

test("resolveBrowserRunId keeps frontend and backend run ids aligned", () => {
  assert.equal(resolveBrowserRunId({
    runId: "frontend-run",
    backendRunId: "backend-run",
    browserRunContext: {
      runId: "context-run",
    },
  }, "executor-fallback"), "frontend-run");

  assert.equal(resolveBrowserRunId({
    backend_run_id: "backend-snake-run",
  }, "executor-fallback"), "backend-snake-run");

  assert.equal(resolveBrowserRunId({
    browserRunContext: {
      runId: "context-run",
    },
  }, "executor-fallback"), "context-run");

  assert.equal(resolveBrowserRunId({
    embeddedBrowser: {
      runId: "embedded-run",
    },
  }, "executor-fallback"), "embedded-run");

  assert.equal(resolveBrowserRunId({}, "executor-fallback"), "executor-fallback");
});

test("createBrowserRunContext uses backend run ids when executor run id is absent", () => {
  const context = createBrowserRunContext({
    backendRunId: "backend-run",
    automationId: "frontend-automation",
    browserMode: "embedded",
  });

  assert.equal(context.runId, "backend-run");
  assert.equal(context.automationId, "frontend-automation");
  assert.equal(context.browserMode, "embedded");
});

test("browserQueueMetadataFromBody exposes cancellable run and browser session metadata", () => {
  const metadata = browserQueueMetadataFromBody({
    backendRunId: "backend-run",
    browserMode: "embedded_if_available",
    embeddedBrowser: {
      partition: "hermes-automation-backend-run",
      sessionId: "session-queue",
      tabId: "browser:session-queue",
      url: "data:text/html,queue",
    },
    browserProfile: {
      mode: "ephemeral",
    },
  }, {
    moduleId: "packing-list-auto-download",
    title: "Packing List Auto Download",
  });

  assert.deepEqual(metadata, {
    moduleId: "packing-list-auto-download",
    title: "Packing List Auto Download",
    runId: "backend-run",
    browserMode: "embedded_if_available",
    browserSessionId: "session-queue",
    browserTabId: "browser:session-queue",
    browserPartition: "hermes-automation-backend-run",
    browserUrl: "data:text/html,queue",
    browserProfileMode: "ephemeral",
  });
});
