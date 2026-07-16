const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const test = require('node:test')

const helperModulePath = '../automation-apps/shipping-automation-demo/infornexus-auto-add-page.mjs'
const expectedAutoAddSearchUrl =
  'https://network.infornexus.com/en/trade/Search.jsp?___bounce=1&userAction=search&unifiedUser=true&TradeSearchCriteria_newSearchParams_searchText=&refSearchUsed=true#searchResults'

function createLocatorSpyPage() {
  const locatorCalls = []
  return {
    locatorCalls,
    locator(selector) {
      locatorCalls.push(selector)
      return {
        first() {
          return { selector, firstCalled: true }
        },
      }
    },
  }
}

test('auto-add Chrome downloads use the real filename with an explicit directory override', async (t) => {
  const {
    configureInfornexusAutoAddNativeDownloads,
    resolveInfornexusAutoAddDownloadDirectory,
  } = await import(helperModulePath)
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-auto-add-download-'))
  const downloadDirectory = path.join(tempRoot, 'downloads')
  const cdpHandlers = new Map()
  const cdpCommands = []
  const logs = []
  const noticeEvaluations = []
  const revealedFiles = []
  let exposedBinding = null
  const fakePage = {
    async evaluate(_callback, payload) {
      noticeEvaluations.push(payload)
    },
    isClosed() {
      return false
    },
    url() {
      return 'https://network.infornexus.com/en/trade/BatchPrint'
    },
  }
  const cdpSession = {
    async detach() {},
    on(eventName, handler) {
      cdpHandlers.set(eventName, handler)
    },
    async send(method, params) {
      cdpCommands.push({ method, params })
      if (method === 'Target.getTargetInfo') {
        return { targetInfo: { browserContextId: 'browser-context-1' } }
      }
      return {}
    },
  }
  const context = {
    async exposeBinding(name, handler) {
      exposedBinding = { name, handler }
    },
    async newCDPSession() {
      return cdpSession
    },
    on() {},
    pages() {
      return [fakePage]
    },
  }
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }))

  const setup = await configureInfornexusAutoAddNativeDownloads(context, fakePage, {
    downloadDirectory,
    log(message, details) {
      logs.push({ message, details })
    },
    async revealFileInFolder(filePath) {
      revealedFiles.push(filePath)
    },
  })

  assert.equal(setup.mode, 'chromium-native')
  assert.equal(setup.downloadDirectoryMode, 'configured')
  assert.equal(setup.downloadDirectory, resolveInfornexusAutoAddDownloadDirectory(downloadDirectory))
  assert.equal(fs.existsSync(downloadDirectory), true)
  assert.deepEqual(
    cdpCommands.find((command) => command.method === 'Browser.setDownloadBehavior'),
    {
      method: 'Browser.setDownloadBehavior',
      params: {
        behavior: 'allow',
        browserContextId: 'browser-context-1',
        downloadPath: path.resolve(downloadDirectory),
        eventsEnabled: true,
      },
    },
  )

  const targetFile = path.join(downloadDirectory, '2026-07-15_581655286774.pdf')
  fs.writeFileSync(targetFile, 'existing-pdf')
  cdpHandlers.get('Browser.downloadWillBegin')({
    guid: 'download-guid-1',
    suggestedFilename: '2026-07-15_581655286774.pdf',
    url: 'https://network.infornexus.com/DynamicContentServlet/file.pdf?filename=2026-07-15_581655286774.pdf',
  })

  const preservedFile = path.join(downloadDirectory, '2026-07-15_581655286774 (1).pdf')
  assert.equal(fs.existsSync(targetFile), false)
  assert.equal(fs.readFileSync(preservedFile, 'utf8'), 'existing-pdf')
  assert.equal(logs.at(-1).details.fileName, '2026-07-15_581655286774.pdf')

  fs.writeFileSync(targetFile, '%PDF-1.4\nnew-pdf\n%%EOF')
  cdpHandlers.get('Browser.downloadProgress')({
    guid: 'download-guid-1',
    receivedBytes: 24,
    state: 'completed',
  })
  await new Promise((resolve) => setImmediate(resolve))

  assert.equal(exposedBinding.name, setup.downloadActionBinding)
  assert.equal(noticeEvaluations.length, 1)
  assert.equal(noticeEvaluations[0].fileName, '2026-07-15_581655286774.pdf')
  const revealResult = await exposedBinding.handler({ page: fakePage }, {
    action: 'show-in-folder',
    fileName: '2026-07-15_581655286774.pdf',
  })
  assert.equal(revealResult.ok, true)
  assert.deepEqual(revealedFiles, [targetFile])
  await assert.rejects(
    exposedBinding.handler({ page: fakePage }, {
      action: 'show-in-folder',
      fileName: '..\\outside.pdf',
    }),
    /not available/,
  )
})

