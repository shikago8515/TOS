import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, normalize } from 'node:path'
import test from 'node:test'

import { discoverLocalScriptTests } from './local-script-test-discovery.mjs'

test('discovers only root local js and mjs tests in stable order', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tos-local-script-tests-'))
  try {
    const localScripts = join(root, 'scripts', 'local')
    await mkdir(join(localScripts, 'nested'), { recursive: true })
    await Promise.all([
      writeFile(join(localScripts, 'z-last.test.mjs'), ''),
      writeFile(join(localScripts, 'a-first.test.js'), ''),
      writeFile(join(localScripts, 'helper.mjs'), ''),
      writeFile(join(localScripts, 'nested', 'ignored.test.mjs'), ''),
    ])

    assert.deepEqual(discoverLocalScriptTests(root), [
      normalize('scripts/local/a-first.test.js'),
      normalize('scripts/local/z-last.test.mjs'),
    ])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('rejects a missing local scripts directory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tos-local-script-tests-missing-'))
  try {
    assert.throws(
      () => discoverLocalScriptTests(root),
      /Required local scripts test directory is missing/,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
