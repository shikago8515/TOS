const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { pathToFileURL } = require('node:url')

const appRoot = path.join(__dirname, '..', 'automation-apps', 'microsoft-login-n8n-demo')
const ticketOwnerRoot = path.join(appRoot, 'modules', 'ticket-owner-statistics')

test('OData null collection wrappers are empty so comment navigation can be queried', async () => {
  const {
    extractEarlyHoldShipmentFieldsFromRequestPayload,
    extractODataResults,
    shouldLookupProvideFeedbackComments,
  } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'odata-lookups.mjs')).href
  )

  assert.deepEqual(extractODataResults({ results: null }), [])
  assert.deepEqual(extractODataResults({ d: { results: null } }), [])
  assert.deepEqual(extractODataResults({ results: [{ commentText: 'saved comment' }] }), [
    { commentText: 'saved comment' },
  ])
  assert.equal(
    extractEarlyHoldShipmentFieldsFromRequestPayload([
      { commentText: 'Hi Factory, Please accept PODD.' },
    ]).customerComments,
    'Hi Factory, Please accept PODD.'
  )
  assert.equal(shouldLookupProvideFeedbackComments('TRMC'), true)
  assert.equal(shouldLookupProvideFeedbackComments('TMC'), true)
  assert.equal(shouldLookupProvideFeedbackComments('EHSH'), true)
  assert.equal(shouldLookupProvideFeedbackComments('OTHER'), false)
})

test('lookup post-process preserves every Transport Mode Change field', async () => {
  const { toTicketOwnerWorkbookRows } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'ticket-fields.mjs')).href
  )
  const {
    buildTicketOwnerExcelLookups,
    enrichTicketOwnerRowsWithExcelLookups,
  } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'excel-lookups.mjs')).href
  )
  const source = [{
    'Case Number': '10732483',
    'Task Type': 'Provide Feedback',
    Request: 'Transport Mode Change',
    'PO Number': '0902756819',
    'Working Number': 'RC2616OM003',
    Factory: '1L8006',
    Merch: '',
    'Original MOT': 'Sea Freight Collect',
    CRD: '31-07-2026',
    PODD: '23-08-2026',
    'Request Reason': 'PSI request',
    'Requested MOT': 'Air Prepaid',
    'Requested PODD': '',
    'Customer Comments': 'PSI request',
  }]
  const normalized = toTicketOwnerWorkbookRows(source)
  const enriched = enrichTicketOwnerRowsWithExcelLookups(
    normalized,
    buildTicketOwnerExcelLookups({}, {})
  )

  assert.deepEqual(enriched, source)
})

test('executor defaults and final launch boundary both enforce Google Chrome', () => {
  const config = JSON.parse(fs.readFileSync(path.join(appRoot, 'executor.config.json'), 'utf8'))
  const serverSource = fs.readFileSync(path.join(appRoot, 'server.mjs'), 'utf8')

  assert.equal(config.browser, 'chromium')
  assert.equal(config.launchOptions.channel, 'chrome')
  assert.match(serverSource, /options = createGoogleChromeBrowserRunOptions\(options\)/)
  assert.match(serverSource, /applyGoogleChromeBrowserMetadata\(options\.activeRun, options\)/)
  assert.match(serverSource, /Browser policy: Google Chrome/)
  assert.doesNotMatch(serverSource, /browser: String\(body\?\.browser \|\| config\.browser\)/)
})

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
  assert.equal(capturedOptions.recoverBrowserSessionOnClose, false)
})

test('ticket owner only enables whole-run browser recovery when explicitly requested', async () => {
  const { runTicketOwnerStatisticsWorkflow } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'workflow.mjs')).href
  )
  let capturedOptions
  await runTicketOwnerStatisticsWorkflow({
    runLogin: async (_rows, options) => {
      capturedOptions = options
      return buildFailedLoginResult()
    },
    xlsx: {},
  }, {
    body: { recoverBrowserSessionOnClose: true },
    moduleDefinition: { title: '统计 ticket 归属 自动化' },
    reportProgress: () => {},
    runOptions: {},
  })

  assert.equal(capturedOptions.recoverBrowserSessionOnClose, true)
})

test('ticket owner workflow treats an omitted or zero task limit as unlimited', async () => {
  const { runTicketOwnerStatisticsWorkflow } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'workflow.mjs')).href
  )
  const capturedLimits = []
  const deps = {
    runLogin: async (_rows, options) => {
      capturedLimits.push(options.maxTicketCount)
      return buildFailedLoginResult()
    },
    xlsx: {},
  }

  for (const body of [{}, { maxTicketCount: 0 }, { maxTicketCount: 325 }]) {
    await runTicketOwnerStatisticsWorkflow(deps, {
      body,
      moduleDefinition: { title: '统计 ticket 归属 自动化' },
      reportProgress: () => {},
      runOptions: {},
    })
  }

  assert.deepEqual(capturedLimits, [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, 325])
})

test('the whole Microsoft/SAP module forces Google Chrome for every workflow', async () => {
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

  assert.equal(sapOptions.browser, 'chromium')
  assert.equal(sapOptions.launchOptions.channel, 'chrome')
  assert.equal('executablePath' in sapOptions.launchOptions, false)
  assert.equal(sapOptions.browserRunContext.browserMode, 'local')
  assert.equal(sapOptions.activeRun.browserChannel, 'chrome')
  assert.equal(sapOptions.activeRun.browserMode, 'local')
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

test('ticket owner workbook adds a compact execution summary sheet', async () => {
  const {
    buildTicketOwnerExecutionSummary,
    writeTicketOwnerWorkbook,
  } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'artifacts.mjs')).href
  )
  const rows = [
    {
      'Case Number': '10710841',
      'Task Type': 'Update System and Proceed with Request',
      Request: 'Partial Shipment',
      'PO Number': '0902793115',
      'Working Number': 'RC2606OW000',
      Factory: '3LP001',
      Merch: 'Diana',
    },
    {
      'Case Number': 'GTS87595-6',
      'Task Type': 'Provide Information',
      Request: 'Bulk - Delivery',
      'PO Number': '0902600722',
      'Working Number': '',
      Factory: '',
      Merch: '',
    },
    {
      'Case Number': 'GTS87595-6',
      'Task Type': 'Provide Information',
      Request: 'Bulk - Delivery',
      'PO Number': '0902600723',
      'Working Number': '',
      Factory: '',
      Merch: '',
    },
  ]
  const result = {
    selectedTaskTypes: [
      'Provide Feedback',
      'Provide Information',
    ],
    candidateCoverage: {
      filteredCount: 3,
      discoveredCount: 3,
      ignoredTaskCount: 1,
    },
    failedTicketCount: 0,
  }
  const summary = buildTicketOwnerExecutionSummary(result, rows)

  assert.equal(summary.systemTicketCount, 3)
  assert.equal(summary.exportedTicketCount, 2)
  assert.equal(summary.exportedRowCount, 3)
  assert.equal(summary.notExportedTicketCount, 1)
  assert.deepEqual(summary.selectedTaskTypes, ['Provide Feedback', 'Provide Information'])
  const recoveredSummary = buildTicketOwnerExecutionSummary({
    selectedTaskTypes: [],
    candidateCoverage: { filteredCount: 0 },
    failedTicketCount: 0,
  }, rows)
  assert.equal(recoveredSummary.systemTicketCount, 2)
  assert.deepEqual(
    recoveredSummary.selectedTaskTypes,
    ['Update System and Proceed with Request', 'Provide Information']
  )
  assert.deepEqual(
    summary.implementationStatus.find((item) => item.taskType === 'Provide Information'),
    { taskType: 'Provide Information', status: '已做' }
  )

  const outputPath = path.join(
    os.tmpdir(),
    `ticket-owner-summary-${process.pid}-${Date.now()}.xlsx`
  )
  try {
    writeTicketOwnerWorkbook({}, outputPath, rows, result)
    const workbookBytes = fs.readFileSync(outputPath)
    assert.equal(workbookBytes.subarray(0, 2).toString('ascii'), 'PK')
    assert.equal(workbookBytes.includes(Buffer.from('执行汇总')), true)
    assert.equal(workbookBytes.includes(Buffer.from('Provide Information')), true)
    assert.equal(workbookBytes.includes(Buffer.from('MAX(0,A3-C3)')), true)
    assert.equal(workbookBytes.includes(Buffer.from('Original MOT')), true)
    assert.equal(workbookBytes.includes(Buffer.from('CRD')), true)
    assert.equal(workbookBytes.includes(Buffer.from('Requested PODD')), true)
    assert.equal(workbookBytes.includes(Buffer.from('Requested MOT')), true)
    assert.equal(workbookBytes.includes(Buffer.from('Customer Comments')), true)
    assert.equal(workbookBytes.includes(Buffer.from('0902793115')), true)
    assert.equal(workbookBytes.includes(Buffer.from('horizontal="left"')), false)
    assert.equal(workbookBytes.includes(Buffer.from('A1:N4')), true)
    assert.equal(workbookBytes.includes(Buffer.from('失败记录')), false)
  } finally {
    fs.rmSync(outputPath, { force: true })
  }
})

test('ticket owner workbook adds a red failure sheet only when a ticket fails', async () => {
  const {
    buildTicketOwnerFailureRows,
    writeTicketOwnerWorkbook,
  } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'artifacts.mjs')).href
  )
  const result = {
    failedTicketCount: 1,
    failedTickets: [{
      caseNumber: 'GTS86696-3',
      taskType: 'Handle Request',
      request: 'Bulk - Delivery',
      poNumber: '0902600165',
      failureCode: 'DETAIL_COLLECTION_FAILED',
      message: '详情页缺少 Request 字段',
    }],
  }
  assert.deepEqual(buildTicketOwnerFailureRows(result.failedTickets), [{
    'Case Number': 'GTS86696-3',
    'Task Type': 'Handle Request',
    Request: 'Bulk - Delivery',
    'PO Number': '0902600165',
    'Failure Code': 'DETAIL_COLLECTION_FAILED',
    'Failure Reason': '详情页缺少 Request 字段',
    Status: '未完成',
  }])

  const outputPath = path.join(
    os.tmpdir(),
    `ticket-owner-failure-${process.pid}-${Date.now()}.xlsx`
  )
  try {
    writeTicketOwnerWorkbook({}, outputPath, [], result)
    const workbookBytes = fs.readFileSync(outputPath)
    assert.equal(workbookBytes.includes(Buffer.from('失败记录')), true)
    assert.equal(workbookBytes.includes(Buffer.from('GTS86696-3')), true)
    assert.equal(workbookBytes.includes(Buffer.from('详情页缺少 Request 字段')), true)
    assert.equal(workbookBytes.includes(Buffer.from('FFF4CCCC')), true)
  } finally {
    fs.rmSync(outputPath, { force: true })
  }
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

test('ticket owner detects the SAP temporary error page and reloads before continuing', async () => {
  const {
    isTaskCenterTransientErrorText,
    waitForTaskCenterReady,
  } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'task-center-page.mjs')).href
  )
  const errorText = [
    'An error has occurred.',
    'Please refresh the page after a few minutes.',
    'If this error occurs multiple times, please contact SAP support.',
  ].join(' ')
  assert.equal(isTaskCenterTransientErrorText(errorText), true)
  assert.equal(isTaskCenterTransientErrorText([
    '出现错误。请过几分钟刷新页面。',
    '如果此错误多次出现，请与 SAP 支持部门联系。',
  ].join(' ')), true)
  assert.equal(isTaskCenterTransientErrorText('Task Center Task Type Go Tasks (2/2)'), false)

  const fixture = buildTaskCenterTransientErrorPage({ recoverAfterReload: true })
  await waitForTaskCenterReady(fixture.page, 12000)

  assert.equal(fixture.events.filter((event) => event === 'reload').length, 1)
  assert.equal(fixture.state(), 'ready')
})

test('ticket owner stops automatic refresh after the configured retry limit', async () => {
  const { recoverTaskCenterTransientError } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'task-center-page.mjs')).href
  )
  const fixture = buildTaskCenterTransientErrorPage({ recoverAfterReload: false })

  const recovered = await recoverTaskCenterTransientError(fixture.page, 12000, {
    retryDelaysMs: [0, 0, 0],
    readyTimeoutMs: 2,
    pollIntervalMs: 1,
  })

  assert.equal(recovered, false)
  assert.equal(fixture.events.filter((event) => event === 'reload').length, 2)
  assert.equal(fixture.events.filter((event) => event === 'goto').length, 1)
})

test('blank Open in App business content refreshes the dedicated detail tab before reading again', async () => {
  const {
    isBlankTicketDetailSnapshot,
    recoverBlankTicketDetailPage,
  } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'task-center-page.mjs')).href
  )
  const task = { taskType: 'Provide Feedback', caseNumber: '10738295' }
  const blank = { kind: 'object-page', fields: { taskType: 'Provide Feedback' } }
  const ready = {
    kind: 'object-page',
    fields: {
      taskType: 'Provide Feedback',
      caseNumber: '10738295',
      request: 'Early/Hold Shipment',
      poNumber: '0903206315',
      workingNumber: 'RC2703OM001',
    },
  }
  const initialFrame = {
    snapshot: blank,
  }
  const refreshedFrame = { snapshot: ready }
  const events = []
  const page = {
    evaluate: async () => {},
    frames: () => [],
    reload: async () => events.push('reload'),
  }

  assert.equal(isBlankTicketDetailSnapshot(blank, task), true)
  assert.equal(isBlankTicketDetailSnapshot(ready, task), false)
  const result = await recoverBlankTicketDetailPage(page, initialFrame, task, 1000, {
    detectionWaitMs: 0,
    maxRefreshes: 2,
    readStructured: async (frame) => frame.snapshot,
    resolveTargetFrame: async () => refreshedFrame,
    wait: async () => {},
  })

  assert.deepEqual(events, ['reload'])
  assert.equal(result.targetFrame, refreshedFrame)
  assert.equal(result.refreshCount, 1)
  assert.equal(result.structured.fields.caseNumber, '10738295')
})

test('request lookups stay concurrent while visible details use one stable Task Center and one child tab', () => {
  const source = fs.readFileSync(path.join(ticketOwnerRoot, 'task-center-page.mjs'), 'utf8')
  assert.match(source, /TASK_CENTER_DETAIL_OPEN_LOCKS/)
  assert.match(source, /const DEFAULT_DETAIL_CONCURRENCY = 1/)
  assert.match(source, /runWithTaskCenterDetailOpenLock/)
  assert.match(source, /createTicketOwnerDetailWorkerPages/)
  assert.match(source, /Array\.from\(\{ length: normalizedWorkerCount \}, \(\) => page\)/)
  assert.match(source, /worker\(index, workerPages\[index\]\)/)
  assert.match(source, /closeTicketOwnerDetailWorkerPages/)
  assert.match(source, /!requireNewPage && candidate === page/)
  assert.match(source, /!beforePages\.includes\(candidate\)/)
  assert.match(source, /findTaskCenterCaseActionControl\(rowMatch, "menu"\)/)
  assert.match(source, /triggerTaskCenterActionMenu\(actionMenu\.locator\)/)
  assert.match(source, /triggerTaskCenterOpenInAppMenuItem\(openTarget\.locator\)/)
  assert.match(source, /const lockKey = page\.context\?\.\(\) \|\| page/)
  assert.match(source, /await page\.bringToFront\?\.\(\)/)
  assert.match(source, /const beforePages = context\.pages\(\)/)
  assert.match(source, /waitForOpenInAppTarget\(/)
  assert.match(source, /\{ requireNewPage: true \}/)
  assert.match(source, /openTicketOwnerTaskDetailTabFromTaskCenterUnlocked/)
  assert.match(source, /const \{ opened, resolvedTask, claim \} = await runWithTaskCenterDetailOpenLock/)
  assert.match(source, /await opened\.appPage\.waitForLoadState/)
  assert.match(source, /resetTaskCenterWorkerPageForCaseOpen/)
  assert.match(source, /await opened\.appPage\.bringToFront\?\.\(\)/)
  assert.match(source, /openAttempt <= 2/)
  assert.match(source, /blankReopenAttempt < 1/)
  assert.match(source, /task-center-case-row-action-menu/)
  assert.doesNotMatch(source, /Task Center row Navigation/)
})

test('A-H detail locations are isolated in Task Type profile components', async () => {
  const {
    TICKET_DETAIL_TYPE_PROFILES,
    getTicketDetailTypeProfile,
  } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'ticket-detail-type-profiles.mjs')).href
  )

  assert.deepEqual(
    TICKET_DETAIL_TYPE_PROFILES.map((item) => item.branchId),
    ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']
  )
  assert.equal(getTicketDetailTypeProfile('Provide Feedback').branchId, 'A')
  assert.equal(getTicketDetailTypeProfile('Review Main Ticket Resolution').branchId, 'B')
  assert.equal(getTicketDetailTypeProfile('Review Sub-Ticket Resolution').branchId, 'C')
  assert.equal(getTicketDetailTypeProfile('Handle Request').branchId, 'D')
  assert.equal(getTicketDetailTypeProfile('Provide Final Cost').implemented, false)
  assert.equal(getTicketDetailTypeProfile('Proceed with Request').branchId, 'F')
  assert.equal(getTicketDetailTypeProfile('Update System and Proceed with Request').branchId, 'G')
  assert.equal(getTicketDetailTypeProfile('Provide Information').branchId, 'H')
  assert.match(
    getTicketDetailTypeProfile('Provide Feedback').selectors.requestedPoddValue[0],
    /columnListItemValue/
  )
})

