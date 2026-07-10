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

test('Released Bulk verifies dates from visible worksheet text instead of the transient editor', () => {
  assert.match(source, /Only the rendered cell text is authoritative for a date column/)
  assert.match(source, /node\.style\.visibility === "visible"/)
  assert.match(source, /const visibleCellValue = String\(visibleDateNode\?\.innerText \|\| ""\)/)
  assert.match(source, /normalizeDate\(visibleCellValue\) === targetDate/)
  assert.match(source, /Released Bulk date commit verification failed/)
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

test('Released Bulk compares complete dates and never treats the same year as a match', async () => {
  const { releasedBulkCellValueMatches } = await import(pathToFileURL(modulePath).href)

  assert.equal(releasedBulkCellValueMatches(
    '2026-06-25',
    '2026/6/30',
    'PO Del Date (PODD) (M)',
  ), false)
  assert.equal(releasedBulkCellValueMatches(
    '2026-06-30',
    '2026/6/30',
    'PO Del Date (PODD) (M)',
  ), true)
  assert.equal(releasedBulkCellValueMatches(
    '2026-06-30',
    '2026/6/29',
    'Last Prod Date (LPD) (M)',
  ), false)
  assert.equal(releasedBulkCellValueMatches(
    '04 0064 OTHER CUSTOMER RELATED DELAY REASON',
    '04    0064    OTHER CUSTOMER RELATED DELAY REASON',
    'Delay - PO PSDD Update (M)',
  ), true)
})

test('Released Bulk passes each header into all cell-value comparisons', () => {
  const calls = source.match(/releasedBulkCellValueMatches\([^\n]+cell\.header\)/g) || []
  assert.equal(calls.length, 3)
})

test('Released Bulk uses the same date editor activation order as Unreleased Bulk', () => {
  const dateFunctionStart = source.indexOf('async function editReleasedBulkDateCell')
  const markIndex = source.indexOf('let editorTarget = await markDateEditor()', dateFunctionStart)
  const doubleClickIndex = source.indexOf('cellLocator.dblclick({ force: true })', dateFunctionStart)

  assert.notEqual(markIndex, -1)
  assert.notEqual(doubleClickIndex, -1)
  assert.ok(markIndex < doubleClickIndex)
  assert.doesNotMatch(source.slice(dateFunctionStart, doubleClickIndex), /keyboard\.press\("F2"\)/)
})

test('Released Bulk writes each matched data-row editor and never routes dates through header inputs', () => {
  const dateDispatcherStart = source.indexOf('async function editReleasedBulkDateCell')
  const dateDispatcherEnd = source.indexOf('async function editReleasedBulkBatchDateCell', dateDispatcherStart)
  const dispatcher = source.slice(dateDispatcherStart, dateDispatcherEnd)

  assert.match(dispatcher, /return editReleasedBulkInlineDateCell/)
  assert.doesNotMatch(dispatcher, /editReleasedBulkBatchDateCell\(/)
  assert.match(source, /one PO can expand to N worksheet rows/)
})

test('Released Bulk prioritizes delay dropdowns before date editors', () => {
  const dropdownBranchIndex = source.indexOf('if (shouldForceReleasedBulkDropdownSelection(header))')
  const dateBranchIndex = source.indexOf('if (isReleasedBulkDateHeader(header))', dropdownBranchIndex)

  assert.notEqual(dropdownBranchIndex, -1)
  assert.notEqual(dateBranchIndex, -1)
  assert.ok(dropdownBranchIndex < dateBranchIndex)
  assert.match(source, /Released Bulk dropdown selection did not stick/)
})
