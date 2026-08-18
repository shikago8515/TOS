<template>
  <section class="source-investigation-panel">
    <RunMonitorDetailHeading
      :title="t('runMonitor.sourceInvestigation')"
      :description="t('runMonitor.sourceInvestigationDescription')"
      tone="info"
    >
      <template #icon><Search /></template>
      <template #actions>
        <ElButton :loading="loading" @click="emit('refresh')">
          <ElIcon v-if="!loading"><Refresh /></ElIcon>{{ t('runMonitor.refresh') }}
        </ElButton>
        <ElButton v-if="canCancel" :loading="actionLoading" @click="emit('cancel')">
          {{ t('runMonitor.cancelSourceInvestigation') }}
        </ElButton>
        <ElButton v-if="canRetry" type="primary" :loading="actionLoading" @click="emit('retry')">
          {{ t('runMonitor.retrySourceInvestigation') }}
        </ElButton>
        <ElButton v-if="canProject" type="primary" :loading="actionLoading" @click="emit('project')">
          {{ t(job ? 'runMonitor.syncLatestSourceAnalysis' : 'runMonitor.createSourceInvestigation') }}
        </ElButton>
      </template>
    </RunMonitorDetailHeading>

    <aside class="source-investigation-privacy">
      <span><ElIcon><Lock /></ElIcon></span>
      <p>{{ t('runMonitor.sourceInvestigationPrivacy') }}</p>
    </aside>

    <div v-if="jobs.length > 1 || job" class="source-investigation-history">
      <div>
        <small>{{ t('runMonitor.sourceInvestigationHistory') }}</small>
        <strong>{{ job ? shortId(job.jobId) : '-' }}</strong>
      </div>
      <ElSelect
        v-if="jobs.length > 1"
        :model-value="selectedJobId"
        :aria-label="t('runMonitor.sourceInvestigationHistory')"
        @update:model-value="emit('select', $event)"
      >
        <ElOption
          v-for="historyJob in jobs"
          :key="historyJob.jobId"
          :label="`${formatDate(historyJob.createdAt)} · ${statusLabel(historyJob.status)}`"
          :value="historyJob.jobId"
        />
      </ElSelect>
    </div>

    <ElAlert v-if="errorMessage" :title="errorMessage" type="warning" :closable="false" show-icon />

    <template v-if="job">
      <div class="source-investigation-summary">
        <article>
          <small>{{ t('runMonitor.sourceInvestigationStatus') }}</small>
          <ElTag :type="statusTone(job.status)" effect="light">{{ statusLabel(job.status) }}</ElTag>
        </article>
        <article>
          <small>{{ t('runMonitor.module') }}</small>
          <strong>{{ job.module || '-' }}</strong>
        </article>
        <article>
          <small>{{ t('runMonitor.localAgent') }}</small>
          <strong>{{ job.assignedAgentId || t('runMonitor.waitingForLocalAgent') }}</strong>
        </article>
      </div>

      <RunMonitorDetailSection
        :title="t('runMonitor.sourceReviewTimeline')"
        :description="t('runMonitor.sourceReviewTimelineDescription')"
        :count="timelineCount"
        compact
      >
        <template #icon><Connection /></template>
        <ElTimeline class="source-investigation-timeline">
          <ElTimelineItem
            :timestamp="formatDate(job.createdAt)"
            type="primary"
            placement="top"
          >
            <article>
              <div>
                <strong>{{ t('runMonitor.cloudAnalysis') }}</strong>
                <ElTag size="small" effect="plain">Cloud</ElTag>
              </div>
              <p>{{ job.cloudAnalysis.summary || '-' }}</p>
            </article>
          </ElTimelineItem>

          <ElTimelineItem
            v-for="event in events"
            :key="event.eventId || `${event.sequence}-${event.occurredAt}`"
            :timestamp="formatDate(event.occurredAt)"
            :type="eventTone(event)"
            placement="top"
          >
            <article>
              <div>
                <strong>{{ eventTitle(event) }}</strong>
                <ElTag v-if="event.details.progress?.tool" size="small" effect="plain">
                  {{ event.details.progress.tool }}
                </ElTag>
              </div>
              <p v-if="event.details.reason">{{ event.details.reason }}</p>
            </article>
          </ElTimelineItem>

          <ElTimelineItem
            v-if="reviewResult"
            :timestamp="formatDate(job.completedAt || job.updatedAt)"
            type="success"
            placement="top"
          >
            <article class="source-investigation-result">
              <div>
                <strong>{{ t('runMonitor.localSourceConclusion') }}</strong>
                <ElTag type="warning" size="small" effect="plain">
                  {{ t('runMonitor.approvalRequired') }}
                </ElTag>
              </div>
              <p>{{ reviewResult.summary }}</p>
              <blockquote v-if="reviewResult.proposal.summary">{{ reviewResult.proposal.summary }}</blockquote>
              <ul v-if="reviewResult.sourceRefs.length">
                <li v-for="reference in reviewResult.sourceRefs" :key="sourceRefKey(reference)">
                  <code>{{ reference.repoAlias }}:{{ reference.relativePath }}:{{ reference.startLine }}</code>
                  <span v-if="reference.symbol">{{ reference.symbol }}</span>
                </li>
              </ul>
            </article>
          </ElTimelineItem>

          <ElTimelineItem
            v-if="executionResult"
            :timestamp="formatDate(job.completedAt || job.updatedAt)"
            :type="executionResult.verificationPassed ? 'success' : 'warning'"
            placement="top"
          >
            <article class="source-investigation-execution">
              <div>
                <strong>{{ t('runMonitor.localExecutionResult') }}</strong>
                <ElTag :type="executionResult.verificationPassed ? 'success' : 'warning'" size="small" effect="plain">
                  {{ executionResult.verificationPassed ? t('runMonitor.verificationPassed') : t('runMonitor.verificationNotPassed') }}
                </ElTag>
              </div>
              <p>{{ executionResult.changeSummary || executionResult.summary }}</p>
              <blockquote>{{ executionResult.verificationSummary }}</blockquote>
            </article>
          </ElTimelineItem>
        </ElTimeline>
      </RunMonitorDetailSection>

      <RunMonitorDetailSection
        v-if="hasFailureEvidence"
        :title="t('runMonitor.failureEvidence')"
        compact
      >
        <template #icon><Warning /></template>
        <dl class="failure-evidence">
          <div v-if="job.failureEvidence.errorType">
            <dt>{{ t('runMonitor.errorType') }}</dt><dd>{{ job.failureEvidence.errorType }}</dd>
          </div>
          <div v-if="job.failureEvidence.failedStep">
            <dt>{{ t('runMonitor.failedStep') }}</dt><dd>{{ job.failureEvidence.failedStep }}</dd>
          </div>
          <div v-if="job.failureEvidence.message" class="is-wide">
            <dt>{{ t('runMonitor.errorMessage') }}</dt><dd>{{ job.failureEvidence.message }}</dd>
          </div>
          <div v-if="job.failureEvidence.normalizedStackSymbols.length" class="is-wide">
            <dt>{{ t('runMonitor.stackSymbols') }}</dt>
            <dd><code>{{ job.failureEvidence.normalizedStackSymbols.join(' · ') }}</code></dd>
          </div>
        </dl>
      </RunMonitorDetailSection>
    </template>

    <RunMonitorDetailSection v-else :title="t('runMonitor.sourceReviewTimeline')">
      <ElEmpty
        :description="loading ? t('runMonitor.loading') : t('runMonitor.noSourceInvestigation')"
        :image-size="58"
      />
    </RunMonitorDetailSection>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  ElAlert,
  ElButton,
  ElEmpty,
  ElIcon,
  ElOption,
  ElSelect,
  ElTag,
  ElTimeline,
  ElTimelineItem,
} from 'element-plus'
import { Connection, Lock, Refresh, Search, Warning } from '@element-plus/icons-vue'

