import { readFile } from 'node:fs/promises'
import { hostname } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'


const scriptDir = dirname(fileURLToPath(import.meta.url))
const defaultRepoRoot = resolve(scriptDir, '..', '..')
const defaultBackendUrl = 'http://127.0.0.1:8000'
export const localDevelopmentInstanceId = 'tos-browser-local-development'
export const localDevelopmentBackendInstanceId = `tos-backend-${hostname().slice(0, 64)}`


export async function startLocalEvidenceHelper({
  repoRoot = defaultRepoRoot,
  backendUrl = defaultBackendUrl,
  fetchImpl = globalThis.fetch,
} = {}) {
  requireLoopbackBackend(backendUrl)
  if (typeof fetchImpl !== 'function') throw new Error('Node.js 18+ fetch is required.')

  const runtimeDir = join(repoRoot, '.tos-local')
  const serviceRuntimeDir = join(runtimeDir, 'runtime')
  const backendLog = join(serviceRuntimeDir, 'backend.stderr.log')
  const observerLog = join(serviceRuntimeDir, 'observer.stderr.log')
  const launcherLog = join(serviceRuntimeDir, 'backend.stdout.log')
  const automationEntries = await readLocalAutomationEntries(repoRoot, backendLog)
  const helperModule = await import(pathToFileURL(
    join(repoRoot, 'tms-electron-app', 'run-observer-helper', 'index.mjs'),
  ).href)
  const helpers = [localDevelopmentInstanceId, localDevelopmentBackendInstanceId].map((instanceId) => (
    helperModule.createTosEvidenceHelper({
      instanceId,
      helperVersion: 'local-development',
      outboxDir: join(runtimeDir, 'run-observer', 'evidence-responses', instanceId),
      logsDir: serviceRuntimeDir,
      diagnosticsLogPath: observerLog,
      backendLogPath: backendLog,
      launcherLogPath: launcherLog,
      allowedRoots: [runtimeDir],
      // The standalone development helper has no Electron event loop keeping
      // Node alive between long polls. Keep its retry timer referenced.
      keepProcessAlive: true,
      getAutomationEntries: () => automationEntries,
      request: createLoopbackRequest({ backendUrl, fetchImpl }),
    })
  ))
  helpers.forEach((helper) => helper.start())
  return {
    stop() {
      helpers.forEach((helper) => helper.stop())
    },
  }
}


export function createLoopbackRequest({ backendUrl, fetchImpl = globalThis.fetch }) {
  return async function request({ method, path, body, timeoutMs = 10_000 }) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetchImpl(new URL(path, backendUrl), {
        method,
        headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      })
      return {
        ok: response.ok,
        status: response.status,
        bodyText: await response.text(),
      }
    } catch (error) {
      return {
        ok: false,
        status: 0,
        bodyText: '',
        error: error instanceof Error ? error.message : String(error || 'request failed'),
      }
    } finally {
      clearTimeout(timer)
    }
  }
}


export async function readLocalAutomationEntries(repoRoot, sharedLogPath) {
  const entries = new Map()
  const register = (id, name = id) => {
    const normalized = String(id || '').trim()
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(normalized)) return
    entries.set(normalized, { id: normalized, name: String(name || normalized), logPath: sharedLogPath })
  }

  try {
    const registry = JSON.parse(await readFile(
      join(repoRoot, 'tms-electron-app', 'automation-apps', 'registry.json'),
      'utf8',
    ))
    for (const entry of Array.isArray(registry) ? registry : []) register(entry?.id, entry?.name)
  } catch { /* optional development registry */ }

  // Browser-only development has no Electron catalog API. Read only logical
  // identifiers from the checked-in module catalog; no source content is sent.
  try {
    const catalog = await readFile(join(repoRoot, 'tms-frontend', 'src', 'domain', 'moduleCatalog.ts'), 'utf8')
    for (const match of catalog.matchAll(/\bid\s*:\s*['"]([A-Za-z0-9][A-Za-z0-9._-]{0,95})['"]/g)) {
      register(match[1])
    }
  } catch { /* optional catalog */ }

  for (const id of ['automation', 'shipping', 'dispatch', 'inspection-report', 'jane', 'jessca']) register(id)
  return [...entries.values()]
}


function requireLoopbackBackend(value) {
  const parsed = new URL(String(value || ''))
  if (parsed.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(parsed.hostname)) {
    throw new Error('Local evidence helper accepts only a loopback HTTP backend.')
  }
}


async function main() {
  const helper = await startLocalEvidenceHelper()
  process.stdout.write(
    `Run Observer 本地日志探针已启动：${localDevelopmentInstanceId}, ${localDevelopmentBackendInstanceId}\n`,
  )
  await new Promise((resolveStop) => {
    const stop = () => {
      helper.stop()
      resolveStop()
    }
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
  })
}


if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
