<template>
  <footer class="workbook-footer">
    <nav class="sheet-tabs" aria-label="OC 工作表">
      <button class="sheet-nav" type="button" aria-label="工作表导航">‹</button>
      <button
        v-for="sheet in sheets"
        :key="sheet.key"
        :class="['sheet-tab', { 'is-active': active === sheet.key }]"
        type="button"
        @click="openSheet(sheet.route)"
      >
        {{ sheet.label }}
      </button>
      <ElPopover v-model:visible="pickerVisible" placement="top-start" trigger="click" :width="250">
        <div class="sheet-picker">
          <strong>打开工作表</strong>
          <p>选择需要切换的数据工作表。</p>
          <button
            v-for="sheet in sheets"
            :key="sheet.key"
            type="button"
            :class="{ 'is-current': active === sheet.key }"
            @click="openSheet(sheet.route)"
          >
            <span>{{ sheet.label }}</span>
            <small>{{ sheet.description }}</small>
          </button>
        </div>
        <template #reference>
          <button class="sheet-add" type="button" aria-label="打开工作表" title="打开工作表">+</button>
        </template>
      </ElPopover>
    </nav>
    <div class="sheet-status">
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
import { computed, ref } from 'vue'
import { Minus, Plus } from '@element-plus/icons-vue'
import { useRouter } from 'vue-router'

import { preserveWorkbookFullscreenForNavigation } from '../../../shared/composables/useWorkbookFullscreen'
import { useWorkbookZoom } from '../../../shared/composables/useWorkbookZoom'

export type OcWorkbookSheet = 'all-styles' | 'delay-report' | 'factory-oc' | 'oc-available'

const props = withDefaults(defineProps<{
  active: OcWorkbookSheet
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

const router = useRouter()
const pickerVisible = ref(false)
const {
  zoomPercent,
  canDecreaseZoom,
  canIncreaseZoom,
  decreaseZoom,
  increaseZoom,
  resetZoom,
} = useWorkbookZoom()
const sheets = [
  { key: 'all-styles', label: 'All Styles', route: '/database/all-styles', description: '款式、工厂与 FC 主数据' },
  { key: 'delay-report', label: 'Delay Report', route: '/database/delay-report', description: 'PO 延误数据维护与 Excel 导入' },
  { key: 'factory-oc', label: 'Factory OC', route: '/database/factory-oc', description: '工厂月度产能维护' },
  { key: 'oc-available', label: 'OC Available', route: '/sophia/oc-available', description: '产能可用量明细与汇总' },
] as const

const totalLabel = computed(() => props.totalText || `共 ${props.totalRows.toLocaleString()} 行`)

function openSheet(route: string): void {
  pickerVisible.value = false
  if (router.currentRoute.value.path !== route) {
    preserveWorkbookFullscreenForNavigation()
    void router.push(route)
  }
}
</script>

<style scoped>
.sheet-picker {
  display: grid;
  gap: 5px;
}

.sheet-picker > strong {
  color: #1f3046;
  font-size: 13px;
}

.sheet-picker > p {
  margin: 0 0 5px;
  color: #738399;
  font-size: 11px;
}

.sheet-picker > button {
  display: grid;
  gap: 2px;
  width: 100%;
  padding: 8px 10px;
  color: #324359;
  text-align: left;
  border: 1px solid transparent;
  border-radius: 6px;
  background: #f7f9fa;
  cursor: pointer;
}

.sheet-picker > button:hover,
.sheet-picker > button.is-current {
  color: #08766e;
  border-color: #bfe4df;
  background: #edf8f6;
}

.sheet-picker span {
  font-size: 12px;
  font-weight: 700;
}

.sheet-picker small {
  color: #78889b;
  font-size: 10px;
}
</style>
