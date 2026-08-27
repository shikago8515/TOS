<template>
  <section class="auxiliary-card" aria-labelledby="ticket-owner-schedule-auxiliary-title">
    <header class="auxiliary-header">
      <div class="header-left">
        <strong id="ticket-owner-schedule-auxiliary-title">辅助数据表（可选）</strong>
        <small>每次自动复用 · 长期保存</small>
      </div>
    </header>

    <div class="auxiliary-grid">
      <TicketOwnerScheduleAuxiliaryFileSlot
        title="Release / Unrelease 表"
        subtitle="补全 Factory"
        :saved-files="savedFiles.release"
        :pending-files="releaseFiles"
        @update:pending-files="$emit('update:releaseFiles', $event)"
        @clear-saved="$emit('clearSaved', 'release')"
      />
      <TicketOwnerScheduleAuxiliaryFileSlot
        title="Factory Price 表"
        subtitle="补全 Working No 与 Merch"
        :saved-files="savedFiles.factoryPrice"
        :pending-files="factoryPriceFiles"
        @update:pending-files="$emit('update:factoryPriceFiles', $event)"
        @clear-saved="$emit('clearSaved', 'factoryPrice')"
      />
    </div>
  </section>
</template>

<script setup lang="ts">
import type { ScheduleAuxiliaryFiles } from './auxiliaryFiles'
import TicketOwnerScheduleAuxiliaryFileSlot from './TicketOwnerScheduleAuxiliaryFileSlot.vue'

defineProps<{
  savedFiles: ScheduleAuxiliaryFiles
  releaseFiles: File[]
  factoryPriceFiles: File[]
}>()

defineEmits<{
  'update:releaseFiles': [files: File[]]
  'update:factoryPriceFiles': [files: File[]]
  clearSaved: [fileType: 'release' | 'factoryPrice']
}>()
</script>

<style scoped>
.auxiliary-card {
  padding: 8px 12px 10px;
  border: 1px solid #dce8f3;
  border-radius: 10px;
  background: #f8fbfe;
}

.auxiliary-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}

.header-left {
  display: flex;
  align-items: center;
  gap: 8px;
}

.header-left strong {
  color: #183247;
  font-size: 12px;
  font-weight: 700;
}

.header-left small {
  color: #64748b;
  font-size: 11px;
}

.auxiliary-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

@media (max-width: 760px) {
  .auxiliary-grid {
    grid-template-columns: 1fr;
  }
}
</style>
