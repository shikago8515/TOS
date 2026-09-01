import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildGoodsDispatchResultWorkbookRows,
  persistGoodsDispatchApprovalArtifacts,
} from "./artifacts.mjs";
import {
  GOODS_DISPATCH_WORKFLOW_ID,
  GOODS_DISPATCH_WORKFLOW_VERSION,
  GOODS_DISPATCH_PO_FILTER_LABEL_PATTERN,
  mergeGoodsDispatchGroupResults,
  prepareGoodsDispatchApprovalRun,
  runGoodsDispatchApprovalActionSequence,
} from "./goods-dispatch-workflow.mjs";
import {
  classifyInforNexusPageState,
  ensureDispatchLoggedIn,
} from "./login.mjs";
import {
  normalizeCheckpointConfig,
  resolveCheckpointBackendBaseUrl,
} from "./index.mjs";
import { createPackingListDispatchAutomationRequestSession } from "./request-session.mjs";

const workbook = {
  groups: [
    { no: "INV-001", poNumbers: ["PO-001"] },
    { no: "INV-002", poNumbers: ["PO-002"] },
    { no: "INV-003", poNumbers: ["PO-003"] },
  ],
  poNumbers: ["PO-001", "PO-002", "PO-003"],
};

const checkpoint = {
  workflowId: GOODS_DISPATCH_WORKFLOW_ID,
  workflowVersion: GOODS_DISPATCH_WORKFLOW_VERSION,
  mode: "continue",
  items: [
    { no: "INV-001", status: "success" },
    { no: "INV-002", status: "failed" },
    { no: "INV-003", status: "success" },
  ],
  groupResults: [
    {
      workflowId: GOODS_DISPATCH_WORKFLOW_ID,
      workflowVersion: GOODS_DISPATCH_WORKFLOW_VERSION,
      no: "INV-001",
      ok: true,
      found: true,
      validateClicked: true,
      approveClicked: true,
    },
    {
      workflowId: GOODS_DISPATCH_WORKFLOW_ID,
      workflowVersion: GOODS_DISPATCH_WORKFLOW_VERSION,
      no: "INV-002",
      ok: false,
      found: true,
      validateClicked: true,
      approveClicked: false,
      error: "Approve not found",
    },
    {
      workflowId: GOODS_DISPATCH_WORKFLOW_ID,
      workflowVersion: GOODS_DISPATCH_WORKFLOW_VERSION,
      no: "INV-003",
      ok: true,
      found: false,
      validateClicked: null,
      approveClicked: null,
    },
  ],
};

function prepareWithMode(resumeMode, snapshot = checkpoint) {
  const activeRun = { runId: `run-${resumeMode}` };
  const result = prepareGoodsDispatchApprovalRun({
    activeRun,
    workbook,
    resumeMode,
    checkpoint: { snapshot },
  });
  return { activeRun, result };
}

const continued = prepareWithMode("continue");
assert.deepEqual(continued.result.groups.map((item) => item.no), ["INV-002"]);
assert.equal(continued.result.skippedGroupResults.length, 2);
assert.equal(continued.activeRun.progress.pendingGroupCount, 1);
assert.equal(continued.activeRun.progress.skippedGroupCount, 2);

const retryFailed = prepareWithMode("retry-failed");
assert.deepEqual(retryFailed.result.groups.map((item) => item.no), ["INV-002"]);
assert.equal(retryFailed.result.skippedGroupResults.length, 2);

const restarted = prepareWithMode("restart");
assert.deepEqual(restarted.result.groups.map((item) => item.no), ["INV-001", "INV-002", "INV-003"]);
assert.equal(restarted.result.skippedGroupResults.length, 0);

const legacyCheckpoint = {
  items: [{ no: "INV-001", status: "success" }],
  groupResults: [{ no: "INV-001", ok: true, filePath: "legacy-packing-list.file" }],
};
const legacyResume = prepareWithMode("continue", legacyCheckpoint);
assert.deepEqual(legacyResume.result.groups.map((item) => item.no), ["INV-001", "INV-002", "INV-003"]);

