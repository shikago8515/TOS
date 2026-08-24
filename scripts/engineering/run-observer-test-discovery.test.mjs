import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, normalize } from 'node:path'
import test from 'node:test'

import { discoverRunObserverTests } from './run-observer-test-discovery.mjs'

test('discovers only root Run Observer unittest files in stable order', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tos-run-observer-tests-'))
  try {
    const testsDirectory = join(root, 'run-observer', 'tests')
    await mkdir(join(testsDirectory, 'nested'), { recursive: true })
    await Promise.all([
      writeFile(join(testsDirectory, 'test_z_last.py'), ''),
      writeFile(join(testsDirectory, 'test_a_first.py'), ''),
      writeFile(join(testsDirectory, 'helper.py'), ''),
      writeFile(join(testsDirectory, 'nested', 'test_ignored.py'), ''),
    ])

    assert.deepEqual(discoverRunObserverTests(root), [
      normalize('run-observer/tests/test_a_first.py'),
      normalize('run-observer/tests/test_z_last.py'),
    ])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('rejects a missing Run Observer tests directory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tos-run-observer-tests-missing-'))
  try {
    assert.throws(
      () => discoverRunObserverTests(root),
      /Required Run Observer test directory is missing/,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('rejects an empty Run Observer test set', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tos-run-observer-tests-empty-'))
  try {
    await mkdir(join(root, 'run-observer', 'tests'), { recursive: true })

    assert.throws(
      () => discoverRunObserverTests(root),
      /No Run Observer tests found under run-observer\/tests/,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
