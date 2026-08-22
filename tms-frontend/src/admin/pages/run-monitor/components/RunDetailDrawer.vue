<template>
  <ElDrawer
    :model-value="open"
    direction="rtl"
    size="min(860px, 92vw)"
    append-to-body
    destroy-on-close
    class="run-detail-drawer"
    @update:model-value="emit('update:open', $event)"
  >
    <template #header>
      <div class="run-detail-header">
        <span class="run-detail-header__icon"><ElIcon><Operation /></ElIcon></span>
        <div>
          <small>{{ t('runMonitor.drawerTitle') }}</small>
          <strong>{{ detail?.run.runId || run?.runId || '-' }}</strong>
        </div>
        <ElTag v-if="activeRun" :type="statusTagType(activeRun)" effect="light">
          {{ statusLabel(activeRun) }}
        </ElTag>
      </div>
    </template>

    <div v-loading="loading" class="run-detail-body">
      <ElAlert v-if="errorMessage" :title="errorMessage" type="error" :closable="false" show-icon />
      <ElTabs v-if="activeRun" v-model="activeTab" class="run-detail-tabs">
        <ElTabPane :label="t('runMonitor.overview')" name="overview">
          <ElDescriptions :column="2" border direction="vertical" class="run-detail-overview">
            <ElDescriptionsItem :label="t('runMonitor.resultType')">
              <ElTag :type="statusTagType(activeRun)" effect="light">{{ statusLabel(activeRun) }}</ElTag>
            </ElDescriptionsItem>
            <ElDescriptionsItem :label="t('runMonitor.analysisHandling')">
              {{ analysisHandlingLabel }}
            </ElDescriptionsItem>
            <ElDescriptionsItem v-if="completionSummary" :label="t('runMonitor.completionSummary')" :span="2">
              {{ completionSummary }}
            </ElDescriptionsItem>
            <ElDescriptionsItem :label="t('runMonitor.sourceSystem')">
              {{ activeRun.sourceSystem || '-' }}
            </ElDescriptionsItem>
            <ElDescriptionsItem :label="t('runMonitor.environment')">
              {{ activeRun.environment || '-' }}
            </ElDescriptionsItem>
            <ElDescriptionsItem :label="t('runMonitor.module')">
              {{ activeRun.moduleId || '-' }}
            </ElDescriptionsItem>
            <ElDescriptionsItem :label="t('runMonitor.owner')">
              {{ activeRun.ownerName || activeRun.ownerUserId || '-' }}
            </ElDescriptionsItem>
            <ElDescriptionsItem :label="t('runMonitor.instance')">
              {{ activeRun.instanceId || '-' }}
            </ElDescriptionsItem>
            <ElDescriptionsItem :label="t('runMonitor.attemptId')">
              {{ activeRun.attemptId || '-' }}
            </ElDescriptionsItem>
            <ElDescriptionsItem :label="t('runMonitor.startedAt')">
              {{ formatDate(activeRun.startedAt) }}
            </ElDescriptionsItem>
            <ElDescriptionsItem :label="t('runMonitor.finishedAt')">
              {{ formatDate(activeRun.finishedAt) }}
            </ElDescriptionsItem>
            <ElDescriptionsItem :label="t('runMonitor.currentStep')">
              {{ activeRun.currentStepName || activeRun.currentStepId || '-' }}
            </ElDescriptionsItem>
            <ElDescriptionsItem :label="t('runMonitor.progress')">
              {{ formatProgress(activeRun.progressPercent) }}
            </ElDescriptionsItem>
            <ElDescriptionsItem :label="t('runMonitor.runMessage')" :span="2">
              <span class="run-detail-message">{{ activeRun.message || '-' }}</span>
            </ElDescriptionsItem>
          </ElDescriptions>
        </ElTabPane>

        <ElTabPane :label="t('runMonitor.stepChain')" name="steps">
          <ElTimeline v-if="steps.length" class="run-step-chain">
            <ElTimelineItem
              v-for="(step, index) in steps"
              :key="`${step.stepId || step.name}-${index}`"
              :timestamp="formatStepTime(step.startedAt, step.finishedAt)"
              placement="top"
              :type="stepTimelineType(step.status)"
              :hollow="step.status === 'running'"
            >
              <article class="run-step-card">
                <div>
                  <strong>{{ step.name || step.stepId || '-' }}</strong>
                  <ElTag size="small" :type="stepTagType(step.status)" effect="plain">
                    {{ stepStatusLabel(step.status) }}
                  </ElTag>
                </div>
                <p v-if="step.message">{{ step.message }}</p>
              </article>
            </ElTimelineItem>
          </ElTimeline>
          <ElEmpty v-else :description="t('runMonitor.noSteps')" :image-size="64" />
        </ElTabPane>

        <ElTabPane :label="t('runMonitor.localEvidence')" name="evidence">
          <div v-if="detail?.diagnostics.length" class="run-evidence-list">
            <article v-for="bundle in detail.diagnostics" :key="bundle.bundleId" class="run-evidence-card">
              <header>
                <div>
                  <strong>{{ bundle.source.instanceId || activeRun.instanceId || '-' }}</strong>
                  <small>{{ t('runMonitor.capturedAt') }} {{ formatDate(bundle.capturedAt) }}</small>
                </div>
                <div class="run-evidence-card__tags">
                  <ElTag v-if="bundle.truncated" size="small" type="warning" effect="plain">
                    {{ t('runMonitor.evidenceTruncated') }}
                  </ElTag>
                  <ElTag size="small" effect="plain">{{ bundle.trigger }}</ElTag>
                </div>
              </header>

              <section v-if="bundle.logs.length">
                <h3>{{ t('runMonitor.logLines') }}</h3>
                <ul class="run-evidence-logs">
                  <li v-for="(log, index) in bundle.logs" :key="`${log.occurredAt}-${index}`">
                    <time>{{ formatClock(log.occurredAt) }}</time>
                    <ElTag size="small" effect="plain" :type="logTagType(log.level)">{{ log.level }}</ElTag>
                    <span>{{ log.message }}</span>
                  </li>
                </ul>
              </section>

              <section v-if="safeErrorLines(bundle.error).length">
                <h3>{{ t('runMonitor.errorEvidence') }}</h3>
                <dl class="run-evidence-error">
                  <div v-for="item in safeErrorLines(bundle.error)" :key="item.label">
                    <dt>{{ item.label }}</dt>
                    <dd>{{ item.value }}</dd>
                  </div>
                </dl>
              </section>
            </article>
          </div>
          <ElEmpty v-else :description="t('runMonitor.noEvidence')" :image-size="64" />
        </ElTabPane>

        <ElTabPane :label="t('runMonitor.resultFiles')" name="artifacts">
          <div v-if="artifacts.length" class="run-artifact-list">
            <article v-for="artifact in artifacts" :key="artifact.fileId || `${artifact.role}:${artifact.name}`">
              <span class="run-artifact-list__icon"><ElIcon><Document /></ElIcon></span>
              <div>
                <strong>{{ artifact.name }}</strong>
                <small>{{ artifact.role || 'result' }} · {{ formatSize(artifact.size) }}</small>
              </div>
              <code v-if="artifact.sha256">{{ artifact.sha256.slice(0, 12) }}</code>
            </article>
          </div>
          <ElEmpty v-else :description="t('runMonitor.noArtifacts')" :image-size="64" />
          <div class="run-artifact-footer">
            <ElButton type="primary" plain @click="openDownloadCenter">
              <ElIcon><Download /></ElIcon>{{ t('runMonitor.openDownloadCenter') }}
            </ElButton>
          </div>
        </ElTabPane>

        <ElTabPane v-if="canUseAi || hasAiHistory" :label="t('runMonitor.agentAnalysis')" name="agent">
          <div v-if="canUseAi" class="run-agent-toolbar">
            <ElButton
              :loading="analysisRetrying"
              :disabled="!canRetryAnalysis"
              @click="emit('retry-analysis')"
            >
              <ElIcon v-if="!analysisRetrying"><Refresh /></ElIcon>
              {{ analysisRetrying ? t('runMonitor.retrying') : t('runMonitor.retryAnalysis') }}
            </ElButton>
          </div>
          <RunAiPanel
            v-if="canUseAi"
            :analyses="detail?.analyses || []"
            :traces="detail?.agentTraces || []"
            :sending="assistantSending"
            :error-message="assistantError"
            @ask="emit('ask', $event)"
          />
          <ElAlert
            v-else
            :title="t('runMonitor.aiAnalysisSkipped')"
            type="info"
            :closable="false"
            show-icon
          />
        </ElTabPane>

        <ElTabPane :label="t('runMonitor.sourceInvestigation')" name="source">
          <SourceInvestigationPanel
            :jobs="sourceInvestigations.jobs.value"
            :selected-job-id="sourceInvestigations.selectedJobId.value"
            :job="sourceInvestigations.selectedJob.value"
            :events="sourceInvestigations.detail.value?.events || []"
            :loading="sourceInvestigations.loading.value"
            :action-loading="sourceInvestigations.actionLoading.value"
            :error-message="sourceInvestigations.error.value"
            :can-cancel="sourceInvestigations.canCancel.value"
            :can-retry="sourceInvestigations.canRetry.value"
            :can-project="sourceInvestigations.canProject.value"
            @select="sourceInvestigations.select"
            @refresh="sourceInvestigations.load"
            @cancel="sourceInvestigations.cancel"
            @retry="sourceInvestigations.retry"
            @project="sourceInvestigations.project"
          />
        </ElTabPane>
      </ElTabs>
    </div>
  </ElDrawer>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import {
  ElButton,
  ElAlert,
  ElDescriptions,
  ElDescriptionsItem,
  ElDrawer,
  ElEmpty,
  ElIcon,
  ElTabPane,
  ElTabs,
  ElTag,
  ElTimeline,
  ElTimelineItem,
} from 'element-plus'
import { Document, Download, Operation, Refresh } from '@element-plus/icons-vue'

