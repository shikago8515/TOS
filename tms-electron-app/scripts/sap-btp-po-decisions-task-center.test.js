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

test('PO decision claims the task and resolves the real Feedback editor by PO semantics', () => {
  const serverSource = fs.readFileSync(serverPath, 'utf8')

  assert.match(
    serverSource,
    /const claimResult = await claimTaskIfAvailable\(resolvedOpen\.appPage, timeoutMs\)/
  )
  assert.match(serverSource, /async function findPoDecisionEditor\(appPage, po\)/)
  assert.match(serverSource, /data-sap-ui-colid\*='feedback_ID'/)
  assert.match(serverSource, /data-sap-ui-colid\*='decision_ID'/)
  assert.match(serverSource, /selectExactPoDecisionOption\(editor, uiDecision, 6000\)/)
  assert.match(serverSource, /\$\{comboBoxId\}-popup-list-listUl/)
  assert.match(serverSource, /\["accept", "resolve", "resolved"\]/)
  assert.match(serverSource, /captureAndPersistPoDecisionElementMap/)
  assert.doesNotMatch(
    serverSource,
    /const childRow = await waitForChildRow\(appPage, parentRow, po, 12000\)/
  )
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