const resumedClicks = mergeGoodsDispatchGroupResults(workbook.groups, [
  checkpoint.groupResults[1],
  {
    workflowId: GOODS_DISPATCH_WORKFLOW_ID,
    workflowVersion: GOODS_DISPATCH_WORKFLOW_VERSION,
    no: "INV-002",
    ok: true,
    found: true,
    validateClicked: false,
    approveClicked: true,
  },
]);
assert.equal(resumedClicks[0].validateClicked, true);
assert.equal(resumedClicks[0].approveClicked, true);

const approvalSequenceEvents = [];
let approveAvailable = false;
let approved = false;
const approvalSequenceResult = await runGoodsDispatchApprovalActionSequence({
  identity: { no: "INV-VALIDATE-CONFIRM-APPROVE" },
  onPhase: async (phase) => {
    approvalSequenceEvents.push(`phase:${phase}`);
  },
  findAction: async (name) => {
    approvalSequenceEvents.push(`find:${name}`);
    if (name === "Validate") return { action: "Validate" };
    if (name === "Approve" && approveAvailable) return { action: "Approve" };
    return null;
  },
  clickAction: async (locator, name) => {
    assert.equal(locator.action, name);
    approvalSequenceEvents.push(`click:${name}`);
  },
  confirmAction: async ({ phase, stopActionName }) => {
    approvalSequenceEvents.push(`confirm:${phase}`);
    if (phase === "validate") {
      assert.equal(stopActionName, "Approve");
      approveAvailable = true;
      return { clicked: true, required: true, settled: true };
    }
    approved = true;
    return { clicked: true, required: true, settled: true };
  },
  isApproved: async () => approved,
});
assert.deepEqual(approvalSequenceEvents, [
  "phase:validate",
  "find:Validate",
  "click:Validate",
  "confirm:validate",
  "phase:approve",
  "find:Approve",
  "click:Approve",
  "confirm:approve",
]);
assert.equal(approvalSequenceResult.validateClicked, true);
assert.equal(approvalSequenceResult.approveClicked, true);
assert.equal(approvalSequenceResult.alreadyApproved, true);
assert.equal(approvalSequenceResult.error, "");

const alreadyApprovedEvents = [];
const alreadyApprovedResult = await runGoodsDispatchApprovalActionSequence({
  identity: { no: "INV-ALREADY-APPROVED" },
  onPhase: async (phase) => alreadyApprovedEvents.push(`phase:${phase}`),
  findAction: async (name) => {
    alreadyApprovedEvents.push(`find:${name}`);
    return null;
  },
  clickAction: async () => {
    throw new Error("已审批单据不应再次点击动作。");
  },
  confirmAction: async () => {
    throw new Error("已审批单据不应再次确认。");
  },
  isApproved: async () => true,
});
assert.deepEqual(alreadyApprovedEvents, []);
assert.equal(alreadyApprovedResult.validateClicked, false);
assert.equal(alreadyApprovedResult.approveClicked, false);
assert.equal(alreadyApprovedResult.alreadyApproved, true);
assert.equal(alreadyApprovedResult.error, "");

const loginRun = { runId: "request-session-test" };
const requestSession = await createPackingListDispatchAutomationRequestSession({
  activeRun: loginRun,
  browserEngines: { chromium: {} },
  config: {
    browser: "chromium",
    loginUrl: "https://network.infornexus.com",
  },
  credentials: {
    username: "dispatch-request-user",
    password: "dispatch-request-password",
  },
  requestImpl: createDispatchRequestLoginStub({ succeeds: true }),
});
assert.equal(requestSession.authMethod, "request-login");
assert.equal(requestSession.cookieMap.userToken, "dispatch-token");
assert.equal(requestSession.cookieMap.JSESSIONID, "dispatch-session");
assert.equal(requestSession.forceBrowserLogin, false);
assert.equal(requestSession.loginOrigin, "https://network.infornexus.com");
assert.equal(loginRun.progress.phase, "登录 Infor Nexus");