test('Open in App activates the exact menu DOM element without a coordinate click', async () => {
  const { triggerTaskCenterOpenInAppMenuItem } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'task-center-page.mjs')).href
  )
  const previousSap = globalThis.sap
  let ui5PressCount = 0
  let domClickCount = 0
  const element = {
    id: 'application-taskcenter-display-component---inboxTable--ResponseOptionsMenu-item',
    innerText: 'Open in App',
    getAttribute: () => '',
    click: () => { domClickCount += 1 },
  }
  const locator = {
    evaluate: async (callback) => callback(element),
  }
  globalThis.sap = {
    ui: {
      getCore: () => ({
        byId: (id) => id === element.id
          ? { firePress: () => { ui5PressCount += 1 } }
          : null,
      }),
    },
  }
  try {
    assert.equal(await triggerTaskCenterOpenInAppMenuItem(locator), 'dom-click')
    assert.equal(domClickCount, 1)
    assert.equal(ui5PressCount, 0)

    element.click = undefined
    await assert.rejects(
      triggerTaskCenterOpenInAppMenuItem(locator),
      /cannot be activated/
    )
    assert.equal(ui5PressCount, 0)
  } finally {
    if (previousSap === undefined) delete globalThis.sap
    else globalThis.sap = previousSap
  }
})

test('Task Center split menu only clicks the exact arrow and never its Release primary action', async () => {
  const { triggerTaskCenterActionMenu } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'task-center-page.mjs')).href
  )
  let arrowClicks = 0
  const arrow = {
    id: 'application-taskcenter-display-component---inboxTable--responseOptionsButtonMenu-__clone41-internalSplitBtn-arrowButton',
    getAttribute: (name) => name === 'aria-haspopup' ? 'menu' : '',
    click: () => { arrowClicks += 1 },
  }
  const arrowLocator = { evaluate: async (callback) => callback(arrow) }
  assert.equal(await triggerTaskCenterActionMenu(arrowLocator), 'dom-click')
  assert.equal(arrowClicks, 1)

  let releaseClicks = 0
  const releasePrimary = {
    id: 'application-taskcenter-display-component---inboxTable--responseOptionsButtonMenu-__clone41-internalSplitBtn-textButton',
    innerText: 'Release',
    getAttribute: () => '',
    click: () => { releaseClicks += 1 },
  }
  await assert.rejects(
    triggerTaskCenterActionMenu({ evaluate: async (callback) => callback(releasePrimary) }),
    /rejected a non-menu/
  )
  assert.equal(releaseClicks, 0)
})

test('ticket detail read-only guard rejects every business action and only allows exact Show More expansion', async () => {
  const {
    assertSafeTicketDetailExpansionDescriptor,
    isForbiddenTicketDetailActionLabel,
    isForbiddenTicketDetailControlDescriptor,
  } = await import(
    pathToFileURL(path.join(appRoot, 'shared', 'ticket-detail-read-only-guard.mjs')).href
  )

  for (const label of ['Release', 'Unrelease', 'Reject', 'Approve', 'Proceed with Request', 'Submit', 'OK', 'Claim', '\u91ca\u653e', '\u62d2\u7edd', '\u786e\u5b9a']) {
    assert.equal(isForbiddenTicketDetailActionLabel(label), true, label)
  }
  assert.equal(isForbiddenTicketDetailControlDescriptor({ text: 'Show More' }), false)
  assert.equal(isForbiddenTicketDetailControlDescriptor({ text: 'anything', inBottomActionArea: true }), true)
  assert.doesNotThrow(() => assertSafeTicketDetailExpansionDescriptor({
    id: '__xmlview3--smartTable.PODetails--seeMore',
    text: 'Show More',
  }))
  assert.throws(() => assertSafeTicketDetailExpansionDescriptor({
    id: '__button20',
    text: 'Release',
    inBottomActionArea: true,
  }), /Read-only guard rejected/)

  const source = fs.readFileSync(path.join(ticketOwnerRoot, 'task-center-page.mjs'), 'utf8')
  assert.doesNotMatch(source, /const detailSectionLabels\s*=\s*\[/)
  assert.doesNotMatch(source, /button:has-text\(\\"Show More\\"\)/)
  assert.doesNotMatch(source, /control\.firePress\(\)/)
})

test('ticket owner adds D F G H without changing A or C', async () => {
  const {
    classifyTicketBranch,
    extractTaskInfoFromText,
    resolveTicketOwnerRow,
  } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'ticket-fields.mjs')).href
  )
  const { isTicketOwnerCandidate } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'task-center-page.mjs')).href
  )

  assert.equal(classifyTicketBranch({ taskType: 'Provide Feedback' }).id, 'A')
  assert.equal(classifyTicketBranch({ taskType: 'Review Sub-Ticket Resolution' }).id, 'C')
  assert.equal(classifyTicketBranch({ taskType: 'Handle Request' }).id, 'D')
  assert.equal(classifyTicketBranch({ taskType: 'Proceed with Request' }).id, 'F')
  assert.equal(classifyTicketBranch({ taskType: 'Update System and Proceed with Request' }).id, 'G')
  assert.equal(classifyTicketBranch({ taskType: 'Provide Information' }).id, 'H')
  assert.equal(classifyTicketBranch({ taskType: 'Prefix Update System and Proceed with Request' }).id, 'UNKNOWN')
  assert.equal(isTicketOwnerCandidate({ taskType: 'Provide Feedback' }), true)
  assert.equal(isTicketOwnerCandidate({ taskType: 'Review Sub-Ticket Resolution' }), true)
  assert.equal(isTicketOwnerCandidate({ taskType: 'Handle Request' }), true)
  assert.equal(isTicketOwnerCandidate({ taskType: 'Workflow Task', subject: 'Handle Request' }), true)
  assert.equal(isTicketOwnerCandidate({ taskType: 'Proceed with Request' }), true)
  assert.equal(isTicketOwnerCandidate({ taskType: 'Update System and Proceed with Request' }), true)
  assert.equal(isTicketOwnerCandidate({ taskType: 'Initiate Cancellation Request' }), false)
  assert.equal(isTicketOwnerCandidate({ taskType: 'Provide Information' }), true)
  assert.equal(isTicketOwnerCandidate({ taskType: 'Workflow Task', subject: 'GTS87595-6 - Provide Information' }), true)
  assert.equal(isTicketOwnerCandidate({ taskType: 'Provide Information Extended' }), false)
  assert.equal(isTicketOwnerCandidate({ taskType: 'Provide Feedback Information' }), false)

  const taskInfo = extractTaskInfoFromText('Handle Request Case Number: GTS86696-4')
  assert.equal(taskInfo.taskType, 'Handle Request')
  assert.equal(taskInfo.caseNumber, 'GTS86696-4')

  const gTaskInfo = extractTaskInfoFromText(
    'Update System and Proceed with Request Case Number: 10710841'
  )
  assert.equal(gTaskInfo.taskType, 'Update System and Proceed with Request')
  assert.equal(gTaskInfo.caseNumber, '10710841')

  const hTaskInfo = extractTaskInfoFromText(
    'Provide Information Case Number: GTS87595-6 Request Area: Bulk - Delivery 0902600165 0902600170 0902600171'
  )
  assert.equal(hTaskInfo.taskType, 'Provide Information')
  assert.equal(hTaskInfo.caseNumber, 'GTS87595-6')
  assert.equal(hTaskInfo.request, 'Bulk - Delivery')
  assert.deepEqual(hTaskInfo.poNumbers, ['0902600165', '0902600170', '0902600171'])

  const row = resolveTicketOwnerRow({}, {
    caseNumber: 'GTS86696-4',
    taskType: 'Handle Request',
    request: 'Bulk - PO Adjustments',
    poNumber: '0903206315',
  })
  assert.equal(row.branchId, 'D')
  assert.equal(row.Request, 'Bulk - PO Adjustments')
  assert.equal(row['PO Number'], '0903206315')

  const hRow = resolveTicketOwnerRow({}, {
    caseNumber: 'Case Number: GTS87595-6',
    taskType: 'Provide Information',
    request: 'Bulk - Delivery',
    poNumber: '0902600722',
  })
  assert.equal(hRow.branchId, 'H')
  assert.equal(hRow['Case Number'], 'GTS87595-6')
  assert.equal(hRow.Request, 'Bulk - Delivery')
  assert.equal(hRow['PO Number'], '0902600722')
})

test('every supported Task Type emits one row per unique PO', async () => {
  const { resolveTicketOwnerRows } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'ticket-fields.mjs')).href
  )
  const taskTypes = [
    ['Provide Feedback', 'A'],
    ['Review Main Ticket Resolution', 'B'],
    ['Review Sub-Ticket Resolution', 'C'],
    ['Handle Request', 'D'],
    ['Proceed with Request', 'F'],
    ['Update System and Proceed with Request', 'G'],
    ['Provide Information', 'H'],
  ]
  const poItems = [
    { poNumber: '0902600165', workingNumber: 'RC2608OW000', factoryCode: '3LP001', merch: 'HIDDEN_MERCH_1' },
    { poNumber: '0902600170', workingNumber: 'RC2608OW001', factoryCode: '3LP002', merch: 'HIDDEN_MERCH_2' },
    { poNumber: '0902600171', workingNumber: 'RC2608OW002', factoryCode: '3LP003', merch: 'HIDDEN_MERCH_3' },
    { poNumber: '0902600170', workingNumber: 'SHOULD_NOT_DUPLICATE' },
  ]

  for (const [taskType, branchId] of taskTypes) {
    const rows = resolveTicketOwnerRows({}, {
      caseNumber: `GTS90000-${branchId}`,
      taskType,
      request: 'Bulk - Delivery',
      poItems,
    })
    assert.equal(rows.length, 3, `${taskType} should emit three unique PO rows`)
    assert.deepEqual(
      rows.map((row) => row['PO Number']),
      ['0902600165', '0902600170', '0902600171']
    )
    const pageHasWorkingNumber = ['A', 'B', 'F', 'G'].includes(branchId)
    const pageHasFactory = ['A', 'F', 'G'].includes(branchId)
    assert.deepEqual(
      rows.map((row) => row['Working Number']),
      pageHasWorkingNumber
        ? ['RC2608OW000', 'RC2608OW001', 'RC2608OW002']
        : ['', '', '']
    )
    assert.deepEqual(
      rows.map((row) => row.Factory),
      pageHasFactory
        ? ['3LP001', '3LP002', '3LP003']
        : ['', '', '']
    )
    assert.deepEqual(rows.map((row) => row.Merch), ['', '', ''])
    assert.deepEqual(rows.map((row) => row.branchId), [branchId, branchId, branchId])
  }
})

test('B rows never export Factory or warn that Factory is blank', async () => {
  const { resolveTicketOwnerRows } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'ticket-fields.mjs')).href
  )
  const { collectOwnerRowWarnings } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'task-center-page.mjs')).href
  )
  const rows = resolveTicketOwnerRows({ factoryCode: 'TASK_FACTORY' }, {
    caseNumber: 'GTS88895',
    taskType: 'Review Main Ticket Resolution',
    request: 'All other Order Management requests',
    factoryCode: 'DETAIL_FACTORY',
    poItems: [
      { poNumber: '4502136323', workingNumber: 'AF27INSPM401', factoryCode: '1L8012' },
      { poNumber: '4502136487', workingNumber: 'AF27INSPW070', factoryCode: '' },
    ],
  })

  assert.deepEqual(rows.map((row) => row.Factory), ['', ''])
  for (const row of rows) {
    assert.equal(
      collectOwnerRowWarnings(row).some((warning) => warning.startsWith('Factory')),
      false
    )
  }
})

test('ticket owner discovers PO collections under any OData navigation field', async () => {
  const { normalizeTicketPoItems } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'ticket-fields.mjs')).href
  )
  const poItems = normalizeTicketPoItems({
    d: {
      CustomPoNavigationCollection: {
        results: [
          { POContractNumber: '0902600165', workingNumber: 'RC2608OW000' },
          { purchaseOrderNumber: '0902600170', factoryCode: '3LP002' },
          { POContractNumber: '0902600165', factoryCode: '3LP001' },
        ],
      },
    },
  })

  assert.deepEqual(poItems, [
    {
      poNumber: '0902600165',
      workingNumber: 'RC2608OW000',
      factoryCode: '3LP001',
      factory: '3LP001',
      merch: '',
      originalMot: '',
      crd: '',
      podd: '',
      requestReason: '',
      requestedMot: '',
      requestedPodd: '',
      customerComments: '',
    },
    {
      poNumber: '0902600170',
      workingNumber: '',
      factoryCode: '3LP002',
      factory: '3LP002',
      merch: '',
      originalMot: '',
      crd: '',
      podd: '',
      requestReason: '',
      requestedMot: '',
      requestedPodd: '',
      customerComments: '',
    },
  ])
})

test('request-first records preserve every PO found in one ticket payload', async () => {
  const { extractTicketOwnerRowsFromRequestRecords } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'request-first.mjs')).href
  )
  const candidates = extractTicketOwnerRowsFromRequestRecords([{
    url: 'https://example.test/odata/ProcessRequests',
    bodySnippet: [
      'Provide Information',
      'Case Number: GTS87595-6',
      'Request Area: Bulk - Delivery',
      'PO Number: 0902600165',
      'PO Number: 0902600170',
      'PO Number: 0902600171',
    ].join(' '),
    json: null,
  }])

  assert.deepEqual(
    candidates.map((candidate) => candidate.row['PO Number']),
    ['0902600165', '0902600170', '0902600171']
  )
  assert.equal(candidates.every((candidate) => candidate.missingFields.length === 0), true)
})

test('all supported ticket types, including both Provide Feedback request branches, stay on the six-way request queue', async () => {
  const {
    isSelectedTicketOwnerTaskTypeOption,
    isSupportedTicketOwnerTaskType,
    isSupportedTicketOwnerTaskTypeOption,
    planTicketOwnerTaskLookups,
    requiresTicketOwnerDetailPage,
  } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'odata-lookups.mjs')).href
  )
  const tasks = [
    { taskType: 'Provide Feedback', caseNumber: '10713846' },
    {
      taskType: 'Provide Feedback',
      request: 'Early/Hold Shipment',
      caseNumber: '10737234',
      uiLink: 'https://task-center/detail/10737234',
    },
    {
      taskType: 'Provide Feedback',
      request: 'Transport Mode Change',
      caseNumber: '10740912',
      uiLink: 'https://task-center/detail/10740912',
    },
    { taskType: 'Review Main Ticket Resolution', caseNumber: 'GTS88895' },
    { taskType: 'Review Sub-Ticket Resolution', caseNumber: 'GTS86784-8' },
    { taskType: 'Workflow Task', subject: 'GTS86696-3 - Handle Request', caseNumber: 'GTS86696-3' },
    { taskType: 'Proceed with Request', caseNumber: '10710998' },
    { taskType: 'Update System and Proceed with Request', caseNumber: '10710841' },
    { taskType: 'Initiate Cancellation Request', caseNumber: 'GTS00000-1' },
    { taskType: 'Provide Information', caseNumber: '10719999' },
  ]

  const plan = planTicketOwnerTaskLookups(tasks, { maxTaskLookupCount: 20 })
  const { isTicketOwnerDetailPageFallbackCandidate } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'task-center-page.mjs')).href
  )

  assert.deepEqual(plan.candidateTasks.map((task) => task.caseNumber), [
    '10713846',
    '10737234',
    '10740912',
    'GTS88895',
    'GTS86784-8',
    'GTS86696-3',
    '10710998',
    '10710841',
    '10719999',
  ])
  assert.deepEqual(plan.requestTasks.map((task) => task.caseNumber), [
    '10713846',
    '10737234',
    '10740912',
    'GTS88895',
    'GTS86784-8',
    'GTS86696-3',
    '10710998',
    '10710841',
    '10719999',
  ])
  assert.deepEqual(plan.detailTasks, [])
  assert.deepEqual(plan.unsupportedTasks.map((task) => task.caseNumber), ['GTS00000-1'])
  assert.equal(isSupportedTicketOwnerTaskType('Handle Request'), true)
  assert.equal(isSupportedTicketOwnerTaskType('Proceed with Request'), true)
  assert.equal(isSupportedTicketOwnerTaskType('Update System and Proceed with Request'), true)
  assert.equal(isSupportedTicketOwnerTaskType('Provide Information'), true)
  assert.equal(isSupportedTicketOwnerTaskTypeOption('Provide Feedback'), true)
  assert.equal(isSupportedTicketOwnerTaskTypeOption('Provide Information'), true)
  assert.equal(isSupportedTicketOwnerTaskTypeOption('Provide Feedback Information'), false)
  assert.equal(isSelectedTicketOwnerTaskTypeOption('Provide Feedback'), true)
  assert.equal(isSelectedTicketOwnerTaskTypeOption('Provide Information'), true)
  assert.equal(isSelectedTicketOwnerTaskTypeOption('Provide Feedback Information'), false)
  assert.equal(requiresTicketOwnerDetailPage('Handle Request'), false)
  assert.equal(requiresTicketOwnerDetailPage('Proceed with Request'), false)
  assert.equal(requiresTicketOwnerDetailPage('Update System and Proceed with Request'), false)
  assert.equal(requiresTicketOwnerDetailPage('Provide Information'), false)
  assert.equal(requiresTicketOwnerDetailPage('Provide Feedback'), false)
  assert.equal(requiresTicketOwnerDetailPage({
    taskType: 'Provide Feedback',
    request: 'Early / Hold Shipment',
  }), false)
  assert.equal(requiresTicketOwnerDetailPage('Review Main Ticket Resolution'), false)
  assert.equal(requiresTicketOwnerDetailPage('Review Sub-Ticket Resolution'), false)
  assert.equal(
    isTicketOwnerDetailPageFallbackCandidate({
      taskType: 'Review Main Ticket Resolution',
      caseNumber: 'GTS88895',
      uiLink: 'https://task-center/detail/GTS88895',
    }),
    false,
    'B must remain on the request/OData route even in diagnostics'
  )
  assert.equal(
    isTicketOwnerDetailPageFallbackCandidate({
      taskType: 'Review Sub-Ticket Resolution',
      caseNumber: 'GTS86784-8',
      uiLink: 'https://task-center/detail/GTS86784-8',
    }),
    false,
    'C must never fall back to opening an individual SAP task page'
  )
  assert.equal(
    isTicketOwnerDetailPageFallbackCandidate({
      taskType: 'Handle Request',
      caseNumber: 'GTS89162-4',
      uiLink: 'https://task-center/detail/GTS89162-4',
    }),
    false,
    'D must remain on the request/OData route when a bounded request lookup times out'
  )
})

