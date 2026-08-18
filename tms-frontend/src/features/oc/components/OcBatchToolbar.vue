<template>
  <div class="oc-batch-toolbar" role="toolbar" aria-label="OC 批量编辑工具栏">
    <template v-if="!editing">
      <el-tooltip content="开始批量编辑" placement="top">
        <el-button
          type="primary"
          :disabled="disabled"
          aria-label="开始批量编辑"
          @click="emit('begin')"
        >
          <AppIcon name="grid" />
        </el-button>
      </el-tooltip>
    </template>

    <template v-else>
      <el-tooltip content="新增一行" placement="top">
        <el-button
          :disabled="disabled || saving"
          aria-label="新增一行"
          @click="emit('add')"
        >
          <AppIcon name="plus" />
        </el-button>
      </el-tooltip>
      <el-tooltip content="复制选中行" placement="top">
        <el-button
          :disabled="disabled || saving || selectedCount === 0"
          aria-label="复制选中行"
          @click="emit('duplicate')"
        >
          <AppIcon name="files" />
        </el-button>
      </el-tooltip>
      <el-tooltip content="删除选中行" placement="top">
        <el-button
          type="danger"
          plain
          :disabled="disabled || saving || selectedCount === 0"
          aria-label="删除选中行"
          @click="emit('delete')"
        >
          <AppIcon name="trash" />
        </el-button>
      </el-tooltip>
      <span v-if="selectedCount > 0" class="oc-batch-toolbar__selection" aria-live="polite">
        已选 {{ selectedCount }} 行
      </span>
      <span class="oc-batch-toolbar__spacer" aria-hidden="true"></span>
      <el-tooltip content="保存全部修改" placement="top">
        <el-button
          type="primary"
          :loading="saving"
          :disabled="disabled || !hasChanges"
          aria-label="保存全部修改"
          @click="emit('save')"
        >
          <AppIcon name="check-circle" />
        </el-button>
      </el-tooltip>
      <el-tooltip content="取消批量编辑" placement="top">
        <el-button
          :disabled="disabled || saving"
          aria-label="取消批量编辑"
          @click="emit('cancel')"
        >
          <AppIcon name="x" />
        </el-button>
      </el-tooltip>
    </template>
  </div>
</template>

<script setup lang="ts">
import AppIcon from '../../../shared/ui/AppIcon.vue'

interface OcBatchToolbarProps {
  editing: boolean
  selectedCount?: number
  hasChanges?: boolean
  saving?: boolean
  disabled?: boolean
}

interface OcBatchToolbarEmits {
  begin: []
  add: []
  duplicate: []
  delete: []
  save: []
  cancel: []
}

withDefaults(defineProps<OcBatchToolbarProps>(), {
  selectedCount: 0,
  hasChanges: false,
  saving: false,
  disabled: false,
})

const emit = defineEmits<OcBatchToolbarEmits>()
</script>

<style scoped>
.oc-batch-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 32px;
}

.oc-batch-toolbar :deep(.el-button + .el-button) {
  margin-left: 0;
}

.oc-batch-toolbar__selection {
  color: var(--el-text-color-secondary);
  font-size: 13px;
  white-space: nowrap;
}

.oc-batch-toolbar__spacer {
  flex: 1 1 auto;
}
</style>
