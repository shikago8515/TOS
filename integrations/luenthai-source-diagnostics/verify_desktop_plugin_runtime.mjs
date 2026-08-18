#!/usr/bin/env node

/** Verify the running packaged plugin through LuenThai Desktop's own IPC path. */

const cdpPort = Number(process.argv[2] || 9335)
if (!Number.isInteger(cdpPort) || cdpPort < 1 || cdpPort > 65535) {
  throw new Error('CDP port must be a valid TCP port')
}

const targetsResponse = await fetch(`http://127.0.0.1:${cdpPort}/json/list`)
if (!targetsResponse.ok) throw new Error(`CDP target list failed: ${targetsResponse.status}`)
const targets = await targetsResponse.json()
const page = Array.isArray(targets)
  ? targets.find(target => target?.type === 'page' && target?.webSocketDebuggerUrl)
  : null
if (!page) throw new Error('LuenThai Desktop page target was not found')

const socket = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('CDP connection timed out')), 10_000)
  socket.addEventListener('open', () => {
    clearTimeout(timer)
    resolve()
  }, { once: true })
  socket.addEventListener('error', () => {
    clearTimeout(timer)
    reject(new Error('CDP connection failed'))
  }, { once: true })
})

const expression = String.raw`(async () => {
  const api = window.hermesDesktop?.localPluginApi
  if (typeof api !== 'function') throw new Error('local plugin IPC bridge is unavailable')
  const status = await api({
    path: '/api/plugins/source-diagnostics/status',
    method: 'GET',
    timeoutMs: 10000
  })
  const listed = await api({
    path: '/api/plugins/source-diagnostics/connections',
    method: 'GET',
    timeoutMs: 10000
  })
  const connections = Array.isArray(listed?.connections) ? listed.connections : []
  const states = status?.connections && typeof status.connections === 'object'
    ? Object.fromEntries(Object.entries(status.connections).map(([id, raw]) => {
        const value = raw && typeof raw === 'object' ? raw : {}
        return [id, {
          state: String(value.state || ''),
          error: String(value.error || '').slice(0, 500),
          lastCompletedAt: value.lastCompletedAt ?? null
        }]
      }))
    : {}
  return {
    running: status?.running === true,
    inflight: Number(status?.inflight || 0),
    configuredConnections: connections.length,
    enabledConnections: connections.filter(item => item?.enabled === true).length,
    allTokensConfigured: connections
      .filter(item => item?.enabled === true)
      .every(item => item?.hasToken === true),
    connections: states
  }
})()`

const response = await new Promise((resolve, reject) => {
  const requestId = 1
  const timer = setTimeout(() => reject(new Error('CDP evaluation timed out')), 20_000)
  socket.addEventListener('message', event => {
    let message
    try {
      message = JSON.parse(String(event.data || ''))
    } catch {
      return
    }
    if (message.id !== requestId) return
    clearTimeout(timer)
    resolve(message)
  })
  socket.send(JSON.stringify({
    id: requestId,
    method: 'Runtime.evaluate',
    params: {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: false
    }
  }))
})
socket.close()

if (response?.error) throw new Error(response.error.message || 'CDP evaluation failed')
const remote = response?.result?.result
if (remote?.subtype === 'error') {
  throw new Error(remote.description || 'Desktop plugin API call failed')
}
const value = remote?.value
if (!value || typeof value !== 'object') throw new Error('Desktop plugin returned no status')
console.log(JSON.stringify(value, null, 2))

const degraded = Object.values(value.connections || {})
  .some(item => ['degraded', 'needs-token'].includes(item?.state))
if (!value.running || value.enabledConnections < 1 || !value.allTokensConfigured || degraded) {
  process.exitCode = 1
}
