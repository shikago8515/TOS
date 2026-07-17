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

  assert.match(
    serverSource,
    /const claimResult = await claimTaskIfAvailable\(resolvedOpen\.appPage, timeoutMs\)/
  )
  assert.match(serverSource, /async function findPoDecisionEditor\(appPage, po, options = \{\}\)/)
  assert.match(serverSource, /data-sap-ui-colid\*='decision_ID'/)
  assert.doesNotMatch(serverSource, /data-sap-ui-colid\*='feedback_ID'/)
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

test('PO decision completes only after full-table pre-save and post-save DOM readback', () => {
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
  assert.match(serverSource, /requiredRowLevel: "2"/)
  assert.match(
    serverSource,
    /const textOnlyDecision = allowTextOnly && \/\^\(accept\|reject\)\$\/i\.test\(cellText\)/
  )
  assert.match(serverSource, /rowLevel !== "2"/)
  assert.match(serverSource, /editor\.columnRole !== "Decision"/)
  assert.match(serverSource, /preSaveReadback = await verifyPoDecisionCaseInBrowser/)
  assert.match(serverSource, /postSaveReadback = await verifyPoDecisionCaseInBrowser/)
  assert.match(serverSource, /repairPoDecisionReadbackFailures\(/)
  assert.match(serverSource, /shouldSave = repair\.verifiedCount > 0/)
  assert.match(serverSource, /postSaveReadbackVerified: true/)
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
})
