<template>
  <!-- eslint-disable vue/no-mutating-props -->
  <BusinessFollowUpPanel
    v-model:module-filter="business.moduleFilter.value"
    v-model:status-filter="business.statusFilter.value"
    :items="business.items.value"
    :total="business.total.value"
    :page="business.page.value"
    :page-size="business.pageSize.value"
    :loading="business.loading.value"
    :error-message="business.error.value"
    :module-options="business.moduleOptions.value"
    @search="business.search"
    @reset="business.reset"
    @open="business.open"
    @page-change="business.changePage"
    @page-size-change="business.changePageSize"
  />
  <BusinessFollowUpDrawer
    v-model="business.drawerOpen.value"
    :run="business.selectedRun.value"
    :detail="business.selectedDetail.value"
    :loading="business.detailLoading.value"
    :error-message="business.detailError.value"
    :action-loading="business.actionLoading.value"
    @update-status="business.updateStatus"
  />
</template>

<script setup lang="ts">
import type { useBusinessFollowUp } from '../composables/useBusinessFollowUp'
import BusinessFollowUpDrawer from './BusinessFollowUpDrawer.vue'
import BusinessFollowUpPanel from './BusinessFollowUpPanel.vue'

defineProps<{ business: ReturnType<typeof useBusinessFollowUp> }>()
</script>
