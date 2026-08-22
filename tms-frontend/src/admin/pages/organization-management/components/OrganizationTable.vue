<template>
  <section class="organization-table-card">
    <header class="organization-table-card__toolbar">
      <div class="organization-table-card__primary-actions">
        <ElButton type="primary" size="small" @click="emit('add')">
          <ElIcon><Plus /></ElIcon>{{ t('organization.create') }}
        </ElButton>
      </div>
      <ElButton
        class="organization-table-card__refresh"
        size="small"
        :loading="loading"
        @click="emit('refresh')"
      >
        <ElIcon><RefreshRight /></ElIcon>{{ t('account.refresh') }}
      </ElButton>
    </header>

    <div ref="tableWrapRef" class="organization-table-card__table-wrap">
      <ElTable
        v-loading="loading"
        :data="tenants"
        row-key="id"
        height="100%"
        size="small"
        border
        highlight-current-row
      >
        <ElTableColumn type="selection" width="40" align="center" />
        <ElTableColumn :label="t('account.sequence')" width="54" align="center">
          <template #default="{ $index }">{{ (page - 1) * pageSize + $index + 1 }}</template>
        </ElTableColumn>
        <ElTableColumn :label="t('organization.code')" min-width="160" show-overflow-tooltip>
          <template #default="{ row }">
            <strong class="organization-code">{{ readTenant(row).code }}</strong>
          </template>
        </ElTableColumn>
        <ElTableColumn prop="name" :label="t('organization.name')" min-width="210" show-overflow-tooltip />
        <ElTableColumn :label="t('organization.type')" min-width="132" align="center">
          <template #default="{ row }">
            <ElTag
              size="small"
              effect="plain"
              :class="{ 'organization-type--headquarters': readTenant(row).type === 'HEADQUARTERS' }"
              :type="readTenant(row).type === 'FACTORY' ? 'success' : 'info'"
            >
              {{ typeLabel(readTenant(row).type) }}
            </ElTag>
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('organization.status')" width="92" align="center">
          <template #default="{ row }">
            <ElTag size="small" effect="plain" :type="readTenant(row).enabled ? 'success' : 'info'">
              {{ readTenant(row).enabled ? t('organization.enabled') : t('organization.disabled') }}
            </ElTag>
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('organization.createdAt')" width="162">
          <template #default="{ row }">{{ formatDate(readTenant(row).createdAt) }}</template>
        </ElTableColumn>
        <ElTableColumn
          :label="t('account.actions')"
          width="176"
          :fixed="fixRightColumn ? 'right' : false"
          header-align="center"
        >
          <template #default="{ row }">
            <div class="organization-row-actions">
              <ElButton type="primary" size="small" link @click="emit('edit', readTenant(row))">
                {{ t('account.edit') }}
              </ElButton>
              <ElButton
                :type="readTenant(row).enabled ? 'danger' : 'success'"
                size="small"
                link
                :disabled="saving"
                @click="emit('toggleStatus', readTenant(row))"
              >
                {{ readTenant(row).enabled ? t('organization.disable') : t('organization.enable') }}
              </ElButton>
              <ElButton
                v-if="readTenant(row).type === 'FACTORY'"
                type="danger"
                size="small"
                link
                :disabled="saving"
                @click="emit('delete', readTenant(row))"
              >
                {{ t('organization.delete') }}
              </ElButton>
            </div>
          </template>
        </ElTableColumn>
        <template #empty><ElEmpty :description="t('organization.empty')" /></template>
      </ElTable>
    </div>

    <footer class="organization-table-card__pagination">
      <span>{{ t('account.totalRecords', { count: total }) }}</span>
      <ElPagination
        small
        :current-page="page"
        :page-size="pageSize"
        :total="total"
        :page-sizes="[10, 20, 50, 100]"
        layout="sizes, prev, pager, next, jumper"
        background
        @update:current-page="emit('update:page', $event)"
        @update:page-size="emit('update:page-size', $event)"
      />
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useElementSize } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import {
  ElButton,
  ElEmpty,
  ElIcon,
  ElPagination,
  ElTable,
  ElTableColumn,
  ElTag,
} from 'element-plus'
import { Plus, RefreshRight } from '@element-plus/icons-vue'

