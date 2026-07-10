const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const source = readFileSync(path.join(
  __dirname,
  '..',
  'automation-apps',
  'shipping-automation-demo',
  'shipping2-released-bulk.mjs',
), 'utf8')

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
