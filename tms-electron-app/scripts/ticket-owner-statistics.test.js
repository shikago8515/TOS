const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { pathToFileURL } = require('node:url')

const appRoot = path.join(__dirname, '..', 'automation-apps', 'microsoft-login-n8n-demo')
const ticketOwnerRoot = path.join(appRoot, 'modules', 'ticket-owner-statistics')

test('ticket owner workflow preserves the configured browser inspection window', async () => {
  const { runTicketOwnerStatisticsWorkflow } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'workflow.mjs')).href
  )
  let capturedOptions
  const deps = {
    runLogin: async (_rows, options) => {
      capturedOptions = options
      return buildFailedLoginResult()
    },
    xlsx: {},
  }

  await runTicketOwnerStatisticsWorkflow(deps, {
    body: {},
    moduleDefinition: { title: '统计 ticket 归属 自动化' },
    reportProgress: () => {},
    runOptions: { keepBrowserOpenOnErrorMs: 120000 },
  })

  assert.equal(capturedOptions.keepBrowserOpenOnErrorMs, 120000)
})

test('only ticket owner workflow overrides the shared browser channel to Google Chrome', async () => {
  const { runTicketOwnerStatisticsWorkflow } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'workflow.mjs')).href
  )
  const { createSapBtpLoginHandler } = await import(
    pathToFileURL(path.join(appRoot, 'modules', 'sap-btp-login', 'index.mjs')).href
  )
  const sharedRunOptions = {
    browser: 'chromium',
    browserRunContext: {
      browserMode: 'embedded_if_available',
      runId: 'shared-run',
    },
    keepBrowserOpenOnErrorMs: 120000,
    launchOptions: {
      channel: 'msedge',
      executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    },
  }
  let ticketOptions
  const activeRun = {}

  await runTicketOwnerStatisticsWorkflow({
    runLogin: async (_rows, options) => {
      ticketOptions = options
      return buildFailedLoginResult()
    },
    xlsx: {},
  }, {
    activeRun,
    body: {},
    moduleDefinition: { title: '统计 ticket 归属 自动化' },
    reportProgress: () => {},
    runOptions: sharedRunOptions,
  })

  assert.equal(ticketOptions.browser, 'chromium')
  assert.equal(ticketOptions.launchOptions.channel, 'chrome')
  assert.equal('executablePath' in ticketOptions.launchOptions, false)
  assert.equal(ticketOptions.browserRunContext.browserMode, 'local')
  assert.equal(ticketOptions.browserRunContext.runId, 'shared-run')
  assert.equal(activeRun.browserChannel, 'chrome')
  assert.equal(activeRun.browserMode, 'local')

  assert.equal(sharedRunOptions.launchOptions.channel, 'msedge')
  assert.equal(sharedRunOptions.browserRunContext.browserMode, 'embedded_if_available')

  let sapOptions
  const sapHandler = createSapBtpLoginHandler({
    authorize: () => {},
    extractRowsFromWorkbookPayload: () => [{}],
    normalizeRunOptions: () => sharedRunOptions,
    normalizeUploadFileName: () => 'input.xlsx',
    persistRunArtifacts: async () => {},
    readJsonBody: async () => ({}),
    runLogin: async (_rows, options) => {
      sapOptions = options
      return buildFailedLoginResult()
    },
    sendJson: () => {},
    setActiveRun: (run) => run,
    setLastRun: () => {},
  })
  await sapHandler({ url: '/api/run-login-file' }, {})

  assert.equal(sapOptions.launchOptions.channel, 'msedge')
  assert.equal(sapOptions.browserRunContext.browserMode, 'embedded_if_available')
})

test('ticket owner workflow accepts an explicit zero inspection window', async () => {
  const { runTicketOwnerStatisticsWorkflow } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'workflow.mjs')).href
  )
  let capturedOptions
  const deps = {
    runLogin: async (_rows, options) => {
      capturedOptions = options
      return buildFailedLoginResult()
    },
    xlsx: {},
  }

  await runTicketOwnerStatisticsWorkflow(deps, {
    body: { keepBrowserOpenOnErrorMs: 0 },
    moduleDefinition: { title: '统计 ticket 归属 自动化' },
    reportProgress: () => {},
    runOptions: { keepBrowserOpenOnErrorMs: 120000 },
  })

  assert.equal(capturedOptions.keepBrowserOpenOnErrorMs, 0)
})

