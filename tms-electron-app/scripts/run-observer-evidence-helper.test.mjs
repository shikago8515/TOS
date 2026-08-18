import assert from 'node:assert/strict'
import { appendFile, readFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  buildTosSourceRegistry,
  collectEvidencePage,
  publicSourceRegistry,
  validateEvidenceRequest,
} from '../run-observer-evidence-helper.mjs'
import { createEvidenceOutbox } from '../run-observer-helper/outbox.mjs'
import { createEvidenceTransport } from '../run-observer-helper/transport.mjs'

function buildRequest(overrides = {}) {
  return {
    requestId: 'request-1234',
    instanceId: 'tos-helper-instance-1234',
    component: 'shipping.log',
    direction: 'after',
    maxLines: 137,
    maxBytes: 2 * 1024 * 1024,
    query: 'run-123',
    ...overrides,
  }
}

test('registration publishes logical sources without local paths', () => {
  const registry = publicSourceRegistry([{
    sourceId: 'shipping.log',
    kind: 'text',
    component: 'shipping',
    label: 'Shipping automation',
    localPath: 'C:\\Users\\secret\\shipping.log',
  }])

  assert.deepEqual(registry, [{
    sourceId: 'shipping.log',
    kind: 'text',
    component: 'shipping',
    label: 'Shipping automation',
    capabilities: ['search', 'time-range', 'cursor-before', 'cursor-after'],
  }])
  assert.equal(JSON.stringify(registry).includes('localPath'), false)
  assert.equal(JSON.stringify(registry).includes('C:\\'), false)
})

test('automation package registers explicit canonical business component aliases', () => {
  const registry = buildTosSourceRegistry({
    diagnosticsLogPath: 'C:\\logs\\diagnostics.jsonl',
    backendLogPath: 'C:\\logs\\backend.log',
    launcherLogPath: 'C:\\logs\\automation-launcher.log',
    logsDir: 'C:\\logs',
    automationEntries: [{
      id: 'shipping-automation-demo',
      name: 'Shipping automation',
      logPath: 'C:\\logs\\shipping-automation-demo.log',
      runObserverComponents: [
        'shipping-automation',
        'xinlongtai-shipping-automation',
        'shipping-automation-2',
        'shipping-automation',
      ],
    }],
  })

  const shippingSources = registry.filter((item) => item.localPath.endsWith('shipping-automation-demo.log'))
  assert.deepEqual(shippingSources.map((item) => item.component), [
    'shipping-automation-demo',
    'shipping-automation',
    'xinlongtai-shipping-automation',
    'shipping-automation-2',
  ])
  assert.equal(new Set(shippingSources.map((item) => item.sourceId)).size, 4)
})

