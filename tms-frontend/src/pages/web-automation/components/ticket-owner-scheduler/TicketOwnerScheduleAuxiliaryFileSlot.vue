<template>
  <article class="auxiliary-slot">
    <div class="auxiliary-heading">
      <div class="slot-title-group">
        <b>{{ title }}</b>
        <small>{{ subtitle }}</small>
      </div>
      <button class="select-btn" type="button" @click="fileInput?.click()">
        {{ pendingFiles.length || savedFiles.length ? '更换' : '+ 选择文件' }}
      </button>
      <input
        ref="fileInput"
        type="file"
        accept=".xls,.xlsx,.xlsm"
        multiple
        @change="selectFiles"
      />
    </div>

    <div v-if="pendingFiles.length" class="file-state file-state--pending">
      <div class="file-tags">
        <span
          v-for="file in pendingFiles"
          :key="`${file.name}-${file.size}-${file.lastModified}`"
          class="file-pill"
          :title="file.name"
        >
          <b>{{ file.name }}</b>
          <small>{{ fileSize(file.size) }}</small>
        </span>
      </div>
      <div class="file-action-row">
        <span class="tip-text">待保存</span>
        <button type="button" @click="$emit('update:pendingFiles', [])">取消</button>
      </div>
    </div>

    <div v-else-if="savedFiles.length" class="file-state file-state--saved">
      <div class="file-tags">
        <span
          v-for="file in savedFiles"
          :key="`${file.fileName}-${file.sha256}`"
          class="file-pill"
          :title="file.fileName"
        >
          <b>{{ file.fileName }}</b>
          <small>{{ fileSize(file.fileSize) }}</small>
        </span>
      </div>
      <div class="file-action-row">
        <span class="tip-text">已长期保存</span>
        <button class="danger-btn" type="button" @click="$emit('clearSaved')">移除</button>
      </div>
    </div>

    <p v-else class="file-empty">未上传保持为空，不影响自动采集</p>
  </article>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import type { ScheduleAuxiliaryFile } from './auxiliaryFiles'

defineProps<{
  title: string
  subtitle: string
  savedFiles: ScheduleAuxiliaryFile[]
  pendingFiles: File[]
}>()

const emit = defineEmits<{
  'update:pendingFiles': [files: File[]]
  clearSaved: []
}>()

const fileInput = ref<HTMLInputElement | null>(null)

function selectFiles(event: Event): void {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files || []).filter((file) => /\.(xls|xlsx|xlsm)$/i.test(file.name))
  emit('update:pendingFiles', files)
  input.value = ''
}

function fileSize(value: number): string {
  if (value < 1024 * 1024) return `${Math.max(1, Math.round(value / 1024))} KB`
  return `${(value / 1024 / 1024).toFixed(1)} MB`
}
</script>

<style scoped>
.auxiliary-slot {
  min-width: 0;
  padding: 8px 10px;
  border: 1px solid #e2ebf3;
  border-radius: 8px;
  background: #ffffff;
}

.auxiliary-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.slot-title-group {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
}

.slot-title-group b {
  color: #1e293b;
  font-size: 12px;
  white-space: nowrap;
}

.slot-title-group small {
  color: #64748b;
  font-size: 10px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.auxiliary-heading input {
  display: none;
}

.select-btn {
  flex: none;
  padding: 2px 8px;
  border: 1px solid #bae6fd;
  border-radius: 4px;
  color: #0284c7;
  background: #f0f9ff;
  cursor: pointer;
  font-size: 11px;
  font-weight: 600;
  transition: all 0.15s ease;
}

.select-btn:hover {
  background: #e0f2fe;
  border-color: #7dd3fc;
}

.file-state {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px dashed #e2e8f0;
}

.file-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  min-width: 0;
  flex: 1;
}

.file-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 6px;
  border-radius: 4px;
  background: #f1f5f9;
  color: #334155;
  font-size: 10px;
  max-width: 100%;
}

.file-pill b {
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-pill small {
  color: #64748b;
  flex-shrink: 0;
}

.file-action-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.tip-text {
  font-size: 10px;
  color: #10b981;
}

.file-state--pending .tip-text {
  color: #d97706;
}

.file-action-row button {
  padding: 0;
  border: 0;
  background: transparent;
  color: #64748b;
  cursor: pointer;
  font-size: 10px;
  text-decoration: underline;
}

.file-action-row button.danger-btn {
  color: #ef4444;
}

.file-empty {
  margin: 4px 0 0;
  color: #94a3b8;
  font-size: 10px;
  line-height: 1.3;
}
</style>
