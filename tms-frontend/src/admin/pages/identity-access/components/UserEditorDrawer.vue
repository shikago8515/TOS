<template>
  <ElDrawer
    v-model="open"
    :title="mode === 'create' ? t('account.addUser') : t('account.editUser')"
    size="min(520px, 94vw)"
    destroy-on-close
  >
    <ElAlert
      class="role-boundary-alert"
      :title="isFactory ? t('account.factoryHint') : t('account.headquartersHint')"
      type="info"
      :closable="false"
      show-icon
    />

    <ElForm ref="formRef" :model="form" :rules="rules" label-position="top" size="large">
      <div class="form-grid">
        <ElFormItem :label="t('account.username')" prop="username">
          <ElInput v-model="form.username" autocomplete="off" maxlength="64" />
        </ElFormItem>
        <ElFormItem :label="t('account.displayName')" prop="displayName">
          <ElInput v-model="form.displayName" autocomplete="off" maxlength="96" />
        </ElFormItem>
      </div>

      <ElFormItem :label="t('account.email')" prop="email">
        <ElInput v-model="form.email" type="email" autocomplete="email" maxlength="254" />
      </ElFormItem>

      <ElFormItem :label="t('account.organization')" prop="tenantId">
        <ElSelect
          v-model="form.tenantId"
          filterable
          :loading="referenceLoading"
          :placeholder="t('organization.selectPlaceholder')"
          :no-data-text="t('organization.selectEmpty')"
          @change="syncRoleWithTenant"
        >
          <ElOption
            v-for="tenant in tenants"
            :key="tenant.id"
            :label="`${tenant.name} (${tenant.code})`"
            :value="tenant.id"
          />
        </ElSelect>
      </ElFormItem>

      <ElFormItem :label="t('account.role')" prop="roleCode">
        <ElSelect v-model="form.roleCode" :disabled="!form.tenantId">
          <ElOption
            v-for="role in allowedRoles"
            :key="role.code"
            :label="role.name"
            :value="role.code"
          />
        </ElSelect>
      </ElFormItem>

      <ElFormItem v-if="!isFactory" :label="t('account.workspaces')" prop="workspaceCodes">
        <ElSelect
          v-model="form.workspaceCodes"
          multiple
          filterable
          collapse-tags
          collapse-tags-tooltip
          :max-collapse-tags="3"
          :loading="referenceLoading"
          :placeholder="t('account.workspacePlaceholder')"
          :no-data-text="t('account.workspaceEmpty')"
        >
          <ElOption
            v-for="workspace in workspaces"
            :key="workspace.code"
            :label="workspace.name"
            :value="workspace.code"
          />
        </ElSelect>
        <p class="form-hint">{{ t('account.workspaceHint') }}</p>
      </ElFormItem>

      <ElFormItem
        v-if="mode === 'create'"
        :label="t('account.initialPassword')"
        prop="initialPassword"
      >
        <ElInput
          v-model="form.initialPassword"
          type="password"
          autocomplete="new-password"
          show-password
        >
          <template #append>
            <ElButton @click="form.initialPassword = generateTemporaryPassword()">
              {{ t('account.generate') }}
            </ElButton>
          </template>
        </ElInput>
        <p class="form-hint">{{ t('account.passwordPolicy') }}</p>
      </ElFormItem>
    </ElForm>

    <template #footer>
      <ElButton @click="open = false">{{ t('account.cancel') }}</ElButton>
      <ElButton type="primary" :loading="saving" @click="submit">{{ t('account.save') }}</ElButton>
    </template>
  </ElDrawer>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  ElAlert,
  ElButton,
  ElDrawer,
  ElForm,
  ElFormItem,
  ElInput,
  ElOption,
  ElSelect,
  type FormInstance,
  type FormRules,
} from 'element-plus'

import type { TosRoleCode } from '../../../../domain/accessControl'
import type { IdentityUser } from '../../../../features/auth/authTypes'
import type {
  IdentityRole,
  IdentityTenant,
  IdentityWorkspace,
} from '../../../api/identityAdminApi'
import type {
  AccountEditorMode,
  AccountEditorSubmission,
} from '../identityAccessTypes'
import {
  getAllowedRolesForTenant,
  getDefaultRoleForTenant,
  isFactoryTenant,
  roleSelectionMatchesTenant,
} from '../accountRoleRules'
import { generateTemporaryPassword, isValidTemporaryPassword } from '../temporaryPassword'
import { isValidEmail } from '../../../../shared/validation/emailValidation'

