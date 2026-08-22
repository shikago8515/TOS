<template>
  <section class="incident-analysis-workspace">
    <nav class="analysis-subnav" :aria-label="t('runMonitor.agentAnalysis')" role="tablist">
      <button
        type="button"
        role="tab"
        :aria-selected="activeView === 'source'"
        :class="{ 'is-active': activeView === 'source' }"
        @click="activeView = 'source'"
      >
        <ElIcon><DocumentChecked /></ElIcon>
        <span>{{ t('runMonitor.localReviewResult') }}</span>
        <b v-if="jobs.length">{{ jobs.length }}</b>
      </button>
      <button
        type="button"
        role="tab"
        :aria-selected="activeView === 'process'"
        :class="{ 'is-active': activeView === 'process' }"
        @click="activeView = 'process'"
      >
        <ElIcon><Connection /></ElIcon>
        <span>{{ t('runMonitor.aiAnalysisProcess') }}</span>
        <b v-if="analysisEventCount">{{ analysisEventCount }}</b>
      </button>
    </nav>

    <IncidentCodeReviewPanel
      v-show="activeView === 'source'"
      role="tabpanel"
      :jobs="jobs"
      :selected-job-id="selectedJobId"
      :job="job"
      :events="sourceEvents"
      :loading="sourceLoading"
      :action-loading="sourceActionLoading"
      :error-message="sourceErrorMessage"
      :can-cancel="canCancelSource"
      :can-retry="canRetrySource"
      :can-project="canProjectSource"
      @select="emit('select-source', $event)"
      @refresh="emit('refresh-source')"
      @cancel="emit('cancel-source')"
      @retry="emit('retry-source')"
      @project="emit('project-source')"
    />
    <IncidentAiProcessPanel
      v-show="activeView === 'process'"
      role="tabpanel"
      :occurrences="occurrences"
      :analyses="analyses"
      :traces="traces"
      :reanalyzing="reanalyzing"
      :can-analyze="canAnalyze"
      @reanalyze="emit('reanalyze')"
    />
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElIcon } from 'element-plus'
import { Connection, DocumentChecked } from '@element-plus/icons-vue'

import type {
  AgentTrace,
  RunObserverAnalysis,
  RunObserverIncidentOccurrence,
} from '../runMonitorTypes'
import type { SourceInvestigationEvent, SourceInvestigationJob } from '../sourceInvestigationTypes'
import IncidentAiProcessPanel from './IncidentAiProcessPanel.vue'
import IncidentCodeReviewPanel from './IncidentCodeReviewPanel.vue'

const props = withDefaults(defineProps<{
  occurrences: RunObserverIncidentOccurrence[]
  analyses: RunObserverAnalysis[]
  traces: AgentTrace[]
  jobs: SourceInvestigationJob[]
  selectedJobId: string
  job: SourceInvestigationJob | null
  sourceEvents: SourceInvestigationEvent[]
  sourceLoading?: boolean
  sourceActionLoading?: boolean
  sourceErrorMessage?: string
  canCancelSource?: boolean
  canRetrySource?: boolean
  canProjectSource?: boolean
  reanalyzing?: boolean
  canAnalyze?: boolean
}>(), {
  sourceLoading: false,
  sourceActionLoading: false,
  sourceErrorMessage: '',
  canCancelSource: false,
  canRetrySource: false,
  canProjectSource: false,
  reanalyzing: false,
  canAnalyze: true,
})

const emit = defineEmits<{
  'select-source': [jobId: string]
  'refresh-source': []
  'cancel-source': []
  'retry-source': []
  'project-source': []
  reanalyze: []
}>()

const { t } = useI18n()
const activeView = ref<'source' | 'process'>('process')
const analysisEventCount = computed(() => {
  const automatic = props.traces.filter((trace) => ['analysis', 'incident-analysis'].includes(trace.mode))
  return automatic[0]?.events.length || (props.analyses.length ? 1 : 0)
})
</script>

<style scoped>
.incident-analysis-workspace { display: grid; min-width: 0; gap: var(--space-4); }
.analysis-subnav {
  display: inline-grid;
  grid-template-columns: repeat(2, minmax(180px, 1fr));
  justify-self: start;
  padding: 3px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface-muted);
}
.analysis-subnav button {
  display: inline-flex;
  min-height: 36px;
  align-items: center;
  justify-content: center;
  gap: 7px;
  padding: 0 14px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--color-muted);
  cursor: pointer;
  font-size: 12px;
  font-weight: 680;
}
.analysis-subnav button:hover { color: var(--color-primary); }
.analysis-subnav button.is-active {
  background: linear-gradient(135deg, var(--color-primary) 0%, var(--color-primary-strong) 100%);
  color: #fff;
  box-shadow: var(--shadow-sm);
}
.analysis-subnav button.is-active b { background: rgba(255, 255, 255, 0.24); color: #fff; }
.analysis-subnav b {
  min-width: 17px;
  padding: 0 5px;
  border-radius: 999px;
  background: color-mix(in srgb, currentColor 10%, transparent);
  font-size: 10px;
  line-height: 17px;
  text-align: center;
}
@media (max-width: 640px) {
  .analysis-subnav { width: 100%; grid-template-columns: 1fr 1fr; }
  .analysis-subnav button { padding: 0 8px; }
}
</style>
