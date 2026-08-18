<template>
  <ElFormItem :label="showLabel ? t('onboarding.code') : undefined" :prop="fieldProp">
    <div class="email-code-field">
      <ElInput
        :model-value="modelValue"
        inputmode="numeric"
        maxlength="12"
        autocomplete="one-time-code"
        :placeholder="t('onboarding.codePlaceholder')"
        @update:model-value="emit('update:modelValue', String($event).replace(/\D/g, ''))"
      >
        <template #prefix><ElIcon><Key /></ElIcon></template>
      </ElInput>
      <ElButton
        :loading="sending"
        :disabled="sending || remainingSeconds > 0 || !email"
        @click="emit('requestCode')"
      >
        {{ remainingSeconds > 0
          ? t('onboarding.resendAfter', { seconds: remainingSeconds })
          : t('onboarding.requestCode') }}
      </ElButton>
    </div>
  </ElFormItem>
</template>

<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElButton, ElFormItem, ElIcon, ElInput } from 'element-plus'
import { Key } from '@element-plus/icons-vue'

const props = withDefaults(defineProps<{
  modelValue: string
  email: string
  sending: boolean
  retryAfterSeconds: number
  showLabel?: boolean
  fieldProp?: string
}>(), {
  showLabel: true,
  fieldProp: 'code',
})
const emit = defineEmits<{
  'update:modelValue': [value: string]
  requestCode: []
}>()
const { t } = useI18n()
const remainingSeconds = ref(0)
let timer: number | null = null

function startCountdown(seconds: number): void {
  if (timer !== null) window.clearInterval(timer)
  remainingSeconds.value = Math.max(0, Math.trunc(seconds))
  if (remainingSeconds.value === 0) return
  timer = window.setInterval(() => {
    remainingSeconds.value = Math.max(0, remainingSeconds.value - 1)
    if (remainingSeconds.value === 0 && timer !== null) {
      window.clearInterval(timer)
      timer = null
    }
  }, 1000)
}

watch(() => props.retryAfterSeconds, startCountdown, { immediate: true })
onBeforeUnmount(() => {
  if (timer !== null) window.clearInterval(timer)
})
</script>

<style scoped>
.email-code-field {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 124px;
  gap: 10px;
  width: 100%;
}

.email-code-field .el-button {
  min-width: 0;
  min-height: 48px;
  margin: 0;
  border-color: #c7d5f6;
  border-radius: 24px;
  background: #eef3ff;
  color: #315fd5;
  font-size: 12px;
  font-weight: 700;
}

.email-code-field .el-button:hover,
.email-code-field .el-button:focus-visible {
  border-color: #8eabef;
  background: #e2ebff;
  color: #244fbf;
}

:global(html.dark .email-code-field .el-button) {
  border-color: #3c5278;
  background: #1c2d4a;
  color: #9fbbff;
}

:global(html.dark .email-code-field .el-button:hover),
:global(html.dark .email-code-field .el-button:focus-visible) {
  border-color: #5f83dc;
  background: #253b60;
  color: #c5d6ff;
}

@media (max-width: 360px) {
  .email-code-field { grid-template-columns: 1fr; }
  .email-code-field .el-button { width: 100%; }
}
</style>
