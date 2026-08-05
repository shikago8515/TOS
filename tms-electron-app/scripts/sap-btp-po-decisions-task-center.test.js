const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { pathToFileURL } = require('node:url')

const appRoot = path.join(
  __dirname,
  '..',
  'automation-apps',
  'microsoft-login-n8n-demo'
)
const serverPath = path.join(appRoot, 'server.mjs')
const configPath = path.join(appRoot, 'executor.config.json')
const selectionPolicyPath = path.join(
  appRoot,
  'shared',
  'task-type-selection-policy.mjs'
)
const viewportBatchPath = path.join(
  appRoot,
  'shared',
  'po-decision-viewport-batch.mjs'
)
const caseSearchPolicyPath = path.join(
  appRoot,
  'shared',
  'task-center-case-search-policy.mjs'
)
const taskCenterCaseActionPath = path.join(
  appRoot,
  'modules',
  'sap-btp-login',
  'task-center-case-action.mjs'
)
const taskCenterLaunchPath = path.join(
  appRoot,
  'modules',
  'sap-btp-login',
  'task-center-launch.mjs'
)
const taskCenterSearchFailurePath = path.join(
  appRoot,
  'modules',
  'sap-btp-login',
  'task-center-search-failure.mjs'
)

test('PO decision Task Center load has a dedicated slow-page timeout', () => {
  const serverSource = fs.readFileSync(serverPath, 'utf8')
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'))

  assert.equal(config.navigationTimeoutMs, 45000)
  assert.equal(config.taskCenterLoadTimeoutMs, 180000)
  assert.match(serverSource, /DEFAULT_TASK_CENTER_LOAD_TIMEOUT_MS = 180000/)
  assert.match(serverSource, /openTaskCenter\(page, taskCenterLoadTimeoutMs\)/)
  assert.match(
    serverSource,
    /configureTaskCenterFilter\(page, taskCenterLoadTimeoutMs\)/
  )
})

test('PO decision recognizes both legacy IDs and the current labelled Task Type control', () => {
  const serverSource = fs.readFileSync(serverPath, 'utf8')

  assert.match(serverSource, /taskDefinitionFilter-arrow/)
  assert.match(serverSource, /normalize-space\(\)='Task Type'/)
  assert.match(serverSource, /aria-label\*='Task Type'/)
  assert.match(serverSource, /input\[placeholder\*='Task Title'\]/)
})

