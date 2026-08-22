<template>
  <section class="user-table-card">
    <header class="user-table-card__toolbar">
      <div class="user-table-card__primary-actions">
        <ElButton type="primary" size="small" @click="emit('addUser')">
          <ElIcon><Plus /></ElIcon>
          {{ t('account.addUser') }}
        </ElButton>
        <ElButton size="small" @click="emit('showPermissions')">
          <ElIcon><Setting /></ElIcon>
          {{ t('account.sections.permissions') }}
        </ElButton>
      </div>
      <ElButton class="user-table-card__refresh" size="small" @click="emit('refresh')">
        <ElIcon><RefreshRight /></ElIcon>
        {{ t('account.refresh') }}
      </ElButton>
    </header>

    <div ref="tableWrapRef" class="user-table-card__table-wrap">
      <ElTable
        v-loading="loading"
        :data="users"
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
        <ElTableColumn :label="t('account.displayName')" min-width="116" show-overflow-tooltip>
          <template #default="{ row }">
            <strong class="user-name">{{ readUser(row).displayName || readUser(row).username }}</strong>
          </template>
        </ElTableColumn>
        <ElTableColumn prop="email" :label="t('account.enterpriseEmail')" min-width="188" show-overflow-tooltip>
          <template #default="{ row }">{{ readUser(row).email || '—' }}</template>
        </ElTableColumn>
        <ElTableColumn :label="t('account.role')" min-width="132" align="center">
          <template #default="{ row }">
            <div class="role-tags">
              <ElTag
                v-for="role in readUser(row).roleCodes"
                :key="role"
                size="small"
                effect="plain"
                :class="{ 'role-tag--admin': role === 'PLATFORM_ADMIN' }"
              >
                {{ roleLabel(role) }}
              </ElTag>
              <span v-if="readUser(row).roleCodes.length === 0">—</span>
            </div>
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('account.workspaces')" min-width="132" align="center">
          <template #default="{ row }">
            <div class="workspace-tags">
              <ElTag
                v-for="workspaceCode in readUser(row).workspaceCodes"
                :key="workspaceCode"
                size="small"
                effect="plain"
                type="info"
              >
                {{ workspaceLabel(workspaceCode) }}
              </ElTag>
              <span v-if="readUser(row).workspaceCodes.length === 0">—</span>
            </div>
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('account.status')" width="86" align="center">
          <template #default="{ row }">
            <ElTag :type="accountState(readUser(row)).type" size="small" effect="plain">
              {{ accountState(readUser(row)).label }}
            </ElTag>
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('account.lastLoginAt')" width="148" sortable="custom">
          <template #default="{ row }">
            {{ readUser(row).lastLoginAt ? formatDate(readUser(row).lastLoginAt) : t('account.neverLoggedIn') }}
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('account.createdAt')" width="148" sortable="custom">
          <template #default="{ row }">
            {{ readUser(row).createdAt ? formatDate(readUser(row).createdAt) : '—' }}
          </template>
        </ElTableColumn>
        <ElTableColumn
          prop="tenantName"
          :label="t('account.organization')"
          width="106"
          :fixed="fixRightColumns ? 'right' : false"
          align="center"
          show-overflow-tooltip
        >
          <template #default="{ row }">{{ readUser(row).tenantName || '—' }}</template>
        </ElTableColumn>
        <ElTableColumn
          :label="t('account.actions')"
          width="176"
          :fixed="fixRightColumns ? 'right' : false"
          header-align="center"
        >
          <template #default="{ row }">
            <div class="row-actions">
              <ElButton
                v-if="readUser(row).status === 'PENDING'"
                type="primary"
                size="small"
                link
                @click="emit('approve', readUser(row))"
              >
                {{ t('account.review') }}
              </ElButton>
              <template v-if="readUser(row).status === 'ACTIVE'">
                <ElButton type="primary" size="small" link @click="emit('edit', readUser(row))">
                  {{ t('account.edit') }}
                </ElButton>
                <ElButton size="small" link @click="emit('resetPassword', readUser(row))">
                  {{ t('account.resetPassword') }}
                </ElButton>
                <ElButton
                  :type="readUser(row).enabled ? 'danger' : 'success'"
                  size="small"
                  link
                  @click="emit('toggleStatus', readUser(row))"
                >
                  {{ readUser(row).enabled ? t('account.disable') : t('account.enable') }}
                </ElButton>
              </template>
            </div>
          </template>
        </ElTableColumn>
        <template #empty><ElEmpty :description="t('account.noData')" /></template>
      </ElTable>
    </div>

    <footer class="user-table-card__pagination">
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
import { Plus, RefreshRight, Setting } from '@element-plus/icons-vue'

