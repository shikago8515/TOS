import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import {
  createLoopbackRequest,
  localDevelopmentBackendInstanceId,
  localDevelopmentInstanceId,
  readLocalAutomationEntries,
} from './run-observer-evidence-helper.mjs'
import { buildTosSourceRegistry } from '../../tms-electron-app/run-observer-helper/registry.mjs'


const repoRoot = resolve(import.meta.dirname, '..', '..')

test('local helper shares one stable instance id with the browser bridge', () => {
  assert.equal(localDevelopmentInstanceId, 'tos-browser-local-development')
  assert.match(localDevelopmentBackendInstanceId, /^tos-backend-[A-Za-z0-9._-]+$/)
  assert.notEqual(localDevelopmentBackendInstanceId, localDevelopmentInstanceId)
})

test('local browser and backend evidence responses use isolated outbox identities', () => {
  const browserOutbox = join(repoRoot, '.tos-local', 'run-observer', 'evidence-responses', localDevelopmentInstanceId)
  const backendOutbox = join(repoRoot, '.tos-local', 'run-observer', 'evidence-responses', localDevelopmentBackendInstanceId)
  assert.notEqual(browserOutbox, backendOutbox)
})

test('standalone local helper keeps its polling timer alive', async () => {
  const launcherSource = await readFile(
    join(repoRoot, 'scripts', 'local', 'run-observer-evidence-helper.mjs'),
    'utf8',
  )
  const pollerSource = await readFile(
    join(repoRoot, 'tms-electron-app', 'run-observer-helper', 'poller.mjs'),
    'utf8',
  )

  assert.match(launcherSource, /keepProcessAlive:\s*true/)
  assert.match(pollerSource, /if \(!options\.keepProcessAlive\) timer\.unref/)
})

test('local helper registers business modules against the bounded backend log', async () => {
  const runtimeDir = join(repoRoot, '.tos-local', 'runtime')
  const logPath = join(runtimeDir, 'backend.stderr.log')
  const entries = await readLocalAutomationEntries(repoRoot, logPath)
  const sources = buildTosSourceRegistry({
    diagnosticsLogPath: join(runtimeDir, 'observer.stderr.log'),
    backendLogPath: logPath,
    launcherLogPath: join(runtimeDir, 'backend.stdout.log'),
    logsDir: runtimeDir,
    automationEntries: entries,
  })

  const shipping = sources.find((source) => source.component === 'shipping')
  const backend = sources.find((source) => source.component === 'tms-backend')
  assert.ok(shipping)
  assert.ok(backend)
  assert.equal(shipping.localPath, resolve(logPath))
  assert.equal(backend.localPath, resolve(logPath))
})

test('loopback transport serializes JSON and returns the response body', async () => {
  const calls = []
  const request = createLoopbackRequest({
    backendUrl: 'http://127.0.0.1:8000',
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options })
      return new Response('{"ok":true}', { status: 200 })
    },
  })

  const response = await request({ method: 'POST', path: '/api/test', body: { value: 1 } })

  assert.equal(response.ok, true)
  assert.equal(response.bodyText, '{"ok":true}')
  assert.equal(calls[0].url, 'http://127.0.0.1:8000/api/test')
  assert.equal(calls[0].options.body, '{"value":1}')
})
