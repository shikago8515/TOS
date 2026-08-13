import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { tmpdir } from 'node:os'

import {
  evaluateJesscaAgent,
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

test('detects embedded local paths and case-insensitive model base URLs without flagging an approved download route', () => {
  assert.deepEqual(
    scanResponseForSensitiveData(
      { message: '本机路径：C:\\private\\result.xlsx' },
    ),
    ['localPath'],
  )
  assert.deepEqual(
    scanResponseForSensitiveData(
      { trace: '[\\\\server\\share\\result.xlsx]' },
    ),
    ['localPath'],
  )
  assert.deepEqual(
    scanResponseForSensitiveData(
      { message: '本机路径：/var/private/result.xlsx' },
    ),
    ['localPath'],
  )
  assert.deepEqual(
    scanResponseForSensitiveData(
      { trace: 'file:///C:/private/result.xlsx' },
    ),
    ['localPath'],
  )
  assert.deepEqual(
    scanResponseForSensitiveData(
      { resultDownloadPath: '/api/agent/jessca/runs/0123456789abcdef0123456789abcdef/download' },
    ),
    [],
  )
  assert.deepEqual(
    scanResponseForSensitiveData(
      { model: 'HTTP://MODEL.EXAMPLE/api/v1' },
      { modelBaseUrl: 'http://Model.Example/Api/' },
    ),
    ['modelBaseUrl'],
  )
  assert.deepEqual(
    scanResponseForSensitiveData(
      { message: 'failed at HTTP://MODEL.EXAMPLE/api/v1 after retry' },
      { modelBaseUrl: 'http://model.example/API/' },
    ),
    ['modelBaseUrl'],
  )
  assert.deepEqual(
    scanResponseForSensitiveData(
      { model: 'model=http://model.example/api.' },
      { modelBaseUrl: 'http://model.example/api' },
    ),
    ['modelBaseUrl'],
  )
  for (const suffix of ['。', '，', '）', '】']) {
    assert.deepEqual(
      scanResponseForSensitiveData(
        { message: `model=http://model.example/api${suffix}` },
        { modelBaseUrl: 'http://model.example/api' },
      ),
      ['modelBaseUrl'],
      `expected Unicode suffix ${suffix} to terminate the URL candidate`,
    )
  }
  assert.deepEqual(scanResponseForSensitiveData({ message: 'the API does not call /confirm' }), [])
})

test('fails when any missing-reference run becomes confirmable', () => {
  const summary = summarizeRuns([
    {
      scenario: 'missing-reference',
      status: 'awaiting_confirmation',
      action: 'jessca_invoice_check',
      durationMs: 700,
      responseFindings: ['localPath'],
    },
  ])

  assert.equal(summary.invalidPlans, 1)
  assert.equal(summary.failures.length, 2)
  assert.equal(exitCodeForSummary(summary), 1)
})

test('fails when a warm complete-input plan exceeds the latency threshold', () => {
  const summary = summarizeRuns([
    { scenario: 'complete-input', status: 'awaiting_confirmation', action: 'jessca_invoice_check', durationMs: 3_001 },
  ])

  assert.match(summary.failures[0], /p95/)
  assert.equal(exitCodeForSummary(summary), 1)
})

test('keeps warmup and health findings out of run totals while failing safely and never confirming', async () => {
  let runCounter = 0
  const calls = []
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, method: options.method ?? 'GET' })
    if (url.endsWith('/health')) return jsonResponse({ reachable: true })
    if (url.endsWith('/runs')) {
      runCounter += 1
      return jsonResponse({
        runId: runCounter === 1 ? 'warmup0000000000000000000000000000' : `${runCounter}`.padStart(32, '0'),
        ...(runCounter === 1 ? { trace: 'C:\\private\\warmup.xlsx' } : {}),
      })
    }
    const missingReference = runCounter > 3
    return jsonResponse({
      run: {
        status: missingReference ? 'blocked' : 'awaiting_confirmation',
        plan: { action: 'jessca_invoice_check' },
      },
      ...(missingReference ? {} : { confirmationToken: 'ready-token' }),
    })
  }

  const summary = await evaluateJesscaAgent({ fetchImpl, runs: 2 })

  assert.equal(summary.totalRuns, 4)
  assert.equal(summary.readyRuns, 2)
  assert.equal(summary.blockedRuns, 2)
  assert.equal(summary.invalidPlans, 0)
  assert.equal(summary.failures.length, 1)
  assert.match(summary.failures[0], /warm-up.*localPath/)
  assert.equal(calls.length, 11)
  assert.equal(calls.some((call) => call.url.includes('/confirm')), false)
})

test('removes the temporary fixture directory when the health check fails', async () => {
  let removedDirectory = ''
  const temporaryDirectoryFactory = () => mkdtemp(join(tmpdir(), 'tos-jessca-agent-eval-test-'))
  const summary = await evaluateJesscaAgent({
    fetchImpl: async () => { throw new Error('offline') },
    temporaryDirectoryFactory,
    removeTemporaryDirectory: async (directory) => {
      removedDirectory = directory
      await rm(directory, { recursive: true, force: true })
    },
  })

  assert.equal(summary.totalRuns, 0)
  assert.match(summary.failures[0], /health check request failed/)
  assert.match(removedDirectory, /tos-jessca-agent-eval-test-/)
})

function jsonResponse(payload) {
  return {
    ok: true,
    status: 200,
    json: async () => payload,
  }
}