test('A Early/Hold extension fields are parsed from request payloads without opening a detail page', async () => {
  const {
    buildTicketOwnerRowsFromTaskCenterTasks,
    extractEarlyHoldShipmentFieldsFromRequestPayload,
  } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'odata-lookups.mjs')).href
  )
  const fields = extractEarlyHoldShipmentFieldsFromRequestPayload({
    Items: {
      results: [{
        POContractNumber: '0903206308',
        modeOfTransportExternal_name: 'Ocean',
        purchaseOrderDeliveryDate: '30-10-2026',
        RequestReasonLabel: 'Customer requested earlier delivery',
      }],
    },
    Outcome: [{ Name: 'Requested PODD', Value: '15-10-2026' }],
    listComments: [
      { commentText: 'First customer comment' },
      { text: 'Second customer comment' },
    ],
  })
  assert.deepEqual(fields, {
    originalMot: 'Ocean',
    podd: '30-10-2026',
    requestReason: 'Customer requested earlier delivery',
    requestedPodd: '15-10-2026',
    customerComments: 'First customer comment | Second customer comment',
  })
  const actualHeadFields = extractEarlyHoldShipmentFieldsFromRequestPayload({
    modeOfTransport: '23',
    modeOfTransportLabel: 'Air',
    purchaseOrderDeliveryDate: '/Date(1793318400000)/',
    RequestReasonLabel: 'Hard Launch',
    requestedPODD: '/Date(1792022400000)/',
    comment: 'Hello, please improve PODD. Thanks.',
  })
  assert.deepEqual(actualHeadFields, {
    originalMot: 'Air',
    podd: '/Date(1793318400000)/',
    requestReason: 'Hard Launch',
    requestedPodd: '/Date(1792022400000)/',
    customerComments: 'Hello, please improve PODD. Thanks.',
  })
  const {
    normalizeTicketPoItems,
    resolveTicketOwnerRows,
  } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'ticket-fields.mjs')).href
  )
  const resolvedActualHeadRows = resolveTicketOwnerRows({
    caseNumber: '10738824',
    taskType: 'Provide Feedback',
    request: 'Early/Hold Shipment',
  }, {
    ...actualHeadFields,
    poItems: normalizeTicketPoItems({
      purchaseOrderNumber: '0902856509',
      modeOfTransport: '23',
    }),
  })
  assert.equal(resolvedActualHeadRows[0]['Original MOT'], 'Air')

  const result = await buildTicketOwnerRowsFromTaskCenterTasks(null, [{
    caseNumber: '10737234',
    taskType: 'Provide Feedback',
    subject: '10737234 - Provide Feedback',
    namedCustomAttributes: {
      'BTP Ticket No': '10737234',
      'Type Of Process': 'Early/Hold Shipment',
      'S4 PO No': '0903206308',
      'Working Number': 'RC2703OW005',
      'Original MOT': 'Ocean',
      PODD: '30-10-2026',
      'Request Reason': 'Customer requested earlier delivery',
      'Requested PODD': '15-10-2026',
      'Customer Comments': 'Customer confirmed',
    },
  }], { maxTicketCount: 1 })
  assert.equal(result.detailTasks.length, 0)
  assert.equal(result.concurrencyCount, 1)
  assert.equal(result.rows.length, 1)
  assert.deepEqual([
    result.rows[0]['Original MOT'],
    result.rows[0].PODD,
    result.rows[0]['Request Reason'],
    result.rows[0]['Requested PODD'],
    result.rows[0]['Customer Comments'],
  ], [
    'Ocean',
    '30-10-2026',
    'Customer requested earlier delivery',
    '15-10-2026',
    'Customer confirmed',
  ])
})

test('A Transport Mode Change fields are parsed from request payloads without opening a detail page', async () => {
  const {
    buildTicketOwnerRowsFromTaskCenterTasks,
    extractTransportModeChangeFieldsFromRequestPayload,
    isTransportModeChangeProvideFeedbackTask,
  } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'odata-lookups.mjs')).href
  )
  const fields = extractTransportModeChangeFieldsFromRequestPayload({
    RequestModeOfTransportationLabel: 'Air Prepaid',
    RequestedPartialModeOfTransportationLabel: 'Air Prepaid',
    Items: {
      results: [{
        POContractNumber: '0902792971',
        modeOfTransportExternal_name: 'Sea Freight Collect',
        customerRequestedDate: '/Date(1784073600000)/',
        purchaseOrderDeliveryDate: '/Date(1786752000000)/',
      }],
    },
    Comments: [{ commentText: 'Please change the transport mode.' }],
  })
  assert.deepEqual(fields, {
    originalMot: 'Sea Freight Collect',
    crd: '/Date(1784073600000)/',
    podd: '/Date(1786752000000)/',
    requestReason: '',
    requestedMot: 'Air Prepaid',
    customerComments: 'Please change the transport mode.',
  })
  assert.equal(isTransportModeChangeProvideFeedbackTask({
    taskType: 'Provide Feedback',
    request: 'Transport Mode Change',
  }), true)

  const result = await buildTicketOwnerRowsFromTaskCenterTasks(null, [{
    caseNumber: '10740912',
    taskType: 'Provide Feedback',
    request: 'Transport Mode Change',
    subject: '10740912 - Provide Feedback',
    namedCustomAttributes: {
      'BTP Ticket No': '10740912',
      'Type Of Process': 'Transport Mode Change',
      'S4 PO No': '0902792971',
      'Working Number': 'RC2617OW009',
      'Original MOT': 'Sea Freight Collect',
      CRD: '/Date(1784073600000)/',
      PODD: '/Date(1786752000000)/',
      'Requested MOT': 'Air Collect',
      'Customer Comments': '',
    },
  }], { maxTicketCount: 1 })

  assert.equal(result.detailTasks.length, 0)
  assert.equal(result.concurrencyCount, 1)
  assert.equal(result.rows.length, 1)
  assert.deepEqual([
    result.rows[0]['Original MOT'],
    result.rows[0].CRD,
    result.rows[0].PODD,
    result.rows[0]['Request Reason'],
    result.rows[0]['Requested MOT'],
    result.rows[0]['Requested PODD'],
    result.rows[0]['Customer Comments'],
  ], [
    'Sea Freight Collect',
    '15-07-2026',
    '15-08-2026',
    '',
    'Air Collect',
    '',
    '',
  ])
})

test('Transport Mode Change read-only fallback matches the real responsive UI5 field positions', async () => {
  const { extractTransportModeChangeFieldsFromBusinessFrame } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'transport-mode-change-profile.mjs')).href
  )
  const element = (text, extra = {}) => ({
    innerText: text,
    textContent: text,
    ...extra,
  })
  const popin = (label, value) => element(`${label} ${value}`, {
    querySelector: (selector) => String(selector).includes('SubCntHdr')
      ? element(label)
      : (String(selector).includes('SubCntVal') ? element(value) : null),
  })
  const responsiveFields = [
    popin('Original MOT', 'Sea Freight Collect'),
    popin('CRD', '15-07-2026'),
    popin('POSDD', '15-08-2026'),
    popin('PODD', '15-08-2026'),
  ]
  const requestedRow = element('Sea Freight Collect 15-07-2026 15-08-2026', {
    querySelectorAll: (selector) => String(selector).includes('sapMListTblSubCntRow')
      ? responsiveFields
      : [],
    querySelector: () => null,
  })
  const requestedTable = element('', {
    id: '__component0---ObjectPage--requestedUpdateTable',
    querySelectorAll: (selector) => (
      String(selector).includes('tbody tr') || String(selector).includes('tr.sapMListTblRow')
        ? [requestedRow]
        : []
    ),
  })
  const outcomeLabel = element('Requested MOT', {
    id: '__component0---ObjectPage--columnListItemName-__component0---ObjectPage--outcomeTable-0',
  })
  const outcomeValueId = '__component0---ObjectPage--columnListItemValue-__component0---ObjectPage--outcomeTable-0'
  const comment = element('Please change the transport mode.')
  const objectPage = element('', {
    id: '__component0---ObjectPage',
    querySelector: (selector) => String(selector).includes('--requestedUpdateTable')
      ? requestedTable
      : null,
    querySelectorAll: (selector) => {
      const value = String(selector)
      if (value.includes('columnListItemName-') && value.includes('outcomeTable')) return [outcomeLabel]
      if (value.includes('listComments') || value.includes('sapMFeedListItemTextString')) return [comment]
      return []
    },
  })
  const elements = new Map([
    ['__component0---ObjectPage', objectPage],
    [outcomeValueId, element('Air Collect')],
  ])
  const fakeDocument = {
    body: objectPage,
    getElementById: (id) => elements.get(id) || null,
    querySelector: (selector) => String(selector).includes('--requestedUpdateTable')
      ? requestedTable
      : null,
  }
  const target = {
    evaluate: async (callback, payload) => {
      const previousDocument = global.document
      const previousWindow = global.window
      global.document = fakeDocument
      global.window = {}
      try {
        return await callback(payload)
      } finally {
        if (previousDocument === undefined) delete global.document
        else global.document = previousDocument
        if (previousWindow === undefined) delete global.window
        else global.window = previousWindow
      }
    },
  }

  const fields = await extractTransportModeChangeFieldsFromBusinessFrame(target, {
    poNumber: '0902792971',
  })
  assert.deepEqual(fields, {
    originalMot: 'Sea Freight Collect',
    crd: '15-07-2026',
    podd: '15-08-2026',
    requestReason: '',
    requestedMot: 'Air Collect',
    customerComments: 'Please change the transport mode.',
    poItems: [{
      poNumber: '0902792971',
      originalMot: 'Sea Freight Collect',
      crd: '15-07-2026',
      podd: '15-08-2026',
      requestReason: '',
    }],
  })
})

test('one stalled request lookup is bounded, recorded, and does not block later tickets', async () => {
  const { buildTicketOwnerRowsFromTaskCenterTasks } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'odata-lookups.mjs')).href
  )
  const neverSettlesPage = {
    evaluate: async () => await new Promise(() => {}),
    isClosed: () => false,
  }
  const startedAt = Date.now()

  const result = await buildTicketOwnerRowsFromTaskCenterTasks(neverSettlesPage, [
    {
      taskType: 'Review Sub-Ticket Resolution',
      caseNumber: 'GTS89084-1',
      subject: 'GTS89084-1 - Review Sub-Ticket Resolution',
    },
  ], {
    maxTicketCount: 1,
    maxTaskLookupCount: 1,
    requestLookupConcurrency: 1,
    requestLookupTaskTimeoutMs: 40,
    reportProgress: async () => {},
  })

  assert.ok(Date.now() - startedAt < 1000)
  assert.equal(result.attemptedTicketCount, 1)
  assert.equal(result.failedTicketCount, 1)
  assert.equal(result.failedTickets[0].caseNumber, 'GTS89084-1')
  assert.equal(result.failedTickets[0].failureCode, 'REQUEST_LOOKUP_TASK_TIMEOUT')
  assert.match(result.failedTickets[0].message, /已记录失败并继续后续工单/)
})

test('ticket owner merges paged DOM rows with request tasks and repairs missing task types', async () => {
  const { mergeTaskCenterTasks } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'task-center-page.mjs')).href
  )
  const requestTasks = [
    {
      urn: 'urn:task:1',
      caseNumber: '10713846',
      taskType: 'Workflow Task',
      namedCustomAttributes: { 'S4 PO No': '0903209383' },
    },
    {
      urn: 'urn:task:2',
      caseNumber: 'GTS86784-8',
      taskType: 'Review Sub-Ticket Resolution',
    },
    {
      urn: 'urn:task:3',
      caseNumber: '10732970',
      taskType: 'Provide Feedback',
    },
  ]
  const firstPageRows = [
    {
      caseNumber: '10713846',
      taskType: 'Provide Feedback',
      text: '10713846 - Provide Feedback',
    },
  ]
  const laterPageRows = [
    {
      caseNumber: 'GTS86696-3',
      taskType: 'Handle Request',
      text: 'GTS86696-3 - Handle Request',
    },
    {
      caseNumber: '10732970',
      taskType: 'Update System and Proceed with Request',
      text: '10732970 - Update System and Proceed with Request',
      cells: ['Update System and Proceed with Request', '10732970 - Update System and Proceed with Request'],
      rowIndex: 8,
    },
  ]

  const merged = mergeTaskCenterTasks(requestTasks, firstPageRows, laterPageRows)

  assert.deepEqual(merged.map((task) => task.caseNumber), [
    '10713846',
    'GTS86784-8',
    '10732970',
    'GTS86696-3',
  ])
  assert.equal(merged[0].taskType, 'Provide Feedback')
  assert.equal(merged[0].namedCustomAttributes['S4 PO No'], '0903209383')
  assert.equal(merged[2].taskType, 'Update System and Proceed with Request')
  assert.equal(merged[3].taskType, 'Handle Request')
})

test('ticket owner deduplicates request and detail failures by Case Number', async () => {
  const { mergeTicketOwnerFailures } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'task-center-page.mjs')).href
  )
  const failures = mergeTicketOwnerFailures(
    [{
      caseNumber: 'GTS89162-4',
      taskType: 'Handle Request',
      failureCode: 'REQUEST_LOOKUP_TASK_TIMEOUT',
      message: 'request timeout',
    }],
    [{
      caseNumber: 'GTS89162-4',
      taskType: 'Handle Request',
      failureCode: 'DETAIL_COLLECTION_FAILED',
      message: 'detail fallback failed',
    }]
  )

  assert.equal(failures.length, 1)
  assert.equal(failures[0].failureCode, 'DETAIL_COLLECTION_FAILED')
  assert.match(failures[0].message, /request timeout/)
  assert.match(failures[0].message, /detail fallback failed/)
})

test('ticket owner reads Chinese and English Task Center result counts', async () => {
  const { parseTaskListCountText } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'task-center-list.mjs')).href
  )

  assert.deepEqual(parseTaskListCountText('任务 (73 / 134)'), {
    filteredCount: 73,
    totalCount: 134,
    label: '任务 (73 / 134)',
  })
  assert.deepEqual(parseTaskListCountText('Tasks (73/134)'), {
    filteredCount: 73,
    totalCount: 134,
    label: 'Tasks (73/134)',
  })
})

