<template>
  <OnboardingShell :title="t('onboarding.registerTitle')" :subtitle="t('onboarding.registerSubtitle')">
    <div v-if="!authStore.capabilities.registrationEnabled" class="registration-disabled">
      <ElAlert
        :title="t('onboarding.registrationDisabled')"
        type="info"
        :closable="false"
        show-icon
      />
      <RouterLink to="/login">{{ t('onboarding.backToLogin') }}</RouterLink>
    </div>
    <RegistrationPendingCard v-else-if="submitted" @back="router.replace('/login')" />
    <RegistrationForm
      v-else
      :sending-code="sendingCode"
      :submitting="submitting"
      :retry-after-seconds="retryAfterSeconds"
      :error-message="errorMessage"
      @request-code="sendCode"
      @submit="register"
    />
  </OnboardingShell>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElAlert, ElMessage } from 'element-plus'
import { RouterLink, useRouter } from 'vue-router'

import { useAuthStore } from '../../app/stores/authStore'
import {
  registerAccount,
  requestRegistrationEmailCode,
  type RegistrationRequest,
} from '../../features/auth/onboardingApi'
import { ControlPlaneHttpError } from '../../shared/api/controlPlaneClient'
import OnboardingShell from './components/OnboardingShell.vue'
import RegistrationForm from './components/RegistrationForm.vue'
import RegistrationPendingCard from './components/RegistrationPendingCard.vue'

const { t } = useI18n()
const router = useRouter()
const authStore = useAuthStore()
const sendingCode = ref(false)
const submitting = ref(false)
const submitted = ref(false)
const retryAfterSeconds = ref(0)
const errorMessage = ref('')

async function sendCode(email: string): Promise<void> {
  sendingCode.value = true
  retryAfterSeconds.value = 0
  errorMessage.value = ''
  try {
    const response = await requestRegistrationEmailCode({ email })
    retryAfterSeconds.value = response.retryAfterSeconds
    ElMessage.success(t('onboarding.sendCodeSuccess'))
  } catch (error) {
    errorMessage.value = readError(error)
  } finally {
    sendingCode.value = false
  }
}

async function register(request: RegistrationRequest): Promise<void> {
  submitting.value = true
  errorMessage.value = ''
  try {
    await registerAccount(request)
    submitted.value = true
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

<style scoped>
.registration-disabled {
  display: grid;
  gap: 18px;
}

.registration-disabled a {
  color: #315fd5;
  font-size: 13px;
  font-weight: 650;
  text-align: center;
  text-decoration: none;
}

.registration-disabled a:hover { text-decoration: underline; }
</style>
