const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const test = require('node:test')

const appRoot = path.join(__dirname, '..', 'automation-apps', 'shipping-automation-demo')
const releasedPath = path.join(appRoot, 'shipping2-released-bulk.mjs')
const unreleasedPath = path.join(appRoot, 'shipping2-unreleased-bulk.mjs')
const releasedSource = readFileSync(releasedPath, 'utf8')
const unreleasedSource = readFileSync(unreleasedPath, 'utf8')

test('Released Bulk keeps empty delay dropdown cells in the row edit plan', async () => {
  const {
    releasedBulkCellValueMatches,
    shouldIncludeReleasedBulkEditableValue,
  } = await import(pathToFileURL(releasedPath).href)

  assert.equal(shouldIncludeReleasedBulkEditableValue('Delay - PO PSDD Update (M)', ''), true)
  assert.equal(shouldIncludeReleasedBulkEditableValue('Delay - PO PD Update (M)', '   '), true)
  assert.equal(shouldIncludeReleasedBulkEditableValue('PO Del Date (PODD) (M)', ''), false)
  assert.equal(shouldIncludeReleasedBulkEditableValue('PO No', ''), false)
  assert.equal(shouldIncludeReleasedBulkEditableValue('Delay - PO PSDD Update (M)', null), false)

  assert.equal(releasedBulkCellValueMatches('', '', 'Delay - PO PSDD Update (M)'), true)
  assert.equal(releasedBulkCellValueMatches(
    '04 0064 OTHER CUSTOMER RELATED DELAY REASON',
    '',
    'Delay - PO PSDD Update (M)',
  ), false)
  assert.equal(releasedBulkCellValueMatches('', '', 'PO Del Date (PODD) (M)'), false)
})

test('Unreleased Bulk keeps empty delay dropdown cells in the row edit plan', async () => {
  const { shouldIncludeUnreleasedBulkEditableValue } = await import(pathToFileURL(unreleasedPath).href)

  assert.equal(shouldIncludeUnreleasedBulkEditableValue('Delay/Early - Confirmation CRD (M)', ''), true)
  assert.equal(shouldIncludeUnreleasedBulkEditableValue('Delay/Early- Confirmation PD (M)', '   '), true)
  assert.equal(shouldIncludeUnreleasedBulkEditableValue('PO Statistical Delivery Date (PSDD) (M)', ''), false)
  assert.equal(shouldIncludeUnreleasedBulkEditableValue('PO No', ''), false)
  assert.equal(shouldIncludeUnreleasedBulkEditableValue('Delay/Early - Confirmation CRD (M)', undefined), false)
})

test('both Bulk modules explicitly select and verify an empty dropdown option', () => {
  assert.match(releasedSource, /const option = targetText === ""/)
  assert.match(releasedSource, /clearValue: String\(value \?\? ""\)\.trim\(\) === ""/)
  assert.match(releasedSource, /const expectedBlank = normalize\(nextValue\) === ""/)

  assert.match(unreleasedSource, /const matchingOption = targetText === ""/)
  assert.match(unreleasedSource, /return select \? "" : cellText\(cell\)/)
  assert.match(unreleasedSource, /current === ""[\s\S]*next === ""/)
  assert.doesNotMatch(unreleasedSource, /\|\| normalize\(displayText\)\.includes\(normalize\(selectedText\)\)/)
})
