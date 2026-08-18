<template>
  <section class="login-form-panel">
    <template v-if="isForgotMode">
      <ForgotPasswordForm
        :sending-code="forgotSendingCode"
        :submitting="forgotSubmitting"
        :retry-after-seconds="forgotRetryAfterSeconds"
        :error-message="forgotErrorMessage"
        @request-code="handleSendCode"
        @submit="handleResetPassword"
        @back="setMode('login')"
      />
    </template>

    <template v-else>
      <div class="login-heading">
        <p class="login-heading__eyebrow">TOS WORKSPACE</p>
        <h1 id="tos-login-title">{{ t('auth.loginTitle') }}</h1>
        <button
          v-if="oidcEnabled"
          type="button"
          class="enterprise-login"
          :disabled="loading"
          @click="emit('enterprise-login')"
        >
          <span class="enterprise-login__icon"><ElIcon><OfficeBuilding /></ElIcon></span>
          <span>{{ t('auth.enterpriseLogin', { provider: oidcProviderLabel }) }}</span>
          <ElIcon class="enterprise-login__arrow"><Right /></ElIcon>
        </button>
        <div v-if="oidcEnabled" class="enterprise-login-divider" aria-hidden="true">
          <i />
          <span>{{ t('auth.enterpriseLoginDivider') }}</span>
          <i />
        </div>
        <div class="login-heading__modes" role="tablist" :aria-label="t('auth.loginMethod')">
          <button
            type="button"
            role="tab"
            class="login-mode"
            :class="{ 'login-mode--active': loginMethod === 'password' }"
            :aria-selected="loginMethod === 'password'"
            @click="setLoginMethod('password')"
          >
            <i aria-hidden="true" />
            <ElIcon><User /></ElIcon>
            {{ t('auth.passwordLogin') }}
          </button>
          <button
            v-if="emailCodeLoginEnabled"
            type="button"
            role="tab"
            class="login-mode"
            :class="{ 'login-mode--active': loginMethod === 'emailCode' }"
            :aria-selected="loginMethod === 'emailCode'"
            @click="setLoginMethod('emailCode')"
          >
            <i aria-hidden="true" />
            <ElIcon><Message /></ElIcon>
            {{ t('auth.emailCodeLogin') }}
          </button>
        </div>
      </div>

      <ElAlert
        v-if="visibleErrorMessage"
        class="login-alert"
        :title="visibleErrorMessage"
        type="error"
        :closable="false"
        show-icon
      />

      <ElForm
        ref="formRef"
        class="login-form"
        :model="form"
        :rules="rules"
        size="large"
        @keyup.enter="submit"
      >
        <ElFormItem v-if="loginMethod === 'password'" prop="username">
          <ElInput
            v-model="form.username"
            name="username"
            autocomplete="username"
            :placeholder="t('auth.usernamePlaceholder')"
            autofocus
            clearable
          >
            <template #prefix><ElIcon><User /></ElIcon></template>
          </ElInput>
        </ElFormItem>

        <ElFormItem v-if="loginMethod === 'password'" prop="password">
          <ElInput
            v-model="form.password"
            name="password"
            type="password"
            autocomplete="current-password"
            :placeholder="t('auth.passwordPlaceholder')"
            show-password
          >
            <template #prefix><ElIcon><Lock /></ElIcon></template>
          </ElInput>
        </ElFormItem>

        <template v-else>
          <ElFormItem prop="email">
            <ElInput
              v-model="form.email"
              name="email"
              type="email"
              autocomplete="email"
              :placeholder="t('onboarding.emailPlaceholder')"
              autofocus
              clearable
            >
              <template #prefix><ElIcon><Message /></ElIcon></template>
            </ElInput>
          </ElFormItem>

          <EmailCodeField
            v-model="form.code"
            class="login-email-code-field"
            :email="form.email.trim()"
            :sending="emailCodeSending"
            :retry-after-seconds="emailCodeRetryAfterSeconds"
            :show-label="false"
            field-prop="code"
            @request-code="handleEmailLoginCodeRequest"
          />
        </template>

        <div class="login-options">
          <ElCheckbox v-model="form.rememberMe">{{ t('auth.rememberMe') }}</ElCheckbox>
          <button
            v-if="loginMethod === 'password' && passwordResetEnabled"
            type="button"
            class="forgot-link-btn"
            @click="setMode('forgot')"
          >
            {{ t('onboarding.forgotLink') }}
          </button>
          <span v-else-if="loginMethod === 'emailCode'" class="login-options__hint">
            {{ t('auth.emailCodeHint') }}
          </span>
        </div>

        <ElButton
          class="login-submit"
          type="primary"
          :loading="loading"
          :disabled="loading"
          @click="submit"
        >
          <span>{{ loginMethod === 'emailCode' ? t('auth.emailCodeSubmit') : t('auth.login') }}</span>
          <ElIcon class="login-submit__arrow"><Right /></ElIcon>
        </ElButton>

        <p v-if="registrationEnabled" class="login-register">
          <span>{{ t('auth.noAccount') }}</span>
          <RouterLink to="/register">{{ t('onboarding.registerLink') }}</RouterLink>
        </p>
      </ElForm>

    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import {
  ElAlert,
  ElButton,
  ElCheckbox,
  ElForm,
  ElFormItem,
  ElIcon,
  ElInput,
  ElMessage,
  type FormInstance,
  type FormRules,
} from 'element-plus'
import { Lock, Message, OfficeBuilding, Right, User } from '@element-plus/icons-vue'

