<template>
  <div class="organization-page">
    <ElAlert
      v-if="errorMessage"
      :title="errorMessage"
      type="error"
      :closable="false"
      show-icon
    />

    <OrganizationOverview
      :total="tenants.length"
      :enabled-total="enabledTotal"
      :disabled-total="disabledTotal"
      :factory-total="factoryTotal"
      :loading="loading"
    />

    <div class="organization-page__tools">
      <OrganizationFilterBar
        v-model="filters"
        :loading="loading"
        @search="applyFilters"
        @reset="resetFilters"
      />

      <OrganizationTable
        :tenants="pagedTenants"
        :loading="loading"
        :page="page"
        :page-size="pageSize"
        :total="filteredTenants.length"
        :saving="saving"
        @add="openCreate"
        @edit="openEdit"
        @toggle-status="confirmStatusChange"
        @delete="confirmDelete"
        @refresh="loadTenants"
        @update:page="page = $event"
        @update:page-size="changePageSize"
      />
    </div>

    <OrganizationEditorDialog
      v-model:open="editor.open"
      :mode="editor.mode"
      :tenant="editor.tenant"
      :saving="saving"
      @submit="saveOrganization"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  ElAlert,
  ElMessage,
  ElMessageBox,
} from 'element-plus'

import { ControlPlaneHttpError } from '../../../shared/api/controlPlaneClient'
import {
  createIdentityTenant,
  deleteIdentityTenant,
  fetchIdentityTenants,
  updateIdentityTenant,
  updateIdentityTenantStatus,
  type IdentityTenant,
} from '../../api/identityAdminApi'
import OrganizationEditorDialog from './components/OrganizationEditorDialog.vue'
import OrganizationFilterBar from './components/OrganizationFilterBar.vue'
import OrganizationOverview from './components/OrganizationOverview.vue'
import OrganizationTable from './components/OrganizationTable.vue'
import type {
  OrganizationEditorMode,
  OrganizationEditorSubmission,
  OrganizationFilters,
} from './organizationManagementTypes'

defineOptions({ name: 'AdminOrganizationManagementPage' })

interface OrganizationEditorState {
  open: boolean
  mode: OrganizationEditorMode
  tenant: IdentityTenant | null
}

const { t } = useI18n()
const tenants = ref<IdentityTenant[]>([])
const loading = ref(false)
const saving = ref(false)
const errorMessage = ref('')
const page = ref(1)
const pageSize = ref(20)
const filters = ref<OrganizationFilters>({ keyword: '', enabled: '', type: '' })
const appliedFilters = reactive<OrganizationFilters>({ keyword: '', enabled: '', type: '' })
const editor = reactive<OrganizationEditorState>({ open: false, mode: 'create', tenant: null })
const enabledTotal = computed(() => tenants.value.filter((tenant) => tenant.enabled).length)
const disabledTotal = computed(() => tenants.value.length - enabledTotal.value)
const factoryTotal = computed(() => tenants.value.filter((tenant) => tenant.type === 'FACTORY').length)
const filteredTenants = computed(() => {
  const normalized = appliedFilters.keyword.trim().toLowerCase()
  return tenants.value.filter((tenant) => {
    if (normalized && !tenant.code.toLowerCase().includes(normalized) && !tenant.name.toLowerCase().includes(normalized)) return false
    if (appliedFilters.enabled && String(tenant.enabled) !== appliedFilters.enabled) return false
    if (appliedFilters.type && tenant.type !== appliedFilters.type) return false
    return true
  })
})
const pagedTenants = computed(() => {
  const start = (page.value - 1) * pageSize.value
  return filteredTenants.value.slice(start, start + pageSize.value)
})

async function loadTenants(): Promise<void> {
  loading.value = true
  errorMessage.value = ''
  try {
    tenants.value = await fetchIdentityTenants()
  } catch (error) {
    errorMessage.value = readError(error)
  } finally {
    loading.value = false
  }
}

