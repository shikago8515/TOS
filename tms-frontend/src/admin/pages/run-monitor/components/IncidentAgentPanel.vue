<template>
  <section class="incident-agent-panel">
    <RunMonitorDetailHeading
      :title="t('runMonitor.assistantTitle')"
      :description="t('runMonitor.incidentAnalysisDescription')"
      tone="primary"
    >
      <template #icon><ChatDotRound /></template>
      <template #actions>
        <ElButton type="primary" plain :loading="reanalyzing" @click="emit('reanalyze')">
          <ElIcon v-if="!reanalyzing"><Refresh /></ElIcon>
          {{ reanalyzing ? t('runMonitor.retrying') : t('runMonitor.retryAnalysis') }}
        </ElButton>
      </template>
    </RunMonitorDetailHeading>
    <RunAiPanel
      :analyses="analyses"
      :traces="traces"
      :sending="sending"
      :error-message="errorMessage"
      @ask="emit('ask', $event)"
    />
  </section>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { ElButton, ElIcon } from 'element-plus'
import { ChatDotRound, Refresh } from '@element-plus/icons-vue'

import type { AgentTrace, RunObserverAnalysis } from '../runMonitorTypes'
import RunAiPanel from './RunAiPanel.vue'
import RunMonitorDetailHeading from './RunMonitorDetailHeading.vue'

withDefaults(defineProps<{
  analyses: RunObserverAnalysis[]
  traces: AgentTrace[]
  reanalyzing?: boolean
  sending?: boolean
  errorMessage?: string
}>(), {
  reanalyzing: false,
  sending: false,
  errorMessage: '',
})

const emit = defineEmits<{
  reanalyze: []
  ask: [question: string]
}>()

const { t } = useI18n()
</script>

<style scoped>
.incident-agent-panel { display: grid; gap: 14px; min-width: 0; }
</style>
