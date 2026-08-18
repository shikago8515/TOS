<template>
  <section class="knowledge-list-panel">
    <div class="knowledge-filters">
      <ElSelect v-model="filters.status" clearable :placeholder="t('runMonitor.knowledgeAllStatuses')">
        <ElOption
          v-for="status in statuses"
          :key="status"
          :label="statusLabel(status)"
          :value="status"
        />
      </ElSelect>
      <ElInput v-model="filters.sourceSystem" clearable :placeholder="t('runMonitor.sourceSystem')" @keyup.enter="emit('search')" />
      <ElInput v-model="filters.component" clearable :placeholder="t('runMonitor.component')" @keyup.enter="emit('search')" />
      <ElInput v-model="filters.incidentKind" clearable :placeholder="t('runMonitor.incidentKind')" @keyup.enter="emit('search')" />
      <div class="knowledge-filter-actions">
        <ElButton type="primary" :loading="loading" @click="emit('search')">
          <ElIcon v-if="!loading"><Search /></ElIcon>{{ t('runMonitor.search') }}
        </ElButton>
        <ElButton @click="emit('reset')"><ElIcon><RefreshLeft /></ElIcon>{{ t('runMonitor.reset') }}</ElButton>
      </div>
    </div>

    <ElAlert v-if="errorMessage" :title="errorMessage" type="error" :closable="false" show-icon />

    <ElTable
      v-loading="loading"
      :data="items"
      height="100%"
      class="knowledge-table"
      row-key="itemId"
      @row-dblclick="openRow"
    >
      <ElTableColumn :label="t('runMonitor.knowledgeTitle')" min-width="250">
        <template #default="{ row }">
          <div class="knowledge-title-cell">
            <strong>{{ row.title || '-' }}</strong>
            <small>{{ row.component || '-' }} · {{ row.incidentKind || '-' }}</small>
          </div>
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('runMonitor.status')" width="104">
        <template #default="{ row }">
          <ElTag size="small" effect="light" :type="statusTagType(row.status)">
            {{ statusLabel(row.status) }}
          </ElTag>
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('runMonitor.knowledgeVerification')" width="104">
        <template #default="{ row }">
          <span class="verification-state" :class="`is-${row.verificationStatus}`">
            {{ verificationLabel(row.verificationStatus) }}
          </span>
        </template>
      </ElTableColumn>
      <ElTableColumn prop="sourceVersion" :label="t('runMonitor.knowledgeVersion')" width="108" show-overflow-tooltip />
      <ElTableColumn :label="t('runMonitor.confidence')" width="86" align="right">
        <template #default="{ row }">
          {{ row.confidence === null ? '-' : `${Math.round(row.confidence * 100)}%` }}
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('runMonitor.knowledgeChangedAt')" width="150">
        <template #default="{ row }">{{ formatDate(row.changedAt) }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('runMonitor.operation')" width="82" fixed="right">
        <template #default="{ row }">
          <ElButton link type="primary" @click.stop="openRow(row)">{{ t('runMonitor.details') }}</ElButton>
        </template>
      </ElTableColumn>
      <template #empty>
        <ElEmpty :description="t('runMonitor.knowledgeEmpty')" :image-size="64" />
      </template>
    </ElTable>

    <footer class="knowledge-pagination">
      <span>{{ t('runMonitor.knowledgeTotal', { count: total }) }}</span>
      <ElPagination
        background
        layout="sizes, prev, pager, next"
        :total="total"
        :current-page="page"
        :page-size="pageSize"
        :page-sizes="[10, 20, 50, 100]"
        @current-change="emit('page-change', $event)"
        @size-change="emit('page-size-change', $event)"
      />
    </footer>
  </section>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import {
  ElAlert,
  ElButton,
  ElEmpty,
  ElIcon,
  ElInput,
  ElOption,
  ElPagination,
  ElSelect,
  ElTable,
  ElTableColumn,
  ElTag,
} from 'element-plus'
import { RefreshLeft, Search } from '@element-plus/icons-vue'

import type {
  KnowledgeFilters,
  KnowledgeItem,
  KnowledgeStatus,
  KnowledgeVerificationStatus,
} from '../knowledgeTypes'

