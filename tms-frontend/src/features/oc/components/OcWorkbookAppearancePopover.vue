<template>
  <ElPopover placement="bottom-end" trigger="click" :width="280">
    <div class="workbook-appearance-panel">
      <strong>表格样式</strong>
      <label>
        <span>字体</span>
        <ElSelect :model-value="modelValue.fontFamily" size="small" @change="update('fontFamily', $event)">
          <ElOption label="系统字体" value="system" />
          <ElOption label="Arial" value="arial" />
          <ElOption label="Aptos / Calibri" value="aptos" />
        </ElSelect>
      </label>
      <label>
        <span>字号</span>
        <ElSelect :model-value="modelValue.fontSize" size="small" @change="update('fontSize', $event)">
          <ElOption label="紧凑" value="compact" />
          <ElOption label="标准" value="standard" />
          <ElOption label="大字体" value="large" />
        </ElSelect>
      </label>
      <label>
        <span>表格颜色</span>
        <ElSelect :model-value="modelValue.color" size="small" @change="update('color', $event)">
          <ElOption label="TOS 青绿" value="tos" />
          <ElOption label="Excel 绿" value="excel" />
          <ElOption label="商务蓝" value="blue" />
        </ElSelect>
      </label>
    </div>
    <template #reference>
      <ElButton text size="small" :icon="Brush">表格样式</ElButton>
    </template>
  </ElPopover>
</template>

<script setup lang="ts">
import { Brush } from '@element-plus/icons-vue'

import type { WorkbookAppearance } from './workbookAppearance'

const props = defineProps<{
  modelValue: WorkbookAppearance
}>()

const emit = defineEmits<{
  'update:modelValue': [value: WorkbookAppearance]
}>()

function update<Key extends keyof WorkbookAppearance>(key: Key, value: unknown): void {
  emit('update:modelValue', { ...props.modelValue, [key]: String(value) })
}
</script>

<style scoped>
.workbook-appearance-panel {
  display: grid;
  gap: 12px;
}

.workbook-appearance-panel > strong {
  color: #17263a;
  font-size: 13px;
}

.workbook-appearance-panel label {
  display: grid;
  grid-template-columns: 72px minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  color: #607086;
  font-size: 12px;
}
</style>
