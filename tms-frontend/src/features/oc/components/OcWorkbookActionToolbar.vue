<template>
  <div class="workbook-toolbar" :aria-label="toolbarLabel">
    <slot name="leading" />
    <ElButton
      class="workbook-save"
      type="primary"
      size="small"
      :icon="Check"
      :loading="saving"
      :disabled="saveDisabled"
      @click="$emit('save')"
    >
      保存更改
    </ElButton>
    <span v-if="unsavedCount" class="save-pulse" aria-hidden="true" />
    <span class="toolbar-divider" />
    <ElButton text size="small" :icon="ArrowLeft" :disabled="undoDisabled" @click="$emit('undo')">撤销</ElButton>
    <ElButton text size="small" :icon="ArrowRight" :disabled="redoDisabled" @click="$emit('redo')">重做</ElButton>
    <span class="toolbar-divider" />
    <ElButton text size="small" :icon="CopyDocument" :disabled="copyDisabled" @click="$emit('copy')">复制</ElButton>
    <ElButton text size="small" :icon="DocumentCopy" :disabled="pasteDisabled" @click="$emit('paste')">粘贴</ElButton>
    <ElButton text size="small" :icon="Delete" :disabled="deleteDisabled" @click="$emit('delete')">删除行</ElButton>
    <ElButton text size="small" :icon="EditPen" :disabled="batchEditDisabled" @click="$emit('batch-edit')">批量修改</ElButton>
    <slot name="after-edit-actions" />
    <span class="toolbar-divider" />
    <ElButton text size="small" :icon="Upload" :loading="importing" @click="$emit('import')">导入</ElButton>
    <ElButton text size="small" :icon="Download" :loading="exporting" @click="$emit('export')">导出</ElButton>
    <OcWorkbookAppearancePopover
      v-if="appearance"
      :model-value="appearance"
      @update:model-value="$emit('update:appearance', $event)"
    />
    <slot name="after-appearance" />
    <ElDropdown v-if="$slots['more-menu']" trigger="click" @command="emitMoreCommand">
      <ElButton text size="small" :icon="MoreFilled">更多</ElButton>
      <template #dropdown>
        <ElDropdownMenu>
          <slot name="more-menu" />
        </ElDropdownMenu>
      </template>
    </ElDropdown>
    <span class="toolbar-divider" />
    <ElButton
      class="fullscreen-toggle"
      text
      size="small"
      :icon="FullScreen"
      @click="$emit('toggle-fullscreen')"
    >
      {{ isPageFullscreen ? '退出全屏' : '全屏' }}
    </ElButton>
  </div>
</template>

<script setup lang="ts">
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CopyDocument,
  Delete,
  DocumentCopy,
  Download,
  EditPen,
  FullScreen,
  MoreFilled,
  Upload,
} from '@element-plus/icons-vue'

import OcWorkbookAppearancePopover from './OcWorkbookAppearancePopover.vue'
import type { WorkbookAppearance } from './workbookAppearance'

withDefaults(defineProps<{
  toolbarLabel: string
  appearance?: WorkbookAppearance
  saving?: boolean
  importing?: boolean
  exporting?: boolean
  unsavedCount?: number
  saveDisabled?: boolean
  undoDisabled?: boolean
  redoDisabled?: boolean
  copyDisabled?: boolean
  pasteDisabled?: boolean
  deleteDisabled?: boolean
  batchEditDisabled?: boolean
  isPageFullscreen?: boolean
}>(), {
  appearance: undefined,
  saving: false,
  importing: false,
  exporting: false,
  unsavedCount: 0,
  saveDisabled: false,
  undoDisabled: false,
  redoDisabled: false,
  copyDisabled: false,
  pasteDisabled: false,
  deleteDisabled: false,
  batchEditDisabled: false,
  isPageFullscreen: false,
})

const emit = defineEmits<{
  save: []
  undo: []
  redo: []
  copy: []
  paste: []
  delete: []
  'batch-edit': []
  import: []
  export: []
  'update:appearance': [value: WorkbookAppearance]
  'more-command': [command: string]
  'toggle-fullscreen': []
}>()

function emitMoreCommand(command: string | number | object): void {
  emit('more-command', String(command))
}
</script>