test('ticket owner replays the latest filtered Task Center request until every page is loaded', async () => {
  const {
    extractTaskCenterTasksFromLatestRequest,
    fetchAllTaskCenterTasksFromRecordedRequest,
  } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'request-first.mjs')).href
  )
  const definitions = [
    buildTaskDefinition('Provide Feedback', '20'),
    buildTaskDefinition('Review Sub-Ticket Resolution', '16'),
    buildTaskDefinition('Handle Request', '15'),
    buildTaskDefinition('Initiate Cancellation Request', '282'),
  ]
  const staleCancellation = buildTaskRecord('stale-1', 'GTS-OLD - Initiate Cancellation Request', '282')
  const filteredTasks = [
    buildTaskRecord('task-1', '10713846 - Provide Feedback', '20'),
    buildTaskRecord('task-2', 'GTS86784-8 - Review Sub-Ticket Resolution', '16'),
    buildTaskRecord('task-3', 'GTS86696-3 - Handle Request', '15'),
    buildTaskRecord('task-4', 'GTS86696-4 - Handle Request', '15'),
    buildTaskRecord('task-5', '10713847 - Provide Feedback', '20'),
  ]
  const records = [
    {
      url: 'https://example.test/task-center-service/v1/taskDefinitions',
      status: 200,
      json: definitions,
    },
    {
      url: 'https://example.test/task-center-service/v1/tasks?$top=41&$filter=unfiltered',
      status: 200,
      json: [staleCancellation],
    },
    {
      url: 'https://example.test/task-center-service/v1/tasks?$top=2&$filter=selected-acd',
      status: 200,
      json: filteredTasks.slice(0, 2),
    },
  ]
  const requestedOffsets = []
  const page = {
    context: () => ({
      request: {
        get: async (requestUrl) => {
          const url = new URL(requestUrl)
          const skip = Number(url.searchParams.get('$skip') || 0)
          const requestedTop = Number(url.searchParams.get('$top') || 0)
          requestedOffsets.push({ skip, requestedTop, filter: url.searchParams.get('$filter') })
          const serverPageSize = Math.min(2, requestedTop)
          const body = JSON.stringify(filteredTasks.slice(skip, skip + serverPageSize))
          return {
            ok: () => true,
            status: () => 200,
            url: () => url.toString(),
            text: async () => body,
          }
        },
      },
    }),
    evaluate: async () => {
      throw new Error('browser fetch fallback must not run when context.request is available')
    },
  }

  const latestOnly = extractTaskCenterTasksFromLatestRequest(records)
  assert.deepEqual(latestOnly.map((task) => task.taskType), [
    'Provide Feedback',
    'Review Sub-Ticket Resolution',
  ])

  const tasks = await fetchAllTaskCenterTasksFromRecordedRequest(page, records, {
    targetCount: 5,
    maxTaskCount: 10,
  })

  assert.equal(tasks.length, 5)
  assert.equal(tasks.filter((task) => task.taskType === 'Handle Request').length, 2)
  assert.deepEqual(requestedOffsets.map((item) => item.skip), [1, 2, 3])
  assert.equal(requestedOffsets.every((item) => item.filter === 'selected-acd'), true)
})

test('ticket owner falls back to cumulative top when Task Center ignores skip', async () => {
  const { fetchAllTaskCenterTasksFromRecordedRequest } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'request-first.mjs')).href
  )
  const filteredTasks = [
    buildTaskRecord('task-1', '10713846 - Provide Feedback', '20'),
    buildTaskRecord('task-2', 'GTS86784-8 - Review Sub-Ticket Resolution', '16'),
    buildTaskRecord('task-3', 'GTS86696-3 - Handle Request', '15'),
    buildTaskRecord('task-4', 'GTS86696-4 - Handle Request', '15'),
    buildTaskRecord('task-5', '10713847 - Provide Feedback', '20'),
  ]
  const records = [
    {
      url: 'https://example.test/task-center-service/v1/taskDefinitions',
      status: 200,
      json: [
        buildTaskDefinition('Provide Feedback', '20'),
        buildTaskDefinition('Review Sub-Ticket Resolution', '16'),
        buildTaskDefinition('Handle Request', '15'),
      ],
    },
    {
      url: 'https://example.test/task-center-service/v1/tasks?$top=3&$filter=selected-acd',
      status: 200,
      json: filteredTasks.slice(0, 3),
    },
  ]
  const requests = []
  const page = {
    context: () => ({
      request: {
        get: async (requestUrl) => {
          const url = new URL(requestUrl)
          const skip = Number(url.searchParams.get('$skip') || 0)
          const top = Number(url.searchParams.get('$top') || 0)
          requests.push({ skip, top })
          const responseTasks = skip > 0
            ? filteredTasks.slice(0, 3)
            : filteredTasks.slice(0, top)
          const body = JSON.stringify(responseTasks)
          return {
            ok: () => true,
            status: () => 200,
            url: () => url.toString(),
            text: async () => body,
          }
        },
      },
    }),
  }

  const tasks = await fetchAllTaskCenterTasksFromRecordedRequest(page, records, {
    targetCount: 5,
    maxTaskCount: 10,
  })

  assert.equal(tasks.length, 5)
  assert.equal(tasks.filter((task) => task.taskType === 'Handle Request').length, 2)
  assert.equal(requests.some((item) => item.skip === 0 && item.top >= 5), true)
})

test('ticket owner replays list pages inside the authenticated Task Center origin', async () => {
  const { fetchAllTaskCenterTasksFromRecordedRequest } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'request-first.mjs')).href
  )
  const filteredTasks = [
    buildTaskRecord('task-1', '10713846 - Provide Feedback', '20'),
    buildTaskRecord('task-2', 'GTS86784-8 - Review Sub-Ticket Resolution', '16'),
    buildTaskRecord('task-3', 'GTS86696-3 - Handle Request', '15'),
  ]
  const records = [
    {
      url: 'https://example.test/task-center-service/v1/taskDefinitions',
      status: 200,
      json: [
        buildTaskDefinition('Provide Feedback', '20'),
        buildTaskDefinition('Review Sub-Ticket Resolution', '16'),
        buildTaskDefinition('Handle Request', '15'),
      ],
    },
    {
      url: 'https://example.test/task-center-service/v1/tasks?$top=2&$filter=selected-acd',
      status: 200,
      json: filteredTasks.slice(0, 2),
    },
  ]
  let browserFetchCount = 0
  const page = {
    url: () => 'https://example.test/site#taskcenter-display',
    evaluate: async (_callback, payload) => {
      browserFetchCount += 1
      const url = new URL(payload.requestUrl)
      const skip = Number(url.searchParams.get('$skip') || 0)
      return {
        ok: true,
        status: 200,
        url: url.toString(),
        json: filteredTasks.slice(skip, skip + 2),
        textSnippet: '',
      }
    },
    context: () => ({
      request: {
        get: async () => {
          throw new Error('same-origin replay must use the authenticated page fetch')
        },
      },
    }),
  }

  const tasks = await fetchAllTaskCenterTasksFromRecordedRequest(page, records, {
    targetCount: 3,
    maxTaskCount: 10,
  })

  assert.equal(tasks.length, 3)
  assert.equal(tasks.at(-1).taskType, 'Handle Request')
  assert.equal(browserFetchCount, 1)
})

test('ticket owner ignores unsupported task types but still refuses partial reads or missing D/F/G/H rows', async () => {
  const {
    assertCandidateTaskCoverage,
    assertFilteredTaskCoverage,
    assertHandleRequestCoverage,
    assertProvideInformationCoverage,
    assertProceedWithRequestCoverage,
    resolvePlannedTaskCoverage,
    assertUpdateSystemAndProceedWithRequestCoverage,
  } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'task-center-page.mjs')).href
  )
  const tasks = [
    { taskType: 'Provide Feedback', caseNumber: '10713846' },
    { taskType: 'Handle Request', caseNumber: 'GTS86696-3' },
    { taskType: 'Proceed with Request', caseNumber: '10710998' },
    { taskType: 'Update System and Proceed with Request', caseNumber: '10710841' },
    { taskType: 'Provide Information', caseNumber: 'GTS87595-6' },
  ]

  assert.throws(
    () => assertFilteredTaskCoverage({ filteredCount: 73 }, new Array(47).fill({ taskType: 'Provide Feedback' })),
    /73.*47/
  )
  const candidateCoverage = assertCandidateTaskCoverage(
    { filteredCount: 6 },
    [...tasks, { taskType: 'Future Approval', caseNumber: '10729999' }],
    {
      candidateTaskCount: 5,
      unsupportedTaskCount: 1,
      unsupportedTasks: [{
        caseNumber: '10729999',
        taskType: 'Future Approval',
        subject: '10729999 - Future Approval',
      }],
    }
  )
  assert.equal(candidateCoverage.complete, true)
  assert.equal(candidateCoverage.candidateCount, 5)
  assert.equal(candidateCoverage.ignoredTaskCount, 1)
  assert.deepEqual(candidateCoverage.ignoredTaskTypes, ['Future Approval'])
  assert.match(candidateCoverage.warning, /已忽略 1 条/)
  assert.throws(
    () => assertHandleRequestCoverage(tasks, [{ 'Task Type': 'Provide Feedback' }]),
    /Handle Request.*1.*0/
  )
  assert.equal(assertHandleRequestCoverage(tasks, [
    { 'Task Type': 'Provide Feedback' },
    { 'Case Number': 'GTS86696-3', 'Task Type': 'Handle Request' },
  ]), true)
  assert.equal(assertHandleRequestCoverage(tasks, [
    { 'Task Type': 'Provide Feedback' },
  ], [
    {
      caseNumber: 'GTS86696-3',
      taskType: 'Handle Request',
      message: '详情页读取失败',
    },
  ]), true)
  assert.throws(
    () => assertProceedWithRequestCoverage(tasks, [{ 'Task Type': 'Handle Request' }]),
    /Proceed with Request.*1.*0/
  )
  assert.equal(assertProceedWithRequestCoverage(tasks, [
    { 'Task Type': 'Handle Request' },
    { 'Case Number': '10710998', 'Task Type': 'Proceed with Request' },
  ]), true)
  assert.equal(assertProceedWithRequestCoverage([
    { taskType: 'Update System and Proceed with Request' },
  ], []), true)
  const plannedCoverageTasks = resolvePlannedTaskCoverage(tasks, {
    plannedTasks: [tasks[0], tasks[1]],
  })
  assert.equal(assertProceedWithRequestCoverage(plannedCoverageTasks, [
    { 'Case Number': 'GTS86696-3', 'Task Type': 'Handle Request' },
  ]), true)
  assert.throws(
    () => assertUpdateSystemAndProceedWithRequestCoverage(tasks, [
      { 'Task Type': 'Proceed with Request' },
    ]),
    /Update System and Proceed with Request.*1.*0/
  )
  assert.equal(assertUpdateSystemAndProceedWithRequestCoverage(tasks, [
    { 'Task Type': 'Proceed with Request' },
    { 'Case Number': '10710841', 'Task Type': 'Update System and Proceed with Request' },
  ]), true)
  assert.throws(
    () => assertProvideInformationCoverage(tasks, [
      { 'Task Type': 'Update System and Proceed with Request' },
    ]),
    /Provide Information.*1.*0/
  )
  assert.equal(assertProvideInformationCoverage(tasks, [
    { 'Task Type': 'Update System and Proceed with Request' },
    { 'Case Number': 'GTS87595-6', 'Task Type': 'Provide Information' },
  ]), true)
  assert.throws(
    () => assertProvideInformationCoverage([
      { taskType: 'Provide Information', caseNumber: 'GTS87595-6' },
      { taskType: 'Provide Information', caseNumber: 'GTS87596-1' },
    ], [
      ...new Array(5).fill(null).map((_, index) => ({
        'Case Number': 'GTS87595-6',
        'Task Type': 'Provide Information',
        'PO Number': `09026001${65 + index}`,
      })),
    ]),
    /Provide Information.*2.*1/
  )
})

test('Handle Request only exports the fields that exist on the D page', async () => {
  const { buildHandleRequestOwnerRowFromTask } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'odata-lookups.mjs')).href
  )

  const row = buildHandleRequestOwnerRowFromTask({
    subject: 'GTS86696-3 - Handle Request',
    caseNumber: 'GTS86696-3',
    taskType: 'Handle Request',
    namedCustomAttributes: {
      'BTP Ticket No': 'GTS86696-3',
      'Request Area': 'Bulk - PO Adjustments',
      'S4 PO No': '0903206315',
      'Working Number': 'RC2704OW016A',
      'Factory Code': '3LP001',
    },
  })

  assert.equal(row.branchId, 'D')
  assert.equal(row['Case Number'], 'GTS86696-3')
  assert.equal(row['Task Type'], 'Handle Request')
  assert.equal(row.Request, 'Bulk - PO Adjustments')
  assert.equal(row['PO Number'], '0903206315')
  assert.equal(row['Working Number'], '')
  assert.equal(row.Factory, '')
  assert.equal(row.Merch, '')
})

test('Provide Information builds the H row directly from the Task Center request payload', async () => {
  const { buildProvideInformationOwnerRowFromTask } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'odata-lookups.mjs')).href
  )

  const row = buildProvideInformationOwnerRowFromTask({
    subject: 'GTS87595-6 - Provide Information',
    caseNumber: 'Case Number: GTS87595-6',
    taskType: 'Provide Information',
    namedCustomAttributes: {
      'BTP Ticket No': 'GTS87595-6',
      'Request Area': 'Bulk - Delivery',
      'S4 PO No': '0902600722',
    },
  })

  assert.equal(row.branchId, 'H')
  assert.equal(row['Case Number'], 'GTS87595-6')
  assert.equal(row['Task Type'], 'Provide Information')
  assert.equal(row.Request, 'Bulk - Delivery')
  assert.equal(row['PO Number'], '0902600722')
  assert.equal(row['Working Number'], '')
  assert.equal(row.Factory, '')
})

test('Update System and Proceed with Request and Provide Information share the request queue', async () => {
  const { buildTicketOwnerRowsFromTaskCenterTasks } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'odata-lookups.mjs')).href
  )

  const result = await buildTicketOwnerRowsFromTaskCenterTasks(null, [
    {
      subject: '10710841 - Update System and Proceed with Request',
      caseNumber: '10710841',
      taskType: 'Update System and Proceed with Request',
      namedCustomAttributes: {
        'BTP Ticket No': '10710841',
        'Type Of Process': 'Partial Shipment',
        'S4 PO No': '0902793115',
        'Working Number': 'RC2606OW000',
        'Factory Code': '3LP001',
      },
    },
    {
      subject: 'GTS87595-6 - Provide Information',
      caseNumber: 'Case Number: GTS87595-6',
      taskType: 'Provide Information',
      namedCustomAttributes: {
        'BTP Ticket No': 'GTS87595-6',
        'Request Area': 'Bulk - Delivery',
        'S4 PO No': '0902600722',
      },
    },
  ], {
    maxTicketCount: 5,
    maxTaskLookupCount: 5,
  })

  assert.equal(result.rows.length, 2)
  assert.equal(result.detailTasks.length, 0)
  assert.equal(result.failedTicketCount, 0)
  assert.equal(result.attemptedTicketCount, 2)
  assert.deepEqual(result.plannedTasks.map((task) => task.taskType), [
    'Update System and Proceed with Request',
    'Provide Information',
  ])
  assert.equal(result.unsupportedTaskCount, 0)
  assert.equal(result.skippedCount, 0)
  const gRow = result.rows.find((row) => row.branchId === 'G')
  const hRow = result.rows.find((row) => row.branchId === 'H')
  assert.equal(gRow['Case Number'], '10710841')
  assert.equal(gRow['Task Type'], 'Update System and Proceed with Request')
  assert.equal(gRow.Request, 'Partial Shipment')
  assert.equal(gRow['PO Number'], '0902793115')
  assert.equal(gRow['Working Number'], 'RC2606OW000')
  assert.equal(gRow.Factory, '3LP001')
  assert.equal(hRow['Case Number'], 'GTS87595-6')
  assert.equal(hRow['Task Type'], 'Provide Information')
  assert.equal(hRow.Request, 'Bulk - Delivery')
  assert.equal(hRow['PO Number'], '0902600722')
  assert.equal(hRow['Working Number'], '')
  assert.equal(hRow.Factory, '')
})

test('the request queue processes every ticket beyond the former 200-ticket default', async () => {
  const { buildTicketOwnerRowsFromTaskCenterTasks } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'odata-lookups.mjs')).href
  )
  const tasks = Array.from({ length: 213 }, (_, index) => {
    const serial = String(index + 1).padStart(6, '0')
    return {
      subject: `GTS${serial} - Provide Information`,
      caseNumber: `GTS${serial}`,
      taskType: 'Provide Information',
      namedCustomAttributes: {
        'BTP Ticket No': `GTS${serial}`,
        'Request Area': 'Bulk - Delivery',
        'S4 PO No': `09${serial}1`,
      },
    }
  })

  const result = await buildTicketOwnerRowsFromTaskCenterTasks(null, tasks, {
    maxTicketCount: 0,
    maxTaskLookupCount: 0,
  })

  assert.equal(result.attemptedTicketCount, tasks.length)
  assert.equal(result.plannedTasks.length, tasks.length)
  assert.equal(result.rows.length, tasks.length)
  assert.equal(result.failedTicketCount, 0)
  assert.equal(result.skippedCount, 0)
  assert.equal(result.rows.at(-1)['Case Number'], 'GTS000213')
})

