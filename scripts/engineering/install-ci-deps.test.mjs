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
    "command('root:npm-ci'",
    "command('frontend:npm-ci'",
    "command('electron:npm-ci'",
    '...automationAppDirs.map(',
    "command('backend:pip-install'",
  ]
  const markerPositions = orderedMarkers.map((marker) => installScript.indexOf(marker))

  assert.ok(markerPositions.every((position) => position >= 0), 'install script must contain every install stage')
  assert.deepEqual(markerPositions, [...markerPositions].sort((left, right) => left - right))
  assert.match(installScript, /const automationAppDirs = await loadAutomationAppInstallDirs\(repoRoot\)/)
})
