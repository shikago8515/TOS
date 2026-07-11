import assert from "node:assert";
import test from "node:test";
import {
  createBrowserSession,
  selectEmbeddedCdpPage,
} from "../automation-apps/playwright-console/lib/browser/browser-session-factory.mjs";

class FakePage {
  constructor(url) {
    this.currentUrl = url;
  }

  url() {
    return this.currentUrl;
  }
}

class FakeContext {
  constructor(pages = []) {
    this.contextPages = pages;
  }

  pages() {
    return this.contextPages;
  }

  async newPage() {
    const page = new FakePage("about:blank");
    this.contextPages.push(page);
    return page;
  }

  async close() {}
}

class FakeBrowser {
  constructor(contexts = []) {
    this.browserContexts = contexts;
    this.closed = false;
  }

  contexts() {
    return this.browserContexts;
  }

  async newContext() {
    const context = new FakeContext();
    this.browserContexts.push(context);
    return context;
  }

  async close() {
    this.closed = true;
  }
}

test("selectEmbeddedCdpPage selects the page whose URL matches the descriptor", async () => {
  const expected = new FakePage("data:text/html,target-session");
  const browser = new FakeBrowser([
    new FakeContext([new FakePage("about:blank")]),
    new FakeContext([expected]),
  ]);

  const selected = await selectEmbeddedCdpPage({
    browser,
    targetSelectionTimeoutMs: 1,
    targetUrl: "data:text/html,target-session",
  });

  assert.equal(selected.page, expected);
});

test("selectEmbeddedCdpPage waits for the descriptor page to appear", async () => {
  const expected = new FakePage("data:text/html,delayed-target");
  const context = new FakeContext([new FakePage("about:blank")]);
  const browser = new FakeBrowser([context]);

  setTimeout(() => {
    context.contextPages.push(expected);
  }, 15);

  const selected = await selectEmbeddedCdpPage({
    browser,
    pollIntervalMs: 5,
    targetSelectionTimeoutMs: 100,
    targetUrl: "data:text/html,delayed-target",
  });

  assert.equal(selected.page, expected);
});

test("selectEmbeddedCdpPage rejects ambiguous CDP targets instead of taking about:blank", async () => {
  const browser = new FakeBrowser([
    new FakeContext([new FakePage("about:blank"), new FakePage("about:blank")]),
  ]);

  await assert.rejects(
    () => selectEmbeddedCdpPage({
      browser,
      targetSelectionTimeoutMs: 1,
      targetUrl: "data:text/html,missing-session",
    }),
    /Embedded browser CDP target not found/,
  );
});

test("embedded CDP sessions are marked as single-page sessions", async () => {
  const expected = new FakePage("data:text/html,embedded-session");
  const cdpBrowser = new FakeBrowser([
    new FakeContext([expected]),
  ]);

  const session = await createBrowserSession({
    browserEngines: {
      chromium: {
        connectOverCDP: async () => cdpBrowser,
      },
    },
    runContext: {
      browserMode: "embedded",
      embedded: {
        cdpUrl: "http://127.0.0.1:9335",
        targetSelectionTimeoutMs: 1,
        url: "data:text/html,embedded-session",
      },
      headless: false,
      runId: "run-embedded",
    },
  });

  assert.equal(session.page, expected);
  assert.equal(session.singlePage, true);
  assert.equal(session.canCreatePages, false);
  assert.equal(session.runContext.effectiveBrowserMode, "embedded");
  assert.equal(session.runContext.singlePage, true);
});

test("embedded_if_available falls back to local browser when the CDP target is missing", async () => {
  let localLaunchCount = 0;
  const localBrowser = new FakeBrowser();
  const cdpBrowser = new FakeBrowser([
    new FakeContext([new FakePage("about:blank")]),
  ]);

  const session = await createBrowserSession({
    browserEngines: {
      chromium: {
        connectOverCDP: async () => cdpBrowser,
        launch: async () => {
          localLaunchCount += 1;
          return localBrowser;
        },
      },
    },
    config: {
      headless: false,
    },
    runContext: {
      browserMode: "embedded_if_available",
      embedded: {
        cdpUrl: "http://127.0.0.1:9335",
        targetSelectionTimeoutMs: 1,
        url: "data:text/html,missing-session",
      },
      headless: false,
      runId: "run-1",
    },
  });

  assert.equal(localLaunchCount, 1);
  assert.equal(session.runContext.effectiveBrowserMode, "local");
  assert.equal(session.page.url(), "about:blank");
});

test("embedded_if_available falls back to local browser when no CDP descriptor is provided", async () => {
  let localLaunchCount = 0;
  const logs = [];
  const localBrowser = new FakeBrowser();

  const session = await createBrowserSession({
    browserEngines: {
      chromium: {
        launch: async () => {
          localLaunchCount += 1;
          return localBrowser;
        },
      },
    },
    log: (message, payload) => logs.push({ message, payload }),
    purpose: "po-auto-download",
    runContext: {
      browserMode: "embedded_if_available",
      runId: "run-2",
    },
  });

  assert.equal(localLaunchCount, 1);
  assert.equal(session.runContext.effectiveBrowserMode, "local");
  assert.equal(logs.length, 1);
  assert.match(logs[0].message, /without CDP descriptor/);
  assert.equal(logs[0].payload.runId, "run-2");
});

test("strict embedded mode fails instead of silently launching a local browser without a CDP descriptor", async () => {
  let localLaunchCount = 0;

  await assert.rejects(
    () => createBrowserSession({
      browserEngines: {
        chromium: {
          launch: async () => {
            localLaunchCount += 1;
            return new FakeBrowser();
          },
        },
      },
      runContext: {
        browserMode: "embedded",
        runId: "run-3",
      },
    }),
    /requires an embedded CDP descriptor/,
  );

  assert.equal(localLaunchCount, 0);
});