const requestSessionStressResults = await Promise.all(
  Array.from({ length: 300 }, (_, index) => {
    const username = `dispatch-stress-user-${index}`;
    const password = `dispatch-stress-password-${index}`;
    return createPackingListDispatchAutomationRequestSession({
      activeRun: { runId: `request-session-stress-${index}` },
      browserEngines: { chromium: {} },
      config: {
        browser: "chromium",
        loginUrl: "https://network.infornexus.com",
      },
      credentials: { username, password },
      requestImpl: createDispatchRequestLoginStub({
        succeeds: true,
        expectedUsername: username,
        expectedPassword: password,
      }),
    });
  }),
);
assert.equal(requestSessionStressResults.length, 300);
assert.equal(
  requestSessionStressResults.every((session) => (
    session.authMethod === "request-login"
    && session.forceBrowserLogin === false
    && session.cookieMap.userToken === "dispatch-token"
    && session.cookieMap.JSESSIONID === "dispatch-session"
  )),
  true,
);
requestSessionStressResults[0].cookieMap.userToken = "mutated-only-in-first-session";
assert.equal(requestSessionStressResults[1].cookieMap.userToken, "dispatch-token");

const fallbackSession = await createPackingListDispatchAutomationRequestSession({
  activeRun: { runId: "request-session-fallback-test" },
  browserEngines: { chromium: {} },
  config: {
    browser: "chromium",
    loginUrl: "https://network.infornexus.com",
  },
  credentials: {
    username: "dispatch-browser-user",
    password: "dispatch-browser-password",
  },
  requestImpl: createDispatchRequestLoginStub({ succeeds: false }),
});
assert.equal(fallbackSession.authMethod, "browser-login-fallback");
assert.deepEqual(fallbackSession.cookieMap, {});
assert.equal(fallbackSession.forceBrowserLogin, true);
assert.match(fallbackSession.requestLoginError, /登录请求返回登录页/);

assert.equal(classifyInforNexusPageState({
  url: "https://network.infornexus.com/auth/signin",
  bodyText: "Username Password Sign In",
  hasUsernameField: true,
  hasPasswordField: true,
}).loginRequired, true);
assert.equal(classifyInforNexusPageState({
  url: "https://network.infornexus.com/en/trade/Homepage.jsp?nav=Homenav",
  applicationsVisible: true,
}).loggedInShell, true);
const loginWithHiddenNavigation = classifyInforNexusPageState({
  url: "https://network.infornexus.com/en/trade/login.jsp",
  bodyText: "Username Password Log In",
  hasUsernameField: true,
  hasPasswordField: true,
  applicationsVisible: true,
  dispatchVisible: true,
});
assert.equal(loginWithHiddenNavigation.loggedInShell, false);
assert.equal(loginWithHiddenNavigation.loginRequired, true);

const simulatedLoginPage = createSimulatedDispatchLoginPage();
const simulatedLoginState = await ensureDispatchLoggedIn(simulatedLoginPage, {
  username: "dispatch-user",
  password: "dispatch-password",
}, {
  timeoutMs: 2000,
});
assert.equal(simulatedLoginState.loggedInShell, true);
assert.equal(simulatedLoginPage.submitted.username, "dispatch-user");
assert.equal(simulatedLoginPage.submitted.password, "dispatch-password");
assert.equal(simulatedLoginPage.submitted.clicked, true);
assert.equal(simulatedLoginPage.submitted.usedRoleButton, true);
const slowButtonLoginPage = createSimulatedDispatchLoginPage({
  reportLoginActionInvisible: true,
});
const slowButtonLoginState = await ensureDispatchLoggedIn(slowButtonLoginPage, {
  username: "dispatch-user",
  password: "dispatch-password",
}, {
  timeoutMs: 2000,
});
assert.equal(slowButtonLoginState.loggedInShell, true);
assert.equal(slowButtonLoginPage.submitted.clicked, true);
assert.equal(slowButtonLoginPage.submitted.usedRoleButton, true);
assert.equal(
  resolveCheckpointBackendBaseUrl("/tos/desktop-api", {
    origin: "http://172.16.8.13",
  }),
  "http://172.16.8.13/tos/desktop-api",
);
assert.equal(
  normalizeCheckpointConfig({
    batchId: "batch-001",
    backendBaseUrl: "/tos/desktop-api",
    checkpoint: { enabled: true },
  }, {
    origin: "http://172.16.8.13",
  }).backendBaseUrl,
  "http://172.16.8.13/tos/desktop-api",
);
assert.equal(GOODS_DISPATCH_PO_FILTER_LABEL_PATTERN.test("PO Number(s)"), true);
assert.equal(GOODS_DISPATCH_PO_FILTER_LABEL_PATTERN.test("PO Number(s) contains"), true);
assert.equal(
  GOODS_DISPATCH_PO_FILTER_LABEL_PATTERN.test(
    "Create Date in last x DAYS required Goods Dispatch Ref Number starts with PO Number(s) contains",
  ),
  false,
);

