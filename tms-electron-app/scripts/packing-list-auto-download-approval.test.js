const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { pathToFileURL } = require('node:url')

const workflowPath = path.join(
  __dirname,
  '..',
  'automation-apps',
  'shipping-automation-demo',
  'modules',
  'packing-list-auto-download',
  'workflow.mjs',
)
const workflowSource = fs.readFileSync(workflowPath, 'utf8')

test('Packing List approval accepts either an Ok confirmation or a completed direct approval', () => {
  const downloadSection = getFunctionSection(
    'downloadPackingManifestPdfForGroup',
    'ensurePackingManifestApproval',
  )
  const ensureSection = getFunctionSection(
    'ensurePackingManifestApproval',
    'waitForPackingManifestApprovalVerified',
  )
  const confirmationSection = getFunctionSection(
    'confirmPackingManifestApprovalIfNeeded',
    'detectPackingManifestApprovalCompletedWithoutOk',
  )

  assert.match(downloadSection, /ensurePackingManifestApproval\(downloadPage, config\)/)
  assert.match(downloadSection, /if \(!approvalResult\.approved\)/)
  assert.match(ensureSection, /const maxAttempts = 3/)
  assert.match(ensureSection, /waitForPackingManifestApprovalVerified\(page, config\)/)
  assert.match(ensureSection, /alreadyApproved: true/)
  assert.match(confirmationSection, /detectPackingManifestApprovalCompletedWithoutOk\(page\)/)
  assert.match(confirmationSection, /required: false/)
  assert.match(confirmationSection, /approval-completed-without-ok/)
})

test('direct approval detection rejects a visible approval action or confirmation dialog', () => {
  const directApprovalSection = getFunctionSection(
    'detectPackingManifestApprovalCompletedWithoutOk',
    'clickPackingManifestApproveButtonInRoot',
  )

  assert.match(directApprovalSection, /!approvalActionVisible/)
  assert.match(directApprovalSection, /!approvalDialogVisible/)
  assert.match(directApprovalSection, /approvedStatusVisible \|\| detailReady/)
  assert.match(directApprovalSection, /genericOkVisible/)
  assert.match(directApprovalSection, /approve-action-still-visible/)
})

test('concurrent Packing List workers serialize approval while retaining parallel search', () => {
  const concurrentSection = getFunctionSection(
    'processPackingManifestGroupsWithConcurrency',
    'reportPackingManifestGroupBatchProgress',
  )
  const processSection = getFunctionSection(
    'processPackingManifestGroup',
    'persistPackingListAutoDownloadCheckpoint',
  )
  const downloadSection = getFunctionSection(
    'downloadPackingManifestPdfForGroup',
    'ensurePackingManifestApproval',
  )
  const approvalClickSection = getFunctionSection(
    'clickPackingManifestApproveButtonInRoot',
    'clickPackingManifestApprovalOkButtonInRoot',
  )

  assert.match(concurrentSection, /const approvalQueue = createPackingManifestApprovalQueue\(\)/)
  assert.match(concurrentSection, /approvalQueue,/)
  assert.match(processSection, /approvalQueue,/)
  assert.match(downloadSection, /approvalQueue\?\.runExclusive/)
  assert.match(workflowSource, /function createPackingManifestApprovalQueue\(\)/)
  assert.match(workflowSource, /queueWaitMs: Date\.now\(\) - queuedAt/)
  assert.match(approvalClickSection, /root\.getByRole\("button", \{ name: \/\^Approve\$\/i \}\)/)
  assert.match(approvalClickSection, /await locator\.click\(\{ timeout: 3500 \}\)/)
  assert.match(approvalClickSection, /approve-playwright-click/)
})

test('approval queue executes six competing approval tasks one at a time', async () => {
  const workflowModule = await import(pathToFileURL(workflowPath).href)
  const queue = workflowModule.createPackingManifestApprovalQueue()
  let activeCount = 0
  let maxActiveCount = 0
  const started = []
  const completed = []

  const results = await Promise.all(Array.from({ length: 6 }, (_item, index) => (
    queue.runExclusive(async () => {
      started.push(index)
      activeCount += 1
      maxActiveCount = Math.max(maxActiveCount, activeCount)
      await new Promise((resolve) => setTimeout(resolve, 4))
      activeCount -= 1
      completed.push(index)
      return { index }
    })
  )))

  assert.equal(maxActiveCount, 1)
  assert.deepEqual(started, [0, 1, 2, 3, 4, 5])
  assert.deepEqual(completed, [0, 1, 2, 3, 4, 5])
  assert.deepEqual(results.map((item) => item.index), [0, 1, 2, 3, 4, 5])
  assert.ok(results.slice(1).every((item) => item.queueWaitMs > 0))
})

test('large batches clean transient pages and stop at checkpoint when the login expires', () => {
  const processSection = getFunctionSection(
    'processPackingManifestGroup',
    'persistPackingListAutoDownloadCheckpoint',
  )
  const downloadSection = getFunctionSection(
    'downloadPackingManifestPdfForGroup',
    'ensurePackingManifestApproval',
  )

  assert.match(processSection, /let attemptDetailPage = null/)
  assert.match(processSection, /isPackingManifestSessionExpiredError\(message\)/)
  assert.match(processSection, /attemptDetailPage\.close\(\)/)
  assert.match(downloadSection, /let popup = null/)
  assert.match(downloadSection, /popup\.close\(\)/)
  assert.match(workflowSource, /function isPackingManifestSessionExpiredError\(message\)/)
})

function getFunctionSection(startName, nextName) {
  const start = workflowSource.indexOf(`async function ${startName}`)
  const end = workflowSource.indexOf(`async function ${nextName}`, start + 1)
  assert.notEqual(start, -1, `${startName} must exist`)
  assert.notEqual(end, -1, `${nextName} must exist after ${startName}`)
  return workflowSource.slice(start, end)
}
