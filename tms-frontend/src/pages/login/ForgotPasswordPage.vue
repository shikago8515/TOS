<template>
  <OnboardingShell :title="t('onboarding.forgotTitle')" :subtitle="t('onboarding.forgotSubtitle')">
    <ForgotPasswordForm
      :sending-code="sendingCode"
      :submitting="submitting"
      :retry-after-seconds="retryAfterSeconds"
      :error-message="errorMessage"
      @request-code="sendCode"
      @submit="resetPassword"
    />
  </OnboardingShell>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'
import { useRouter } from 'vue-router'

import {
  confirmPasswordReset,
  requestPasswordResetEmailCode,
  type PasswordResetConfirmRequest,
} from '../../features/auth/onboardingApi'
import { ControlPlaneHttpError } from '../../shared/api/controlPlaneClient'
import ForgotPasswordForm from './components/ForgotPasswordForm.vue'
import OnboardingShell from './components/OnboardingShell.vue'

const { t } = useI18n()
const router = useRouter()
const sendingCode = ref(false)
const submitting = ref(false)
const retryAfterSeconds = ref(0)
const errorMessage = ref('')

async function sendCode(email: string): Promise<void> {
  sendingCode.value = true
  retryAfterSeconds.value = 0
  errorMessage.value = ''
  try {
    const response = await requestPasswordResetEmailCode({ email })
    retryAfterSeconds.value = response.retryAfterSeconds
    ElMessage.success(t('onboarding.sendCodeSuccess'))
  } catch (error) {
    errorMessage.value = readError(error)
  } finally {
    sendingCode.value = false
  }
}

async function resetPassword(request: PasswordResetConfirmRequest): Promise<void> {
  submitting.value = true
  errorMessage.value = ''
  try {
    await confirmPasswordReset(request)
    ElMessage.success(t('onboarding.resetSuccess'))
    await router.replace('/login')
  } catch (error) {
    errorMessage.value = readError(error)
  } finally {
    submitting.value = false
  }
}

function readError(error: unknown): string {
  if (error instanceof ControlPlaneHttpError || error instanceof Error) return error.message
  return t('auth.loginFailed')
}
</script>
