<template>
  <ElDialog
    :model-value="open"
    class="profile-edit-dialog"
    width="480px"
    destroy-on-close
    align-center
    @close="$emit('update:open', false)"
  >
    <template #header>
      <div class="dialog-header">
        <div class="dialog-header__icon">
          <ElIcon><EditPen /></ElIcon>
        </div>
        <div>
          <h3>编辑显示名称</h3>
          <p>更新您的公开展示名称</p>
        </div>
      </div>
    </template>

    <ElForm label-position="top" class="dialog-form" @submit.prevent="submit">
      <ElFormItem label="显示名称" :error="fieldError">
        <ElInput
          v-model="displayName"
          maxlength="96"
          show-word-limit
          autocomplete="name"
          placeholder="请输入新的显示名称"
        >
          <template #prefix>
            <ElIcon><User /></ElIcon>
          </template>
        </ElInput>
      </ElFormItem>

      <ElAlert type="info" :closable="false" show-icon>
        <template #title>
          <span>账号敏感信息提示</span>
        </template>
        登录账号和验证邮箱为核心凭据，如需修改请联系管理员或使用专用的邮箱重新验证流程。
      </ElAlert>
    </ElForm>

    <template #footer>
      <div class="dialog-footer">
        <ElButton @click="$emit('update:open', false)">取消</ElButton>
        <ElButton type="primary" :loading="saving" @click="submit">保存更改</ElButton>
      </div>
    </template>
  </ElDialog>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue'
import { EditPen, User } from '@element-plus/icons-vue'
import { ElAlert, ElButton, ElDialog, ElForm, ElFormItem, ElIcon, ElInput } from 'element-plus'

const props = defineProps<{
  open: boolean
  initialDisplayName: string
  saving: boolean
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  submit: [displayName: string]
}>()

const displayName = ref('')
const fieldError = ref('')

watch(() => props.open, (open) => {
  if (!open) return
  displayName.value = props.initialDisplayName
  fieldError.value = ''
})

function submit(): void {
  const normalized = displayName.value.trim()
  if (!normalized) {
    fieldError.value = '显示名称不能为空。'
    return
  }
  fieldError.value = ''
  emit('submit', normalized)
}
</script>

<style scoped>
.dialog-header {
  display: flex;
  align-items: center;
  gap: 12px;
}

.dialog-header__icon {
  width: 40px;
  height: 40px;
  display: grid;
  place-items: center;
  border-radius: 10px;
  background: color-mix(in srgb, var(--el-color-primary) 12%, transparent);
  color: var(--el-color-primary);
  font-size: 20px;
}

.dialog-header h3 {
  margin: 0;
  color: var(--el-text-color-primary);
  font-size: 17px;
  font-weight: 700;
}

.dialog-header p {
  margin: 2px 0 0;
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.dialog-form {
  padding: 6px 0;
}

.dialog-form :deep(.el-form-item__label) {
  font-weight: 650;
  color: var(--el-text-color-primary);
}

.dialog-form :deep(.el-input__wrapper) {
  min-height: 42px;
  border-radius: 10px;
  background: var(--el-fill-color-light);
}

.dialog-form :deep(.el-alert) {
  margin-top: 16px;
  border-radius: 10px;
}

.dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
}

.dialog-footer .el-button {
  min-height: 38px;
  border-radius: 8px;
  font-weight: 600;
  padding: 0 20px;
}
</style>
