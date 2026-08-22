import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdir, mkdtemp, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'


const runE2E = process.env.TOS_RUN_OBSERVER_E2E === '1' ? describe : describe.skip
const frontendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const root = path.resolve(frontendRoot, '..')
const electronRoot = path.join(root, 'tms-electron-app')
const pythonExecutable = path.join(root, 'tms-backend', '.venv', 'Scripts', 'python.exe')
const internalToken = 'electron-e2e-internal-token'

interface HelperRequest {
  method?: string
  path: string
  body?: unknown
  timeoutMs?: number
}

interface HelperResponse {
  ok: boolean
  status: number
  bodyText: string
}

interface EvidenceResponseBody {
  requestId?: string
  status?: string
  previousCursor?: string
  nextCursor?: string
  evidence?: {
    lines?: Array<{ lineNumber?: number; message?: string }>
  }
}

interface HelperStats {
  registrationCalls: number
  registrations: unknown[]
  responseAttempts: number
  responses: EvidenceResponseBody[]
  offlineResponses: boolean
  injectStaleLease: boolean
}

interface DiagnosticCollector {
  collectDiagnosticBundle(options: Record<string, unknown>): Promise<Record<string, unknown>>
}

interface TosEvidenceHelperModule {
  createTosEvidenceHelper(options: Record<string, unknown>): { start(): void; stop(): void }
}

let serverProcess: ChildProcessWithoutNullStreams | null = null
let temporaryRoot = ''
let observerUrl = ''
let tosUrl = ''
let serverOutput = ''

