const assert = require('node:assert/strict')
const { mkdtemp, rm, writeFile } = require('node:fs/promises')
const os = require('node:os')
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
let workflowModulePromise = null

function loadWorkflowModule() {
  workflowModulePromise ||= import(pathToFileURL(workflowPath).href)
  return workflowModulePromise
}

function immediate() {
  return new Promise((resolve) => setImmediate(resolve))
}

test('500-order simulation keeps six searches parallel, approvals serial, and loses no order', async () => {
  const {
    createPackingManifestApprovalQueue,
    isPackingManifestSearchResultFresh,
    resolvePackingManifestApproval,
    runPackingManifestDownloadWithRetry,
    runPackingManifestWorkerPool,
  } = await loadWorkflowModule()
  const itemCount = 500
  const items = Array.from({ length: itemCount }, (_item, index) => ({
    ordinal: index + 1,
    no: `NO-${String(index + 1).padStart(4, '0')}`,
    poNumber: `PO-${String(index + 1).padStart(6, '0')}`,
  }))
  const approvalQueue = createPackingManifestApprovalQueue()
  const checkpoint = new Map()
  let persistTail = Promise.resolve()
  let activeSearches = 0
  let maxActiveSearches = 0
  let activeApprovals = 0
  let maxActiveApprovals = 0
  let activeCheckpointWrites = 0
  let maxActiveCheckpointWrites = 0
  let workerStarts = 0
  let workerStops = 0
  let totalDownloadAttempts = 0
  let retryCount = 0
  const heapBefore = process.memoryUsage().heapUsed
  const startedAt = Date.now()

  const results = await runPackingManifestWorkerPool({
    items,
    workerCount: 6,
    createWorker: async ({ workerIndex }) => {
      workerStarts += 1
      return { workerIndex }
    },
    processItem: async ({ item }) => {
      activeSearches += 1
      maxActiveSearches = Math.max(maxActiveSearches, activeSearches)
      await immediate()
      const oldFingerprint = `old|${item.ordinal - 1}`
      const currentFingerprint = `current|${item.poNumber}`
      assert.equal(isPackingManifestSearchResultFresh({
        previousResultFingerprint: oldFingerprint,
        currentResultFingerprint: currentFingerprint,
      }), true)
      activeSearches -= 1

      const alreadyApproved = item.ordinal % 5 === 0
      const approval = await resolvePackingManifestApproval({
        page: { no: item.no },
        approvalQueue,
        detectAlreadyApproved: async () => ({
          alreadyApproved,
          source: alreadyApproved ? 'already-approved:reopen-action' : 'approve-action-still-visible',
        }),
        ensureApproval: async () => {
          activeApprovals += 1
          maxActiveApprovals = Math.max(maxActiveApprovals, activeApprovals)
          await immediate()
          activeApprovals -= 1
          return { approved: true, clicked: true, attempts: 1 }
        },
      })
      assert.equal(approval.approved, true)

      let itemAttempts = 0
      const injectTransientFailure = item.ordinal % 17 === 0
      const download = await runPackingManifestDownloadWithRetry(async () => {
        itemAttempts += 1
        totalDownloadAttempts += 1
        if (injectTransientFailure && itemAttempts === 1) {
          throw new Error('Timeout waiting for PDF response')
        }
        return {
          no: item.no,
          poNumber: item.poNumber,
          fileName: `Packing list ${item.no}.pdf`,
        }
      }, {
        onRetry: async () => { retryCount += 1 },
        sleep: async () => {},
      })

      const result = {
        ...download.value,
        ok: true,
        attemptCount: download.attemptCount,
        approvalAlreadyCompleted: Boolean(approval.alreadyApproved),
      }
      const checkpointWrite = persistTail.then(async () => {
        activeCheckpointWrites += 1
        maxActiveCheckpointWrites = Math.max(maxActiveCheckpointWrites, activeCheckpointWrites)
        await immediate()
        checkpoint.set(item.no, result)
        activeCheckpointWrites -= 1
      })
      persistTail = checkpointWrite
      await checkpointWrite
      return result
    },
    disposeWorker: async () => { workerStops += 1 },
  })
  await persistTail

  const elapsedMs = Date.now() - startedAt
  const heapDelta = process.memoryUsage().heapUsed - heapBefore
  assert.equal(results.length, itemCount)
  assert.equal(results.filter((item) => item.ok).length, itemCount)
  assert.equal(new Set(results.map((item) => item.no)).size, itemCount)
  assert.equal(new Set(results.map((item) => item.poNumber)).size, itemCount)
  assert.equal(new Set(results.map((item) => item.fileName)).size, itemCount)
  assert.equal(checkpoint.size, itemCount)
  assert.equal(maxActiveSearches, 6)
  assert.equal(maxActiveApprovals, 1)
  assert.equal(maxActiveCheckpointWrites, 1)
  assert.equal(workerStarts, 6)
  assert.equal(workerStops, 6)
  assert.equal(totalDownloadAttempts, 529)
  assert.equal(retryCount, 29)
  assert.equal(results.filter((item) => item.attemptCount === 2).length, 29)
  assert.equal(approvalQueue.pendingCount, 0)
  assert.ok(elapsedMs < 5000, `500-order simulation took ${elapsedMs}ms`)
  assert.ok(heapDelta < 128 * 1024 * 1024, `heap grew by ${heapDelta} bytes`)
})