import { useGlobalStore } from '../../../../app/stores/globalStore'
import type { IdentityUser } from '../../../../features/auth/authTypes'
import type { IdentityRole, IdentityWorkspace } from '../../../api/identityAdminApi'

const props = defineProps<{
  users: IdentityUser[]
  roles: IdentityRole[]
  workspaces: IdentityWorkspace[]
  loading: boolean
  page: number
  pageSize: number
  total: number
}>()

const emit = defineEmits<{
  approve: [user: IdentityUser]
  edit: [user: IdentityUser]
  resetPassword: [user: IdentityUser]
  toggleStatus: [user: IdentityUser]
  refresh: []
  addUser: []
  showPermissions: []
  'update:page': [page: number]
  'update:page-size': [pageSize: number]
}>()

const { t } = useI18n()
const globalStore = useGlobalStore()
const tableWrapRef = ref<HTMLElement | null>(null)
const { width: tableWrapWidth } = useElementSize(tableWrapRef)
const fixRightColumns = computed(() => tableWrapWidth.value >= 1380)

function readUser(value: unknown): IdentityUser {
  return value as IdentityUser
}

function roleLabel(code: string): string {
  return props.roles.find((role) => role.code === code)?.name || code
}

function workspaceLabel(code: string): string {
  return props.workspaces.find((workspace) => workspace.code === code)?.name || code
}

function accountState(user: IdentityUser): { label: string; type: 'warning' | 'success' | 'danger' | 'info' } {
  if (user.status === 'PENDING') return { label: t('account.userStatus.pending'), type: 'warning' }
  if (user.status === 'REJECTED') return { label: t('account.userStatus.rejected'), type: 'danger' }
  return user.enabled
    ? { label: t('account.enabled'), type: 'success' }
    : { label: t('account.disabled'), type: 'info' }
}

function formatDate(value: string): string {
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
.user-table-card {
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

.user-table-card__toolbar {
  min-height: 48px;
  display: flex;
  flex: 0 0 auto;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  padding: 7px 12px;
  border-bottom: 1px solid var(--el-border-color-lighter, #edf0f4);
}

.user-table-card__primary-actions {
  min-width: 0;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.user-table-card__toolbar .el-button {
  min-height: 30px;
  margin-left: 0;
  border-radius: 8px;
  font-weight: 550;
}

.user-table-card__refresh { flex: 0 0 auto; }

.user-table-card__table-wrap {
  min-width: 0;
  min-height: 0;
  flex: 1;
  padding: 8px 12px 0;
  overflow: hidden;
}
.user-table-card :deep(.el-table) { height: 100%; --el-table-header-bg-color: #f8fafc; }
.user-table-card :deep(.el-table th.el-table__cell) { color: #415067; font-size: 11px; font-weight: 650; }
.user-table-card :deep(.el-table td.el-table__cell) { color: #59677d; font-size: 11px; }
.user-table-card :deep(.el-table .cell) { padding-inline: 8px; }
.user-name { color: #4d5b70; font-weight: 550; }
.role-tags { display: flex; justify-content: center; flex-wrap: wrap; gap: 5px; }
.workspace-tags { display: flex; justify-content: center; flex-wrap: wrap; gap: 5px; }
.role-tag--admin { --el-tag-bg-color: #f7efff; --el-tag-border-color: #dfc8ff; --el-tag-text-color: #8849d8; }
.row-actions {
  width: 100%;
  box-sizing: border-box;
  display: flex;
  justify-content: center;
  align-items: center;
  flex-wrap: nowrap;
  gap: 6px;
}
.row-actions .el-button { margin-left: 0; padding-inline: 2px; white-space: nowrap; font-size: 11px; }

.user-table-card__pagination {
  min-height: 50px;
  display: flex;
  flex: 0 0 auto;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding: 0 16px;
  color: #68768a;
  font-size: 12px;
}

@media (max-width: 900px) {
  .user-table-card__toolbar {
    align-items: stretch;
    flex-direction: column;
  }

  .user-table-card__primary-actions {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .user-table-card__toolbar .el-button { width: 100%; }
}

@media (max-width: 720px) {
  .user-table-card { min-height: 520px; }
  .user-table-card__primary-actions { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .user-table-card__table-wrap { padding-inline: 10px; }
  .user-table-card__pagination {
    min-height: 80px;
    align-items: flex-start;
    flex-direction: column;
    padding: 12px;
  }
  .user-table-card__pagination :deep(.el-pagination__sizes),
  .user-table-card__pagination :deep(.el-pagination__jump) { display: none; }
  .user-table-card__pagination :deep(.el-pagination) { max-width: 100%; flex-wrap: wrap; }
}

@media (max-width: 480px) {
  .user-table-card__primary-actions { grid-template-columns: 1fr; }
}
</style>
