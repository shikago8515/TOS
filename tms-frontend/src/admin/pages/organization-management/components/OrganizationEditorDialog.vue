<template>
  <ElDrawer
    v-model="open"
    :title="mode === 'create' ? t('organization.create') : t('organization.edit')"
    size="min(520px, 94vw)"
    destroy-on-close
  >
    <ElAlert
      class="organization-editor__alert"
      :title="typeHint"
      type="info"
      :closable="false"
      show-icon
    />

    <ElForm ref="formRef" :model="form" :rules="rules" label-position="top" size="large">
      <ElFormItem :label="t('organization.code')" prop="code">
        <ElInput v-model="form.code" maxlength="64" autocomplete="off" />
      </ElFormItem>
      <ElFormItem :label="t('organization.name')" prop="name">
        <ElInput v-model="form.name" maxlength="128" autocomplete="off" />
      </ElFormItem>
      <ElFormItem :label="t('organization.type')" prop="type">
        <ElSelect v-model="form.type" :disabled="mode === 'edit'">
          <ElOption :label="t('organization.types.headquarters')" value="HEADQUARTERS" />
          <ElOption :label="t('organization.types.factory')" value="FACTORY" />
        </ElSelect>
        <p v-if="mode === 'edit'" class="organization-editor__hint">
          {{ t('organization.typeLocked') }}
        </p>
      </ElFormItem>
    </ElForm>

    <template #footer>
      <ElButton @click="open = false">{{ t('account.cancel') }}</ElButton>
      <ElButton type="primary" :loading="saving" @click="submit">
        {{ t('account.save') }}
      </ElButton>
    </template>
  </ElDrawer>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  ElButton,
  ElAlert,
  ElDrawer,
  ElForm,
  ElFormItem,
  ElInput,
  ElOption,
  ElSelect,
  type FormInstance,
  type FormRules,
} from 'element-plus'

import type { IdentityTenant } from '../../../api/identityAdminApi'
import type {
  OrganizationEditorMode,
  OrganizationEditorSubmission,
} from '../organizationManagementTypes'

interface OrganizationFormModel {
  code: string
  name: string
  type: 'HEADQUARTERS' | 'FACTORY'
  version: number
}

const props = defineProps<{
  mode: OrganizationEditorMode
  tenant: IdentityTenant | null
  saving: boolean
}>()

const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{
  submit: [submission: OrganizationEditorSubmission]
}>()

const { t } = useI18n()
const formRef = ref<FormInstance>()
const form = reactive<OrganizationFormModel>({
  code: '',
  name: '',
  type: 'FACTORY',
  version: 0,
})
const rules = computed<FormRules<OrganizationFormModel>>(() => ({
  code: [{ required: true, message: t('organization.codeRequired'), trigger: 'blur' }],
  name: [{ required: true, message: t('organization.nameRequired'), trigger: 'blur' }],
  type: [{ required: true, message: t('organization.typeRequired'), trigger: 'change' }],
}))
const typeHint = computed(() => (
  form.type === 'FACTORY' ? t('account.factoryHint') : t('account.headquartersHint')
))

function syncForm(): void {
  form.code = props.tenant?.code || ''
  form.name = props.tenant?.name || ''
  form.type = props.tenant?.type === 'HEADQUARTERS' ? 'HEADQUARTERS' : 'FACTORY'
  form.version = props.tenant?.version || 0
}

async function submit(): Promise<void> {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return
  emit('submit', {
    code: form.code.trim().toUpperCase(),
    name: form.name.trim(),
    type: form.type,
    version: form.version,
  })
}

watch(
  () => [open.value, props.tenant?.id, props.tenant?.version],
  ([isOpen]) => {
    if (isOpen) syncForm()
  },
  { immediate: true },
)
</script>

<style scoped>
:deep(.el-select) { width: 100%; }
.organization-editor__alert { margin-bottom: 20px; }
.organization-editor__hint {
  margin: 6px 0 0;
  color: var(--el-text-color-secondary, #7b8798);
  font-size: 12px;
}
</style>