test('the shared six-way OData queue expands all POs for every supported request type including B', async () => {
  const { buildTicketOwnerRowsFromTaskCenterTasks } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'odata-lookups.mjs')).href
  )
  const taskTypes = [
    'Provide Feedback',
    'Review Main Ticket Resolution',
    'Review Sub-Ticket Resolution',
    'Handle Request',
    'Proceed with Request',
    'Update System and Proceed with Request',
    'Provide Information',
  ]
  const requestTaskTypes = taskTypes
  const odataItems = [
    { POContractNumber: '0902600165', workingNumber: 'RC2608OW000', factoryCode: '3LP001' },
    { POContractNumber: '0902600170', workingNumber: 'RC2608OW001', factoryCode: '3LP002' },
    { POContractNumber: '0902600171', workingNumber: 'RC2608OW002', factoryCode: '3LP003' },
  ]
  let linkedPageRequestCount = 0
  const page = {
    evaluate: async (_callback, args) => {
      const requestPath = String(args?.path || '')
      if (requestPath.includes('$skiptoken=second-page')) {
        linkedPageRequestCount += 1
        return {
          ok: true,
          status: 200,
          json: { d: { results: odataItems.slice(2) } },
          textSnippet: '',
        }
      }
      if (requestPath.includes('MainAndSubProcessRequestItems')) {
        return {
          ok: true,
          status: 200,
          json: {
            d: {
              results: odataItems.slice(0, 2),
              __next: '/main-service/MainAndSubProcessRequestItems?$skiptoken=second-page',
            },
          },
          textSnippet: '',
        }
      }
      if (requestPath.includes('ProcessRequests_Head')) {
        return {
          ok: true,
          status: 200,
          json: {
            d: {
              Items: {
                results: odataItems.slice(0, 2),
                __next: '/make-decisions/ProcessRequests_Head/Items?$skiptoken=second-page',
              },
            },
          },
          textSnippet: '',
        }
      }
      throw new Error(`unexpected OData path: ${args?.path || ''}`)
    },
  }
  const tasks = taskTypes.map((taskType, index) => ({
    subject: `10710${String(index + 1).padStart(3, '0')} - ${taskType}`,
    caseNumber: `10710${String(index + 1).padStart(3, '0')}`,
    taskType,
    namedCustomAttributes: {
      RequestID: `00000000-0000-0000-0000-00000000000${index}`,
      'Type Of Process': 'Bulk - Delivery',
      'Request Area': taskType === 'Review Main Ticket Resolution'
        ? 'Sample - PO Adjustments'
        : 'Bulk - Delivery',
      'Request Category': taskType === 'Review Main Ticket Resolution'
        ? 'All other Order Management requests'
        : '',
      'S4 PO No': '0902600165',
    },
  }))
  const progressEvents = []

  const result = await buildTicketOwnerRowsFromTaskCenterTasks(page, tasks, {
    maxTicketCount: taskTypes.length,
    maxTaskLookupCount: 50,
    reportProgress: async (progress) => {
      progressEvents.push(progress)
    },
  })

  assert.equal(result.attemptedTicketCount, requestTaskTypes.length)
  assert.equal(result.failedTicketCount, 0)
  assert.equal(result.rows.length, requestTaskTypes.length * odataItems.length)
  assert.equal(result.ticketResults.length, result.rows.length)
  assert.equal(linkedPageRequestCount, requestTaskTypes.length)
  assert.equal(progressEvents.at(-1).completedCount, requestTaskTypes.length)
  assert.equal(progressEvents.at(-1).successCount, requestTaskTypes.length)
  assert.equal(
    Math.max(...progressEvents.map((progress) => progress.completedCount || 0)),
    requestTaskTypes.length,
    'multi-PO rows must not inflate completed ticket progress'
  )
  assert.deepEqual(
    result.detailTasks,
    []
  )
  for (const task of tasks.filter((task) => requestTaskTypes.includes(task.taskType))) {
    const rows = result.rows.filter((row) => row['Case Number'] === task.caseNumber)
    assert.equal(rows.length, odataItems.length, `${task.taskType} should keep every PO`)
    assert.deepEqual(
      rows.map((row) => row['PO Number']).sort(),
      odataItems.map((item) => item.POContractNumber).sort()
    )
  }
  const bRows = result.rows.filter((row) => row['Task Type'] === 'Review Main Ticket Resolution')
  assert.equal(bRows.length, odataItems.length)
})

test('B and C use bounded direct item collections without broad Case scans', async () => {
  const { lookupTicketOwnerFields } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'odata-lookups.mjs')).href
  )
  const requestId = '11111111-2222-3333-4444-555555555555'
  const mainRequestId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
  const poItems = [
    { POContractNumber: '0902600165', workingNumber: 'RC2608OW000', factoryCode: '3LP001' },
    { POContractNumber: '0902600170', workingNumber: 'RC2608OW001', factoryCode: '3LP002' },
    { POContractNumber: '0902600171', workingNumber: 'RC2608OW002', factoryCode: '3LP003' },
  ]
  let secondPageRequests = 0
  let ticketSearchRequests = 0
  const page = {
    evaluate: async (_callback, args) => {
      const requestPath = String(args?.path || '')
      if (requestPath.includes('$skiptoken=main-and-sub-page-2')) {
        secondPageRequests += 1
        return {
          ok: true,
          status: 200,
          json: { d: { results: poItems.slice(2) } },
          textSnippet: '',
        }
      }
      if (requestPath.includes('ProcessRequests_Head')) {
        return {
          ok: false,
          status: 404,
          json: { error: { message: 'Not Found' } },
          textSnippet: 'Not Found',
        }
      }
      if (requestPath.includes('ProcessRequest_SubTicket')) {
        ticketSearchRequests += 1
        return {
          ok: true,
          status: 200,
          json: {
            d: {
              results: [{
                RequestID: requestId,
                mainRequestID: mainRequestId,
                BTPTicketNumber: 'GTS87595-6',
              }],
            },
          },
          textSnippet: '',
        }
      }
      if (requestPath.includes('ProcessRequests_Details_AggregationTree')) {
        return {
          ok: true,
          status: 200,
          json: { d: { results: [] } },
          textSnippet: '',
        }
      }
      if (requestPath.includes('MainAndSubProcessRequestItems')) {
        return {
          ok: true,
          status: 200,
          json: {
            d: {
              results: poItems.slice(0, 2),
              __next: '/main-service/MainAndSubProcessRequestItems?$skiptoken=main-and-sub-page-2',
            },
          },
          textSnippet: '',
        }
      }
      throw new Error(`unexpected OData path: ${requestPath}`)
    },
  }

  for (const taskType of ['Review Main Ticket Resolution', 'Review Sub-Ticket Resolution']) {
    const lookup = await lookupTicketOwnerFields(page, {
      caseNumber: 'GTS87595-6',
      taskType,
      requestId,
    })

    assert.deepEqual(
      lookup.poItems.map((item) => item.poNumber),
      poItems.map((item) => item.POContractNumber),
      `${taskType} should retain POs from every linked page`
    )
  }
  assert.equal(secondPageRequests, 2)
  assert.equal(ticketSearchRequests, 0, 'C should use its request ID before any Case fallback')
})

test('C resolves a missing request ID through one bounded sub-ticket Case lookup', async () => {
  const { lookupTicketOwnerFields } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'odata-lookups.mjs')).href
  )
  const requestPaths = []
  const requestId = '11111111-2222-3333-4444-555555555555'
  const page = {
    evaluate: async (_callback, args) => {
      const requestPath = String(args?.path || '')
      requestPaths.push(requestPath)
      if (requestPath.includes('ProcessRequest_SubTicket')) {
        return {
          ok: true,
          status: 200,
          json: { d: { results: [{ RequestID: requestId, BTPTicketNumber: 'GTS89084-1' }] } },
          textSnippet: '',
        }
      }
      if (requestPath.includes('MainAndSubProcessRequestItems')) {
        return {
          ok: true,
          status: 200,
          json: {
            d: {
              results: [{
                RequestID: requestId,
                POContractNumber: '0903020728',
                workingNumber: 'MUST_NOT_BE_EXPORTED',
                factoryCode: 'MUST_NOT_BE_EXPORTED',
              }],
            },
          },
          textSnippet: '',
        }
      }
      throw new Error(`C should not query an unrelated OData endpoint: ${requestPath}`)
    },
  }

  const lookup = await lookupTicketOwnerFields(page, {
    caseNumber: 'GTS89084-1',
    taskType: 'Review Sub-Ticket Resolution',
  })

  assert.deepEqual(
    lookup.poItems.map((item) => [item.poNumber, item.workingNumber, item.factoryCode]),
    [['0903020728', '', '']]
  )
  assert.equal(requestPaths.length, 2)
  assert.match(requestPaths[0], /ProcessRequest_SubTicket/)
  assert.match(requestPaths[1], /MainAndSubProcessRequestItems/)
})

test('Early/Hold shared fields fill a sibling Task Center PO without overwriting detail PO values', async () => {
  const { lookupTicketOwnerFields } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'odata-lookups.mjs')).href
  )
  const requestId = 'ece92904-8f43-11f1-a9ce-eeee0a9afcbc'
  const taskId = 'f82dfc11-8f43-11f1-a4fe-eeee0a877e45'
  const originalDate = `/Date(${Date.UTC(2027, 0, 15)})/`
  const requestedDate = `/Date(${Date.UTC(2026, 9, 15)})/`
  const page = {
    evaluate: async (_callback, args) => {
      const requestPath = String(args?.path || '')
      assert.match(requestPath, /ProcessRequests_Head/)
      return {
        ok: true,
        status: 200,
        json: {
          d: {
            RequestID: requestId,
            modeOfTransportLabel: 'Sea Freight Collect',
            RequestReasonLabel: 'Hard Launch',
            requestedPODD: requestedDate,
            originalPODD: originalDate,
            Comments: {
              results: [{ commentText: 'Hello, please improve PODD. Thanks.' }],
            },
            Items: {
              results: [{
                purchaseOrderNumber: '0903258767',
                workingNumber: 'RC2704OM008',
                factoryCode: '1L8012',
                modeOfTransportLabel: 'Air Prepaid',
                purchaseOrderDeliveryDate: originalDate,
              }],
            },
          },
        },
        textSnippet: '',
      }
    },
  }

  const lookup = await lookupTicketOwnerFields(page, {
    localId: taskId,
    caseNumber: '10737242',
    taskType: 'Provide Feedback',
    request: 'Early/Hold Shipment',
    requestId,
    userTaskId: taskId,
    poItems: [{
      poNumber: '0903259999',
      workingNumber: 'RC2704OM999',
      factoryCode: '1L8012',
    }],
  })

  assert.deepEqual(
    lookup.poItems.map((item) => ({
      poNumber: item.poNumber,
      originalMot: item.originalMot,
      podd: item.podd,
      requestReason: item.requestReason,
      requestedPodd: item.requestedPodd,
      customerComments: item.customerComments,
    })),
    [
      {
        poNumber: '0903259999',
        originalMot: 'Sea Freight Collect',
        podd: originalDate,
        requestReason: 'Hard Launch',
        requestedPodd: requestedDate,
        customerComments: 'Hello, please improve PODD. Thanks.',
      },
      {
        poNumber: '0903258767',
        originalMot: 'Air Prepaid',
        podd: originalDate,
        requestReason: 'Hard Launch',
        requestedPodd: requestedDate,
        customerComments: 'Hello, please improve PODD. Thanks.',
      },
    ]
  )
})

test('B reuses the shared multi-PO OData rows and maps its item-attribute region without fallback scans', async () => {
  const { lookupTicketOwnerFields } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'odata-lookups.mjs')).href
  )
  const poItems = [
    {
      POContractNumber: '4502136323',
      POsWithItemAttributes_workingNumber: 'AF27INSPM401',
      POsWithItemAttributes_factoryCode: '1L8012',
    },
    {
      POContractNumber: '4502136324',
      POsWithItemAttributes: {
        workingNumber: 'AF27INSPM402',
        factoryCode: '1L8012',
      },
    },
    {
      POContractNumber: '4502136325',
      POsWithItemAttributes_workingNumber: 'AF27INSPM403',
    },
  ]
  let reviewMainCollectionRequests = 0
  const page = {
    evaluate: async (_callback, args) => {
      const requestPath = String(args?.path || '')
      if (requestPath.includes('MainAndSubProcessRequestItems')) {
        reviewMainCollectionRequests += 1
        return {
          ok: true,
          status: 200,
          json: { d: { results: poItems } },
          textSnippet: '',
        }
      }
      throw new Error(`B should not start a separate PO fallback scan: ${requestPath}`)
    },
  }

  const lookup = await lookupTicketOwnerFields(page, {
    caseNumber: 'GTS88895',
    taskType: 'Review Main Ticket Resolution',
    requestId: '11111111-2222-3333-4444-555555555555',
  })

  assert.deepEqual(
    lookup.poItems.map((item) => [item.poNumber, item.workingNumber, item.factoryCode]),
    [
      ['4502136323', 'AF27INSPM401', '1L8012'],
      ['4502136324', 'AF27INSPM402', '1L8012'],
      ['4502136325', 'AF27INSPM403', ''],
    ]
  )
  assert.equal(reviewMainCollectionRequests, 1)
})

test('B batches missing Working Numbers into one exact PurchaseOrdersExt OData request', async () => {
  const { lookupTicketOwnerFields } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'odata-lookups.mjs')).href
  )
  const poNumbers = ['4502136323', '4502136324', '4502136325']
  let purchaseOrdersExtRequests = 0
  let purchaseOrdersExtFilter = ''
  const page = {
    evaluate: async (_callback, args) => {
      const requestPath = String(args?.path || '')
      if (requestPath.includes('MainAndSubProcessRequestItems')) {
        return {
          ok: true,
          status: 200,
          json: { d: { results: poNumbers.map((POContractNumber) => ({ POContractNumber })) } },
          textSnippet: '',
        }
      }
      if (requestPath.includes('PurchaseOrdersExt')) {
        purchaseOrdersExtRequests += 1
        purchaseOrdersExtFilter = String(args?.query?.['$filter'] || '')
        return {
          ok: true,
          status: 200,
          json: {
            d: {
              results: poNumbers.map((POContractNumber, index) => ({
                POContractNumber,
                workingNumber: `AF27INSPM40${index + 1}`,
                factoryCode: '1L8012',
              })),
            },
          },
          textSnippet: '',
        }
      }
      throw new Error(`unexpected B OData path: ${requestPath}`)
    },
  }

  const lookup = await lookupTicketOwnerFields(page, {
    caseNumber: 'GTS88895',
    taskType: 'Review Main Ticket Resolution',
    requestId: '11111111-2222-3333-4444-555555555555',
  })

  assert.equal(purchaseOrdersExtRequests, 1)
  assert.equal(poNumbers.every((poNumber) => purchaseOrdersExtFilter.includes(poNumber)), true)
  assert.deepEqual(
    lookup.poItems.map((item) => [item.poNumber, item.workingNumber]),
    [
      ['4502136323', 'AF27INSPM401'],
      ['4502136324', 'AF27INSPM402'],
      ['4502136325', 'AF27INSPM403'],
    ]
  )
})

test('B stays in the request queue and records a bounded failure instead of opening a detail page', async () => {
  const { buildTicketOwnerRowsFromTaskCenterTasks } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'odata-lookups.mjs')).href
  )
  const visitedPaths = []
  const progressEvents = []
  const page = {
    evaluate: async (_callback, args) => {
      const requestPath = String(args?.path || '')
      visitedPaths.push(requestPath)
      throw new Error(`simulated B request failure: ${requestPath}`)
    },
  }

  const result = await buildTicketOwnerRowsFromTaskCenterTasks(page, [{
    localId: '85adf3b0-8ccd-11f1-a4fe-eeee0a877e45',
    uiLink: "https://task-center/detail/TaskCollection(SAP__Origin='NA',InstanceID='85adf3b0-8ccd-11f1-a4fe-eeee0a877e45')",
    subject: 'GTS88895 - Review Main Ticket Resolution',
    caseNumber: 'GTS88895',
    taskType: 'Review Main Ticket Resolution',
    namedCustomAttributes: {
      'Request Category': 'All other Order Management requests',
    },
  }], {
    maxTicketCount: 1,
    maxTaskLookupCount: 1,
    reportProgress: async (progress) => progressEvents.push(progress),
  })

  assert.equal(result.attemptedTicketCount, 1)
  assert.equal(result.rows.length, 0)
  assert.equal(result.failedTicketCount, 1)
  assert.equal(result.detailTasks.length, 0)
  assert.equal(result.failedTickets[0].caseNumber, 'GTS88895')
  assert.equal(progressEvents.at(-1).completedCount, 1)
  assert.equal(progressEvents.at(-1).activeCount, 0)
  assert.ok(visitedPaths.length > 0)
})

test('ticket owner checkpoints preserve sibling PO rows from the same Case', async () => {
  const { getTicketOwnerResumeBaseline } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'checkpoint.mjs')).href
  )
  const rows = [
    {
      'Case Number': 'GTS87595-6',
      'Task Type': 'Provide Information',
      Request: 'Bulk - Delivery',
      'PO Number': '0902600165',
      'Working Number': 'RC2608OW000',
      Factory: '3LP001',
      Merch: 'Diana',
    },
    {
      'Case Number': 'GTS87595-6',
      'Task Type': 'Provide Information',
      Request: 'Bulk - Delivery',
      'PO Number': '0902600170',
      'Working Number': 'RC2608OW001',
      Factory: '3LP002',
      Merch: 'Kelly',
    },
  ]
  const snapshot = {
    items: rows.map((row) => ({
      status: 'success',
      caseNumber: row['Case Number'],
      taskType: row['Task Type'],
      request: row.Request,
      poNumber: row['PO Number'],
      workingNumber: row['Working Number'],
    })),
    result: { rows },
  }

  const baseline = getTicketOwnerResumeBaseline(snapshot)

  assert.equal(baseline.rows.length, 2)
  assert.deepEqual(
    baseline.rows.map((row) => row['PO Number']),
    ['0902600165', '0902600170']
  )
  assert.equal(new Set(baseline.itemKeys).size, 2)
})