import { requestEmailLoginCode } from '../../../features/auth/authApi'
import type { AuthLoginRequest } from '../../../features/auth/authTypes'
import {
  confirmPasswordReset,
  requestPasswordResetEmailCode,
  type PasswordResetConfirmRequest,
} from '../../../features/auth/onboardingApi'
import { ControlPlaneHttpError } from '../../../shared/api/controlPlaneClient'
import { isValidEmail, isValidEmailCode, isValidEnterpriseUsername } from '../loginValidation'
import EmailCodeField from './EmailCodeField.vue'
import ForgotPasswordForm from './ForgotPasswordForm.vue'

type LoginMethod = 'password' | 'emailCode'

interface LoginFormModel {
  username: string
  password: string
  email: string
  code: string
  rememberMe: boolean
}

const props = defineProps<{
  initialMode?: 'login' | 'forgot'
  loading: boolean
  errorMessage: string
  registrationEnabled: boolean
  passwordResetEnabled: boolean
  emailCodeLoginEnabled: boolean
  oidcEnabled: boolean
  oidcProviderLabel: string
}>()

const emit = defineEmits<{
  'mode-change': [mode: 'login' | 'forgot']
  'enterprise-login': []
  submit: [request: AuthLoginRequest]
}>()

const { t } = useI18n()
const formRef = ref<FormInstance>()
const form = reactive<LoginFormModel>({
  username: '',
  password: '',
  email: '',
  code: '',
  rememberMe: false,
})

const isForgotMode = ref(props.initialMode === 'forgot')
const loginMethod = ref<LoginMethod>('password')
const emailCodeSending = ref(false)
const emailCodeRetryAfterSeconds = ref(0)
const emailCodeErrorMessage = ref('')
const forgotSendingCode = ref(false)
const forgotSubmitting = ref(false)
const forgotRetryAfterSeconds = ref(0)
const forgotErrorMessage = ref('')
const visibleErrorMessage = computed(() => emailCodeErrorMessage.value || props.errorMessage)

watch(
  () => props.initialMode,
  (mode) => {
    isForgotMode.value = mode === 'forgot'
  },
)

function setMode(mode: 'login' | 'forgot'): void {
  isForgotMode.value = mode === 'forgot'
  if (mode === 'forgot') loginMethod.value = 'password'
  emit('mode-change', mode)
}

