<template>
  <div class="business-follow-up-panel">
    <ElAlert v-if="errorMessage" :title="errorMessage" type="warning" :closable="false" show-icon class="business-alert" />
    <div class="business-filters">
      <ElSelect v-model="moduleFilter" clearable filterable placeholder="全部业务模块">
        <ElOption label="全部业务模块" value="" />
        <ElOption v-for="module in moduleOptions" :key="module" :label="businessModuleLabel(module)" :value="module" />
      </ElSelect>
      <ElSelect v-model="statusFilter" placeholder="全部处理状态">
        <ElOption label="全部处理状态" value="" />
        <ElOption label="待了解" value="pending" />
        <ElOption label="已了解" value="acknowledged" />
        <ElOption label="已处理" value="resolved" />
      </ElSelect>
      <ElButton type="primary" :loading="loading" @click="emit('search')"><ElIcon v-if="!loading"><Search /></ElIcon>查询</ElButton>
      <ElButton :disabled="loading" @click="emit('reset')"><ElIcon><RefreshLeft /></ElIcon>重置</ElButton>
    </div>

    <div class="business-table-shell">
      <ElTable v-loading="loading" :data="items" border stripe height="100%" row-key="canonicalRunKey" @row-dblclick="openRow">
        <ElTableColumn label="业务模块" min-width="160" show-overflow-tooltip>
          <template #default="{ row }"><strong class="business-module">{{ businessModuleLabel(asRun(row).moduleId) }}</strong></template>
        </ElTableColumn>
        <ElTableColumn label="业务情况" min-width="270" show-overflow-tooltip>
          <template #default="{ row }"><div class="business-issue"><strong>{{ businessIssueTitle(asRun(row)) }}</strong><small>{{ asRun(row).message || '业务任务未全部完成' }}</small></div></template>
        </ElTableColumn>
        <ElTableColumn label="影响" min-width="160"><template #default="{ row }">{{ businessImpact(asRun(row)) }}</template></ElTableColumn>
        <ElTableColumn label="处理状态" width="108" align="center">
          <template #default="{ row }"><ElTag size="small" effect="light" :type="businessStatusTone(asRun(row).businessStatus)">{{ businessStatusLabel(asRun(row).businessStatus) }}</ElTag></template>
        </ElTableColumn>
        <ElTableColumn label="发生时间" min-width="138"><template #default="{ row }">{{ formatBusinessTime(asRun(row).finishedAt || asRun(row).lastEventAt) }}</template></ElTableColumn>
        <ElTableColumn label="操作" width="88" fixed="right" align="center"><template #default="{ row }"><ElButton link type="primary" @click="openRow(row)"><ElIcon><View /></ElIcon>查看</ElButton></template></ElTableColumn>
        <template #empty><ElEmpty :description="errorMessage || '暂无业务问题'" :image-size="64" /></template>
      </ElTable>
    </div>

    <footer>
      <span>共 {{ total }} 条业务记录</span>
      <ElPagination :current-page="page" :page-size="pageSize" :page-sizes="[20, 50, 100]" :total="total" layout="sizes, prev, pager, next, jumper" background @current-change="emit('page-change', $event)" @size-change="emit('page-size-change', $event)" />
    </footer>
  </div>
</template>

<script setup lang="ts">
import { ElAlert, ElButton, ElEmpty, ElIcon, ElOption, ElPagination, ElSelect, ElTable, ElTableColumn, ElTag } from 'element-plus'
import { RefreshLeft, Search, View } from '@element-plus/icons-vue'

import { businessImpact, businessIssueTitle, businessModuleLabel, businessStatusLabel, businessStatusTone, formatBusinessTime } from '../businessFollowUpPresentation'
import type { BusinessFollowUpFilter } from '../composables/useBusinessFollowUp'
import type { RunObserverRun } from '../runMonitorTypes'

defineProps<{ items: RunObserverRun[]; total: number; page: number; pageSize: number; loading: boolean; errorMessage: string; moduleOptions: string[] }>()
const emit = defineEmits<{ search: []; reset: []; open: [run: RunObserverRun]; 'page-change': [page: number]; 'page-size-change': [pageSize: number] }>()
const moduleFilter = defineModel<string>('moduleFilter', { required: true })
const statusFilter = defineModel<BusinessFollowUpFilter>('statusFilter', { required: true })
function openRow(value: unknown): void { emit('open', value as RunObserverRun) }
function asRun(value: unknown): RunObserverRun { return value as RunObserverRun }
</script>

<style scoped>
.business-follow-up-panel { display: flex; flex: 1; flex-direction: column; min-height: 0; }
.business-alert { margin: 10px 12px 0; }
.business-filters { display: grid; grid-template-columns: minmax(180px, 1fr) minmax(160px, .8fr) auto auto 2fr; gap: 8px; padding: 12px 13px; border-bottom: 1px solid #e5eaf0; }
.business-table-shell { flex: 1; min-height: 270px; padding: 0 12px; }
.business-table-shell :deep(.el-table__header th) { height: 38px; background: #f6f8fa; color: #58687c; font-size: 11px; font-weight: 750; }
.business-table-shell :deep(.el-table__cell) { padding: 7px 0; color: #4d5d72; font-size: 11px; }
.business-module, .business-issue strong, .business-issue small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.business-module, .business-issue strong { color: #33435a; font-size: 11px; }
.business-issue small { margin-top: 3px; color: #8a97a7; font-size: 9px; }
.business-follow-up-panel > footer { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 13px; border-top: 1px solid #e5eaf0; }
.business-follow-up-panel > footer > span { color: #7d8b9e; font-size: 11px; }
:global(html.dark) .business-filters, :global(html.dark) .business-follow-up-panel > footer { border-color: #323b47; }
:global(html.dark) .business-table-shell :deep(.el-table__header th) { background: #1d242d; color: #b9c5d3; }
:global(html.dark) .business-module, :global(html.dark) .business-issue strong { color: #dce5ef; }
@media (max-width: 900px) { .business-filters { grid-template-columns: 1fr 1fr auto auto; } }
@media (max-width: 640px) { .business-filters { grid-template-columns: 1fr 1fr; } .business-follow-up-panel > footer { align-items: flex-start; flex-direction: column; } }
</style>
