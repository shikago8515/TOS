<template>
  <ElDrawer
    :model-value="open"
    direction="rtl"
    size="min(940px, 96vw)"
    append-to-body
    destroy-on-close
    class="incident-detail-drawer"
    @update:model-value="emit('update:open', $event)"
  >
    <template #header>
      <IncidentDetailHeader :incident="activeIncident" />
    </template>

    <div ref="bodyRef" v-loading="loading" class="incident-detail-body">
      <ElAlert v-if="errorMessage" :title="displayErrorMessage" type="error" :closable="false" show-icon />
      <ElTabs v-if="activeIncident" v-model="activeTab" class="incident-detail-tabs">
        <ElTabPane name="overview">
          <template #label>
            <span class="incident-tab-label">
              <span>{{ t('runMonitor.overview') }}</span>
            </span>
          </template>
          <IncidentOverviewPanel :incident="activeIncident" />
        </ElTabPane>

        <ElTabPane name="occurrences" lazy>
          <template #label>
            <span class="incident-tab-label">
              <span>{{ t('runMonitor.occurrences') }}</span>
              <b>{{ detail?.occurrences.length || activeIncident.count }}</b>
            </span>
          </template>
          <IncidentOccurrencesPanel :incident="activeIncident" :occurrences="detail?.occurrences || []" />
        </ElTabPane>

        <ElTabPane name="analysis" lazy>
          <template #label>
            <span class="incident-tab-label">
              <span>{{ t('runMonitor.agentAnalysis') }}</span>
              <b v-if="analysisCount || sourceInvestigations.jobs.value.length">
                {{ analysisCount + sourceInvestigations.jobs.value.length }}
              </b>
            </span>
          </template>
          <IncidentAnalysisWorkspace
            :analyses="detail?.analyses || incidentAnalyses"
            :traces="detail?.agentTraces || []"
            :occurrences="detail?.occurrences || []"
            :jobs="sourceInvestigations.jobs.value"
            :selected-job-id="sourceInvestigations.selectedJobId.value"
            :job="sourceInvestigations.selectedJob.value"
            :source-events="sourceInvestigations.detail.value?.events || []"
            :source-loading="sourceInvestigations.loading.value"
            :source-action-loading="sourceInvestigations.actionLoading.value"
            :source-error-message="sourceInvestigations.error.value"
            :can-cancel-source="sourceInvestigations.canCancel.value"
            :can-retry-source="sourceInvestigations.canRetry.value"
            :can-project-source="sourceInvestigations.canProject.value"
            :reanalyzing="reanalyzing"
            :can-analyze="canUseAi"
            @select-source="sourceInvestigations.select"
            @refresh-source="sourceInvestigations.load"
            @cancel-source="sourceInvestigations.cancel"
            @retry-source="sourceInvestigations.retry"
            @project-source="sourceInvestigations.project"
            @reanalyze="emit('reanalyze')"
          />
        </ElTabPane>
      </ElTabs>
    </div>
  </ElDrawer>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElAlert, ElDrawer, ElTabPane, ElTabs } from 'element-plus'

import { buildIncidentPresentation, businessFriendlyText } from '../incidentPresentation'
import type { RunObserverIncident, RunObserverIncidentDetailResponse } from '../runMonitorTypes'
import { useSourceInvestigations } from '../composables/useSourceInvestigations'
import IncidentAnalysisWorkspace from './IncidentAnalysisWorkspace.vue'
import IncidentDetailHeader from './IncidentDetailHeader.vue'
import IncidentOccurrencesPanel from './IncidentOccurrencesPanel.vue'
import IncidentOverviewPanel from './IncidentOverviewPanel.vue'

const props = withDefaults(defineProps<{
  open: boolean
  incident: RunObserverIncident | null
  detail: RunObserverIncidentDetailResponse | null
  loading?: boolean
  reanalyzing?: boolean
  errorMessage?: string
}>(), {
  loading: false,
  reanalyzing: false,
  errorMessage: '',
})

const emit = defineEmits<{
  'update:open': [open: boolean]
  reanalyze: []
}>()

const { t } = useI18n()
const activeTab = ref('overview')
const bodyRef = ref<HTMLElement | null>(null)
const activeIncident = computed(() => props.detail?.incident || props.incident)
const displayErrorMessage = computed(() => {
  const fallback = activeIncident.value
    ? buildIncidentPresentation(activeIncident.value, (key, params) => t(key, params || {})).description
    : t('runMonitor.incidentDetailFailed')
  return businessFriendlyText(props.errorMessage, fallback, 'zh-CN')
})
const incidentAnalyses = computed(() => (
  activeIncident.value?.latestAnalysis ? [activeIncident.value.latestAnalysis] : []
))
const analysisCount = computed(() => props.detail?.analyses.length || incidentAnalyses.value.length)
const canUseAi = computed(() => Boolean(
  activeIncident.value && activeIncident.value.analysisPolicy !== 'skip',
))
const drawerOpen = computed(() => props.open)
const sourceSubject = computed(() => activeIncident.value ? {
  kind: 'incident' as const,
  sourceSystem: activeIncident.value.sourceSystem,
  environment: activeIncident.value.environment,
  module: activeIncident.value.component,
  incidentId: activeIncident.value.incidentId,
  fingerprint: activeIncident.value.fingerprint,
} : null)
const sourceInvestigations = useSourceInvestigations(drawerOpen, sourceSubject)