function setLoginMethod(method: LoginMethod): void {
  if (method === 'emailCode' && !props.emailCodeLoginEnabled) return
  loginMethod.value = method
  emailCodeErrorMessage.value = ''
  void nextTick(() => formRef.value?.clearValidate())
}

async function handleEmailLoginCodeRequest(): Promise<void> {
  if (!isValidEmail(form.email) || emailCodeSending.value) {
    await formRef.value?.validateField('email').catch(() => undefined)
    return
  }
  emailCodeSending.value = true
  emailCodeRetryAfterSeconds.value = 0
  emailCodeErrorMessage.value = ''
  try {
    const response = await requestEmailLoginCode({ email: form.email.trim() })
    emailCodeRetryAfterSeconds.value = response.retryAfterSeconds
    ElMessage.success(t('onboarding.sendCodeSuccess'))
  } catch (error) {
    emailCodeErrorMessage.value = readForgotError(error)
  } finally {
    emailCodeSending.value = false
  }
}

async function handleSendCode(email: string): Promise<void> {
  forgotSendingCode.value = true
  forgotRetryAfterSeconds.value = 0
  forgotErrorMessage.value = ''
  try {
    const response = await requestPasswordResetEmailCode({ email })
    forgotRetryAfterSeconds.value = response.retryAfterSeconds
    ElMessage.success(t('onboarding.sendCodeSuccess'))
  } catch (error) {
    forgotErrorMessage.value = readForgotError(error)
  } finally {
    forgotSendingCode.value = false
  }
}

async function handleResetPassword(request: PasswordResetConfirmRequest): Promise<void> {
  forgotSubmitting.value = true
  forgotErrorMessage.value = ''
  try {
    await confirmPasswordReset(request)
    ElMessage.success(t('onboarding.resetSuccess'))
    setMode('login')
  } catch (error) {
    forgotErrorMessage.value = readForgotError(error)
  } finally {
    forgotSubmitting.value = false
  }
}

function readForgotError(error: unknown): string {
  if (error instanceof ControlPlaneHttpError || error instanceof Error) return error.message
  return t('auth.loginFailed')
}

const rules = computed<FormRules<LoginFormModel>>(() => ({
  username: [
    {
      validator: (_rule, value: string, callback) => {
        callback(isValidEnterpriseUsername(value) ? undefined : new Error(t('auth.usernamePlaceholder')))
      },
      trigger: 'blur',
    },
  ],
  password: [
    { required: true, message: t('auth.passwordPlaceholder'), trigger: 'blur' },
  ],
  email: [
    {
      validator: (_rule, value: string, callback) => {
        callback(isValidEmail(value) ? undefined : new Error(t('onboarding.emailPlaceholder')))
      },
      trigger: 'blur',
    },
  ],
  code: [
    {
      validator: (_rule, value: string, callback) => {
        callback(isValidEmailCode(value) ? undefined : new Error(t('onboarding.codePlaceholder')))
      },
      trigger: 'blur',
    },
  ],
}))

async function submit(): Promise<void> {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return
  emailCodeErrorMessage.value = ''
  if (loginMethod.value === 'emailCode') {
    emit('submit', {
      method: 'emailCode',
      email: form.email.trim(),
      code: form.code.trim(),
      rememberMe: form.rememberMe,
    })
    return
  }
  emit('submit', {
    username: form.username.trim(),
    password: form.password,
    rememberMe: form.rememberMe,
  })
}
</script>

<style scoped>
.login-form-panel {
  width: 100%;
  color: #23365e;
}

.login-heading {
  margin-bottom: 28px;
}

.login-heading__eyebrow {
  margin: 0 0 7px;
  color: #6981ae;
  font-family: "Cascadia Code", "SFMono-Regular", Consolas, monospace;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.2em;
}

