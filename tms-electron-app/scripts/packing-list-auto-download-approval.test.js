const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const workflowSource = fs.readFileSync(
  path.join(
    __dirname,
    '..',
    'automation-apps',
    'shipping-automation-demo',
    'modules',
    'packing-list-auto-download',
    'workflow.mjs',
  ),
  'utf8',
)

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

function getFunctionSection(startName, nextName) {
  const start = workflowSource.indexOf(`async function ${startName}`)
  const end = workflowSource.indexOf(`async function ${nextName}`, start + 1)
  assert.notEqual(start, -1, `${startName} must exist`)
  assert.notEqual(end, -1, `${nextName} must exist after ${startName}`)
  return workflowSource.slice(start, end)
}
