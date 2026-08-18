import { reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { useI18n } from 'vue-i18n'

import type { IdentityUser } from '../../../../features/auth/authTypes'
import {
  approveIdentityUser,
  createIdentityUser,
  fetchIdentityRoles,
  fetchIdentityTenants,
  fetchIdentityUsers,
  fetchIdentityWorkspaces,
  resetIdentityUserPassword,
  updateIdentityUser,
  updateIdentityUserStatus,
  type IdentityRole,
  type IdentityTenant,
  type IdentityWorkspace,
} from '../../../api/identityAdminApi'
import { ControlPlaneHttpError } from '../../../../shared/api/controlPlaneClient'
import type {
  AccountEditorState,
  AccountEditorSubmission,
  AccountApprovalSubmission,
  AccountFilters,
} from '../identityAccessTypes'

export function useIdentityAccess() {
  const { t } = useI18n()
  const users = ref<IdentityUser[]>([])
  const tenants = ref<IdentityTenant[]>([])
  const roles = ref<IdentityRole[]>([])
  const workspaces = ref<IdentityWorkspace[]>([])
  const loading = ref(false)
  const overviewLoading = ref(false)
  const referenceLoading = ref(false)
  const saving = ref(false)
  const errorMessage = ref('')
  const page = ref(1)
  const pageSize = ref(20)
  const total = ref(0)
  const accountTotal = ref(0)
  const enabledTotal = ref(0)
  const disabledTotal = ref(0)
  const pendingTotal = ref(0)
  const editor = reactive<AccountEditorState>({ open: false, mode: 'create', user: null })
  const resetUser = ref<IdentityUser | null>(null)
  const approvalUser = ref<IdentityUser | null>(null)

  const filters = reactive<AccountFilters>({
    keyword: '',
    tenantId: '',
    roleCode: '',
    enabled: '',
    status: '',
  })

  async function initialize(): Promise<void> {
    await Promise.all([loadReferenceData(), loadUsers(), loadOverview()])
  }

  async function refreshAll(): Promise<void> {
    await Promise.all([loadReferenceData(), loadUsers(), loadOverview()])
  }

  async function loadOverview(): Promise<void> {
    overviewLoading.value = true
    try {
      const [allAccounts, enabledAccounts, disabledAccounts, pendingAccounts] = await Promise.all([
        fetchIdentityUsers({ page: 1, pageSize: 1 }),
        fetchIdentityUsers({ enabled: true, status: 'ACTIVE', page: 1, pageSize: 1 }),
        fetchIdentityUsers({ enabled: false, status: 'ACTIVE', page: 1, pageSize: 1 }),
        fetchIdentityUsers({ status: 'PENDING', page: 1, pageSize: 1 }),
      ])
      accountTotal.value = allAccounts.total
      enabledTotal.value = enabledAccounts.total
      disabledTotal.value = disabledAccounts.total
      pendingTotal.value = pendingAccounts.total
    } catch (error) {
      errorMessage.value = readError(error)
    } finally {
      overviewLoading.value = false
    }
  }

  async function loadReferenceData(): Promise<void> {
    referenceLoading.value = true
    errorMessage.value = ''
    try {
      const [tenantItems, roleItems, workspaceItems] = await Promise.all([
        fetchIdentityTenants(),
        fetchIdentityRoles(),
        fetchIdentityWorkspaces(),
      ])
      tenants.value = tenantItems.filter((tenant) => tenant.enabled)
      roles.value = roleItems
      workspaces.value = workspaceItems
    } catch (error) {
      errorMessage.value = readError(error)
    } finally {
      referenceLoading.value = false
    }
  }

  async function loadUsers(): Promise<void> {
    loading.value = true
    errorMessage.value = ''
    try {
      const result = await fetchIdentityUsers({
        keyword: filters.keyword,
        tenantId: filters.tenantId,
        roleCode: filters.roleCode,
        enabled: filters.enabled === '' ? undefined : filters.enabled === 'true',
        status: filters.status,
        page: page.value,
        pageSize: pageSize.value,
      })
      users.value = result.items
      total.value = result.total
      page.value = result.page
      pageSize.value = result.pageSize
    } catch (error) {
      errorMessage.value = readError(error)
    } finally {
      loading.value = false
    }
  }

  async function search(): Promise<void> {
    page.value = 1
    await loadUsers()
  }

  async function resetFilters(): Promise<void> {
    filters.keyword = ''
    filters.tenantId = ''
    filters.roleCode = ''
    filters.enabled = ''
    filters.status = ''
    await search()
  }

  function openCreateUser(): void {
    editor.mode = 'create'
    editor.user = null
    editor.open = true
  }

  function openEditUser(user: IdentityUser): void {
    editor.mode = 'edit'
    editor.user = user
    editor.open = true
  }

  async function saveUser(submission: AccountEditorSubmission): Promise<void> {
    saving.value = true
    errorMessage.value = ''
    try {
      if (editor.mode === 'create') {
        await createIdentityUser({
          username: submission.username.trim(),
          email: submission.email.trim().toLowerCase(),
          displayName: submission.displayName.trim(),
          tenantId: submission.tenantId,
          roleCodes: submission.roleCodes,
          workspaceCodes: submission.workspaceCodes,
          initialPassword: submission.initialPassword,
        })
        ElMessage.success(t('account.createSuccess'))
      } else if (editor.user) {
        await updateIdentityUser(editor.user.id, {
          username: submission.username.trim(),
          email: submission.email.trim().toLowerCase(),
          displayName: submission.displayName.trim(),
          tenantId: submission.tenantId,
          roleCodes: submission.roleCodes,
          workspaceCodes: submission.workspaceCodes,
          version: submission.version,
        })
        ElMessage.success(t('account.updateSuccess'))
      }
      editor.open = false
      await Promise.all([loadUsers(), loadOverview()])
    } catch (error) {
      errorMessage.value = readError(error)
      throw error
    } finally {
      saving.value = false
    }
  }

  async function changeStatus(user: IdentityUser): Promise<void> {
    saving.value = true
    errorMessage.value = ''
    try {
      await updateIdentityUserStatus(user.id, !user.enabled, user.version)
      ElMessage.success(t('account.statusUpdated'))
      await loadUsers()
    } catch (error) {
      errorMessage.value = readError(error)
      throw error
    } finally {
      saving.value = false
    }
  }

  async function resetPassword(temporaryPassword: string): Promise<void> {
    if (!resetUser.value) return
    saving.value = true
    errorMessage.value = ''
    try {
      await resetIdentityUserPassword(
        resetUser.value.id,
        temporaryPassword,
        resetUser.value.version,
      )
      ElMessage.success(t('account.resetSuccess'))
      resetUser.value = null
      await loadUsers()
    } catch (error) {
      errorMessage.value = readError(error)
      throw error
    } finally {
      saving.value = false
    }
  }

  async function submitApproval(submission: AccountApprovalSubmission): Promise<void> {
    if (!approvalUser.value) return
    saving.value = true
    errorMessage.value = ''
    try {
      await approveIdentityUser(approvalUser.value.id, {
        ...submission,
        version: approvalUser.value.version,
      })
      ElMessage.success(t(submission.approved ? 'account.approvalSuccess' : 'account.rejectionSuccess'))
      approvalUser.value = null
      await Promise.all([loadUsers(), loadOverview()])
    } catch (error) {
      errorMessage.value = readError(error)
      throw error
    } finally {
      saving.value = false
    }
  }

  function readError(error: unknown): string {
    if (error instanceof ControlPlaneHttpError || error instanceof Error) return error.message
    return '账号服务请求失败，请稍后重试。'
  }

  return {
    accountTotal,
    approvalUser,
    changeStatus,
    disabledTotal,
    editor,
    enabledTotal,
    errorMessage,
    filters,
    initialize,
    loadOverview,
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
  }
}
