<template>
  <div class="run-list-panel">
    <div class="run-list-filters">
      <ElSelect v-model="filters.sourceSystem" filterable allow-create default-first-option :placeholder="t('runMonitor.allSources')">
        <ElOption :label="t('runMonitor.allSources')" value="" />
        <ElOption v-for="source in sourceOptions" :key="source" :label="source" :value="source" />
      </ElSelect>
      <ElSelect v-model="filters.status" :placeholder="t('runMonitor.allStatuses')">
        <ElOption :label="t('runMonitor.allStatuses')" value="" />
        <ElOption v-for="status in statusOptions" :key="status" :label="rawStatusLabel(status)" :value="status" />
      </ElSelect>
      <ElInput v-model="filters.moduleId" clearable :placeholder="t('runMonitor.module')" @keyup.enter="emit('search')" />
      <ElInput v-model="filters.keyword" clearable :placeholder="t('runMonitor.keyword')" @keyup.enter="emit('search')" />
      <ElButton type="primary" :loading="loading" @click="emit('search')"><ElIcon v-if="!loading"><Search /></ElIcon>{{ t('runMonitor.search') }}</ElButton>
      <ElButton :disabled="loading" @click="emit('reset')"><ElIcon><RefreshLeft /></ElIcon>{{ t('runMonitor.reset') }}</ElButton>
    </div>

    <div class="run-list-table-shell">
      <ElTable v-loading="loading" :data="runs" border stripe height="100%" :row-key="runRowKey" class="run-list-table" @row-dblclick="openRow">
        <ElTableColumn :label="t('runMonitor.runId')" min-width="190" show-overflow-tooltip>
          <template #default="{ row }"><div class="run-id-cell"><strong>{{ shortRunId(row.runId) }}</strong><small>{{ row.sourceSystem || '-' }} · {{ row.environment || '-' }}</small></div></template>
        </ElTableColumn>
        <ElTableColumn prop="moduleId" :label="t('runMonitor.module')" min-width="142" show-overflow-tooltip />
        <ElTableColumn :label="t('runMonitor.owner')" min-width="128" show-overflow-tooltip><template #default="{ row }">{{ row.ownerName || row.ownerUserId || '-' }}</template></ElTableColumn>
        <ElTableColumn :label="t('runMonitor.status')" width="112" align="center"><template #default="{ row }"><ElTag size="small" effect="light" :type="statusTagType(row)">{{ statusLabel(row) }}</ElTag></template></ElTableColumn>
        <ElTableColumn :label="t('runMonitor.currentStep')" min-width="150" show-overflow-tooltip><template #default="{ row }">{{ row.currentStepName || row.currentStepId || '-' }}</template></ElTableColumn>
        <ElTableColumn :label="t('runMonitor.progress')" width="128"><template #default="{ row }"><ElProgress :percentage="normalizedProgress(row.progressPercent, row.status)" :stroke-width="6" :show-text="false" :status="progressStatus(row)" /><small class="run-progress-label">{{ progressLabel(row.progressPercent, row.status) }}</small></template></ElTableColumn>
        <ElTableColumn :label="t('runMonitor.duration')" width="94" align="right"><template #default="{ row }">{{ formatDuration(row) }}</template></ElTableColumn>
        <ElTableColumn :label="t('runMonitor.heartbeat')" min-width="136"><template #default="{ row }">{{ formatRelativeTime(row.lastHeartbeatAt || row.lastEventAt) }}</template></ElTableColumn>
        <ElTableColumn :label="t('runMonitor.operation')" width="88" fixed="right" align="center"><template #default="{ row }"><ElButton link type="primary" @click="openRow(row)"><ElIcon><View /></ElIcon>{{ t('runMonitor.details') }}</ElButton></template></ElTableColumn>
        <template #empty><ElEmpty :description="t('runMonitor.empty')" :image-size="64" /></template>
      </ElTable>
    </div>

    <footer class="run-list-pagination">
      <span>{{ t('runMonitor.totalRuns', { count: total }) }}</span>
      <ElPagination :current-page="page" :page-size="pageSize" :page-sizes="[20, 50, 100]" :total="total" layout="sizes, prev, pager, next, jumper" background @current-change="emit('page-change', $event)" @size-change="emit('page-size-change', $event)" />
    </footer>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { ElButton, ElEmpty, ElIcon, ElInput, ElOption, ElPagination, ElProgress, ElSelect, ElTable, ElTableColumn, ElTag } from 'element-plus'
import { RefreshLeft, Search, View } from '@element-plus/icons-vue'

import { runResultLabelKey, runResultTone } from '../runMonitorModel'
import type { RunMonitorFilters, RunObserverRun, RunObserverStatus } from '../runMonitorTypes'

