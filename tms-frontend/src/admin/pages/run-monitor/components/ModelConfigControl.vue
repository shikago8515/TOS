<template>
  <ElButton v-if="isPlatformAdmin && showTrigger" plain @click="show">
    <ElIcon><Setting /></ElIcon>{{ t('runMonitor.modelConfigAction') }}
  </ElButton>
  <ModelConfigDialog
    v-if="isPlatformAdmin"
    v-model:open="modelConfig.open.value"
    :config="modelConfig.config.value"
    :draft="modelConfig.draft.value"
    :loading="modelConfig.loading.value"
    :loaded="modelConfig.loaded.value"
    :saving="modelConfig.saving.value"
    :testing="modelConfig.testing.value"
    :clearing="modelConfig.clearing.value"
    :error-message="modelConfig.errorMessage.value"
    :test-message="modelConfig.testMessage.value"
    :test-succeeded="modelConfig.testSucceeded.value"
    :balance-loading="modelConfig.balanceLoading.value"
    :deep-seek-balance="modelConfig.deepSeekBalance.value"
    :balance-error="modelConfig.balanceError.value"
    @save="modelConfig.save"
    @test="modelConfig.test"
    @refresh-balance="modelConfig.refreshDeepSeekBalance"
    @clear-key="modelConfig.clearKey"
    @reload="modelConfig.load"
  />
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElButton, ElIcon } from 'element-plus'
import { Setting } from '@element-plus/icons-vue'

import { useAuthStore } from '../../../../app/stores/authStore'
import { tosRoleCodes } from '../../../../domain/accessControl'
import { useModelConfig } from '../composables/useModelConfig'
import ModelConfigDialog from './ModelConfigDialog.vue'

withDefaults(defineProps<{ showTrigger?: boolean }>(), {
  showTrigger: true,
})

const { t } = useI18n()
const authStore = useAuthStore()
const modelConfig = useModelConfig()
const isPlatformAdmin = computed(() => (
  authStore.user?.roleCodes.includes(tosRoleCodes.platformAdmin) === true
))

function show(): void {
  if (isPlatformAdmin.value) modelConfig.show()
}

defineExpose({ show })
</script>
