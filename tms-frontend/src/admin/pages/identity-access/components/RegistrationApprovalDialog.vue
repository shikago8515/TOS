<template>
  <ElDialog v-model="open" :title="t('account.reviewRegistration')" width="min(560px, 94vw)" destroy-on-close>
    <div class="applicant-summary">
      <strong>{{ user?.displayName || user?.username }}</strong>
      <span>{{ user?.email }}</span>
    </div>

    <ElForm ref="formRef" :model="form" :rules="rules" label-position="top" size="large">
      <ElFormItem :label="t('account.approvalStatus')">
        <ElRadioGroup v-model="form.approved">
          <ElRadioButton :value="true">{{ t('account.approve') }}</ElRadioButton>
          <ElRadioButton :value="false">{{ t('account.reject') }}</ElRadioButton>
        </ElRadioGroup>
      </ElFormItem>

      <template v-if="form.approved">
        <ElFormItem :label="t('account.organization')" prop="tenantId">
          <ElSelect v-model="form.tenantId" filterable @change="syncRole">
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
            <ElOption v-for="role in allowedRoles" :key="role.code" :label="role.name" :value="role.code" />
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
            :placeholder="t('account.workspacePlaceholder')"
          >
            <ElOption
              v-for="workspace in workspaces"
              :key="workspace.code"
              :label="workspace.name"
              :value="workspace.code"
            />
          </ElSelect>
        </ElFormItem>
      </template>

      <ElFormItem :label="t('account.reason')" prop="reason">
        <ElInput v-model="form.reason" type="textarea" :rows="3" maxlength="255" show-word-limit />
      </ElFormItem>
    </ElForm>

    <template #footer>
      <ElButton @click="open = false">{{ t('account.cancel') }}</ElButton>
      <ElButton :type="form.approved ? 'primary' : 'danger'" :loading="saving" @click="submit">
        {{ form.approved ? t('account.approve') : t('account.reject') }}
      </ElButton>
    </template>
  </ElDialog>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  ElButton,
  ElDialog,
  ElForm,
  ElFormItem,
  ElInput,
  ElOption,
  ElRadioButton,
  ElRadioGroup,
  ElSelect,
  type FormInstance,
  type FormRules,
} from 'element-plus'

import type { TosRoleCode } from '../../../../domain/accessControl'
import type { IdentityUser } from '../../../../features/auth/authTypes'
import type { IdentityRole, IdentityTenant, IdentityWorkspace } from '../../../api/identityAdminApi'
import type { AccountApprovalSubmission } from '../identityAccessTypes'
import {
  getAllowedRolesForTenant,
  getDefaultRoleForTenant,
  isFactoryTenant,
} from '../accountRoleRules'

interface ApprovalFormModel {
  approved: boolean
  tenantId: string
  roleCode: TosRoleCode | ''
  workspaceCodes: string[]
  reason: string
}

const props = defineProps<{
  user: IdentityUser | null
  tenants: IdentityTenant[]
  roles: IdentityRole[]
  workspaces: IdentityWorkspace[]
  saving: boolean
}>()
const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{
  submit: [submission: AccountApprovalSubmission]
}>()
const { t } = useI18n()
const formRef = ref<FormInstance>()
const form = reactive<ApprovalFormModel>({
  approved: true,
  tenantId: '',
  roleCode: '',
  workspaceCodes: [],
  reason: '',
})
const selectedTenant = computed(() => props.tenants.find((tenant) => tenant.id === form.tenantId))
const isFactory = computed(() => isFactoryTenant(selectedTenant.value))
const allowedRoles = computed(() => getAllowedRolesForTenant(selectedTenant.value, props.roles))
const rules = computed<FormRules<ApprovalFormModel>>(() => ({
  tenantId: form.approved ? [{ required: true, message: t('account.tenantRequired'), trigger: 'change' }] : [],
  roleCode: form.approved ? [{ required: true, message: t('account.role'), trigger: 'change' }] : [],
  reason: !form.approved ? [{ required: true, message: t('account.reason'), trigger: 'blur' }] : [],
}))

function resetForm(): void {
  form.approved = true
  form.tenantId = props.tenants[0]?.id || ''
  form.roleCode = getDefaultRoleForTenant(selectedTenant.value)
  form.workspaceCodes = []
  form.reason = ''
}

function syncRole(): void {
  form.roleCode = getDefaultRoleForTenant(selectedTenant.value)
  if (isFactory.value) {
    form.workspaceCodes = []
  }
}

async function submit(): Promise<void> {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid || (form.approved && !form.roleCode)) return
  emit('submit', {
    approved: form.approved,
    tenantId: form.approved ? form.tenantId : '',
    roleCodes: form.approved && form.roleCode ? [form.roleCode] : [],
    workspaceCodes: form.approved && !isFactory.value ? [...form.workspaceCodes] : [],
    reason: form.reason.trim(),
  })
}

watch(open, (value) => {
  if (value) resetForm()
})
</script>

<style scoped>
.applicant-summary {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 20px;
  padding: 14px 16px;
  border-radius: 10px;
  background: var(--el-fill-color-light, #f4f7f7);
}

.applicant-summary span { color: var(--el-text-color-secondary, #64748b); }
:deep(.el-select) { width: 100%; }
</style>
