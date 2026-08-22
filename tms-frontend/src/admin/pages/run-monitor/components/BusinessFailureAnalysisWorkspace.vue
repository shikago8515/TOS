<template>
  <!-- eslint-disable vue/no-mutating-props -->
  <BusinessFailureAnalysisPanel
    v-model:module-filter="analysis.moduleFilter.value"
    v-model:work-state="analysis.workState.value"
    :items="analysis.items.value"
    :total="analysis.total.value"
    :page="analysis.page.value"
    :page-size="analysis.pageSize.value"
    :loading="analysis.loading.value"
    :error-message="analysis.error.value"
    :module-options="analysis.moduleOptions.value"
    @search="analysis.search"
    @reset="analysis.reset"
    @open="analysis.open"
    @page-change="analysis.changePage"
    @page-size-change="analysis.changePageSize"
  />
  <BusinessFailureAnalysisDrawer
    v-model="analysis.drawerOpen.value"
    :job="analysis.selectedJob.value"
    :loading="analysis.loading.value"
    :action-loading="analysis.actionLoading.value"
    @review="analysis.review"
    @retry="analysis.retry"
  />
</template>

<script setup lang="ts">
import type { useBusinessFailureAnalysis } from '../composables/useBusinessFailureAnalysis'
import BusinessFailureAnalysisDrawer from './BusinessFailureAnalysisDrawer.vue'
import BusinessFailureAnalysisPanel from './BusinessFailureAnalysisPanel.vue'

defineProps<{ analysis: ReturnType<typeof useBusinessFailureAnalysis> }>()
</script>