test('500-order checkpoint simulation retries only 21 failures and preserves 479 successes', async () => {
  const { preparePackingListAutoDownloadRun } = await loadWorkflowModule()
  const groups = Array.from({ length: 500 }, (_item, index) => ({
    no: `NO-${String(index + 1).padStart(4, '0')}`,
    poNumbers: [`PO-${String(index + 1).padStart(6, '0')}`],
  }))
  const failedNos = new Set(groups
    .filter((_item, index) => (index + 1) % 23 === 0)
    .map((item) => item.no))
  const checkpoint = {
    mode: 'continue',
    items: groups.map((group) => ({
      no: group.no,
      status: failedNos.has(group.no) ? 'failed' : 'success',
    })),
    groupResults: groups.map((group) => failedNos.has(group.no)
      ? { no: group.no, ok: false, error: 'simulated permanent failure' }
      : { no: group.no, ok: true, filePath: `Packing list ${group.no}.pdf` }),
  }
  const downloadDirectory = await mkdtemp(path.join(os.tmpdir(), 'tos-plad-scale-resume-'))

  try {
    const activeRun = { runId: 'scale-retry-failed' }
    const prepared = await preparePackingListAutoDownloadRun({
      activeRun,
      downloadDirectory,
      workbook: {
        groups,
        poNumbers: groups.flatMap((item) => item.poNumbers),
      },
      resumeMode: 'retry-failed',
      checkpoint: { snapshot: checkpoint },
    })

    assert.equal(failedNos.size, 21)
    assert.equal(prepared.groups.length, 21)
    assert.equal(prepared.skippedGroupResults.length, 479)
    assert.deepEqual(new Set(prepared.groups.map((item) => item.no)), failedNos)
    assert.equal(activeRun.progress.pendingGroupCount, 21)
    assert.equal(activeRun.progress.skippedGroupCount, 479)

    const recovered = prepared.groups.map((group) => ({
      no: group.no,
      ok: true,
      filePath: `Packing list ${group.no}.pdf`,
    }))
    const merged = [...prepared.skippedGroupResults, ...recovered]
    assert.equal(merged.length, 500)
    assert.equal(merged.filter((item) => item.ok).length, 500)
    assert.equal(new Set(merged.map((item) => item.no)).size, 500)
    assert.equal(new Set(merged.map((item) => item.filePath)).size, 500)
  } finally {
    await rm(downloadDirectory, { recursive: true, force: true })
  }
})

test('inconsistent 4-order and 500-order checkpoints conservatively rerun the missing result', async () => {
  const { preparePackingListAutoDownloadRun } = await loadWorkflowModule()
  const downloadDirectory = await mkdtemp(path.join(os.tmpdir(), 'tos-plad-inconsistent-resume-'))

  try {
    for (const itemCount of [4, 500]) {
      const groups = Array.from({ length: itemCount }, (_item, index) => ({
        no: `NO-${String(index + 1).padStart(4, '0')}`,
        poNumbers: [`PO-${String(index + 1).padStart(6, '0')}`],
      }))
      const missingGroup = groups.at(-1)
      const checkpoint = {
        mode: 'continue',
        items: groups.map((group) => ({ no: group.no, status: 'success' })),
        groupResults: groups.slice(0, -1).map((group) => ({
          no: group.no,
          ok: true,
          filePath: `Packing list ${group.no}.pdf`,
        })),
      }
      const workbook = {
        groups,
        poNumbers: groups.flatMap((item) => item.poNumbers),
      }

      for (const resumeMode of ['continue', 'retry-failed']) {
        const activeRun = { runId: `inconsistent-${itemCount}-${resumeMode}` }
        const prepared = await preparePackingListAutoDownloadRun({
          activeRun,
          downloadDirectory,
          workbook,
          resumeMode,
          checkpoint: { snapshot: checkpoint },
        })

        assert.deepEqual(prepared.groups.map((item) => item.no), [missingGroup.no])
        assert.equal(prepared.skippedGroupResults.length, itemCount - 1)
        assert.equal(prepared.groups.length + prepared.skippedGroupResults.length, itemCount)
        assert.equal(activeRun.progress.pendingGroupCount, 1)
        assert.equal(activeRun.progress.skippedGroupCount, itemCount - 1)
      }
    }
  } finally {
    await rm(downloadDirectory, { recursive: true, force: true })
  }
})

