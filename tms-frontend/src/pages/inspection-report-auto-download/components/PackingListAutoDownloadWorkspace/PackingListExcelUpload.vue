<template>
  <div class="pad-field pad-excel-source">
    <span class="pad-field-head">
      <span>{{ text('Excel 文件') }}</span>
      <ElButton
        class="pad-template-button"
        plain
        :loading="templateDownloading"
        :disabled="disabled"
        @click.stop="emit('download-template')"
      >
        <AppIcon name="download" />
        {{ text('下载模板') }}
      </ElButton>
    </span>

    <ElUpload
      ref="uploadRef"
      class="pad-excel-upload"
      drag
      action="#"
      :accept="INSPECTION_REPORT_EXCEL_ACCEPT"
      :auto-upload="false"
      :disabled="disabled"
      :limit="1"
      :show-file-list="false"
      :on-change="handleChange"
      :on-exceed="handleExceed"
    >
      <div class="pad-excel-upload__content" :class="{ 'is-ready': selectedFile }">
        <span class="pad-excel-upload__icon">
          <AppIcon :name="selectedFile ? 'check-circle' : 'upload'" />
        </span>
        <span class="pad-excel-upload__text">
          <strong>{{ selectedFile ? selectedFile.name : text('点击或拖入 Excel 文件') }}</strong>
          <small>
            {{ selectedFile
              ? formatSize(selectedFile.size)
              : text(INSPECTION_REPORT_EXCEL_FORMAT_HINT)
            }}
          </small>
        </span>
        <ElButton
          v-if="selectedFile"
          class="pad-excel-upload__remove"
          text
          type="danger"
          :disabled="disabled"
          @click.stop="clear"
        >
          {{ text('移除') }}
        </ElButton>
      </div>
    </ElUpload>

  </div>
</template>

<script setup lang="ts">
import {
  ElButton,
  ElUpload,
  genFileId,
  type UploadFile,
  type UploadInstance,
  type UploadRawFile,
} from 'element-plus'
import { ref } from 'vue'
import { useAppLanguage } from '../../../../shared/i18n/appLanguage'
import AppIcon from '../../../../shared/ui/AppIcon.vue'
import {
  INSPECTION_REPORT_EXCEL_ACCEPT,
  INSPECTION_REPORT_EXCEL_FORMAT_HINT,
  isInspectionReportExcelFileName,
} from '../../inspectionReportFileFormats'

defineProps<{
  disabled: boolean
  selectedFile: File | null
  templateDownloading: boolean
}>()

const emit = defineEmits<{
  clear: []
  'download-template': []
  invalid: []
  select: [file: File]
}>()

const { text } = useAppLanguage()
const uploadRef = ref<UploadInstance>()

function handleChange(uploadFile: UploadFile): void {
  const file = uploadFile.raw
  if (!file) return
  if (!isInspectionReportExcelFileName(file.name)) {
    uploadRef.value?.clearFiles()
    emit('invalid')
    return
  }
  emit('select', file)
}

function handleExceed(files: File[]): void {
  const file = files[0] as UploadRawFile | undefined
  if (!file) return
  uploadRef.value?.clearFiles()
  file.uid = genFileId()
  uploadRef.value?.handleStart(file)
}

function clear(): void {
  uploadRef.value?.clearFiles()
  emit('clear')
}

function formatSize(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}
</script>

<style scoped>
.pad-excel-source {
  gap: 10px;
}

.pad-field-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 32px;
  color: var(--ink);
  font-size: 12px;
  font-weight: 750;
}

.pad-template-button {
  min-height: 30px;
  padding: 0 11px;
  border-radius: 8px;
  color: var(--teal);
  border-color: #b7d4d2;
  background: var(--teal-soft);
  font-weight: 700;
}

.pad-template-button :deep(span) {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.pad-template-button :deep(svg) {
  width: 14px;
  height: 14px;
}

.pad-excel-upload {
  width: 100%;
}

.pad-excel-upload :deep(.el-upload),
.pad-excel-upload :deep(.el-upload-dragger) {
  width: 100%;
}

.pad-excel-upload :deep(.el-upload-dragger) {
  min-height: 76px;
  padding: 12px 14px;
  border: 1px dashed #bdcad8;
  border-radius: 10px;
  background: var(--surface-muted);
  transition: border-color 160ms ease, background 160ms ease, box-shadow 160ms ease;
}

.pad-excel-upload :deep(.el-upload-dragger:hover) {
  border-color: var(--teal);
  background: var(--teal-soft);
}

.pad-excel-upload :deep(.el-upload.is-dragover .el-upload-dragger) {
  border-color: var(--teal);
  background: var(--teal-soft);
  box-shadow: var(--focus-ring);
}

.pad-excel-upload__content {
  display: grid;
  grid-template-columns: 38px minmax(0, 1fr) auto;
  gap: 11px;
  align-items: center;
  min-height: 50px;
  text-align: left;
}

.pad-excel-upload__icon {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  border-radius: 9px;
  color: var(--teal);
  background: var(--teal-soft);
}

.pad-excel-upload__icon :deep(svg) {
  width: 19px;
  height: 19px;
}

.pad-excel-upload__content.is-ready .pad-excel-upload__icon {
  color: #fff;
  background: var(--teal);
}

.pad-excel-upload__text {
  min-width: 0;
}

.pad-excel-upload__text strong,
.pad-excel-upload__text small {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pad-excel-upload__text strong {
  color: var(--ink);
  font-size: 12px;
  font-weight: 750;
}

.pad-excel-upload__text small {
  margin-top: 4px;
  color: var(--muted);
  font-size: 11px;
}

.pad-excel-upload__remove {
  padding: 0 6px;
}

</style>