watch(() => props.open, (open) => {
  if (open) activeTab.value = 'overview'
})

watch(activeTab, async () => {
  await nextTick()
  const scrollContainer = bodyRef.value?.closest('.el-drawer__body')
  if (scrollContainer instanceof HTMLElement) scrollContainer.scrollTo({ top: 0, behavior: 'auto' })
})
</script>

<style scoped>
/* drawer 通过 append-to-body 脱离 .admin-shell，需在根上重新声明语义 token */
:global(.incident-detail-drawer) {
  --color-primary: #0f766e;
  --color-primary-strong: #0d9488;
  --color-primary-soft: #f0fdfa;
  --color-surface: #ffffff;
  --color-surface-muted: #f1f5f9;
  --color-text: #1e293b;
  --color-muted: #64748b;
  --color-border: #e2e8f0;
  --color-danger: #dc2626;
  --color-danger-soft: #fef2f2;
  --color-warning: #b45309;
  --color-warning-soft: #fffbeb;
  --color-success: #16a34a;
  --color-success-soft: #f0fdf4;
  --space-1: 4px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --space-5: 20px;
  --space-6: 24px;
  --space-8: 32px;
  --radius-sm: 8px;
  --radius-md: 10px;
  --radius-lg: 12px;
  --shadow-sm: 0 1px 2px rgba(15, 23, 42, 0.06);
  --shadow-md: 0 4px 12px rgba(15, 23, 42, 0.08);
}

:global(html.dark .incident-detail-drawer) {
  --color-primary: #5eead4;
  --color-primary-strong: #2dd4bf;
  --color-primary-soft: rgba(15, 118, 110, 0.24);
  --color-surface: #171c23;
  --color-surface-muted: #14191f;
  --color-text: #dce5ef;
  --color-muted: #9aa8b8;
  --color-border: #303842;
  --color-danger: #f87171;
  --color-danger-soft: rgba(239, 68, 68, 0.14);
  --color-warning: #fbbf24;
  --color-warning-soft: rgba(245, 158, 11, 0.14);
  --color-success: #4ade80;
  --color-success-soft: rgba(34, 197, 94, 0.14);
  --shadow-sm: none;
  --shadow-md: none;
}

.incident-detail-body { min-height: 420px; }
.incident-detail-body > :deep(.el-alert) { margin-top: var(--space-3); }
.incident-detail-body :deep(.el-tabs__content) { overflow: visible; }
.incident-detail-tabs { min-width: 0; }

.incident-tab-label {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  white-space: nowrap;
}

.incident-tab-label b {
  min-width: 18px;
  padding: 1px 5px;
  border-radius: 999px;
  background: var(--color-surface-muted);
  color: var(--color-muted);
  font-size: 10px;
  font-weight: 750;
  line-height: 16px;
  text-align: center;
}

.incident-detail-tabs :deep(.el-tabs__header) {
  position: sticky;
  top: 0;
  z-index: 4;
  margin: 0 -24px var(--space-4);
  padding: 0 24px;
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface);
  backdrop-filter: blur(12px);
}

.incident-detail-tabs :deep(.el-tabs__nav-wrap::after) { display: none; }
.incident-detail-tabs :deep(.el-tabs__active-bar) { height: 2px; background: var(--color-primary); }
.incident-detail-tabs :deep(.el-tabs__nav) {
  gap: 3px;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
}

.incident-detail-tabs :deep(.el-tabs__item) {
  height: 46px;
  padding: 0 15px !important;
  border-radius: 0;
  color: var(--color-muted);
  font-size: 12.5px;
  font-weight: 650;
  transition: color .18s ease;
}

.incident-detail-tabs :deep(.el-tabs__item:hover) { color: var(--color-primary); }
.incident-detail-tabs :deep(.el-tabs__item.is-active) {
  background: transparent;
  color: var(--color-primary);
  box-shadow: none;
}

.incident-detail-tabs :deep(.el-tabs__item.is-active) .incident-tab-label b {
  background: var(--color-primary-soft);
  color: var(--color-primary);
}

:global(.incident-detail-drawer .el-drawer__header) {
  margin-bottom: 0;
  align-items: center;
  gap: 12px;
  padding: 13px 18px 12px;
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface);
}

:global(.incident-detail-drawer .el-drawer__title) { min-width: 0; margin: 0; }

:global(.incident-detail-drawer .el-drawer__body) {
  padding: 0 24px 24px;
  background: var(--color-surface);
}

:global(.incident-detail-drawer .el-drawer__close-btn) {
  width: 34px;
  height: 34px;
  border-radius: 9px;
  color: var(--color-muted);
}

:global(.incident-detail-drawer .el-drawer__close-btn:hover) { background: var(--color-surface-muted); color: var(--color-text); }

@media (max-width: 680px) {
  .incident-detail-tabs :deep(.el-tabs__header) { margin-right: -14px; margin-left: -14px; padding-right: 14px; padding-left: 14px; }
  .incident-detail-tabs :deep(.el-tabs__item) { padding: 0 10px !important; }
  :global(.incident-detail-drawer .el-drawer__header) { align-items: flex-start; padding: 12px 14px; }
  :global(.incident-detail-drawer .el-drawer__body) { padding-right: 14px; padding-left: 14px; }
}
</style>