import type {
  SourceInvestigationEvent,
  SourceInvestigationJob,
  SourceInvestigationSourceRef,
  SourceInvestigationStatus,
} from '../sourceInvestigationTypes'
import RunMonitorDetailHeading from './RunMonitorDetailHeading.vue'
import RunMonitorDetailSection from './RunMonitorDetailSection.vue'

const props = withDefaults(defineProps<{
  jobs: SourceInvestigationJob[]
  selectedJobId: string
  job: SourceInvestigationJob | null
  events: SourceInvestigationEvent[]
  loading?: boolean
  actionLoading?: boolean
  errorMessage?: string
  canCancel?: boolean
  canRetry?: boolean
  canProject?: boolean
}>(), {
  loading: false,
  actionLoading: false,
  errorMessage: '',
  canCancel: false,
  canRetry: false,
  canProject: false,
})

const emit = defineEmits<{
  select: [jobId: string]
  refresh: []
  cancel: []
  retry: []
  project: []
}>()

const { t, locale } = useI18n()
const reviewResult = computed(() => props.job?.reviewResult
  || (props.job?.result?.resultMode === 'execution' ? null : props.job?.result)
  || null)
const executionResult = computed(() => props.job?.result?.resultMode === 'execution' ? props.job.result : null)
const timelineCount = computed(() => 1 + props.events.length + (reviewResult.value ? 1 : 0) + (executionResult.value ? 1 : 0))
const hasFailureEvidence = computed(() => Boolean(props.job && (
  props.job.failureEvidence.errorType
  || props.job.failureEvidence.failedStep
  || props.job.failureEvidence.message
  || props.job.failureEvidence.normalizedStackSymbols.length
)))

