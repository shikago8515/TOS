<template>
  <div class="incident-list-panel">
    <ElAlert v-if="errorMessage" :title="errorMessage" type="warning" :closable="false" show-icon class="incident-list-alert" />
    <div class="incident-list-filters">
      <ElSelect v-model="filters.sourceSystem" filterable allow-create default-first-option :placeholder="t('runMonitor.allSources')">
        <ElOption :label="t('runMonitor.allSources')" value="" />
        <ElOption v-for="source in sourceOptions" :key="source" :label="source" :value="source" />
      </ElSelect>
      <ElSelect v-model="filters.status" :placeholder="t('runMonitor.allIncidentStatuses')">
        <ElOption :label="t('runMonitor.allIncidentStatuses')" value="" />
        <ElOption v-for="status in statusOptions" :key="status" :label="statusLabel(status)" :value="status" />
      </ElSelect>
      <ElSelect v-model="filters.severity" :placeholder="t('runMonitor.allSeverities')">
        <ElOption :label="t('runMonitor.allSeverities')" value="" />
        <ElOption v-for="severity in severityOptions" :key="severity" :label="severityLabel(severity)" :value="severity" />
      </ElSelect>
      <ElInput v-model="filters.component" clearable :placeholder="t('runMonitor.component')" @keyup.enter="emit('search')" />
      <ElInput v-model="filters.keyword" clearable :placeholder="t('runMonitor.incidentKeyword')" @keyup.enter="emit('search')" />
      <ElButton type="primary" :loading="loading" @click="emit('search')"><ElIcon v-if="!loading"><Search /></ElIcon>{{ t('runMonitor.search') }}</ElButton>
      <ElButton :disabled="loading" @click="emit('reset')"><ElIcon><RefreshLeft /></ElIcon>{{ t('runMonitor.reset') }}</ElButton>
    </div>

    <div class="incident-list-table-shell">
      <ElTable v-loading="loading" :data="incidents" border stripe height="100%" row-key="incidentId" class="incident-list-table" @row-dblclick="openRow">
        <ElTableColumn :label="t('runMonitor.systemIncident')" min-width="250" show-overflow-tooltip><template #default="{ row }"><div class="incident-id-cell"><strong>{{ presentation(asIncident(row)).title }}</strong><small>{{ shortId(asIncident(row).incidentId) }} · {{ presentation(asIncident(row)).typeLabel }}</small></div></template></ElTableColumn>
        <ElTableColumn :label="t('runMonitor.businessModule')" min-width="125" show-overflow-tooltip><template #default="{ row }">{{ presentation(asIncident(row)).area }}</template></ElTableColumn>
        <ElTableColumn :label="t('runMonitor.businessIssueDescription')" min-width="220" show-overflow-tooltip><template #default="{ row }">{{ presentation(asIncident(row)).description }}</template></ElTableColumn>
        <ElTableColumn :label="t('runMonitor.severity')" width="92" align="center"><template #default="{ row }"><ElTag size="small" effect="light" :type="severityTagType(row.severity)">{{ severityLabel(row.severity) }}</ElTag></template></ElTableColumn>
        <ElTableColumn :label="t('runMonitor.incidentStatus')" width="104" align="center"><template #default="{ row }"><ElTag size="small" effect="plain" :type="statusTagType(row.status)">{{ statusLabel(row.status) }}</ElTag></template></ElTableColumn>
        <ElTableColumn prop="count" :label="t('runMonitor.occurrenceCount')" width="82" align="right" />
        <ElTableColumn :label="t('runMonitor.lastSeenAt')" min-width="136"><template #default="{ row }">{{ formatDate(row.lastSeenAt) }}</template></ElTableColumn>
        <ElTableColumn :label="t('runMonitor.operation')" width="88" fixed="right" align="center"><template #default="{ row }"><ElButton link type="primary" @click="openRow(row)"><ElIcon><View /></ElIcon>{{ t('runMonitor.details') }}</ElButton></template></ElTableColumn>
        <template #empty><ElEmpty :description="errorMessage || t('runMonitor.noIncidents')" :image-size="64" /></template>
      </ElTable>
    </div>

    <footer class="incident-list-pagination">
      <span>{{ t('runMonitor.totalIncidents', { count: total }) }}</span>
      <ElPagination :current-page="page" :page-size="pageSize" :page-sizes="[20, 50, 100]" :total="total" layout="sizes, prev, pager, next, jumper" background @current-change="emit('page-change', $event)" @size-change="emit('page-size-change', $event)" />
    </footer>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { ElAlert, ElButton, ElEmpty, ElIcon, ElInput, ElOption, ElPagination, ElSelect, ElTable, ElTableColumn, ElTag } from 'element-plus'
