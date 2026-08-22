<template>
  <section v-if="orderedTraces.length" class="agent-trace-history">
    <header v-if="showHeader" class="agent-trace-history__header">
      <strong>{{ t('runMonitor.traceHistory') }}</strong>
      <ElTag size="small" effect="plain">{{ orderedTraces.length }}</ElTag>
    </header>

    <article v-for="(trace, index) in orderedTraces" :key="traceKey(trace, index)" class="agent-trace-row">
      <button
        type="button"
        class="agent-trace-row__trigger"
        :aria-expanded="expandedTraceId === traceKey(trace, index)"
        :aria-controls="tracePanelId(trace, index)"
        @click="toggleTrace(trace, index)"
      >
        <span class="agent-trace-row__status" :data-tone="statusTone(trace.status)"></span>
        <span class="agent-trace-row__identity">
          <strong>{{ modeLabel(trace.mode) }}</strong>
        </span>
        <span class="agent-trace-row__metric">
          <small>{{ t('runMonitor.traceTime') }}</small>
          <strong>{{ formatDate(trace.createdAt) }}</strong>
        </span>
        <span class="agent-trace-row__metric">
          <small>{{ t('runMonitor.traceAttempts') }}</small>
          <strong>{{ trace.attempts.length || trace.result?.attempts || 0 }}</strong>
        </span>
        <ElTag size="small" effect="plain" :type="statusTagType(trace.status)">
          {{ statusLabel(trace.status) }}
        </ElTag>
        <ElIcon class="agent-trace-row__arrow"><ArrowDown /></ElIcon>
      </button>

      <ElCollapseTransition>
        <div
          v-if="expandedTraceId === traceKey(trace, index)"
          :id="tracePanelId(trace, index)"
          class="agent-trace-row__detail"
          role="region"
          :aria-label="t('runMonitor.traceTimeline')"
        >
          <ElAlert
            v-if="trace.error"
            :title="trace.error.code || trace.error.errorType || t('runMonitor.traceTaskFailed')"
            :description="trace.error.message"
            type="error"
            :closable="false"
            show-icon
          />
          <AgentTraceTimeline :trace="trace" />
        </div>
      </ElCollapseTransition>
    </article>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElAlert, ElCollapseTransition, ElIcon, ElTag } from 'element-plus'
import { ArrowDown } from '@element-plus/icons-vue'

import type { AgentTrace } from '../runMonitorTypes'
import AgentTraceTimeline from './AgentTraceTimeline.vue'

const props = withDefaults(defineProps<{ traces: AgentTrace[]; showHeader?: boolean }>(), {
  showHeader: true,
})
const { t, locale } = useI18n()
const expandedTraceId = ref('')

const orderedTraces = computed(() => props.traces.slice().sort((left, right) => (
  safeTimestamp(right.createdAt) - safeTimestamp(left.createdAt)
)))

function traceKey(trace: AgentTrace, index = 0): string {
  return trace.taskId || trace.traceId || `${trace.correlationId}:${trace.createdAt}:${index}`
}

function tracePanelId(trace: AgentTrace, index: number): string {
  return `agent-trace-${index}-${traceKey(trace, index).replace(/[^a-zA-Z0-9_-]/g, '-')}`
}

function toggleTrace(trace: AgentTrace, index: number): void {
  const key = traceKey(trace, index)
  expandedTraceId.value = expandedTraceId.value === key ? '' : key
}

function safeTimestamp(value: string): number {
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? timestamp : 0
}

function modeLabel(mode: string): string {
  return mode === 'assistant' || mode === 'interactive'
    ? t('runMonitor.traceModeAssistant')
    : t('runMonitor.traceModeAnalysis')
}

function statusLabel(status: string): string {
  const labels: Record<string, string> = {
    queued: t('runMonitor.traceStatusQueued'), running: t('runMonitor.running'),
    succeeded: t('runMonitor.success'), success: t('runMonitor.success'),
    failed: t('runMonitor.failed'), cancelled: t('runMonitor.canceled'),
  }
  return labels[status] || status || t('runMonitor.unknown')
}

function statusTone(status: string): string {
  if (status === 'succeeded' || status === 'success') return 'success'
  if (status === 'failed') return 'danger'
  if (status === 'running') return 'primary'
  return 'muted'
}

function statusTagType(status: string): 'success' | 'warning' | 'danger' | 'info' | 'primary' {
  const tone = statusTone(status)
  if (tone === 'success' || tone === 'danger' || tone === 'primary') return tone
  if (status === 'queued') return 'warning'
  return 'info'
}

function formatDate(value: string): string {
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return '-'
  return new Intl.DateTimeFormat(locale.value === 'en' ? 'en-GB' : 'zh-CN', {
    timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit',
    minute: '2-digit', second: '2-digit', hour12: false,
  }).format(timestamp)
}
</script>

<style scoped>
.agent-trace-history { display: grid; gap: 8px; }
.agent-trace-history__header { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.agent-trace-history__header strong { color: #35445b; font-size: 12px; }
.agent-trace-row { overflow: hidden; border: 1px solid #e1e7ed; border-radius: 9px; background: #fff; }
.agent-trace-row__trigger { display: grid; grid-template-columns: 8px minmax(130px, 1fr) repeat(2, minmax(76px, auto)) auto 18px; align-items: center; gap: 10px; width: 100%; padding: 11px 12px; border: 0; background: transparent; color: inherit; cursor: pointer; text-align: left; }
.agent-trace-row__trigger:focus-visible { outline: 2px solid #0a8c87; outline-offset: -2px; }
.agent-trace-row__status { width: 7px; height: 7px; border-radius: 50%; background: #9aa7b5; box-shadow: 0 0 0 3px #eef1f4; }
.agent-trace-row__status[data-tone="success"] { background: #24a06b; box-shadow: 0 0 0 3px #e5f5ed; }
.agent-trace-row__status[data-tone="danger"] { background: #d95b62; box-shadow: 0 0 0 3px #fae9ea; }
.agent-trace-row__status[data-tone="primary"] { background: #0a8c87; box-shadow: 0 0 0 3px #e4f4f2; }
.agent-trace-row__identity strong,
.agent-trace-row__metric small,
.agent-trace-row__metric strong { display: block; }
.agent-trace-row__identity strong { color: #34435a; font-size: 13px; }
.agent-trace-row__metric small { margin-top: 2px; color: #8491a2; font-size: 10px; }
.agent-trace-row__metric strong { margin-top: 3px; color: #526178; font-size: 11px; font-weight: 650; }
.agent-trace-row__arrow { color: #8290a1; transition: transform .18s ease; }
.agent-trace-row__trigger[aria-expanded="true"] .agent-trace-row__arrow { transform: rotate(180deg); }
.agent-trace-row__detail { display: grid; gap: 12px; padding: 13px 14px 15px; border-top: 1px solid #e8edf2; background: #f8fafb; }
:global(html.dark) .agent-trace-row { border-color: #343d49; background: #171c23; }
:global(html.dark) .agent-trace-row__identity strong,
:global(html.dark) .agent-trace-history__header strong { color: #dce5ef; }
:global(html.dark) .agent-trace-row__detail { border-color: #303842; background: #11161c; }
@media (max-width: 720px) {
  .agent-trace-row__trigger { grid-template-columns: 8px minmax(0, 1fr) auto 18px; }
  .agent-trace-row__metric { display: none; }
}
</style>
