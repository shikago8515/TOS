import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import * as restartLocalBackend from './restart-local-backend.mjs'
import {
  buildBackendStartOptions,
  buildLocalServicesLauncherOptions,
  buildPowerShellCommand,
  isTosLocalBackendProcess,
  normalizeBackendPayload,
} from './restart-local-backend.mjs'
import {
  buildEvidenceHelperStartOptions,
  buildFrontendStartOptions,
} from './start-local-development.mjs'

const repoRoot = resolve(import.meta.dirname, '..', '..')

test('root package exposes a backend restart command', async () => {
  const packageJson = JSON.parse(await readFile(join(repoRoot, 'package.json'), 'utf8'))

  assert.equal(
    packageJson.scripts['dev:backend:restart'],
    'node scripts/engineering/restart-local-backend.mjs',
  )
  assert.equal(packageJson.scripts.dev, 'node scripts/engineering/start-local-development.mjs')
})

test('unified local development entry starts the existing frontend workflow', () => {
  assert.deepEqual(buildFrontendStartOptions({ repoRoot }), {
    command: process.execPath,
    args: [
      join(repoRoot, 'scripts', 'engineering', 'run-npm.mjs'),
      '--prefix',
      'tms-frontend',
      'run',
      'dev:hybrid',
    ],
    cwd: repoRoot,
  })
})

test('unified local development entry starts the read-only log probe', () => {
  assert.deepEqual(buildEvidenceHelperStartOptions({ repoRoot }), {
    command: process.execPath,
    args: [join(repoRoot, 'scripts', 'local', 'run-observer-evidence-helper.mjs')],
    cwd: repoRoot,
  })
})

test('direct main.py development entry defaults to port 8000', async () => {
  const mainSource = await readFile(join(repoRoot, 'tms-backend', 'main.py'), 'utf8')

  assert.match(mainSource, /os\.environ\.get\("TOS_BACKEND_PORT", "8000"\)/)
})

test('normalizes process executable basenames across Windows and POSIX paths', () => {
  assert.equal(typeof restartLocalBackend.getProcessExecutableName, 'function')
  assert.equal(restartLocalBackend.getProcessExecutableName('D:\\python313\\python.exe'), 'python.exe')
  assert.equal(restartLocalBackend.getProcessExecutableName('/usr/bin/python3'), 'python3')
  assert.equal(restartLocalBackend.getProcessExecutableName('python'), 'python')
})

test('identifies only local TOS Python backend processes as stoppable', () => {
  const backendPayload = normalizeBackendPayload({
    message: 'TMS Backend API is running',
    version: '0.9.8-beta.3.20',
  })

  assert.equal(
    isTosLocalBackendProcess({
      processName: 'python.exe',
      executablePath: 'D:\\python313\\python.exe',
      commandLine: '"D:\\python313\\python.exe" main.py',
      backendPayload,
    }),
    true,
  )
  assert.equal(
    isTosLocalBackendProcess({
      processName: 'python.exe',
      executablePath: 'D:\\python313\\python.exe',
      commandLine: '"D:\\python313\\python.exe" other.py',
      backendPayload,
    }),
    false,
  )
  assert.equal(
    isTosLocalBackendProcess({
      processName: 'node.exe',
      executablePath: 'D:\\nodejs\\node.exe',
      commandLine: 'node server.js',
      backendPayload,
    }),
    false,
  )
  assert.equal(
    isTosLocalBackendProcess({
      processName: 'python.exe',
      executablePath: 'D:\\python313\\python.exe',
      commandLine: '"D:\\python313\\python.exe" main.py',
      backendPayload: normalizeBackendPayload({ message: 'Other API', version: '1.0.0' }),
    }),
    false,
  )
})

test('builds backend start options from the current repository root', () => {
  const options = buildBackendStartOptions({
    repoRoot,
    pythonBin: 'D:\\python313\\python.exe',
    host: '127.0.0.1',
    port: 8000,
    baseEnv: { EXISTING_VALUE: 'preserved' },
  })

  assert.deepEqual(options, {
    command: 'D:\\python313\\python.exe',
    args: ['main.py'],
    cwd: join(repoRoot, 'tms-backend'),
    env: {
      EXISTING_VALUE: 'preserved',
      TOS_BACKEND_HOST: '127.0.0.1',
      TOS_BACKEND_PORT: '8000',
    },
  })
})

test('backend restart delegates to the observer-aware local service launcher', () => {
  assert.deepEqual(buildLocalServicesLauncherOptions({ repoRoot, reuseIdentity: true }), {
    command: 'powershell.exe',
    args: [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      join(repoRoot, 'scripts', 'local', 'start-local-services.ps1'),
      '-RepoRoot',
      repoRoot,
      '-EnableRunObserver',
      '-UseExistingIdentity',
    ],
    cwd: repoRoot,
  })
})

test('backend restart can validate runtime prerequisites before stopping the current backend', async () => {
  assert.deepEqual(buildLocalServicesLauncherOptions({
    repoRoot,
    reuseIdentity: true,
    validateRuntimePrerequisitesOnly: true,
  }), {
    command: 'powershell.exe',
    args: [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      join(repoRoot, 'scripts', 'local', 'start-local-services.ps1'),
      '-RepoRoot',
      repoRoot,
      '-EnableRunObserver',
      '-UseExistingIdentity',
      '-ValidateRuntimePrerequisitesOnly',
    ],
    cwd: repoRoot,
  })

  const source = await readFile(join(repoRoot, 'scripts', 'engineering', 'restart-local-backend.mjs'), 'utf8')
  assert.ok(
    source.indexOf('validateRuntimePrerequisitesOnly: true') < source.indexOf('await stopWindowsProcess(listener.pid)'),
    'runtime prerequisite validation must happen before the existing backend is stopped',
  )
})

test('wraps PowerShell snippets with explicit success exit handling', () => {
  const command = buildPowerShellCommand('Write-Output "ok"')

  assert.match(command, /\$ErrorActionPreference = 'Stop'/)
  assert.match(command, /Write-Output "ok"/)
  assert.match(command, /exit 0/)
})