import {
  canAnalyzeRun,
  collectRunArtifacts,
  collectStepChain,
  runResultLabelKey,
  runResultTone,
} from '../runMonitorModel'
import { useSourceInvestigations } from '../composables/useSourceInvestigations'
import type {
  RunObserverDetailResponse,
  RunObserverRun,
  RunObserverStatus,
} from '../runMonitorTypes'
import RunAiPanel from './RunAiPanel.vue'
import SourceInvestigationPanel from './SourceInvestigationPanel.vue'

const props = withDefaults(defineProps<{
  open: boolean
  run: RunObserverRun | null
  detail: RunObserverDetailResponse | null
  loading?: boolean
  analysisRetrying?: boolean
  assistantSending?: boolean
  assistantError?: string
  errorMessage?: string
}>(), {
  loading: false,
  analysisRetrying: false,
  assistantSending: false,
  assistantError: '',
  errorMessage: '',
})

const emit = defineEmits<{
  'update:open': [open: boolean]
  'retry-analysis': []
  ask: [question: string]
}>()

const { t, locale } = useI18n()
const router = useRouter()
const activeTab = ref('overview')
const activeRun = computed(() => props.detail?.run || props.run)
const steps = computed(() => collectStepChain(props.detail))
const artifacts = computed(() => collectRunArtifacts(props.detail))
const canUseAi = computed(() => Boolean(activeRun.value && canAnalyzeRun(activeRun.value)))
const canRetryAnalysis = computed(() => canUseAi.value)
const hasAiHistory = computed(() => Boolean(
  props.detail?.analyses.length || props.detail?.agentTraces.length,
))
const analysisHandlingLabel = computed(() => {
  if (activeRun.value?.analysisPolicy === 'automatic') return t('runMonitor.analysisAutomatic')
  if (activeRun.value?.analysisPolicy === 'manual') return t('runMonitor.analysisOnDemand')
  return t('runMonitor.analysisNotNeeded')
})
const completionSummary = computed(() => {
  const current = activeRun.value
  if (!current) return ''
  const parts: string[] = []
  if (current.completedCount !== null) {
    parts.push(t('runMonitor.completedItems', { count: current.completedCount }))
  }
  if (current.missingCount !== null) {
    parts.push(t('runMonitor.missingItems', { count: current.missingCount }))
  }
  if (parts.length === 0 && current.totalCount !== null) {
    parts.push(t('runMonitor.totalItems', { count: current.totalCount }))
  }
  return parts.join(' · ')
})
const drawerOpen = computed(() => props.open)
const sourceSubject = computed(() => activeRun.value ? {
  kind: 'run' as const,
  sourceSystem: activeRun.value.sourceSystem,
  environment: activeRun.value.environment,
  module: activeRun.value.moduleId,
  runId: activeRun.value.runId,
  canonicalRunKey: activeRun.value.canonicalRunKey,
} : null)
const sourceInvestigations = useSourceInvestigations(drawerOpen, sourceSubject)

