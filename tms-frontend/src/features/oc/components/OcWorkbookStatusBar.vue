<template>
  <footer class="workbook-footer">
    <div class="workbook-status">
      <span v-if="unsavedCount" class="pending-status"><i />{{ unsavedCount }} 处未保存</span>
      <span>{{ totalLabel }}</span>
      <span v-if="showSelection">已选择 {{ selectedRows }} 行</span>
      <div class="zoom-control" role="group" aria-label="工作表缩放">
        <button
          class="zoom-control__button"
          type="button"
          aria-label="缩小工作表"
          title="缩小工作表"
          :disabled="!canDecreaseZoom"
          @click="decreaseZoom"
        >
          <ElIcon><Minus /></ElIcon>
        </button>
        <button
          class="zoom-control__value"
          type="button"
          aria-label="重置工作表缩放为 100%"
          title="重置为 100%"
          @click="resetZoom"
        >
          {{ zoomPercent }}%
        </button>
        <button
          class="zoom-control__button"
          type="button"
          aria-label="放大工作表"
          title="放大工作表"
          :disabled="!canIncreaseZoom"
          @click="increaseZoom"
        >
          <ElIcon><Plus /></ElIcon>
        </button>
      </div>
    </div>
  </footer>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { Minus, Plus } from '@element-plus/icons-vue'

import { useWorkbookZoom } from '../../../shared/composables/useWorkbookZoom'

const props = withDefaults(defineProps<{
  totalRows?: number
  selectedRows?: number
  unsavedCount?: number
  totalText?: string
  showSelection?: boolean
}>(), {
  totalRows: 0,
  selectedRows: 0,
  unsavedCount: 0,
  totalText: '',
  showSelection: true,
})

const {
  zoomPercent,
  canDecreaseZoom,
  canIncreaseZoom,
  decreaseZoom,
  increaseZoom,
  resetZoom,
} = useWorkbookZoom()

const totalLabel = computed(() => props.totalText || `共 ${props.totalRows.toLocaleString()} 行`)
</script>