runE2E('Electron helper -> TOS bridge -> Run Observer full chain', () => {
  beforeAll(async () => {
    const [observerPort, tosPort] = await Promise.all([freePort(), freePort()])
    observerUrl = `http://127.0.0.1:${observerPort}`
    tosUrl = `http://127.0.0.1:${tosPort}`
    temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'tos-electron-observer-e2e-'))
    serverOutput = `root=${root}\npython=${pythonExecutable}\nscript=${path.join(electronRoot, 'scripts', 'run-observer-electron-e2e-server.py')}\n`
    serverProcess = spawn(
      pythonExecutable,
      [
        path.join(electronRoot, 'scripts', 'run-observer-electron-e2e-server.py'),
        '--observer-port', String(observerPort),
        '--tos-port', String(tosPort),
      ],
      { cwd: root, shell: false },
    )
    const rememberOutput = (chunk: Buffer): void => {
      serverOutput = `${serverOutput}${chunk.toString('utf8')}`.slice(-24_000)
    }
    serverProcess.stdout.on('data', rememberOutput)
    serverProcess.stderr.on('data', rememberOutput)
    await waitUntil(async () => {
      const [observer, tos] = await Promise.all([
        fetch(`${observerUrl}/healthz`).catch(() => null),
        fetch(`${tosUrl}/__e2e/state`).catch(() => null),
      ])
      return observer?.ok === true && tos?.ok === true
    }, 25_000, () => `E2E servers did not become ready.\n${serverOutput}`)
  }, 30_000)

  afterAll(async () => {
    serverProcess?.kill()
    serverProcess = null
    if (temporaryRoot) await rm(temporaryRoot, { recursive: true, force: true })
  })

  it('spools offline evidence, recovers a stale lease, paginates full logs, and isolates reused run IDs', async () => {
    const collector = await import(
      // @ts-expect-error The production Electron ESM helper has no declaration file.
      '../../../../run-observer/sdk/node/src/diagnostic-collector.mjs'
    ) as DiagnosticCollector
    const helperModule = await import(
      // @ts-expect-error The production Electron ESM helper has no declaration file.
      '../../../../tms-electron-app/run-observer-helper/index.mjs'
    ) as TosEvidenceHelperModule

    const runId = 'reused-electron-run'
    const attemptId = 'reused-electron-attempt'
    const instanceA = 'tos-helper-instance-e2e-a'
    const instanceB = 'tos-helper-instance-e2e-b'
    const helperA = await makeHelperFixture('a', instanceA, 'INSTANCE-A', runId, attemptId, collector)
    const helperB = await makeHelperFixture('b', instanceB, 'INSTANCE-B', runId, attemptId, collector)
    const controllerA = helperModule.createTosEvidenceHelper({
      ...helperA.helperOptions,
      request: makeHelperRequest(helperA.stats),
    })
    const controllerB = helperModule.createTosEvidenceHelper({
      ...helperB.helperOptions,
      request: makeHelperRequest(helperB.stats),
    })
    controllerA.start()
    controllerB.start()

    try {
      await waitUntil(async () => {
        const state = await jsonRequest<{ registrations: number }>(`${tosUrl}/__e2e/state`)
        return state.registrations === 2
      }, 10_000, () => `Both helpers did not register.\n${serverOutput}`)

      for (const registration of [...helperA.stats.registrations, ...helperB.stats.registrations]) {
        const serialized = JSON.stringify(registration)
        expect(serialized).not.toContain('localPath')
        expect(serialized).not.toContain(temporaryRoot)
      }

      setElectronWindow(instanceA, helperA)
      const portalA = await import('./runObserverBridge')
      await portalA.recordRunStartedFailOpen(
        { runId, moduleId: 'shipping', startedAt: '2026-08-13T00:00:00.000Z' },
        { backendBaseUrl: tosUrl },
      )

      vi.resetModules()
      setElectronWindow(instanceB, helperB)
      const portalB = await import('./runObserverBridge')
      await portalB.recordRunStartedFailOpen(
        { runId, moduleId: 'shipping', startedAt: '2026-08-13T00:00:01.000Z' },
        { backendBaseUrl: tosUrl },
      )

      helperA.stats.offlineResponses = true
      setElectronWindow(instanceA, helperA)
      await portalA.recordRunFinishedFailOpen({
        run: { runId, moduleId: 'shipping', finishedAt: '2026-08-13T00:01:00.000Z' },
        status: 'failed',
        message: 'INSTANCE-A timeout at upload',
        result: failureResult(attemptId, 'INSTANCE-A'),
        backendBaseUrl: tosUrl,
      })
      setElectronWindow(instanceB, helperB)
      await portalB.recordRunFinishedFailOpen({
        run: { runId, moduleId: 'shipping', finishedAt: '2026-08-13T00:01:01.000Z' },
        status: 'failed',
        message: 'INSTANCE-B selector failed',
        result: failureResult(attemptId, 'INSTANCE-B'),
        backendBaseUrl: tosUrl,
      })

      await waitUntil(async () => (
        helperA.stats.responseAttempts > 0
        && (await jsonFiles(helperA.evidenceOutboxDir)).length > 0
      ), 10_000, () => 'Offline evidence response was not retained in the real helper outbox.')
      helperA.stats.offlineResponses = false

      const runs = await waitForAnalysedRuns(runId, 2)
      expect(new Set(runs.map(run => run.canonicalRunKey)).size).toBe(2)
      expect(new Set(runs.map(run => run.instanceId))).toEqual(new Set([instanceA, instanceB]))
      expect(helperA.stats.responses.some(response => response.status === 'fulfilled')).toBe(true)
      expect(helperB.stats.responses.some(response => response.status === 'fulfilled')).toBe(true)
      expect(messages(helperA.stats.responses).every(message => message.includes('INSTANCE-A'))).toBe(true)
      expect(messages(helperB.stats.responses).every(message => message.includes('INSTANCE-B'))).toBe(true)

      const runA = runs.find(run => run.instanceId === instanceA)
      expect(runA?.canonicalRunKey).toMatch(/^[a-f0-9]{64}$/)
      const responseStart = helperA.stats.responses.length
      helperA.stats.injectStaleLease = true
      const assistant = await fetch(
        `${observerUrl}/internal/v1/runs/by-key/${runA?.canonicalRunKey}/assistant:answer`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${internalToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ question: 'Continue with more full log context.' }),
        },
      )
      expect(assistant.status).toBe(200)
      const assistantBody = await assistant.json() as { answer?: { evidence?: unknown[] } }
      expect(assistantBody.answer?.evidence?.length).toBeGreaterThan(0)

      await waitUntil(
        async () => helperA.stats.registrationCalls >= 2,
        10_000,
        () => 'Helper did not re-register after the TOS bridge returned a stale-lease 409.',
      )
      const assistantResponses = helperA.stats.responses.slice(responseStart)
      const pagesByRequest = new Map<string, EvidenceResponseBody>()
      for (const response of assistantResponses) {
        if (response.status === 'fulfilled' && response.requestId) {
          pagesByRequest.set(response.requestId, response)
        }
      }
      const pages = [...pagesByRequest.values()]
      const lineNumbers = pages.flatMap(page => page.evidence?.lines?.map(line => line.lineNumber || 0) || [])
      expect(pages.length).toBeGreaterThanOrEqual(3)
      expect(lineNumbers.length).toBeGreaterThan(100)
      expect(new Set(lineNumbers).size).toBe(lineNumbers.length)
      expect(pages[0]?.previousCursor).not.toBe('')
      expect(pages[1]?.previousCursor).not.toBe(pages[0]?.previousCursor)

      const evidenceWire = JSON.stringify([
        ...helperA.stats.responses,
        ...helperB.stats.responses,
      ])
      expect(evidenceWire).not.toContain(temporaryRoot)
      expect(evidenceWire).not.toContain('TOPSECRET')
      expect(evidenceWire).not.toContain('signed-download-secret')
      await waitUntil(
        async () => (await jsonFiles(helperA.evidenceOutboxDir)).length === 0,
        5_000,
        () => 'Recovered evidence response remained in the local helper outbox.',
      )

      const ambiguous = await fetch(
        `${observerUrl}/internal/v1/runs/tos/desktop-e2e/${runId}`,
        { headers: { Authorization: `Bearer ${internalToken}` } },
      )
      expect(ambiguous.status).toBe(409)
    } finally {
      controllerA.stop()
      controllerB.stop()
    }
  }, 60_000)
})