test('ticket owner Task Center route opens directly from Shell-home', async () => {
  const { buildTaskCenterUrl, openTaskCenter } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'task-center-page.mjs')).href
  )
  const shellHomeUrl = 'https://example.test/site?siteId=test-site#Shell-home'
  const expectedUrl = 'https://example.test/site?siteId=test-site#taskcenter-display?sap-ui-app-id-hint=saas_approuter_com.sap.bpm.tc.inbox&/'

  assert.equal(buildTaskCenterUrl(shellHomeUrl), expectedUrl)

  let currentUrl = shellHomeUrl
  const events = []
  const page = {
    evaluate: async (_callback, nextHash) => {
      events.push(`hash:${nextHash}`)
      currentUrl = `${shellHomeUrl.split('#')[0]}${nextHash}`
    },
    frames: () => [],
    goto: async (url) => {
      events.push(`goto:${url}`)
      currentUrl = url
    },
    locator: (selector) => ({
      first: () => ({
        isVisible: async () => {
          events.push(`visible:${selector}`)
          return selector.includes('searchField-I')
        },
      }),
    }),
    mainFrame: () => null,
    url: () => currentUrl,
    waitForTimeout: async () => {},
  }

  await openTaskCenter(page, 12000)

  assert.equal(events[0], `hash:${new URL(expectedUrl).hash}`)
  assert.equal(events.some((event) => event.startsWith('goto:')), false)
  assert.equal(events.some((event) => event.includes('#__tile32')), false)
})

test('closed browser targets are recognized for authenticated session recovery', async () => {
  const { isBrowserTargetClosedError } = await import(
    pathToFileURL(path.join(appRoot, 'shared', 'browser-session-recovery.mjs')).href
  )

  assert.equal(isBrowserTargetClosedError(new Error('page.goto: Target page, context or browser has been closed')), true)
  assert.equal(isBrowserTargetClosedError(new Error('Task Center did not become ready')), false)
})

test('authenticated session recovery creates a replacement page in a live context', async () => {
  const { recoverAuthenticatedBrowserSession } = await import(
    pathToFileURL(path.join(appRoot, 'shared', 'browser-session-recovery.mjs')).href
  )
  const events = []
  const startUrl = 'https://example.test/site?siteId=test-site#Shell-home'
  let currentUrl = 'about:blank'
  const replacementPage = {
    bringToFront: async () => events.push('front'),
    goto: async (url) => {
      events.push(`goto:${url}`)
      currentUrl = url
    },
    setDefaultNavigationTimeout: (value) => events.push(`navigation-timeout:${value}`),
    setDefaultTimeout: (value) => events.push(`timeout:${value}`),
    url: () => currentUrl,
  }
  const context = {
    newPage: async () => replacementPage,
    pages: () => [],
  }
  const browser = { isConnected: () => true }
  const engine = { launch: async () => { throw new Error('must not relaunch') } }

  const recovered = await recoverAuthenticatedBrowserSession({
    engine,
    browser,
    context,
    page: { isClosed: () => true },
    browserLaunchOptions: {},
    storageState: { cookies: [] },
    startUrl,
    navigationTimeoutMs: 45000,
  })

  assert.equal(recovered.mode, 'existing-context')
  assert.equal(recovered.page, replacementPage)
  assert.equal(events.includes(`goto:${startUrl}`), true)
  assert.equal(events.includes('front'), true)
})

test('authenticated session recovery relaunches a disconnected browser with saved storage', async () => {
  const { recoverAuthenticatedBrowserSession } = await import(
    pathToFileURL(path.join(appRoot, 'shared', 'browser-session-recovery.mjs')).href
  )
  const storageState = { cookies: [{ name: 'session', value: 'saved', domain: 'example.test', path: '/' }] }
  const events = []
  let currentUrl = 'about:blank'
  const replacementPage = {
    bringToFront: async () => events.push('front'),
    goto: async (url) => { currentUrl = url },
    setDefaultNavigationTimeout: () => {},
    setDefaultTimeout: () => {},
    url: () => currentUrl,
  }
  const replacementContext = {
    newPage: async () => replacementPage,
  }
  const replacementBrowser = {
    newContext: async (options) => {
      events.push(options)
      return replacementContext
    },
  }
  const engine = {
    launch: async () => replacementBrowser,
  }

  const recovered = await recoverAuthenticatedBrowserSession({
    engine,
    browser: { isConnected: () => false, close: async () => {} },
    context: { close: async () => {} },
    page: { isClosed: () => true },
    browserLaunchOptions: { channel: 'msedge' },
    storageState,
    startUrl: 'https://example.test/site#Shell-home',
    navigationTimeoutMs: 45000,
  })

  assert.equal(recovered.mode, 'relaunched-browser')
  assert.deepEqual(events[0].storageState, storageState)
  assert.equal(currentUrl, 'https://example.test/site#Shell-home')
})

test('failed ticket owner collection keeps the browser inspection path enabled', () => {
  const serverSource = fs.readFileSync(path.join(appRoot, 'server.mjs'), 'utf8')
  assert.match(serverSource, /const finalOk = loginSuccess && workflowOk && taskCenterOk;\s+runFailed = !finalOk;/)
  assert.match(serverSource, /recoverAuthenticatedBrowserSession\(\{/)
  assert.match(serverSource, /retainFailedBrowserSession\(\{ browser, context, page \}\)/)
  assert.doesNotMatch(serverSource, /await pageWait\(page, keepOpenMs\)/)
})

function buildFailedLoginResult() {
  return {
    ok: false,
    loginSuccess: true,
    generatedAt: new Date().toISOString(),
    finalUrl: 'https://example.test/#Shell-home',
    message: 'Task Center did not become ready.',
  }
}
