<template>
  <DownloadCenterPage
    :admin-mode="props.adminMode"
    :backend-target="props.backendTarget"
  />
</template>

<script setup lang="ts">
import DownloadCenterPage from '../../pages/download-center/DownloadCenterPage.vue'
import type { BackendTarget } from '../../shared/api/backendClient'

defineOptions({ name: 'DownloadCenterWorkspace' })

const props = withDefaults(defineProps<{
  adminMode?: boolean
  backendTarget?: BackendTarget
}>(), {
  adminMode: false,
  backendTarget: 'remote',
})
</script>