function openCreate(): void {
  editor.mode = 'create'
  editor.tenant = null
  editor.open = true
}

function applyFilters(): void {
  Object.assign(appliedFilters, filters.value)
  page.value = 1
}

function resetFilters(): void {
  filters.value = { keyword: '', enabled: '', type: '' }
  Object.assign(appliedFilters, filters.value)
  page.value = 1
}

function changePageSize(nextPageSize: number): void {
  pageSize.value = nextPageSize
  page.value = 1
}

function openEdit(tenant: IdentityTenant): void {
  editor.mode = 'edit'
  editor.tenant = tenant
  editor.open = true
}

async function saveOrganization(submission: OrganizationEditorSubmission): Promise<void> {
  saving.value = true
  errorMessage.value = ''
  try {
    if (editor.mode === 'create') {
      await createIdentityTenant({
        code: submission.code,
        name: submission.name,
        type: submission.type,
      })
      ElMessage.success(t('organization.createSuccess'))
    } else if (editor.tenant) {
      await updateIdentityTenant(editor.tenant.id, {
        code: submission.code,
        name: submission.name,
        version: submission.version,
      })
      ElMessage.success(t('organization.updateSuccess'))
    }
    editor.open = false
    await loadTenants()
  } catch (error) {
    errorMessage.value = readError(error)
  } finally {
    saving.value = false
  }
}

async function confirmStatusChange(tenant: IdentityTenant): Promise<void> {
  try {
    await ElMessageBox.confirm(
      t(tenant.enabled ? 'organization.confirmDisable' : 'organization.confirmEnable', { name: tenant.name }),
      t('organization.status'),
      {
        confirmButtonText: t(tenant.enabled ? 'organization.disable' : 'organization.enable'),
        type: tenant.enabled ? 'warning' : 'info',
      },
    )
    saving.value = true
    errorMessage.value = ''
    await updateIdentityTenantStatus(tenant.id, !tenant.enabled, tenant.version)
    ElMessage.success(t('organization.statusSuccess'))
    await loadTenants()
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    errorMessage.value = readError(error)
  } finally {
    saving.value = false
  }
}

async function confirmDelete(tenant: IdentityTenant): Promise<void> {
  try {
    await ElMessageBox.confirm(
      t('organization.confirmDelete', { name: tenant.name }),
      t('organization.delete'),
      {
        confirmButtonText: t('organization.delete'),
        type: 'warning',
      },
    )
    saving.value = true
    errorMessage.value = ''
    await deleteIdentityTenant(tenant.id, tenant.version)
    ElMessage.success(t('organization.deleteSuccess'))
    await loadTenants()
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    errorMessage.value = readError(error)
  } finally {
    saving.value = false
  }
}

function readError(error: unknown): string {
  if (error instanceof ControlPlaneHttpError || error instanceof Error) return error.message
  return t('organization.requestFailed')
}

watch(
  () => filteredTenants.value.length,
  (count) => {
    const lastPage = Math.max(Math.ceil(count / pageSize.value), 1)
    if (page.value > lastPage) page.value = lastPage
  },
)

onMounted(() => {
  void loadTenants()
})
</script>

<style scoped>
.organization-page {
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

.organization-page > :deep(.el-alert),
.organization-page > :deep(.organization-overview) {
  flex: 0 0 auto;
}

.organization-page__tools {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 8px;
  overflow: hidden;
}

:global(html.dark) .organization-page { background: #111827; }

@media (max-width: 760px) {
  .organization-page {
    height: auto;
    min-height: 100%;
    padding: 12px;
    overflow: auto;
  }

  .organization-page__tools {
    min-height: 620px;
    flex: 0 0 auto;
    overflow: visible;
  }
}

@media (max-height: 720px) and (min-width: 761px) {
  .organization-page { overflow: auto; }

  .organization-page__tools {
    min-height: 520px;
    flex: 0 0 auto;
    overflow: visible;
  }
}
</style>
