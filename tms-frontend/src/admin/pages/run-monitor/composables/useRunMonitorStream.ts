import { onBeforeUnmount, onMounted, watch, type Ref } from 'vue'

import { buildRunObserverStreamUrl } from '../../../api/runObserverApi'
import type { RunObserverConnectionState } from '../runMonitorTypes'

interface RunMonitorStreamOptions {
  sourceSystem: Ref<string>
  connectionState: Ref<RunObserverConnectionState>
  refresh: () => void
  refreshSelected: () => void
}

export function useRunMonitorStream(options: RunMonitorStreamOptions) {
  const { connectionState } = options
  let stream: EventSource | null = null
  let pollTimer = 0
  let refreshTimer = 0

  async function connect(): Promise<void> {
    close()
    connectionState.value = 'connecting'
    if (typeof EventSource === 'undefined') {
      connectionState.value = 'fallback'
      return
    }
    try {
      stream = new EventSource(await buildRunObserverStreamUrl(options.sourceSystem.value), { withCredentials: true })
      stream.onopen = () => { connectionState.value = 'connected' }
      stream.onerror = () => { connectionState.value = 'fallback' }
      stream.onmessage = scheduleRefresh
      ;[
        'run.updated',
        'diagnostic.received',
        'analysis.ready',
        'incident.updated',
        'incident.analysis.ready',
        'source-investigation.updated',
        'source-investigation.step',
        'source-investigation.progress',
        'source-investigation.completed',
      ]
        .forEach((eventName) => stream?.addEventListener(eventName, scheduleRefresh as EventListener))
    } catch {
      connectionState.value = 'fallback'
    }
  }

  function scheduleRefresh(): void {
    window.clearTimeout(refreshTimer)
    refreshTimer = window.setTimeout(() => {
      if (document.visibilityState !== 'visible') return
      options.refresh()
      options.refreshSelected()
    }, 450)
  }

  function refreshVisible(): void {
    if (document.visibilityState !== 'visible') return
    options.refresh()
    options.refreshSelected()
  }

  function close(): void {
    stream?.close()
    stream = null
  }

  watch(options.sourceSystem, () => { void connect() })
  onMounted(() => {
    document.addEventListener('visibilitychange', refreshVisible)
    void connect()
    pollTimer = window.setInterval(() => {
      // EventSource already pushes changes. Poll only while the realtime
      // channel is unavailable so many concurrent administrators do not
      // multiply the normal runs/detail traffic every 15 seconds.
      if (connectionState.value !== 'connected') refreshVisible()
    }, 15_000)
  })
  onBeforeUnmount(() => {
    close()
    window.clearInterval(pollTimer)
    window.clearTimeout(refreshTimer)
    document.removeEventListener('visibilitychange', refreshVisible)
  })

  return { connectionState, reconnect: connect }
}
