import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { appendFile, mkdir, readFile, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  buildTosSourceRegistry,
  collectEvidencePage,
  publicSourceRegistry,
  validateEvidenceRequest,
} from '../run-observer-evidence-helper.mjs'
import { createEvidenceOutbox } from '../run-observer-helper/outbox.mjs'
import { createEvidencePoller } from '../run-observer-helper/poller.mjs'
import { FULL_LOG_ATTACHMENT_CAPABILITY } from '../run-observer-helper/registry.mjs'
import { createEvidenceTransport } from '../run-observer-helper/transport.mjs'

function buildRequest(overrides = {}) {
  return {
    requestId: 'request-1234',
    leaseId: 'lease-1234',
    instanceId: 'tos-helper-instance-1234',
    component: 'shipping.log',
    direction: 'after',
    maxLines: 137,
    maxBytes: 2 * 1024 * 1024,
    query: 'run-123',
    ...overrides,
  }
}

async function withTimeout(promise, message) {
  let timer
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), 2000)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

test('registration publishes logical sources without local paths', () => {
  const registry = publicSourceRegistry([{
    sourceId: 'shipping.log',
    kind: 'text',
    component: 'shipping',
    label: 'Shipping automation',
    localPath: 'C:\\Users\\secret\\shipping.log',
  }])

  assert.deepEqual(registry, [{
    sourceId: 'shipping.log',
    kind: 'text',
    component: 'shipping',
    label: 'Shipping automation',
    capabilities: ['search', 'time-range', 'cursor-before', 'cursor-after', 'level-filter'],
  }])
  assert.equal(JSON.stringify(registry).includes('localPath'), false)
  assert.equal(JSON.stringify(registry).includes('C:\\'), false)
})

