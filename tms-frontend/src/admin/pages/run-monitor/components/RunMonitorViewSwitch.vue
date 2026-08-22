<template>
  <section class="run-monitor-workspace">
    <header>
      <button type="button" :aria-pressed="activeView === 'runs'" :class="{ 'is-active': activeView === 'runs' }" @click="activeView = 'runs'">
        <ElIcon><VideoPlay /></ElIcon>{{ t('runMonitor.runView') }}<span>{{ runTotal }}</span>
      </button>
      <button type="button" :aria-pressed="activeView === 'analysis'" :class="{ 'is-active': activeView === 'analysis' }" @click="activeView = 'analysis'">
        <ElIcon><DataAnalysis /></ElIcon>{{ t('runMonitor.businessAnalysisView') }}<span>{{ analysisTotal }}</span>
      </button>
      <button type="button" :aria-pressed="activeView === 'business'" :class="{ 'is-active': activeView === 'business' }" @click="activeView = 'business'">
        <ElIcon><Memo /></ElIcon>{{ t('runMonitor.businessFollowUpView') }}<span>{{ businessTotal }}</span>
      </button>
      <button type="button" :aria-pressed="activeView === 'incidents'" :class="{ 'is-active': activeView === 'incidents' }" @click="activeView = 'incidents'">
        <ElIcon><WarningFilled /></ElIcon>{{ t('runMonitor.incidentView') }}<span>{{ incidentLoading ? '…' : incidentTotal }}</span>
      </button>
      <button type="button" :aria-pressed="activeView === 'knowledge'" :class="{ 'is-active': activeView === 'knowledge' }" @click="activeView = 'knowledge'">
        <ElIcon><Collection /></ElIcon>{{ t('runMonitor.knowledgeView') }}<span>{{ knowledgeTotal }}</span>
      </button>
    </header>
    <slot />
  </section>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { ElIcon } from 'element-plus'
import { Collection, DataAnalysis, Memo, VideoPlay, WarningFilled } from '@element-plus/icons-vue'

defineProps<{ runTotal: number; analysisTotal: number; businessTotal: number; incidentTotal: number; incidentLoading: boolean; knowledgeTotal: number }>()
const activeView = defineModel<'runs' | 'analysis' | 'business' | 'incidents' | 'knowledge'>('activeView', { required: true })
const { t } = useI18n()
</script>

<style scoped>
.run-monitor-workspace { display: flex; flex: 1 1 0; flex-direction: column; min-width: 0; min-height: 460px; overflow: hidden; border: 1px solid #d8e2e8; border-radius: 10px; background: #fff; box-shadow: 0 8px 22px rgba(31, 51, 80, 0.055); }
.run-monitor-workspace > header { display: flex; align-items: center; gap: 4px; padding: 7px 12px 0; border-bottom: 1px solid #e5eaf0; }
.run-monitor-workspace button { display: inline-flex; align-items: center; gap: 6px; min-height: 36px; padding: 0 11px; border: 0; border-bottom: 2px solid transparent; background: transparent; color: #718095; cursor: pointer; font: inherit; font-size: 11px; font-weight: 700; }
.run-monitor-workspace button.is-active { border-bottom-color: #0a8c87; color: #087f79; }
.run-monitor-workspace button:focus-visible { outline: 2px solid #0a8c87; outline-offset: -2px; }
.run-monitor-workspace button span { min-width: 20px; padding: 2px 6px; border-radius: 10px; background: #eef2f5; color: #7d8b9d; font-size: 9px; text-align: center; }
.run-monitor-workspace button.is-active span { background: #e5f4f2; color: #087f79; }
:global(html.dark) .run-monitor-workspace { border-color: #323b47; background: #171c23; }
:global(html.dark) .run-monitor-workspace > header { border-color: #323b47; }
@media (max-width: 900px) { .run-monitor-workspace { min-height: 560px; } }
</style>
