<template>
  <div class="business-analysis-panel">
    <ElAlert v-if="errorMessage" :title="errorMessage" type="warning" :closable="false" show-icon class="analysis-alert" />
    <div class="analysis-filters">
      <ElSelect v-model="moduleFilter" clearable filterable placeholder="全部业务模块">
        <ElOption label="全部业务模块" value="" />
        <ElOption v-for="module in moduleOptions" :key="module" :label="module" :value="module" />
      </ElSelect>
      <ElSelect v-model="workState" placeholder="全部工作状态">
        <ElOption label="全部工作状态" value="" />
        <ElOption label="等待 Agent" value="queued" />
        <ElOption label="正在分析" value="leased" />
        <ElOption label="待我评审" value="pending" />
        <ElOption label="分析失败" value="failed" />
      </ElSelect>
      <ElButton type="primary" :loading="loading" @click="emit('search')">
        <ElIcon v-if="!loading"><Search /></ElIcon>查询
      </ElButton>
      <ElButton :disabled="loading" @click="emit('reset')">
        <ElIcon><RefreshLeft /></ElIcon>清空
      </ElButton>
    </div>

    <div class="analysis-table-shell">
      <ElTable
        v-loading="loading"
        :data="items"
        border
        stripe
        height="100%"
        row-key="jobId"
        @row-dblclick="openRow"
      >
        <ElTableColumn label="业务模块" min-width="160" show-overflow-tooltip>
          <template #default="{ row }">
            <div class="module-cell"><strong>{{ row.module || '-' }}</strong></div>
          </template>
        </ElTableColumn>
        <ElTableColumn label="问题" min-width="310" show-overflow-tooltip>
          <template #default="{ row }">
            <div class="issue-cell"><strong>{{ problemTitle(row) }}</strong><small>{{ row.failureEvidence.failedStep || row.cloudAnalysis.category || '业务运行失败' }}</small></div>
          </template>
        </ElTableColumn>
        <ElTableColumn label="相关文件" width="110" align="center">
          <template #default="{ row }">{{ row.evidenceFiles.length }} 个</template>
        </ElTableColumn>
        <ElTableColumn label="工作状态" width="126" align="center">
          <template #default="{ row }"><ElTag :type="stateTone(row)" effect="light">{{ stateLabel(row) }}</ElTag></template>
        </ElTableColumn>
        <ElTableColumn label="更新时间" width="146">
          <template #default="{ row }">{{ formatDate(row.updatedAt) }}</template>
        </ElTableColumn>
        <ElTableColumn label="操作" width="92" fixed="right" align="center">
          <template #default="{ row }"><ElButton link type="primary" @click="openRow(row)"><ElIcon><View /></ElIcon>查看</ElButton></template>
        </ElTableColumn>
        <template #empty>
          <ElEmpty description="暂无需要分析的技术故障" :image-size="72" />
        </template>
      </ElTable>
    </div>

    <footer>
      <span>共 {{ total }} 条分析记录</span>
      <ElPagination
        :current-page="page"
        :page-size="pageSize"
        :page-sizes="[20, 50, 100]"
        :total="total"
        layout="sizes, prev, pager, next, jumper"
        background
        @current-change="emit('page-change', $event)"
        @size-change="emit('page-size-change', $event)"
      />
    </footer>
  </div>
</template>

<script setup lang="ts">
import {
  ElAlert, ElButton, ElEmpty, ElIcon, ElOption, ElPagination,
  ElSelect, ElTable, ElTableColumn, ElTag,
} from 'element-plus'
import { RefreshLeft, Search, View } from '@element-plus/icons-vue'

import type { BusinessAnalysisWorkState } from '../composables/useBusinessFailureAnalysis'
import type { SourceInvestigationJob } from '../sourceInvestigationTypes'

defineProps<{
  items: SourceInvestigationJob[]
  total: number
  page: number
  pageSize: number
  loading: boolean
  errorMessage: string
  moduleOptions: string[]
}>()
const emit = defineEmits<{
  search: []
  reset: []
  open: [job: SourceInvestigationJob]
  'page-change': [page: number]
  'page-size-change': [pageSize: number]
}>()
const moduleFilter = defineModel<string>('moduleFilter', { required: true })
const workState = defineModel<BusinessAnalysisWorkState>('workState', { required: true })

function openRow(value: unknown): void { emit('open', value as SourceInvestigationJob) }
function problemTitle(value: unknown): string {
  const job = value as SourceInvestigationJob
  return job.cloudAnalysis.summary || job.failureEvidence.message || '业务模块运行失败'
}
function stateLabel(value: unknown): string {
  const job = value as SourceInvestigationJob
  if (job.status === 'queued') return '等待 Agent'
  if (job.status === 'leased') return '正在分析'
  if (job.status === 'failed') return '分析失败'
  if (job.status === 'cancelled') return '已取消'
  if (job.reviewStatus === 'pending') return '待我评审'
  if (job.reviewStatus === 'approved_for_change') return '已同意修改'
  if (job.reviewStatus === 'dismissed') return '已归档'
  return '分析完成'
}
function stateTone(value: unknown): 'success' | 'warning' | 'danger' | 'info' | 'primary' {
  const job = value as SourceInvestigationJob
  if (job.status === 'failed') return 'danger'
  if (job.status === 'leased') return 'primary'
  if (job.status === 'queued' || job.reviewStatus === 'pending') return 'warning'
  if (job.reviewStatus === 'approved_for_change') return 'success'
  return 'info'
}
function formatDate(value: string): string {
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return '-'
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(timestamp)
}
</script>

<style scoped>
.business-analysis-panel { display: flex; flex: 1; min-height: 0; flex-direction: column; }
.analysis-alert { margin: 10px 12px 0; }
.analysis-filters { display: grid; grid-template-columns: minmax(180px, 1fr) minmax(180px, .9fr) auto auto 2fr; gap: 8px; padding: 12px 13px; border-bottom: 1px solid #e5eaf0; }
.analysis-table-shell { flex: 1; min-height: 390px; padding: 0 13px; }
.analysis-table-shell :deep(.el-table__header th) { height: 40px; background: #f5f8fa; color: #58687c; font-size: 11px; font-weight: 750; }
.analysis-table-shell :deep(.el-table__cell) { padding: 8px 0; color: #4d5d72; font-size: 11px; }
.module-cell strong, .module-cell small, .issue-cell strong, .issue-cell small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.module-cell strong, .issue-cell strong { color: #304057; font-size: 11px; }
.module-cell small, .issue-cell small { margin-top: 3px; color: #8996a7; font-size: 9px; }
.business-analysis-panel > footer { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 14px; border-top: 1px solid #e5eaf0; }
.business-analysis-panel > footer > span { color: #7d8b9e; font-size: 11px; }
:global(html.dark) .module-cell strong, :global(html.dark) .issue-cell strong { color: #dce5ef; }
:global(html.dark) .analysis-filters, :global(html.dark) .business-analysis-panel > footer { border-color: #323b47; }
@media (max-width: 900px) { .analysis-filters { grid-template-columns: 1fr 1fr auto auto; } }
@media (max-width: 640px) { .analysis-filters { grid-template-columns: 1fr 1fr; } .business-analysis-panel > footer { align-items: flex-start; flex-direction: column; } }
</style>
