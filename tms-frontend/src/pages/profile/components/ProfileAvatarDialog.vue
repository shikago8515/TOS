<template>
  <ElDialog
    :model-value="open"
    width="480px"
    class="profile-avatar-dialog"
    title="设置头像"
    append-to-body
    destroy-on-close
    @closed="resetSelection"
    @update:model-value="emit('update:open', $event)"
  >
    <div class="profile-avatar-dialog__content">
      <div class="profile-avatar-dialog__preview" :class="{ 'has-selection': previewUrl }">
        <img v-if="previewUrl" :src="previewUrl" alt="待上传头像预览" />
        <UserAvatar
          v-else
          :user-id="profile.id"
          :display-name="profile.displayName"
          :username="profile.username"
          :size="112"
          shape="rounded"
        />
      </div>

      <div class="profile-avatar-dialog__copy">
        <strong>{{ selectedFile ? selectedFile.name : '选择一张清晰的个人头像' }}</strong>
        <p>支持 PNG、JPG、JPEG、WebP，文件不超过 3 MB。建议使用正方形图片。</p>
      </div>

      <input
        ref="fileInput"
        class="profile-avatar-dialog__input"
        type="file"
        :accept="avatarFileAccept"
        @change="handleFileChange"
      />

      <ElAlert v-if="validationMessage" :title="validationMessage" type="error" :closable="false" show-icon />

      <div class="profile-avatar-dialog__select-row">
        <ElButton :disabled="saving" @click="fileInput?.click()">选择图片</ElButton>
        <span v-if="selectedFile">{{ formatFileSize(selectedFile.size) }}</span>
      </div>
    </div>

    <template #footer>
      <div class="profile-avatar-dialog__actions">
        <ElButton
          v-if="avatarStore.hasAvatar && !selectedFile"
          type="danger"
          plain
          :loading="saving"
          @click="emit('remove')"
        >
          删除头像
        </ElButton>
        <span class="profile-avatar-dialog__actions-spacer" />
        <ElButton :disabled="saving" @click="emit('update:open', false)">取消</ElButton>
        <ElButton type="primary" :loading="saving" :disabled="!selectedFile" @click="submitSelection">
          保存头像
        </ElButton>
      </div>
    </template>
  </ElDialog>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { ElAlert, ElButton, ElDialog } from 'element-plus'

import { avatarFileAccept, validateAvatarFile } from '../../../features/avatar/avatarApi'
import { useAvatarStore } from '../../../features/avatar/avatarStore'
import UserAvatar from '../../../features/avatar/UserAvatar.vue'
import type { ProfileOverview } from '../profileTypes'

defineProps<{
  open: boolean
  profile: ProfileOverview
  saving: boolean
}>()

const emit = defineEmits<{
  'update:open': [open: boolean]
  submit: [file: File]
  remove: []
}>()

const avatarStore = useAvatarStore()
const fileInput = ref<HTMLInputElement>()
const selectedFile = ref<File | null>(null)
const previewUrl = ref('')
const validationMessage = ref('')

function handleFileChange(event: Event): void {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  validationMessage.value = ''
  if (!file) return
  try {
    validateAvatarFile(file)
    releasePreview()
    selectedFile.value = file
    previewUrl.value = URL.createObjectURL(file)
  } catch (error) {
    selectedFile.value = null
    validationMessage.value = error instanceof Error ? error.message : '头像文件无效。'
    input.value = ''
  }
}

function submitSelection(): void {
  if (selectedFile.value) emit('submit', selectedFile.value)
}

function resetSelection(): void {
  releasePreview()
  selectedFile.value = null
  validationMessage.value = ''
  if (fileInput.value) fileInput.value.value = ''
}

function releasePreview(): void {
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value)
  previewUrl.value = ''
}

function formatFileSize(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}
</script>

<style scoped>
.profile-avatar-dialog__content {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16px;
  padding: 8px 6px 4px;
}

.profile-avatar-dialog__preview {
  display: grid;
  width: 124px;
  height: 124px;
  place-items: center;
  border: 1px solid color-mix(in srgb, var(--el-color-primary) 22%, var(--el-border-color));
  border-radius: 30px;
  background: color-mix(in srgb, var(--el-color-primary) 6%, var(--el-fill-color-lighter));
  box-shadow: 0 14px 30px color-mix(in srgb, var(--el-color-primary) 12%, transparent);
}

.profile-avatar-dialog__preview img {
  width: 112px;
  height: 112px;
  border-radius: 26px;
  object-fit: cover;
}

.profile-avatar-dialog__copy { text-align: center; }
.profile-avatar-dialog__copy strong { color: var(--el-text-color-primary); font-size: 15px; }
.profile-avatar-dialog__copy p {
  margin: 6px 0 0;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 1.6;
}

.profile-avatar-dialog__input { display: none; }
.profile-avatar-dialog__select-row { display: flex; align-items: center; gap: 10px; }
.profile-avatar-dialog__select-row span { color: var(--el-text-color-secondary); font-size: 12px; }
.profile-avatar-dialog__actions { display: flex; align-items: center; width: 100%; }
.profile-avatar-dialog__actions-spacer { flex: 1; }
</style>