test('ticket owner checkpoint merge keeps final enriched rows over in-run snapshots', async () => {
  const { mergeTicketOwnerCollectionWithCheckpoint } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'checkpoint.mjs')).href
  )
  const staleRow = {
    'Case Number': 'GTS88115-9',
    'Task Type': 'Review Sub-Ticket Resolution',
    Request: 'Bulk - Delivery',
    'PO Number': '0902600047',
    'Working Number': '',
    Factory: '',
    Merch: '',
  }
  const resumedOnlyRow = {
    ...staleRow,
    'PO Number': '0902600048',
    'Working Number': 'RC2620OW005',
    Factory: '1L8006',
    Merch: 'Kelly',
  }
  const enrichedRow = {
    ...staleRow,
    'Working Number': 'RC2620OW005',
    Factory: '1L8006',
    Merch: 'Kelly',
  }
  const toItem = (row) => ({
    status: 'success',
    caseNumber: row['Case Number'],
    taskType: row['Task Type'],
    request: row.Request,
    poNumber: row['PO Number'],
    workingNumber: row['Working Number'],
  })
  const checkpointWriter = {
    snapshot: {
      items: [toItem(staleRow), toItem(resumedOnlyRow)],
      result: { rows: [staleRow, resumedOnlyRow] },
    },
  }
  const collection = {
    rows: [enrichedRow],
    ticketResults: [{ ...toItem(enrichedRow), ok: true }],
    failedTickets: [],
    attemptedTicketCount: 1,
  }

  const merged = mergeTicketOwnerCollectionWithCheckpoint(collection, checkpointWriter)

  assert.equal(merged.rows.length, 2)
  assert.deepEqual(
    merged.rows.map((row) => [row['PO Number'], row['Working Number'], row.Factory, row.Merch]),
    [
      ['0902600047', 'RC2620OW005', '1L8006', 'Kelly'],
      ['0902600048', 'RC2620OW005', '1L8006', 'Kelly'],
    ]
  )
  assert.equal(merged.ticketResults[0].resumedFromCheckpoint, undefined)
  assert.equal(merged.ticketResults[1].resumedFromCheckpoint, true)
  assert.equal(merged.resumedRowCount, 1)
})

test('Factory Price maps page types by Working Number', async () => {
  const {
    buildTicketOwnerExcelLookups,
    enrichTicketOwnerRowWithExcelLookups,
  } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'excel-lookups.mjs')).href
  )
  const factoryPriceRows = [
    ['Factory', 'Working#', 'Merch'],
    ['3LP001', 'RC2704OW016A', 'Merch A'],
  ]
  const xlsx = {
    read: () => ({
      SheetNames: ['Factory Price'],
      Sheets: { 'Factory Price': factoryPriceRows },
    }),
    utils: {
      sheet_to_json: (sheet) => sheet,
    },
  }
  const lookups = buildTicketOwnerExcelLookups(xlsx, {
    factoryPriceFileName: 'Factory Price.xlsx',
    factoryPriceFileBase64: Buffer.from('factory-price-fixture').toString('base64'),
  })

  const matched = enrichTicketOwnerRowWithExcelLookups({
    'Task Type': 'Provide Feedback',
    'PO Number': '0903209383',
    'Working Number': 'rc2704ow016a',
    Factory: 'DIFFERENT-FACTORY',
    Merch: '',
  }, lookups)
  assert.equal(matched.Merch, 'Merch A')
  assert.equal(matched.Factory, 'DIFFERENT-FACTORY')

  const reviewMainMatched = enrichTicketOwnerRowWithExcelLookups({
    'Task Type': 'Review Main Ticket Resolution',
    'PO Number': '4502134279',
    'Working Number': 'RC2704OW016A',
    Factory: '',
    Merch: '',
  }, lookups)
  assert.equal(reviewMainMatched.Factory, '')
  assert.equal(reviewMainMatched.Merch, 'Merch A')

  const factoryOnly = enrichTicketOwnerRowWithExcelLookups({
    'Task Type': 'Provide Feedback',
    'PO Number': '0903209383',
    'Working Number': 'RC9999OW999',
    Factory: '3LP001',
    Merch: '',
  }, lookups)
  assert.equal(factoryOnly.Merch, '')

  const noUpload = buildTicketOwnerExcelLookups(xlsx, {})
  const notEnriched = enrichTicketOwnerRowWithExcelLookups({
    'Task Type': 'Provide Feedback',
    'Working Number': 'RC2704OW016A',
    Merch: '',
  }, noUpload)
  assert.equal(notEnriched.Merch, '')
})

test('C uses exact PO to find Factory and Working Number, then Working Number to find Merch', async () => {
  const {
    applyTicketOwnerExcelLookups,
    buildTicketOwnerExcelLookups,
    enrichTicketOwnerRowWithExcelLookups,
    enrichTicketOwnerRowsWithExcelLookups,
  } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'excel-lookups.mjs')).href
  )
  const releaseRows = [
    ['PO Number', 'Factory', 'Working Number'],
    ['0903209383', '3LP001', 'RC2704OW016A'],
    ['0903209384', '3LP002', 'RC2704OW016B'],
    ['0903209385', '3LP003', 'RC2704OW016C'],
    ['0903209399', '3LP099', 'RC2704OW099B'],
    ['0903209400', '3LP004', ''],
  ]
  const factoryPriceRows = [
    ['Factory', 'Working Number', 'Merch'],
    ['3LP001', 'RC2704OW016A', 'Merch A'],
    ['3LP002', 'RC2704OW016B', 'Merch B'],
    ['3LP003', 'RC2704OW016C', 'Merch C'],
    ['3LP099', 'RC2704OW099A', 'Merch X'],
    ['3LP099', 'RC2704OW099B', 'Merch Y'],
    ['3LP004', 'RC2704OW004A', 'Merch Z'],
  ]
  const xlsx = {
    read: (buffer) => buffer.toString().includes('factory-price')
      ? {
          SheetNames: ['Factory Price'],
          Sheets: { 'Factory Price': factoryPriceRows },
        }
      : {
          SheetNames: ['Release'],
          Sheets: { Release: releaseRows },
        },
    utils: {
      sheet_to_json: (sheet) => sheet,
    },
  }
  const lookups = buildTicketOwnerExcelLookups(xlsx, {
    releaseLookupFileName: 'Release.xlsx',
    releaseLookupFileBase64: Buffer.from('release-fixture').toString('base64'),
    factoryPriceFileName: 'Factory Price.xlsx',
    factoryPriceFileBase64: Buffer.from('factory-price-fixture').toString('base64'),
  })

  const enriched = enrichTicketOwnerRowWithExcelLookups({
    'Task Type': 'Review Sub-Ticket Resolution',
    'PO Number': '0903209383',
    'Working Number': '',
    Factory: '',
  }, lookups)
  assert.equal(enriched.Factory, '3LP001')
  assert.equal(enriched['Working Number'], 'RC2704OW016A')
  assert.equal(enriched.Merch, 'Merch A')

  const applied = applyTicketOwnerExcelLookups({
    task: {
      taskType: 'Review Sub-Ticket Resolution',
      poNumber: '0903209383',
    },
    fields: {
      taskType: 'Review Sub-Ticket Resolution',
      poNumber: '0903209383',
      workingNumber: '',
      factory: '',
      merch: '',
    },
    row: {
      'Task Type': 'Review Sub-Ticket Resolution',
      'PO Number': '0903209383',
    },
    lookups,
  })
  assert.deepEqual(
    [applied.fields.workingNumber, applied.fields.factory, applied.fields.merch],
    ['RC2704OW016A', '3LP001', 'Merch A'],
    'the live per-ticket enrichment path must use the same exact PO and Working Number chain'
  )

  const expandedRows = enrichTicketOwnerRowsWithExcelLookups([
    { 'Case Number': 'GTS87595-6', 'Task Type': 'Review Sub-Ticket Resolution', 'PO Number': '0903209383', 'Working Number': '', Factory: '' },
    { 'Case Number': 'GTS87595-6', 'Task Type': 'Review Sub-Ticket Resolution', 'PO Number': '0903209384', 'Working Number': '', Factory: '' },
    { 'Case Number': 'GTS87595-6', 'Task Type': 'Review Sub-Ticket Resolution', 'PO Number': '0903209385', 'Working Number': '', Factory: '' },
  ], lookups)
  assert.deepEqual(
    expandedRows.map((row) => [row['Working Number'], row.Factory, row.Merch]),
    [
      ['RC2704OW016A', '3LP001', 'Merch A'],
      ['RC2704OW016B', '3LP002', 'Merch B'],
      ['RC2704OW016C', '3LP003', 'Merch C'],
    ]
  )

  const sharedFactory = enrichTicketOwnerRowWithExcelLookups({
    'Task Type': 'Review Sub-Ticket Resolution',
    'PO Number': '0903209399',
    'Working Number': '',
    Factory: '',
    Merch: '',
  }, lookups)
  assert.deepEqual(
    [sharedFactory['Working Number'], sharedFactory.Factory, sharedFactory.Merch],
    ['RC2704OW099B', '3LP099', 'Merch Y'],
    'C must use the Working Number on the exact PO row even when the Factory contains multiple styles'
  )
  assert.ok(
    lookups.summary.warnings.some((warning) => warning.includes('Factory 3LP099 maps to multiple')),
    'the lookup summary may still report the ambiguous Factory, but exact Working Number matching remains safe'
  )

  const missingReleaseWorking = enrichTicketOwnerRowWithExcelLookups({
    'Task Type': 'Review Sub-Ticket Resolution',
    'PO Number': '0903209400',
    'Working Number': '',
    Factory: '',
    Merch: '',
  }, lookups)
  assert.deepEqual(
    [missingReleaseWorking['Working Number'], missingReleaseWorking.Factory, missingReleaseWorking.Merch],
    ['', '3LP004', ''],
    'C must not infer Working Number or Merch from Factory when the PO row has no Working Number'
  )

  const releaseOnly = buildTicketOwnerExcelLookups(xlsx, {
    releaseLookupFileName: 'Release.xlsx',
    releaseLookupFileBase64: Buffer.from('release-fixture').toString('base64'),
  })
  const partiallyEnriched = enrichTicketOwnerRowWithExcelLookups({
    'Task Type': 'Review Sub-Ticket Resolution',
    'PO Number': '0903209383',
    'Working Number': '',
    Factory: '',
    Merch: '',
  }, releaseOnly)
  assert.deepEqual(
    [partiallyEnriched['Working Number'], partiallyEnriched.Factory, partiallyEnriched.Merch],
    ['RC2704OW016A', '3LP001', ''],
    'without Factory Price, exact PO still supplements Factory and Working Number'
  )

  const noUploads = buildTicketOwnerExcelLookups(xlsx, {})
  const untouched = enrichTicketOwnerRowWithExcelLookups({
    'Task Type': 'Review Sub-Ticket Resolution',
    'PO Number': '0903209383',
    'Working Number': '',
    Factory: '',
    Merch: '',
  }, noUploads)
  assert.deepEqual(
    [untouched['Working Number'], untouched.Factory, untouched.Merch],
    ['', '', ''],
    'both optional workbooks may be omitted'
  )
})

test('ticket owner merges A C D into one result set and reports D detail progress safely', async () => {
  const {
    mergeTicketOwnerRows,
    reportTicketOwnerDetailPageProgress,
  } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'task-center-page.mjs')).href
  )
  const aRow = {
    'Case Number': '10713846',
    'Task Type': 'Provide Feedback',
    'PO Number': '0903209383',
    'Working Number': 'RC2704OW016A',
  }
  const cRow = {
    'Case Number': 'GTS86784-8',
    'Task Type': 'Review Sub-Ticket Resolution',
    'PO Number': '0902600438',
    'Working Number': 'RC2620OW004',
  }
  const dRow = {
    'Case Number': 'GTS86696-3',
    'Task Type': 'Handle Request',
    'Request': 'Case Number: GTS86696-3',
    'PO Number': 'Bulk - PO Adjustments',
    'Working Number': '',
  }

  const rows = mergeTicketOwnerRows([aRow, cRow], [dRow, { ...dRow }])
  assert.deepEqual(rows.map((row) => row['Task Type']), [
    'Provide Feedback',
    'Review Sub-Ticket Resolution',
    'Handle Request',
  ])

  let reportedProgress
  await reportTicketOwnerDetailPageProgress(null, {
    reportProgress: (progress) => { reportedProgress = progress },
  }, {
    totalCount: 24,
    completedCount: 2,
    successCount: 2,
    attemptedCount: 3,
    overallTotalCount: 39,
    overallCompletedOffset: 15,
    active: new Map([['d', 'GTS86696-3']]),
  }, '正在采集 A/B/C/D/F/G/H 字段', 4)

  assert.equal(reportedProgress.phase, 'detail-pages')
  assert.equal(reportedProgress.message, '正在采集 A/B/C/D/F/G/H 字段')
  assert.equal(reportedProgress.totalCount, 24)
  assert.equal(reportedProgress.completedCount, 2)
  assert.equal(reportedProgress.overallTotalCount, 39)
  assert.equal(reportedProgress.overallCompletedCount, 17)
  assert.deepEqual(reportedProgress.currentTickets, ['GTS86696-3'])
})

test('Handle Request reads the supplied SAPUI5 page positions', async () => {
  const { extractTicketFieldsFromBusinessFrame } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'task-center-page.mjs')).href
  )
  const elements = new Map([
    ['__title0-inner', fakeTextElement('Handle Request')],
    ['__xmlview3--header-innerTitle', fakeTextElement('Case Number: GTS86696-4')],
    ['__xmlview3--smartfield.requestArea-text', fakeTextElement('Bulk - PO Adjustments')],
    ['__field0-__clone41-text', fakeTextElement('0903206315')],
  ])
  const target = {
    evaluate: async (callback) => {
      const previousDocument = global.document
      const previousWindow = global.window
      global.document = {
        getElementById: (id) => elements.get(id) || null,
        querySelector: () => null,
        querySelectorAll: () => [],
      }
      global.window = {}
      try {
        return callback()
      } finally {
        if (previousDocument === undefined) delete global.document
        else global.document = previousDocument
        if (previousWindow === undefined) delete global.window
        else global.window = previousWindow
      }
    },
  }

  const detail = await extractTicketFieldsFromBusinessFrame(target, { taskType: 'Handle Request' })

  assert.equal(detail.kind, 'handle-request-object-page')
  assert.equal(detail.fields.taskType, 'Handle Request')
  assert.equal(detail.fields.request, 'Bulk - PO Adjustments')
  assert.equal(detail.fields.caseNumber, 'GTS86696-4')
  assert.equal(detail.fields.poNumber, '0903206315')
})

test('Review Sub-Ticket Resolution reads Task Type, Request Area, Case and PO from the supplied SAPUI5 positions', async () => {
  const { extractTicketFieldsFromBusinessFrame } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'task-center-page.mjs')).href
  )
  const elements = new Map([
    ['__title0-inner', fakeTextElement('Review Sub-Ticket Resolution')],
    ['__xmlview3--header-innerTitle', fakeTextElement('Case Number: GTS82967-1')],
    ['__xmlview3--smartfield.requestArea-text', fakeTextElement('Bulk - PO Adjustments')],
    ['__xmlview3--smartfield.RequestCategory_ID-text', fakeTextElement('Wrong Request Category')],
    ['__field0-__clone41-text', fakeTextElement('0903020728')],
  ])
  const poElements = [
    fakeTextElement('0903020728'),
    fakeTextElement('0903020729'),
  ]
  const target = {
    evaluate: async (callback) => {
      const previousDocument = global.document
      const previousWindow = global.window
      global.document = {
        getElementById: (id) => elements.get(id) || null,
        querySelector: () => null,
        querySelectorAll: (selector) => String(selector).includes('.sapUiTableCellInner')
          ? poElements
          : [],
      }
      global.window = {}
      try {
        return callback()
      } finally {
        if (previousDocument === undefined) delete global.document
        else global.document = previousDocument
        if (previousWindow === undefined) delete global.window
        else global.window = previousWindow
      }
    },
  }

  const detail = await extractTicketFieldsFromBusinessFrame(target, {
    taskType: 'Review Sub-Ticket Resolution',
  })

  assert.equal(detail.kind, 'review-sub-ticket-request-area')
  assert.equal(detail.fields.taskType, 'Review Sub-Ticket Resolution')
  assert.equal(detail.fields.request, 'Bulk - PO Adjustments')
  assert.equal(detail.fields.caseNumber, 'GTS82967-1')
  assert.equal(detail.fields.poNumber, '0903020728')
  assert.deepEqual(
    detail.fields.poItems.map((item) => item.poNumber),
    ['0903020728', '0903020729']
  )
  assert.equal(detail.fields.workingNumber, '')
  assert.equal(detail.fields.factoryCode, '')
})