async function makeHelperFixture(
  label: string,
  instanceId: string,
  marker: string,
  runId: string,
  attemptId: string,
  collector: DiagnosticCollector,
): Promise<{
  stats: HelperStats
  evidenceOutboxDir: string
  helperOptions: Record<string, unknown>
  electronApi: Record<string, unknown>
}> {
  const helperRoot = path.join(temporaryRoot, label)
  const logsDir = path.join(helperRoot, 'logs')
  const evidenceOutboxDir = path.join(helperRoot, 'evidence-outbox')
  const diagnosticOutboxDir = path.join(helperRoot, 'diagnostic-outbox')
  const diagnosticsLogPath = path.join(logsDir, 'diagnostics.jsonl')
  const backendLogPath = path.join(logsDir, 'backend.log')
  const launcherLogPath = path.join(logsDir, 'automation-launcher.log')
  const automationLogPath = path.join(logsDir, 'shipping.log')
  await mkdir(logsDir, { recursive: true })
  await writeFile(diagnosticsLogPath, `${runId} ${attemptId} ${marker} diagnostics\n`)
  await writeFile(backendLogPath, `${runId} ${attemptId} ${marker} backend\n`)
  await writeFile(launcherLogPath, `${runId} ${attemptId} ${marker} launcher\n`)
  const logLines = Array.from({ length: 12_050 }, (_, index) => (
    `2026-08-13T00:00:${String(index % 60).padStart(2, '0')}Z ${runId} ${attemptId} ${marker} line-${index + 1} token=TOPSECRET https://example.invalid/file?sign=signed-download-secret`
  ))
  await writeFile(automationLogPath, logLines.join('\n'))
  const stats: HelperStats = {
    registrationCalls: 0,
    registrations: [],
    responseAttempts: 0,
    responses: [],
    offlineResponses: false,
    injectStaleLease: false,
  }

  const collectRunDiagnostic = async (input: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const bundle = await collector.collectDiagnosticBundle({
      ...input,
      instanceId,
      sourceSystem: 'tos',
      environment: 'desktop-e2e',
      sourceVersion: 'e2e',
      helperVersion: 'e2e',
      allowedRoots: [logsDir],
      logFiles: [diagnosticsLogPath, backendLogPath, launcherLogPath, automationLogPath],
    })
    await writeFile(
      path.join(diagnosticOutboxDir, `${String(bundle.bundleId)}.json`),
      JSON.stringify(bundle),
    ).catch(async () => {
      await mkdir(diagnosticOutboxDir, { recursive: true })
      await writeFile(path.join(diagnosticOutboxDir, `${String(bundle.bundleId)}.json`), JSON.stringify(bundle))
    })
    return { success: true, bundle, instanceId }
  }
  const listPendingRunDiagnostics = async (): Promise<Record<string, unknown>[]> => {
    const names = await jsonFiles(diagnosticOutboxDir)
    return Promise.all(names.map(async name => JSON.parse(
      await readFile(path.join(diagnosticOutboxDir, name), 'utf8'),
    ) as Record<string, unknown>))
  }
  const acknowledgeRunDiagnostic = async (bundleId: string): Promise<Record<string, unknown>> => {
    await unlink(path.join(diagnosticOutboxDir, `${bundleId}.json`)).catch(() => undefined)
    return { success: true, bundleId }
  }
  return {
    stats,
    evidenceOutboxDir,
    helperOptions: {
      instanceId,
      helperVersion: 'e2e',
      outboxDir: evidenceOutboxDir,
      logsDir,
      diagnosticsLogPath,
      backendLogPath,
      launcherLogPath,
      allowedRoots: [logsDir],
      getAutomationEntries: () => [{ id: 'shipping', name: `Shipping ${marker}` }],
    },
    electronApi: {
      getRunObserverContext: async () => ({ success: true, instanceId, helperVersion: 'e2e' }),
      collectRunDiagnostic,
      listPendingRunDiagnostics,
      acknowledgeRunDiagnostic,
    },
  }
}

