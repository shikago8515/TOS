<template>
  <section class="run-monitor-metrics" :aria-label="t('runMonitor.metrics')">
    <article class="run-monitor-metric run-monitor-metric--connection">
      <span class="run-monitor-metric__icon"><ElIcon><Connection /></ElIcon></span>
      <div><small>{{ t('runMonitor.connection') }}</small><strong>{{ connectionLabel }}</strong></div>
      <i :class="`is-${connectionState}`" />
    </article>
    <article class="run-monitor-metric run-monitor-metric--running">
      <span class="run-monitor-metric__icon"><ElIcon><VideoPlay /></ElIcon></span>
      <div><small>{{ t('runMonitor.liveRuns') }}</small><strong>{{ liveRunCount }}</strong></div>
    </article>
    <article class="run-monitor-metric run-monitor-metric--issue">
      <span class="run-monitor-metric__icon"><ElIcon><WarningFilled /></ElIcon></span>
      <div><small>{{ t('runMonitor.issues') }}</small><strong>{{ issueCount }}</strong></div>
    </article>
    <article class="run-monitor-metric run-monitor-metric--success">
      <span class="run-monitor-metric__icon"><ElIcon><CircleCheck /></ElIcon></span>
      <div><small>{{ t('runMonitor.successRate') }}</small><strong>{{ formattedSuccessRate }}</strong></div>
    </article>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElIcon } from 'element-plus'
import { CircleCheck, Connection, VideoPlay, WarningFilled } from '@element-plus/icons-vue'

import type { RunObserverConnectionState } from '../runMonitorTypes'

const props = defineProps<{
  connectionState: RunObserverConnectionState
  liveRunCount: number
  issueCount: number
  successRate: number
}>()
const { t } = useI18n()
const connectionLabel = computed(() => t(`runMonitor.${props.connectionState}`))
const formattedSuccessRate = computed(() => `${Math.max(0, Math.min(100, props.successRate)).toFixed(1)}%`)
</script>

<style scoped>
.run-monitor-metrics { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
.run-monitor-metric { position: relative; display: flex; align-items: center; gap: 10px; min-width: 0; min-height: 62px; padding: 8px 12px; overflow: hidden; border: 1px solid #e0e7ed; border-radius: 10px; background: #fff; }
.run-monitor-metric__icon { width: 34px; height: 34px; display: grid; flex: 0 0 34px; place-items: center; border-radius: 9px; background: #edf7f6; color: #087f79; font-size: 17px; }
.run-monitor-metric--issue .run-monitor-metric__icon { background: #fff2ef; color: #df604e; }
.run-monitor-metric--success .run-monitor-metric__icon { background: #edf8ef; color: #429b58; }
.run-monitor-metric--running .run-monitor-metric__icon { background: #eef4ff; color: #487fd6; }
.run-monitor-metric small, .run-monitor-metric strong { display: block; }
.run-monitor-metric small { color: #7f8da0; font-size: 11px; }
.run-monitor-metric strong { margin-top: 3px; overflow: hidden; color: #26364d; font-size: 18px; line-height: 1; text-overflow: ellipsis; white-space: nowrap; }
.run-monitor-metric > i { position: absolute; top: 10px; right: 12px; width: 8px; height: 8px; border-radius: 50%; background: #aab5c2; }
.run-monitor-metric > i.is-connected { background: #21a36d; box-shadow: 0 0 0 4px #e7f6ef; }
.run-monitor-metric > i.is-connecting { background: #d39b35; box-shadow: 0 0 0 4px #fff5df; }
.run-monitor-metric > i.is-fallback { background: #5786ca; box-shadow: 0 0 0 4px #edf4ff; }
.run-monitor-metric > i.is-unavailable { background: #d95757; box-shadow: 0 0 0 4px #fff0f0; }
:global(html.dark) .run-monitor-metric { border-color: #323b47; background: #171c23; }
:global(html.dark) .run-monitor-metric strong { color: #dce5ef; }
:global(html.dark) .run-monitor-metric__icon { background: #1c3332; color: #66cec7; }
:global(html.dark) .run-monitor-metric--issue .run-monitor-metric__icon { background: #382423; color: #ef8c7e; }
:global(html.dark) .run-monitor-metric--success .run-monitor-metric__icon { background: #203526; color: #7ec78e; }
:global(html.dark) .run-monitor-metric--running .run-monitor-metric__icon { background: #202d42; color: #82aee7; }
@media (max-width: 900px) { .run-monitor-metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 640px) { .run-monitor-metrics { grid-template-columns: 1fr; } }
</style>