.login-heading h1 {
  margin: 0;
  color: #243b70;
  font-size: clamp(34px, 3.15vw, 44px);
  font-weight: 800;
  line-height: 1.16;
  letter-spacing: -0.055em;
}

.enterprise-login {
  display: grid;
  grid-template-columns: 34px minmax(0, 1fr) 18px;
  align-items: center;
  gap: 11px;
  width: 100%;
  min-height: 52px;
  margin-top: 24px;
  padding: 8px 14px 8px 9px;
  border: 1px solid rgba(49, 95, 213, 0.28);
  border-radius: 12px;
  background: linear-gradient(135deg, #f8faff 0%, #eef4ff 100%);
  box-shadow: 0 8px 22px rgba(49, 95, 213, 0.09);
  color: #294eac;
  font: inherit;
  font-size: 14px;
  font-weight: 700;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.18s ease, box-shadow 0.18s ease, transform 0.18s ease;
}

.enterprise-login:hover:not(:disabled),
.enterprise-login:focus-visible {
  border-color: rgba(49, 95, 213, 0.58);
  box-shadow: 0 11px 26px rgba(49, 95, 213, 0.15);
  transform: translateY(-1px);
}

.enterprise-login:disabled {
  cursor: not-allowed;
  opacity: 0.62;
}

.enterprise-login__icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: 9px;
  background: #315fd5;
  color: #fff;
  font-size: 17px;
}

.enterprise-login__arrow {
  justify-self: end;
  color: #6680bd;
}

.enterprise-login-divider {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  gap: 10px;
  margin-top: 17px;
  color: #9aa7ba;
  font-size: 11px;
}

.enterprise-login-divider i {
  height: 1px;
  background: #e4e9f1;
}

.login-heading__modes {
  display: flex;
  justify-content: flex-start;
  align-items: center;
  gap: 24px;
  margin-top: 13px;
}