withDefaults(defineProps<{
  items: KnowledgeItem[]
  loading?: boolean
  errorMessage?: string
  total: number
  page: number
  pageSize: number
}>(), {
  loading: false,
  errorMessage: '',
})

const emit = defineEmits<{
  search: []
  reset: []
  open: [item: KnowledgeItem]
  'page-change': [page: number]
  'page-size-change': [pageSize: number]
}>()
const filters = defineModel<KnowledgeFilters>('filters', { required: true })
const { t, locale } = useI18n()
const statuses: KnowledgeStatus[] = ['candidate', 'reviewed', 'active', 'rejected', 'stale', 'superseded']

function statusLabel(status: KnowledgeStatus): string {
  return t(`runMonitor.knowledgeStatus_${status}`)
}

function verificationLabel(status?: KnowledgeVerificationStatus): string {
  const normalized = status && ['pending', 'passed', 'failed'].includes(status) ? status : 'pending'
  return t(`runMonitor.knowledgeVerification_${normalized}`)
}

function statusTagType(status: KnowledgeStatus): 'danger' | 'warning' | 'info' | 'success' {
  if (status === 'active') return 'success'
  if (status === 'candidate' || status === 'reviewed') return 'warning'
  if (status === 'rejected') return 'danger'
  return 'info'
}

function formatDate(value: string): string {
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return '-'
  return new Intl.DateTimeFormat(locale.value === 'en' ? 'en-GB' : 'zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(timestamp)
}

function openRow(value: unknown): void {
  if (!value || typeof value !== 'object' || typeof (value as { itemId?: unknown }).itemId !== 'string') return
  emit('open', value as KnowledgeItem)
}
</script>

<style scoped>
.knowledge-list-panel { display: flex; flex: 1; flex-direction: column; min-height: 0; }
.knowledge-filters { display: grid; grid-template-columns: minmax(150px, .75fr) repeat(3, minmax(170px, 1fr)) auto; gap: 8px; padding: 9px 12px; border-bottom: 1px solid #e5eaf0; background: #fbfcfd; }
.knowledge-filter-actions { display: flex; justify-content: flex-end; }
.knowledge-table { flex: 1; width: 100%; }
.knowledge-table :deep(.el-table__header th) { height: 38px; background: #f6f8fa; color: #58687c; font-size: 11px; font-weight: 750; }
.knowledge-table :deep(.el-table__cell) { padding: 6px 0; color: #4d5d72; font-size: 11px; }
.knowledge-title-cell strong, .knowledge-title-cell small { display: block; }
.knowledge-title-cell strong { overflow: hidden; color: #33435a; font-size: 11px; text-overflow: ellipsis; white-space: nowrap; }
.knowledge-title-cell small { margin-top: 3px; color: #8a97a7; font-size: 9px; }
.verification-state { font-size: 10px; font-weight: 700; }
.verification-state.is-passed { color: #168565; }
.verification-state.is-failed { color: #cf5d52; }
.verification-state.is-pending { color: #a57522; }
.knowledge-pagination { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 13px; border-top: 1px solid #e5eaf0; }
.knowledge-pagination > span { color: #7d8b9e; font-size: 11px; }
:global(html.dark) .knowledge-filters, :global(html.dark) .knowledge-pagination { border-color: #323b47; background: #171c23; }
:global(html.dark) .knowledge-table :deep(.el-table__header th) { background: #1d242d; color: #b9c5d3; }
:global(html.dark) .knowledge-title-cell strong { color: #dce5ef; }
@media (max-width: 1280px) { .knowledge-filters { grid-template-columns: repeat(2, minmax(0, 1fr)); } .knowledge-filter-actions { grid-column: 1 / -1; } }
@media (max-width: 700px) { .knowledge-filters { grid-template-columns: 1fr 1fr; } .knowledge-filter-actions { grid-column: 1 / -1; justify-content: stretch; } .knowledge-filter-actions :deep(.el-button) { flex: 1; } .knowledge-pagination { align-items: flex-start; flex-direction: column; } }
</style>
