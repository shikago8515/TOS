const assert = require('node:assert/strict')
const path = require('node:path')
const test = require('node:test')
const { performance } = require('node:perf_hooks')
const { pathToFileURL } = require('node:url')

const checkpointModulePath = path.join(
  __dirname,
  '..',
  'automation-apps',
  'microsoft-login-n8n-demo',
  'shared',
  'po-decision-batch-checkpoint.mjs'
)

for (const rowCount of [100, 1000]) {
  test(`PO decision batch state survives crash/resume for ${rowCount} rows`, async () => {
    const checkpoint = await import(pathToFileURL(checkpointModulePath).href)
    const entries = buildEntries(rowCount, 5)
    const heapBefore = process.memoryUsage().heapUsed
    const startedAt = performance.now()

    const groups = checkpoint.groupPoDecisionEntries(entries)
    const state = checkpoint.createPoDecisionCheckpointState(entries, normalizeDecision)
    const crashAfterCaseCount = Math.floor(groups.length * 0.6)

    for (const group of groups.slice(0, crashAfterCaseCount)) {
      checkpoint.markPoDecisionCaseCheckpointComplete(
        state,
        group,
        'network-mutation',
        normalizeDecision
      )
      JSON.parse(JSON.stringify(state))
    }

    const persistedSnapshot = JSON.parse(JSON.stringify(state))
    assert.equal(
      checkpoint.isPoDecisionCheckpointStateValid(persistedSnapshot, state.fingerprint),
      true
    )

    const skippedGroups = groups.filter((group) =>
      checkpoint.isPoDecisionCaseCheckpointComplete(
        persistedSnapshot,
        group,
        normalizeDecision
      )
    )
    const remainingGroups = groups.filter((group) =>
      !checkpoint.isPoDecisionCaseCheckpointComplete(
        persistedSnapshot,
        group,
        normalizeDecision
      )
    )
    assert.equal(skippedGroups.length, crashAfterCaseCount)
    assert.equal(remainingGroups.length, groups.length - crashAfterCaseCount)

    for (const group of remainingGroups) {
      checkpoint.markPoDecisionCaseCheckpointComplete(
        persistedSnapshot,
        group,
        'network-mutation',
        normalizeDecision
      )
    }

    const completedRows = groups.reduce((sum, group) => {
      const complete = checkpoint.isPoDecisionCaseCheckpointComplete(
        persistedSnapshot,
        group,
        normalizeDecision
      )
      return sum + (complete ? group.entries.length : 0)
    }, 0)
    const elapsedMs = performance.now() - startedAt
    const heapDeltaMb = Math.max(0, process.memoryUsage().heapUsed - heapBefore) / 1024 / 1024
    const checkpointBytes = Buffer.byteLength(JSON.stringify(persistedSnapshot))

    assert.equal(completedRows, rowCount)
    assert.ok(elapsedMs < 5000, `state processing took ${elapsedMs.toFixed(1)}ms`)
    assert.ok(heapDeltaMb < 128, `heap grew by ${heapDeltaMb.toFixed(1)}MB`)
    console.log(JSON.stringify({
      type: 'po-decision-scale-result',
      rowCount,
      caseCount: groups.length,
      simulatedCrashAfterCases: crashAfterCaseCount,
      resumedSkippedCases: skippedGroups.length,
      resumedRemainingCases: remainingGroups.length,
      completedRows,
      elapsedMs: Number(elapsedMs.toFixed(3)),
      heapDeltaMb: Number(heapDeltaMb.toFixed(3)),
      checkpointBytes,
    }))
  })
}

test('PO decision checkpoint fingerprint changes when one requested decision changes', async () => {
  const checkpoint = await import(pathToFileURL(checkpointModulePath).href)
  const entries = buildEntries(100, 5)
  const original = checkpoint.createPoDecisionBatchFingerprint(entries, normalizeDecision)
  const modified = entries.map((entry) => ({ ...entry }))
  modified[57].decision = modified[57].decision === 'Reject' ? 'Resolved' : 'Reject'
  const changed = checkpoint.createPoDecisionBatchFingerprint(modified, normalizeDecision)

  assert.notEqual(changed, original)
})

test('1000-row batch retries only injected failed Cases', async () => {
  const checkpoint = await import(pathToFileURL(checkpointModulePath).href)
  const entries = buildEntries(1000, 5)
  const groups = checkpoint.groupPoDecisionEntries(entries)
  const state = checkpoint.createPoDecisionCheckpointState(entries, normalizeDecision)
  const injectedFailedCases = new Set(
    groups.filter((_, index) => (index + 1) % 17 === 0).map((group) => group.caseNumber)
  )

  for (const group of groups) {
    if (!injectedFailedCases.has(group.caseNumber)) {
      checkpoint.markPoDecisionCaseCheckpointComplete(
        state,
        group,
        'network-mutation',
        normalizeDecision
      )
    }
  }

  const retryGroups = groups.filter((group) =>
    !checkpoint.isPoDecisionCaseCheckpointComplete(state, group, normalizeDecision)
  )
  assert.deepEqual(
    retryGroups.map((group) => group.caseNumber),
    [...injectedFailedCases]
  )
  assert.equal(retryGroups.length, 11)
  assert.equal(retryGroups.reduce((sum, group) => sum + group.entries.length, 0), 55)

  for (const group of retryGroups) {
    checkpoint.markPoDecisionCaseCheckpointComplete(
      state,
      group,
      'network-mutation',
      normalizeDecision
    )
  }
  assert.equal(
    groups.every((group) =>
      checkpoint.isPoDecisionCaseCheckpointComplete(state, group, normalizeDecision)
    ),
    true
  )
})

function buildEntries(rowCount, rowsPerCase) {
  return Array.from({ length: rowCount }, (_, index) => ({
    rowIndex: index + 2,
    caseNumber: `GTS-SCALE-${String(Math.floor(index / rowsPerCase) + 1).padStart(5, '0')}`,
    po: String(9000000000 + index).padStart(10, '0'),
    decision: index % 3 === 0 ? 'Resolved' : 'Reject',
  }))
}

function normalizeDecision(value) {
  const normalized = String(value || '').trim().toLowerCase()
  return ['accept', 'resolve', 'resolved'].includes(normalized) ? 'Resolved' : 'Reject'
}