function statusLabel(status: SourceInvestigationStatus): string {
  return t(`runMonitor.sourceInvestigation_${status}`)
}

function statusTone(status: SourceInvestigationStatus): 'success' | 'warning' | 'danger' | 'info' | 'primary' {
  if (status === 'completed') return 'success'
  if (status === 'failed') return 'danger'
  if (status === 'leased') return 'primary'
  if (status === 'queued') return 'warning'
  return 'info'
}

function eventTone(event: SourceInvestigationEvent): 'success' | 'warning' | 'danger' | 'info' | 'primary' {
  if (event.type === 'completed' || event.details.progress?.status === 'completed') return 'success'
  if (event.type === 'failed' || event.details.progress?.status === 'failed') return 'danger'
  if (event.type === 'progress') return 'primary'
  if (event.type === 'cancelled') return 'warning'
  return 'info'
}

function eventTitle(event: SourceInvestigationEvent): string {
  if (event.details.progress?.title) return event.details.progress.title
  const key = `runMonitor.sourceInvestigationEvent_${event.type}`
  const translated = t(key)
  return translated === key ? (event.details.action || event.type) : translated
}

function sourceRefKey(reference: SourceInvestigationSourceRef): string {
  return `${reference.repoAlias}:${reference.relativePath}:${reference.startLine}:${reference.endLine}`
}

function shortId(value: string): string {
  if (value.length <= 20) return value
  return `${value.slice(0, 8)}…${value.slice(-8)}`
}

