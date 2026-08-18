<template>
  <ElDialog v-model="open" :title="t('account.resetPassword')" width="min(500px, 92vw)" destroy-on-close>
    <p class="dialog-caption">{{ t('account.resetPasswordFor', { name: user?.displayName || user?.username }) }}</p>
    <ElForm ref="formRef" :model="form" :rules="rules" label-position="top" size="large">
      <ElFormItem :label="t('account.temporaryPassword')" prop="temporaryPassword">
        <ElInput v-model="form.temporaryPassword" type="password" show-password autocomplete="new-password">
          <template #append>
            <ElButton @click="form.temporaryPassword = generateTemporaryPassword()">
              {{ t('account.generate') }}
            </ElButton>
          </template>
        </ElInput>
      </ElFormItem>
    </ElForm>
    <ElAlert :title="t('account.passwordPolicy')" type="warning" :closable="false" show-icon />
    <template #footer>
      <ElButton @click="open = false">{{ t('account.cancel') }}</ElButton>
      <ElButton type="primary" :loading="saving" @click="submit">{{ t('account.resetPassword') }}</ElButton>
    </template>
  </ElDialog>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  ElAlert,
  ElButton,
  ElDialog,
  ElForm,
  ElFormItem,
  ElInput,
  type FormInstance,
  type FormRules,
} from 'element-plus'

import type { IdentityUser } from '../../../../features/auth/authTypes'
import { generateTemporaryPassword, isValidTemporaryPassword } from '../temporaryPassword'

defineProps<{
  user: IdentityUser | null
  saving: boolean
}>()

const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{
  submit: [temporaryPassword: string]
}>()
const { t } = useI18n()
const formRef = ref<FormInstance>()
const form = reactive({ temporaryPassword: '' })
const rules = computed<FormRules>(() => ({
  temporaryPassword: [{
    validator: (_rule, value: string, callback) => {
      callback(isValidTemporaryPassword(value) ? undefined : new Error(t('account.passwordPolicy')))
    },
    trigger: 'blur',
  }],
}))

async function submit(): Promise<void> {
  const valid = await formRef.value?.validate().catch(() => false)
  if (valid) emit('submit', form.temporaryPassword)
}

watch(open, (value) => {
  if (value) form.temporaryPassword = generateTemporaryPassword()
})
</script>

<style scoped>
.dialog-caption { margin: 0 0 18px; color: var(--el-text-color-secondary, #64748b); line-height: 1.6; }
</style>
