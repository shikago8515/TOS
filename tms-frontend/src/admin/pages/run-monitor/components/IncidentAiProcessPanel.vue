<template>
  <section class="ai-process-panel">
    <RunMonitorDetailHeading
      :eyebrow="t('runMonitor.latestOccurrenceAnalysis')"
      :title="t('runMonitor.aiAnalysisProcess')"
      :description="t('runMonitor.aiAnalysisProcessDescription')"
    >
      <template #actions>
        <ElButton v-if="canAnalyze" type="primary" plain :loading="reanalyzing" @click="emit('reanalyze')">
          <ElIcon v-if="!reanalyzing"><Refresh /></ElIcon>
          {{ reanalyzing ? t('runMonitor.retrying') : t('runMonitor.retryAnalysis') }}
        </ElButton>
      </template>
    </RunMonitorDetailHeading>

    <ElAlert
      v-if="!canAnalyze"
      :title="t('runMonitor.aiAnalysisSkipped')"
      type="info"
      :closable="false"
      show-icon
    />

    <template v-if="process.trace || process.analysis">
      <dl class="process-metrics">
        <div>
          <dt>{{ t('runMonitor.analysisTrigger') }}</dt>
          <dd>{{ formatDate(process.occurrenceAt) }}</dd>
        </div>
        <div>
          <dt>{{ t('runMonitor.traceProvider') }}</dt>
          <dd>{{ process.trace?.provider || process.analysis?.provider || '-' }}</dd>
        </div>
        <div>
          <dt>{{ t('runMonitor.traceDuration') }}</dt>
          <dd>{{ formatDuration(process.durationMs) }}</dd>
        </div>
        <div>
          <dt>{{ t('runMonitor.toolCallCount') }}</dt>
          <dd>{{ process.toolCalls.length }}</dd>
        </div>
        <div>
          <dt>{{ t('runMonitor.traceAttempts') }}</dt>
          <dd>{{ attemptCount }}</dd>
        </div>
        <div>
          <dt>{{ t('runMonitor.analysisStatus') }}</dt>
          <dd><ElTag size="small" effect="plain" :type="statusTone">{{ statusLabel }}</ElTag></dd>
        </div>
      </dl>

      <div class="process-layout">
        <div class="process-stream">
          <section class="process-section">
            <header class="section-heading">
              <div>
                <span>{{ t('runMonitor.analysisSteps') }}</span>
                <strong>{{ process.timeline.length }}</strong>
              </div>
              <p>{{ t('runMonitor.analysisStepsDescription') }}</p>
            </header>
            <ol v-if="process.timeline.length" class="process-steps">
              <li v-for="(event, index) in process.timeline" :key="eventKey(event, index)" :data-tone="eventTone(event.type)">
                <span class="step-rail"><i></i></span>
                <article>
                  <header>
                    <strong>{{ eventLabel(event.type) }}</strong>
                    <time>{{ formatTime(event.createdAt) }}</time>
                  </header>
                  <p v-if="eventDescription(event)">{{ eventDescription(event) }}</p>
                  <div v-if="event.type.startsWith('tool.')" class="step-tool">
                    <ElIcon><Tools /></ElIcon><code>{{ detailText(event, 'tool') || '-' }}</code>
                  </div>
                  <dl v-if="eventMeta(event).length" class="step-meta">
                    <div v-for="meta in eventMeta(event)" :key="meta.label">
                      <dt>{{ meta.label }}</dt><dd>{{ meta.value }}</dd>
                    </div>
                  </dl>
                </article>
              </li>
            </ol>
            <ElEmpty v-else :description="t('runMonitor.noTraceEvents')" :image-size="48" />
          </section>

          <section class="process-section">
            <header class="section-heading">
              <div>
                <span>{{ t('runMonitor.toolCalls') }}</span>
                <strong>{{ process.toolCalls.length }}</strong>
              </div>
              <p>{{ t('runMonitor.toolCallsDescription') }}</p>
            </header>
            <div v-if="process.toolCalls.length" class="tool-call-list">
              <article v-for="tool in process.toolCalls" :key="tool.id" :data-status="tool.status">
                <span class="tool-status"><ElIcon><component :is="toolIcon(tool.status)" /></ElIcon></span>
                <div class="tool-identity">
                  <code>{{ tool.tool }}</code>
                  <small v-if="tool.reason || tool.errorType">{{ tool.reason || tool.errorType }}</small>
                </div>
                <span v-if="tool.attempt" class="tool-attempt">#{{ tool.attempt }}</span>
                <time>{{ formatDuration(tool.durationMs) }}</time>
                <ElTag size="small" effect="plain" :type="toolTone(tool.status)">{{ toolStatusLabel(tool.status) }}</ElTag>
              </article>
            </div>
            <ElEmpty v-else :description="t('runMonitor.noToolCalls')" :image-size="48" />
          </section>
        </div>

        <aside class="analysis-result">
          <header>
            <span>{{ t('runMonitor.finalAnalysisResult') }}</span>
            <ElTag v-if="confidence !== null" size="small" effect="plain">
              {{ t('runMonitor.confidence') }} {{ Math.round(confidence * 100) }}%
            </ElTag>
          </header>
          <h3>{{ conclusion || t('runMonitor.analysisPending') }}</h3>
          <div v-if="category" class="result-category">
            <small>{{ t('runMonitor.analysisCategory') }}</small><strong>{{ category }}</strong>
          </div>
          <section v-if="suggestions.length">
            <h4>{{ t('runMonitor.suggestions') }}</h4>
            <ol><li v-for="suggestion in suggestions" :key="suggestion">{{ suggestion }}</li></ol>
          </section>
          <details v-if="evidence.length" class="analysis-evidence">
            <summary>
              <span>{{ t('runMonitor.assistantEvidence') }}</span>
              <strong>{{ evidence.length }}</strong>
            </summary>
            <ul><li v-for="item in evidence" :key="item">{{ item }}</li></ul>
          </details>
          <p class="audit-note"><ElIcon><InfoFilled /></ElIcon>{{ t('runMonitor.auditProcessNote') }}</p>
        </aside>
      </div>
    </template>

    <ElEmpty v-else class="process-empty" :description="emptyDescription" :image-size="68">
      <ElButton v-if="canAnalyze" type="primary" plain :loading="reanalyzing" @click="emit('reanalyze')">
        {{ t('runMonitor.retryAnalysis') }}
      </ElButton>
    </ElEmpty>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElAlert, ElButton, ElEmpty, ElIcon, ElTag } from 'element-plus'
