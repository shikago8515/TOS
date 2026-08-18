<template>
  <div class="account-page">
    <ElAlert
      v-if="errorMessage"
      :title="errorMessage"
      type="error"
      :closable="false"
      show-icon
    />

    <template v-if="activeSection === 'accounts'">
      <AdminOverview
        :account-total="accountTotal"
        :enabled-total="enabledTotal"
        :disabled-total="disabledTotal"
        :pending-total="pendingTotal"
        :loading="overviewLoading"
      />

      <div class="account-page__account-tools">
        <AccountFilterBar
          :model-value="filters"
          :tenants="tenants"
          :roles="roles"
          :loading="loading"
          @search="search"
          @reset="resetFilters"
        />

        <UserTable
          :users="users"
          :roles="roles"
          :workspaces="workspaces"
          :loading="loading"
          :page="page"
          :page-size="pageSize"
          :total="total"
          @approve="approvalUser = $event"
          @edit="openEditUser"
          @reset-password="resetUser = $event"
          @toggle-status="confirmStatusChange"
          @refresh="refreshAll"
          @add-user="openCreateUser"
          @show-permissions="activeSection = 'permissions'"
          @update:page="changePage"
          @update:page-size="changePageSize"
        />
      </div>
    </template>

    <section v-else class="account-page__permissions">
      <header class="account-page__permissions-header">
        <ElButton text @click="activeSection = 'accounts'">
          <ElIcon><ArrowLeft /></ElIcon>{{ t('account.sections.accounts') }}
        </ElButton>
        <h2>{{ t('account.sections.permissions') }}</h2>
      </header>
      <RolePermissionMatrix :roles="roles" :loading="referenceLoading" />
    </section>

    <UserEditorDrawer
      v-model:open="editor.open"
      :mode="editor.mode"
      :user="editor.user"
      :tenants="tenants"
      :roles="roles"
      :workspaces="workspaces"
      :saving="saving"
      :reference-loading="referenceLoading"
      @submit="saveUser"
    />
    <PasswordResetDialog
      v-model:open="resetDialogOpen"
      :user="resetUser"
      :saving="saving"
      @submit="resetPassword"
    />
    <RegistrationApprovalDialog
      v-model:open="approvalDialogOpen"
      :user="approvalUser"
      :tenants="tenants"
      :roles="roles"
      :workspaces="workspaces"
      :saving="saving"
      @submit="submitApproval"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElAlert, ElButton, ElIcon, ElMessageBox } from 'element-plus'
import { ArrowLeft } from '@element-plus/icons-vue'

import type { IdentityUser } from '../../../features/auth/authTypes'
import AccountFilterBar from './components/AccountFilterBar.vue'
import AdminOverview from './components/AdminOverview.vue'
import PasswordResetDialog from './components/PasswordResetDialog.vue'
import RegistrationApprovalDialog from './components/RegistrationApprovalDialog.vue'
import RolePermissionMatrix from './components/RolePermissionMatrix.vue'
import UserEditorDrawer from './components/UserEditorDrawer.vue'
import UserTable from './components/UserTable.vue'
import { useIdentityAccess } from './composables/useIdentityAccess'

defineOptions({ name: 'AdminIdentityAccessPage' })

const { t } = useI18n()
const {
  accountTotal,
  approvalUser,
  changeStatus,
  disabledTotal,
  editor,
  enabledTotal,
  errorMessage,
  filters,
  initialize,
  loadUsers,
  loading,
  openCreateUser,
  openEditUser,
  overviewLoading,
  page,
  pageSize,
  pendingTotal,
  referenceLoading,
  refreshAll,
  resetFilters,
  resetPassword,
  resetUser,
  roles,
  saveUser,
  saving,
  search,
  submitApproval,
  tenants,
  total,
  users,
  workspaces,
} = useIdentityAccess()

const activeSection = ref<'accounts' | 'permissions'>('accounts')

const resetDialogOpen = computed({
  get: () => Boolean(resetUser.value),
  set: (value: boolean) => {
    if (!value) resetUser.value = null
  },
})
const approvalDialogOpen = computed({
  get: () => Boolean(approvalUser.value),
  set: (value: boolean) => {
    if (!value) approvalUser.value = null
  },
})

async function confirmStatusChange(user: IdentityUser): Promise<void> {
  const messageKey = user.enabled ? 'account.confirmDisable' : 'account.confirmEnable'
  try {
    await ElMessageBox.confirm(
      t(messageKey, { name: user.displayName || user.username }),
      t('account.status'),
      { confirmButtonText: t(user.enabled ? 'account.disable' : 'account.enable') },
    )
    await changeStatus(user)
  } catch (_error) {
    // Dismissed confirmations and API errors leave the current table state intact.
  }
}

async function changePage(nextPage: number): Promise<void> {
  page.value = nextPage
  await loadUsers()
}

async function changePageSize(nextPageSize: number): Promise<void> {
  pageSize.value = nextPageSize
  page.value = 1
  await loadUsers()
}

onMounted(() => {
  void initialize()
})
</script>

<style scoped>
.account-page {
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px 20px 20px;
  overflow: hidden;
  background: #f7f9fc;
}

.account-page > :deep(.el-alert),
.account-page > :deep(.admin-overview) {
  flex: 0 0 auto;
}

.account-page__account-tools {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 8px;
  overflow: hidden;
}

.account-page__permissions {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.account-page__permissions-header {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  border: 1px solid #e1e8f2;
  border-radius: 10px;
  background: var(--el-bg-color, #fff);
}

.account-page__permissions-header h2 {
  margin: 0;
  color: var(--el-text-color-primary, #172033);
  font-size: 17px;
}

:global(html.dark) .account-page {
  background: #111827;
}

:global(html.dark) .account-page__permissions-header {
  border-color: #2e3a4e;
  background: #182235;
}

@media (max-width: 760px) {
  .account-page {
    height: auto;
    min-height: 100%;
    padding: 12px;
    overflow: auto;
  }

  .account-page__account-tools {
    min-height: 620px;
    flex: 0 0 auto;
    overflow: visible;
  }
}

@media (max-height: 720px) and (min-width: 761px) {
  .account-page { overflow: auto; }

  .account-page__account-tools {
    min-height: 520px;
    flex: 0 0 auto;
    overflow: visible;
  }
}
</style>