defineProps<{ runs: RunObserverRun[]; loading: boolean; total: number; page: number; pageSize: number; sourceOptions: string[] }>()
const emit = defineEmits<{ search: []; reset: []; open: [run: RunObserverRun]; 'page-change': [page: number]; 'page-size-change': [pageSize: number] }>()
const filters = defineModel<RunMonitorFilters>('filters', { required: true })
const { t, locale } = useI18n()
const statusOptions: RunObserverStatus[] = ['running', 'success', 'partial', 'failed', 'interrupted', 'canceled']

function openRow(value: unknown): void { emit('open', value as RunObserverRun) }
function runRowKey(run: RunObserverRun): string { return run.canonicalRunKey || `${run.sourceSystem}:${run.environment}:${run.runId}` }
function rawStatusLabel(status: RunObserverStatus): string { return t(`runMonitor.${status}`) }
function statusLabel(value: unknown): string {
  return t(runResultLabelKey(value as RunObserverRun))
}
function statusTagType(value: unknown): 'success' | 'warning' | 'danger' | 'info' | 'primary' {
  return runResultTone(value as RunObserverRun)
}
function progressStatus(value: unknown): 'success' | 'exception' | 'warning' | undefined {
  const run = value as RunObserverRun
  if (run.outcomeCategory === 'success') return 'success'
  if (run.outcomeCategory === 'technical_failure') return 'exception'
  if (run.outcomeCategory === 'business_incomplete' || run.outcomeCategory === 'needs_review') return 'warning'
  return undefined
}
function normalizedProgress(value: number | null, status: RunObserverStatus): number {
  if (value !== null && Number.isFinite(value)) return Math.max(0, Math.min(100, value))
  return status === 'success' ? 100 : 0
}
function progressLabel(value: number | null, status: RunObserverStatus): string { return value === null && status !== 'success' ? '-' : `${Math.round(normalizedProgress(value, status))}%` }
function formatDuration(value: unknown): string {
  const run = value as RunObserverRun
  const startedAt = Date.parse(run.startedAt)
  const finishedAt = Date.parse(run.finishedAt || run.lastEventAt || new Date().toISOString())
  if (!Number.isFinite(startedAt) || !Number.isFinite(finishedAt) || finishedAt < startedAt) return '-'
  const seconds = Math.round((finishedAt - startedAt) / 1000)
  if (seconds < 60) return `${seconds}s`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`
  return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m`
}
function formatRelativeTime(value: string): string {
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return '-'
  const difference = Date.now() - timestamp
  if (difference >= 0 && difference < 60_000) return locale.value === 'en' ? 'just now' : '刚刚'
  if (difference >= 0 && difference < 3_600_000) {
    const minutes = Math.floor(difference / 60_000)
    return locale.value === 'en' ? `${minutes}m ago` : `${minutes} 分钟前`
  }
  return new Intl.DateTimeFormat(locale.value === 'en' ? 'en-GB' : 'zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(timestamp)
}
function shortRunId(runId: string): string { return !runId ? '-' : runId.length > 26 ? `${runId.slice(0, 15)}…${runId.slice(-7)}` : runId }
</script>

<style scoped>
.run-list-panel { display: flex; flex: 1; flex-direction: column; min-height: 0; }
.run-list-filters { display: grid; grid-template-columns: minmax(150px, .9fr) minmax(130px, .7fr) minmax(140px, .8fr) minmax(210px, 1.25fr) auto auto; gap: 8px; padding: 9px 13px; border-bottom: 1px solid #e5eaf0; }
.run-list-table-shell { flex: 1; min-height: 340px; padding: 0 12px; }
.run-list-table { width: 100%; }
.run-list-table :deep(.el-table__header th) { height: 38px; background: #f6f8fa; color: #58687c; font-size: 11px; font-weight: 750; }
.run-list-table :deep(.el-table__cell) { padding: 6px 0; color: #4d5d72; font-size: 11px; }
.run-id-cell strong, .run-id-cell small { display: block; }
.run-id-cell strong { color: #33435a; font-size: 11px; }
.run-id-cell small { margin-top: 2px; color: #8a97a7; font-size: 9px; }
.run-progress-label { display: block; margin-top: 3px; color: #8491a1; font-size: 9px; text-align: right; }
.run-list-pagination { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 13px; border-top: 1px solid #e5eaf0; }
.run-list-pagination > span { color: #7d8b9e; font-size: 11px; }
:global(html.dark) .run-list-filters, :global(html.dark) .run-list-pagination { border-color: #323b47; }
:global(html.dark) .run-list-table :deep(.el-table__header th) { background: #1d242d; color: #b9c5d3; }
:global(html.dark) .run-id-cell strong { color: #dce5ef; }
@media (max-width: 1180px) { .run-list-filters { grid-template-columns: repeat(4, minmax(0, 1fr)); } .run-list-filters :deep(.el-button) { margin-left: 0; } }
@media (max-width: 640px) { .run-list-filters { grid-template-columns: 1fr 1fr; } .run-list-pagination { align-items: flex-start; flex-direction: column; } .run-list-pagination :deep(.el-pagination__jump) { display: none; } }
</style>
