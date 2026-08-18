import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'

const LOW_PRIORITY_TYPES = new Set(['run.heartbeat', 'run.progress', 'run.log'])

export class RunObserverClient {
  constructor(options = {}) {
    this.endpoint = String(options.endpoint || '').replace(/\/+$/, '')
    this.token = String(options.token || '')
    this.sourceSystem = String(options.sourceSystem || 'unknown')
    this.environment = String(options.environment || 'local')
    this.instanceId = String(options.instanceId || 'unknown-instance')
    this.sourceVersion = String(options.sourceVersion || '')
    this.outboxDir = path.resolve(String(options.outboxDir || '.run-observer-outbox'))
    this.timeoutMs = Math.max(250, Number(options.timeoutMs || 2500))
    this.maxOutboxBytes = Math.max(1024 * 1024, Number(options.maxOutboxBytes || 25 * 1024 * 1024))
    this.failOpen = options.failOpen !== false
    this.sequences = new Map()
    this.outboxChain = Promise.resolve()
  }

  static fromEnv(env = process.env) {
    if (!env.RUN_OBSERVER_ENDPOINT || !env.RUN_OBSERVER_TOKEN) return null
    return new RunObserverClient({
      endpoint: env.RUN_OBSERVER_ENDPOINT,
      token: env.RUN_OBSERVER_TOKEN,
      sourceSystem: env.RUN_OBSERVER_SOURCE,
      environment: env.RUN_OBSERVER_ENVIRONMENT,
      instanceId: env.RUN_OBSERVER_INSTANCE_ID,
      sourceVersion: env.RUN_OBSERVER_SOURCE_VERSION,
      outboxDir: env.RUN_OBSERVER_OUTBOX_DIR,
      failOpen: String(env.RUN_OBSERVER_FAIL_OPEN || 'true').toLowerCase() !== 'false',
    })
  }

  get enabled() { return Boolean(this.endpoint && this.token) }

  async emit(type, input) {
    if (!this.enabled) return false
    const previous = this.sequences.get(input.runId) ?? -1
    const sequence = Number.isInteger(input.sequence) ? input.sequence : previous + 1
    this.sequences.set(input.runId, Math.max(previous, sequence))
    return this.sendEvents([{
      schemaVersion: '1.0',
      eventId: randomUUID(),
      source: {
        system: this.sourceSystem,
        instanceId: this.instanceId,
        environment: this.environment,
        version: this.sourceVersion,
      },
      run: {
        runId: String(input.runId),
        moduleId: String(input.moduleId),
        attemptId: String(input.attemptId),
        batchId: String(input.batchId || ''),
        parentRunId: String(input.parentRunId || ''),
        trigger: String(input.trigger || 'manual'),
      },
      scope: input.scope || {},
      sequence,
      type,
      occurredAt: input.occurredAt || new Date().toISOString(),
      payload: input.payload || {},
      extensions: input.extensions || {},
    }])
  }

  async sendEvents(events) {
    if (!this.enabled || !Array.isArray(events) || !events.length) return false
    try {
      await this.#post('/v1/events:batch', { events })
      return true
    } catch (error) {
      await this.#enqueue('events', { events }, eventPriority(events))
      if (!this.failOpen) throw error
      return false
    }
  }

  async sendDiagnosticBundle(bundle) {
    if (!this.enabled) return false
    try {
      await this.#post('/v1/diagnostic-bundles', bundle)
      return true
    } catch (error) {
      await this.#enqueue('diagnostic', bundle, 100)
      if (!this.failOpen) throw error
      return false
    }
  }

  async flush(limit = 100) {
    return this.#serializeOutbox(async () => {
      await mkdir(this.outboxDir, { recursive: true })
      const names = (await readdir(this.outboxDir)).filter((name) => name.endsWith('.json')).sort().slice(0, limit)
      let sent = 0
      let failed = 0
      for (const name of names) {
        const original = path.join(this.outboxDir, name)
        const processing = `${original}.processing`
        try {
          await rename(original, processing)
          const envelope = JSON.parse(await readFile(processing, 'utf8'))
          const target = envelope.kind === 'events' ? '/v1/events:batch' : '/v1/diagnostic-bundles'
          await this.#post(target, envelope.body)
          await unlink(processing)
          sent += 1
        } catch {
          failed += 1
          await rename(processing, original).catch(() => {})
          break
        }
      }
      return { sent, failed }
    })
  }

  async #post(target, body) {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const response = await fetch(`${this.endpoint}${target}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      })
      if (!response.ok) throw new Error(`Run Observer HTTP ${response.status}`)
    } finally {
      clearTimeout(timeout)
    }
  }

  async #enqueue(kind, body, priority) {
    try {
      await this.#serializeOutbox(async () => {
        await mkdir(this.outboxDir, { recursive: true })
        await trimOutbox(this.outboxDir, this.maxOutboxBytes, priority)
        const id = `${String(Date.now()).padStart(16, '0')}-${randomUUID()}`
        const temporary = path.join(this.outboxDir, `.${id}.tmp`)
        const target = path.join(this.outboxDir, `${id}.json`)
        await writeFile(temporary, JSON.stringify({ kind, priority, body }), 'utf8')
        await rename(temporary, target)
      })
    } catch { /* fail-open by design */ }
  }

  #serializeOutbox(operation) {
    const next = this.outboxChain.then(operation, operation)
    this.outboxChain = next.catch(() => {})
    return next
  }
}

async function trimOutbox(directory, maxBytes, incomingPriority) {
  const names = (await readdir(directory)).filter((name) => name.endsWith('.json'))
  const entries = []
  let total = 0
  for (const name of names) {
    const file = path.join(directory, name)
    const info = await stat(file)
    total += info.size
    let priority = -1
    try { priority = Number(JSON.parse(await readFile(file, 'utf8')).priority || 0) } catch {}
    entries.push({ file, size: info.size, mtime: info.mtimeMs, priority })
  }
  if (total < maxBytes) return
  entries.sort((left, right) => left.priority - right.priority || left.mtime - right.mtime)
  for (const entry of entries) {
    if (total < maxBytes * 0.8) break
    if (entry.priority > incomingPriority && incomingPriority < 100) continue
    await unlink(entry.file).catch(() => {})
    total -= entry.size
  }
}

function eventPriority(events) {
  const types = new Set(events.map((event) => String(event.type || '')))
  if ([...types].every((type) => LOW_PRIORITY_TYPES.has(type))) return 10
  if ([...types].some((type) => ['run.failed', 'run.partial', 'run.interrupted', 'run.succeeded'].includes(type))) return 90
  return 50
}
