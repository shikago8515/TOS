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
  assert.match(runChecks, /const electronSerialTests = electronTests\.filter\(isSerialElectronTest\)/)
  assert.match(runChecks, /const electronParallelTests = electronTests\.filter/)
  assert.match(runChecks, /electron:local-scheduler-test/)
  assert.match(runChecks, /scripts\/local-automation-schedule\.test\.js/)
})

test('full and quick checks include Run Observer and local script gates', async () => {
  const runChecks = await readFile(join(repoRoot, 'scripts', 'engineering', 'run-checks.mjs'), 'utf8')

  assert.match(runChecks, /discoverRunObserverTests/)
  assert.match(runChecks, /scripts\/engineering\/run-observer-test-discovery\.test\.mjs/)
  assert.match(runChecks, /discoverLocalScriptTests/)
  assert.match(runChecks, /run-observer:unittest/)
  assert.match(runChecks, /run-observer:sdk-node-test/)
  assert.match(runChecks, /local:scripts-test/)
  assert.equal(Array.from(runChecks.matchAll(/\.\.\.commandGroups\.observability/g)).length, 2)
  assert.equal(Array.from(runChecks.matchAll(/\.\.\.commandGroups\.localScripts/g)).length, 2)
})

test('full and quick checks include the Source Diagnostics standalone gate', async () => {
  const runChecks = await readFile(join(repoRoot, 'scripts', 'engineering', 'run-checks.mjs'), 'utf8')
  const strictPytestArgs = "['-W', 'error::DeprecationWarning', '-m', 'pytest', '-o', 'asyncio_default_fixture_loop_scope=function', 'plugins/source_diagnostics/tests', '-q']"

  assert.match(runChecks, /source-diagnostics:pytest/)
  assert.match(runChecks, new RegExp(escapeRegExp(strictPytestArgs)))
  assert.equal(Array.from(runChecks.matchAll(/\.\.\.commandGroups\.sourceDiagnostics/g)).length, 2)
})

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
