const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { pathToFileURL } = require('node:url')

const appRoot = path.join(__dirname, '..', 'automation-apps', 'microsoft-login-n8n-demo')
const ticketOwnerRoot = path.join(appRoot, 'modules', 'ticket-owner-statistics')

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
  assert.equal(capturedOptions.recoverBrowserSessionOnClose, true)
})

test('ticket owner allows browser recovery to be explicitly disabled', async () => {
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
    body: { recoverBrowserSessionOnClose: false },
    moduleDefinition: { title: '统计 ticket 归属 自动化' },
    reportProgress: () => {},
    runOptions: {},
  })

  assert.equal(capturedOptions.recoverBrowserSessionOnClose, false)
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
    assert.equal(workbookBytes.includes(Buffer.from('Requested PODD')), true)
    assert.equal(workbookBytes.includes(Buffer.from('Customer Comments')), true)
    assert.equal(workbookBytes.includes(Buffer.from('A1:L4')), true)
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
      podd: '',
      requestReason: '',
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
      podd: '',
      requestReason: '',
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

test('ticket owner routes B and Provide Feedback Early/Hold Shipment to the UI5 detail collector', async () => {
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
    'GTS88895',
    'GTS86784-8',
    'GTS86696-3',
    '10710998',
    '10710841',
    '10719999',
  ])
  assert.deepEqual(plan.requestTasks.map((task) => task.caseNumber), [
    '10713846',
    'GTS86784-8',
    'GTS86696-3',
    '10710998',
    '10710841',
    '10719999',
  ])
  assert.deepEqual(plan.detailTasks.map((task) => task.caseNumber), ['10737234', 'GTS88895'])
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
  }), true)
  assert.equal(requiresTicketOwnerDetailPage('Review Main Ticket Resolution'), true)
  assert.equal(requiresTicketOwnerDetailPage('Review Sub-Ticket Resolution'), false)
  assert.equal(
    isTicketOwnerDetailPageFallbackCandidate({
      taskType: 'Review Main Ticket Resolution',
      caseNumber: 'GTS88895',
      uiLink: 'https://task-center/detail/GTS88895',
    }),
    true,
    'B reads the same PO Details UI5 table used by the existing decision workflow'
  )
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
  ]

  const merged = mergeTaskCenterTasks(requestTasks, firstPageRows, laterPageRows)

  assert.deepEqual(merged.map((task) => task.caseNumber), [
    '10713846',
    'GTS86784-8',
    'GTS86696-3',
  ])
  assert.equal(merged[0].taskType, 'Provide Feedback')
  assert.equal(merged[0].namedCustomAttributes['S4 PO No'], '0903209383')
  assert.equal(merged[2].taskType, 'Handle Request')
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

test('the shared OData queue expands all POs for request types while B stays on the detail queue', async () => {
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
  const requestTaskTypes = taskTypes.filter((taskType) => taskType !== 'Review Main Ticket Resolution')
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
    result.detailTasks.map((task) => task.taskType),
    ['Review Main Ticket Resolution']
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
  assert.equal(bRows.length, 0)
})

test('B uses the bounded direct collection while C retains the established review lookup', async () => {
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
  assert.equal(ticketSearchRequests, 1, 'only C should use the established Case lookup')
})

