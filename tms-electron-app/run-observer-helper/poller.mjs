import { randomUUID } from 'node:crypto'

import { collectEvidencePage } from './collector.mjs'
import { createEvidenceOutbox } from './outbox.mjs'
import { publicSourceRegistry } from './registry.mjs'
import { createEvidenceTransport } from './transport.mjs'

const REGISTER_INTERVAL_MS = 5 * 60 * 1000

export function createEvidencePoller(options) {
  const outbox = createEvidenceOutbox({
    directory: options.outboxDir,
    maxEntryBytes: 2304 * 1024,
    maxFiles: 64,
    maxTotalBytes: 64 * 1024 * 1024,
  })
  const transport = createEvidenceTransport({ request: options.request })
  let stopped = true
  let timer = null
  let pollActive = false
  let registeredAt = 0
  let retryMs = 1000

  return { start, stop }

  function start() {
    if (!stopped) return
    stopped = false
    retryMs = 1000
    void pollOnce()
  }

  function stop() {
    stopped = true
    if (timer) clearTimeout(timer)
    timer = null
  }

  async function pollOnce() {
    if (stopped || pollActive) return
    pollActive = true
    let nextDelay = 0
    try {
      if (Date.now() - registeredAt >= REGISTER_INTERVAL_MS) {
        const sources = options.getSources()
        const registered = await transport.register({
          instanceId: options.instanceId,
          helperVersion: options.helperVersion,
          capabilities: {
            adaptiveCursor: true,
            search: true,
            timeRange: true,
            maxLinesPerPage: 5000,
            maxBytesPerPage: 2 * 1024 * 1024,
            defaultInvestigationBudgetBytes: 64 * 1024 * 1024,
          },
          logicalSources: publicSourceRegistry(sources),
        })
        if (!registered) throw new Error('registration_unavailable')
        registeredAt = Date.now()
      }
      if (!(await flushOutbox())) throw new Error('response_flush_unavailable')
      const polled = await transport.poll(options.instanceId)
      if (polled?.registrationLost) {
        registeredAt = 0
        throw new Error('registration_lost')
      }
      if (!polled?.requests) throw new Error('poll_unavailable')
      for (const request of polled.requests) await handleRequest(request)
      await flushOutbox()
      retryMs = 1000
    } catch {
      nextDelay = retryMs
      retryMs = Math.min(retryMs * 2, 30_000)
    } finally {
      pollActive = false
    }
    if (stopped) return
    timer = setTimeout(() => { timer = null; void pollOnce() }, nextDelay)
    if (!options.keepProcessAlive) timer.unref?.()
  }

  async function handleRequest(request) {
    const requestId = String(request?.requestId || '').slice(0, 128)
    let response
    try {
      response = await collectEvidencePage(request, {
        instanceId: options.instanceId,
        allowedRoots: options.allowedRoots,
        sources: options.getSources(),
      })
    } catch (error) {
      response = {
        requestId: requestId || `invalid-${randomUUID()}`,
        status: 'denied',
        reason: String(error instanceof Error ? error.message : 'request_invalid').slice(0, 256),
        nextCursor: '', previousCursor: '', hasMore: false, returnedBytes: 0,
      }
    }
    outbox.put(response)
  }

  async function flushOutbox() {
    for (const envelope of outbox.list(10)) {
      const disposition = await transport.respond(envelope.response)
      if (disposition === 'retry') return false
      outbox.acknowledge(envelope.responseId)
    }
    return true
  }
}
