<template>
  <section class="agent-trace" :data-state="overallState" aria-label="模型与诊断工具轨迹">
    <div
      v-if="model"
      class="agent-model-row"
      :data-state="model.status"
      :title="modelUsageDetail || undefined"
      role="status"
      aria-live="polite"
    >
      <span class="agent-state-dot" aria-hidden="true" />
      <strong>大模型</strong>
      <span class="agent-model-row__identity">{{ modelIdentity }}</span>
      <small>{{ modelSummary }}</small>
    </div>
    <button
      v-if="events.length"
      type="button"
      class="agent-trace__summary"
      :aria-expanded="expanded"
      @click="expanded = !expanded"
    >
      <span class="agent-state-dot" aria-hidden="true" />
      <strong>诊断轨迹</strong>
      <span class="agent-trace__summary-text">
        {{ running ? '正在等待实际工具事件' : `${events.length} 步` }}
      </span>
      <small>{{ overallLabel }}</small>
      <span class="agent-trace__chevron" aria-hidden="true">⌄</span>
    </button>

    <ol v-if="events.length" v-show="expanded" class="agent-trace__events">
      <li v-for="event in events" :key="event.id" :data-state="event.state">
        <button type="button" @click="emit('inspect', event)">
          <span class="agent-state-dot" aria-hidden="true" />
          <span class="agent-trace__event-copy">
            <strong>{{ event.label }}</strong>
            <small>{{ event.summary }}</small>
          </span>
          <span class="agent-trace__event-state">{{ event.stateLabel }}</span>
          <span class="agent-trace__inspect">查看</span>
        </button>
      </li>
    </ol>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'

import {
  agentModelExecutionSummary,
  agentModelIdentity,
  agentModelUsageDetail,
  agentToolStateLabel,
  buildAgentToolEvents,
  overallAgentToolState,
  pendingAgentToolEvent,
  type AgentModelExecution,
  type AgentToolEvent,
} from '../agentDiagnosticModel'
import type { GlobalRunAssistantToolTrace } from '../runMonitorTypes'

const props = withDefaults(defineProps<{
  traces?: GlobalRunAssistantToolTrace[]
  running?: boolean
  model?: AgentModelExecution | null
}>(), {
  traces: () => [],
  running: false,
  model: null,
})

const emit = defineEmits<{ inspect: [event: AgentToolEvent] }>()
const expanded = ref(false)
const events = computed(() => props.running && !props.traces.length && !props.model
  ? [pendingAgentToolEvent()]
  : buildAgentToolEvents(props.traces))
const overallState = computed(() => overallAgentToolState(events.value))
const overallLabel = computed(() => agentToolStateLabel(overallState.value))
const modelIdentity = computed(() => props.model ? agentModelIdentity(props.model) : '')
const modelSummary = computed(() => props.model ? agentModelExecutionSummary(props.model) : '')
const modelUsageDetail = computed(() => props.model ? agentModelUsageDetail(props.model) : '')
</script>