test('Early/Hold request lookup maps the five business fields per PO and keeps SAP date text', async () => {
  const { lookupTicketOwnerFields } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'odata-lookups.mjs')).href
  )
  const requestId = 'ece92904-8f43-11f1-a9ce-eeee0a9afcbc'
  const taskId = 'f82dfc11-8f43-11f1-a4fe-eeee0a877e45'
  const originalDate = `/Date(${Date.UTC(2027, 0, 15)})/`
  const secondOriginalDate = `/Date(${Date.UTC(2027, 1, 3)})/`
  const requestedDate = `/Date(${Date.UTC(2026, 9, 15)})/`
  const page = {
    evaluate: async (_callback, args) => {
      const requestPath = String(args?.path || '')
      if (!requestPath.includes('ProcessRequests_Head')) {
        throw new Error(`unexpected OData path: ${requestPath}`)
      }
      return {
        ok: true,
        status: 200,
        json: {
          d: {
            RequestID: requestId,
            purchaseOrderNumber: '0903258767',
            modeOfTransportLabel: 'Sea Freight Collect',
            RequestReasonLabel: 'Hard Launch',
            requestedPODD: requestedDate,
            originalPODD: originalDate,
            comment: null,
            Comments: {
              results: [
                { commentText: 'Hello, please improve PODD. Thanks.' },
                { text: 'Approved by customer.' },
              ],
            },
            Items: {
              results: [
                {
                  purchaseOrderNumber: '0903258767',
                  workingNumber: 'RC2704OM008',
                  factoryCode: '1L8012',
                  purchaseOrderDeliveryDate: originalDate,
                },
                {
                  purchaseOrderNumber: '0903258768',
                  workingNumber: 'RC2704OM009',
                  factoryCode: '1L8012',
                  modeOfTransportLabel: 'Air Prepaid',
                  purchaseOrderDeliveryDate: secondOriginalDate,
                  RequestReasonLabel: 'Capacity Constraint',
                },
              ],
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
        poNumber: '0903258767',
        originalMot: 'Sea Freight Collect',
        podd: '15 Jan 2027',
        requestReason: 'Hard Launch',
        requestedPodd: '15 Oct 2026',
        customerComments: 'Hello, please improve PODD. Thanks. | Approved by customer.',
      },
      {
        poNumber: '0903258768',
        originalMot: 'Air Prepaid',
        podd: '03 Feb 2027',
        requestReason: 'Capacity Constraint',
        requestedPodd: '15 Oct 2026',
        customerComments: 'Hello, please improve PODD. Thanks. | Approved by customer.',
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

test('B is deferred without starting any request OData lookup', async () => {
  const { buildTicketOwnerRowsFromTaskCenterTasks } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'odata-lookups.mjs')).href
  )
  const visitedPaths = []
  const progressEvents = []
  const page = {
    evaluate: async (_callback, args) => {
      const requestPath = String(args?.path || '')
      visitedPaths.push(requestPath)
      throw new Error(`B must not visit request OData: ${requestPath}`)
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

  assert.equal(result.attemptedTicketCount, 0)
  assert.equal(result.rows.length, 0)
  assert.equal(result.failedTicketCount, 0)
  assert.equal(result.detailTasks.length, 1)
  assert.equal(result.detailTasks[0].caseNumber, 'GTS88895')
  assert.equal(progressEvents.at(-1).completedCount, 0)
  assert.equal(progressEvents.at(-1).activeCount, 0)
  assert.deepEqual(visitedPaths, [])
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

test('Factory Price maps Merch by Working Number only', async () => {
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

test('Release lookup fills both Factory and Working Number by PO Number', async () => {
  const {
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
  ]
  const xlsx = {
    read: () => ({
      SheetNames: ['Release'],
      Sheets: { Release: releaseRows },
    }),
    utils: {
      sheet_to_json: (sheet) => sheet,
    },
  }
  const lookups = buildTicketOwnerExcelLookups(xlsx, {
    releaseLookupFileName: 'Release.xlsx',
    releaseLookupFileBase64: Buffer.from('release-fixture').toString('base64'),
  })

  const enriched = enrichTicketOwnerRowWithExcelLookups({
    'Task Type': 'Review Sub-Ticket Resolution',
    'PO Number': '0903209383',
    'Working Number': '',
    Factory: '',
  }, lookups)
  assert.equal(enriched.Factory, '3LP001')
  assert.equal(enriched['Working Number'], 'RC2704OW016A')

  const expandedRows = enrichTicketOwnerRowsWithExcelLookups([
    { 'Case Number': 'GTS87595-6', 'Task Type': 'Review Sub-Ticket Resolution', 'PO Number': '0903209383', 'Working Number': '', Factory: '' },
    { 'Case Number': 'GTS87595-6', 'Task Type': 'Review Sub-Ticket Resolution', 'PO Number': '0903209384', 'Working Number': '', Factory: '' },
    { 'Case Number': 'GTS87595-6', 'Task Type': 'Review Sub-Ticket Resolution', 'PO Number': '0903209385', 'Working Number': '', Factory: '' },
  ], lookups)
  assert.deepEqual(
    expandedRows.map((row) => [row['Working Number'], row.Factory]),
    [
      ['RC2704OW016A', '3LP001'],
      ['RC2704OW016B', '3LP002'],
      ['RC2704OW016C', '3LP003'],
    ]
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
    totalCount: 3,
    completedCount: 2,
    successCount: 2,
    attemptedCount: 3,
    active: new Map([['d', 'GTS86696-3']]),
  }, '正在采集 A/B/C/D/F/G/H 字段', 4)

  assert.equal(reportedProgress.phase, 'detail-pages')
  assert.equal(reportedProgress.message, '正在采集 A/B/C/D/F/G/H 字段')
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
    'Early/Hold Shipment 10696568 0903206308 RC2703OW005 1L8012',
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
    // The real A page does not expose the Task Center Task Type here. A
    // workflow-step label must not replace the authoritative selected row.
    ['__title0-inner', makeElement('Confirm Request')],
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

  assert.equal(detail.kind, 'request-object-page')
  assert.equal(detail.fields.taskType, 'Provide Feedback')
  assert.equal(row.branchId, 'A')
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

test('Provide Feedback reads responsive UI5 pop-in values for Original MOT, PODD, and Request Reason', async () => {
  const { extractEarlyHoldShipmentFieldsFromBusinessFrame } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'task-center-page.mjs')).href
  )
  const makeElement = (text, options = {}) => ({
    innerText: text,
    textContent: text,
    ...options,
  })
  const makePopinPair = (label, value) => {
    const header = makeElement(label)
    const cell = makeElement(value)
    return makeElement(`${label}\n${value}`, {
      querySelector: (selector) => {
        if (selector === '.sapMListTblSubCntHdr') return header
        if (selector === '.sapMListTblSubCntVal') return cell
        return null
      },
      querySelectorAll: () => [],
    })
  }
  const popinRow = makeElement('', {
    querySelectorAll: (selector) => String(selector).includes('.sapMListTblSubCntRow')
      ? [
          makePopinPair('Original MOT', 'Sea Freight Collect'),
          makePopinPair('PODD', '2 Sept 2026'),
          makePopinPair('Request Reason', 'Hard Launch'),
        ]
      : [],
  })
  const mainRow = makeElement('1 00010 10 CH90 5 1', {
    nextElementSibling: popinRow,
    querySelectorAll: (selector) => String(selector).includes('td')
      ? [makeElement('1'), makeElement('00010')]
      : [],
    querySelector: () => null,
  })
  const requestedUpdateTable = makeElement('', {
    id: '__component1---ObjectPage--requestedUpdateTable',
    querySelectorAll: (selector) => {
      const value = String(selector)
      if (value.includes('columnheader') || value.includes('thead th')) return []
      if (value.includes('tbody tr') || value.includes("tr[role='row']")) return [mainRow]
      return []
    },
  })
  const objectPage = makeElement('Early/Hold Shipment', {
    querySelector: (selector) => String(selector).includes('--requestedUpdateTable')
      ? requestedUpdateTable
      : null,
    querySelectorAll: () => [],
  })
  const target = {
    evaluate: async (callback, payload) => {
      const previousDocument = global.document
      const previousWindow = global.window
      global.document = {
        body: objectPage,
        getElementById: (id) => id === '__component1---ObjectPage' ? objectPage : null,
        querySelector: (selector) => String(selector).includes('--requestedUpdateTable')
          ? requestedUpdateTable
          : null,
      }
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

  const fields = await extractEarlyHoldShipmentFieldsFromBusinessFrame(target, {
    poNumber: '0902768735',
  })

  assert.equal(fields.originalMot, 'Sea Freight Collect')
  assert.equal(fields.podd, '2 Sept 2026')
  assert.equal(fields.requestReason, 'Hard Launch')
  assert.deepEqual(fields.poItems, [{
    poNumber: '0902768735',
    originalMot: 'Sea Freight Collect',
    podd: '2 Sept 2026',
    requestReason: 'Hard Launch',
  }])
})

test('Provide Feedback converts SAP binding PODD timestamps to readable dates', async () => {
  const { extractEarlyHoldShipmentFieldsFromBusinessFrame } = await import(
    pathToFileURL(path.join(ticketOwnerRoot, 'task-center-page.mjs')).href
  )
  const requestedUpdateTable = {
    id: '__component1---ObjectPage--requestedUpdateTable',
    querySelectorAll: () => [],
  }
  const objectPage = {
    querySelector: (selector) => String(selector).includes('--requestedUpdateTable')
      ? requestedUpdateTable
      : null,
    querySelectorAll: () => [],
  }
  const target = {
    evaluate: async (callback, payload) => {
      const previousDocument = global.document
      const previousWindow = global.window
      global.document = {
        body: objectPage,
        getElementById: (id) => id === '__component1---ObjectPage' ? objectPage : null,
        querySelector: (selector) => String(selector).includes('--requestedUpdateTable')
          ? requestedUpdateTable
          : null,
      }
      global.window = {
        sap: {
          ui: {
            getCore: () => ({
              byId: () => ({
                getBinding: () => ({
                  getCurrentContexts: () => [{
                    getObject: () => ({
                      purchaseOrderNumber: '0902768735',
                      modeOfTransportExternal_name: 'Sea Freight Collect',
                      purchaseOrderDeliveryDate: '/Date(1788307200000)/',
                      RequestReasonLabel: 'Hard Launch',
                    }),
                  }],
                }),
              }),
            }),
          },
        },
      }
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

  const fields = await extractEarlyHoldShipmentFieldsFromBusinessFrame(target)

  assert.equal(fields.originalMot, 'Sea Freight Collect')
  assert.equal(fields.podd, '2 Sept 2026')
  assert.equal(fields.requestReason, 'Hard Launch')
})

test('Early/Hold Shipment extensions stay paired per PO and remain blank for every other request type', async () => {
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

  const unrelated = resolveTicketOwnerRow({}, {
    caseNumber: '10734536',
    taskType: 'Provide Feedback',
    request: 'Transport Mode Change',
    poNumber: '0903208077',
    originalMot: 'must not leak',
    podd: 'must not leak',
    requestReason: 'must not leak',
    requestedPodd: 'must not leak',
    customerComments: 'must not leak',
  })
  assert.deepEqual([
    unrelated['Original MOT'],
    unrelated.PODD,
    unrelated['Request Reason'],
    unrelated['Requested PODD'],
    unrelated['Customer Comments'],
  ], ['', '', '', '', ''])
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

test('ticket details use the real Task Center Navigation detail column instead of a deep-link page', async () => {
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
      openViaUiLink: false,
      source: 'task-center-navigation-detail-column',
    }
  )
  assert.deepEqual(
    resolveTicketOwnerDetailEntryStrategy({
      caseNumber: 'GTS89042',
      taskType: 'Review Main Ticket Resolution',
    }),
    {
      reviewMainReadOnly: true,
      openViaUiLink: false,
      source: 'task-center-navigation-detail-column',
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
      openViaUiLink: false,
      source: 'task-center-navigation-detail-column',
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
      openViaUiLink: false,
      source: 'task-center-navigation-detail-column',
    }
  )
})

test('ticket detail collection restores the Task Center list after success and recovers it after failure', () => {
  const source = fs.readFileSync(path.join(ticketOwnerRoot, 'task-center-page.mjs'), 'utf8')
  const start = source.indexOf('async function processTicketOwnerDetailTask(')
  const end = source.indexOf('\nfunction buildDetailTaskQueue(', start)
  assert.ok(start >= 0 && end > start)
  const detailTaskSource = source.slice(start, end)

  assert.match(detailTaskSource, /const taskCenterUrl = taskCenterPage\.url\(\)/)
  assert.match(
    detailTaskSource,
    /await restoreTaskCenter\(taskCenterPage, openInApp, taskCenterUrl, timeoutMs\)/
  )
  assert.match(
    detailTaskSource,
    /await recoverTaskCenter\(taskCenterPage, taskCenterUrl, timeoutMs\)/
  )
  assert.ok(
    detailTaskSource.indexOf('await restoreTaskCenter(') < detailTaskSource.indexOf('ok: true'),
    'Task Center must be restored before a successful detail result is returned'
  )

  const restoreStart = source.indexOf('async function restoreTaskCenter(')
  const recoverEnd = source.indexOf('\nasync function scrollTaskCenterRows(', restoreStart)
  assert.ok(restoreStart >= 0 && recoverEnd > restoreStart)
  const recoverySource = source.slice(restoreStart, recoverEnd)
  assert.match(recoverySource, /closeTaskCenterDetailColumn\(page, timeoutMs\)/)
  assert.match(recoverySource, /application-taskcenter-display-component---detail--closeButton/)
  assert.match(recoverySource, /isTaskCenterSurfaceReady\(page\)/)
  assert.match(recoverySource, /ensureTaskCenterListSurface\(page, taskCenterUrl, timeoutMs\)/)
  assert.match(recoverySource, /page\.goto\(targetUrl/)
  assert.match(recoverySource, /SAP Task Center 列表页面未真实恢复/)
  assert.doesNotMatch(
    recoverySource,
    /page\.url\(\)\.includes\("taskcenter-display"\)[\s\S]*?return;/,
    'the top-level URL must not be treated as proof that the Task Center list DOM is restored'
  )
})

test('ticket detail queue locates filtered tasks by scrolling the existing Task Center list without search input', () => {
  const source = fs.readFileSync(path.join(ticketOwnerRoot, 'task-center-page.mjs'), 'utf8')
  const start = source.indexOf('async function findVisibleTicketOwnerTaskCenterRow(')
  const end = source.indexOf('\nasync function claimTaskIfAvailable(', start)
  assert.ok(start >= 0 && end > start)
  const locatorSource = source.slice(start, end)

  assert.match(locatorSource, /moveTaskCenterRowsViewport\(page, "reset"\)/)
  assert.match(locatorSource, /moveTaskCenterRowsViewport\(page, "advance"\)/)
  assert.match(locatorSource, /worklist--page-contentWrapper/)
  assert.match(locatorSource, /sapFDynamicPageContentWrapper\.sapUiScrollDelegate/)
  assert.match(locatorSource, /rows\.filter\(\{ hasText: exactCasePattern \}\)/)
  assert.match(locatorSource, /stableRows\.filter\(\{ hasText: exactTaskTypePattern \}\)/)
  assert.match(locatorSource, /row: stableRow/)
  assert.match(locatorSource, /element\.scrollTop = next/)
  assert.match(locatorSource, /dispatchEvent\(new Event\("scroll"/)
  assert.match(locatorSource, /exactCasePattern\.test\(text\)/)
  assert.match(locatorSource, /!taskType \|\| text\.includes\(taskType\)/)
  assert.doesNotMatch(locatorSource, /searchField/)
  assert.doesNotMatch(locatorSource, /\.fill\(/)
})

test('ticket detail entry follows the practiced Task Center Navigation, Claim, Open in App flow', () => {
  const source = fs.readFileSync(path.join(ticketOwnerRoot, 'task-center-page.mjs'), 'utf8')
  const start = source.indexOf('async function openTicketOwnerTaskViaNavigationDetailColumn(')
  const end = source.indexOf('\nasync function activateReviewMainPoDetailsTab(', start)
  assert.ok(start >= 0 && end > start)
  const entrySource = source.slice(start, end)

  assert.match(entrySource, /button\[aria-label='Navigation'\]/)
  assert.match(entrySource, /detailsObjectPageDynamicHeaderTitle-_actionsToolbar/)
  assert.match(entrySource, /button:has-text\(\\"Claim\\"\)/)
  assert.match(entrySource, /application-taskcenter-display-component---detail--openTaskButton/)
  assert.match(entrySource, /waitForOpenInAppTarget/)
  assert.match(entrySource, /task-center-navigation-detail-column/)
  assert.doesNotMatch(entrySource, /searchField/)
})

test('Review Main business-frame detection follows the real header and PO Details structure', () => {
  const source = fs.readFileSync(path.join(ticketOwnerRoot, 'task-center-page.mjs'), 'utf8')
  const start = source.indexOf('async function findTicketBusinessFrame(')
  const end = source.indexOf('\nasync function waitForOpenInAppReady(', start)
  assert.ok(start >= 0 && end > start)
  const detectorSource = source.slice(start, end)

  assert.match(detectorSource, /expectedReviewMainTask/)
  assert.match(detectorSource, /__xmlview3--header-innerTitle/)
  assert.match(detectorSource, /smartTable\.PODetails/)
  assert.match(detectorSource, /Case Number\\s\*:/)
  assert.doesNotMatch(detectorSource, /expectedReviewMainTask\s*&&\s*\/Review/)
})

test('Task Type field policy blocks hidden OData values and limits workbook enrichment to A B C', async () => {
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
    ['Proceed with Request', ['RCPAGE001', 'PAGE_FACTORY', '']],
    ['Update System and Proceed with Request', ['RCPAGE001', 'PAGE_FACTORY', '']],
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
    factoryPriceLookup: { byWorking: new Map() },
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
  assert.match(serverSource, /const finalOk = loginSuccess && workflowOk && taskCenterOk;/)
  assert.match(serverSource, /runFailed = !finalOk;/)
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