function makeHelperRequest(stats: HelperStats): (request: HelperRequest) => Promise<HelperResponse> {
  return async (request: HelperRequest): Promise<HelperResponse> => {
    const requestPath = request.path.replace('waitSeconds=25', 'waitSeconds=1')
    if (!requestPath.startsWith('/api/')) throw new Error(`Unexpected helper path: ${requestPath}`)
    if (requestPath === '/api/run-observer/helpers/register') {
      stats.registrationCalls += 1
      stats.registrations.push(request.body)
    }
    if (requestPath === '/api/run-observer/evidence-responses') {
      stats.responseAttempts += 1
      stats.responses.push((request.body || {}) as EvidenceResponseBody)
      if (stats.offlineResponses) return { ok: false, status: 503, bodyText: '{}' }
      if (stats.injectStaleLease) {
        stats.injectStaleLease = false
        await fetch(`${tosUrl}/__e2e/reset-helper-bridge`, { method: 'POST' })
      }
    }
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), Math.min(4_000, request.timeoutMs || 4_000))
    try {
      const response = await fetch(`${tosUrl}${requestPath}`, {
        method: request.method || 'GET',
        headers: request.body === undefined ? undefined : { 'Content-Type': 'application/json' },
        body: request.body === undefined ? undefined : JSON.stringify(request.body),
        signal: controller.signal,
      })
      return { ok: response.ok, status: response.status, bodyText: await response.text() }
    } catch {
      return { ok: false, status: 503, bodyText: '{}' }
    } finally {
      clearTimeout(timeout)
    }
  }
}

function setElectronWindow(instanceId: string, fixture: { electronApi: Record<string, unknown> }): void {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      electronAPI: fixture.electronApi,
      location: { pathname: '/', protocol: 'http:' },
      dispatchEvent: () => true,
      localStorage: new Map<string, string>(),
      __instanceId: instanceId,
    },
  })
}

function failureResult(attemptId: string, marker: string): Record<string, unknown> {
  return {
    attemptId,
    failedStepId: 'upload-step',
    errorCode: 'UPLOAD_TIMEOUT',
    steps: [
      { stepId: 'login', name: 'Login', status: 'success', message: `${marker} logged in` },
      { stepId: 'upload-step', name: 'Upload', status: 'failed', message: `${marker} timeout` },
    ],
  }
}

async function waitForAnalysedRuns(runId: string, count: number): Promise<Array<{
  canonicalRunKey: string
  instanceId: string
}>> {
    let matched: Array<{ canonicalRunKey: string; instanceId: string }> = []
  let lastItems: unknown[] = []
  await waitUntil(async () => {
    const payload = await jsonRequest<{
      items?: Array<{ runId?: string; canonicalRunKey?: string; instanceId?: string }>
    }>(`${observerUrl}/internal/v1/runs?pageSize=100`, {
      headers: { Authorization: `Bearer ${internalToken}` },
    })
    lastItems = payload.items || []
    matched = (payload.items || [])
      .filter(run => run.runId === runId)
      .map(run => ({
        canonicalRunKey: String(run.canonicalRunKey || ''),
        instanceId: String(run.instanceId || ''),
      }))
    if (matched.length !== count) return false
    const details = await Promise.all(matched.map(run => jsonRequest<{
      analyses?: unknown[]
    }>(`${observerUrl}/internal/v1/runs/by-key/${run.canonicalRunKey}`, {
      headers: { Authorization: `Bearer ${internalToken}` },
    })))
    return details.every(detail => (detail.analyses || []).length > 0)
  }, 20_000, () => `Expected ${count} analysed runs, got ${matched.length}. Items=${JSON.stringify(lastItems)}\n${serverOutput}`)
  return matched
}

function messages(responses: EvidenceResponseBody[]): string[] {
  return responses.flatMap(response => response.evidence?.lines?.map(line => String(line.message || '')) || [])
}

async function jsonFiles(directory: string): Promise<string[]> {
  return (await readdir(directory).catch(() => [])).filter(name => name.endsWith('.json')).sort()
}

async function jsonRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init)
  if (!response.ok) throw new Error(`${url} returned ${response.status}: ${await response.text()}`)
  return await response.json() as T
}

async function waitUntil(
  probe: () => Promise<boolean>,
  timeoutMs: number,
  message: () => string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await probe().catch(() => false)) return
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error(message())
}

async function freePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        server.close()
        reject(new Error('Unable to allocate a loopback port.'))
        return
      }
      const port = address.port
      server.close(error => error ? reject(error) : resolve(port))
    })
  })
}