watch(() => props.open, (open) => {
  if (open) activeTab.value = 'overview'
})

function openDownloadCenter(): void {
  const runId = activeRun.value?.runId
  void router.push({
    name: 'admin-download-center',
    query: { view: 'activities', ...(runId ? { keyword: runId } : {}) },
  })
  emit('update:open', false)
}

function statusLabel(run: RunObserverRun): string {
  return t(runResultLabelKey(run))
}

function statusTagType(run: RunObserverRun): 'success' | 'warning' | 'danger' | 'info' | 'primary' {
  return runResultTone(run)
}

function stepTimelineType(status: string): 'primary' | 'success' | 'warning' | 'danger' | 'info' {
  if (status === 'success') return 'success'
  if (status === 'failed') return 'danger'
  if (status === 'partial') return 'warning'
  if (status === 'running') return 'primary'
  return 'info'
}

function stepTagType(status: string): 'success' | 'warning' | 'danger' | 'info' | 'primary' {
  return stepTimelineType(status)
}

function stepStatusLabel(status: string): string {
  if (['running', 'success', 'partial', 'failed', 'interrupted', 'canceled'].includes(status)) {
    return t(`runMonitor.${status}`)
  }
  return status || t('runMonitor.unknown')
}

function logTagType(level: string): 'danger' | 'warning' | 'info' {
  const normalized = level.toLowerCase()
  if (normalized === 'error' || normalized === 'fatal') return 'danger'
  if (normalized === 'warning' || normalized === 'warn') return 'warning'
  return 'info'
}

