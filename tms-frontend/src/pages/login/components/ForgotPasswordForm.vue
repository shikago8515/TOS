<template>
  <div>
    <ElAlert v-if="errorMessage" class="forgot-alert" :title="errorMessage" type="error" :closable="false" show-icon />
    <ElForm ref="formRef" class="onboarding-form" :model="form" :rules="rules" label-position="top" size="large">
      <ElFormItem :label="t('onboarding.email')" prop="email">
        <ElInput
          v-model="form.email"
          type="email"
          autocomplete="email"
          maxlength="254"
          :placeholder="t('onboarding.emailPlaceholder')"
        >
          <template #prefix><ElIcon><Message /></ElIcon></template>
        </ElInput>
      </ElFormItem>
      <EmailCodeField
        v-model="form.code"
        :email="form.email"
        :sending="sendingCode"
        :retry-after-seconds="retryAfterSeconds"
        @request-code="requestCode"
      />
      <div class="recovery-password-grid">
        <ElFormItem :label="t('auth.newPassword')" prop="newPassword">
          <ElInput
            v-model="form.newPassword"
            type="password"
            autocomplete="new-password"
            :placeholder="t('auth.newPassword')"
            show-password
          >
            <template #prefix><ElIcon><Lock /></ElIcon></template>
          </ElInput>
        </ElFormItem>
        <ElFormItem :label="t('onboarding.confirmPassword')" prop="confirmation">
          <ElInput
            v-model="form.confirmation"
            type="password"
            autocomplete="new-password"
            :placeholder="t('onboarding.confirmPassword')"
            show-password
            @keyup.enter="submit"
          >
            <template #prefix><ElIcon><Lock /></ElIcon></template>
          </ElInput>
        </ElFormItem>
      </div>
      <p class="onboarding-form__hint">{{ t('auth.passwordHint') }}</p>
      <ElButton class="onboarding-form__submit" type="primary" :loading="submitting" @click="submit">
        {{ t('onboarding.submitReset') }}
      </ElButton>
      <button type="button" class="onboarding-form__back" @click="$emit('back')">
        {{ t('onboarding.backToLogin') }}
      </button>
    </ElForm>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  ElAlert,
  ElButton,
  ElForm,
  ElFormItem,
  ElIcon,
  ElInput,
  type FormInstance,
  type FormRules,
} from 'element-plus'
import { Lock, Message } from '@element-plus/icons-vue'

import type { PasswordResetConfirmRequest } from '../../../features/auth/onboardingApi'
import {
  isStrongEnoughPassword,
  isValidEmail,
  isValidEmailCode,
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
  submit: [request: PasswordResetConfirmRequest]
  back: []
}>()
interface ForgotPasswordFormModel extends PasswordResetConfirmRequest { confirmation: string }

const { t } = useI18n()
const formRef = ref<FormInstance>()
const form = reactive<ForgotPasswordFormModel>({ email: '', code: '', newPassword: '', confirmation: '' })
const rules = computed<FormRules<ForgotPasswordFormModel>>(() => ({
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
  newPassword: [{
    validator: (_rule, value: string, callback) => callback(
      isStrongEnoughPassword(value) ? undefined : new Error(t('auth.passwordHint')),
    ),
    trigger: 'blur',
  }],
  confirmation: [{
    validator: (_rule, value: string, callback) => callback(
      passwordsMatch(form.newPassword, value) ? undefined : new Error(t('onboarding.confirmPassword')),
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
  emit('submit', { email: form.email.trim(), code: form.code.trim(), newPassword: form.newPassword })
}
</script>

<style scoped>
.forgot-alert {
  margin-bottom: 14px;
  border-radius: 12px;
}

.onboarding-form {
  width: 100%;
}

.recovery-password-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.onboarding-form__hint {
  margin: 4px 0 14px;
  color: var(--el-text-color-secondary, #64748b);
  font-size: 10px;
  line-height: 1.5;
}

.onboarding-form__submit {
  display: flex;
  width: 100%;
  min-height: 52px;
  margin-right: auto;
  margin-left: auto;
  border: none;
  border-radius: 27px;
  background: linear-gradient(115deg, #315fd5 0%, #4f7cf7 58%, #4090ed 100%);
  color: #ffffff;
  font-size: 15px;
  font-weight: 750;
  box-shadow: 0 14px 28px rgba(49, 95, 213, 0.25);
  transition: all 0.25s ease;
}

.onboarding-form__submit:hover,
.onboarding-form__submit:focus-visible {
  background: linear-gradient(115deg, #315fd5 0%, #4f7cf7 58%, #4090ed 100%);
  box-shadow: 0 18px 34px rgba(49, 95, 213, 0.33);
  transform: translateY(-2px);
}

.onboarding-form__back {
  display: block;
  width: 100%;
  margin-top: 12px;
  padding: 8px;
  border: none;
  background: transparent;
  color: #4f7cf7;
  font-size: 13px;
  font-weight: 650;
  text-align: center;
  cursor: pointer;
  transition: color 0.2s ease;
}

.onboarding-form__back:hover {
  color: #315fd5;
  text-decoration: underline;
}

:deep(.el-form-item) {
  margin-bottom: 16px;
}

:deep(.el-form-item__content) {
  align-items: flex-start;
}

:deep(.el-form-item__error) {
  position: static;
  flex: 0 0 100%;
  width: 100%;
  padding: 6px 16px 0;
  font-size: 11px;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

:deep(.el-form-item__label) {
  height: auto;
  padding-bottom: 6px;
  color: var(--el-text-color-primary, #1e293b);
  font-size: 12px;
  font-weight: 650;
  line-height: 1.35;
}

:deep(.el-input__wrapper) {
  min-height: 48px;
  padding: 0 16px;
  border-radius: 25px;
  background: rgba(255, 255, 255, 0.92);
  box-shadow: 0 0 0 1px #dce2eb inset, 0 8px 20px rgba(35, 54, 94, 0.06);
  transition: box-shadow 0.2s ease;
}

:deep(.el-input__wrapper:hover) {
  box-shadow: 0 0 0 1px #a9bdef inset, 0 9px 22px rgba(49, 95, 213, 0.09);
}

:deep(.el-input__wrapper.is-focus) {
  box-shadow: 0 0 0 2px #4f7cf7 inset, 0 0 0 4px rgba(79, 124, 247, 0.12) !important;
}

:deep(.el-input__prefix-inner) {
  margin-right: 4px;
  color: #8795ad;
}

:global(html.dark .onboarding-form .el-form-item__label) {
  color: #cbd7eb;
}

:global(html.dark .onboarding-form .el-input__wrapper) {
  background: rgba(18, 29, 48, 0.92);
  box-shadow: 0 0 0 1px #33425b inset, 0 9px 22px rgba(0, 0, 0, 0.16);
}

:global(html.dark .onboarding-form .el-input__inner) {
  color: #e4ebf8;
}

:global(html.dark .onboarding-form .el-input__inner::placeholder) {
  color: #71819d;
}

:global(html.dark .onboarding-form__hint) {
  color: #7f90ad;
}

@media (max-width: 560px) {
  .recovery-password-grid {
    grid-template-columns: 1fr;
    gap: 0;
  }

}
</style>