test('Provide Information reads the supplied SAPUI5 page positions without object-page routing', async () => {
  const { extractTicketFieldsFromBusinessFrame } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'task-center-page.mjs')).href
  )
  const elements = new Map([
    ['__title0-inner', fakeTextElement('Provide Information')],
    ['__xmlview3--header-innerTitle', fakeTextElement('Case Number: GTS87595-6')],
    ['__xmlview3--smartfield.requestArea-text', fakeTextElement('Bulk - Delivery')],
    ['__field0-__clone41-text', fakeTextElement('0902600165')],
  ])
  const poElements = [
    fakeTextElement('0902600165'),
    fakeTextElement('0902600170'),
    fakeTextElement('0902600171'),
    fakeTextElement('0902600180'),
    fakeTextElement('0902600183'),
  ]
  const target = {
    evaluate: async (callback) => {
      const previousDocument = global.document
      const previousWindow = global.window
      global.document = {
        getElementById: (id) => elements.get(id) || null,
        querySelector: () => null,
        querySelectorAll: (selector) => String(selector).includes('.sapUiTableCellInner')
          ? poElements
          : [],
      }
      global.window = {}
      try {
        return callback()
      } finally {
        if (previousDocument === undefined) delete global.document
        else global.document = previousDocument
        if (previousWindow === undefined) delete global.window
        else global.window = previousWindow
      }
    },
  }

  const detail = await extractTicketFieldsFromBusinessFrame(target, { taskType: 'Provide Information' })

  assert.equal(detail.kind, 'provide-information-object-page')
  assert.equal(detail.fields.taskType, 'Provide Information')
  assert.equal(detail.fields.request, 'Bulk - Delivery')
  assert.equal(detail.fields.caseNumber, 'GTS87595-6')
  assert.equal(detail.fields.poNumber, '0902600165')
  assert.deepEqual(
    detail.fields.poItems.map((item) => item.poNumber),
    ['0902600165', '0902600170', '0902600171', '0902600180', '0902600183']
  )
  assert.equal(detail.fields.workingNumber, '')
  assert.equal(detail.fields.factoryCode, '')
})

test('Provide Feedback Early/Hold Shipment reads the five appended columns from their semantic UI5 positions', async () => {
  const { extractTicketFieldsFromBusinessFrame } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'task-center-page.mjs')).href
  )
  const { resolveTicketOwnerRows } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'ticket-fields.mjs')).href
  )
  const makeElement = (text, options = {}) => ({
    innerText: text,
    textContent: text,
    ...options,
  })
  const makeHeader = (id, text, ariaColumnIndex) => makeElement(text, {
    id,
    getAttribute: (name) => {
      if (name === 'aria-colindex') return String(ariaColumnIndex)
      if (name === 'data-sap-ui-column') return id
      if (name === 'title') return text
      return null
    },
  })
  const poCell = makeElement('0903206308')
  const originalMotCell = makeElement('Ocean')
  const poddCell = makeElement('30-10-2026')
  const requestReasonCell = makeElement('Customer requested earlier delivery')
  const requestedUpdateCells = [
    makeElement(''),
    poCell,
    makeElement(''),
    makeElement(''),
    makeElement(''),
    makeElement(''),
    originalMotCell,
    poddCell,
    requestReasonCell,
  ]
  const requestedUpdateRow = makeElement(
    '0903206308 Ocean 30-10-2026 Customer requested earlier delivery',
    {
      querySelectorAll: () => requestedUpdateCells,
      querySelector: (selector) => {
        const value = String(selector)
        if (value.includes('purchaseOrderNumber')) return poCell
        if (value.includes('modeOfTransportExternal_name')) return originalMotCell
        if (value.includes('purchaseOrderDeliveryDate')) return poddCell
        if (value.includes('RequestReasonLabel')) return requestReasonCell
        return null
      },
    }
  )
  const requestedUpdateTable = makeElement('', {
    id: '__component0---ObjectPage--requestedUpdateTable',
    querySelectorAll: (selector) => {
      const value = String(selector)
      if (value.includes('columnheader') || value.includes('thead th')) {
        return [
          makeHeader('__component0---ObjectPage--requestedUpdateTable-modeOfTransportExternal_name', 'Original MOT', 7),
          makeHeader('__component0---ObjectPage--requestedUpdateTable-purchaseOrderDeliveryDate', 'PODD', 8),
          makeHeader('__component0---ObjectPage--requestedUpdateTable-RequestReasonLabel', 'Request Reason', 9),
        ]
      }
      if (value.includes('tbody tr') || value.includes("tr[role='row']")) return [requestedUpdateRow]
      return []
    },
  })
  const outcomeLabel = makeElement('Requested PODD', {
    id: '__component0---ObjectPage--columnListItemName-__component0---ObjectPage--outcomeTable-0',
  })
  const outcomeValueId = '__component0---ObjectPage--columnListItemValue-__component0---ObjectPage--outcomeTable-0'
  const comments = [
    makeElement('Hello, please improve PODD. Thanks.'),
    makeElement('Customer confirmed the requested date.'),
  ]
  const poElement = makeElement('0903206308')
  const objectPage = makeElement(
    'Provide Feedback Early/Hold Shipment 10696568 0903206308 RC2703OW005 1L8012',
    {
      id: '__component0---ObjectPage',
      querySelector: (selector) => String(selector).includes('--requestedUpdateTable')
        ? requestedUpdateTable
        : null,
      querySelectorAll: (selector) => {
        const value = String(selector)
        if (value.includes('purchaseOrderNumberSmartField')) return [poElement]
        if (value.includes('columnListItemName-') && value.includes('outcomeTable')) return [outcomeLabel]
        if (value.includes('listComments') || value.includes('sapMFeedListItemTextString')) return comments
        return []
      },
    }
  )
  const elements = new Map([
    ['__title0-inner', makeElement('Provide Feedback')],
    ['__component0---ObjectPage', objectPage],
    ['__component0---ObjectPage--titleExpandedHeading-inner', makeElement('Early/Hold Shipment')],
    ['__component0---ObjectPage--btpTicketNumberSmartField-text', makeElement('10696568')],
    ['__component0---ObjectPage--purchaseOrderNumberSmartField-text', poElement],
    ['__component0---ObjectPage--workingNumberSmartField-text', makeElement('RC2703OW005')],
    ['__component0---ObjectPage--factoryCodeSmartField-text', makeElement('1L8012')],
    [outcomeValueId, makeElement('15-10-2026')],
  ])
  const fakeDocument = {
    body: objectPage,
    getElementById: (id) => elements.get(id) || null,
    querySelector: (selector) => {
      const value = String(selector)
      if (value === "[id$='---ObjectPage']") return objectPage
      const suffix = value.match(/^\[id\$="(.+)"\]$/)?.[1]
      if (suffix) {
        return [...elements.entries()].find(([id]) => id.endsWith(suffix))?.[1] || null
      }
      if (value.includes('--requestedUpdateTable')) return requestedUpdateTable
      return null
    },
    querySelectorAll: () => [],
  }
  const target = {
    evaluate: async (callback, payload) => {
      const previousDocument = global.document
      const previousWindow = global.window
      global.document = fakeDocument
      global.window = {}
      try {
        return await callback(payload)
      } finally {
        if (previousDocument === undefined) delete global.document
        else global.document = previousDocument
        if (previousWindow === undefined) delete global.window
        else global.window = previousWindow
      }
    },
  }

  const detail = await extractTicketFieldsFromBusinessFrame(target, {
    taskType: 'Provide Feedback',
    request: 'Early/Hold Shipment',
  })
  const [row] = resolveTicketOwnerRows({}, detail.fields)

  assert.equal(detail.kind, 'provide-feedback-object-page')
  assert.equal(detail.fields.request, 'Early/Hold Shipment')
  assert.deepEqual(
    [
      row['Case Number'],
      row['PO Number'],
      row['Working Number'],
      row.Factory,
      row['Original MOT'],
      row.PODD,
      row['Request Reason'],
      row['Requested PODD'],
      row['Customer Comments'],
    ],
    [
      '10696568',
      '0903206308',
      'RC2703OW005',
      '1L8012',
      'Ocean',
      '30-10-2026',
      'Customer requested earlier delivery',
      '15-10-2026',
      'Hello, please improve PODD. Thanks. | Customer confirmed the requested date.',
    ]
  )
})

test('Provide Feedback extension fields stay paired per PO and remain blank outside their request branch', async () => {
  const { resolveTicketOwnerRow, resolveTicketOwnerRows } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'ticket-fields.mjs')).href
  )
  const rows = resolveTicketOwnerRows({}, {
    caseNumber: '10734535',
    taskType: 'Provide Feedback',
    request: 'Early/Hold Shipment',
    requestedPodd: '15-10-2026',
    customerComments: 'Customer comment',
    poItems: [
      {
        poNumber: '0903208097',
        workingNumber: 'RC2704OW015A',
        originalMot: 'Ocean',
        podd: '30-10-2026',
        requestReason: 'Reason A',
      },
      {
        poNumber: '0903208226',
        workingNumber: 'RC2704OW019A',
        originalMot: 'Air',
        podd: '01-11-2026',
        requestReason: 'Reason B',
      },
    ],
  })
  assert.deepEqual(rows.map((row) => [
    row['PO Number'],
    row['Original MOT'],
    row.PODD,
    row['Request Reason'],
    row['Requested PODD'],
    row['Customer Comments'],
  ]), [
    ['0903208097', 'Ocean', '30-10-2026', 'Reason A', '15-10-2026', 'Customer comment'],
    ['0903208226', 'Air', '01-11-2026', 'Reason B', '15-10-2026', 'Customer comment'],
  ])

  const transport = resolveTicketOwnerRow({}, {
    caseNumber: '10734536',
    taskType: 'Provide Feedback',
    request: 'Transport Mode Change',
    poNumber: '0903208077',
    originalMot: 'Ocean',
    crd: '31-07-2026',
    podd: '23-08-2026',
    requestReason: '',
    requestedMot: 'Air Prepaid',
    requestedPodd: 'must not leak from Early/Hold',
    customerComments: 'PSI request',
  })
  assert.deepEqual([
    transport['Original MOT'],
    transport.CRD,
    transport.PODD,
    transport['Request Reason'],
    transport['Requested MOT'],
    transport['Requested PODD'],
    transport['Customer Comments'],
  ], ['Ocean', '31-07-2026', '23-08-2026', '', 'Air Prepaid', '', 'PSI request'])

  const unrelated = resolveTicketOwnerRow({}, {
    caseNumber: '10734537',
    taskType: 'Provide Feedback',
    request: 'PO Quantity Change',
    poNumber: '0903208078',
    originalMot: 'must not leak',
    crd: 'must not leak',
    podd: 'must not leak',
    requestReason: 'must not leak',
    requestedMot: 'must not leak',
    requestedPodd: 'must not leak',
    customerComments: 'must not leak',
  })
  assert.deepEqual([
    unrelated['Original MOT'],
    unrelated.CRD,
    unrelated.PODD,
    unrelated['Request Reason'],
    unrelated['Requested MOT'],
    unrelated['Requested PODD'],
    unrelated['Customer Comments'],
  ], ['', '', '', '', '', '', ''])
})

test('Review Main Ticket Resolution pairs every semantic PO cell with its row Working Number', async () => {
  const { extractTicketFieldsFromBusinessFrame } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'task-center-page.mjs')).href
  )
  const { resolveTicketOwnerRows } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'ticket-fields.mjs')).href
  )
  const makeRow = (poNumber, workingNumber) => {
    const poCell = fakeTextElement(poNumber)
    const workingCell = fakeTextElement(workingNumber)
    return {
      innerText: `${poNumber} ${workingNumber}`,
      textContent: `${poNumber} ${workingNumber}`,
      querySelector: (selector) => {
        const value = String(selector)
        if (value.includes('POContractNumber')) return poCell
        if (value.includes('workingNumber')) return workingCell
        return null
      },
      querySelectorAll: () => [poCell, workingCell],
    }
  }
  const reviewRows = [
    makeRow('4502136323', 'AF27INSPM401'),
    makeRow('4502136324', 'AF27INSPM402'),
    makeRow('4502136325', 'AF27INSPM403'),
  ]
  const poDetails = {
    innerText: reviewRows.map((row) => row.innerText).join(' '),
    textContent: reviewRows.map((row) => row.textContent).join(' '),
    querySelectorAll: (selector) => String(selector).startsWith('th') ? [] : reviewRows,
  }
  const root = fakeTextElement(
    'Review Main Ticket Resolution Case Number: GTS88895 All other Order Management requests'
  )
  const elements = new Map([
    ['__title0-inner', fakeTextElement('Review Main Ticket Resolution')],
    ['__xmlview3--smartfield.RequestCategory_ID-text', fakeTextElement('All other Order Management requests')],
    ['__xmlview3--header-innerTitle', fakeTextElement('Case Number: GTS88895')],
  ])
  const target = {
    evaluate: async (callback) => {
      const previousDocument = global.document
      const previousWindow = global.window
      global.document = {
        body: root,
        getElementById: (id) => elements.get(id) || null,
        querySelector: (selector) => {
          const value = String(selector)
          if (value.includes("[id*='smartTable.PODetails']")) return poDetails
          if (value.startsWith('#__component1---App')) return root
          return null
        },
        querySelectorAll: () => [],
      }
      global.window = {}
      try {
        return callback()
      } finally {
        if (previousDocument === undefined) delete global.document
        else global.document = previousDocument
        if (previousWindow === undefined) delete global.window
        else global.window = previousWindow
      }
    },
  }

  const detail = await extractTicketFieldsFromBusinessFrame(target, {
    taskType: 'Review Main Ticket Resolution',
  })
  const rows = resolveTicketOwnerRows({}, detail.fields)

  assert.equal(detail.kind, 'review-main-ticket-po-details')
  assert.equal(detail.fields.taskType, 'Review Main Ticket Resolution')
  assert.equal(detail.fields.request, 'All other Order Management requests')
  assert.equal(detail.fields.caseNumber, 'GTS88895')
  assert.deepEqual(
    detail.fields.poItems.map((item) => [item.poNumber, item.workingNumber, item.factoryCode]),
    [
      ['4502136323', 'AF27INSPM401', ''],
      ['4502136324', 'AF27INSPM402', ''],
      ['4502136325', 'AF27INSPM403', ''],
    ]
  )
  assert.deepEqual(
    rows.map((row) => [row['PO Number'], row['Working Number'], row.Factory]),
    [
      ['4502136323', 'AF27INSPM401', ''],
      ['4502136324', 'AF27INSPM402', ''],
      ['4502136325', 'AF27INSPM403', ''],
    ]
  )
})

test('Review Main Ticket Resolution reads all 92 PO and Working Number pairs from rendered UI5 rows', async () => {
  const { collectReviewMainPoDetailsFromUi5Table } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'task-center-page.mjs')).href
  )
  const firstVisibleRows = [
    ['4502134279', 'AF27INSPM401'],
    ['4502136295', 'AF27INSPM401'],
    ['4502136323', 'AF27INSPM401'],
    ['4502136392', 'AF27INSPM471'],
    ['4502136409', 'AF27INSPM471'],
    ['4502136426', 'AF27INSPM471'],
    ['4502136442', 'AF27INSPM411'],
    ['4502136458', 'AF27INSPM411'],
    ['4502136470', 'AF27INSPW070'],
    ['4502136477', 'AF27INSPM411'],
  ]
  const sourceRows = Array.from({ length: 92 }, (_, index) => ({
    POContractNumber: firstVisibleRows[index]?.[0] || String(4502200000 + index),
    POsWithItemAttributes_workingNumber:
      firstVisibleRows[index]?.[1] || `AF27INSPM${String(500 + index).padStart(3, '0')}`,
  }))
  const bindingRows = sourceRows.map((row) => ({
    ...row,
    POsWithItemAttributes_workingNumber: 'WRONG-BINDING-WORKING',
  }))
  class FakeElement {
    constructor(options = {}) {
      Object.assign(this, options)
      this.isConnected = true
    }
    getBoundingClientRect() {
      return { width: 1200, height: 600 }
    }
    getClientRects() {
      return [{}]
    }
    querySelector() {
      return null
    }
    querySelectorAll() {
      return []
    }
  }
  let firstVisibleRow = 0
  const makeRenderedRow = (row) => {
    const poCell = new FakeElement({ textContent: row.POContractNumber })
    const workingCell = new FakeElement({ textContent: row.POsWithItemAttributes_workingNumber })
    return new FakeElement({
      textContent: `${row.POContractNumber} ${row.POsWithItemAttributes_workingNumber}`,
      querySelector: (selector) => {
        const value = String(selector)
        if (/POContractNumber|aria-colindex='2'/.test(value)) return poCell
        if (/workingNumber/.test(value)) return workingCell
        return null
      },
    })
  }
  const tableNode = new FakeElement({
    id: '__xmlview3--table',
    textContent: 'PO / Contract No# Working No#',
    querySelectorAll: (selector) => String(selector).includes("tr[role='row']")
      ? sourceRows.slice(firstVisibleRow, firstVisibleRow + 10).map(makeRenderedRow)
      : [],
  })
  const binding = {
    getLength: () => sourceRows.length,
    isLengthFinal: () => true,
    getContexts: (_start, length) => bindingRows.slice(0, length).map((row) => ({
      getObject: () => row,
    })),
  }
  const table = {
    getBinding: () => binding,
    getVisibleRowCount: () => 10,
    setFirstVisibleRow: (value) => {
      firstVisibleRow = value
    },
  }
  const target = {
    evaluate: async (callback, payload) => {
      const previous = {
        document: global.document,
        Element: global.Element,
        getComputedStyle: global.getComputedStyle,
        requestAnimationFrame: global.requestAnimationFrame,
        sap: global.sap,
      }
      global.Element = FakeElement
      global.getComputedStyle = () => ({ display: 'block', visibility: 'visible' })
      global.requestAnimationFrame = (handler) => setTimeout(handler, 0)
      global.document = {
        body: { textContent: 'Review Main Ticket Resolution PO Details (92)' },
        querySelectorAll: () => [tableNode],
      }
      global.sap = {
        ui: {
          getCore: () => ({
            byId: (id) => id === tableNode.id ? table : null,
            applyChanges: () => {},
          }),
        },
      }
      try {
        return await callback(payload)
      } finally {
        for (const [key, value] of Object.entries(previous)) {
          if (value === undefined) delete global[key]
          else global[key] = value
        }
      }
    },
  }

  const result = await collectReviewMainPoDetailsFromUi5Table(target, { timeoutMs: 10000 })

  assert.equal(result.supported, true)
  assert.equal(result.complete, true)
  assert.equal(result.totalRowCount, 92)
  assert.equal(result.poItems.length, 92)
  assert.equal(result.bindingPoCount, 92)
  assert.equal(result.missingWorkingNumberCount, 0)
  assert.ok(result.scanCount > 1)
  assert.equal(firstVisibleRow, 0)
  assert.deepEqual(
    result.poItems.slice(0, firstVisibleRows.length).map((item) => [item.poNumber, item.workingNumber]),
    firstVisibleRows
  )
})