function formatDate(value: string): string {
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return '-'
  return new Intl.DateTimeFormat(locale.value === 'en' ? 'en-GB' : 'zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(timestamp)
}

function formatClock(value: string): string {
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return '--:--:--'
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(timestamp)
}

function formatStepTime(startedAt: string, finishedAt: string): string {
  const start = formatDate(startedAt)
  const finish = formatDate(finishedAt)
  if (start === '-') return finish
  if (finish === '-' || finish === start) return start
  return `${start} – ${finish}`
}

function formatProgress(value: number | null): string {
  return value === null ? '-' : `${Math.round(value)}%`
}

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  return `${(bytes / (1024 ** index)).toFixed(index === 0 ? 0 : 1)} ${units[index]}`
}

function safeErrorLines(error: Record<string, unknown>): Array<{ label: string; value: string }> {
  return ['errorType', 'errorCode', 'stepId', 'message', 'error']
    .map((key) => ({ label: key, value: typeof error[key] === 'string' ? error[key] as string : '' }))
    .filter((item) => item.value)
}
</script>

<style scoped>
.run-detail-header {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  width: 100%;
}

.run-detail-header__icon {
  width: 38px;
  height: 38px;
  display: grid;
  flex: 0 0 38px;
  place-items: center;
  border: 1px solid #c8e7e4;
  border-radius: 10px;
  background: #e9f7f5;
  color: #087f79;
  font-size: 19px;
}

.run-detail-header > div {
  min-width: 0;
  flex: 1;
}

.run-detail-header small,
.run-detail-header strong {
  display: block;
}

.run-detail-header small {
  color: #7a899d;
  font-size: 10px;
  font-weight: 700;
}

