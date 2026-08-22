<template>
  <section class="code-review-panel">
    <RunMonitorDetailHeading
      :eyebrow="t('runMonitor.localReadOnlyReview')"
      :title="t('runMonitor.localReviewResult')"
      :description="t('runMonitor.sourceInvestigationPrivacy')"
    >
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

    <ElAlert v-if="errorMessage" :title="errorMessage" type="warning" :closable="false" show-icon />

    <template v-if="job">
      <div class="review-runbar">
        <dl>
          <div><dt>{{ t('runMonitor.sourceInvestigationStatus') }}</dt><dd><ElTag size="small" effect="plain" :type="statusTone(job.status)">{{ statusLabel(job.status) }}</ElTag></dd></div>
          <div><dt>{{ t('runMonitor.module') }}</dt><dd>{{ job.module || '-' }}</dd></div>
          <div><dt>{{ t('runMonitor.localAgent') }}</dt><dd>{{ job.assignedAgentId || t('runMonitor.waitingForLocalAgent') }}</dd></div>
          <div><dt>{{ t('runMonitor.completedAt') }}</dt><dd>{{ formatDate(job.completedAt || job.updatedAt) }}</dd></div>
        </dl>
        <ElSelect
          v-if="jobs.length > 1"
          :model-value="selectedJobId"
          :aria-label="t('runMonitor.sourceInvestigationHistory')"
          class="review-history"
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

      <div class="review-layout">
        <main class="review-main">
          <section class="review-conclusion">
            <header>
              <span>{{ t('runMonitor.localSourceConclusion') }}</span>
              <ElTag v-if="reviewResult?.confidence !== null && reviewResult" size="small" effect="plain">
                {{ t('runMonitor.confidence') }} {{ Math.round((reviewResult.confidence || 0) * 100) }}%
              </ElTag>
            </header>
            <p>{{ reviewResult?.summary || activeProgressText || t('runMonitor.reviewInProgress') }}</p>
          </section>

          <section v-if="reviewResult?.proposal.summary" class="review-proposal">
            <header><span>{{ t('runMonitor.changeProposal') }}</span><ElTag type="warning" size="small" effect="plain">{{ t('runMonitor.approvalRequired') }}</ElTag></header>
            <p>{{ reviewResult.proposal.summary }}</p>
          </section>

          <section v-if="executionResult" class="review-execution">
            <header>
              <span>{{ t('runMonitor.localExecutionResult') }}</span>
              <ElTag :type="executionResult.verificationPassed ? 'success' : 'warning'" size="small" effect="plain">
                {{ executionResult.verificationPassed ? t('runMonitor.verificationPassed') : t('runMonitor.verificationNotPassed') }}
              </ElTag>
            </header>
            <p>{{ executionResult.changeSummary || executionResult.summary }}</p>
            <small>{{ executionResult.verificationSummary }}</small>
          </section>

          <section v-if="failureFacts.length" class="failure-facts">
            <header class="section-heading">
              <div><span>{{ t('runMonitor.failureEvidence') }}</span><strong>{{ failureFacts.length }}</strong></div>
            </header>
            <dl>
              <div v-for="fact in failureFacts" :key="fact.label">
                <dt>{{ fact.label }}</dt><dd>{{ fact.value }}</dd>
              </div>
            </dl>
          </section>

          <section class="source-reference-section">
            <header class="section-heading">
              <div><span>{{ t('runMonitor.sourceReferences') }}</span><strong>{{ sourceRefs.length }}</strong></div>
              <p>{{ t('runMonitor.sourceReferencesDescription') }}</p>
            </header>
            <div v-if="sourceRefs.length" class="source-reference-list">
              <article v-for="reference in sourceRefs" :key="sourceRefKey(reference)">
                <ElIcon><Document /></ElIcon>
                <div>
                  <code>{{ reference.repoAlias }}/{{ reference.relativePath }}</code>
                  <small v-if="reference.symbol">{{ reference.symbol }}</small>
                </div>
                <span>L{{ reference.startLine }}<template v-if="reference.endLine !== reference.startLine">–{{ reference.endLine }}</template></span>
              </article>
            </div>
            <ElEmpty v-else :description="t('runMonitor.noSourceReferences')" :image-size="46" />
          </section>
        </main>

        <aside class="review-progress">
          <header class="section-heading">
            <div><span>{{ t('runMonitor.reviewProcess') }}</span><strong>{{ reviewSteps.length }}</strong></div>
            <p>{{ t('runMonitor.reviewProcessDescription') }}</p>
          </header>
          <ol v-if="reviewSteps.length">
            <li v-for="step in reviewSteps" :key="step.id" :data-tone="step.tone">
              <span class="review-step-dot"></span>
              <article>
                <header><strong>{{ step.title }}</strong><time>{{ formatTime(step.time) }}</time></header>
                <code v-if="step.tool">{{ step.tool }}</code>
                <p v-if="step.reason">{{ step.reason }}</p>
              </article>
            </li>
          </ol>
          <ElEmpty v-else :description="t('runMonitor.reviewWaiting')" :image-size="46" />
        </aside>
      </div>
    </template>

    <ElEmpty v-else class="review-empty" :description="loading ? t('runMonitor.loading') : t('runMonitor.noSourceInvestigation')" :image-size="68" />
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElAlert, ElButton, ElEmpty, ElIcon, ElOption, ElSelect, ElTag } from 'element-plus'
import { Document, Refresh } from '@element-plus/icons-vue'
import RunMonitorDetailHeading from './RunMonitorDetailHeading.vue'

