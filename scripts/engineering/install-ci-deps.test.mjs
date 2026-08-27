import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { loadAutomationAppInstallDirs } from './automation-app-install-plan.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

test('CI installs every registered automation app with its own lockfile', async () => {
  assert.deepEqual(await loadAutomationAppInstallDirs(repoRoot), [
    'tms-electron-app/automation-apps/dispatch-automation',
    'tms-electron-app/automation-apps/microsoft-login-n8n-demo',
    'tms-electron-app/automation-apps/playwright-console',
    'tms-electron-app/automation-apps/shipping-automation-demo',
  ])
})

test('CI install script consumes the registry plan in the expected install order', async () => {
  const installScript = await readFile(resolve(repoRoot, 'scripts', 'engineering', 'install-ci-deps.mjs'), 'utf8')
  const orderedMarkers = [
    "npmCommand('root:npm-ci'",
    "npmCommand('frontend:npm-ci'",
    "npmCommand('electron:npm-ci'",
    '...automationAppDirs.map(',
    "command('backend:pip-install'",
    "'source-diagnostics:pip-install-test-deps'",
  ]
  const markerPositions = orderedMarkers.map((marker) => installScript.indexOf(marker))

  assert.ok(markerPositions.every((position) => position >= 0), 'install script must contain every install stage')
  assert.deepEqual(markerPositions, [...markerPositions].sort((left, right) => left - right))
  assert.match(installScript, /const automationAppDirs = await loadAutomationAppInstallDirs\(repoRoot\)/)
  assert.match(installScript, /const npmExecPath = process\.env\.npm_execpath/)
  assert.match(installScript, /process\.execPath, \[npmExecPath, \.\.\.args\]/)
  assert.match(
    installScript,
    /'source-diagnostics:pip-install-test-deps',[\s\S]*?'integrations\/luenthai-source-diagnostics',[\s\S]*?\['-m', 'pip', 'install', '-r', 'requirements-ci\.txt'\]/,
  )
})

test('Source Diagnostics CI test dependencies contain only bounded pytest 9', async () => {
  const requirements = await readFile(resolve(
    repoRoot,
    'integrations',
    'luenthai-source-diagnostics',
    'requirements-ci.txt',
  ), 'utf8')
  const dependencyLines = requirements
    .split(/\r?\n/)
    .map((line) => line.split('#', 1)[0].trim())
    .filter(Boolean)
  const backendRequirements = await readFile(resolve(repoRoot, 'tms-backend', 'requirements.txt'), 'utf8')

  assert.deepEqual(dependencyLines, ['pytest>=9.0,<10'])
  assert.doesNotMatch(backendRequirements, /^pytest(?:[<>=!~;\s]|$)/mi)
})
