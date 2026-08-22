import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, normalize } from 'node:path'
import test from 'node:test'

import { discoverElectronTests } from './electron-test-discovery.mjs'

test('discovers js and mjs tests under scripts and automation apps only', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tos-electron-tests-'))
  try {
    const files = [
      'scripts/root.test.js',
      'scripts/nested/contract.test.mjs',
      'automation-apps/shipping/module.test.mjs',
      'automation-apps/dispatch/module.test.js',
      'automation-apps/shipping/node_modules/dependency.test.js',
      'automation-apps/shipping/runs/generated.test.mjs',
      'automation-apps/shipping/dist/bundle.test.js',
      'automation-apps/shipping/not-a-test.js',
    ]
    for (const relativePath of files) {
      const filePath = join(root, relativePath)
      await mkdir(dirname(filePath), { recursive: true })
      await writeFile(filePath, '')
    }

    assert.deepEqual(
      discoverElectronTests(root),
      [
        normalize('automation-apps/dispatch/module.test.js'),
        normalize('automation-apps/shipping/module.test.mjs'),
        normalize('scripts/nested/contract.test.mjs'),
        normalize('scripts/root.test.js'),
      ],
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('requires both Electron test roots to exist as directories', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tos-electron-required-roots-'))
  try {
    await mkdir(join(root, 'scripts'))
    assert.throws(
      () => discoverElectronTests(root),
      /Required Electron test directory is missing: .*automation-apps/,
    )

    await rm(join(root, 'scripts'), { recursive: true })
    await mkdir(join(root, 'automation-apps'))
    assert.throws(
      () => discoverElectronTests(root),
      /Required Electron test directory is missing: .*scripts/,
    )

    await rm(join(root, 'automation-apps'), { recursive: true })
    await writeFile(join(root, 'scripts'), '')
    await mkdir(join(root, 'automation-apps'))
    assert.throws(
      () => discoverElectronTests(root),
      /Required Electron test path is not a directory: .*scripts/,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