import type {
  SourceInvestigationEvent,
  SourceInvestigationJob,
  SourceInvestigationSourceRef,
  SourceInvestigationStatus,
} from '../sourceInvestigationTypes'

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
}>(), { loading: false, actionLoading: false, errorMessage: '', canCancel: false, canRetry: false, canProject: false })
const emit = defineEmits<{ select: [jobId: string]; refresh: []; cancel: []; retry: []; project: [] }>()
const { t, locale } = useI18n()

const reviewResult = computed(() => props.job?.reviewResult
  || (props.job?.result?.resultMode === 'execution' ? null : props.job?.result)
  || null)
const executionResult = computed(() => props.job?.result?.resultMode === 'execution' ? props.job.result : null)
const sourceRefs = computed(() => reviewResult.value?.sourceRefs || [])
const activeProgressText = computed(() => [...props.events].reverse().find((event) => event.details.progress?.title)?.details.progress?.title || '')
const failureFacts = computed(() => {
  const evidence = props.job?.failureEvidence
  if (!evidence) return []
  return [
    { label: t('runMonitor.errorType'), value: evidence.errorType },
    { label: t('runMonitor.failedStep'), value: evidence.failedStep },
    { label: t('runMonitor.errorMessage'), value: evidence.message },
    { label: t('runMonitor.stackSymbols'), value: evidence.normalizedStackSymbols.join(' · ') },
  ].filter((item) => item.value)
})
const reviewSteps = computed(() => props.events
  .filter((event) => event.type !== 'heartbeat')
  .map((event) => ({
    id: event.eventId || `${event.sequence}:${event.occurredAt}`,
    title: eventTitle(event),
    time: event.occurredAt,
    tool: event.details.progress?.tool || '',
    reason: event.details.reason,
    tone: eventTone(event),
  })))

function statusLabel(status: SourceInvestigationStatus): string { return t(`runMonitor.sourceInvestigation_${status}`) }
function statusTone(status: SourceInvestigationStatus): 'success' | 'warning' | 'danger' | 'info' | 'primary' {
  if (status === 'completed') return 'success'
  if (status === 'failed') return 'danger'
  if (status === 'leased') return 'primary'
  if (status === 'queued') return 'warning'
  return 'info'
}
function eventTitle(event: SourceInvestigationEvent): string {
  if (event.details.progress?.title) return event.details.progress.title
  const key = `runMonitor.sourceInvestigationEvent_${event.type}`
  const translated = t(key)
  return translated === key ? (event.details.action || event.type) : translated
}
function eventTone(event: SourceInvestigationEvent): string {
  if (event.type === 'completed' || event.details.progress?.status === 'completed') return 'success'
  if (event.type === 'failed' || event.details.progress?.status === 'failed') return 'danger'
  if (event.type === 'cancelled') return 'warning'
  return 'primary'
}
function sourceRefKey(reference: SourceInvestigationSourceRef): string { return `${reference.repoAlias}:${reference.relativePath}:${reference.startLine}:${reference.endLine}` }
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
</script>

<style scoped>
.code-review-panel { display: grid; min-width: 0; gap: var(--space-4); }

.review-runbar { display: grid; grid-template-columns: minmax(0, 1fr) minmax(190px, 240px); align-items: center; gap: var(--space-4); }
.review-runbar dl { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); margin: 0; overflow: hidden; border: 1px solid var(--color-border); border-radius: var(--radius-lg); background: var(--color-surface); }
.review-runbar dl > div { min-width: 0; padding: 10px 12px; border-right: 1px solid var(--color-border); }
.review-runbar dl > div:last-child { border-right: 0; }
.review-runbar dt { color: var(--color-muted); font-size: 10px; }
.review-runbar dd { overflow: hidden; margin: 6px 0 0; color: var(--color-text); font-size: 11px; font-weight: 700; text-overflow: ellipsis; white-space: nowrap; }

.review-layout { display: grid; grid-template-columns: minmax(0, 1.35fr) minmax(270px, .8fr); align-items: start; gap: var(--space-6); }
.review-main { display: grid; min-width: 0; gap: var(--space-5); }

.review-conclusion, .review-proposal, .review-execution {
  overflow: hidden;
  border: 1px solid var(--color-border);
  border-left: 3px solid var(--color-primary);
  border-radius: var(--radius-md);
  background: var(--color-primary-soft);
}