<style scoped>
.agent-trace {
  margin-top: 10px;
  border-top: 1px solid var(--monitor-border);
  padding-top: 7px;
}
.agent-model-row {
  display: grid;
  min-height: 28px;
  grid-template-columns: 8px auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  color: var(--monitor-text-secondary);
}
.agent-model-row strong { font-size: 11.5px; font-weight: 600; }
.agent-model-row__identity {
  overflow: hidden;
  color: var(--monitor-muted);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.agent-model-row small { color: var(--monitor-muted); font-size: 10.5px; white-space: nowrap; }
.agent-model-row[data-state='running'] .agent-state-dot { background: var(--monitor-accent); }
.agent-model-row[data-state='succeeded'] .agent-state-dot { background: var(--monitor-success); }
.agent-model-row[data-state='failed'] .agent-state-dot { background: var(--monitor-error); }
.agent-model-row[data-state='unavailable'] .agent-state-dot { background: var(--monitor-warning); }
.agent-model-row[data-state='running'] {
  background-image: linear-gradient(90deg, transparent, color-mix(in srgb, var(--monitor-accent) 7%, transparent), transparent);
  background-size: 300px 100%;
  animation: trace-shimmer 2.4s linear infinite;
}
.agent-trace__summary {
  display: grid;
  width: 100%;
  min-height: 28px;
  grid-template-columns: 8px auto minmax(0, 1fr) auto 16px;
  align-items: center;
  gap: 8px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--monitor-text-secondary);
  cursor: pointer;
  font: inherit;
  text-align: left;
}
.agent-trace__summary strong { color: var(--monitor-text-secondary); font-size: 11.5px; font-weight: 600; }
.agent-trace__summary-text {
  overflow: hidden;
  color: var(--monitor-muted);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.agent-trace__summary small { color: var(--monitor-muted); font-size: 10.5px; }
.agent-trace__chevron { color: var(--monitor-muted); font-size: 16px; transform: rotate(-90deg); transition: transform .18s ease; }
.agent-trace__summary[aria-expanded='true'] .agent-trace__chevron { transform: rotate(0deg); }
.agent-state-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--monitor-muted); }
.agent-trace[data-state='ok'] > .agent-trace__summary .agent-state-dot,
.agent-trace__events li[data-state='ok'] .agent-state-dot { background: var(--monitor-success); }
.agent-trace[data-state='running'] > .agent-trace__summary .agent-state-dot,
.agent-trace__events li[data-state='running'] .agent-state-dot { background: var(--monitor-accent); }
.agent-trace[data-state='warning'] > .agent-trace__summary .agent-state-dot,
.agent-trace[data-state='blocked'] > .agent-trace__summary .agent-state-dot,
.agent-trace[data-state='stopped'] > .agent-trace__summary .agent-state-dot,
.agent-trace__events li[data-state='warning'] .agent-state-dot,
.agent-trace__events li[data-state='blocked'] .agent-state-dot,
.agent-trace__events li[data-state='stopped'] .agent-state-dot { background: var(--monitor-warning); }
.agent-trace[data-state='error'] > .agent-trace__summary .agent-state-dot,
.agent-trace__events li[data-state='error'] .agent-state-dot { background: var(--monitor-error); }
.agent-trace__events {
  display: grid;
  gap: 2px;
  margin: 4px 0 0 3px;
  padding: 0 0 0 13px;
  border-left: 1px solid var(--monitor-border);
  list-style: none;
}
.agent-trace__events li button {
  display: grid;
  width: 100%;
  min-height: 34px;
  grid-template-columns: 8px minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 8px;
  padding: 3px 7px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--monitor-text-secondary);
  cursor: pointer;
  font: inherit;
  text-align: left;
}
.agent-trace__events li button:hover,
.agent-trace__events li button:focus-visible { background: var(--monitor-fill); }
.agent-trace__event-copy { display: flex; min-width: 0; align-items: baseline; gap: 8px; }
.agent-trace__event-copy strong { flex: 0 0 auto; font-size: 11.5px; font-weight: 500; }
.agent-trace__event-copy small { overflow: hidden; color: var(--monitor-muted); font-size: 10.5px; text-overflow: ellipsis; white-space: nowrap; }
.agent-trace__event-state { color: var(--monitor-muted); font-size: 10.5px; }
.agent-trace__inspect { color: var(--monitor-accent); font-size: 10.5px; opacity: .72; }
.agent-trace__events li[data-state='running'] button {
  background-image: linear-gradient(90deg, transparent, color-mix(in srgb, var(--monitor-accent) 8%, transparent), transparent);
  background-size: 300px 100%;
  animation: trace-shimmer 2.4s linear infinite;
}
button:focus-visible { outline: 2px solid var(--monitor-accent); outline-offset: 2px; }
@keyframes trace-shimmer { from { background-position: -300px 0; } to { background-position: 300px 0; } }
@media (max-width: 560px) {
  .agent-model-row { grid-template-columns: 8px auto minmax(0, 1fr); }
  .agent-model-row small { grid-column: 3; }
  .agent-trace__event-state { display: none; }
  .agent-trace__event-copy { display: block; }
  .agent-trace__event-copy small { display: block; margin-top: 1px; }
}
@media (prefers-reduced-motion: reduce) {
  .agent-trace__chevron { transition: none; }
  .agent-trace__events li[data-state='running'] button { animation: none; }
  .agent-model-row[data-state='running'] { animation: none; }
}
</style>
