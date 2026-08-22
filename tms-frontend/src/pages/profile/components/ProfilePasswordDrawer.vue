<template>
  <ElDrawer
    :model-value="open"
    class="profile-password-drawer"
    direction="rtl"
    size="min(500px, 92vw)"
    append-to-body
    @close="emit('update:open', false)"
    @closed="resetForm"
  >
    <template #header>
      <div class="password-drawer__heading">
        <span class="password-drawer__icon"><ElIcon><Lock /></ElIcon></span>
        <div>
          <h3>密码管理</h3>
          <p>验证邮箱后修改登录密码</p>
        </div>
      </div>
    </template>

    <ElAlert class="password-drawer__email" type="info" :closable="false" show-icon>
      <template #title>
        验证码将发送至 <strong>{{ profile.email }}</strong>
      </template>
    </ElAlert>

    <ElForm class="password-drawer__form" label-position="top" @submit.prevent="submitPassword">
      <ElFormItem label="当前密码">
        <ElInput
          v-model="form.currentPassword"
          type="password"
          autocomplete="current-password"
          placeholder="请输入当前密码"
          show-password
        >
          <template #prefix><ElIcon><Key /></ElIcon></template>
        </ElInput>
      </ElFormItem>

      <EmailCodeField
        v-model="form.verificationCode"
        :email="profile.email"
        :sending="sendingCode"
        :retry-after-seconds="retryAfterSeconds"
        @request-code="sendVerificationCode"
      />

      <div class="password-drawer__grid">
        <ElFormItem label="新密码">
          <ElInput
            v-model="form.newPassword"
            type="password"
            autocomplete="new-password"
            placeholder="请输入新密码"
            maxlength="128"
            show-password
          >
            <template #prefix><ElIcon><Lock /></ElIcon></template>
          </ElInput>
        </ElFormItem>

        <ElFormItem label="确认新密码">
          <ElInput
            v-model="form.confirmPassword"
            type="password"
            autocomplete="new-password"
            placeholder="请再次输入新密码"
            maxlength="128"
            show-password
          >
            <template #prefix><ElIcon><Lock /></ElIcon></template>
          </ElInput>
        </ElFormItem>
      </div>

      <p class="password-drawer__hint">至少 12 位，并满足大写、小写、数字和符号中的三类。</p>

      <ElAlert
        v-if="formError"
        class="password-drawer__error"
        :title="formError"
        type="error"
        :closable="false"
        show-icon
      />

      <div class="password-drawer__actions">
        <ElButton type="primary" native-type="submit" :loading="saving">确认修改</ElButton>
        <ElButton :disabled="saving" @click="emit('update:open', false)">取消</ElButton>
      </div>
    </ElForm>
  </ElDrawer>
</template>

<script setup lang="ts">
import { reactive, ref } from 'vue'
import { Key, Lock } from '@element-plus/icons-vue'
import {
  ElAlert,
  ElButton,
  ElDrawer,
  ElForm,
  ElFormItem,
  ElIcon,
  ElInput,
  ElMessage,
} from 'element-plus'

import EmailCodeField from '../../login/components/EmailCodeField.vue'
import { isStrongEnoughPassword, isValidEmailCode, passwordsMatch } from '../../login/loginValidation'
import type { ProfileOverview } from '../profileTypes'

const props = defineProps<{
  open: boolean
  profile: ProfileOverview
  saving: boolean
  requestPasswordCode: () => Promise<number | null>
  changePassword: (
    currentPassword: string,
    newPassword: string,
    verificationCode: string,
  ) => Promise<boolean>
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
}>()

const form = reactive({
  currentPassword: '',
  verificationCode: '',
  newPassword: '',
  confirmPassword: '',
})
const formError = ref('')
const sendingCode = ref(false)
const retryAfterSeconds = ref(0)

async function sendVerificationCode(): Promise<void> {
  if (sendingCode.value) return
  sendingCode.value = true
  retryAfterSeconds.value = 0
  formError.value = ''
  try {
    const retryAfter = await props.requestPasswordCode()
    if (retryAfter === null) {
      formError.value = '验证码发送失败，请稍后重试。'
      return
    }
    retryAfterSeconds.value = retryAfter
    ElMessage.success('验证码发送请求已受理，请检查验证邮箱。')
  } finally {
    sendingCode.value = false
  }
}

async function submitPassword(): Promise<void> {
  formError.value = ''
  if (!form.currentPassword) {
    formError.value = '请输入当前密码。'
    return
  }
  if (!isValidEmailCode(form.verificationCode)) {
    formError.value = '请输入有效的邮箱验证码。'
    return
  }
  if (!isStrongEnoughPassword(form.newPassword)) {
    formError.value = '新密码至少 12 位，并需满足三类字符复杂度要求。'
    return
  }
  if (!passwordsMatch(form.newPassword, form.confirmPassword)) {
    formError.value = '两次输入的新密码不一致。'
    return
  }

  const changed = await props.changePassword(
    form.currentPassword,
    form.newPassword,
    form.verificationCode,
  )
  if (!changed) {
    formError.value = '修改密码失败，请检查当前密码和邮箱验证码。'
    return
  }

  emit('update:open', false)
  ElMessage.success('密码已更新，旧会话已撤销。')
}

function resetForm(): void {
  form.currentPassword = ''
  form.verificationCode = ''
  form.newPassword = ''
  form.confirmPassword = ''
  formError.value = ''
}
</script>

<style scoped>
.password-drawer__heading {
  display: flex;
  align-items: center;
  gap: 12px;
}

.password-drawer__icon {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  flex: 0 0 38px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--el-color-primary) 11%, transparent);
  color: var(--el-color-primary);
  font-size: 17px;
}

.password-drawer__heading h3,
.password-drawer__heading p {
  margin: 0;
}

.password-drawer__heading h3 {
  color: var(--el-text-color-primary);
  font-size: 16px;
}

.password-drawer__heading p {
  margin-top: 3px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.password-drawer__email {
  margin-bottom: 20px;
  border-radius: 8px;
}

.password-drawer__email strong {
  color: var(--el-text-color-primary);
  font-weight: 650;
}

.password-drawer__grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.password-drawer__hint {
  margin: -2px 0 14px;
  color: var(--el-text-color-secondary);
  font-size: 11.5px;
  line-height: 1.5;
}

.password-drawer__error {
  margin-bottom: 15px;
  border-radius: 8px;
}

.password-drawer__actions {
  display: flex;
  gap: 9px;
  margin-top: 20px;
  padding-top: 18px;
  border-top: 1px solid var(--el-border-color-lighter);
}

.password-drawer__actions .el-button {
  min-height: 38px;
  padding-inline: 22px;
  border-radius: 8px;
  font-weight: 620;
}

.password-drawer__form :deep(.el-form-item) {
  margin-bottom: 16px;
}

.password-drawer__form :deep(.el-form-item__label) {
  height: auto;
  padding-bottom: 6px;
  color: var(--el-text-color-primary);
  font-size: 12px;
  font-weight: 620;
  line-height: 1.35;
}

.password-drawer__form :deep(.el-input__wrapper) {
  min-height: 42px;
  border-radius: 8px;
  background: var(--el-fill-color-light);
}

.password-drawer__form :deep(.email-code-field .el-button) {
  min-height: 42px;
  border-radius: 8px;
}

@media (max-width: 560px) {
  .password-drawer__grid {
    grid-template-columns: 1fr;
    gap: 0;
  }
}
</style>
