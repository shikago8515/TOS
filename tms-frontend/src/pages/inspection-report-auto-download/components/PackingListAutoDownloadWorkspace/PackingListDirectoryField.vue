<template>
  <label class="pad-field">
    <span>{{ text('下载保存目录') }}</span>
    <div class="pad-path">
      <div class="pad-input-wrap pad-input-wrap--path">
        <AppIcon name="folder" />
        <input
          class="pad-input"
          type="text"
          :value="modelValue"
          :placeholder="text('例如：D:\\Downloads\\InforNexus\\InspectionReport')"
          @input="handleInput"
          @change="handleChange"
        />
      </div>
      <button class="pad-btn" type="button" :disabled="loading" @click="emit('select')">
        <AppIcon :name="loading ? 'loader' : 'folder'" :class="{ 'pad-spin': loading }" />
        {{ loading ? text('打开中...') : canSelect ? text('选择目录') : text('手动填写') }}
      </button>
    </div>
  </label>
</template>

<script setup lang="ts">
import { useAppLanguage } from '../../../../shared/i18n/appLanguage'
import AppIcon from '../../../../shared/ui/AppIcon.vue'

defineProps<{
  canSelect: boolean
  loading: boolean
  modelValue: string
}>()

const emit = defineEmits<{
  change: [value: string]
  select: []
  'update:modelValue': [value: string]
}>()

const { text } = useAppLanguage()

function handleInput(event: Event): void {
  emit('update:modelValue', (event.target as HTMLInputElement).value)
}

function handleChange(event: Event): void {
  emit('change', (event.target as HTMLInputElement).value)
}
</script>

<style scoped>
.pad-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.pad-field > span {
  color: #334155;
  font-size: 11px;
  font-weight: 800;
}

.pad-path {
  display: flex;
  align-items: stretch;
  gap: 8px;
  flex-wrap: wrap;
}

.pad-input-wrap {
  position: relative;
  display: flex;
  flex: 1;
  min-width: 260px;
  align-items: center;
}

.pad-input-wrap > .app-icon {
  position: absolute;
  left: 11px;
  color: #94a3b8;
  font-size: 14px;
}

.pad-input {
  width: 100%;
  min-width: 0;
  height: 36px;
  padding: 0 12px 0 34px;
  border: 1px solid var(--line);
  border-radius: 9px;
  color: var(--ink);
  background: #f8fafc;
  font: inherit;
  font-size: 12px;
  transition: border-color .18s ease, box-shadow .18s ease, background .18s ease;
}

.pad-input:focus {
  outline: none;
  border-color: #2dd4bf;
  background: #fff;
  box-shadow: 0 0 0 3px rgba(45, 212, 191, .14);
}

.pad-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 34px;
  padding: 0 13px;
  border: 1px solid var(--line);
  border-radius: 10px;
  color: #475569;
  background: #fff;
  font: inherit;
  font-size: 12px;
  font-weight: 700;
  line-height: 1.2;
  white-space: nowrap;
  cursor: pointer;
  transition: transform .18s ease, box-shadow .18s ease, border-color .18s ease, background .18s ease;
}

.pad-btn:hover:not(:disabled) {
  transform: translateY(-1px);
  border-color: #cbd5e1;
  background: #f8fafc;
  box-shadow: 0 6px 16px rgba(15, 23, 42, .06);
}

.pad-btn:disabled {
  cursor: not-allowed;
  opacity: .45;
}
</style>
