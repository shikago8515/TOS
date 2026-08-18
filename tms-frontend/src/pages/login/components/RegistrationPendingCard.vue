<template>
  <ElResult icon="success" :title="t('onboarding.pendingTitle')" :sub-title="t('onboarding.pendingDescription')">
    <template #extra>
      <ElButton type="primary" @click="emit('back')">{{ t('onboarding.backToLogin') }}</ElButton>
    </template>
  </ElResult>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { ElButton, ElResult } from 'element-plus'

const emit = defineEmits<{ back: [] }>()
const { t } = useI18n()
</script>