test('adaptive cursor pages have no duplicate lines and respect request budgets', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tos-evidence-test-'))
  try {
    const logPath = path.join(directory, 'shipping.log')
    const lines = Array.from({ length: 700 }, (_, index) => (
      `2026-08-13T01:${String(Math.floor(index / 60)).padStart(2, '0')}:${String(index % 60).padStart(2, '0')}Z run-123 step-${index} token=do-not-return`
    ))
    await writeFile(logPath, lines.join('\n'))
    const options = {
      instanceId: 'tos-helper-instance-1234',
      allowedRoots: [directory],
      sources: [{
        sourceId: 'shipping.log',
        kind: 'text',
        component: 'shipping',
        label: 'Shipping automation',
        localPath: logPath,
      }],
    }

    const first = await collectEvidencePage(buildRequest(), options)
    const second = await collectEvidencePage(buildRequest({
      requestId: 'request-5678',
      cursor: first.nextCursor,
    }), options)
    const firstNumbers = first.evidence.lines.map((line) => line.lineNumber)
    const secondNumbers = second.evidence.lines.map((line) => line.lineNumber)

    assert.equal(first.status, 'fulfilled')
    assert.equal(firstNumbers.length, 137)
    assert.equal(secondNumbers.length, 137)
    assert.equal(firstNumbers.at(-1) + 1, secondNumbers[0])
    assert.equal(firstNumbers.some((lineNumber) => secondNumbers.includes(lineNumber)), false)
    assert.ok(first.returnedBytes <= 2 * 1024 * 1024)
    assert.ok(first.evidence.lines.every((line) => !line.message.includes('do-not-return')))
    assert.equal(first.hasMore, true)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('before cursor pages expand backwards without duplicates', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tos-evidence-test-'))
  try {
    const logPath = path.join(directory, 'app.log')
    await writeFile(logPath, Array.from({ length: 30 }, (_, index) => `run-789 line-${index}`).join('\n'))
    const options = {
      instanceId: 'tos-helper-instance-1234',
      allowedRoots: [directory],
      sources: [{ sourceId: 'app.log', kind: 'text', component: 'app', label: 'App', localPath: logPath }],
    }
    const first = await collectEvidencePage(buildRequest({
      component: 'app.log',
      direction: 'before',
      maxLines: 5,
      query: 'run-789',
    }), options)
    const second = await collectEvidencePage(buildRequest({
      requestId: 'request-before-2',
      component: 'app.log',
      cursor: first.previousCursor,
      direction: 'before',
      maxLines: 5,
      query: 'run-789',
    }), options)
    const firstNumbers = first.evidence.lines.map((line) => line.lineNumber)
    const secondNumbers = second.evidence.lines.map((line) => line.lineNumber)
    assert.deepEqual(firstNumbers, [30, 29, 28, 27, 26])
    assert.deepEqual(secondNumbers, [25, 24, 23, 22, 21])
    assert.equal(firstNumbers.some((lineNumber) => secondNumbers.includes(lineNumber)), false)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('an active cursor survives append-only logs and continues without duplicates', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tos-evidence-test-'))
  try {
    const logPath = path.join(directory, 'append.log')
    await writeFile(logPath, Array.from({ length: 8 }, (_, index) => `run-append line-${index}`).join('\n'))
    const options = {
      instanceId: 'tos-helper-instance-1234',
      allowedRoots: [directory],
      sources: [{ sourceId: 'append.log', kind: 'text', component: 'append', label: 'Append', localPath: logPath }],
    }
    const first = await collectEvidencePage(buildRequest({
      component: 'append.log', query: 'run-append', maxLines: 5,
    }), options)
    await appendFile(logPath, '\nrun-append line-8\nrun-append line-9')
    const second = await collectEvidencePage(buildRequest({
      requestId: 'request-append-2', component: 'append.log', query: 'run-append',
      cursor: first.nextCursor, maxLines: 5,
    }), options)
    assert.deepEqual(first.evidence.lines.map((line) => line.lineNumber), [1, 2, 3, 4, 5])
    assert.deepEqual(second.evidence.lines.map((line) => line.lineNumber), [6, 7, 8, 9, 10])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('run correlation does not require optional attempt and step markers on the same log line', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tos-evidence-test-'))
  try {
    const logPath = path.join(directory, 'runtime.log')
    await writeFile(logPath, [
      '2026-08-14T03:00:00Z unrelated run',
      '2026-08-14T03:00:01Z run-scoped-123 failed token=must-not-leak',
    ].join('\n'))
    const options = {
      instanceId: 'tos-helper-instance-1234',
      allowedRoots: [directory],
      sources: [{
        sourceId: 'runtime.log', kind: 'text', component: 'runtime',
        label: 'Runtime', localPath: logPath,
      }],
    }

    const result = await collectEvidencePage(buildRequest({
      component: 'runtime.log',
      query: '',
      runId: 'run-scoped-123',
      attemptId: 'attempt-not-written-by-this-logger',
      stepId: 'step-not-written-by-this-logger',
    }), options)

    assert.equal(result.status, 'fulfilled')
    assert.equal(result.evidence.lines.length, 1)
    assert.match(result.evidence.lines[0].message, /run-scoped-123/)
    assert.doesNotMatch(result.evidence.lines[0].message, /must-not-leak/)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('logical requests reject filesystem, SQL, URL and unknown fields and cap each page', () => {
  for (const request of [
    buildRequest({ path: 'C:\\Windows\\system.ini' }),
    buildRequest({ sql: 'select * from secrets' }),
    buildRequest({ url: 'file:///C:/Windows/system.ini' }),
    buildRequest({ timeRange: { path: 'C:\\secret.log' } }),
    buildRequest({ arbitrary: true }),
  ]) {
    assert.throws(
      () => validateEvidenceRequest(request, 'tos-helper-instance-1234'),
      /denied|unknown/,
    )
  }

  const normalized = validateEvidenceRequest(buildRequest({
    maxLines: 99_999,
    maxBytes: 99_999_999,
  }), 'tos-helper-instance-1234')
  assert.equal(normalized.maxLines, 5000)
  assert.equal(normalized.maxBytes, 2 * 1024 * 1024)
  assert.throws(
    () => validateEvidenceRequest(buildRequest({ instanceId: 'other-helper' }), 'tos-helper-instance-1234'),
    /instance_mismatch/,
  )
})

test('active evidence transport uses fixed bridge endpoints only', async () => {
  const calls = []
  const transport = createEvidenceTransport({
    request: async (request) => {
      calls.push(request)
      return request.method === 'GET'
        ? { ok: true, bodyText: JSON.stringify({ requests: [] }) }
        : { ok: true, bodyText: '{}' }
    },
  })
  await transport.register({ instanceId: 'helper-1234' })
  await transport.poll('helper-1234')
  assert.equal(
    await transport.respond({ requestId: 'request-1234', status: 'fulfilled' }),
    'accepted',
  )
  assert.deepEqual(calls.map((call) => call.path), [
    '/api/run-observer/helpers/register',
    '/api/run-observer/evidence-requests/poll?instanceId=helper-1234&waitSeconds=25',
    '/api/run-observer/evidence-responses',
  ])
})

test('stale evidence responses are terminal but offline responses remain retryable', async () => {
  const statuses = [409, 503]
  const transport = createEvidenceTransport({
    request: async () => ({ ok: false, status: statuses.shift(), bodyText: '{}' }),
  })
  assert.equal(await transport.respond({ requestId: 'stale', status: 'failed' }), 'discard')
  assert.equal(await transport.respond({ requestId: 'offline', status: 'failed' }), 'retry')
})

test('poll exposes a lost registration so the poller can register immediately', async () => {
  const transport = createEvidenceTransport({
    request: async () => ({ ok: false, status: 409, bodyText: '{}' }),
  })
  assert.deepEqual(await transport.poll('helper-1234'), {
    requests: null,
    registrationLost: true,
  })
})

test('evidence response outbox is idempotent, atomic and bounded', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tos-evidence-outbox-'))
  try {
    const outbox = createEvidenceOutbox({
      directory,
      maxEntryBytes: 4096,
      maxFiles: 2,
      maxTotalBytes: 8192,
    })
    const first = outbox.put({ requestId: 'request-outbox-1', status: 'fulfilled' })
    assert.equal(outbox.put({ requestId: 'request-outbox-1', status: 'fulfilled' }), first)
    outbox.put({ requestId: 'request-outbox-2', status: 'fulfilled' })
    outbox.put({ requestId: 'request-outbox-3', status: 'fulfilled' })
    const pending = outbox.list(10)
    assert.ok(pending.length <= 2)
    assert.ok(pending.every((item) => /^[a-f0-9]{64}$/.test(item.responseId)))
    assert.throws(
      () => outbox.put({ requestId: 'request-too-large', payload: 'x'.repeat(8192) }),
      /too_large/,
    )

    const corruptName = `${'a'.repeat(64)}.json`
    await writeFile(path.join(directory, corruptName), '{not-json')
    outbox.list(10)
    await assert.rejects(readFile(path.join(directory, corruptName)), /ENOENT/)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('Electron main only wires modular registry, collector, outbox, transport and poller', async () => {
  const electronRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const mainSource = await readFile(path.join(electronRoot, 'main-simple.js'), 'utf8')
  const collectorSource = await readFile(path.join(electronRoot, 'run-observer-helper', 'collector.mjs'), 'utf8')
  for (const moduleName of ['registry.mjs', 'collector.mjs', 'outbox.mjs', 'transport.mjs', 'poller.mjs']) {
    await readFile(path.join(electronRoot, 'run-observer-helper', moduleName), 'utf8')
  }
  assert.match(mainSource, /helper\.createTosEvidenceHelper/)
  assert.doesNotMatch(mainSource, /\/api\/run-observer\/evidence-requests\/poll/)
  assert.doesNotMatch(mainSource, /function collectEvidencePage/)
  assert.match(collectorSource, /createReadStream/)
  assert.doesNotMatch(collectorSource, /MAX_INDEX_BYTES_PER_SOURCE/)
})