import { CircleCheck, CircleClose, InfoFilled, Loading, Refresh, Tools, Warning } from '@element-plus/icons-vue'

import RunMonitorDetailHeading from './RunMonitorDetailHeading.vue'
import { buildIncidentAnalysisProcess } from '../incidentAnalysisModel'
import type { IncidentToolCall } from '../incidentAnalysisModel'
import type {
  AgentTrace,
  AgentTraceEvent,
  AgentTraceScalar,
  RunObserverAnalysis,
  RunObserverIncidentOccurrence,
} from '../runMonitorTypes'

const props = withDefaults(defineProps<{
  occurrences: RunObserverIncidentOccurrence[]
  analyses: RunObserverAnalysis[]
  traces: AgentTrace[]
  reanalyzing?: boolean
  canAnalyze?: boolean
}>(), { reanalyzing: false, canAnalyze: true })
const emit = defineEmits<{ reanalyze: [] }>()
const { t, locale } = useI18n()

const process = computed(() => buildIncidentAnalysisProcess(props.occurrences, props.traces, props.analyses))
const attemptCount = computed(() => process.value.trace?.attempts.length || process.value.trace?.result?.attempts || 0)
const conclusion = computed(() => process.value.analysis?.summary || process.value.trace?.result?.summary || '')
const category = computed(() => process.value.analysis?.category || process.value.trace?.result?.category || '')
const confidence = computed(() => process.value.analysis?.confidence ?? null)
const suggestions = computed(() => process.value.analysis?.suggestions || [])
const evidence = computed(() => process.value.analysis?.evidence.length
  ? process.value.analysis.evidence
  : process.value.trace?.result?.evidence || [])
const statusLabel = computed(() => statusText(process.value.trace?.status || (process.value.analysis ? 'succeeded' : 'queued')))
const statusTone = computed(() => statusTagTone(process.value.trace?.status || 'succeeded'))
const emptyDescription = computed(() => process.value.occurrenceAt
  ? t('runMonitor.noLatestOccurrenceAnalysis')
  : t('runMonitor.noOccurrences'))

