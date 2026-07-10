const assert = require('assert')
const fs = require('fs')
const path = require('path')
const test = require('node:test')

const serverSource = fs.readFileSync(
  path.join(__dirname, '..', 'automation-apps', 'shipping-automation-demo', 'server.mjs'),
  'utf8',
)

test('Create Shipment waits for the Summary form instead of treating navigation as ready', () => {
  const waitSection = getFunctionSection(
    'waitForCreateShipmentNextStep',
    'applyCreateShipmentIssueDate',
  )

  assert.match(waitSection, /Math\.max\(15000, Number\(config\.navigationTimeoutMs/)
  assert.match(waitSection, /await isCreateShipmentSummaryReady\(page\)/)
  assert.match(waitSection, /loggedUrlTransition = true/)
  assert.match(waitSection, /loggedWorkspaceTransition = true/)
  assert.doesNotMatch(
    waitSection,
    /currentUrl !== previousUrl[\s\S]{0,320}?\n\s*return;/,
    'a URL transition must not complete the wait before Summary controls render',
  )
  assert.doesNotMatch(
    waitSection,
    /if \(!workspaceVisible[\s\S]{0,320}?\n\s*return;/,
    'the old workspace disappearing must not complete the wait before Summary controls render',
  )
})

test('Create Shipment retries Issue Date detection and supports current legacy field variants', () => {
  const issueDateSection = getFunctionSection(
    'applyCreateShipmentIssueDate',
    'applyCreateShipmentInvoiceNumber',
  )

  assert.match(issueDateSection, /applyCreateShipmentDateWithRetry/)
  assert.match(serverSource, /select\[id\*=\\"issueDate\\" i\]\[id\$=\\"_month\\" i\]/)
  assert.match(serverSource, /select\[name\*=\\"issueDate\\" i\]\[name\$=\\"_year\\" i\]/)
  assert.match(serverSource, /collectCreateShipmentSummaryDiagnostics/)
  const selectorSection = getFunctionSection(
    'applyCreateShipmentDateBySelectors',
    'applyCreateShipmentDateByLabel',
  )
  assert.match(selectorSection, /setCreateShipmentSelectByCandidates/)
  assert.doesNotMatch(
    selectorSection,
    /\.selectOption\(/,
    'legacy Summary date selects must support labels whose option values differ from their visible text',
  )
})

test('Xinlongtai advances immediately when the equipment update success notice appears', () => {
  assert.match(
    serverSource,
    /fastSuccessNotice: !isAssignEquipmentShipmentScanAction\(shipmentScanAction\)/,
  )
  const applySection = getFunctionSection(
    'applyChangeEquipmentIdDialog',
    'getVisibleEquipmentUpdateSuccessText',
  )
  assert.match(applySection, /await getVisibleEquipmentUpdateSuccessText\(page\)/)
  assert.match(applySection, /Detected successful equipment update notice/)
  assert.match(applySection, /waitedMs: Date\.now\(\) - startedAt/)
})

function getFunctionSection(startName, nextName) {
  const start = serverSource.indexOf(`async function ${startName}`)
  const end = serverSource.indexOf(`async function ${nextName}`, start + 1)
  assert.notEqual(start, -1, `${startName} must exist`)
  assert.notEqual(end, -1, `${nextName} must exist after ${startName}`)
  return serverSource.slice(start, end)
}