.run-detail-header strong {
  overflow: hidden;
  margin-top: 3px;
  color: #26364d;
  font-size: 15px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.run-detail-body {
  min-height: 360px;
}

.run-detail-tabs :deep(.el-tabs__header) {
  margin-bottom: 14px;
}

.run-detail-tabs :deep(.el-tabs__item) {
  height: 38px;
  font-size: 12px;
}

.run-detail-overview :deep(.el-descriptions__label) {
  color: #7b899c;
  font-size: 11px;
}

.run-detail-overview :deep(.el-descriptions__content) {
  color: #324159;
  font-size: 12px;
}

.run-detail-message {
  white-space: pre-wrap;
  word-break: break-word;
}

.run-step-chain {
  padding: 6px 8px 0;
}

.run-step-card {
  padding: 10px 12px;
  border: 1px solid #e2e8ef;
  border-radius: 8px;
  background: #fff;
}

.run-step-card > div {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.run-step-card strong {
  color: #34435a;
  font-size: 12px;
}

.run-step-card p {
  margin: 7px 0 0;
  color: #6f7e92;
  font-size: 11px;
  line-height: 1.55;
  white-space: pre-wrap;
}

.run-evidence-list {
  display: grid;
  gap: 10px;
}

.run-evidence-card {
  padding: 13px 14px;
  border: 1px solid #e2e8ef;
  border-radius: 9px;
  background: #fff;
}

.run-evidence-card > header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.run-evidence-card > header strong,
.run-evidence-card > header small {
  display: block;
}

.run-evidence-card__tags {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 6px;
}

.run-evidence-card > header strong {
  color: #34435a;
  font-size: 12px;
}

.run-evidence-card > header small {
  margin-top: 3px;
  color: #8390a2;
  font-size: 10px;
}

.run-evidence-card section {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid #edf1f5;
}

.run-evidence-card h3 {
  margin: 0 0 8px;
  color: #65758a;
  font-size: 11px;
}

.run-evidence-logs {
  max-height: 260px;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  list-style: none;
  border: 1px solid #e5eaf0;
  border-radius: 7px;
  background: #f8fafb;
}

.run-evidence-logs li {
  display: grid;
  grid-template-columns: 72px 58px minmax(0, 1fr);
  align-items: start;
  gap: 7px;
  padding: 7px 9px;
  color: #536278;
  font-family: "Cascadia Code", Consolas, monospace;
  font-size: 10px;
  line-height: 1.5;
  content-visibility: auto;
  contain-intrinsic-size: 32px;
}

.run-evidence-logs li + li {
  border-top: 1px solid #e8edf2;
}

.run-evidence-logs time {
  color: #8592a3;
}

.run-evidence-error {
  display: grid;
  gap: 6px;
  margin: 0;
}

.run-evidence-error > div {
  display: grid;
  grid-template-columns: 90px minmax(0, 1fr);
  gap: 10px;
  padding: 7px 9px;
  border-radius: 6px;
  background: #fff5f5;
}

.run-evidence-error dt {
  color: #a45a5e;
  font-size: 10px;
  font-weight: 700;
}

.run-evidence-error dd {
  margin: 0;
  color: #7f3e44;
  font-size: 11px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
}

.run-artifact-list {
  display: grid;
  gap: 8px;
}

.run-artifact-list article {
  display: grid;
  grid-template-columns: 38px minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid #e2e8ef;
  border-radius: 8px;
  background: #fff;
}

.run-artifact-list__icon {
  width: 36px;
  height: 36px;
  display: grid;
  place-items: center;
  border-radius: 8px;
  background: #eef7f6;
  color: #087f79;
}

.run-artifact-list strong,
.run-artifact-list small {
  display: block;
}

.run-artifact-list strong {
  overflow: hidden;
  color: #34435a;
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.run-artifact-list small {
  margin-top: 3px;
  color: #8390a2;
  font-size: 10px;
}

.run-artifact-list code {
  color: #7b899b;
  font-size: 10px;
}

.run-artifact-footer,
.run-agent-toolbar {
  display: flex;
  justify-content: flex-end;
  margin-top: 12px;
}

.run-agent-toolbar {
  margin-top: 0;
  margin-bottom: 10px;
}

:global(.run-detail-drawer .el-drawer__header) {
  margin-bottom: 0;
  padding: 16px 18px 13px;
  border-bottom: 1px solid #e6ebf0;
}

:global(.run-detail-drawer .el-drawer__body) {
  padding: 14px 18px 18px;
  background: #f7f9fb;
}

:global(html.dark .run-detail-drawer .el-drawer__header) {
  border-color: #323a45;
  background: #171c23;
}

:global(html.dark .run-detail-drawer .el-drawer__body) {
  background: #101419;
}

:global(html.dark) .run-detail-header__icon,
:global(html.dark) .run-artifact-list__icon {
  border-color: #28534f;
  background: #173533;
  color: #69d3cc;
}

:global(html.dark) .run-detail-header strong,
:global(html.dark) .run-step-card strong,
:global(html.dark) .run-evidence-card > header strong,
:global(html.dark) .run-artifact-list strong {
  color: #dce5ef;
}

:global(html.dark) .run-step-card,
:global(html.dark) .run-evidence-card,
:global(html.dark) .run-artifact-list article {
  border-color: #343d49;
  background: #171c23;
}

:global(html.dark) .run-evidence-logs {
  border-color: #343d49;
  background: #11161c;
}

:global(html.dark) .run-evidence-logs li + li,
:global(html.dark) .run-evidence-card section {
  border-color: #303842;
}

@media (max-width: 640px) {
  .run-evidence-logs li { grid-template-columns: 62px minmax(0, 1fr); }
  .run-evidence-logs li > span { grid-column: 1 / -1; }
  .run-artifact-list article { grid-template-columns: 38px minmax(0, 1fr); }
  .run-artifact-list code { grid-column: 2; }
}
</style>
