import { spawn } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { restartLocalBackend } from './restart-local-backend.mjs'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const defaultRepoRoot = resolve(scriptDir, '..', '..')

export function buildFrontendStartOptions({ repoRoot = defaultRepoRoot } = {}) {
  return {
    command: process.execPath,
    args: [
      join(repoRoot, 'scripts', 'engineering', 'run-npm.mjs'),
      '--prefix',
      'tms-frontend',
      'run',
      'dev:hybrid',
    ],
    cwd: repoRoot,
  }
}

export function buildEvidenceHelperStartOptions({ repoRoot = defaultRepoRoot } = {}) {
  return {
    command: process.execPath,
    args: [join(repoRoot, 'scripts', 'local', 'run-observer-evidence-helper.mjs')],
    cwd: repoRoot,
  }
}

export function buildTrustedHelperStartOptions({ repoRoot = defaultRepoRoot } = {}) {
  return {
    command: 'powershell.exe',
    args: [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      join(repoRoot, 'scripts', 'local', 'start-local-trusted-helper.ps1'),
      '-RepoRoot',
      repoRoot,
      '-SkipIfMissing',
    ],
    cwd: repoRoot,
  }
}

export function runLocalTrustedHelper({ command, args, cwd }) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, { cwd, stdio: 'inherit', windowsHide: true })
    child.on('error', rejectRun)
    child.on('close', (code) => {
      if (code === 0) {
        resolveRun()
        return
      }
      rejectRun(new Error(`Local trusted helper launcher exited with code ${code ?? '<unknown>'}.`))
    })
  })
}

export function runFrontend({ command, args, cwd, signal }) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, { cwd, stdio: 'inherit', windowsHide: true, signal })
    child.on('error', rejectRun)
    child.on('close', (code, signal) => {
      if (signal === 'SIGINT' || signal === 'SIGTERM' || code === 0) {
        resolveRun()
        return
      }
      rejectRun(new Error(`Frontend development server exited with code ${code ?? '<unknown>'}.`))
    })
  })
}

export async function startLocalDevelopment({ repoRoot = defaultRepoRoot } = {}) {
  const backend = await restartLocalBackend({ repoRoot })
  process.stdout.write(
    `Local Java/Python/Run Observer services are ready; backend ${backend.backendUrl} version ${backend.version}.\n`,
  )
  await runLocalTrustedHelper(buildTrustedHelperStartOptions({ repoRoot }))
  const helperOptions = buildEvidenceHelperStartOptions({ repoRoot })
  const helper = spawn(helperOptions.command, helperOptions.args, {
    cwd: helperOptions.cwd,
    stdio: 'inherit',
    windowsHide: true,
  })
  let stopping = false
  const helperFailure = new Promise((_, rejectHelper) => {
    helper.once('error', rejectHelper)
    helper.once('close', (code, signal) => {
      if (!stopping) {
        rejectHelper(new Error(
          `Run Observer local evidence helper exited unexpectedly (${signal || code || 'unknown'}).`,
        ))
      }
    })
  })
  const frontendAbort = new AbortController()
  try {
    await Promise.race([
      runFrontend({ ...buildFrontendStartOptions({ repoRoot }), signal: frontendAbort.signal }),
      helperFailure,
    ])
  } finally {
    stopping = true
    frontendAbort.abort()
    if (helper.exitCode == null && helper.signalCode == null) helper.kill()
  }
}

const entrypoint = process.argv[1]
if (entrypoint && import.meta.url === pathToFileURL(entrypoint).href) {
  startLocalDevelopment().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
