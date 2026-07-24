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

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