function formatDate(value: string): string {
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return '-'
  return new Intl.DateTimeFormat(locale.value === 'en' ? 'en-GB' : 'zh-CN', {
    timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).format(timestamp)
}
</script>

<style scoped>
.source-investigation-panel { display: grid; gap: 18px; min-width: 0; }
.source-investigation-privacy { display: grid; grid-template-columns: 32px minmax(0, 1fr); align-items: center; gap: 10px; margin: 0; padding: 9px 11px; border: 1px solid #d4e2eb; border-radius: 10px; background: #f1f7fa; }
.source-investigation-privacy > span { display: grid; width: 30px; height: 30px; place-items: center; border-radius: 8px; background: #fff; color: #47749c; }
.source-investigation-privacy p { margin: 0; color: #587087; font-size: 11px; line-height: 1.55; }
.source-investigation-history { display: grid; grid-template-columns: minmax(180px, .55fr) minmax(260px, 1fr); align-items: center; gap: 12px; padding: 10px 0; border-top: 1px solid var(--color-border, #dfe7ed); border-bottom: 1px solid var(--color-border, #dfe7ed); background: transparent; }
.source-investigation-history > div { min-width: 0; }
.source-investigation-history small, .source-investigation-history strong { display: block; }
.source-investigation-history small { color: var(--color-muted, #8390a2); font-size: 10.5px; }
.source-investigation-history strong { overflow: hidden; margin-top: 4px; color: #526378; font: 11px "Cascadia Code", Consolas, monospace; text-overflow: ellipsis; white-space: nowrap; }
.source-investigation-summary { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); border-top: 1px solid var(--color-border, #dfe7ed); border-bottom: 1px solid var(--color-border, #dfe7ed); }
.source-investigation-summary article { display: flex; min-height: 68px; flex-direction: column; align-items: flex-start; justify-content: space-between; gap: 8px; padding: 10px 12px; border: 0; border-right: 1px solid var(--color-border, #dfe7ed); background: transparent; }
.source-investigation-summary article:first-child { padding-left: 0; }
.source-investigation-summary article:last-child { padding-right: 0; border-right: 0; }
.source-investigation-summary small { color: var(--color-muted, #8290a3); font-size: 10.5px; }
.source-investigation-summary strong { overflow: hidden; max-width: 100%; color: var(--color-text, #34445a); font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
.source-investigation-timeline { padding: 14px 0 0 12px; }
.source-investigation-timeline :deep(.el-timeline-item__timestamp) { color: #8190a1; font-family: "Cascadia Code", Consolas, monospace; font-size: 10px; }
.source-investigation-timeline article { padding: 2px 0 14px; border: 0; border-bottom: 1px solid #e6ebef; border-radius: 0; background: transparent; }
.source-investigation-timeline article > div { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.source-investigation-timeline strong { color: #34445a; font-size: 12px; }
.source-investigation-timeline p { margin: 7px 0 0; color: #66768c; font-size: 11px; line-height: 1.7; white-space: pre-wrap; overflow-wrap: anywhere; }
.source-investigation-result { border-color: #cfe3d8 !important; background: #f6fbf8 !important; }
.source-investigation-execution { border-color: #bcded4 !important; background: #f0faf7 !important; }
.source-investigation-result blockquote { margin: 9px 0 0; padding: 8px 10px; border-left: 3px solid #d6a143; border-radius: 0 6px 6px 0; background: #fff9ed; color: #705b31; font-size: 11px; line-height: 1.6; }
.source-investigation-result ul { display: grid; gap: 6px; margin: 10px 0 0; padding: 0; list-style: none; }
.source-investigation-result li { display: flex; flex-wrap: wrap; gap: 6px 8px; padding: 7px 8px; border-radius: 7px; background: #fff; color: #637287; font-size: 10px; }
.source-investigation-result code { color: #0f766e; word-break: break-all; }
.failure-evidence { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); margin: 0; border-top: 1px solid var(--color-border, #dfe7ed); }
.failure-evidence > div { min-width: 0; padding: 10px 12px; border-bottom: 1px solid var(--color-border, #dfe7ed); }
.failure-evidence .is-wide { grid-column: 1 / -1; }
.failure-evidence dt { color: var(--color-muted, #8290a3); font-size: 10.5px; }
.failure-evidence dd { margin: 5px 0 0; color: var(--color-text, #34445a); font-size: 11px; line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere; }
.failure-evidence code { color: #47749c; font-size: 10px; }

:global(html.dark) .source-investigation-privacy { border-color: #314454; background: #182630; }
:global(html.dark) .source-investigation-privacy > span { background: #202e39; color: #7eadd2; }
:global(html.dark) .source-investigation-privacy p { color: #aebdcb; }
:global(html.dark) .source-investigation-history,
:global(html.dark) .source-investigation-summary,
:global(html.dark) .source-investigation-summary article { border-color: #343d49; background: transparent; }
:global(html.dark) .source-investigation-timeline article { border-color: #343d49; background: transparent; }
:global(html.dark) .source-investigation-timeline strong { color: #dce5ef; }
:global(html.dark) .source-investigation-result { border-color: #315142 !important; background: #16251e !important; }
:global(html.dark) .source-investigation-result li { background: #111a15; }

@media (max-width: 720px) {
  .source-investigation-history { grid-template-columns: 1fr; }
  .source-investigation-summary { grid-template-columns: 1fr; }
}
</style>
