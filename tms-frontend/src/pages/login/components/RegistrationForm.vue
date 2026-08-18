<template>
  <div>
    <ElAlert v-if="errorMessage" :title="errorMessage" type="error" :closable="false" show-icon />
    <ElForm ref="formRef" class="onboarding-form" :model="form" :rules="rules" label-position="top" size="large">
      <ElFormItem :label="t('onboarding.email')" prop="email">
        <ElInput
          v-model="form.email"
          type="email"
          autocomplete="email"
          maxlength="254"
          :placeholder="t('onboarding.emailPlaceholder')"
        />
      </ElFormItem>
      <EmailCodeField
        v-model="form.code"
        :email="form.email"
        :sending="sendingCode"
        :retry-after-seconds="retryAfterSeconds"
        @request-code="requestCode"
      />
      <div class="onboarding-form__grid">
        <ElFormItem :label="t('onboarding.username')" prop="username">
          <ElInput v-model="form.username" autocomplete="username" maxlength="64" />
        </ElFormItem>
        <ElFormItem :label="t('onboarding.displayName')" prop="displayName">
          <ElInput v-model="form.displayName" autocomplete="name" maxlength="96" />
        </ElFormItem>
      </div>
      <ElFormItem :label="t('auth.newPassword')" prop="password">
        <ElInput v-model="form.password" type="password" autocomplete="new-password" show-password />
        <p class="onboarding-form__hint">{{ t('auth.passwordHint') }}</p>
      </ElFormItem>
      <ElFormItem :label="t('onboarding.confirmPassword')" prop="confirmation">
        <ElInput
          v-model="form.confirmation"
          type="password"
          autocomplete="new-password"
          show-password
          @keyup.enter="submit"
        />
      </ElFormItem>
      <ElButton class="onboarding-form__submit" type="primary" :loading="submitting" @click="submit">
        {{ t('onboarding.submitRegistration') }}
      </ElButton>
      <RouterLink class="onboarding-form__back" to="/login">{{ t('onboarding.backToLogin') }}</RouterLink>
    </ElForm>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import {
  ElAlert,
  ElButton,
  ElForm,
  ElFormItem,
  ElInput,
  type FormInstance,
  type FormRules,
} from 'element-plus'

import type { RegistrationRequest } from '../../../features/auth/onboardingApi'
import {
  isStrongEnoughPassword,
  isValidEmail,
  isValidEmailCode,
  isValidEnterpriseUsername,
  passwordsMatch,
} from '../loginValidation'
import EmailCodeField from './EmailCodeField.vue'

defineProps<{
  sendingCode: boolean
  submitting: boolean
  retryAfterSeconds: number
  errorMessage: string
}>()
const emit = defineEmits<{
  requestCode: [email: string]
  submit: [request: RegistrationRequest]
}>()
interface RegistrationFormModel extends RegistrationRequest { confirmation: string }

const { t } = useI18n()
const formRef = ref<FormInstance>()
const form = reactive<RegistrationFormModel>({
  email: '', code: '', username: '', displayName: '', password: '', confirmation: '',
})
const rules = computed<FormRules<RegistrationFormModel>>(() => ({
  email: [{
    validator: (_rule, value: string, callback) => callback(
      isValidEmail(value) ? undefined : new Error(t('onboarding.emailPlaceholder')),
    ),
    trigger: 'blur',
  }],
  code: [{
    validator: (_rule, value: string, callback) => callback(
      isValidEmailCode(value) ? undefined : new Error(t('onboarding.codePlaceholder')),
    ),
    trigger: 'blur',
  }],
  username: [{
    validator: (_rule, value: string, callback) => callback(
      isValidEnterpriseUsername(value) ? undefined : new Error(t('onboarding.username')),
    ),
    trigger: 'blur',
  }],
  displayName: [{ required: true, message: t('onboarding.displayName'), trigger: 'blur' }],
  password: [{
    validator: (_rule, value: string, callback) => callback(
      isStrongEnoughPassword(value) ? undefined : new Error(t('auth.passwordHint')),
    ),
    trigger: 'blur',
  }],
  confirmation: [{
    validator: (_rule, value: string, callback) => callback(
      passwordsMatch(form.password, value) ? undefined : new Error(t('onboarding.confirmPassword')),
    ),
    trigger: ['blur', 'change'],
  }],
}))

async function requestCode(): Promise<void> {
  const valid = await formRef.value?.validateField('email').catch(() => false)
  if (valid) emit('requestCode', form.email.trim())
}

async function submit(): Promise<void> {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return
  emit('submit', {
    email: form.email.trim(),
    code: form.code.trim(),
    username: form.username.trim(),
    displayName: form.displayName.trim(),
    password: form.password,
  })
}
</script>

<style scoped>
.el-alert { margin-bottom: 18px; }
.onboarding-form__grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.onboarding-form__hint { margin: 6px 0 0; color: var(--el-text-color-secondary, #64748b); font-size: 12px; }
.onboarding-form__submit { width: 100%; min-height: 46px; border-color: #315fd5; background: #315fd5; }
.onboarding-form__back { display: block; margin-top: 16px; color: #315fd5; font-size: 13px; font-weight: 650; text-align: center; text-decoration: none; }
.onboarding-form__back:hover { text-decoration: underline; }
@media (max-width: 520px) { .onboarding-form__grid { grid-template-columns: 1fr; gap: 0; } }
</style>