test('Task Center readiness requires the inner worklist and recovers a shell-only load', () => {
  const serverSource = fs.readFileSync(serverPath, 'utf8')

  assert.match(serverSource, /isTaskCenterSurfaceReady\(page\)/)
  assert.match(serverSource, /readAllBodySnippet\(page, 3000\)/)
  assert.match(serverSource, /isTaskCenterShellOnly\(debugInfo\)/)
  assert.match(serverSource, /recoverTaskCenterReadyFromShell/)
  assert.match(serverSource, /page\.reload\(\{/)
  assert.match(serverSource, /task-center-slow-load/)
})

test('Task Center launch uses the real href and never waits on a dynamic tile id', async () => {
  const serverSource = fs.readFileSync(serverPath, 'utf8')
  const launchSource = fs.readFileSync(taskCenterLaunchPath, 'utf8')
  const openTaskCenterSource = serverSource.slice(
    serverSource.indexOf('async function openTaskCenter('),
    serverSource.indexOf('async function configureTaskCenterFilter(')
  )
  const { buildTaskCenterUrl } = await import(pathToFileURL(taskCenterLaunchPath).href)

  assert.equal(
    buildTaskCenterUrl(
      'https://example.test/site?siteId=123#Shell-home',
      '/site?siteId=123#taskcenter-display?sap-ui-app-id-hint=saas_approuter_com.sap.bpm.tc.inbox'
    ),
    'https://example.test/site?siteId=123#taskcenter-display?sap-ui-app-id-hint=saas_approuter_com.sap.bpm.tc.inbox'
  )
  assert.match(launchSource, /a\[href\*='#taskcenter-display'\]/)
  assert.match(launchSource, /node\.click\(\)/)
  assert.match(launchSource, /clickNavigationWaitMs[\s\S]*1200/)
  assert.match(serverSource, /openTaskCenterFromLaunchpad\(page\)/)
  assert.doesNotMatch(openTaskCenterSource, /#__tile32/)
})

test('Task Center Case search requires an exact result row and retries only within the bounded limit', async () => {
  const {
    evaluateTaskCenterCaseSearch,
    TASK_CENTER_CASE_SEARCH_MAX_ATTEMPTS,
    taskCenterRowMatchesCaseNumber,
  } = await import(pathToFileURL(caseSearchPolicyPath).href)

  assert.equal(TASK_CENTER_CASE_SEARCH_MAX_ATTEMPTS, 3)
  assert.equal(
    taskCenterRowMatchesCaseNumber(
      'Review Sub-Ticket Resolution Case Number: GTS86696-3',
      'GTS86696-3'
    ),
    true
  )
  assert.equal(
    taskCenterRowMatchesCaseNumber(
      'Review Sub-Ticket Resolution Case Number: GTS86696-30',
      'GTS86696-3'
    ),
    false
  )

  const firstMiss = evaluateTaskCenterCaseSearch(
    ['No data'],
    'GTS86696-3',
    1,
    TASK_CENTER_CASE_SEARCH_MAX_ATTEMPTS
  )
  assert.equal(firstMiss.pageMatchedCaseNumber, false)
  assert.equal(firstMiss.retryScheduled, true)

  const finalMiss = evaluateTaskCenterCaseSearch(
    [],
    'GTS86696-3',
    3,
    TASK_CENTER_CASE_SEARCH_MAX_ATTEMPTS
  )
  assert.equal(finalMiss.pageMatchedCaseNumber, false)
  assert.equal(finalMiss.retryScheduled, false)
})

test('Open in App keeps the original row-action flow and never opens the Case side panel', () => {
  const serverSource = fs.readFileSync(serverPath, 'utf8')
  const caseActionSource = fs.readFileSync(taskCenterCaseActionPath, 'utf8')
  const openInAppSource = serverSource.slice(
    serverSource.indexOf('async function openInAppFromSearchResults('),
    serverSource.indexOf('async function claimTaskIfAvailable(')
  )

  assert.match(serverSource, /let searchResult;/)
  assert.match(serverSource, /searchResult = await searchCaseNumber\(page, group\.caseNumber, \{/)
  assert.match(serverSource, /maxAttempts: TASK_CENTER_CASE_SEARCH_MAX_ATTEMPTS/)
  assert.match(serverSource, /pageMatchedCaseNumber: evaluation\.pageMatchedCaseNumber/)
  assert.match(serverSource, /TASK_CENTER_SEARCH_FAILURE_CODES\.CASE_NOT_FOUND/)
  assert.match(openInAppSource, /searchResult\?\.pageMatchedCaseNumber !== true/)
  assert.match(
    openInAppSource,
    /let matchedCaseRow = await findTaskCenterCaseRow\(\s*page,\s*caseNumber,\s*searchResult\?\.selectedTaskTypes\s*\)/
  )
  assert.match(openInAppSource, /claimTaskCenterCaseRowIfAvailable\(matchedCaseRow\)/)
  assert.match(openInAppSource, /const refreshMatchedCaseRow = async \(\) =>/)
  assert.match(openInAppSource, /findTaskCenterCaseActionControl\(refreshedRow, "menu"\)/)
  assert.match(openInAppSource, /matchedCaseRow\.row\.hover\(\)/)
  assert.doesNotMatch(openInAppSource, /matchedCaseRow\.row\.click\(\)/)
  assert.match(caseActionSource, /responseOptionsButtonMenu/)
  assert.match(caseActionSource, /frame-binding/)
  assert.match(openInAppSource, /captureAndPersistTaskCenterCaseActionMap/)
  assert.match(openInAppSource, /firstVisibleTarget\(page, openInAppMenuItemSelectors\)/)
  assert.match(openInAppSource, /在应用中打开/)
  assert.doesNotMatch(openInAppSource, /:has-text\(\"Open\"\)/)
})

test('a Case that remains missing is recorded and the outer loop continues', async () => {
  const serverSource = fs.readFileSync(serverPath, 'utf8')
  const {
    buildTaskCenterSearchFailureCaseResult,
    createTaskCenterSearchFailure,
    isTaskCenterSearchFailure,
    TASK_CENTER_SEARCH_FAILURE_CODES,
  } = await import(pathToFileURL(taskCenterSearchFailurePath).href)

  const searchFailure = createTaskCenterSearchFailure({
    code: TASK_CENTER_SEARCH_FAILURE_CODES.CASE_NOT_FOUND,
    caseNumber: '10734520',
    attemptCount: 3,
  })
  const failedCase = buildTaskCenterSearchFailureCaseResult({
    caseNumber: '10734520',
    entries: [{ rowIndex: 3, po: '', decision: 'Reject' }],
  }, searchFailure)

  assert.equal(isTaskCenterSearchFailure(searchFailure), true)
  assert.match(searchFailure.userMessage, /连续搜索 3 次仍未找到 Case 10734520/)
  assert.equal(failedCase.searchAttempts, 3)
  assert.equal(failedCase.rowResults[0].ok, false)
  assert.equal(failedCase.rowResults[0].retryCount, 2)
  assert.equal(failedCase.rowResults[0].error, searchFailure.userMessage)

  assert.match(serverSource, /if \(!isTaskCenterSearchFailure\(error\)\) \{\s*throw error;/)
  assert.match(serverSource, /buildTaskCenterSearchFailureCaseResult\(/)
  assert.match(serverSource, /failedRowCount \+= orderedEntries\.length/)
  assert.match(serverSource, /phase: "case-search-not-found"/)
  assert.match(serverSource, /已记录，继续处理下一个 Case/)
  assert.match(serverSource, /progressCompletedCount: completedRowCount \+ failedRowCount/)
  assert.match(serverSource, /batchStatus === "success" \? "complete" : batchStatus/)
})

test('PO decision selects every Task Type except Initiate Cancellation Request', async () => {
  const { buildPoDecisionTaskTypeSelectionPlan } = await import(
    pathToFileURL(selectionPolicyPath).href
  )
  const plan = buildPoDecisionTaskTypeSelectionPlan([
    'Select All (2 of 5)',
    'Handle Request',
    'Initiate Cancellation Request',
    'Provide Feedback',
    'Provide Final Cost',
    'Review Sub-Ticket Resolution',
  ])

  assert.deepEqual(plan, {
    select: [
      'Handle Request',
      'Provide Feedback',
      'Provide Final Cost',
      'Review Sub-Ticket Resolution',
    ],
    deselect: ['Initiate Cancellation Request'],
    ignored: ['Select All (2 of 5)'],
  })

  const serverSource = fs.readFileSync(serverPath, 'utf8')
  assert.match(serverSource, /buildPoDecisionTaskTypeSelectionPlan\(optionTexts\)/)
  assert.match(
    serverSource,
    /setTaskTypeOptionSelectedByText\(page, optionText, false, timeoutMs\)/
  )
  assert.doesNotMatch(serverSource, /preferredOptionGroups/)
})

test('PO decision claims the task and resolves only the real Decision editor by PO semantics', () => {
  const serverSource = fs.readFileSync(serverPath, 'utf8')
  const viewportBatchSource = fs.readFileSync(viewportBatchPath, 'utf8')
  const decisionEditorSource = serverSource.slice(
    serverSource.indexOf('async function findPoDecisionEditor('),
    serverSource.indexOf('async function selectExactPoDecisionOption(')
  )

  assert.match(
    serverSource,
    /const claimResult = await claimTaskIfAvailable\(resolvedOpen\.appPage, timeoutMs\)/
  )
  assert.match(serverSource, /async function findPoDecisionEditor\(appPage, po, options = \{\}\)/)
  assert.match(decisionEditorSource, /data-sap-ui-colid\*='decision_ID'/)
  assert.doesNotMatch(decisionEditorSource, /data-sap-ui-colid\*='feedback_ID'/)
  assert.match(serverSource, /selectExactPoDecisionOption\(editor, uiDecision, 6000\)/)
  assert.match(serverSource, /\$\{comboBoxId\}-popup-list-listUl/)
  assert.match(viewportBatchSource, /\["accept", "resolve", "resolved"\]/)
  assert.match(viewportBatchSource, /return "Accept"/)
  assert.match(
    serverSource,
    /commitPoDecisionUi5Selection\(decisionInput, uiDecision, po\)/
  )
  assert.match(
    serverSource,
    /confirmDecisionValue\(\s*decisionInput,\s*decisionCell,\s*uiDecision,\s*5000\s*\)/
  )
  assert.match(serverSource, /verificationMode = "ui5-combobox-control-readback"/)
  assert.match(serverSource, /verificationMode: "ui5-combobox-direct-readback"/)
  assert.match(serverSource, /reason: "virtual-row-po-mismatch"/)
  assert.match(serverSource, /atomicDomSnapshot: true/)
  assert.doesNotMatch(serverSource, /normalizedRowText\.includes/)
  assert.match(serverSource, /captureAndPersistPoDecisionElementMap/)
  assert.match(serverSource, /collapsePoDecisionParentRow\(parentRow, 6000\)/)
  assert.doesNotMatch(
    serverSource,
    /const childRow = await waitForChildRow\(appPage, parentRow, po, 12000\)/
  )
})

test('PO decision retries only failed viewport items and aborts after the bounded limit', () => {
  const serverSource = fs.readFileSync(serverPath, 'utf8')
  const viewportBatchSource = fs.readFileSync(viewportBatchPath, 'utf8')

  assert.match(viewportBatchSource, /PO_DECISION_VIEWPORT_BATCH_SIZE = 10/)
  assert.match(viewportBatchSource, /PO_DECISION_VIEWPORT_MAX_ATTEMPTS = 3/)
  assert.match(viewportBatchSource, /item\.selectionVerified !== true/)
  assert.match(viewportBatchSource, /item\.attempts < normalizedMaxAttempts/)
  assert.match(serverSource, /listPoDecisionViewportRetryEntries\(/)
  assert.match(serverSource, /maxAttempts: 1/)
  assert.match(
    serverSource,
    /restartAtTop:\s*batchIndex === 0 &&\s*batchAttempt === 1 &&\s*entryOffset === 0/
  )
  assert.match(serverSource, /if \(!batchSummary\.complete\)/)
  assert.match(serverSource, /abortRemainingCases = true/)
  assert.match(serverSource, /did not complete after \$\{PO_DECISION_VIEWPORT_MAX_ATTEMPTS\} automatic attempts/)
  assert.match(serverSource, /if \(abortRemainingCases\) \{/)
})

test('PO decision expands the actual one-to-ten row viewport in one browser task', () => {
  const serverSource = fs.readFileSync(serverPath, 'utf8')

  assert.match(serverSource, /preparePoDecisionViewportBatchWithRecovery\(/)
  assert.match(serverSource, /expectedPos\.length > PO_DECISION_VIEWPORT_BATCH_SIZE/)
  assert.match(serverSource, /table\.setFirstVisibleRow\(appliedFirstVisibleRow\)/)
  assert.match(serverSource, /const orderedPlans = plans\.slice\(\)\.sort/)
  assert.match(serverSource, /table\.expand\(plan\.rowIndex\)/)
  assert.match(serverSource, /atomicBrowserTask: true/)
  assert.match(serverSource, /summarizePoDecisionViewportExpansion\(/)
  assert.match(serverSource, /preparation\.expansionVerified = expansionVerification\.complete/)
  assert.match(serverSource, /collapseParentAfterSelection: false/)
  assert.match(serverSource, /ensurePoDecisionChildEditorInViewport\(parentRow, appPage, po\)/)
  assert.match(serverSource, /table\.setFirstVisibleRow\(nextFirstVisibleRow\)/)
  assert.match(serverSource, /table\.collapseAll\(\)/)
  assert.match(serverSource, /clickOutcomes: atomicResult\.outcomes/)
  assert.match(serverSource, /applyPoDecisionViewportBatchAtomically\(/)
  assert.match(serverSource, /ui5-combobox-batch-readback/)
  assert.match(serverSource, /combo\.fireSelectionChange\(\{ selectedItem \}\)/)
  assert.match(serverSource, /combo\.fireChange\(\{ value: entry\.decision, itemPressed: true \}\)/)
  assert.match(serverSource, /appliedScanPositions/)
  assert.match(serverSource, /本屏 \$\{atomicSummary\.verifiedCount\} 个 PO 已一次性修改并回读/)
})

test('PO decision verifies the full table before Save and never starts a post-save batch readback', () => {
  const serverSource = fs.readFileSync(serverPath, 'utf8')

  assert.match(serverSource, /collectPoDecisionTableInventory\(/)
  assert.match(serverSource, /collectScrollablePoSequence\(appPage, "1"\)/)
  assert.match(serverSource, /PO Decision full SAP table inventory refreshed after row readback/)
  assert.match(serverSource, /seedPos: tableInventory\.pageParentPos/)
  assert.match(serverSource, /\.\.\.tableInventory\.missingExpectedPos/)
  assert.match(serverSource, /table\.setFirstVisibleRow\(nextFirstVisibleRow\)/)
  assert.match(serverSource, /tableNode\.getClientRects\(\)\.length > 0/)
  assert.match(serverSource, /binding\.isLengthFinal\(\)/)
  assert.match(serverSource, /return ui5Result\.scrolled \|\| ui5Result\.requestedLoad \|\| direction === "top"/)
  assert.match(serverSource, /collectPoDecisionPageIdentity\(appPage, caseNumber\)/)
  assert.match(serverSource, /const PO_DECISION_READBACK_ROW_LEVELS = Object\.freeze\(\["1", "2"\]\)/)
  assert.match(
    serverSource,
    /const textOnlyDecision = allowTextOnly && \/\^\(accept\|reject\)\$\/i\.test\(cellText\)/
  )
  assert.match(serverSource, /rowLevel !== "1" \|\| hasEditableDecisionControl/)
  assert.match(serverSource, /editor\.columnRole !== "Decision"/)
  assert.match(serverSource, /preSaveReadback = handleRequestFeedbackFlow/)
  assert.match(serverSource, /\? await verifyHandleRequestFeedbackCaseInBrowser/)
  assert.match(serverSource, /: await verifyPoDecisionCaseInBrowser/)
  assert.match(serverSource, /repairPoDecisionReadbackFailures\(/)
  assert.match(serverSource, /const verifiedSave = await saveOpenInAppChanges\(/)
  assert.match(serverSource, /preSaveReadbackVerified: true/)
  assert.match(serverSource, /PO Decision Case completed after pre-save DOM verification and verified Save/)
  assert.doesNotMatch(serverSource, /postSaveReadback/)
  assert.doesNotMatch(serverSource, /"post-save"/)
})

test('pre-save readback accepts a real editable parent Decision for multi-line POs', () => {
  const serverSource = fs.readFileSync(serverPath, 'utf8')
  const activeReadbackSource = serverSource.slice(
    serverSource.indexOf('async function verifyPoDecisionCaseInBrowser('),
    serverSource.indexOf('async function verifyPoDecisionCaseInBrowserSerialLegacy(')
  )

  assert.match(serverSource, /const parentOutcomesByPo = new Map\(\)/)
  assert.match(serverSource, /parentOutcomesByPo\.set\(po, decisionOutcomeFromRow\(row, entry, core\)\)/)
  assert.match(serverSource, /const outcomesByPo = new Map\(parentOutcomesByPo\)/)
  assert.match(serverSource, /reason: "parent-decision-controls-verified"/)
  assert.match(serverSource, /hasEditableDecisionControl/)
  assert.match(activeReadbackSource, /state\.domIdentity\.rowLevel === "1" &&\s*state\.domIdentity\.hasEditableDecisionControl === true/)
  assert.match(serverSource, /const PO_DECISION_READBACK_ATTEMPTS_PER_ROUND = 1/)
  assert.match(activeReadbackSource, /attempt <= PO_DECISION_READBACK_ATTEMPTS_PER_ROUND/)
  assert.doesNotMatch(activeReadbackSource, /attempt <= PO_DECISION_VIEWPORT_MAX_ATTEMPTS/)
})

test('PO decision pre-save readback uses bounded ten-row DOM batches instead of serial end-row scrolling', () => {
  const serverSource = fs.readFileSync(serverPath, 'utf8')
  const activeReadbackSource = serverSource.slice(
    serverSource.indexOf('async function verifyPoDecisionCaseInBrowser('),
    serverSource.indexOf('async function verifyPoDecisionCaseInBrowserSerialLegacy(')
  )

  assert.match(serverSource, /async function readPoDecisionViewportBatchFromRealDom\(/)
  assert.match(serverSource, /requestedEntries\.length > PO_DECISION_VIEWPORT_BATCH_SIZE/)
  assert.match(serverSource, /Math\.min\(15000, Number\(options\.timeoutMs\) \|\| 12000\)/)
  assert.match(serverSource, /parentStagnantCount >= 3/)
  assert.match(serverSource, /childStagnantCount >= 3/)
  assert.match(serverSource, /ui5-combobox-batch-dom-readback/)
  assert.match(serverSource, /domVerified &&\s*controlVerified/)
  assert.match(activeReadbackSource, /createPoDecisionViewportBatches\(pendingEntries\)/)
  assert.match(activeReadbackSource, /readPoDecisionViewportBatchFromRealDom\(/)
  assert.match(activeReadbackSource, /viewport-batch-real-dom/)
  assert.match(activeReadbackSource, /已回读 \$\{verifiedCount\}\/\$\{states\.length\}/)
  assert.match(activeReadbackSource, /showAutomationBadge\(appPage/)
  assert.doesNotMatch(activeReadbackSource, /ensurePoDecisionChildEditorInViewport/)
  assert.doesNotMatch(activeReadbackSource, /for \(let entryOffset = 0;/)
})

test('each verified Case is checkpointed and the outer loop returns for the next Case', () => {
  const serverSource = fs.readFileSync(serverPath, 'utf8')

  assert.match(serverSource, /for \(let index = 0; index < caseGroups\.length; index \+= 1\)/)
  assert.match(serverSource, /persistPoDecisionCaseCheckpoint\(checkpointContext, group, saveResult\)/)
  assert.match(serverSource, /nextCasePending: index < caseGroups\.length - 1/)
  assert.match(serverSource, /restoreTaskCenterAfterOpen\(page, openInAppRun, taskCenterUrl, taskCenterLoadTimeoutMs\)/)
  assert.match(serverSource, /caseNumberCompletedCount: index \+ 1/)
  assert.match(serverSource, /caseNumberTotalCount: caseGroups\.length/)
})

test('PO decision exposes Excel-only artifacts and omits empty failed workbooks', () => {
  const serverSource = fs.readFileSync(serverPath, 'utf8')

  assert.match(serverSource, /persistPoDecisionRunArtifacts\(/)
  assert.match(serverSource, /resultFileName: `\$\{dateStamp\}-\$\{safeCaseLabel\}-结果\.xlsx`/)
  assert.match(serverSource, /if \(failedRows\.length > 0\)/)
  assert.match(serverSource, /failedRowsExcelUrl:/)
  assert.match(serverSource, /exportPoDecisionResultToXlsx\(/)
})

test('PO decision saves by exact visible label instead of a dynamic SAP button id', () => {
  const serverSource = fs.readFileSync(serverPath, 'utf8')

  assert.match(serverSource, /findExactVisibleTextTarget\(appPage, saveSelectors, "Save"\)/)
  assert.doesNotMatch(serverSource, /const saveSelectors = \[\s*"#__button\d+"/)
  assert.doesNotMatch(serverSource, /\[data-ui5-accesskey='s'\]/)
})

test('PO decision verifies Save and checkpoints only a durable Case', () => {
  const serverSource = fs.readFileSync(serverPath, 'utf8')

  assert.match(serverSource, /appPage\.on\("response", onResponse\)/)
  assert.match(serverSource, /Save was clicked but no successful mutation response or success message was observed/)
  assert.match(serverSource, /verified: true/)
  assert.match(serverSource, /persistPoDecisionCaseCheckpoint\(checkpointContext, group, saveResult\)/)
  assert.match(serverSource, /completedCheckpoint\?\.signature === caseSignature/)
  assert.match(serverSource, /clearPoDecisionBatchCheckpoint\(checkpointContext\)/)
  assert.match(serverSource, /Case was not durably saved; all rows in the Case are marked failed/)
  assert.match(serverSource, /const finalOk = loginSuccess && workflowOk && taskCenterOk/)
  assert.doesNotMatch(serverSource, /was not fully processed, so Save was not clicked\. Failed rows/)
})

test('health output never exposes the active request body', () => {
  const serverSource = fs.readFileSync(serverPath, 'utf8')

  assert.match(serverSource, /function toPublicActiveRun\(run = \{\}\)/)
  assert.match(serverSource, /listActiveRuns\(\)\.map\(toPublicActiveRun\)/)
  assert.doesNotMatch(serverSource, /allowedKeys = \[[\s\S]*"requestBody"/)
})

test('active PO decision runs expose a working bounded cancel route', () => {
  const serverSource = fs.readFileSync(serverPath, 'utf8')

  assert.match(serverSource, /\^\\\/\(\?:api\\\/\)\?runs\\\/\(\[\^\/\]\+\)\\\/cancel\$/)
  assert.match(serverSource, /cancelActiveRunBrowserSession\(/)
  assert.match(serverSource, /Automation run is not active\./)
})

test('browser progress renders one status card and removes stale iframe copies', () => {
  const serverSource = fs.readFileSync(serverPath, 'utf8')
  const showBadgeSource = serverSource.slice(
    serverSource.indexOf('async function showAutomationBadge'),
    serverSource.indexOf('async function removeAutomationBadge')
  )

  assert.match(showBadgeSource, /childFrames\.push/)
  assert.match(showBadgeSource, /frame !== mainFrame/)
  assert.match(showBadgeSource, /await injectAutomationBadge\(target, payload\)/)
  assert.match(showBadgeSource, /getElementById\("tos-browser-automation-status-badge"\)\?\.remove/)
  assert.doesNotMatch(showBadgeSource, /uniqueTargets\.map\(\(item\) => injectAutomationBadge/)
  assert.match(serverSource, /本屏已展开 \$\{batchExpanded\}\/\$\{batchTotal\}/)
  assert.match(serverSource, /batchVerifiedCount: verifiedSummary\.verifiedCount/)
  assert.match(serverSource, /data-tos-badge-progress-label/)
  assert.match(serverSource, /data-tos-badge-progress-fill/)
  assert.match(serverSource, /progressCompletedCount \?\? details\?\.verifiedCount/)
  assert.match(serverSource, /当前阶段已完成 \$\{progressCompleted\} \/ 总数量 \$\{progressTotal\}/)
  assert.match(serverSource, /progressCompletedCount: completedRowCount \+ atomicSummary\.verifiedCount/)
  assert.match(serverSource, /progressTotalCount: caseEntries\.length/)
})
