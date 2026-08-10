<template>
  <article>
    <div class="auxiliary-heading">
      <div>
        <b>{{ title }}</b>
        <small>{{ subtitle }}</small>
      </div>
      <button type="button" @click="fileInput?.click()">
        {{ pendingFiles.length || savedFiles.length ? '选择更新' : '选择文件' }}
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
      <div>
        <span v-for="file in pendingFiles" :key="`${file.name}-${file.size}-${file.lastModified}`" :title="file.name">
          <b>{{ file.name }}</b>
          <small>{{ fileSize(file.size) }}</small>
        </span>
      </div>
      <p>保存任务后替换当前文件</p>
      <button type="button" @click="$emit('update:pendingFiles', [])">取消本次更新</button>
    </div>

    <div v-else-if="savedFiles.length" class="file-state file-state--saved">
      <div>
        <span v-for="file in savedFiles" :key="`${file.fileName}-${file.sha256}`" :title="file.fileName">
          <b>{{ file.fileName }}</b>
          <small>{{ fileSize(file.fileSize) }}</small>
        </span>
      </div>
      <p>已保存，定时任务将自动使用</p>
      <button type="button" @click="$emit('clearSaved')">移除已保存文件</button>
    </div>

    <p v-else class="file-empty">未上传时对应补全字段保持为空，不影响定时采集。</p>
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
article {
  min-width: 0;
  padding: 12px;
  border: 1px solid #e2ebf3;
  border-radius: 10px;
  background: #fff;
}

.auxiliary-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.auxiliary-heading div {
  display: grid;
  gap: 3px;
  min-width: 0;
}

.auxiliary-heading b {
  color: #183247;
  font-size: 13px;
}

.auxiliary-heading small,
.file-empty,
.file-state p {
  margin: 0;
  color: #70879a;
  font-size: 11px;
}

.auxiliary-heading input {
  display: none;
}

.auxiliary-heading > button,
.file-state > button {
  flex: none;
  border: 0;
  color: #078ac2;
  background: transparent;
  cursor: pointer;
  font-size: 12px;
}

.file-state {
  display: grid;
  gap: 7px;
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px dashed #dce6ee;
}

.file-state > div {
  display: grid;
  gap: 5px;
}

.file-state span {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
  color: #314b60;
  font-size: 11px;
}

.file-state span b {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-state span small {
  flex: none;
  color: #8497a7;
}

.file-state--pending p {
  color: #b46a07;
}

.file-state--saved p {
  color: #15835c;
}

.file-state > button {
  justify-self: start;
  padding: 0;
  color: #8a5b55;
  font-size: 11px;
}

.file-empty {
  display: block;
  margin-top: 10px;
  line-height: 1.5;
}
</style>
