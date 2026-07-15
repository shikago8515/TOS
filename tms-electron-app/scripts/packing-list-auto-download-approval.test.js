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
let workflowModulePromise = null

function loadWorkflowModule() {
  workflowModulePromise ||= import(pathToFileURL(workflowPath).href)
  return workflowModulePromise
}

test('Reopen or Approved status is required for the already-approved fast path', async () => {
  const {
    isPackingManifestApprovalStateAlreadyApproved,
    isPackingManifestApprovalStateCompleted,
  } = await loadWorkflowModule()

  assert.equal(isPackingManifestApprovalStateAlreadyApproved({ reopenActionVisible: true }), true)
  assert.equal(isPackingManifestApprovalStateAlreadyApproved({ approvalHistoryVisible: true }), false)
  assert.equal(isPackingManifestApprovalStateAlreadyApproved({ approvedStatusVisible: true }), true)
  assert.equal(isPackingManifestApprovalStateAlreadyApproved({
    approvalActionVisible: true,
    reopenActionVisible: true,
  }), false)
  assert.equal(isPackingManifestApprovalStateAlreadyApproved({
    approvalActionVisible: true,
    approvalHistoryVisible: true,
  }), false)
  assert.equal(isPackingManifestApprovalStateAlreadyApproved({
    approvalDialogVisible: true,
    approvalHistoryVisible: true,
  }), false)
  assert.equal(isPackingManifestApprovalStateAlreadyApproved({ detailReady: true }), false)
  assert.equal(isPackingManifestApprovalStateCompleted({ detailReady: true }), false)
  assert.equal(isPackingManifestApprovalStateCompleted({
    approvedStatusVisible: true,
    approvalActionVisible: false,
    approvalDialogVisible: false,
  }), true)
})

test('already-approved fast path bypasses the serialized Approve and OK queue', async () => {
  const { resolvePackingManifestApproval } = await loadWorkflowModule()
  let queueCalls = 0
  let ensureCalls = 0
  const clock = [100, 112]

  const result = await resolvePackingManifestApproval({
    page: { id: 'detail-page' },
    detectAlreadyApproved: async () => ({
      alreadyApproved: true,
      source: 'already-approved:reopen-action',
    }),
    ensureApproval: async () => {
      ensureCalls += 1
      return { approved: false }
    },
    approvalQueue: {
      async runExclusive(task) {
        queueCalls += 1
        return task()
      },
    },
    now: () => clock.shift(),
  })

  assert.equal(result.approved, true)
  assert.equal(result.alreadyApproved, true)
  assert.equal(result.clicked, false)
  assert.equal(result.approvalDurationMs, 12)
  assert.equal(queueCalls, 0)
  assert.equal(ensureCalls, 0)
})

test('unapproved detail enters the approval queue exactly once', async () => {
  const { resolvePackingManifestApproval } = await loadWorkflowModule()
  let queueCalls = 0
  let ensureCalls = 0

  const result = await resolvePackingManifestApproval({
    page: { id: 'detail-page' },
    detectAlreadyApproved: async () => ({ alreadyApproved: false }),
    ensureApproval: async () => {
      ensureCalls += 1
      return { approved: true, clicked: true, attempts: 1 }
    },
    approvalQueue: {
      async runExclusive(task) {
        queueCalls += 1
        return task()
      },
    },
  })

  assert.equal(result.approved, true)
  assert.equal(result.clicked, true)
  assert.equal(queueCalls, 1)
  assert.equal(ensureCalls, 1)
})

test('approval queue executes competing approval tasks one at a time', async () => {
  const { createPackingManifestApprovalQueue } = await loadWorkflowModule()
  const queue = createPackingManifestApprovalQueue()
  let activeCount = 0
  let maxActiveCount = 0
  const started = []
  const completed = []

  const results = await Promise.all(Array.from({ length: 12 }, (_item, index) => (
    queue.runExclusive(async () => {
      started.push(index)
      activeCount += 1
      maxActiveCount = Math.max(maxActiveCount, activeCount)
      await new Promise((resolve) => setTimeout(resolve, 2))
      activeCount -= 1
      completed.push(index)
      return { index }
    })
  )))

  assert.equal(maxActiveCount, 1)
  assert.deepEqual(started, Array.from({ length: 12 }, (_item, index) => index))
  assert.deepEqual(completed, Array.from({ length: 12 }, (_item, index) => index))
  assert.deepEqual(results.map((item) => item.index), Array.from({ length: 12 }, (_item, index) => index))
  assert.ok(results.every((item) => item.approvalExecutionMs >= 0))
  assert.ok(results.slice(1).every((item) => item.queueWaitMs > 0))
  assert.equal(queue.pendingCount, 0)
})

test('download refuses PDF when approval is not verified and cleans transient pages', () => {
  const processSection = getFunctionSection(
    'processPackingManifestGroup',
    'persistPackingListAutoDownloadCheckpoint',
  )
  const downloadSection = getFunctionSection(
    'downloadPackingManifestPdfForGroup',
    'ensurePackingManifestApproval',
  )

  assert.match(downloadSection, /resolvePackingManifestApproval\(/)
  assert.match(downloadSection, /if \(!approvalResult\.approved\)/)
  assert.match(downloadSection, /let popup = null/)
  assert.match(downloadSection, /popup\.close\(\)/)
  assert.match(processSection, /let attemptDetailPage = null/)
  assert.match(processSection, /isPackingManifestSessionExpiredError\(message\)/)
  assert.match(processSection, /attemptDetailPage\.close\(\)/)
})

function getFunctionSection(startName, nextName) {
  const start = workflowSource.indexOf(`function ${startName}(`)
  const end = workflowSource.indexOf(`function ${nextName}(`, start + 1)
  assert.notEqual(start, -1, `${startName} must exist`)
  assert.notEqual(end, -1, `${nextName} must exist after ${startName}`)
  return workflowSource.slice(start, end)
}
