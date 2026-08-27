import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { discoverElectronTests } from './electron-test-discovery.mjs'
import { discoverLocalScriptTests } from './local-script-test-discovery.mjs'
import { discoverRunObserverTests } from './run-observer-test-discovery.mjs'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(scriptDir, '..', '..')
const mode = process.argv[2] ?? 'all'
const npmCommand = createNpmCommand()
const pythonBin = process.env.PYTHON ?? 'python'
const mavenBin = process.env.MAVEN ?? (process.platform === 'win32' ? 'mvn.cmd' : 'mvn')
const electronTests = discoverElectronTests(resolve(repoRoot, 'tms-electron-app'))
const electronSerialTests = electronTests.filter(isSerialElectronTest)
const electronParallelTests = electronTests.filter((testPath) => !isSerialElectronTest(testPath))
const localScriptTests = discoverLocalScriptTests(repoRoot)
discoverRunObserverTests(repoRoot)
if (electronTests.length === 0) {
  console.error('No Electron tests found under scripts or automation-apps.')
  process.exit(1)
}
if (electronSerialTests.length !== 1) {
  console.error('The Electron gate requires exactly one local scheduler DPAPI test file.')
  process.exit(1)
}
if (localScriptTests.length === 0) {
  console.error('No local script tests found under scripts/local.')
  process.exit(1)
}

const commandGroups = {
  version: [
    command('version:sync-test', '.', process.execPath, [
      '--test',
      'scripts/engineering/sync-version.test.mjs',
    ]),
    command('semantic-release-config-test', '.', process.execPath, [
      '--test',
      'scripts/engineering/semantic-release-config.test.mjs',
    ]),
    command('gitea-workflow-config-test', '.', process.execPath, [
      '--test',
      'scripts/engineering/gitea-workflow-config.test.mjs',
    ]),
    command('devcontainer-config-test', '.', process.execPath, [
      '--test',
      'scripts/engineering/devcontainer-config.test.mjs',
    ]),
    command('semantic-release-tos-plugin-test', '.', process.execPath, [
      '--test',
      'scripts/engineering/semantic-release-tos-plugin.test.mjs',
    ]),
    command('server:package-test', '.', process.execPath, [
      '--test',
      'scripts/engineering/package-server-update.test.mjs',
    ]),
    command('identity-deployment-config-test', '.', process.execPath, [
      '--test',
      'scripts/engineering/identity-deployment-config.test.mjs',
    ]),
    command(
      'server:storage-test',
      '.',
      npmCommand.executable,
      [...npmCommand.args, 'run', 'test:server-storage'],
      npmCommand.shell,
    ),
    command('backend-version-sentinel-test', '.', process.execPath, [
      '--test',
      'scripts/engineering/check-backend-version.test.mjs',
    ]),
    command('frontend-dev-entrypoints-test', '.', process.execPath, [
      '--test',
      'scripts/engineering/frontend-dev-entrypoints.test.mjs',
    ]),
    command('frontend-lint-gate-test', '.', process.execPath, [
      '--test',
      'scripts/engineering/frontend-lint-gate.test.mjs',
    ]),
    command('run-changed-checks-test', '.', process.execPath, [
      '--test',
      'scripts/engineering/run-changed-checks.test.mjs',
    ]),
    command('run-checks-test', '.', process.execPath, [
      '--test',
      'scripts/engineering/run-checks.test.mjs',
    ]),
    command('electron-test-discovery-test', '.', process.execPath, [
      '--test',
      'scripts/engineering/electron-test-discovery.test.mjs',
    ]),
    command('local-script-test-discovery-test', '.', process.execPath, [
      '--test',
      'scripts/engineering/local-script-test-discovery.test.mjs',
    ]),
    command('run-observer-test-discovery-test', '.', process.execPath, [
      '--test',
      'scripts/engineering/run-observer-test-discovery.test.mjs',
    ]),
    command('ci-install-plan-test', '.', process.execPath, [
      '--test',
      'scripts/engineering/install-ci-deps.test.mjs',
    ]),
    command('restart-local-backend-test', '.', process.execPath, [
      '--test',
      'scripts/engineering/restart-local-backend.test.mjs',
    ]),
    command('frontend-direct-fetch-boundary-test', '.', process.execPath, [
      '--test',
      'scripts/engineering/frontend-direct-fetch-boundary.test.mjs',
    ]),
    command('cleanup-local-artifacts-test', '.', process.execPath, [
      '--test',
      'scripts/engineering/cleanup-local-artifacts.test.mjs',
    ]),
    command('release-update-sync-test', '.', pythonBin, [
      'scripts/release_update_sync_test.py',
    ]),
    command('release-update-cache-check', '.', pythonBin, [
      'scripts/release_update_sync.py',
      '--check-local',
      '--quiet',
    ]),
  ],
  frontendFull: [
    command('frontend:lint', 'tms-frontend', npmCommand.executable, [...npmCommand.args, 'run', 'lint'], npmCommand.shell),
    command('frontend:typecheck', 'tms-frontend', npmCommand.executable, [...npmCommand.args, 'run', 'typecheck'], npmCommand.shell),
    command('frontend:test', 'tms-frontend', npmCommand.executable, [...npmCommand.args, 'run', 'test'], npmCommand.shell),
    command('frontend:build', 'tms-frontend', npmCommand.executable, [...npmCommand.args, 'run', 'build'], npmCommand.shell),
  ],
  frontendQuick: [
    command('frontend:lint', 'tms-frontend', npmCommand.executable, [...npmCommand.args, 'run', 'lint'], npmCommand.shell),
    command('frontend:typecheck', 'tms-frontend', npmCommand.executable, [...npmCommand.args, 'run', 'typecheck'], npmCommand.shell),
    command('frontend:test', 'tms-frontend', npmCommand.executable, [...npmCommand.args, 'run', 'test'], npmCommand.shell),
  ],
  backendFull: [
    command('backend:unittest', 'tms-backend', pythonBin, ['-m', 'unittest', 'discover', '-s', 'tests', '-t', '.', '-v']),
    command('backend:compileall', 'tms-backend', pythonBin, ['-m', 'compileall', '.']),
  ],
  backendQuick: [
    command('backend:unittest', 'tms-backend', pythonBin, ['-m', 'unittest', 'discover', '-s', 'tests', '-t', '.', '-v']),
  ],
  observability: [
    command('run-observer:unittest', 'run-observer', pythonBin, [
      '-m',
      'unittest',
      'discover',
      '-s',
      'tests',
      '-v',
    ]),
    command(
      'run-observer:sdk-node-test',
      'run-observer/sdk/node',
      npmCommand.executable,
      [...npmCommand.args, 'test'],
      npmCommand.shell,
    ),
  ],
  localScripts: [
    command('local:scripts-test', '.', process.execPath, [
      '--test',
      ...localScriptTests,
    ]),
  ],
  sourceDiagnostics: [
    command(
      'source-diagnostics:pytest',
      'integrations/luenthai-source-diagnostics',
      pythonBin,
      ['-W', 'error::DeprecationWarning', '-m', 'pytest', '-o', 'asyncio_default_fixture_loop_scope=function', 'plugins/source_diagnostics/tests', '-q'],
    ),
  ],
  identity: [
    command(
      'identity:test',
      '.',
      mavenBin,
      ['-f', 'tms-identity-service/pom.xml', 'test'],
      process.platform === 'win32',
    ),
  ],
  electron: [
    command('electron:scripts-test', 'tms-electron-app', process.execPath, [
      '--test',
      ...electronParallelTests,
    ]),
    // Windows DPAPI launches PowerShell. Keeping this integration test outside the
    // large file-level worker pool avoids native-process exhaustion without skipping it.
    command('electron:local-scheduler-test', 'tms-electron-app', process.execPath, [
      '--test',
      ...electronSerialTests,
    ]),
  ],
}

