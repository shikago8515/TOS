<template>
  <section class="auxiliary-card" aria-labelledby="ticket-owner-schedule-auxiliary-title">
    <header>
      <div>
        <strong id="ticket-owner-schedule-auxiliary-title">定时任务辅助表（可选）</strong>
        <small>保存后每次定时采集自动复用；数据更新时重新选择文件即可替换。</small>
      </div>
      <span>长期保存</span>
    </header>

    <div class="auxiliary-grid">
      <TicketOwnerScheduleAuxiliaryFileSlot
        title="Release / Unrelease 表"
        subtitle="按 PO Number 补全 Factory"
        :saved-files="savedFiles.release"
        :pending-files="releaseFiles"
        @update:pending-files="$emit('update:releaseFiles', $event)"
        @clear-saved="$emit('clearSaved', 'release')"
      />
      <TicketOwnerScheduleAuxiliaryFileSlot
        title="Factory Price 表"
        subtitle="补全 Working Number 与 Merch"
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
  margin-top: 16px;
  padding: 14px;
  border: 1px solid #dce8f3;
  border-radius: 12px;
  background: #f8fbfe;
}

.auxiliary-card > header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.auxiliary-card > header div {
  display: grid;
  gap: 3px;
  min-width: 0;
}

.auxiliary-card > header strong {
  color: #183247;
  font-size: 13px;
}

.auxiliary-card > header small {
  margin: 0;
  color: #70879a;
  font-size: 11px;
}

.auxiliary-card > header > span {
  flex: none;
  padding: 3px 8px;
  border-radius: 999px;
  color: #15835c;
  background: #e6f8ef;
  font-size: 11px;
}

.auxiliary-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  margin-top: 12px;
}

@media (max-width: 760px) {
  .auxiliary-grid {
    grid-template-columns: 1fr;
  }
}
</style>