function detail(event: AgentTraceEvent, key: string): AgentTraceScalar | undefined { return event.details[key] }
function detailText(event: AgentTraceEvent, key: string): string {
  const value = detail(event, key)
  return typeof value === 'string' ? value : ''
}
function detailNumber(event: AgentTraceEvent, key: string): number | null {
  const value = detail(event, key)
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}
function eventKey(event: AgentTraceEvent, index: number): string { return `${event.eventId}:${event.type}:${event.createdAt}:${index}` }
function eventDescription(event: AgentTraceEvent): string { return detailText(event, 'reason') || detailText(event, 'errorType') }
function eventMeta(event: AgentTraceEvent): Array<{ label: string; value: string }> {
  const output: Array<{ label: string; value: string }> = []
  const attempt = detailNumber(event, 'attempt')
  const duration = detailNumber(event, 'durationMs')
  const delay = detailNumber(event, 'delayMs') ?? ((detailNumber(event, 'delaySeconds') ?? 0) * 1_000 || null)
  const errorCode = detailText(event, 'errorCode')
  if (attempt !== null) output.push({ label: t('runMonitor.traceAttempt'), value: String(attempt) })
  if (duration !== null) output.push({ label: t('runMonitor.traceDuration'), value: formatDuration(duration) })
  if (delay !== null) output.push({ label: t('runMonitor.traceRetryDelay'), value: formatDuration(delay) })
  if (errorCode) output.push({ label: t('runMonitor.traceErrorCode'), value: errorCode })
  return output
}
function eventLabel(type: string): string {
  const labels: Record<string, string> = {
    'task.queued': t('runMonitor.traceQueued'), 'task.started': t('runMonitor.traceTaskStarted'),
    'attempt.started': t('runMonitor.traceAttemptStarted'), 'attempt.succeeded': t('runMonitor.traceAttemptSucceeded'),
    'attempt.failed': t('runMonitor.traceAttemptFailed'), 'attempt.finished': t('runMonitor.traceAttemptFinished'),
    'tool.started': t('runMonitor.traceToolStarted'), 'tool.succeeded': t('runMonitor.traceToolSucceeded'),
    'tool.failed': t('runMonitor.traceToolFailed'), 'tool.denied': t('runMonitor.traceToolDenied'),
    'attempt.retry_scheduled': t('runMonitor.traceRetryScheduled'), 'task.succeeded': t('runMonitor.traceTaskSucceeded'),
    'task.failed': t('runMonitor.traceTaskFailed'), 'task.cancelled': t('runMonitor.traceTaskCancelled'),
    'result.ready': t('runMonitor.traceResultReady'),
  }
  return labels[type] || type || t('runMonitor.unknown')
}
function eventTone(type: string): string {
  if (type.endsWith('.failed') || type === 'tool.denied') return 'danger'
  if (type.includes('retry')) return 'warning'
  if (type.endsWith('.succeeded') || type === 'result.ready') return 'success'
  if (type.endsWith('.started')) return 'primary'
  return 'muted'
}
function statusText(status: string): string {
  if (['succeeded', 'success'].includes(status)) return t('runMonitor.success')
  if (status === 'failed') return t('runMonitor.failed')
  if (status === 'running') return t('runMonitor.running')
  if (status === 'cancelled') return t('runMonitor.canceled')
  return t('runMonitor.traceStatusQueued')
}
function statusTagTone(status: string): 'success' | 'warning' | 'danger' | 'info' | 'primary' {
  if (['succeeded', 'success'].includes(status)) return 'success'
  if (status === 'failed') return 'danger'
  if (status === 'running') return 'primary'
  return status === 'queued' ? 'warning' : 'info'
}
function toolIcon(status: IncidentToolCall['status']) {
  if (status === 'succeeded') return CircleCheck
  if (status === 'failed') return CircleClose
  if (status === 'denied') return Warning
  return Loading
}
function toolTone(status: IncidentToolCall['status']): 'success' | 'warning' | 'danger' | 'info' {
  if (status === 'succeeded') return 'success'
  if (status === 'failed') return 'danger'
  return status === 'denied' ? 'warning' : 'info'
}
function toolStatusLabel(status: IncidentToolCall['status']): string {
  if (status === 'succeeded') return t('runMonitor.success')
  if (status === 'failed') return t('runMonitor.failed')
  if (status === 'denied') return t('runMonitor.traceToolDenied')
  return t('runMonitor.running')
}
function formatDate(value: string): string {
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return '-'
  return new Intl.DateTimeFormat(locale.value === 'en' ? 'en-GB' : 'zh-CN', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).format(timestamp)
}
function formatTime(value: string): string {
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return '-'
  return new Intl.DateTimeFormat(locale.value === 'en' ? 'en-GB' : 'zh-CN', {
    timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).format(timestamp)
}
function formatDuration(value: number | null): string {
  if (value === null || !Number.isFinite(value) || value < 0) return '-'
  return value < 1000 ? `${Math.round(value)} ms` : `${(value / 1000).toFixed(value < 10_000 ? 2 : 1)} s`
}
</script>

<style scoped>
.ai-process-panel { display: grid; min-width: 0; gap: var(--space-4); }

/* 指标条 */
.process-metrics {
  display: grid;
  grid-template-columns: 1.35fr 1fr repeat(4, .72fr);
  margin: 0;
  overflow: hidden;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
}

.process-metrics > div { min-width: 0; padding: 12px 14px; border-right: 1px solid var(--color-border); }
.process-metrics > div:last-child { border-right: 0; }
.process-metrics dt { color: var(--color-muted); font-size: 10px; }
.process-metrics dd { overflow: hidden; margin: 6px 0 0; color: var(--color-text); font-size: 11px; font-weight: 700; text-overflow: ellipsis; white-space: nowrap; }

/* 左右两栏：主流程 + 结论栏 */
.process-layout { display: grid; grid-template-columns: minmax(0, 1.55fr) minmax(270px, .85fr); align-items: start; gap: var(--space-6); }
.process-stream { display: grid; min-width: 0; gap: var(--space-6); }
.process-section { min-width: 0; }

.section-heading { display: grid; gap: 3px; margin-bottom: 13px; }
.section-heading > div { display: flex; align-items: center; gap: 7px; }
.section-heading span { color: var(--color-text); font-size: 13px; font-weight: 750; }
.section-heading strong { min-width: 18px; padding: 0 5px; border-radius: 999px; background: var(--color-surface-muted); color: var(--color-muted); font-size: 10px; line-height: 18px; text-align: center; }
.section-heading p { margin: 0; color: var(--color-muted); font-size: 10.5px; }

/* 步骤时间线 */
.process-steps { margin: 0; padding: 0; list-style: none; }
.process-steps > li { display: grid; grid-template-columns: 20px minmax(0, 1fr); min-height: 58px; }
.step-rail { position: relative; display: flex; justify-content: center; }
.step-rail::after { position: absolute; top: 14px; bottom: -2px; width: 1px; background: var(--color-border); content: ''; }
.process-steps > li:last-child .step-rail::after { display: none; }
.step-rail i { z-index: 1; width: 8px; height: 8px; margin-top: 4px; border: 2px solid var(--color-surface); border-radius: 50%; background: var(--color-muted); box-shadow: 0 0 0 1px var(--color-border); }
.process-steps li[data-tone="primary"] .step-rail i { background: var(--color-primary); box-shadow: 0 0 0 1px color-mix(in srgb, var(--color-primary) 45%, transparent); }
.process-steps li[data-tone="success"] .step-rail i { background: var(--color-success); box-shadow: 0 0 0 1px color-mix(in srgb, var(--color-success) 45%, transparent); }
.process-steps li[data-tone="warning"] .step-rail i { background: var(--color-warning); box-shadow: 0 0 0 1px color-mix(in srgb, var(--color-warning) 45%, transparent); }
.process-steps li[data-tone="danger"] .step-rail i { background: var(--color-danger); box-shadow: 0 0 0 1px color-mix(in srgb, var(--color-danger) 45%, transparent); }

.process-steps article { min-width: 0; padding: 0 0 17px 9px; }
.process-steps article > header { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
.process-steps article > header strong { color: var(--color-text); font-size: 12px; }
.process-steps time { flex: none; color: var(--color-muted); font: 10px "Cascadia Code", Consolas, monospace; }
.process-steps p { margin: 5px 0 0; color: var(--color-muted); font-size: 10.5px; line-height: 1.5; overflow-wrap: anywhere; }
.step-tool { display: inline-flex; max-width: 100%; align-items: center; gap: 5px; margin-top: 6px; color: var(--color-primary); font-size: 10.5px; }
.step-tool code { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.step-meta { display: flex; flex-wrap: wrap; gap: 5px 13px; margin: 6px 0 0; }
.step-meta > div { display: flex; gap: 5px; }
.step-meta dt, .step-meta dd { margin: 0; font-size: 9.5px; }
.step-meta dt { color: var(--color-muted); }
.step-meta dd { color: var(--color-text); font-weight: 650; }

/* 工具调用列表 */
.tool-call-list { border-top: 1px solid var(--color-border); }
.tool-call-list article { display: grid; grid-template-columns: 20px minmax(0, 1fr) auto 58px auto; align-items: center; gap: 9px; min-height: 48px; border-bottom: 1px solid var(--color-border); }
.tool-status { display: grid; place-items: center; color: var(--color-muted); }
.tool-call-list article[data-status="succeeded"] .tool-status { color: var(--color-success); }
.tool-call-list article[data-status="failed"] .tool-status { color: var(--color-danger); }
.tool-call-list article[data-status="denied"] .tool-status { color: var(--color-warning); }
.tool-identity { display: grid; min-width: 0; gap: 3px; }
.tool-identity code { overflow: hidden; color: var(--color-text); font-size: 10.5px; text-overflow: ellipsis; white-space: nowrap; }
.tool-identity small { overflow: hidden; color: var(--color-muted); font-size: 9.5px; text-overflow: ellipsis; white-space: nowrap; }
.tool-attempt { color: var(--color-muted); font: 10px "Cascadia Code", Consolas, monospace; }
.tool-call-list time { color: var(--color-muted); font-size: 10px; text-align: right; }

/* 右侧结论栏 */
.analysis-result {
  position: sticky;
  top: var(--incident-drawer-header-h, 68px);
  max-height: min(680px, calc(100vh - var(--incident-drawer-header-h, 68px) - 24px));
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  box-shadow: var(--shadow-sm);
}

.analysis-result > header { position: sticky; z-index: 2; top: 0; display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 12px 14px; background: linear-gradient(135deg, var(--color-primary) 0%, var(--color-primary-strong) 100%); }
.analysis-result > header > span { color: #fff; font-size: 12px; font-weight: 750; }
.analysis-result > header :deep(.el-tag) { background: rgba(255, 255, 255, 0.18); border-color: rgba(255, 255, 255, 0.35); color: #fff; }
.analysis-result h3 { margin: 0; padding: 16px 14px; color: var(--color-text); font-size: 13px; line-height: 1.75; white-space: pre-wrap; overflow-wrap: anywhere; }
.result-category { display: grid; gap: 4px; margin: 0 14px; padding: 10px 0; border-top: 1px solid var(--color-border); border-bottom: 1px solid var(--color-border); }
.result-category small { color: var(--color-muted); font-size: 9.5px; }
.result-category strong { color: var(--color-text); font-size: 11px; }
.analysis-result section { padding: 13px 14px 0; }
.analysis-result h4 { margin: 0 0 7px; color: var(--color-text); font-size: 10.5px; }
.analysis-result ol, .analysis-result ul { display: grid; gap: 6px; margin: 0; padding-left: 17px; color: var(--color-muted); font-size: 10.5px; line-height: 1.55; }
.analysis-evidence { margin: 13px 14px 0; border-top: 1px solid var(--color-border); }
.analysis-evidence summary { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 11px 0 7px; color: var(--color-text); cursor: pointer; font-size: 10.5px; font-weight: 700; list-style: none; }
.analysis-evidence summary::-webkit-details-marker { display: none; }
.analysis-evidence summary:focus-visible { border-radius: 5px; outline: 2px solid color-mix(in srgb, var(--color-primary) 42%, transparent); outline-offset: 2px; }
.analysis-evidence summary strong { min-width: 20px; padding: 0 6px; border-radius: 999px; background: var(--color-surface-muted); color: var(--color-muted); font-size: 9.5px; line-height: 20px; text-align: center; }
.analysis-evidence ul { max-height: 260px; padding-top: 4px; padding-right: 5px; padding-bottom: 7px; overflow: auto; overscroll-behavior: contain; scrollbar-gutter: stable; }
.analysis-evidence li { white-space: pre-wrap; overflow-wrap: anywhere; }
.audit-note { display: flex; align-items: flex-start; gap: 6px; margin: 14px 0 0; padding: 10px 13px; background: var(--color-surface-muted); color: var(--color-muted); font-size: 9.5px; line-height: 1.5; }
.audit-note .el-icon { flex: none; margin-top: 2px; color: var(--color-primary); }

.process-empty { padding: 70px 0; border-top: 1px solid var(--color-border); }

@media (max-width: 900px) {
  .process-metrics { grid-template-columns: repeat(3, 1fr); }
  .process-metrics > div:nth-child(3) { border-right: 0; }
  .process-layout { grid-template-columns: 1fr; }
  .analysis-result { position: static; }
}

@media (max-width: 640px) {
  .process-metrics { grid-template-columns: repeat(2, 1fr); }
  .process-metrics > div:nth-child(3) { border-right: 1px solid var(--color-border); }
  .process-metrics > div:nth-child(even) { border-right: 0; }
  .tool-call-list article { grid-template-columns: 20px minmax(0, 1fr) auto; padding: 7px 0; }
  .tool-attempt, .tool-call-list time { display: none; }
}
</style>