.review-proposal { border-left-color: var(--color-warning); background: var(--color-warning-soft); }
.review-execution { border-left-color: var(--color-success); background: var(--color-success-soft); }
.review-conclusion header, .review-proposal header, .review-execution header { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 13px 0; }
.review-conclusion header > span, .review-proposal header > span, .review-execution header > span { color: var(--color-text); font-size: 11px; font-weight: 750; }
.review-conclusion p, .review-proposal p, .review-execution p { margin: 0; padding: 9px 13px 13px; color: var(--color-text); font-size: 12px; font-weight: 620; line-height: 1.7; white-space: pre-wrap; overflow-wrap: anywhere; }
.review-execution small { display: block; padding: 0 13px 13px; color: var(--color-muted); font-size: 10.5px; line-height: 1.6; }

.failure-facts dl { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); margin: 0; border-top: 1px solid var(--color-border); }
.failure-facts dl > div { min-width: 0; padding: 9px 10px; border-bottom: 1px solid var(--color-border); }
.failure-facts dt { color: var(--color-muted); font-size: 10px; }
.failure-facts dd { margin: 5px 0 0; color: var(--color-text); font-size: 11px; line-height: 1.55; overflow-wrap: anywhere; }

.section-heading { display: grid; gap: 3px; margin-bottom: 12px; }
.section-heading > div { display: flex; align-items: center; gap: 7px; }
.section-heading span { color: var(--color-text); font-size: 13px; font-weight: 750; }
.section-heading strong { min-width: 18px; padding: 0 5px; border-radius: 999px; background: var(--color-surface-muted); color: var(--color-muted); font-size: 10px; line-height: 18px; text-align: center; }
.section-heading p { margin: 0; color: var(--color-muted); font-size: 10.5px; }

.source-reference-list { border-top: 1px solid var(--color-border); }
.source-reference-list article { display: grid; grid-template-columns: 20px minmax(0, 1fr) auto; align-items: center; gap: 9px; min-height: 50px; border-bottom: 1px solid var(--color-border); color: var(--color-primary); }
.source-reference-list article > div { display: grid; min-width: 0; gap: 3px; }
.source-reference-list code { overflow: hidden; color: var(--color-text); font-size: 10.5px; text-overflow: ellipsis; white-space: nowrap; }
.source-reference-list small { overflow: hidden; color: var(--color-muted); font-size: 9.5px; text-overflow: ellipsis; white-space: nowrap; }
.source-reference-list article > span { color: var(--color-muted); font: 10px "Cascadia Code", Consolas, monospace; }

/* 右侧审查进度栏 */
.review-progress {
  min-width: 0;
  padding: 14px 16px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
}

.review-progress ol { margin: 0; padding: 0; list-style: none; }
.review-progress li { position: relative; display: grid; grid-template-columns: 18px minmax(0, 1fr); min-height: 58px; }
.review-progress li::after { position: absolute; top: 12px; bottom: -1px; left: 4px; width: 1px; background: var(--color-border); content: ''; }
.review-progress li:last-child::after { display: none; }
.review-step-dot { z-index: 1; width: 8px; height: 8px; margin-top: 3px; border: 2px solid var(--color-surface); border-radius: 50%; background: var(--color-primary); box-shadow: 0 0 0 1px color-mix(in srgb, var(--color-primary) 45%, transparent); }
.review-progress li[data-tone="success"] .review-step-dot { background: var(--color-success); box-shadow: 0 0 0 1px color-mix(in srgb, var(--color-success) 45%, transparent); }
.review-progress li[data-tone="danger"] .review-step-dot { background: var(--color-danger); box-shadow: 0 0 0 1px color-mix(in srgb, var(--color-danger) 45%, transparent); }
.review-progress li[data-tone="warning"] .review-step-dot { background: var(--color-warning); box-shadow: 0 0 0 1px color-mix(in srgb, var(--color-warning) 45%, transparent); }
.review-progress article { min-width: 0; padding: 0 0 16px 4px; }
.review-progress article header { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; }
.review-progress article strong { color: var(--color-text); font-size: 11px; }
.review-progress time { color: var(--color-muted); font: 9.5px "Cascadia Code", Consolas, monospace; }
.review-progress code { display: inline-block; margin-top: 5px; color: var(--color-primary); font-size: 9.5px; }
.review-progress article p { margin: 5px 0 0; color: var(--color-muted); font-size: 9.5px; line-height: 1.5; overflow-wrap: anywhere; }

.review-empty { padding: 70px 0; border-top: 1px solid var(--color-border); }

@media (max-width: 960px) {
  .review-runbar { grid-template-columns: 1fr; }
  .review-layout { grid-template-columns: 1fr; }
}

@media (max-width: 640px) {
  .review-runbar dl { grid-template-columns: repeat(2, 1fr); }
  .review-runbar dl > div:nth-child(even) { border-right: 0; }
}
</style>
