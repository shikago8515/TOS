import assert from 'node:assert/strict'
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { collectDiagnosticBundle } from '../src/diagnostic-collector.mjs'

test('collector only keeps matching run lines and redacts secrets', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'run-observer-test-'))
  try {
    const log = path.join(directory, 'automation.log')
    await writeFile(log, [
      'other-run completed',
      'run-123 step open failed Authorization: Bearer abcdefghijklmno',
      'attempt-1 token=super-secret https://files.example/download?sign=signed-secret',
    ].join('\n'))
    const bundle = await collectDiagnosticBundle({
      runId: 'run-123',
      attemptId: 'attempt-1',
      moduleId: 'sample',
      instanceId: 'helper-a',
      sourceSystem: 'example',
      environment: 'test',
      trigger: 'failed',
      allowedRoots: [path.join(directory, 'not-created'), directory],
      logFiles: [log, path.join(directory, '..', 'not-allowed.log')],
      error: { password: 'do-not-store' },
    })
    assert.equal(bundle.logs.length, 2)
    assert.equal(bundle.error.password, '[redacted]')
    assert.ok(bundle.logs.every((line) => !line.message.includes('super-secret')))
    assert.ok(bundle.logs.every((line) => !line.message.includes('abcdefghijklmno')))
    assert.ok(bundle.logs.every((line) => !line.message.includes('signed-secret')))
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('collector keeps only the latest bounded matches and cannot read outside allowed roots', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'run-observer-test-'))
  const outsideDirectory = await mkdtemp(path.join(os.tmpdir(), 'run-observer-outside-'))
  try {
    const olderLog = path.join(directory, 'older.log')
    const newerLog = path.join(directory, 'newer.log')
    const forbiddenLog = path.join(outsideDirectory, 'forbidden.log')
    await writeFile(olderLog, [
      'run-456 old-step-1',
      'run-456 old-step-2',
      'run-456 old-step-3',
    ].join('\n'))
    await writeFile(newerLog, [
      'run-456 newest-step-1',
      'run-456 newest-step-2',
      'attempt-2 newest-step-3',
    ].join('\n'))
    await writeFile(forbiddenLog, 'run-456 forbidden-secret')
    await utimes(olderLog, new Date('2026-08-12T00:00:00Z'), new Date('2026-08-12T00:00:00Z'))
    await utimes(newerLog, new Date('2026-08-12T01:00:00Z'), new Date('2026-08-12T01:00:00Z'))

    const bundle = await collectDiagnosticBundle({
      runId: 'run-456',
      attemptId: 'attempt-2',
      moduleId: 'sample',
      instanceId: 'helper-b',
      trigger: 'interrupted',
      allowedRoots: [directory],
      logFiles: [newerLog, forbiddenLog, olderLog],
      maxLines: 2,
    })

    assert.deepEqual(bundle.logs.map((line) => line.message), [
      'run-456 newest-step-2',
      'attempt-2 newest-step-3',
    ])
    assert.equal(bundle.truncated, true)
    assert.ok(bundle.logs.every((line) => !line.message.includes('forbidden-secret')))
  } finally {
    await rm(directory, { recursive: true, force: true })
    await rm(outsideDirectory, { recursive: true, force: true })
  }
})

test('collector always returns an outbox-safe bundle while preserving latest matching evidence', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'run-observer-test-'))
  try {
    const log = path.join(directory, 'large.log')
    const lines = Array.from({ length: 300 }, (_, index) => (
      `run-large step-${index.toString().padStart(3, '0')} ${'evidence '.repeat(600)}`
    ))
    lines.push(`run-large latest-evidence ${'final '.repeat(600)}`)
    await writeFile(log, lines.join('\n'))

    const bundle = await collectDiagnosticBundle({
      runId: 'run-large',
      attemptId: 'attempt-large',
      moduleId: 'sample',
      instanceId: 'helper-large',
      trigger: 'failed',
      allowedRoots: [directory],
      logFiles: [log],
      maxBytesPerFile: 1024 * 1024,
      context: Object.fromEntries(Array.from({ length: 200 }, (_, index) => [`context-${index}`, 'x'.repeat(4096)])),
      error: { message: 'primary failure', stack: 'stack-line\n'.repeat(1000) },
    })

    assert.ok(Buffer.byteLength(JSON.stringify(bundle), 'utf8') <= 240 * 1024)
    assert.equal(bundle.truncated, true)
    assert.ok(bundle.logs.at(-1)?.message.includes('latest-evidence'))
    assert.equal(bundle.error.message, 'primary failure')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
