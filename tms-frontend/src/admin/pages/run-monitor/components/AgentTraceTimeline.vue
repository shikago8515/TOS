<template>
  <section class="agent-trace-timeline" :aria-label="t('runMonitor.traceTimeline')">
    <ElTimeline v-if="timelineEvents.length">
      <ElTimelineItem
        v-for="event in timelineEvents"
        :key="`${event.eventId}:${event.type}:${event.createdAt}`"
        :timestamp="formatDate(event.createdAt)"
        placement="top"
        :type="eventTone(event.type)"
        :hollow="event.type === 'task.queued' || event.type.endsWith('.started')"
      >
        <article class="agent-trace-event">
          <header>
            <strong>{{ eventLabel(event.type) }}</strong>
          </header>
          <dl v-if="hasVisibleDetails(event)" class="agent-trace-event__details">
            <div v-if="detailNumber(event, 'attempt') !== null">
              <dt>{{ t('runMonitor.traceAttempt') }}</dt>
              <dd>{{ detailNumber(event, 'attempt') }}</dd>
            </div>
            <div v-if="detailNumber(event, 'durationMs') !== null">
              <dt>{{ t('runMonitor.traceDuration') }}</dt>
              <dd>{{ formatDuration(detailNumber(event, 'durationMs') || 0) }}</dd>
            </div>
            <div v-if="retryDelayMs(event) !== null">
              <dt>{{ t('runMonitor.traceRetryDelay') }}</dt>
              <dd>{{ formatDuration(retryDelayMs(event) || 0) }}</dd>
            </div>
            <div v-if="detailText(event, 'errorCode')">
              <dt>{{ t('runMonitor.traceErrorCode') }}</dt>
              <dd><code>{{ detailText(event, 'errorCode') }}</code></dd>
            </div>
            <div v-if="detailText(event, 'reason')">
              <dt>{{ t('runMonitor.traceReason') }}</dt>
              <dd>{{ detailText(event, 'reason') }}</dd>
            </div>
          </dl>
        </article>
      </ElTimelineItem>
    </ElTimeline>
    <ElEmpty v-else :description="t('runMonitor.noTraceEvents')" :image-size="48" />

  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElEmpty, ElTimeline, ElTimelineItem } from 'element-plus'

import { buildAgentTimeline } from '../agentTraceModel'
import type { AgentTrace, AgentTraceEvent, AgentTraceScalar } from '../runMonitorTypes'

const props = defineProps<{ trace: AgentTrace }>()
const { t, locale } = useI18n()

const timelineEvents = computed(() => buildAgentTimeline(props.trace))

function detail(event: AgentTraceEvent, key: string): AgentTraceScalar | undefined {
  return event.details[key]
}

function detailText(event: AgentTraceEvent, key: string): string {
  const value = detail(event, key)
  return typeof value === 'string' ? value : ''
}

function detailNumber(event: AgentTraceEvent, key: string): number | null {
  const value = detail(event, key)
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function hasVisibleDetails(event: AgentTraceEvent): boolean {
  return detailNumber(event, 'attempt') !== null
    || detailNumber(event, 'durationMs') !== null
    || retryDelayMs(event) !== null
    || Boolean(detailText(event, 'errorCode') || detailText(event, 'reason'))
}

function retryDelayMs(event: AgentTraceEvent): number | null {
  const milliseconds = detailNumber(event, 'delayMs')
  if (milliseconds !== null) return milliseconds
  const seconds = detailNumber(event, 'delaySeconds')
  return seconds === null ? null : seconds * 1000
}

function eventLabel(type: string): string {
  const labels: Record<string, string> = {
    'task.queued': t('runMonitor.traceQueued'),
    'task.started': t('runMonitor.traceTaskStarted'),
    'attempt.started': t('runMonitor.traceAttemptStarted'),
    'attempt.succeeded': t('runMonitor.traceAttemptSucceeded'),
    'attempt.failed': t('runMonitor.traceAttemptFailed'),
    'attempt.finished': t('runMonitor.traceAttemptFinished'),
    'tool.started': t('runMonitor.traceToolStarted'),
    'tool.succeeded': t('runMonitor.traceToolSucceeded'),
    'tool.failed': t('runMonitor.traceToolFailed'),
    'tool.denied': t('runMonitor.traceToolDenied'),
    'attempt.retry_scheduled': t('runMonitor.traceRetryScheduled'),
    'task.succeeded': t('runMonitor.traceTaskSucceeded'),
    'task.failed': t('runMonitor.traceTaskFailed'),
    'task.cancelled': t('runMonitor.traceTaskCancelled'),
    'result.ready': t('runMonitor.traceResultReady'),
  }
  return labels[type] || type || t('runMonitor.unknown')
}

function eventTone(type: string): 'primary' | 'success' | 'warning' | 'danger' | 'info' {
  if (type.endsWith('.succeeded')) return 'success'
  if (type.endsWith('.failed') || type === 'tool.denied') return 'danger'
  if (type.includes('retry')) return 'warning'
  if (type.endsWith('.started')) return 'primary'
  return 'info'
}

function formatDate(value: string): string {
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return '-'
  return new Intl.DateTimeFormat(locale.value === 'en' ? 'en-GB' : 'zh-CN', {
    timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).format(timestamp)
}

function formatDuration(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs < 0) return '-'
  return durationMs < 1000 ? `${Math.round(durationMs)} ms` : `${(durationMs / 1000).toFixed(2)} s`
}
</script>

<style scoped>
.agent-trace-timeline { min-width: 0; }
.agent-trace-timeline :deep(.el-timeline) { padding-left: 8px; }
.agent-trace-event { padding: 10px 12px; border: 1px solid #e2e8ef; border-radius: 8px; background: #fff; }
.agent-trace-event header { display: flex; align-items: center; gap: 10px; }
.agent-trace-event strong { color: #35445b; font-size: 12px; }
.agent-trace-event__details { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px 12px; margin: 9px 0 0; }
.agent-trace-event__details > div { display: grid; grid-template-columns: 78px minmax(0, 1fr); gap: 8px; }
.agent-trace-event dt { color: #8592a3; font-size: 10px; }
.agent-trace-event dd { min-width: 0; margin: 0; color: #536278; font-size: 11px; word-break: break-word; }
:global(html.dark) .agent-trace-event { border-color: #343d49; background: #171c23; }
:global(html.dark) .agent-trace-event strong { color: #dce5ef; }
@media (max-width: 640px) {
  .agent-trace-event__details { grid-template-columns: 1fr; }
}
</style>