test('registers only the current binding helper-runtime source without exposing its local scope', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tos-evidence-registry-'))
  try {
    const backendLogPath = path.join(directory, 'backend.log')
    const launcherLogPath = path.join(directory, 'automation-launcher.log')
    await writeFile(backendLogPath, 'backend ready\n')
    await writeFile(launcherLogPath, 'launcher ready\n')
    const registry = buildTosSourceRegistry({
      diagnosticsLogPath: path.join(directory, 'diagnostics.jsonl'),
      backendLogPath,
      launcherLogPath,
      logsDir: directory,
      automationEntries: [],
      bindingSession: {
        bindingId: '11111111-1111-4111-8111-111111111111',
        bindingIssuedAt: '2026-08-30T01:00:00.000Z',
        logPath: path.join(directory, 'binding-sessions', 'opaque.jsonl'),
      },
    })
    const helperRuntime = registry.find((item) => item.component === 'helper-runtime')
    assert.equal(helperRuntime.sourceId, 'helper.runtime')
    assert.equal(helperRuntime.bindingId, '11111111-1111-4111-8111-111111111111')
    const errorDiagnostics = registry.find((item) => item.sourceId === 'electron.diagnostics')
    assert.equal(errorDiagnostics.component, 'electron-main')
    assert.equal(errorDiagnostics.label, 'TOS desktop error diagnostics')
    assert.equal(errorDiagnostics.bindingId, '11111111-1111-4111-8111-111111111111')
    for (const sourceId of ['electron.backend', 'tos.backend', 'automation.launcher']) {
      assert.equal(
        registry.find((item) => item.sourceId === sourceId).bindingId,
        '11111111-1111-4111-8111-111111111111',
      )
    }
    assert.equal(
      registry.find((item) => item.sourceId === 'electron.backend').capabilities
        .includes(FULL_LOG_ATTACHMENT_CAPABILITY),
      true,
    )
    assert.equal(
      registry.find((item) => item.sourceId === 'automation.launcher').capabilities
        .includes(FULL_LOG_ATTACHMENT_CAPABILITY),
      true,
    )
    assert.equal(
      registry.find((item) => item.sourceId === 'tos.backend').capabilities
        .includes(FULL_LOG_ATTACHMENT_CAPABILITY),
      false,
    )
    const published = publicSourceRegistry([helperRuntime])[0]
    assert.equal(JSON.stringify(published).includes('bindingId'), false)
    assert.equal(JSON.stringify(published).includes('localPath'), false)
    const publishedDiagnostics = publicSourceRegistry([errorDiagnostics])[0]
    assert.equal(JSON.stringify(publishedDiagnostics).includes('bindingId'), false)
    assert.equal(JSON.stringify(publishedDiagnostics).includes('localPath'), false)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('full log attachment capability requires an existing direct ordinary log file', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tos-evidence-attachment-boundary-'))
  const logsDir = path.join(root, 'logs')
  try {
    const ordinaryLogPath = path.join(logsDir, 'ordinary.log')
    const missingLogPath = path.join(logsDir, 'missing.log')
    const directoryLogPath = path.join(logsDir, 'directory.log')
    const nestedLogPath = path.join(logsDir, 'nested', 'nested.log')
    const symlinkLogPath = path.join(logsDir, 'symlink.log')
    const symlinkTarget = path.join(root, 'outside-directory')
    await mkdir(path.dirname(nestedLogPath), { recursive: true })
    await mkdir(directoryLogPath)
    await mkdir(symlinkTarget)
    await writeFile(ordinaryLogPath, 'ordinary log\n')
    await writeFile(nestedLogPath, 'nested log\n')
    await symlink(symlinkTarget, symlinkLogPath, process.platform === 'win32' ? 'junction' : 'dir')

    const registry = buildTosSourceRegistry({
      diagnosticsLogPath: path.join(logsDir, 'diagnostics.jsonl'),
      backendLogPath: path.join(logsDir, 'backend.log'),
      launcherLogPath: path.join(logsDir, 'automation-launcher.log'),
      logsDir,
      automationEntries: [
        { id: 'ordinary', logPath: ordinaryLogPath },
        { id: 'missing', logPath: missingLogPath },
        { id: 'directory', logPath: directoryLogPath },
        { id: 'nested', logPath: nestedLogPath },
        { id: 'symlink', logPath: symlinkLogPath },
      ],
    })
    const hasAttachment = (component) => registry
      .find((item) => item.component === component)
      .capabilities.includes(FULL_LOG_ATTACHMENT_CAPABILITY)

    assert.equal(hasAttachment('ordinary'), true)
    assert.equal(hasAttachment('missing'), false)
    assert.equal(hasAttachment('directory'), false)
    assert.equal(hasAttachment('nested'), false)
    assert.equal(hasAttachment('symlink'), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('binding-scoped helper evidence cannot read an old session before or after rebind', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tos-binding-evidence-'))
  const oldBindingId = '11111111-1111-4111-8111-111111111111'
  const currentBindingId = '22222222-2222-4222-8222-222222222222'
  let activeBindingId = currentBindingId
  try {
    const oldLogPath = path.join(directory, 'old.jsonl')
    const currentLogPath = path.join(directory, 'current.jsonl')
    await writeFile(oldLogPath, '{"timestamp":"2026-08-30T01:00:00.000Z","event":"old-secret-event"}\n')
    await writeFile(
      currentLogPath,
      '{"timestamp":"2026-08-30T01:30:00.000Z","event":"old-same-file-event"}\n'
        + 'malformed historical line must-not-leak\n'
        + '{"timestamp":"2026-08-30T02:00:00.000Z","event":"current-session-event"}\n',
    )
    const currentSource = {
      sourceId: 'helper.runtime',
      kind: 'jsonl',
      component: 'helper-runtime',
      label: 'TOS Helper current binding runtime',
      localPath: currentLogPath,
      bindingId: currentBindingId,
      bindingIssuedAt: '2026-08-30T02:00:00.000Z',
    }
    const options = {
      instanceId: 'tos-helper-instance-1234',
      allowedRoots: [directory],
      sources: [currentSource],
      getDeviceContext: () => ({ bindingId: activeBindingId }),
    }
    const request = buildRequest({
      component: 'helper-runtime',
      query: '',
      timeRange: { start: '2026-08-30T00:00:00.000Z', end: '2026-08-30T03:00:00.000Z' },
    })

    const current = await collectEvidencePage(request, options)
    assert.equal(current.status, 'fulfilled')
    assert.match(current.evidence.lines[0].message, /current-session-event/)
    assert.doesNotMatch(current.evidence.lines[0].message, /old-secret-event/)
    assert.doesNotMatch(JSON.stringify(current.evidence.lines), /old-same-file-event/)
    assert.doesNotMatch(JSON.stringify(current.evidence.lines), /must-not-leak/)
    assert.equal(current.evidence.source.sourceId, 'helper.runtime')
    assert.equal(current.evidence.sourceAvailability.available, true)
    assert.equal(current.evidence.sourceAvailability.fileExists, true)

    activeBindingId = oldBindingId
    const afterRebind = await collectEvidencePage({ ...request, requestId: 'request-after-rebind' }, options)
    assert.equal(afterRebind.status, 'denied')
    assert.equal(afterRebind.reason, 'binding_session_inactive')

    const missingActiveContext = await collectEvidencePage(
      { ...request, requestId: 'request-no-active-context' },
      { ...options, getDeviceContext: undefined },
    )
    assert.equal(missingActiveContext.status, 'denied')
  } finally {
    // Windows can briefly retain directory entries after synchronous rename/
    // unlink operations. Let fs.rm retry that transient ENOTEMPTY condition.
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

test('an existing source with no post-binding lines is unavailable instead of a fulfilled empty success', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tos-empty-evidence-'))
  const bindingId = '55555555-5555-4555-8555-555555555555'
  try {
    const logPath = path.join(directory, 'diagnostics.jsonl')
    await writeFile(logPath, '{"timestamp":"2026-08-30T01:00:00.000Z","event":"old-error"}\n')
    const response = await collectEvidencePage(buildRequest({
      component: 'electron.diagnostics',
      runId: '',
      query: '',
      timeRange: { start: '2026-08-30T00:00:00.000Z', end: '2026-08-30T04:00:00.000Z' },
    }), {
      instanceId: 'tos-helper-instance-1234',
      allowedRoots: [logPath],
      sources: [{
        sourceId: 'electron.diagnostics',
        kind: 'jsonl',
        component: 'electron-main',
        label: 'TOS desktop error diagnostics',
        localPath: logPath,
        bindingId,
        bindingIssuedAt: '2026-08-30T02:00:00.000Z',
      }],
      getDeviceContext: () => ({ bindingId }),
    })

    assert.equal(response.status, 'unavailable')
    assert.equal(response.reason, 'no_matching_evidence')
    assert.equal(response.returnedBytes, 0)
    assert.deepEqual(response.evidence.lines, [])
    assert.deepEqual(response.evidence.sourceAvailability, {
      available: true,
      fileExists: true,
      emptyReason: 'no_matching_evidence',
      lastModifiedAt: response.evidence.sourceAvailability.lastModifiedAt,
    })
    assert.ok(Number.isFinite(Date.parse(response.evidence.sourceAvailability.lastModifiedAt)))
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('explicit full-log export includes the complete existing file while the model preview stays binding scoped', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tos-byte-boundary-evidence-'))
  const bindingId = '77777777-7777-4777-8777-777777777777'
  try {
    const logPath = path.join(directory, 'shipping-automation-demo.log')
    const oldLine = '[shipping-automation] historical line before binding\n'
    await writeFile(logPath, oldLine)
    const beforeAppend = await stat(logPath)
    const capturedAt = new Date().toISOString()
    await appendFile(logPath, '[shipping-automation] newly appended line after binding password=must-not-leak\n')
    const response = await collectEvidencePage(buildRequest({
      component: 'shipping-automation-demo',
      runId: '',
      query: '',
      levels: [],
      attachment: { format: 'text', maxBytes: 20 * 1024 * 1024 },
      timeRange: { start: '2026-08-30T00:00:00.000Z', end: '2026-08-30T23:59:59.000Z' },
    }), {
      instanceId: 'tos-helper-instance-1234',
      allowedRoots: [logPath],
      sources: [{
        sourceId: 'automation.shipping-automation-demo',
        kind: 'text',
        component: 'shipping-automation-demo',
        label: 'Shipping automation',
        localPath: logPath,
        capabilities: [FULL_LOG_ATTACHMENT_CAPABILITY],
        bindingId,
        bindingIssuedAt: '2026-08-30T00:00:00.000Z',
        bindingBoundary: {
          capturedAt,
          existed: true,
          startOffset: Buffer.byteLength(oldLine, 'utf8'),
          dev: String(beforeAppend.dev),
          ino: String(beforeAppend.ino),
          birthtimeMs: beforeAppend.birthtimeMs,
        },
      }],
      getDeviceContext: () => ({ bindingId }),
    })

    assert.equal(response.status, 'fulfilled')
    assert.equal(response.evidence.lines.length, 1)
    assert.match(response.evidence.lines[0].message, /newly appended line after binding/)
    assert.doesNotMatch(JSON.stringify(response.evidence.lines), /historical line before binding/)
    assert.deepEqual(
      {
        filename: response.evidence.attachment.filename,
        contentType: response.evidence.attachment.contentType,
        lineCount: response.evidence.attachment.lineCount,
        truncated: response.evidence.attachment.truncated,
        redacted: response.evidence.attachment.redacted,
      },
      {
        filename: 'shipping-automation-demo.log',
        contentType: 'text/plain; charset=utf-8',
        lineCount: 2,
        truncated: false,
        redacted: true,
      },
    )
    assert.match(response.evidence.attachment.content, /newly appended line after binding/)
    assert.match(response.evidence.attachment.content, /historical line before binding/)
    assert.match(response.evidence.attachment.content, /\[redacted\]/)
    assert.doesNotMatch(response.evidence.attachment.content, /must-not-leak/)
    assert.equal(
      response.evidence.attachment.sha256,
      createHash('sha256').update(response.evidence.attachment.content, 'utf8').digest('hex'),
    )
    assert.equal(
      response.evidence.attachment.sizeBytes,
      Buffer.byteLength(response.evidence.attachment.content, 'utf8'),
    )
    assert.ok(response.returnedBytes > response.evidence.attachment.sizeBytes)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('downloadable log snapshots keep the newest redacted content inside the requested and 20 MiB caps', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tos-log-attachment-'))
  try {
    const logPath = path.join(directory, 'dispatch-automation.log')
    await writeFile(
      logPath,
      Array.from({ length: 700 }, (_, index) => (
        `dispatch marker-${String(index).padStart(3, '0')} token=private-${index}`
      )).join('\n'),
    )
    const response = await collectEvidencePage(buildRequest({
      component: 'automation.dispatch-automation',
      runId: '',
      query: '',
      levels: [],
      maxLines: 2,
      attachment: { format: 'text', maxBytes: 4096 },
    }), {
      instanceId: 'tos-helper-instance-1234',
      allowedRoots: [logPath],
      sources: [{
        sourceId: 'automation.dispatch-automation',
        kind: 'text',
        component: 'dispatch-automation',
        label: 'Dispatch automation',
        localPath: logPath,
        capabilities: [FULL_LOG_ATTACHMENT_CAPABILITY],
      }],
    })

    assert.equal(response.status, 'fulfilled')
    assert.equal(response.evidence.attachment.filename, 'dispatch-automation.log')
    assert.equal(response.evidence.attachment.truncated, true)
    assert.ok(response.evidence.attachment.sizeBytes <= 4096)
    assert.match(response.evidence.attachment.content, /marker-699/)
    assert.doesNotMatch(response.evidence.attachment.content, /marker-000|private-/)
    assert.match(response.evidence.attachment.content, /\[redacted\]/)
    assert.equal(
      response.evidence.attachment.lineCount,
      response.evidence.attachment.content.trimEnd().split('\n').length,
    )
    assert.equal(JSON.stringify(response).includes(logPath), false)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('an empty canonical log produces a valid zero-byte attachment', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tos-empty-log-attachment-'))
  try {
    const logPath = path.join(directory, 'empty.log')
    await writeFile(logPath, '')
    const response = await collectEvidencePage(buildRequest({
      component: 'automation.empty',
      runId: '',
      query: '',
      levels: [],
      attachment: { format: 'text', maxBytes: 4096 },
    }), {
      instanceId: 'tos-helper-instance-1234',
      allowedRoots: [logPath],
      sources: [{
        sourceId: 'automation.empty',
        kind: 'text',
        component: 'empty',
        label: 'Empty log',
        localPath: logPath,
        capabilities: [FULL_LOG_ATTACHMENT_CAPABILITY],
      }],
    })

    assert.equal(response.status, 'fulfilled')
    assert.equal(response.returnedBytes, 0)
    assert.deepEqual(response.evidence.lines, [])
    assert.deepEqual(response.evidence.attachment, {
      filename: 'empty.log',
      content: '',
      contentType: 'text/plain; charset=utf-8',
      lineCount: 0,
      sizeBytes: 0,
      sha256: createHash('sha256').update('', 'utf8').digest('hex'),
      truncated: false,
      redacted: true,
    })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('a canonical Unicode log preserves its safe original attachment filename', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tos-unicode-log-attachment-'))
  try {
    const logPath = path.join(directory, '运行 日志.log')
    await writeFile(logPath, 'failure password=private-value\n')
    const response = await collectEvidencePage(buildRequest({
      component: 'automation.local-log-safe',
      runId: '',
      query: '',
      levels: [],
      attachment: { format: 'text', maxBytes: 4096 },
    }), {
      instanceId: 'tos-helper-instance-1234',
      allowedRoots: [logPath],
      sources: [{
        sourceId: 'automation.local-log-safe',
        kind: 'text',
        component: 'local-log-safe',
        label: '运行 日志.log',
        localPath: logPath,
        capabilities: [FULL_LOG_ATTACHMENT_CAPABILITY],
      }],
    })

    assert.equal(response.status, 'fulfilled')
    assert.equal(response.evidence.attachment.filename, '运行 日志.log')
    assert.match(response.evidence.attachment.content, /\[redacted\]/)
    assert.doesNotMatch(response.evidence.attachment.content, /private-value/)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('log attachment requests require a canonical full-log capability instead of a caller-shaped path', async () => {
  const normalized = validateEvidenceRequest(buildRequest({
    attachment: { format: 'text', maxBytes: 20 * 1024 * 1024 },
  }), 'tos-helper-instance-1234')
  assert.deepEqual(normalized.attachment, { format: 'text', maxBytes: 20 * 1024 * 1024 })
  assert.equal(normalized.maxLines, 137)
  assert.equal(normalized.maxBytes, 256 * 1024)
  for (const attachment of [
    { format: 'text', maxBytes: 20 * 1024 * 1024 + 1 },
    { format: 'zip', maxBytes: 4096 },
    { format: 'text', maxBytes: 4096, path: 'C:\\secret.log' },
    { format: 'text', maxBytes: 4096, arbitrary: true },
  ]) {
    assert.throws(
      () => validateEvidenceRequest(buildRequest({ attachment }), 'tos-helper-instance-1234'),
      /attachment_/,
    )
  }

  const directory = await mkdtemp(path.join(os.tmpdir(), 'tos-log-attachment-denied-'))
  try {
    const logPath = path.join(directory, 'diagnostics.jsonl')
    await writeFile(logPath, '{"event":"private diagnostic"}\n')
    const denied = await collectEvidencePage(buildRequest({
      component: 'electron.diagnostics',
      runId: '',
      query: '',
      attachment: { format: 'text', maxBytes: 4096 },
    }), {
      instanceId: 'tos-helper-instance-1234',
      allowedRoots: [logPath],
      sources: [{
        sourceId: 'electron.diagnostics',
        kind: 'jsonl',
        component: 'electron-main',
        label: 'TOS desktop error diagnostics',
        localPath: logPath,
      }],
    })
    assert.equal(denied.status, 'denied')
    assert.equal(denied.reason, 'attachment_source_not_allowed')

    const aliasLogPath = path.join(directory, 'alias.log')
    await writeFile(aliasLogPath, 'alias evidence\n')
    const aliasDenied = await collectEvidencePage(buildRequest({
      component: 'automation.alias',
      runId: '',
      query: '',
      attachment: { format: 'text', maxBytes: 4096 },
    }), {
      instanceId: 'tos-helper-instance-1234',
      allowedRoots: [aliasLogPath],
      sources: [{
        sourceId: 'automation.alias',
        kind: 'text',
        component: 'alias',
        label: 'Alias only',
        localPath: aliasLogPath,
        capabilities: ['search'],
      }],
    })
    assert.equal(aliasDenied.status, 'denied')
    assert.equal(aliasDenied.reason, 'attachment_source_not_allowed')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('a registered but absent fixed log reports source availability metadata', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tos-missing-evidence-'))
  try {
    const logPath = path.join(directory, 'backend.log')
    const response = await collectEvidencePage(buildRequest({
      component: 'electron.backend',
      runId: '',
      query: '',
    }), {
      instanceId: 'tos-helper-instance-1234',
      allowedRoots: [logPath],
      sources: [{
        sourceId: 'electron.backend',
        kind: 'text',
        component: 'backend',
        label: 'TOS desktop backend',
        localPath: logPath,
      }],
    })

    assert.equal(response.status, 'unavailable')
    assert.equal(response.reason, 'source_file_missing')
    assert.deepEqual(response.evidence.lines, [])
    assert.deepEqual(response.evidence.sourceAvailability, {
      available: false,
      fileExists: false,
      emptyReason: 'source_file_missing',
      lastModifiedAt: '',
    })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('automation package registers explicit canonical business component aliases', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tos-evidence-alias-registry-'))
  const bindingId = '33333333-3333-4333-8333-333333333333'
  try {
    const shippingLogPath = path.join(directory, 'shipping-automation-demo.log')
    await writeFile(shippingLogPath, 'shipping ready\n')
    const registry = buildTosSourceRegistry({
      diagnosticsLogPath: path.join(directory, 'diagnostics.jsonl'),
      backendLogPath: path.join(directory, 'backend.log'),
      launcherLogPath: path.join(directory, 'automation-launcher.log'),
      logsDir: directory,
      automationEntries: [{
        id: 'shipping-automation-demo',
        name: 'Shipping automation',
        logPath: shippingLogPath,
        runObserverComponents: [
          'shipping-automation',
          'xinlongtai-shipping-automation',
          'shipping-automation-2',
          'shipping-automation',
        ],
      }],
      bindingSession: {
        bindingId,
        bindingIssuedAt: '2026-08-30T03:00:00.000Z',
        logPath: path.join(directory, 'binding-sessions', 'opaque.jsonl'),
      },
    })

    const shippingSources = registry.filter((item) => item.localPath.endsWith('shipping-automation-demo.log'))
    assert.deepEqual(shippingSources.map((item) => item.component), [
      'shipping-automation-demo',
      'shipping-automation',
      'xinlongtai-shipping-automation',
      'shipping-automation-2',
    ])
    assert.equal(new Set(shippingSources.map((item) => item.sourceId)).size, 4)
    assert.deepEqual(
      shippingSources.map((item) => item.capabilities.includes(FULL_LOG_ATTACHMENT_CAPABILITY)),
      [true, false, false, false],
    )
    assert.equal(shippingSources.every((item) => item.bindingId === bindingId), true)
    assert.equal(
      shippingSources.every((item) => item.bindingIssuedAt === '2026-08-30T03:00:00.000Z'),
      true,
    )
    assert.equal(
      JSON.stringify(publicSourceRegistry(shippingSources)).includes('bindingId'),
      false,
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('canonical package sources win component names before aliases are registered', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tos-evidence-canonical-registry-'))
  try {
    const packageALogPath = path.join(directory, 'package-a.log')
    const packageBLogPath = path.join(directory, 'package-b.log')
    await writeFile(packageALogPath, 'package a ready\n')
    await writeFile(packageBLogPath, 'package b ready\n')
    const registry = buildTosSourceRegistry({
      diagnosticsLogPath: path.join(directory, 'diagnostics.jsonl'),
      backendLogPath: path.join(directory, 'backend.log'),
      launcherLogPath: path.join(directory, 'automation-launcher.log'),
      logsDir: directory,
      automationEntries: [
        {
          id: 'package-a',
          name: 'Package A',
          logPath: packageALogPath,
          runObserverComponents: ['package-b'],
        },
        {
          id: 'package-b',
          name: 'Package B',
          logPath: packageBLogPath,
        },
      ],
    })
    const packageSources = registry.filter((item) => ['package-a', 'package-b'].includes(item.component))

    assert.deepEqual(packageSources.map((item) => path.basename(item.localPath)), [
      'package-a.log',
      'package-b.log',
    ])
    assert.equal(
      packageSources.every((item) => item.capabilities.includes(FULL_LOG_ATTACHMENT_CAPABILITY)),
      true,
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('adaptive cursor pages have no duplicate lines and respect request budgets', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tos-evidence-test-'))
  try {
    const logPath = path.join(directory, 'shipping.log')
    const lines = Array.from({ length: 700 }, (_, index) => (
      `2026-08-13T01:${String(Math.floor(index / 60)).padStart(2, '0')}:${String(index % 60).padStart(2, '0')}Z run-123 step-${index} token=do-not-return`
    ))
    await writeFile(logPath, lines.join('\n'))
    const options = {
      instanceId: 'tos-helper-instance-1234',
      allowedRoots: [directory],
      sources: [{
        sourceId: 'shipping.log',
        kind: 'text',
        component: 'shipping',
        label: 'Shipping automation',
        localPath: logPath,
      }],
    }

    const first = await collectEvidencePage(buildRequest(), options)
    const second = await collectEvidencePage(buildRequest({
      requestId: 'request-5678',
      cursor: first.nextCursor,
    }), options)
    const firstNumbers = first.evidence.lines.map((line) => line.lineNumber)
    const secondNumbers = second.evidence.lines.map((line) => line.lineNumber)

    assert.equal(first.status, 'fulfilled')
    assert.equal(first.leaseId, 'lease-1234')
    assert.equal(firstNumbers.length, 137)
    assert.equal(secondNumbers.length, 137)
    assert.equal(firstNumbers.at(-1) + 1, secondNumbers[0])
    assert.equal(firstNumbers.some((lineNumber) => secondNumbers.includes(lineNumber)), false)
    assert.ok(first.returnedBytes <= 2 * 1024 * 1024)
    assert.ok(first.evidence.lines.every((line) => !line.message.includes('do-not-return')))
    assert.equal(first.hasMore, true)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('error-only diagnostics filter before line and byte paging', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tos-error-evidence-'))
  try {
    const logPath = path.join(directory, 'diagnostics.jsonl')
    await writeFile(logPath, [
      '{"time":"2026-08-30T02:00:00.000Z","action":"startup-success"}',
      '{"time":"2026-08-30T02:01:00.000Z","action":"startup-failure","error":"bind failed"}',
      '{"time":"2026-08-30T02:02:00.000Z","action":"stream-reconnect","errorCode":"TIMEOUT"}',
      '{"time":"2026-08-30T02:03:00.000Z","action":"ready"}',
    ].join('\n'))
    const result = await collectEvidencePage(buildRequest({
      component: 'electron.diagnostics',
      runId: '',
      query: '',
      levels: ['error'],
      maxLines: 1,
      maxBytes: 4096,
      direction: 'after',
      timeRange: {
        start: '2026-08-30T01:59:00.000Z',
        end: '2026-08-30T03:00:00.000Z',
      },
    }), {
      instanceId: 'tos-helper-instance-1234',
      allowedRoots: [directory],
      sources: [{
        sourceId: 'electron.diagnostics',
        kind: 'jsonl',
        component: 'electron-main',
        label: 'TOS desktop error diagnostics',
        localPath: logPath,
      }],
    })

    assert.equal(result.status, 'fulfilled')
    assert.equal(result.evidence.lines.length, 1)
    assert.equal(result.evidence.lines[0].level, 'error')
    assert.match(result.evidence.lines[0].message, /startup-failure/)
    assert.doesNotMatch(result.evidence.lines[0].message, /startup-success/)
    assert.equal(result.hasMore, true)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('all-level requests return bounded post-binding info and error lines while error filtering stays optional', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tos-all-level-evidence-'))
  const bindingId = '66666666-6666-4666-8666-666666666666'
  try {
    const logPath = path.join(directory, 'automation-launcher.log')
    await writeFile(logPath, [
      '2026-08-30T01:59:00.000Z helper startup before binding',
      '2026-08-30T02:01:00.000Z helper ready after binding',
      '2026-08-30T02:02:00.000Z helper request failed after binding',
    ].join('\n'))
    const options = {
      instanceId: 'tos-helper-instance-1234',
      allowedRoots: [logPath],
      sources: [{
        sourceId: 'automation.launcher',
        kind: 'text',
        component: 'automation-launcher',
        label: 'Automation launcher',
        localPath: logPath,
        bindingId,
        bindingIssuedAt: '2026-08-30T02:00:00.000Z',
      }],
      getDeviceContext: () => ({ bindingId }),
    }
    const request = buildRequest({
      component: 'automation-launcher',
      runId: '',
      query: '',
      levels: [],
      timeRange: { start: '2026-08-30T00:00:00.000Z', end: '2026-08-30T03:00:00.000Z' },
    })

    const allLevels = await collectEvidencePage(request, options)
    assert.equal(allLevels.status, 'fulfilled')
    assert.deepEqual(allLevels.evidence.lines.map((line) => line.level), ['info', 'error'])
    assert.doesNotMatch(JSON.stringify(allLevels.evidence.lines), /before binding/)

    const errorsOnly = await collectEvidencePage({
      ...request,
      requestId: 'request-errors-only',
      levels: ['error'],
    }, options)
    assert.equal(errorsOnly.status, 'fulfilled')
    assert.equal(errorsOnly.evidence.lines.length, 1)
    assert.match(errorsOnly.evidence.lines[0].message, /request failed/)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('before cursor pages expand backwards without duplicates', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tos-evidence-test-'))
  try {
    const logPath = path.join(directory, 'app.log')
    await writeFile(logPath, Array.from({ length: 30 }, (_, index) => `run-789 line-${index}`).join('\n'))
    const options = {
      instanceId: 'tos-helper-instance-1234',
      allowedRoots: [directory],
      sources: [{ sourceId: 'app.log', kind: 'text', component: 'app', label: 'App', localPath: logPath }],
    }
    const first = await collectEvidencePage(buildRequest({
      component: 'app.log',
      direction: 'before',
      maxLines: 5,
      query: 'run-789',
    }), options)
    const second = await collectEvidencePage(buildRequest({
      requestId: 'request-before-2',
      component: 'app.log',
      cursor: first.previousCursor,
      direction: 'before',
      maxLines: 5,
      query: 'run-789',
    }), options)
    const firstNumbers = first.evidence.lines.map((line) => line.lineNumber)
    const secondNumbers = second.evidence.lines.map((line) => line.lineNumber)
    assert.deepEqual(firstNumbers, [30, 29, 28, 27, 26])
    assert.deepEqual(secondNumbers, [25, 24, 23, 22, 21])
    assert.equal(firstNumbers.some((lineNumber) => secondNumbers.includes(lineNumber)), false)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('an active cursor survives append-only logs and continues without duplicates', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tos-evidence-test-'))
  try {
    const logPath = path.join(directory, 'append.log')
    await writeFile(logPath, Array.from({ length: 8 }, (_, index) => `run-append line-${index}`).join('\n'))
    const options = {
      instanceId: 'tos-helper-instance-1234',
      allowedRoots: [directory],
      sources: [{ sourceId: 'append.log', kind: 'text', component: 'append', label: 'Append', localPath: logPath }],
    }
    const first = await collectEvidencePage(buildRequest({
      component: 'append.log', query: 'run-append', maxLines: 5,
    }), options)
    await appendFile(logPath, '\nrun-append line-8\nrun-append line-9')
    const second = await collectEvidencePage(buildRequest({
      requestId: 'request-append-2', component: 'append.log', query: 'run-append',
      cursor: first.nextCursor, maxLines: 5,
    }), options)
    assert.deepEqual(first.evidence.lines.map((line) => line.lineNumber), [1, 2, 3, 4, 5])
    assert.deepEqual(second.evidence.lines.map((line) => line.lineNumber), [6, 7, 8, 9, 10])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('run correlation does not require optional attempt and step markers on the same log line', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tos-evidence-test-'))
  try {
    const logPath = path.join(directory, 'runtime.log')
    await writeFile(logPath, [
      '2026-08-14T03:00:00Z unrelated run',
      '2026-08-14T03:00:01Z run-scoped-123 failed token=must-not-leak',
    ].join('\n'))
    const options = {
      instanceId: 'tos-helper-instance-1234',
      allowedRoots: [directory],
      sources: [{
        sourceId: 'runtime.log', kind: 'text', component: 'runtime',
        label: 'Runtime', localPath: logPath,
      }],
    }

    const result = await collectEvidencePage(buildRequest({
      component: 'runtime.log',
      query: '',
      runId: 'run-scoped-123',
      attemptId: 'attempt-not-written-by-this-logger',
      stepId: 'step-not-written-by-this-logger',
    }), options)

    assert.equal(result.status, 'fulfilled')
    assert.equal(result.evidence.lines.length, 1)
    assert.match(result.evidence.lines[0].message, /run-scoped-123/)
    assert.doesNotMatch(result.evidence.lines[0].message, /must-not-leak/)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('logical requests reject filesystem, SQL, URL and unknown fields and cap each page', () => {
  for (const request of [
    buildRequest({ path: 'C:\\Windows\\system.ini' }),
    buildRequest({ sql: 'select * from secrets' }),
    buildRequest({ url: 'file:///C:/Windows/system.ini' }),
    buildRequest({ timeRange: { path: 'C:\\secret.log' } }),
    buildRequest({ arbitrary: true }),
  ]) {
    assert.throws(
      () => validateEvidenceRequest(request, 'tos-helper-instance-1234'),
      /denied|unknown/,
    )
  }

  const normalized = validateEvidenceRequest(buildRequest({
    maxLines: 99_999,
    maxBytes: 99_999_999,
  }), 'tos-helper-instance-1234')
  assert.equal(normalized.maxLines, 5000)
  assert.equal(normalized.maxBytes, 2 * 1024 * 1024)
  assert.throws(
    () => validateEvidenceRequest(buildRequest({ instanceId: 'other-helper' }), 'tos-helper-instance-1234'),
    /instance_mismatch/,
  )
  assert.deepEqual(
    validateEvidenceRequest(buildRequest({ levels: ['error', 'error'] }), 'tos-helper-instance-1234').levels,
    ['error'],
  )
  assert.throws(
    () => validateEvidenceRequest(buildRequest({ levels: ['debug'] }), 'tos-helper-instance-1234'),
    /levels_invalid/,
  )
  assert.throws(
    () => validateEvidenceRequest(buildRequest({ leaseId: '' }), 'tos-helper-instance-1234'),
    /leaseId_invalid/,
  )
  assert.throws(
    () => validateEvidenceRequest(buildRequest({ leaseId: 'x'.repeat(65) }), 'tos-helper-instance-1234'),
    /leaseId_invalid/,
  )
  assert.throws(
    () => validateEvidenceRequest(buildRequest({ leaseId: ' lease-1234 ' }), 'tos-helper-instance-1234'),
    /leaseId_invalid/,
  )
  assert.throws(
    () => validateEvidenceRequest(buildRequest({ leaseId: { value: 'lease-1234' } }), 'tos-helper-instance-1234'),
    /leaseId_invalid/,
  )
})

test('terminal unavailable and denied evidence responses echo the durable lease id', async () => {
  const response = await collectEvidencePage(buildRequest({ component: 'missing-source' }), {
    instanceId: 'tos-helper-instance-1234',
    allowedRoots: [],
    sources: [],
  })
  assert.equal(response.status, 'unavailable')
  assert.equal(response.requestId, 'request-1234')
  assert.equal(response.leaseId, 'lease-1234')

  const deniedDirectory = await mkdtemp(path.join(os.tmpdir(), 'tos-evidence-denied-'))
  const allowedDirectory = await mkdtemp(path.join(os.tmpdir(), 'tos-evidence-allowed-'))
  try {
    const deniedPath = path.join(deniedDirectory, 'shipping.log')
    await writeFile(deniedPath, 'restricted evidence')
    const denied = await collectEvidencePage(buildRequest(), {
      instanceId: 'tos-helper-instance-1234',
      allowedRoots: [allowedDirectory],
      sources: [{
        sourceId: 'shipping.log',
        kind: 'text',
        component: 'shipping',
        label: 'Shipping automation',
        localPath: deniedPath,
      }],
    })
    assert.equal(denied.status, 'denied')
    assert.equal(denied.requestId, 'request-1234')
    assert.equal(denied.leaseId, 'lease-1234')
  } finally {
    await rm(deniedDirectory, { recursive: true, force: true })
    await rm(allowedDirectory, { recursive: true, force: true })
  }
})

test('active evidence transport uses fixed bridge endpoints only', async () => {
  const calls = []
  const transport = createEvidenceTransport({
    instanceId: 'helper-1234',
    getAuthorizationHeader: async () => 'Helper helper-token-1234567890',
    request: async (request, context) => {
      calls.push(request)
      assert.equal(context.authorization, 'Helper helper-token-1234567890')
      return request.method === 'GET'
        ? { ok: true, bodyText: JSON.stringify({ requests: [] }) }
        : { ok: true, bodyText: '{}' }
    },
  })
  await transport.register({ instanceId: 'helper-1234' })
  await transport.poll('helper-1234')
  assert.equal(
    await transport.respond({ requestId: 'request-1234', status: 'fulfilled' }),
    'accepted',
  )
  assert.deepEqual(calls.map((call) => call.path), [
    '/api/run-observer/helpers/register',
    '/api/run-observer/evidence-requests/poll?instanceId=helper-1234&waitSeconds=25',
    '/api/run-observer/evidence-responses?instanceId=helper-1234',
  ])
  assert.equal(calls[2].timeoutMs, 60_000)
})

test('evidence poller becomes connected only after registration and a successful poll, then disconnects on stop', async (context) => {
  const outboxDir = await mkdtemp(path.join(os.tmpdir(), 'tos-evidence-connection-stop-'))
  let releasePoll
  let signalPollStarted
  let signalStopped
  const pollStarted = new Promise((resolve) => { signalPollStarted = resolve })
  const stopped = new Promise((resolve) => { signalStopped = resolve })
  const pollResponse = new Promise((resolve) => { releasePoll = resolve })
  const states = []
  let poller
  context.after(() => {
    poller?.stop()
    return rm(outboxDir, { recursive: true, force: true })
  })

  poller = createEvidencePoller({
    instanceId: 'helper-connection-stop',
    helperVersion: 'test',
    outboxDir,
    allowedRoots: [],
    getSources: () => [],
    getAuthorizationHeader: async () => 'Helper helper-token-1234567890',
    request: async (request) => {
      if (request.path === '/api/run-observer/helpers/register') {
        return { ok: true, status: 200, bodyText: '{}' }
      }
      signalPollStarted()
      return pollResponse
    },
    onConnectionStateChange: (connected) => {
      states.push(connected)
      if (connected) poller.stop()
      else if (states.includes(true)) signalStopped()
    },
  })

  poller.start()
  await withTimeout(pollStarted, 'evidence poll did not start')
  assert.equal(poller.isConnected(), false)
  assert.deepEqual(states, [])
  releasePoll({ ok: true, status: 200, bodyText: JSON.stringify({ requests: [] }) })
  await withTimeout(stopped, 'evidence poller did not report stop')
  assert.equal(poller.isConnected(), false)
  assert.deepEqual(states, [true, false])
})

test('evidence poller clears a real connection after a later transport failure', async (context) => {
  const outboxDir = await mkdtemp(path.join(os.tmpdir(), 'tos-evidence-connection-failure-'))
  const states = []
  let pollCount = 0
  let signalDisconnected
  const disconnected = new Promise((resolve) => { signalDisconnected = resolve })
  const poller = createEvidencePoller({
    instanceId: 'helper-connection-failure',
    helperVersion: 'test',
    outboxDir,
    allowedRoots: [],
    getSources: () => [],
    getAuthorizationHeader: async () => 'Helper helper-token-1234567890',
    request: async (request) => {
      if (request.path === '/api/run-observer/helpers/register') {
        return { ok: true, status: 200, bodyText: '{}' }
      }
      pollCount += 1
      return pollCount === 1
        ? { ok: true, status: 200, bodyText: JSON.stringify({ requests: [] }) }
        : { ok: false, status: 500, bodyText: '{}' }
    },
    onConnectionStateChange: (connected) => {
      states.push(connected)
      if (!connected && states.includes(true)) signalDisconnected()
    },
  })
  context.after(() => {
    poller.stop()
    return rm(outboxDir, { recursive: true, force: true })
  })

  poller.start()
  await withTimeout(disconnected, 'evidence poller did not report transport failure')
  poller.stop()
  assert.equal(poller.isConnected(), false)
  assert.deepEqual(states, [true, false])
})

test('stale evidence responses are terminal but offline responses remain retryable', async () => {
  const statuses = [409, 503]
  const transport = createEvidenceTransport({
    instanceId: 'helper-1234',
    getAuthorizationHeader: async () => 'Helper helper-token-1234567890',
    request: async () => ({ ok: false, status: statuses.shift(), bodyText: '{}' }),
  })
  assert.equal(await transport.respond({ requestId: 'stale', status: 'failed' }), 'discard')
  assert.equal(await transport.respond({ requestId: 'offline', status: 'failed' }), 'retry')
})

test('poll exposes a lost registration so the poller can register immediately', async () => {
  const transport = createEvidenceTransport({
    instanceId: 'helper-1234',
    getAuthorizationHeader: async () => 'Helper helper-token-1234567890',
    request: async () => ({ ok: false, status: 409, bodyText: '{}' }),
  })
  assert.deepEqual(await transport.poll('helper-1234'), {
    requests: null,
    registrationLost: true,
    authenticationLost: false,
  })
})

test('evidence transport never falls back to a user bearer and refreshes after helper authorization failure', async () => {
  const unauthorized = []
  let requested = false
  const transport = createEvidenceTransport({
    instanceId: 'helper-1234',
    getAuthorizationHeader: async () => '',
    onUnauthorized: async (status) => unauthorized.push(status),
    request: async () => {
      requested = true
      return { ok: true, bodyText: '{}' }
    },
  })
  assert.equal(await transport.register({ instanceId: 'helper-1234' }), false)
  assert.equal(requested, false)

  const denied = createEvidenceTransport({
    instanceId: 'helper-1234',
    getAuthorizationHeader: async () => 'Helper helper-token-1234567890',
    onUnauthorized: async (status) => unauthorized.push(status),
    request: async () => ({ ok: false, status: 401, bodyText: '{}' }),
  })
  assert.deepEqual(await denied.poll('helper-1234'), {
    requests: null,
    registrationLost: false,
    authenticationLost: true,
  })
  assert.deepEqual(unauthorized, [401])
})

test('evidence response outbox is idempotent, atomic and bounded', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tos-evidence-outbox-'))
  try {
    const outbox = createEvidenceOutbox({
      directory,
      maxEntryBytes: 4096,
      maxFiles: 2,
      maxTotalBytes: 8192,
    })
    const first = outbox.put({ requestId: 'request-outbox-1', leaseId: 'lease-outbox-1', status: 'fulfilled' })
    assert.equal(outbox.put({ requestId: 'request-outbox-1', leaseId: 'lease-outbox-1', status: 'fulfilled' }), first)
    assert.notEqual(outbox.put({ requestId: 'request-outbox-1', leaseId: 'lease-outbox-2', status: 'fulfilled' }), first)
    assert.throws(
      () => outbox.put({ requestId: 'request-without-lease', status: 'failed' }),
      /leaseId_invalid/,
    )
    outbox.put({ requestId: 'request-outbox-2', leaseId: 'lease-outbox-1', status: 'fulfilled' })
    outbox.put({ requestId: 'request-outbox-3', leaseId: 'lease-outbox-1', status: 'fulfilled' })
    const pending = outbox.list(10)
    assert.ok(pending.length <= 2)
    assert.ok(pending.every((item) => /^[a-f0-9]{64}$/.test(item.responseId)))
    assert.throws(
      () => outbox.put({ requestId: 'request-too-large', leaseId: 'lease-too-large', payload: 'x'.repeat(8192) }),
      /too_large/,
    )

    const corruptName = `${'a'.repeat(64)}.json`
    await writeFile(path.join(directory, corruptName), '{not-json')
    outbox.list(10)
    await assert.rejects(readFile(path.join(directory, corruptName)), /ENOENT/)
  } finally {
    // Windows can briefly retain directory entries after synchronous rename/
    // unlink operations. Let fs.rm retry that transient ENOTEMPTY condition.
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

test('Electron main only wires modular registry, collector, outbox, transport and poller', async () => {
  const electronRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const mainSource = await readFile(path.join(electronRoot, 'main-simple.js'), 'utf8')
  const collectorSource = await readFile(path.join(electronRoot, 'run-observer-helper', 'collector.mjs'), 'utf8')
  for (const moduleName of ['registry.mjs', 'collector.mjs', 'outbox.mjs', 'transport.mjs', 'poller.mjs']) {
    await readFile(path.join(electronRoot, 'run-observer-helper', moduleName), 'utf8')
  }
  assert.match(mainSource, /helper\.createTosEvidenceHelper/)
  assert.match(mainSource, /requestPath\.startsWith\('\/api\/run-observer\/evidence-responses'\)/)
  assert.match(mainSource, /\? 22 \* 1024 \* 1024/)
  assert.doesNotMatch(mainSource, /\/api\/run-observer\/evidence-requests\/poll/)
  assert.doesNotMatch(mainSource, /function collectEvidencePage/)
  assert.match(collectorSource, /createReadStream/)
  assert.doesNotMatch(collectorSource, /MAX_INDEX_BYTES_PER_SOURCE/)
})
