import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(scriptDir, '..', '..')

test('backend unittest discover loads the tests package defaults', async () => {
  const runChecks = await readFile(join(repoRoot, 'scripts', 'engineering', 'run-checks.mjs'), 'utf8')
  const discoverCommand = "['-m', 'unittest', 'discover', '-s', 'tests', '-t', '.', '-v']"

  assert.match(runChecks, /run-checks-test/)
  assert.equal(Array.from(runChecks.matchAll(new RegExp(escapeRegExp(discoverCommand), 'g'))).length, 2)
})

test('full and quick checks include the identity deployment boundary gate', async () => {
  const runChecks = await readFile(join(repoRoot, 'scripts', 'engineering', 'run-checks.mjs'), 'utf8')

  assert.match(runChecks, /identity-deployment-config-test/)
  assert.match(runChecks, /scripts\/engineering\/identity-deployment-config\.test\.mjs/)
})

test('electron gate uses recursive discovery and rejects an empty test set', async () => {
  const runChecks = await readFile(join(repoRoot, 'scripts', 'engineering', 'run-checks.mjs'), 'utf8')

  assert.match(runChecks, /discoverElectronTests/)
  assert.match(runChecks, /if \(electronTests\.length === 0\)/)
})

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
