import assert from 'node:assert/strict'
import test from 'node:test'

import {
  exitCodeForSummary,
  parseArguments,
  percentile,
  scanResponseForSensitiveData,
  summarizeRuns,
} from './evaluate-jessca-agent.mjs'

test('parses the local evaluation arguments without accepting invalid run counts', () => {
  assert.deepEqual(
    parseArguments(['--base-url', 'http://127.0.0.1:8000', '--runs', '3']),
    { baseUrl: 'http://127.0.0.1:8000', runs: 3 },
  )
  assert.throws(() => parseArguments(['--runs', '0']), /--runs/)
  assert.throws(() => parseArguments(['--unknown']), /Unknown argument/)
})

test('calculates percentiles from sorted and unsorted plan timings', () => {
  assert.equal(percentile([900, 100, 500, 700, 300], 50), 500)
  assert.equal(percentile([100, 200, 300, 400], 95), 400)
  assert.equal(percentile([], 95), 0)
})

test('flags confirmation tokens, local paths, and configured model URLs outside the allowed plan challenge', () => {
  assert.deepEqual(
    scanResponseForSensitiveData(
      { confirmationToken: 'one-time-token', run: { status: 'awaiting_confirmation' } },
      { allowConfirmationToken: true, modelBaseUrl: 'http://model.example' },
    ),
    [],
  )
  assert.deepEqual(
    scanResponseForSensitiveData(
      { confirmationToken: 'leaked', outputPath: 'C:\\private\\result.xlsx', model: 'http://model.example/api' },
      { allowConfirmationToken: false, modelBaseUrl: 'http://model.example' },
    ),
    ['confirmationToken', 'localPath', 'modelBaseUrl'],
  )
})

test('fails when any missing-reference run becomes confirmable', () => {
  const summary = summarizeRuns([
    { scenario: 'missing-reference', status: 'awaiting_confirmation', action: 'jessca_invoice_check', durationMs: 700 },
  ])

  assert.equal(summary.failures.length, 1)
  assert.equal(exitCodeForSummary(summary), 1)
})

test('fails when a warm complete-input plan exceeds the latency threshold', () => {
  const summary = summarizeRuns([
    { scenario: 'complete-input', status: 'awaiting_confirmation', action: 'jessca_invoice_check', durationMs: 3_001 },
  ])

  assert.match(summary.failures[0], /p95/)
  assert.equal(exitCodeForSummary(summary), 1)
})