test('each item exhausts its internal retry before it is recorded and requeued at the tail', async () => {
  const {
    runPackingManifestDownloadWithRetry,
    runPackingManifestWorkerPool,
  } = await loadWorkflowModule()
  const groupStarts = []
  const internalAttemptCounts = new Map()
  const requeues = []

  const results = await runPackingManifestWorkerPool({
    items: [{ no: 'A' }, { no: 'B' }, { no: 'D' }],
    maxItemAttempts: 2,
    workerCount: 1,
    processItem: async ({ item, itemAttempt }) => {
      groupStarts.push(`${item.no}:${itemAttempt}`)
      let internalAttempts = 0
      try {
        await runPackingManifestDownloadWithRetry(async () => {
          internalAttempts += 1
          const firstWholeItemAttemptFails = item.no === 'A' && itemAttempt === 1
          const permanentFailure = item.no === 'D'
          if (firstWholeItemAttemptFails || permanentFailure) {
            throw new Error(`PDF download timed out for simulated ${item.no} internal failure`)
          }
          return { ok: true }
        }, { sleep: async () => {} })
        internalAttemptCounts.set(`${item.no}:${itemAttempt}`, internalAttempts)
        return { no: item.no, ok: true, itemAttempt }
      } catch (error) {
        internalAttemptCounts.set(`${item.no}:${itemAttempt}`, internalAttempts)
        return { no: item.no, ok: false, itemAttempt, error: error.message }
      }
    },
    shouldRetryItem: ({ result }) => !result.ok,
    onItemRetry: ({ item, itemAttempt, nextItemAttempt }) => {
      requeues.push(`${item.no}:${itemAttempt}->${nextItemAttempt}`)
    },
  })

  assert.deepEqual(groupStarts, ['A:1', 'B:1', 'D:1', 'A:2', 'D:2'])
  assert.equal(internalAttemptCounts.get('A:1'), 2)
  assert.equal(internalAttemptCounts.get('A:2'), 1)
  assert.equal(internalAttemptCounts.get('D:1'), 2)
  assert.equal(internalAttemptCounts.get('D:2'), 2)
  assert.deepEqual(requeues, ['A:1->2', 'D:1->2'])
  assert.equal(results.find((item) => item.no === 'A').ok, true)
  assert.equal(results.find((item) => item.no === 'B').ok, true)
  assert.equal(results.find((item) => item.no === 'D').ok, false)
  assert.equal(results.find((item) => item.no === 'D').itemAttempt, 2)
})

test('500-item tail-requeue pressure run preserves one final result per item', async () => {
  const { runPackingManifestWorkerPool } = await loadWorkflowModule()
  const items = Array.from({ length: 500 }, (_item, index) => ({
    no: `NO-${String(index + 1).padStart(4, '0')}`,
    ordinal: index + 1,
  }))
  let processCount = 0
  let requeueCount = 0

  const results = await runPackingManifestWorkerPool({
    items,
    maxItemAttempts: 2,
    workerCount: 6,
    processItem: async ({ item, itemAttempt }) => {
      processCount += 1
      await immediate()
      const firstAttemptFailure = item.ordinal % 10 === 0 && itemAttempt === 1
      const permanentFailure = item.ordinal % 50 === 0
      return {
        no: item.no,
        ok: !(firstAttemptFailure || permanentFailure),
        itemAttempt,
      }
    },
    shouldRetryItem: ({ result }) => !result.ok,
    onItemRetry: async () => { requeueCount += 1 },
  })

  assert.equal(results.length, 500)
  assert.equal(new Set(results.map((item) => item.no)).size, 500)
  assert.equal(results.filter((item) => item.ok).length, 490)
  assert.equal(results.filter((item) => !item.ok).length, 10)
  assert.equal(results.filter((item) => item.itemAttempt === 2).length, 50)
  assert.equal(requeueCount, 50)
  assert.equal(processCount, 550)
})