import { useGlobalStore } from '../../../../app/stores/globalStore'
import type { IdentityTenant } from '../../../api/identityAdminApi'

defineProps<{
  tenants: IdentityTenant[]
  loading: boolean
  saving: boolean
  page: number
  pageSize: number
  total: number
}>()

const emit = defineEmits<{
  add: []
  edit: [tenant: IdentityTenant]
  toggleStatus: [tenant: IdentityTenant]
  delete: [tenant: IdentityTenant]
  refresh: []
  'update:page': [page: number]
  'update:page-size': [pageSize: number]
}>()

const { t } = useI18n()
const globalStore = useGlobalStore()
const tableWrapRef = ref<HTMLElement | null>(null)
const { width: tableWrapWidth } = useElementSize(tableWrapRef)
const fixRightColumn = computed(() => tableWrapWidth.value >= 1120)

function readTenant(value: unknown): IdentityTenant {
  return value as IdentityTenant
}

function typeLabel(type: string): string {
  return t(type === 'FACTORY' ? 'organization.types.factory' : 'organization.types.headquarters')
}

function formatDate(value: string): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat(globalStore.language === 'zh' ? 'zh-CN' : 'en-US', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date)
}
</script>

<style scoped>
.organization-table-card {
  width: 100%;
  height: 100%;
  min-height: 0;
  display: flex;
  flex: 1;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--el-border-color-lighter, #dfe6ef);
  border-radius: 12px;
  background: var(--el-bg-color, #fff);
}

.organization-table-card__toolbar {
  min-height: 48px;
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 12px;
  border-bottom: 1px solid var(--el-border-color-lighter, #edf0f4);
}

.organization-table-card__primary-actions { min-width: 0; display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.organization-table-card__toolbar .el-button { min-height: 30px; margin-left: 0; border-radius: 8px; font-weight: 550; }
.organization-table-card__refresh { flex: 0 0 auto; }

.organization-table-card__table-wrap {
  min-width: 0;
  min-height: 0;
  flex: 1;
  padding: 8px 12px 0;
  overflow: hidden;
}
.organization-table-card :deep(.el-table) { height: 100%; --el-table-header-bg-color: #f8fafc; }
.organization-table-card :deep(.el-table th.el-table__cell) { color: #415067; font-size: 11px; font-weight: 650; }
.organization-table-card :deep(.el-table td.el-table__cell) { color: #59677d; font-size: 11px; }
.organization-table-card :deep(.el-table .cell) { padding-inline: 8px; }
.organization-code { color: #4d5b70; font-family: "SFMono-Regular", Consolas, monospace; font-size: 11px; font-weight: 600; }
.organization-type--headquarters { --el-tag-bg-color: #f7efff; --el-tag-border-color: #dfc8ff; --el-tag-text-color: #8849d8; }

.organization-row-actions {
  width: 100%;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: nowrap;
  gap: 6px;
}
.organization-row-actions .el-button { margin-left: 0; padding-inline: 2px; white-space: nowrap; font-size: 11px; }

.organization-table-card__pagination {
  min-height: 50px;
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 16px;
  color: #68768a;
  font-size: 12px;
}

@media (max-width: 720px) {
  .organization-table-card { min-height: 520px; }
  .organization-table-card__toolbar { align-items: stretch; flex-direction: column; }
  .organization-table-card__toolbar .el-button { width: 100%; }
  .organization-table-card__table-wrap { padding-inline: 10px; }
  .organization-table-card__pagination {
    min-height: 80px;
    align-items: flex-start;
    flex-direction: column;
    padding: 12px;
  }
  .organization-table-card__pagination :deep(.el-pagination__sizes),
  .organization-table-card__pagination :deep(.el-pagination__jump) { display: none; }
  .organization-table-card__pagination :deep(.el-pagination) { max-width: 100%; flex-wrap: wrap; }
}
</style>