test('auto-add Chrome downloads follow the browser download location and reveal the actual file', async (t) => {
  const {
    configureInfornexusAutoAddNativeDownloads,
    resolveInfornexusAutoAddDownloadDirectory,
  } = await import(helperModulePath)
  const previousEnvironmentDirectory = process.env.TMS_INFORNEXUS_AUTO_ADD_DOWNLOAD_DIR
  delete process.env.TMS_INFORNEXUS_AUTO_ADD_DOWNLOAD_DIR

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-auto-add-browser-download-'))
  const browserSelectedDirectory = path.join(tempRoot, 'Desktop')
  const actualFile = path.join(browserSelectedDirectory, '2026-07-15_581655286774 (1).pdf')
  fs.mkdirSync(browserSelectedDirectory, { recursive: true })
  fs.writeFileSync(actualFile, '%PDF-1.4\nbrowser-selected-directory\n%%EOF')

  const cdpHandlers = new Map()
  const cdpCommands = []
  const noticeEvaluations = []
  const revealedFiles = []
  let exposedBinding = null
  const fakePage = {
    async evaluate(_callback, payload) {
      noticeEvaluations.push(payload)
    },
    isClosed() {
      return false
    },
    url() {
      return 'https://network.infornexus.com/en/trade/BatchPrint'
    },
  }
  const cdpSession = {
    async detach() {},
    on(eventName, handler) {
      cdpHandlers.set(eventName, handler)
    },
    async send(method, params) {
      cdpCommands.push({ method, params })
      if (method === 'Target.getTargetInfo') {
        return { targetInfo: { browserContextId: 'browser-context-default-downloads' } }
      }
      return {}
    },
  }
  const context = {
    async exposeBinding(name, handler) {
      exposedBinding = { name, handler }
    },
    async newCDPSession() {
      return cdpSession
    },
    on() {},
    pages() {
      return [fakePage]
    },
  }
  t.after(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true })
    if (previousEnvironmentDirectory === undefined) {
      delete process.env.TMS_INFORNEXUS_AUTO_ADD_DOWNLOAD_DIR
    } else {
      process.env.TMS_INFORNEXUS_AUTO_ADD_DOWNLOAD_DIR = previousEnvironmentDirectory
    }
  })

  const setup = await configureInfornexusAutoAddNativeDownloads(context, fakePage, {
    async revealFileInFolder(filePath) {
      revealedFiles.push(filePath)
    },
  })

  assert.equal(resolveInfornexusAutoAddDownloadDirectory(), '')
  assert.equal(setup.downloadDirectory, '')
  assert.equal(setup.downloadDirectoryMode, 'browser-default')
  assert.deepEqual(
    cdpCommands.find((command) => command.method === 'Browser.setDownloadBehavior'),
    {
      method: 'Browser.setDownloadBehavior',
      params: {
        behavior: 'default',
        browserContextId: 'browser-context-default-downloads',
        eventsEnabled: true,
      },
    },
  )

  cdpHandlers.get('Browser.downloadWillBegin')({
    guid: 'browser-default-download-guid',
    suggestedFilename: '2026-07-15_581655286774.pdf',
    url: 'https://network.infornexus.com/DynamicContentServlet/file.pdf?filename=2026-07-15_581655286774.pdf',
  })
  cdpHandlers.get('Browser.downloadProgress')({
    guid: 'browser-default-download-guid',
    receivedBytes: fs.statSync(actualFile).size,
    state: 'completed',
    filePath: actualFile,
  })
  await new Promise((resolve) => setImmediate(resolve))

  assert.equal(noticeEvaluations.length, 1)
  assert.equal(noticeEvaluations[0].fileName, path.basename(actualFile))
  const revealResult = await exposedBinding.handler({ page: fakePage }, {
    action: 'show-in-folder',
    fileName: path.basename(actualFile),
  })
  assert.equal(revealResult.ok, true)
  assert.deepEqual(revealedFiles, [actualFile])
})

test('auto-add search input locator is scoped to tradecardForm only', async () => {
  const {
    getInfornexusAutoAddSearchInput,
    INFORNEXUS_AUTO_ADD_SEARCH_INPUT_SELECTOR,
  } = await import(helperModulePath)
  const page = createLocatorSpyPage()

  const locator = getInfornexusAutoAddSearchInput(page)

  assert.equal(
    INFORNEXUS_AUTO_ADD_SEARCH_INPUT_SELECTOR,
    '[name="tradecardForm"] [name="TradeSearchCriteria_newSearchParams_searchText"]',
  )
  assert.equal(page.locatorCalls.length, 1)
  assert.equal(page.locatorCalls[0], INFORNEXUS_AUTO_ADD_SEARCH_INPUT_SELECTOR)
  assert.equal(locator.firstCalled, true)
  assert.equal(
    page.locatorCalls[0].includes(', [name="TradeSearchCriteria_newSearchParams_searchText"]'),
    false,
  )
})

test('auto-add search button locator is scoped to tradecardForm only', async () => {
  const {
    getInfornexusAutoAddSearchButton,
    INFORNEXUS_AUTO_ADD_SEARCH_BUTTON_SELECTOR,
  } = await import(helperModulePath)
  const page = createLocatorSpyPage()

  const locator = getInfornexusAutoAddSearchButton(page)

  assert.equal(page.locatorCalls.length, 1)
  assert.equal(page.locatorCalls[0], INFORNEXUS_AUTO_ADD_SEARCH_BUTTON_SELECTOR)
  assert.equal(locator.firstCalled, true)
  assert.match(page.locatorCalls[0], /^\[name="tradecardForm"\]/)
  assert.equal(page.locatorCalls[0].includes(', input[value="Search"]'), false)
})