test('500 successful PDFs survive incremental checkpoint retries and receive final acknowledgement', async () => {
  const { persistPackingListAutoDownloadCheckpoint } = await loadWorkflowModule()
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tos-plad-checkpoint-pressure-'))
  const pdfPath = path.join(directory, 'packing-list.pdf')
  await writeFile(pdfPath, Buffer.from('%PDF-1.7\ncheckpoint-pressure'))
  const groups = Array.from({ length: 500 }, (_item, index) => ({
    no: `NO-${String(index + 1).padStart(4, '0')}`,
    poNumbers: [`PO-${String(index + 1).padStart(6, '0')}`],
  }))
  const groupResults = []
  const requestAttempts = new Map()
  const archivedPdfKeys = new Set()
  let successfulWrites = 0
  let injectedFailures = 0

  const checkpointFetch = async (_url, init) => {
    const payload = JSON.parse(String(init.body || '{}'))
    const no = String(payload.groupResult?.no || 'final')
    const attempt = (requestAttempts.get(no) || 0) + 1
    requestAttempts.set(no, attempt)
    const ordinal = Number(no.replace(/\D/g, ''))
    if (no !== 'final' && ordinal % 37 === 0 && attempt === 1) {
      injectedFailures += 1
      return new Response('temporary MinIO gateway error', { status: 503 })
    }

    successfulWrites += 1
    const storedFiles = (payload.files || []).map((file, index) => {
      if (file.fileRole === 'packing_list_pdf') archivedPdfKeys.add(file.idempotencyKey)
      return {
        id: successfulWrites * 10 + index,
        fileRole: file.fileRole,
        objectKey: `packing-list/${file.idempotencyKey}`,
        downloadPath: `/api/automation/run-files/${successfulWrites * 10 + index}/download`,
      }
    })
    const checkpoint = payload.checkpoint || {}
    return new Response(JSON.stringify({
      ok: true,
      storedFiles,
      batch: {
        totalCount: checkpoint.totalCount || 0,
        completedCount: checkpoint.completedCount || 0,
        failedCount: checkpoint.failedCount || 0,
        checkpoint,
      },
    }), {
      headers: { 'Content-Type': 'application/json' },
      status: 200,
    })
  }
  const options = {
    activeRun: { runId: 'checkpoint-pressure-run' },
    checkpoint: {
      enabled: true,
      backendBaseUrl: 'http://storage.test',
      batchId: 'checkpoint-pressure-batch',
      attemptId: 'checkpoint-pressure-attempt',
      runId: 'checkpoint-pressure-run',
      fetch: checkpointFetch,
      retryDelayMs: 0,
    },
  }

  try {
    for (const group of groups) {
      const groupResult = {
        no: group.no,
        poNumbers: group.poNumbers,
        successfulPoNumber: group.poNumbers[0],
        ok: true,
        fileName: `Packing list ${group.no}.pdf`,
        filePath: pdfPath,
      }
      groupResults.push(groupResult)
      const persisted = await persistPackingListAutoDownloadCheckpoint(options, {
        allGroups: groups,
        groupResult,
        groupResults: [...groupResults],
        status: 'running',
        message: `processed ${groupResults.length}/500`,
      })
      assert.equal(persisted.ok, true)
    }

    const finalResult = {
      ok: true,
      totalPackingListCount: 500,
      downloadedPackingListCount: 500,
      failedPackingListCount: 0,
      groupResults,
    }
    const finalPersistence = await persistPackingListAutoDownloadCheckpoint(options, {
      allGroups: groups,
      groupResults,
      result: finalResult,
      status: 'success',
      message: '500/500 complete',
    })

    assert.equal(finalPersistence.ok, true)
    assert.equal(finalPersistence.pendingCount, 0)
    assert.equal(finalPersistence.persistedPdfCount, 500)
    assert.equal(archivedPdfKeys.size, 500)
    assert.equal(injectedFailures, 13)
    assert.equal(finalPersistence.totalRetries, 13)
    assert.equal(successfulWrites, 501)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