:global(html.dark .enterprise-login) {
  border-color: rgba(112, 147, 238, 0.3);
  background: linear-gradient(135deg, #17233b 0%, #132039 100%);
  color: #b9ccff;
  box-shadow: none;
}

:global(html.dark .enterprise-login-divider i) {
  background: #2b3850;
}

.login-mode {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding: 4px 0 4px 12px;
  border: 0;
  background: transparent;
  color: #7d8ba4;
  font-size: 12px;
  line-height: 1.4;
  cursor: pointer;
  transition: color 0.18s ease;
}

.login-mode--active {
  color: #315fd5;
  font-weight: 700;
}

.login-mode--active i {
  position: absolute;
  inset: 3px auto 3px 0;
  width: 3px;
  border-radius: 3px;
  background: linear-gradient(#4f7cf7, #0f8f87);
}

.login-mode:hover,
.login-mode:focus-visible {
  color: #315fd5;
  outline: none;
}

.login-alert {
  margin: -8px 0 18px;
  border-radius: 12px;
}

.login-options {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  margin: 1px 0 24px;
  color: #6f7d96;
  font-size: 12px;
}

.login-options__hint {
  max-width: 174px;
  overflow: hidden;
  color: #8b98ae;
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.forgot-link-btn {
  padding: 3px 0;
  border: 0;
  background: transparent;
  color: #4f7cf7;
  font-size: 12px;
  font-weight: 650;
  cursor: pointer;
}

.forgot-link-btn:hover,
.forgot-link-btn:focus-visible,
.login-register a:hover,
.login-register a:focus-visible {
  color: #315fd5;
  text-decoration: underline;
  outline: none;
}

.login-submit {
  display: flex;
  width: 100%;
  min-height: 54px;
  margin-right: auto;
  margin-left: auto;
  border: 0;
  border-radius: 28px;
  background: linear-gradient(115deg, #315fd5 0%, #4f7cf7 57%, #4090ed 100%);
  color: #ffffff;
  font-size: 15px;
  font-weight: 750;
  letter-spacing: 0.04em;
  box-shadow: 0 14px 28px rgba(49, 95, 213, 0.25);
  transition: transform 0.22s ease, box-shadow 0.22s ease, filter 0.22s ease;
}

.login-submit:hover,
.login-submit:focus-visible {
  transform: translateY(-2px);
  filter: saturate(1.08);
  box-shadow: 0 18px 34px rgba(49, 95, 213, 0.33);
}

.login-submit:active {
  transform: translateY(0);
}

.login-submit__arrow {
  margin-left: 8px;
  font-size: 15px;
  transition: transform 0.2s ease;
}

.login-submit:hover .login-submit__arrow {
  transform: translateX(3px);
}

.login-register {
  margin: 16px 0 0;
  color: #8794a9;
  font-size: 12px;
}

.login-register a {
  margin-left: 6px;
  color: #4f7cf7;
  font-weight: 650;
  text-decoration: none;
}

:deep(.login-form .el-form-item) {
  margin-bottom: 21px;
}

:deep(.login-email-code-field .email-code-field .el-button) {
  min-height: 52px;
  border-radius: 27px;
}

:deep(.login-form .el-form-item__error) {
  padding: 5px 0 0 18px;
  font-size: 11px;
}

:deep(.login-form .el-input__wrapper) {
  min-height: 52px;
  padding: 0 18px;
  border-radius: 27px;
  background: rgba(255, 255, 255, 0.9);
  box-shadow:
    0 0 0 1px #dce2eb inset,
    0 9px 22px rgba(35, 54, 94, 0.075);
  transition: box-shadow 0.2s ease, background 0.2s ease;
}

:deep(.login-form .el-input__wrapper:hover) {
  box-shadow:
    0 0 0 1px #a9bdef inset,
    0 10px 24px rgba(49, 95, 213, 0.1);
}

:deep(.login-form .el-input__wrapper.is-focus) {
  box-shadow:
    0 0 0 2px #4f7cf7 inset,
    0 0 0 4px rgba(79, 124, 247, 0.12),
    0 10px 24px rgba(49, 95, 213, 0.1) !important;
}

:deep(.login-form .el-input__prefix-inner) {
  margin-right: 5px;
  color: #8795ad;
  font-size: 17px;
}

:deep(.login-form .el-input__wrapper.is-focus .el-input__prefix-inner) {
  color: #4f7cf7;
}

:deep(.login-form .el-input__inner) {
  color: #2b3d60;
  font-size: 13px;
}

:deep(.login-form .el-input__inner::placeholder) {
  color: #b0b8c6;
}

:deep(.login-form .el-checkbox__inner) {
  border-radius: 3px;
}

:deep(.login-form .el-checkbox__input.is-checked .el-checkbox__inner) {
  border-color: #4f7cf7;
  background-color: #4f7cf7;
}

:deep(.login-form .el-checkbox__label) {
  color: #6f7d96;
  font-size: 12px;
}

:global(html.dark .login-form-panel) {
  color: #dce7fb;
}

:global(html.dark .login-heading h1) {
  color: #e5edff;
}

:global(html.dark .login-heading__eyebrow),
:global(html.dark .login-mode),
:global(html.dark .login-options) {
  color: #8fa0bd;
}

:global(html.dark .login-form .el-input__wrapper) {
  background: rgba(18, 29, 48, 0.9);
  box-shadow: 0 0 0 1px #33425b inset, 0 9px 22px rgba(0, 0, 0, 0.16);
}

:global(html.dark .login-form .el-input__inner) {
  color: #e4ebf8;
}

@media (max-width: 560px) {
  .login-heading {
    margin-bottom: 24px;
  }

  .login-heading h1 {
    font-size: 34px;
  }

  .login-heading__modes {
    align-items: center;
    flex-wrap: wrap;
    gap: 8px 18px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .login-submit,
  .login-submit__arrow {
    transition: none;
  }
}
</style>
