import { randomUUID } from 'node:crypto'

import { collectEvidencePage } from './collector.mjs'
import { createEvidenceOutbox } from './outbox.mjs'
import { publicSourceRegistry } from './registry.mjs'
import { createEvidenceTransport } from './transport.mjs'

const REGISTER_INTERVAL_MS = 5 * 60 * 1000

export function createEvidencePoller(options) {
  const outbox = createEvidenceOutbox({
    directory: options.outboxDir,
    maxEntryBytes: 22 * 1024 * 1024,
    maxFiles: 64,
    maxTotalBytes: 128 * 1024 * 1024,
  })
  const transport = createEvidenceTransport({
    instanceId: options.instanceId,
    request: options.request,
    getAuthorizationHeader: options.getAuthorizationHeader,
    onUnauthorized: options.onUnauthorized,
  })
  let stopped = true
  let timer = null
  let pollActive = false
  let registeredAt = 0
  let registeredBindingId = ''
  let retryMs = 1000
  let connected = false

  return { isConnected: () => connected, start, stop }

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
    setConnectionState(false)
  }

  async function pollOnce() {
    if (stopped || pollActive) return
    pollActive = true
    let nextDelay = 0
    try {
      const device = options.getDeviceContext?.() || {}
      const activeBindingId = String(device.bindingId || '')
      if (activeBindingId !== registeredBindingId || Date.now() - registeredAt >= REGISTER_INTERVAL_MS) {
        const sources = options.getSources()
        const registered = await transport.register({
          instanceId: options.instanceId,
          bindingId: device.bindingId || undefined,
          deviceId: device.deviceId || undefined,
          helperVersion: options.helperVersion,
          capabilities: {
            adaptiveCursor: true,
            search: true,
            timeRange: true,
            maxLinesPerPage: 5000,
            maxBytesPerPage: 2 * 1024 * 1024,
            maxLogAttachmentBytes: 20 * 1024 * 1024,
            defaultInvestigationBudgetBytes: 128 * 1024 * 1024,
          },
          logicalSources: publicSourceRegistry(sources),
        })
        if (!registered) throw new Error('registration_unavailable')
        registeredAt = Date.now()
        registeredBindingId = activeBindingId
      }
      if (!(await flushOutbox())) throw new Error('response_flush_unavailable')
      const polled = await transport.poll(options.instanceId)
      if (polled?.authenticationLost) {
        registeredAt = 0
        registeredBindingId = ''
        throw new Error('helper_authorization_lost')
      }
      if (polled?.registrationLost) {
        registeredAt = 0
        registeredBindingId = ''
        throw new Error('registration_lost')
      }
      if (!polled?.requests) throw new Error('poll_unavailable')
      for (const request of polled.requests) {
        await handleRequest(request)
        if (!(await flushOutbox())) throw new Error('response_flush_unavailable')
      }
      if (stopped) return
      retryMs = 1000
      setConnectionState(true)
    } catch {
      setConnectionState(false)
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
    const leaseId = responseCorrelationId(request?.leaseId)
    let response
    try {
      response = await collectEvidencePage(request, {
        instanceId: options.instanceId,
        allowedRoots: options.getAllowedRoots?.() || options.allowedRoots,
        sources: options.getSources(),
        getDeviceContext: options.getDeviceContext,
      })
    } catch (error) {
      response = {
        requestId: requestId || `invalid-${randomUUID()}`,
        leaseId,
        status: error instanceof TypeError ? 'denied' : 'failed',
        reason: String(error instanceof Error ? error.message : 'request_invalid').slice(0, 256),
        nextCursor: '', previousCursor: '', hasMore: false, returnedBytes: 0,
      }
    }
    outbox.put(response)
  }

  async function flushOutbox() {
    // A full log response can approach 22 MiB. Load and send one envelope at
    // a time so four requested files never double the 80 MiB batch in memory.
    for (let index = 0; index < 64; index += 1) {
      const [envelope] = outbox.list(1)
      if (!envelope) return true
      const disposition = await transport.respond(envelope.response)
      if (disposition === 'retry') return false
      outbox.acknowledge(envelope.responseId)
    }
    return true
  }

  function setConnectionState(nextState) {
    const nextConnected = Boolean(nextState)
    if (connected === nextConnected) return
    connected = nextConnected
    try {
      options.onConnectionStateChange?.(connected)
    } catch {
      // Observer 连接状态不得依赖 UI 或状态回调是否正常。
    }
  }
}

function responseCorrelationId(value) {
  return typeof value === 'string' && value === value.trim()
    && value.length > 0 && value.length <= 64 && !/[\r\n]/.test(value) ? value : ''
}