interface EditorFormModel {
  username: string
  email: string
  displayName: string
  tenantId: string
  roleCode: TosRoleCode | ''
  workspaceCodes: string[]
  initialPassword: string
  version: number
}

const props = defineProps<{
  mode: AccountEditorMode
  user: IdentityUser | null
  tenants: IdentityTenant[]
  roles: IdentityRole[]
  workspaces: IdentityWorkspace[]
  saving: boolean
  referenceLoading: boolean
}>()

const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{
  submit: [submission: AccountEditorSubmission]
}>()

const { t } = useI18n()
const formRef = ref<FormInstance>()
const form = reactive<EditorFormModel>({
  username: '',
  email: '',
  displayName: '',
  tenantId: '',
  roleCode: '',
  workspaceCodes: [],
  initialPassword: '',
  version: 0,
})

const selectedTenant = computed(() => props.tenants.find((tenant) => tenant.id === form.tenantId))
const isFactory = computed(() => isFactoryTenant(selectedTenant.value))
const allowedRoles = computed(() => getAllowedRolesForTenant(selectedTenant.value, props.roles))
const rules = computed<FormRules<EditorFormModel>>(() => ({
  username: [
    { required: true, message: t('account.username'), trigger: 'blur' },
    { min: 2, max: 64, message: t('account.username'), trigger: 'blur' },
  ],
  displayName: [{ required: true, message: t('account.displayName'), trigger: 'blur' }],
  email: [{
    validator: (_rule, value: string, callback) => {
      callback(isValidEmail(value) ? undefined : new Error(t('account.email')))
    },
    trigger: 'blur',
  }],
  tenantId: [{ required: true, message: t('account.tenantRequired'), trigger: 'change' }],
  roleCode: [
    {
      validator: (_rule, value: TosRoleCode | '', callback) => {
        const valid = value
          ? roleSelectionMatchesTenant(selectedTenant.value, [value])
          : false
        callback(valid ? undefined : new Error(t('account.role')))
      },
      trigger: 'change',
    },
  ],
  initialPassword: props.mode === 'create'
    ? [{
        validator: (_rule, value: string, callback) => {
          callback(isValidTemporaryPassword(value) ? undefined : new Error(t('account.passwordPolicy')))
        },
        trigger: 'blur',
      }]
    : [],
}))

function syncForm(): void {
  const firstTenant = props.tenants[0]
  form.username = props.user?.username || ''
  form.email = props.user?.email || ''
  form.displayName = props.user?.displayName || ''
  form.tenantId = props.user?.tenantId || firstTenant?.id || ''
  form.roleCode = props.user?.roleCodes[0] || getDefaultRoleForTenant(
    props.tenants.find((tenant) => tenant.id === form.tenantId),
  )
  form.workspaceCodes = [...(props.user?.workspaceCodes ?? [])]
  form.initialPassword = props.mode === 'create' ? generateTemporaryPassword() : ''
  form.version = props.user?.version || 0
  syncRoleWithTenant(false)
}

function syncRoleWithTenant(force = true): void {
  if (isFactory.value) {
    form.workspaceCodes = []
  }
  const currentAllowed = allowedRoles.value.some((role) => role.code === form.roleCode)
  if (force || !currentAllowed) {
    form.roleCode = getDefaultRoleForTenant(selectedTenant.value)
  }
}

async function submit(): Promise<void> {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid || !form.roleCode) return
  emit('submit', {
    username: form.username.trim(),
    email: form.email.trim().toLowerCase(),
    displayName: form.displayName.trim(),
    tenantId: form.tenantId,
    roleCodes: [form.roleCode],
    workspaceCodes: isFactory.value ? [] : [...form.workspaceCodes],
    initialPassword: form.initialPassword,
    version: form.version,
  })
}

watch(
  () => [open.value, props.user?.id, props.tenants.length, props.roles.length],
  ([isOpen]) => {
    if (isOpen) syncForm()
  },
  { immediate: true },
)
</script>

<style scoped>
.role-boundary-alert { margin-bottom: 20px; }
.form-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.form-hint { margin: 7px 0 0; color: var(--el-text-color-secondary, #64748b); font-size: 12px; line-height: 1.5; }
:deep(.el-select) { width: 100%; }

@media (max-width: 560px) {
  .form-grid { grid-template-columns: 1fr; gap: 0; }
}
</style>
