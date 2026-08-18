<template>
  <section class="agent-composer" aria-label="消息编辑器">
    <div
      class="agent-composer__dropzone"
      :class="{ 'agent-composer__dropzone--disabled': busy }"
      data-testid="agent-dropzone"
      :tabindex="busy ? -1 : 0"
      role="button"
      :aria-disabled="busy"
      aria-label="拖放文件到此处，或按回车选择文件"
      @click="openFilePicker"
      @keydown.enter.prevent="openFilePicker"
      @keydown.space.prevent="openFilePicker"
      @dragover.prevent
      @drop.prevent="handleDrop"
    >
      <label for="tos-agent-file-input" @click.stop>添加文件</label>
      <span>支持 Excel / PDF，可混合选择，最多 20 个</span>
      <input
        id="tos-agent-file-input"
        ref="fileInput"
        type="file"
        multiple
        accept=".xls,.xlsx,.xlsm,.pdf"
        aria-label="选择 Agent 附件"
        :disabled="busy"
        @click.stop
        @change="handleFileInput"
      >
    </div>

    <div v-if="files.length" class="agent-composer__files" aria-label="待发送文件">
      <div v-for="file in files" :key="file.name" class="agent-composer__file">
        <span><strong>{{ fileBasename(file.name) }}</strong> {{ formatFileSize(file.size) }}</span>
        <button
          type="button"
          :aria-label="`移除 ${fileBasename(file.name)}`"
          :disabled="busy"
          @click="removeFile(file)"
        >×</button>
      </div>
      <button
        class="agent-composer__clear"
        type="button"
        :disabled="busy"
        @click="clearFiles"
      >清空文件</button>
    </div>

    <p v-if="fileError" class="agent-composer__error" role="alert">{{ fileError }}</p>

    <div class="agent-composer__input-row">
      <textarea
        ref="textarea"
        :value="modelValue"
        aria-label="任务目标"
        placeholder="描述你希望 Agent 完成的目标，并说明文件之间的关系…"
        rows="3"
        :disabled="busy"
        @input="updateDraft"
        @keydown="handleKeydown"
        @compositionstart="startComposition"
        @compositionend="endComposition"
      />
      <button
        class="agent-composer__send"
        type="button"
        aria-label="发送消息"
        :disabled="busy || !modelValue.trim()"
        @click="submit"
      >
        {{ submitting ? '提交中…' : '发送' }}
      </button>
    </div>

    <div
      v-if="submitting && uploadProgress !== null"
      class="agent-composer__progress"
      role="progressbar"
      aria-label="附件上传进度"
      aria-valuemin="0"
      aria-valuemax="100"
      :aria-valuenow="boundedProgress"
    >
      <span :style="{ width: `${boundedProgress}%` }" />
      <strong>{{ boundedProgress }}%</strong>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'

import { fileBasename, validateComposerFiles } from '../tosAgentPageController'

interface SubmitPayload {
  readonly content: string
  readonly files: File[]
}

const props = defineProps<{
  modelValue: string
  files: readonly File[]
  disabled: boolean
  submitting: boolean
  uploadProgress: number | null
}>()

const emit = defineEmits<{
  'update:modelValue': [value: string]
  'update:files': [files: File[]]
  'draft-change': []
  submit: [payload: SubmitPayload]
}>()

const fileInput = ref<HTMLInputElement | null>(null)
const textarea = ref<HTMLTextAreaElement | null>(null)
const fileError = ref('')
const composing = ref(false)
const busy = computed(() => props.disabled || props.submitting)
const boundedProgress = computed(() => Math.min(100, Math.max(0, Math.round(props.uploadProgress ?? 0))))
const COMPOSER_MIN_HEIGHT_PX = 56
const COMPOSER_MAX_HEIGHT_PX = 144
let mounted = true

watch(() => props.modelValue, async () => {
  await nextTick()
  if (mounted) resizeTextarea()
}, { immediate: true })

onBeforeUnmount(() => { mounted = false })

function openFilePicker(): void {
  if (!busy.value) fileInput.value?.click()
}

function handleFileInput(event: Event): void {
  const input = event.target as HTMLInputElement
  addFiles(Array.from(input.files ?? []))
  input.value = ''
}

function handleDrop(event: DragEvent): void {
  if (busy.value) return
  addFiles(Array.from(event.dataTransfer?.files ?? []))
}

function addFiles(incoming: readonly File[]): void {
  if (busy.value || incoming.length === 0) return
  const nextFiles = [...props.files, ...incoming]
  const error = validateComposerFiles(nextFiles)
  if (error) {
    fileError.value = error
    return
  }
  fileError.value = ''
  emit('update:files', nextFiles)
  emit('draft-change')
}

function removeFile(target: File): void {
  if (busy.value) return
  fileError.value = ''
  emit('update:files', props.files.filter((file) => file !== target))
  emit('draft-change')
}

function clearFiles(): void {
  if (busy.value) return
  fileError.value = ''
  emit('update:files', [])
  emit('draft-change')
}

function updateDraft(event: Event): void {
  emit('update:modelValue', (event.target as HTMLTextAreaElement).value)
  emit('draft-change')
  resizeTextarea()
}

function startComposition(): void {
  composing.value = true
}

function endComposition(): void {
  composing.value = false
}

function handleKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Enter' || event.shiftKey) return
  if (event.isComposing || composing.value || event.keyCode === 229) return
  event.preventDefault()
  if (busy.value || props.modelValue.trim().length === 0) return
  submit()
}

function resizeTextarea(): void {
  const element = textarea.value
  if (!element) return
  element.style.height = 'auto'
  const nextHeight = Math.min(
    COMPOSER_MAX_HEIGHT_PX,
    Math.max(COMPOSER_MIN_HEIGHT_PX, element.scrollHeight),
  )
  element.style.height = `${nextHeight}px`
  element.style.overflowY = element.scrollHeight > COMPOSER_MAX_HEIGHT_PX ? 'auto' : 'hidden'
}

function submit(): void {
  if (busy.value || !props.modelValue.trim()) return
  const error = validateComposerFiles(props.files)
  if (error) {
    fileError.value = error
    return
  }
  emit('submit', { content: props.modelValue.trim(), files: [...props.files] })
}

function formatFileSize(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

defineExpose({
  focusFileInput: () => fileInput.value?.focus(),
  addFiles: (files: readonly File[]) => addFiles(files),
})
</script>
