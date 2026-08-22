<template>
  <section class="password-form-panel">
    <header class="password-heading">
      <p class="password-heading__eyebrow">SECURE ACCESS</p>
      <h1 id="tos-login-title">{{ t('auth.changePassword') }}</h1>
      <p>{{ t('auth.changePasswordCaption') }}</p>
    </header>

    <ElAlert
      v-if="errorMessage"
      class="password-alert"
      :title="errorMessage"
      type="error"
      :closable="false"
      show-icon
    />

    <ElForm
      ref="formRef"
      class="password-form"
      :model="form"
      :rules="rules"
      size="large"
      @keyup.enter="submit"
    >
      <ElFormItem prop="currentPassword">
        <ElInput
          v-model="form.currentPassword"
          type="password"
          autocomplete="current-password"
          :placeholder="t('auth.currentPassword')"
          show-password
        >
          <template #prefix><ElIcon><Lock /></ElIcon></template>
        </ElInput>
      </ElFormItem>

      <div class="password-form__new-grid">
        <ElFormItem prop="newPassword">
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
        <ElFormItem prop="confirmation">
          <ElInput
            v-model="form.confirmation"
            type="password"
            autocomplete="new-password"
            :placeholder="t('auth.confirmPassword')"
            show-password
          >
            <template #prefix><ElIcon><Lock /></ElIcon></template>
          </ElInput>
        </ElFormItem>
      </div>

      <p class="password-form__hint">{{ t('auth.passwordHint') }}</p>

      <ElButton class="password-form__submit" type="primary" :loading="loading" @click="submit">
        {{ t('auth.submitChange') }}
      </ElButton>
      <button class="password-form__logout" type="button" @click="emit('logout')">
        {{ t('auth.logout') }}
      </button>
    </ElForm>
  </section>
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
import { Lock } from '@element-plus/icons-vue'

import type { ChangePasswordRequest } from '../../../features/auth/authTypes'
import { isStrongEnoughPassword, passwordsMatch } from '../loginValidation'

defineProps<{
  loading: boolean
  errorMessage: string
}>()

const emit = defineEmits<{
  submit: [request: ChangePasswordRequest]
  logout: []
}>()

interface PasswordFormModel {
  currentPassword: string
  newPassword: string
  confirmation: string
}

const { t } = useI18n()
const formRef = ref<FormInstance>()
const form = reactive<PasswordFormModel>({
  currentPassword: '',
  newPassword: '',
  confirmation: '',
})

const rules = computed<FormRules<PasswordFormModel>>(() => ({
  currentPassword: [{ required: true, message: t('auth.currentPassword'), trigger: 'blur' }],
  newPassword: [
    {
      validator: (_rule, value: string, callback) => {
        callback(isStrongEnoughPassword(value) ? undefined : new Error(t('auth.passwordHint')))
      },
      trigger: 'blur',
    },
  ],
  confirmation: [
    {
      validator: (_rule, value: string, callback) => {
        callback(passwordsMatch(form.newPassword, value) ? undefined : new Error(t('auth.confirmPassword')))
      },
      trigger: ['blur', 'change'],
    },
  ],
}))

async function submit(): Promise<void> {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return
  emit('submit', {
    currentPassword: form.currentPassword,
    newPassword: form.newPassword,
    rememberMe: false,
  })
}
</script>

<style scoped>
.password-form-panel {
  width: 100%;
  color: #23365e;
}

.password-heading {
  margin-bottom: 26px;
}

.password-heading__eyebrow {
  margin: 0 0 7px;
  color: #6981ae;
  font-family: "Cascadia Code", "SFMono-Regular", Consolas, monospace;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.2em;
}

.password-heading h1 {
  margin: 0;
  color: #243b70;
  font-size: clamp(32px, 3vw, 42px);
  font-weight: 800;
  line-height: 1.16;
  letter-spacing: -0.05em;
}

.password-heading > p:last-child {
  margin: 9px 0 0;
  color: #7888a4;
  font-size: 13px;
  line-height: 1.6;
}

.password-alert {
  margin: -8px 0 16px;
  border-radius: 12px;
}

.password-form__new-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0;
}

.password-form__hint {
  margin: -3px 0 18px;
  color: #8794a9;
  font-size: 10px;
  line-height: 1.5;
}

.password-form__submit {
  width: 100%;
  min-height: 52px;
  border: 0;
  border-radius: 27px;
  background: linear-gradient(115deg, #315fd5 0%, #4f7cf7 58%, #4090ed 100%);
  color: #ffffff;
  font-size: 15px;
  font-weight: 750;
  box-shadow: 0 14px 28px rgba(49, 95, 213, 0.25);
  transition: transform 0.22s ease, box-shadow 0.22s ease;
}

.password-form__submit:hover,
.password-form__submit:focus-visible {
  transform: translateY(-2px);
  box-shadow: 0 18px 34px rgba(49, 95, 213, 0.33);
}

.password-form__logout {
  display: block;
  margin: 12px auto 0;
  padding: 8px 0;
  border: 0;
  background: transparent;
  color: #5f7295;
  font-size: 12px;
  font-weight: 650;
  cursor: pointer;
}

.password-form__logout:hover,
.password-form__logout:focus-visible {
  color: #315fd5;
  text-decoration: underline;
  outline: none;
}

:deep(.el-form-item) {
  margin-bottom: 18px;
}

:deep(.el-form-item__error) {
  padding: 5px 0 0 18px;
  font-size: 11px;
}

:deep(.el-input__wrapper) {
  min-height: 50px;
  padding: 0 16px;
  border-radius: 26px;
  background: rgba(255, 255, 255, 0.92);
  box-shadow: 0 0 0 1px #dce2eb inset, 0 9px 22px rgba(35, 54, 94, 0.07);
  transition: box-shadow 0.2s ease;
}

:deep(.el-input__wrapper:hover) {
  box-shadow: 0 0 0 1px #a9bdef inset, 0 10px 24px rgba(49, 95, 213, 0.1);
}

:deep(.el-input__wrapper.is-focus) {
  box-shadow: 0 0 0 2px #4f7cf7 inset, 0 0 0 4px rgba(79, 124, 247, 0.12) !important;
}

:deep(.el-input__prefix-inner) {
  margin-right: 4px;
  color: #8795ad;
}

:global(html.dark .password-form-panel) {
  color: #dce7fb;
}

:global(html.dark .password-heading h1) {
  color: #e5edff;
}

:global(html.dark .password-heading > p:last-child),
:global(html.dark .password-form__hint) {
  color: #8fa0bd;
}

:global(html.dark .password-form-panel .el-input__wrapper) {
  background: rgba(18, 29, 48, 0.9);
  box-shadow: 0 0 0 1px #33425b inset, 0 9px 22px rgba(0, 0, 0, 0.16);
}

</style>
