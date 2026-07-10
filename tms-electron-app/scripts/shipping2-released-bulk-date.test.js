const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const test = require('node:test')

const source = readFileSync(path.join(
  __dirname,
  '..',
  'automation-apps',
  'shipping-automation-demo',
  'shipping2-released-bulk.mjs',
), 'utf8')
const modulePath = path.join(
  __dirname,
  '..',
  'automation-apps',
  'shipping-automation-demo',
  'shipping2-released-bulk.mjs',
)

test('Released Bulk commits delivery dates through the worksheet date editor', () => {
  assert.match(source, /function normalizeReleasedBulkDateInputValue/)
  assert.match(source, /async function editReleasedBulkDateCell/)
  assert.match(source, /if \(isReleasedBulkDateHeader\(header\)\)/)
  assert.match(source, /data-tos-released-bulk-date-editor/)
  assert.match(source, /cellLocator\.dblclick\(\{ force: true \}\)/)
  assert.match(source, /editor\.fill\(expectedDate\)/)
  assert.match(source, /editor\.press\("Tab"\)/)
  assert.match(source, /did not commit \$\{expectedDate\}/)
})

test('Released Bulk passes row and column metadata to the date editor', () => {
  assert.match(source, /editReleasedBulkWorksheetCell\(page, cellLocator, cell\.value, cell\.header, \{/)
  assert.match(source, /rowIndex: plan\.rowIndex/)
  assert.match(source, /columnIndex: cell\.columnIndex/)
})

test('Released Bulk does not treat delay reason dropdowns as date columns', async () => {
  const { isReleasedBulkDateHeader } = await import(pathToFileURL(modulePath).href)

  assert.equal(isReleasedBulkDateHeader('PO Del Date (PODD) (M)'), true)
  assert.equal(isReleasedBulkDateHeader('Last Prod Date (LPD) (M)'), true)
  assert.equal(isReleasedBulkDateHeader('Delay - PO PSDD Update (M)'), false)
  assert.equal(isReleasedBulkDateHeader('Delay - PO PD Update (M)'), false)
})

test('Released Bulk prioritizes delay dropdowns before date editors', () => {
  const dropdownBranchIndex = source.indexOf('if (shouldForceReleasedBulkDropdownSelection(header))')
  const dateBranchIndex = source.indexOf('if (isReleasedBulkDateHeader(header))', dropdownBranchIndex)

  assert.notEqual(dropdownBranchIndex, -1)
  assert.notEqual(dateBranchIndex, -1)
  assert.ok(dropdownBranchIndex < dateBranchIndex)
  assert.match(source, /Released Bulk dropdown selection did not stick/)
})
