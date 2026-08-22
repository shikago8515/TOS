<template>
  <ElResult icon="warning" :title="t('access.deniedTitle')" :sub-title="t('access.deniedDescription')">
    <template #extra>
      <ElButton type="primary" @click="emit('back')">{{ t('auth.backToWorkspace') }}</ElButton>
    </template>
  </ElResult>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { ElButton, ElResult } from 'element-plus'

const emit = defineEmits<{ back: [] }>()
const { t } = useI18n()
</script>
