<template>
  <section class="run-monitor-toolbar">
    <header>
      <div class="run-monitor-toolbar__title">
        <strong>{{ t('runMonitor.timeline') }}</strong>
        <ElTag size="small" effect="plain">{{ t('runMonitor.latestLimit') }}</ElTag>
        <div class="run-hour-legend" aria-hidden="true">
          <span><i class="is-success" />{{ t('runMonitor.success') }}</span>
          <span><i class="is-running" />{{ t('runMonitor.running') }}</span>
          <span><i class="is-incident" />{{ t('runMonitor.incidentView') }}</span>
          <span><i class="is-mixed" />{{ t('runMonitor.partial') }}</span>
        </div>
      </div>
      <div class="run-monitor-toolbar__actions">
        <ElDatePicker
          v-model="selectedDate"
          type="date"
          value-format="YYYY-MM-DD"
          :clearable="false"
          :editable="false"
          :disabled-date="disableFutureDate"
          :aria-label="t('runMonitor.selectedDay')"
        />
        <ElButton :loading="loading" @click="emit('refresh')">
          <ElIcon v-if="!loading"><Refresh /></ElIcon>{{ t('runMonitor.refresh') }}
        </ElButton>
      </div>
    </header>

    <div class="run-hour-band" role="list" :aria-label="t('runMonitor.timeline')">
      <ElTooltip
        v-for="(bucket, index) in runBuckets"
        :key="bucket.hour"
        placement="top"
        :content="hourTooltip(bucket, incidentBuckets[index])"
      >
        <span role="listitem" class="run-hour-band__cell" :aria-label="hourTooltip(bucket, incidentBuckets[index])">
          <span
            class="run-hour-band__lane is-run"
            :class="[`is-${bucket.tone}`, { 'is-empty': bucket.total === 0 }]"
          >{{ bucket.total || '' }}</span>
          <span
            class="run-hour-band__lane is-incident"
            :class="{ 'has-value': (incidentBuckets[index]?.total || 0) > 0 }"
          >{{ incidentBuckets[index]?.total || '' }}</span>
          <small v-if="bucket.hour % 3 === 0 || bucket.hour === 23">{{ padHour(bucket.hour) }}</small>
        </span>
      </ElTooltip>
    </div>

  </section>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { ElButton, ElDatePicker, ElIcon, ElTag, ElTooltip } from 'element-plus'
import { Refresh } from '@element-plus/icons-vue'

import { todayInBeijing } from '../runMonitorModel'
import type { IncidentHourBucket, RunHourBucket } from '../runMonitorTypes'

defineProps<{
  runBuckets: RunHourBucket[]
  incidentBuckets: IncidentHourBucket[]
  loading: boolean
}>()
const emit = defineEmits<{ refresh: [] }>()
const selectedDate = defineModel<string>('selectedDate', { required: true })
const { t } = useI18n()

function hourTooltip(run: RunHourBucket, incident?: IncidentHourBucket): string {
  return [
    t('runMonitor.currentHour', { hour: padHour(run.hour) }),
    t('runMonitor.runCount', { count: run.total }),
    t('runMonitor.incidentCount', { count: incident?.total || 0 }),
  ].join(' · ')
}
function padHour(hour: number): string { return String(hour).padStart(2, '0') }
function disableFutureDate(value: Date): boolean { return todayInBeijing(value) > todayInBeijing() }
</script>

<style scoped>
.run-monitor-toolbar { min-width: 0; padding: 9px 14px 13px; border: 1px solid #e0e7ed; border-radius: 10px; background: #fff; }
.run-monitor-toolbar > header { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 8px; }
.run-monitor-toolbar__title, .run-monitor-toolbar__actions { display: flex; align-items: center; gap: 8px; }
.run-monitor-toolbar strong { color: #2d3d54; font-size: 13px; }
.run-monitor-toolbar__actions :deep(.el-date-editor) { width: 148px; }
.run-hour-band { display: grid; grid-template-columns: repeat(24, minmax(18px, 1fr)); gap: 4px; }
.run-hour-band__cell { position: relative; display: grid; grid-template-rows: repeat(2, 12px); gap: 2px; min-width: 0; height: 30px; padding: 2px; border: 1px solid #e4e9ee; border-radius: 5px; background: #f3f5f7; cursor: default; }
.run-hour-band__lane { display: grid; min-width: 0; place-items: center; overflow: hidden; border-radius: 3px; color: #66768b; font-size: 8px; font-weight: 750; line-height: 1; }
.run-hour-band__lane.is-run.is-success { background: #bfe5ca; color: #24763e; }
.run-hour-band__lane.is-run.is-running { background: #c7dcf8; color: #376da8; }
.run-hour-band__lane.is-run.is-issue { background: #f3c5be; color: #a33e32; }
.run-hour-band__lane.is-run.is-mixed { background: #ead39e; color: #8c6118; }
.run-hour-band__lane.is-run.is-empty { background: #e7ebef; }
.run-hour-band__lane.is-incident { background: #eceff2; }
.run-hour-band__lane.is-incident.has-value { background: #ed9e92; color: #842f27; }
.run-hour-band__cell small { position: absolute; left: 50%; bottom: -13px; color: #93a0b0; font-size: 9px; font-weight: 500; transform: translateX(-50%); }
.run-hour-legend { display: flex; flex-wrap: wrap; gap: 10px; margin-left: 6px; color: #8390a1; font-size: 9px; }
.run-hour-legend span { display: inline-flex; align-items: center; gap: 5px; }
.run-hour-legend i { width: 8px; height: 8px; border-radius: 2px; background: #d9e0e5; }
.run-hour-legend i.is-success { background: #7fc896; }
.run-hour-legend i.is-running { background: #83afe9; }
.run-hour-legend i.is-incident { background: #e58d7e; }
.run-hour-legend i.is-mixed { background: #d7ac59; }
:global(html.dark) .run-monitor-toolbar { border-color: #323b47; background: #171c23; }
:global(html.dark) .run-monitor-toolbar strong { color: #dce5ef; }
:global(html.dark) .run-hour-band__cell { border-color: #343d48; background: #20262e; }
:global(html.dark) .run-hour-band__lane.is-run.is-empty, :global(html.dark) .run-hour-band__lane.is-incident { background: #2b333d; }
@media (max-width: 1180px) { .run-hour-legend { display: none; } }
@media (max-width: 900px) { .run-hour-band { overflow-x: auto; grid-template-columns: repeat(24, 34px); padding-bottom: 2px; } }
@media (max-width: 640px) { .run-monitor-toolbar > header { align-items: stretch; flex-direction: column; } .run-monitor-toolbar__actions, .run-monitor-toolbar__actions :deep(.el-date-editor) { width: 100%; } }
</style>
