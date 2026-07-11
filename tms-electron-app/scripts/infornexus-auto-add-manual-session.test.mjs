import assert from "node:assert";
import test from "node:test";
import { createInfornexusAutoAddManualSessionManager } from "../automation-apps/shipping-automation-demo/infornexus-auto-add-page.mjs";

class FakePage {
  constructor(id) {
    this.closed = false;
    this.id = id;
    this.pageUrl = "about:blank";
    this.listeners = new Map();
  }

  async goto(url) {
    this.pageUrl = String(url);
  }

  async title() {
    return `Manual ${this.id}`;
  }

  url() {
    return this.pageUrl;
  }

  isClosed() {
    return this.closed;
  }

  on(eventName, callback) {
    this.listeners.set(eventName, callback);
  }

  setDefaultNavigationTimeout() {}

  setDefaultTimeout() {}

  async waitForLoadState() {}

  async waitForTimeout() {}
}

test("Infor Nexus auto-add manual manager keeps multiple sessions open", async () => {
  const closedSessions = [];
  let nextId = 0;
  const manager = createInfornexusAutoAddManualSessionManager({
    config: {
      autoAddSearchUrl: "/en/trade/Search.jsp?___bounce=1",
      loginUrl: "https://network.infornexus.com/en/trade/login.jsp",
      navigationTimeoutMs: 1000,
      postLoginWaitMs: 0,
    },
    createBrowserSession: async () => {
      nextId += 1;
      const id = nextId;
      const page = new FakePage(id);
      return {
        browser: {},
        context: {},
        page,
        close: async () => {
          page.closed = true;
          closedSessions.push(id);
        },
      };
    },
    ensureLoggedIn: async () => {},
    showAutomationBadge: async () => {},
  });

  const first = await manager.open({ username: "a", password: "b" });
  const second = await manager.open({ username: "a", password: "b" });

  assert.notEqual(first.manualSessionId, second.manualSessionId);
  assert.equal(closedSessions.length, 0);
  assert.equal(manager.getSessionSummaries().length, 2);
  assert.equal(manager.getSessionSummary().manualSessionId, second.manualSessionId);

  const closeResult = await manager.closeAll("test-shutdown");

  assert.equal(closeResult.count, 2);
  assert.equal(manager.getSessionSummaries().length, 0);
  assert.deepEqual(closedSessions, [1, 2]);
});