import { RefreshLeft, Search, View } from '@element-plus/icons-vue'

import { buildIncidentPresentation } from '../incidentPresentation'
import type { RunIncidentFilters, RunObserverIncident, RunObserverIncidentSeverity, RunObserverIncidentStatus } from '../runMonitorTypes'

defineProps<{ incidents: RunObserverIncident[]; loading: boolean; errorMessage: string; total: number; page: number; pageSize: number; sourceOptions: string[] }>()
const emit = defineEmits<{ search: []; reset: []; open: [incident: RunObserverIncident]; 'page-change': [page: number]; 'page-size-change': [pageSize: number] }>()
const filters = defineModel<RunIncidentFilters>('filters', { required: true })
const { t, locale } = useI18n()
// Observer currently persists incidents as append-only, open groups. Do not
// advertise workflow states until an audited status-transition API exists.
const statusOptions: RunObserverIncidentStatus[] = ['open']
const severityOptions: RunObserverIncidentSeverity[] = ['critical', 'high', 'medium', 'low', 'info']

function presentation(incident: RunObserverIncident) {
  return buildIncidentPresentation(incident, (key, params) => t(key, params || {}))
}
function asIncident(value: unknown): RunObserverIncident { return value as RunObserverIncident }
function openRow(value: unknown): void { emit('open', value as RunObserverIncident) }
function severityLabel(value: RunObserverIncidentSeverity): string { return t(`runMonitor.severity_${value}`) }
function statusLabel(value: RunObserverIncidentStatus): string { return t(`runMonitor.incident_${value}`) }
function severityTagType(value: RunObserverIncidentSeverity): 'danger' | 'warning' | 'info' | 'success' {
  if (value === 'critical' || value === 'high') return 'danger'
  if (value === 'medium') return 'warning'
  if (value === 'low') return 'info'
  return 'success'
}
function statusTagType(value: RunObserverIncidentStatus): 'danger' | 'warning' | 'info' | 'success' {
  if (value === 'open') return 'danger'
  if (value === 'investigating') return 'warning'
  if (value === 'resolved') return 'success'
  return 'info'
}
function formatDate(value: string): string {
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return '-'
  return new Intl.DateTimeFormat(locale.value === 'en' ? 'en-GB' : 'zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(timestamp)
}
function shortId(value: string): string { return !value ? '-' : value.length > 18 ? `#${value.slice(0, 8)}` : value }
</script>

<style scoped>
.incident-list-panel { display: flex; flex: 1; flex-direction: column; min-height: 0; }
.incident-list-alert { margin: 10px 12px 0; }
.incident-list-filters { display: grid; grid-template-columns: minmax(140px, .9fr) minmax(125px, .7fr) minmax(115px, .65fr) minmax(130px, .8fr) minmax(190px, 1.2fr) auto auto; gap: 8px; padding: 12px 13px; border-bottom: 1px solid #e5eaf0; }
.incident-list-table-shell { flex: 1; min-height: 270px; padding: 0 12px; }
.incident-list-table { width: 100%; }
.incident-list-table :deep(.el-table__header th) { height: 38px; background: #f6f8fa; color: #58687c; font-size: 11px; font-weight: 750; }
.incident-list-table :deep(.el-table__cell) { padding: 6px 0; color: #4d5d72; font-size: 11px; }
.incident-id-cell strong, .incident-id-cell small { display: block; }
.incident-id-cell strong { color: #33435a; font-size: 11px; }
.incident-id-cell small { margin-top: 2px; color: #8a97a7; font-size: 9px; }
.incident-list-pagination { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 13px; border-top: 1px solid #e5eaf0; }
.incident-list-pagination > span { color: #7d8b9e; font-size: 11px; }
:global(html.dark) .incident-list-filters, :global(html.dark) .incident-list-pagination { border-color: #323b47; }
:global(html.dark) .incident-list-table :deep(.el-table__header th) { background: #1d242d; color: #b9c5d3; }
:global(html.dark) .incident-id-cell strong { color: #dce5ef; }
@media (max-width: 1180px) { .incident-list-filters { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
@media (max-width: 640px) { .incident-list-filters { grid-template-columns: 1fr 1fr; } .incident-list-pagination { align-items: flex-start; flex-direction: column; } .incident-list-pagination :deep(.el-pagination__jump) { display: none; } }
</style>