const sequences = {
  all: [
    ...commandGroups.version,
    ...commandGroups.frontendFull,
    ...commandGroups.backendFull,
    ...commandGroups.observability,
    ...commandGroups.localScripts,
    ...commandGroups.sourceDiagnostics,
    ...commandGroups.identity,
    ...commandGroups.electron,
  ],
  quick: [
    ...commandGroups.version,
    ...commandGroups.frontendQuick,
    ...commandGroups.backendQuick,
    ...commandGroups.observability,
    ...commandGroups.localScripts,
    ...commandGroups.sourceDiagnostics,
    ...commandGroups.identity,
    ...commandGroups.electron,
  ],
  frontend: commandGroups.frontendFull,
  backend: commandGroups.backendFull,
  observability: commandGroups.observability,
  'local-scripts': commandGroups.localScripts,
  'source-diagnostics': commandGroups.sourceDiagnostics,
  identity: commandGroups.identity,
  electron: commandGroups.electron,
}

if (!Object.hasOwn(sequences, mode)) {
  console.error(`Unknown check mode: ${mode}`)
  console.error(`Expected one of: ${Object.keys(sequences).join(', ')}`)
  process.exit(1)
}

for (const task of sequences[mode]) {
  await runCommand(task)
}

function command(label, cwd, executable, args, shell = false) {
  return {
    label,
    cwd: resolve(repoRoot, cwd),
    executable,
    args,
    shell,
  }
}

function isSerialElectronTest(testPath) {
  return testPath.replaceAll('\\', '/') === 'scripts/local-automation-schedule.test.js'
}

function createNpmCommand() {
  const npmExecPath = process.env.npm_execpath
  if (npmExecPath && existsSync(npmExecPath)) {
    return {
      executable: process.execPath,
      args: [npmExecPath],
      shell: false,
    }
  }

  const bundledNpmCli = resolve(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
  if (existsSync(bundledNpmCli)) {
    return {
      executable: process.execPath,
      args: [bundledNpmCli],
      shell: false,
    }
  }

  return {
    executable: process.platform === 'win32' ? 'npm.cmd' : 'npm',
    args: [],
    shell: process.platform === 'win32',
  }
}

function runCommand({ label, cwd, executable, args, shell }) {
  console.log(`\n[${label}] ${executable} ${args.join(' ')}`)

  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(executable, args, {
      cwd,
      stdio: 'inherit',
      shell,
    })

    child.on('error', rejectRun)
    child.on('close', (code, signal) => {
      if (signal) {
        rejectRun(new Error(`${label} stopped by signal ${signal}`))
        return
      }

      if (code !== 0) {
        rejectRun(new Error(`${label} exited with code ${code}`))
        return
      }

      resolveRun()
    })
  }).catch((error) => {
    console.error(`\n${error.message}`)
    process.exit(1)
  })
}
