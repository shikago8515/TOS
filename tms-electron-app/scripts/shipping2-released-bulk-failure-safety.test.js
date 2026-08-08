const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const test = require('node:test')

const appRoot = path.join(__dirname, '..', 'automation-apps', 'shipping-automation-demo')
const releasedPath = path.join(appRoot, 'shipping2-released-bulk.mjs')
const serverPath = path.join(appRoot, 'server.mjs')
const releasedSource = readFileSync(releasedPath, 'utf8')
const serverSource = readFileSync(serverPath, 'utf8')

test('Released Bulk reminder tells users that failed PO rows are unchecked and browser closing is manual', async () => {
  const { buildReleasedBulkReminderCopy } = await import(pathToFileURL(releasedPath).href)
  const failureCopy = buildReleasedBulkReminderCopy({
    mode: 'failure',
    poCount: 12,
    updatedRowCount: 10,
    failedRowCount: 2,
  })
  const successCopy = buildReleasedBulkReminderCopy({
    mode: 'success',
    poCount: 12,
    updatedRowCount: 12,
    failedRowCount: 0,
  })
  const unsafeFailureCopy = buildReleasedBulkReminderCopy({
    mode: 'failure',
    poCount: 12,
    updatedRowCount: 10,
    failedRowCount: 2,
    deselectionFailedCount: 1,
  })

  assert.match(failureCopy.body, /失败 PO 已立即取消勾选/)
  assert.match(failureCopy.hint, /右上角 × 关闭/)
  assert.match(failureCopy.hint, /不会计时或自动关闭/)
  assert.match(successCopy.hint, /右上角 × 关闭/)
  assert.match(unsafeFailureCopy.body, /1 个失败 PO 未能取消勾选/)
  assert.match(unsafeFailureCopy.hint, /请勿点击 Save/)
  assert.equal('closeLabel' in failureCopy, false)
  assert.equal('closeLabel' in successCopy, false)
})

test('Released Bulk failed row is unchecked immediately and no close button remains in the reminder', () => {
  const cellFailureStart = releasedSource.indexOf('// A failed row must stop participating in Save immediately.')
  const immediateDeselect = releasedSource.indexOf(
    'deselectionResult = await safelyDeselectReleasedBulkWorksheetRowByPo',
    cellFailureStart,
  )
  const stopEditing = releasedSource.indexOf('break;', immediateDeselect)

  assert.notEqual(cellFailureStart, -1)
  assert.notEqual(immediateDeselect, -1)
  assert.notEqual(stopEditing, -1)
  assert.ok(cellFailureStart < immediateDeselect)
  assert.ok(immediateDeselect < stopEditing)
  assert.match(releasedSource, /checkbox\.uncheck\(\{ force: true \}\)/)
  assert.match(releasedSource, /Released Bulk failed PO \$\{targetPoNo\} checkbox stayed selected/)
  assert.doesNotMatch(releasedSource, /tos-released-bulk-close-without-save/)
  assert.doesNotMatch(releasedSource, /const closeButton = document\.createElement\("button"\)/)
})

test('Released Bulk waits without a timer and finishes only after the user closes the browser', () => {
  assert.match(releasedSource, /waitForFunction\([\s\S]*\{ timeout: 0 \}\)/)
  assert.match(releasedSource, /page\.waitForEvent\("close", \{ timeout: 0 \}\)/)
  assert.doesNotMatch(releasedSource, /30 \* 60 \* 1000/)
  assert.match(releasedSource, /browserClosedByUser: true/)

  assert.match(serverSource, /const releasedBulkBrowserClosedByUser = shipping2BulkType === "released"/)
  assert.match(serverSource, /hasPageLifecycleEnded\(page, lifecycle\) && !releasedBulkBrowserClosedByUser/)
  assert.match(serverSource, /if \(!releasedBulkBrowserClosedByUser\) \{\s*await page\.screenshot/)
})