assert.deepEqual(buildGoodsDispatchResultWorkbookRows({ groupResults: checkpoint.groupResults }), [
  { "单号": "INV-001", "是否点击validate": "是", "是否点击approve": "是" },
  { "单号": "INV-002", "是否点击validate": "是", "是否点击approve": "否" },
  { "单号": "INV-003", "是否点击validate": "", "是否点击approve": "" },
]);

const workflowSource = await readFile(new URL("./goods-dispatch-workflow.mjs", import.meta.url), "utf8");
const indexSource = await readFile(new URL("./index.mjs", import.meta.url), "utf8");
const productionModuleFiles = (await readdir(new URL(".", import.meta.url)))
  .filter((name) => name.endsWith(".mjs") && !name.endsWith(".test.mjs"));
const productionModuleSource = (await Promise.all(
  productionModuleFiles.map((name) => readFile(new URL(`./${name}`, import.meta.url), "utf8")),
)).join("\n");
assert.match(workflowSource, /#navmenu__inprogressgoodsdispatch/);
assert.match(workflowSource, /ensureDispatchLoggedIn/);
assert.match(workflowSource, /\/en\/trade\/GoodsDispatchView\.jsp/);
assert.match(workflowSource, /GOODS_DISPATCH_PO_FILTER_LABEL_PATTERN/);
assert.doesNotMatch(
  workflowSource,
  /\/PO\\s\*Number\\\(s\\\)\/i\.test\(normalize\(element\.textContent\)\)\s*&&\s*\/contains\/i/,
);
assert.match(workflowSource, /acceptDownloads:\s*false/);
assert.match(workflowSource, /"Validate"/);
assert.match(workflowSource, /"Approve"/);
assert.match(workflowSource, /form#PasswordSignDoc/);
assert.match(workflowSource, /stopActionName:\s*"Approve"/);
assert.match(workflowSource, /waitForApprovalConfirmationSettled/);
assert.doesNotMatch(workflowSource, /waitForEvent\(["']download["']|\.pdf\b/i);
assert.doesNotMatch(indexSource, /downloadDirectory|preparePackingListRunDownloadDirectory|\.pdf\b/i);
assert.doesNotMatch(
  productionModuleSource,
  /\bpdf\b|downloadDirectory|PackingManifestView|downloadPackingManifest|waitForEvent\(["']download["']/i,
);
assert.equal(productionModuleFiles.includes("detail-request.mjs"), false);
assert.equal(productionModuleFiles.includes("download-directory.mjs"), false);
assert.equal(productionModuleFiles.includes("workflow.mjs"), false);

const requireShared = createRequire(new URL("../../../playwright-console/package.json", import.meta.url));
const xlsx = requireShared("xlsx");
const artifactDirectory = await mkdtemp(path.join(os.tmpdir(), "tos-dispatch-result-"));
try {
  const artifacts = await persistGoodsDispatchApprovalArtifacts({
    artifactsDir: artifactDirectory,
    result: { runId: "dispatch-test", groupResults: checkpoint.groupResults },
    runId: "dispatch-test",
    xlsx,
  });
  const workbookResult = xlsx.readFile(artifacts.resultExcelPath);
  assert.deepEqual(workbookResult.SheetNames, ["结果"]);
  assert.deepEqual(
    xlsx.utils.sheet_to_json(workbookResult.Sheets["结果"], { defval: "" }),
    buildGoodsDispatchResultWorkbookRows({ groupResults: checkpoint.groupResults }),
  );
} finally {
  await rm(artifactDirectory, { recursive: true, force: true });
}

console.log("packing-list-dispatch-automation Dispatch resume and result-row tests passed");

function createSimulatedDispatchLoginPage(options = {}) {
  let state = "login";
  const submitted = {
    username: "",
    password: "",
    clicked: false,
    usedRoleButton: false,
  };

  function createLocator(selector) {
    const value = String(selector || "");
    const isUsername = /Username|User ID|username|userid|name\*="user"|type="email"/i.test(value);
    const isPassword = /Password|password|name\*="pass"|type="password"/i.test(value);
    const isLoginAction = /Log In|Login|Sign In/i.test(value);
    const isApplications = value === "#navmenu__applications";
    const isDispatch = value === "#navmenu__inprogressgoodsdispatch";
    const isNavigation = /inprogresseventmanagement|inprogressmanifestsprintscanship/.test(value);
    return {
      first() {
        return this;
      },
      async isVisible() {
        if (state === "login") {
          if (isLoginAction && options.reportLoginActionInvisible) return false;
          return isUsername || isPassword || isLoginAction;
        }
        return isApplications || isDispatch;
      },
      async count() {
        if (state !== "shell") return 0;
        return isApplications || isDispatch || isNavigation ? 1 : 0;
      },
      async fill(input) {
        if (isUsername) submitted.username = String(input || "");
        if (isPassword) submitted.password = String(input || "");
      },
      async click() {
        if (isLoginAction) {
          submitted.clicked = true;
          submitted.usedRoleButton = value.startsWith("role:button:");
          state = "shell";
        }
      },
    };
  }

  return {
    submitted,
    evaluate: async () => (
      state === "login"
        ? {
            url: "https://network.infornexus.com/auth/signin",
            bodyText: "Username Password Sign In",
            html: "<form><input type='password'></form>",
          }
        : {
            url: "https://network.infornexus.com/en/trade/Homepage.jsp?nav=Homenav",
            bodyText: "Applications Dispatches",
            html: "<nav id='navmenu__applications'></nav>",
          }
    ),
    frames: () => [],
    getByRole(role) {
      return createLocator(`role:${role}:Log In`);
    },
    keyboard: {
      press: async () => {},
    },
    locator: createLocator,
    url: () => (
      state === "login"
        ? "https://network.infornexus.com/auth/signin"
        : "https://network.infornexus.com/en/trade/Homepage.jsp?nav=Homenav"
    ),
    waitForTimeout: async () => {},
  };
}

function createDispatchRequestLoginStub(options = {}) {
  const succeeds = options.succeeds !== false;
  const expectedUsername = options.expectedUsername || "dispatch-request-user";
  const expectedPassword = options.expectedPassword || "dispatch-request-password";
  let callCount = 0;
  return async (_url, requestOptions = {}) => {
    callCount += 1;
    const headers = new Headers();
    let status = 200;
    let body = "<html></html>";

    if (callCount === 1) {
      headers.append("set-cookie", "JSESSIONID=entry-session; Path=/; HttpOnly");
      body = [
        "<form action='/en/trade/login.jsp'>",
        "<input type='hidden' name='csrf' value='dispatch-csrf'>",
        "<input name='username'>",
        "<input name='password' type='password'>",
        "</form>",
      ].join("");
    } else if (callCount === 2 && succeeds) {
      status = 302;
      headers.append("set-cookie", "userToken=dispatch-token; Path=/; HttpOnly");
      headers.append("set-cookie", "JSESSIONID=dispatch-session; Path=/; HttpOnly");
      headers.set("location", "/en/trade/Homepage.jsp?nav=Homenav");
    } else if (callCount === 2) {
      body = "<html><form action='login.jsp'><input name='password' type='password'></form></html>";
    } else {
      body = "<html><body>APPLICATIONS Dispatches</body></html>";
    }

    if (requestOptions.method === "POST" && succeeds) {
      assert.match(String(requestOptions.body || ""), new RegExp(expectedUsername));
      assert.match(String(requestOptions.body || ""), new RegExp(expectedPassword));
    }
    return {
      status,
      headers,
      text: async () => body,
    };
  };
}