test('auto-add search URL defaults to the Infor Nexus search results page', async () => {
  const {
    INFORNEXUS_AUTO_ADD_SEARCH_URL,
    resolveInfornexusAutoAddSearchUrl,
  } = await import(helperModulePath)

  assert.equal(INFORNEXUS_AUTO_ADD_SEARCH_URL, expectedAutoAddSearchUrl)
  assert.equal(
    resolveInfornexusAutoAddSearchUrl('https://network.infornexus.com'),
    expectedAutoAddSearchUrl,
  )
  const parsed = new URL(INFORNEXUS_AUTO_ADD_SEARCH_URL)
  assert.equal(parsed.pathname, '/en/trade/Search.jsp')
  assert.equal(parsed.searchParams.get('___bounce'), '1')
  assert.equal(parsed.searchParams.get('userAction'), 'search')
  assert.equal(parsed.searchParams.get('unifiedUser'), 'true')
  assert.equal(parsed.searchParams.get('TradeSearchCriteria_newSearchParams_searchText'), '')
  assert.equal(parsed.searchParams.get('refSearchUsed'), 'true')
  assert.equal(parsed.hash, '#searchResults')
})

test('auto-add search URL resolver keeps relative targets on the login origin', async () => {
  const { resolveInfornexusAutoAddSearchUrl } = await import(helperModulePath)

  assert.equal(
    resolveInfornexusAutoAddSearchUrl(
      'https://example.infornexus.test/en/trade/Home',
      '/en/trade/Search.jsp?userAction=search#searchResults',
    ),
    'https://example.infornexus.test/en/trade/Search.jsp?userAction=search#searchResults',
  )
})

test('auto-add search page helper navigates to Search.jsp before form lookup', async () => {
  const { openInfornexusAutoAddSearchPage } = await import(helperModulePath)
  const calls = []
  const page = {
    async goto(url, options) {
      calls.push({ type: 'goto', url, options })
    },
    async waitForLoadState(state, options) {
      calls.push({ type: 'waitForLoadState', state, options })
    },
    async waitForTimeout(timeoutMs) {
      calls.push({ type: 'waitForTimeout', timeoutMs })
    },
  }

  const targetUrl = await openInfornexusAutoAddSearchPage(page, {
    loginUrl: 'https://network.infornexus.com/en/trade/Home',
    navigationTimeoutMs: 12345,
    postLoginWaitMs: 25,
  })

  assert.equal(targetUrl, expectedAutoAddSearchUrl)
  assert.deepEqual(calls[0], {
    type: 'goto',
    url: expectedAutoAddSearchUrl,
    options: {
      waitUntil: 'domcontentloaded',
      timeout: 12345,
    },
  })
  assert.equal(calls[1].type, 'waitForLoadState')
  assert.equal(calls[2].type, 'waitForTimeout')
  assert.equal(calls[2].timeoutMs, 25)
})

test('missing auto-add form diagnostics include URL, title, candidates, and screenshot path', async () => {
  const {
    collectInfornexusAutoAddSearchDiagnostics,
    formatInfornexusAutoAddSearchDiagnostics,
    INFORNEXUS_AUTO_ADD_SEARCH_INPUT_SELECTOR,
  } = await import(helperModulePath)
  const page = {
    url() {
      return 'https://network.infornexus.com/en/trade/Home'
    },
    async title() {
      return 'Infor Nexus Home'
    },
    async evaluate(callback, selector) {
      assert.equal(selector, INFORNEXUS_AUTO_ADD_SEARCH_INPUT_SELECTOR)
      return {
        hasTradecardForm: false,
        targetInputCount: 0,
        candidateCount: 1,
        candidates: [
          {
            id: 'navbarsearch',
            name: 'TradeSearchCriteria_newSearchParams_searchText',
            placeholder: 'Search',
            title: 'Shortcut: CTRL-/',
            type: 'text',
            formName: '',
            visible: false,
          },
        ],
      }
    },
  }

  const diagnostics = await collectInfornexusAutoAddSearchDiagnostics(page)
  const message = formatInfornexusAutoAddSearchDiagnostics(
    diagnostics,
    'C:\\Users\\Jax\\run-artifacts\\infornexus-auto-add-error.png',
  )

  assert.equal(diagnostics.hasTradecardForm, false)
  assert.equal(diagnostics.targetInputCount, 0)
  assert.match(message, /url=https:\/\/network\.infornexus\.com\/en\/trade\/Home/)
  assert.match(message, /title=Infor Nexus Home/)
  assert.match(message, /screenshot=C:\\Users\\Jax\\run-artifacts\\infornexus-auto-add-error\.png/)
  assert.match(message, /tradecardForm=false/)
  assert.match(message, /id=navbarsearch/)
  assert.match(message, /visible=false/)
})
