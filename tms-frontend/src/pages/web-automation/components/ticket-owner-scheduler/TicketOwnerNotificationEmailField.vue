<template>
  <label class="notification-field">
    <span class="notification-field__heading">
      <span>报告接收邮箱</span>
      <span
        class="notification-field__status"
        :class="{
          'notification-field__status--valid': valid,
          'notification-field__status--invalid': showError,
        }"
      >
        <i />{{ statusText }}
      </span>
    </span>

    <ElInput
      v-model="email"
      class="notification-field__input"
      :class="{ 'notification-field__input--invalid': showError }"
      type="email"
      maxlength="320"
      autocomplete="email"
      inputmode="email"
      placeholder="例如：name@example.com"
      :aria-invalid="showError"
      aria-describedby="ticket-owner-notification-email-help"
      @blur="touched = true"
    />

    <small
      id="ticket-owner-notification-email-help"
      class="notification-field__help"
      :class="{ 'notification-field__help--error': showError }"
    >
      {{ showError
        ? '请输入有效的邮箱地址'
        : '任务完成后，AI 摘要和最终 Excel 将发送到此邮箱' }}
    </small>
  </label>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { ElInput } from 'element-plus'
import { isValidTicketOwnerNotificationEmail } from './emailConfig'

const email = defineModel<string>({ required: true })
const touched = ref(false)
const valid = computed(() => isValidTicketOwnerNotificationEmail(email.value))
const showError = computed(() => !valid.value && (touched.value || Boolean(email.value)))
const statusText = computed(() => {
  if (valid.value) return '地址有效'
  return email.value ? '格式有误' : '必填'
})
</script>

<style scoped>
.notification-field {
  display: grid;
  min-width: 0;
  gap: 7px;
  border: 1px solid #e2eaf1;
  border-radius: 10px;
  background: #f8fbfd;
  padding: 11px 12px;
}

.notification-field__heading {
  display: flex;
  min-width: 0;
  justify-content: space-between;
  gap: 12px;
  align-items: center;
  color: #536174;
  font-size: 11px;
  font-weight: 700;
}

.notification-field__status {
  display: inline-flex;
  flex: 0 0 auto;
  gap: 5px;
  align-items: center;
  border-radius: 999px;
  background: #eef2f6;
  padding: 3px 7px;
  color: #748196;
  font-size: 9px;
  font-weight: 700;
}

.notification-field__status i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.notification-field__status--valid {
  background: #eaf9f2;
  color: #17845b;
}

.notification-field__status--invalid {
  background: #fff1f1;
  color: #c93636;
}

.notification-field__help {
  color: #7d8999;
  font-size: 10px;
  line-height: 1.45;
}

.notification-field__help--error {
  color: #c93636;
}

:deep(.notification-field__input .el-input__wrapper) {
  min-height: 40px;
  border-radius: 8px;
  background: #fff;
  box-shadow: 0 0 0 1px #d8e1e9 inset;
}

:deep(.notification-field__input .el-input__wrapper:hover) {
  box-shadow: 0 0 0 1px #9bbbc8 inset;
}

:deep(.notification-field__input .el-input__wrapper.is-focus) {
  box-shadow: 0 0 0 1px #0e9f9a inset, 0 0 0 3px rgba(14, 159, 154, 0.12);
}

:deep(.notification-field__input--invalid .el-input__wrapper) {
  box-shadow: 0 0 0 1px #e45d5d inset;
}

@media (max-width: 680px) {
  .notification-field {
    padding: 12px;
  }

  .notification-field__heading {
    align-items: flex-start;
  }

  :deep(.notification-field__input .el-input__wrapper) {
    min-height: 46px;
  }

  :deep(.notification-field__input .el-input__inner) {
    font-size: 16px;
  }
}
</style>
