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

  assert.equal(events[0], `goto:${expectedUrl}`)
  assert.equal(events.some((event) => event.includes('#__tile32')), false)
})

test('failed ticket owner collection keeps the browser inspection path enabled', () => {
  const serverSource = fs.readFileSync(path.join(appRoot, 'server.mjs'), 'utf8')
  assert.match(serverSource, /const finalOk = loginSuccess && workflowOk;\s+runFailed = !finalOk;/)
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