test('ticket details use the exact Task Center row action instead of a deep-link detail page', async () => {
  const { resolveTicketOwnerDetailEntryStrategy } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'task-center-page.mjs')).href
  )

  assert.deepEqual(
    resolveTicketOwnerDetailEntryStrategy({
      caseNumber: 'GTS88895',
      taskType: 'Review Main Ticket Resolution',
      localId: '85adf3b0-8ccd-11f1-a4fe-eeee0a877e45',
      uiLink: "https://task-center/detail/TaskCollection(SAP__Origin='NA',InstanceID='85adf3b0-8ccd-11f1-a4fe-eeee0a877e45')",
    }),
    {
      reviewMainReadOnly: true,
      earlyHoldShipmentReadOnly: false,
      openViaUiLink: false,
      source: 'task-center-case-row-action-menu',
    }
  )
  assert.deepEqual(
    resolveTicketOwnerDetailEntryStrategy({
      caseNumber: 'GTS89042',
      taskType: 'Review Main Ticket Resolution',
    }),
    {
      reviewMainReadOnly: true,
      earlyHoldShipmentReadOnly: false,
      openViaUiLink: false,
      source: 'task-center-case-row-action-menu',
    }
  )
  assert.deepEqual(
    resolveTicketOwnerDetailEntryStrategy({
      caseNumber: '10737234',
      taskType: 'Provide Feedback',
      request: 'Early/Hold Shipment',
      uiLink: 'https://task-center/detail/10737234',
    }),
    {
      reviewMainReadOnly: false,
      earlyHoldShipmentReadOnly: true,
      openViaUiLink: false,
      source: 'task-center-case-row-action-menu',
    }
  )
  assert.deepEqual(
    resolveTicketOwnerDetailEntryStrategy({
      caseNumber: '10737234',
      taskType: 'Provide Feedback',
      request: 'Transport Mode Change',
      uiLink: 'https://task-center/detail/10737234',
    }),
    {
      reviewMainReadOnly: false,
      earlyHoldShipmentReadOnly: false,
      openViaUiLink: false,
      source: 'task-center-case-row-action-menu',
    }
  )
})

test('ticket owner browser status cards stay in the upper-right corner', () => {
  const progressSource = fs.readFileSync(
    path.join(ticketOwnerRoot, 'progress-overlay.mjs'),
    'utf8'
  )
  const serverSource = fs.readFileSync(path.join(appRoot, 'server.mjs'), 'utf8')

  assert.match(progressSource, /"position:fixed",\s*\n\s*"right:18px",\s*\n\s*"top:18px"/)
  assert.doesNotMatch(progressSource, /"left:18px"/)
  assert.match(progressSource, /待详情补采或记录失败/)
  assert.doesNotMatch(progressSource, /最终未获取/)
  assert.match(serverSource, /"position:fixed",\s*\n\s*"right:18px",\s*\n\s*"top:18px"/)
  assert.doesNotMatch(serverSource, /"left:18px"/)
})

test('Task Center action routing cannot click the PO Details Excel export split button', async () => {
  const { buildTaskCenterCaseActionSelectors } = await import(
    pathToFileURL(path.join(appRoot, 'modules', 'sap-btp-login', 'task-center-case-action.mjs')).href
  )
  const { TICKET_OWNER_TASK_CENTER_ACTION_MENU_SELECTORS } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'task-center-page.mjs')).href
  )
  const selectors = [
    ...buildTaskCenterCaseActionSelectors(
      'application-taskcenter-display-component---inboxTable-tableItem-__clone41',
      'menu'
    ),
    ...TICKET_OWNER_TASK_CENTER_ACTION_MENU_SELECTORS,
  ]
  const excelExportArrowId =
    '__xmlview3--smartTable.PODetails-btnExcelExport-internalSplitBtn-arrowButton-img'

  assert.ok(selectors.length > 0)
  assert.equal(selectors.every((selector) => selector.includes('responseOptionsButtonMenu')), true)
  assert.equal(selectors.some((selector) => selector.includes('btnExcelExport')), false)
  assert.equal(excelExportArrowId.includes('responseOptionsButtonMenu'), false)

  const taskCenterSource = fs.readFileSync(
    path.join(ticketOwnerRoot, 'task-center-page.mjs'),
    'utf8'
  )
  assert.doesNotMatch(taskCenterSource, /button\[title='Open Menu'\]/)
  assert.doesNotMatch(taskCenterSource, /button\[aria-label='Open Menu'\]\[aria-haspopup='menu'\]/)
})

test('Task Type field policy blocks hidden OData values and allows Merch workbook enrichment for A B C F G', async () => {
  const {
    applyTicketOwnerExcelLookups,
    enrichTicketOwnerRowWithExcelLookups,
  } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'excel-lookups.mjs')).href
  )
  const { resolveTicketOwnerRow } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'ticket-fields.mjs')).href
  )
  const lookups = {
    hasReleaseLookup: true,
    hasFactoryPriceLookup: true,
    releaseLookup: {
      byPo: new Map([[
        '0903209383',
        { factory: 'LOOKUP_FACTORY', workingNumber: 'RCLOOKUP001' },
      ]]),
    },
    factoryPriceLookup: {
      byFactory: new Map([
        ['LOOKUP_FACTORY', { workingNumber: 'RCLOOKUP001', merch: 'LOOKUP MERCH' }],
      ]),
      byWorking: new Map([
        ['RCPAGE001', { merch: 'PAGE MERCH' }],
        ['RCLOOKUP001', { merch: 'LOOKUP MERCH' }],
      ]),
    },
  }
  const rawRow = (taskType) => ({
    'Case Number': 'GTS90001',
    'Task Type': taskType,
    Request: 'Bulk - Delivery',
    'PO Number': '0903209383',
    'Working Number': 'RCPAGE001',
    Factory: 'PAGE_FACTORY',
    Merch: 'HIDDEN_MERCH',
  })

  const expected = new Map([
    ['Provide Feedback', ['RCPAGE001', 'PAGE_FACTORY', 'PAGE MERCH']],
    ['Review Main Ticket Resolution', ['RCPAGE001', '', 'PAGE MERCH']],
    ['Review Sub-Ticket Resolution', ['RCLOOKUP001', 'LOOKUP_FACTORY', 'LOOKUP MERCH']],
    ['Handle Request', ['', '', '']],
    ['Proceed with Request', ['RCPAGE001', 'PAGE_FACTORY', 'PAGE MERCH']],
    ['Update System and Proceed with Request', ['RCPAGE001', 'PAGE_FACTORY', 'PAGE MERCH']],
    ['Provide Information', ['', '', '']],
  ])

  for (const [taskType, fields] of expected) {
    const row = enrichTicketOwnerRowWithExcelLookups(rawRow(taskType), lookups)
    assert.deepEqual(
      [row['Working Number'], row.Factory, row.Merch],
      fields,
      `${taskType} exported fields must follow its page/supplement policy`
    )
  }

  const cTaskWithHiddenOData = {
    taskType: 'Review Sub-Ticket Resolution',
    poNumber: '0903209383',
    workingNumber: 'HIDDEN_TASK_WORKING',
    factoryCode: 'HIDDEN_TASK_FACTORY',
    merch: 'HIDDEN_TASK_MERCH',
  }
  const emptyLookups = {
    hasReleaseLookup: false,
    hasFactoryPriceLookup: false,
    releaseLookup: { byPo: new Map() },
    factoryPriceLookup: { byFactory: new Map(), byWorking: new Map() },
  }
  const sanitized = applyTicketOwnerExcelLookups({
    task: cTaskWithHiddenOData,
    fields: {
      taskType: cTaskWithHiddenOData.taskType,
      poNumber: cTaskWithHiddenOData.poNumber,
      workingNumber: 'HIDDEN_DETAIL_WORKING',
      factoryCode: 'HIDDEN_DETAIL_FACTORY',
      merch: 'HIDDEN_DETAIL_MERCH',
    },
    row: rawRow(cTaskWithHiddenOData.taskType),
    lookups: emptyLookups,
  })
  const resolved = resolveTicketOwnerRow(cTaskWithHiddenOData, sanitized.fields, {
    allowSupplementalFields: true,
  })
  assert.deepEqual(
    [resolved['Working Number'], resolved.Factory, resolved.Merch],
    ['', '', ''],
    'C must stay blank when the request contains hidden values but no workbook was uploaded'
  )
})

test('Review Main Ticket Resolution table pairs replace stale preliminary Working Number values', async () => {
  const { applyReviewMainTableFields } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'task-center-page.mjs')).href
  )
  const fields = applyReviewMainTableFields({
    caseNumber: 'GTS88895',
    request: 'All other Order Management requests',
    poItems: [
      { poNumber: '4502136392', workingNumber: 'AF27INSPM401' },
      { poNumber: '4502136442', workingNumber: 'AF27INSPM401' },
    ],
  }, {
    complete: true,
    poItems: [
      { poNumber: '4502136392', workingNumber: 'AF27INSPM471' },
      { poNumber: '4502136442', workingNumber: 'AF27INSPM411' },
    ],
  })

  assert.equal(fields.caseNumber, 'GTS88895')
  assert.equal(fields.request, 'All other Order Management requests')
  assert.deepEqual(
    fields.poItems.map((item) => [item.poNumber, item.workingNumber]),
    [
      ['4502136392', 'AF27INSPM471'],
      ['4502136442', 'AF27INSPM411'],
    ]
  )
})

test('review ticket detail pages scan every PO table row', async () => {
  const { extractTicketFieldsFromBusinessFrame } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'task-center-page.mjs')).href
  )
  const makeRow = (poNumber, workingNumber, factory) => ({
    innerText: `${poNumber} ${workingNumber} ${factory}`,
    textContent: `${poNumber} ${workingNumber} ${factory}`,
    querySelectorAll: () => [
      fakeTextElement(poNumber),
      fakeTextElement(workingNumber),
      fakeTextElement(factory),
    ],
  })
  const poDetails = {
    innerText: 'PO / Contract No# Working Number Factory',
    textContent: 'PO / Contract No# Working Number Factory',
    querySelectorAll: (selector) => String(selector).startsWith('th')
      ? [
          fakeTextElement('PO / Contract No#'),
          fakeTextElement('Working Number'),
          fakeTextElement('Factory'),
        ]
      : [
          makeRow('0902600165', 'RC2608OW000', '3LP001'),
          makeRow('0902600170', 'RC2608OW001', '3LP002'),
          makeRow('0902600171', 'RC2608OW002', '3LP003'),
        ],
  }
  const root = fakeTextElement(
    'Case Number: GTS87595-6 Review Sub-Ticket Resolution Request Area Bulk - Delivery PO Details'
  )
  const target = {
    evaluate: async (callback) => {
      const previousDocument = global.document
      const previousWindow = global.window
      global.document = {
        body: root,
        getElementById: () => null,
        querySelector: (selector) => {
          const value = String(selector)
          if (value.includes('smartTable.PODetails')) return poDetails
          if (value.startsWith('#__component1---App')) return root
          return null
        },
        querySelectorAll: () => [],
      }
      global.window = {}
      try {
        return callback()
      } finally {
        if (previousDocument === undefined) delete global.document
        else global.document = previousDocument
        if (previousWindow === undefined) delete global.window
        else global.window = previousWindow
      }
    },
  }

  const detail = await extractTicketFieldsFromBusinessFrame(target, {
    taskType: 'Review Sub-Ticket Resolution',
  })

  assert.equal(detail.kind, 'review-ticket-po-details')
  assert.deepEqual(
    detail.fields.poItems.map((item) => [
      item.poNumber,
      item.workingNumber,
      item.factoryCode,
    ]),
    [
      ['0902600165', 'RC2608OW000', '3LP001'],
      ['0902600170', 'RC2608OW001', '3LP002'],
      ['0902600171', 'RC2608OW002', '3LP003'],
    ]
  )
})

test('closed browser targets are recognized for authenticated session recovery', async () => {
  const { isBrowserTargetClosedError } = await import(
    pathToFileURL(path.join(appRoot, 'shared', 'browser-session-recovery.mjs')).href
  )

  assert.equal(isBrowserTargetClosedError(new Error('page.goto: Target page, context or browser has been closed')), true)
  assert.equal(isBrowserTargetClosedError(new Error('Task Center browser page closed during request lookup.')), true)
  assert.equal(isBrowserTargetClosedError(new Error('Task Center did not become ready')), false)
})

test('ticket owner treats a closed page as a batch interruption', async () => {
  const { isTicketOwnerBrowserInterruption } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'task-center-page.mjs')).href
  )

  assert.equal(isTicketOwnerBrowserInterruption(null, { isClosed: () => true }), true)
  assert.equal(isTicketOwnerBrowserInterruption(new Error('ordinary OData failure'), { isClosed: () => false }), false)
  assert.equal(
    isTicketOwnerBrowserInterruption(
      new Error('page.waitForTimeout: Target page, context or browser has been closed'),
      {
        isClosed: () => false,
        context: () => ({ browser: () => ({ isConnected: () => true }) }),
      }
    ),
    false
  )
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
  assert.match(
    serverSource,
    /const finalOk = loginSuccess && workflowOk && taskCenterOk;[\s\S]{0,200}?runFailed = !finalOk;/
  )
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

function fakeTextElement(text) {
  return {
    innerText: text,
    textContent: text,
  }
}

function buildTaskDefinition(name, localId) {
  return {
    name,
    localId,
    definitionId: `urn:sap.odm.bpm.taskdefinition:test:${localId}`,
    customAttributes: [],
  }
}

function buildTaskRecord(id, subject, definitionLocalId) {
  return {
    urn: `urn:sap.odm.bpm.task:test:${id}`,
    subject,
    definitionId: `urn:sap.odm.bpm.taskdefinition:test:${definitionLocalId}`,
    status: 'READY',
  }
}

function buildTaskCenterTransientErrorPage({ recoverAfterReload }) {
  const errorText = [
    'An error has occurred.',
    'Please refresh the page after a few minutes.',
    'If this error occurs multiple times, please contact SAP support.',
  ].join(' ')
  const readyText = 'Task Center Task Type Go Tasks (2/2)'
  const events = []
  let state = 'error'
  let currentUrl = 'https://example.test/site?siteId=test-site#taskcenter-display?sap-ui-app-id-hint=saas_approuter_com.sap.bpm.tc.inbox&/'
  const page = {
    evaluate: async () => state === 'ready' ? readyText : errorText,
    frames: () => [],
    goto: async (url) => {
      events.push('goto')
      currentUrl = url
      if (recoverAfterReload) state = 'ready'
    },
    isClosed: () => false,
    locator: () => ({
      first: () => ({
        isVisible: async () => state === 'ready',
      }),
    }),
    mainFrame: () => null,
    reload: async () => {
      events.push('reload')
      if (recoverAfterReload) state = 'ready'
    },
    url: () => currentUrl,
    waitForTimeout: async () => {},
  }
  return {
    events,
    page,
    state: () => state,
  }
}
