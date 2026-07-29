<template>
  <ElRadioGroup
    class="pad-source-modes"
    :aria-label="text('启动方式')"
    :model-value="modelValue"
    @update:model-value="handleUpdate"
  >
    <ElRadio
      v-for="mode in options"
      :key="mode.value"
      class="pad-source-mode"
      :class="{ 'pad-source-mode--active': modelValue === mode.value }"
      :value="mode.value"
      :disabled="disabled"
    >
      <AppIcon :name="mode.icon" />
      <span class="pad-source-mode__content">
        <strong class="pad-source-mode__title">{{ text(mode.title) }}</strong>
        <small class="pad-source-mode__desc">{{ text(mode.description) }}</small>
      </span>
    </ElRadio>
  </ElRadioGroup>
</template>

<script setup lang="ts">
import { ElRadio, ElRadioGroup } from 'element-plus'
import { useAppLanguage } from '../../../../shared/i18n/appLanguage'
import AppIcon from '../../../../shared/ui/AppIcon.vue'

type SourceMode = 'manual-po' | 'excel' | 'report-date'
type SourceOption = {
  description: string
  icon: string
  title: string
  value: SourceMode
}

defineProps<{
  disabled: boolean
  modelValue: SourceMode
  options: SourceOption[]
}>()

const emit = defineEmits<{
  'update:modelValue': [value: SourceMode]
}>()

const { text } = useAppLanguage()

function handleUpdate(value: string | number | boolean | undefined): void {
  if (value === 'manual-po' || value === 'excel' || value === 'report-date') {
    emit('update:modelValue', value)
  }
}
</script>

<style scoped>
.pad-source-modes {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
  width: 100%;
}

.pad-source-mode {
  position: relative;
  display: flex;
  align-items: center;
  width: 100%;
  height: 100%;
  min-height: 68px;
  padding: 12px 34px 12px 14px;
  margin: 0;
  border: 1px solid var(--line, #dfe6f0);
  border-radius: 12px;
  color: var(--muted, #86909c);
  background: var(--surface, #ffffff);
  font: inherit;
  text-align: left;
  cursor: pointer;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.02);
  transition: border-color 200ms cubic-bezier(0.22, 1, 0.36, 1),
              background 200ms cubic-bezier(0.22, 1, 0.36, 1),
              transform 200ms cubic-bezier(0.22, 1, 0.36, 1),
              box-shadow 200ms cubic-bezier(0.22, 1, 0.36, 1);
  user-select: none;
}

/* Radio circle at top right */
.pad-source-mode :deep(.el-radio__input) {
  position: absolute;
  top: 14px;
  right: 12px;
  left: auto;
  margin: 0;
}

.pad-source-mode :deep(.el-radio__inner) {
  width: 15px;
  height: 15px;
  border-color: #cbd5e1;
  background-color: #ffffff;
  transition: border-color 160ms ease, background-color 160ms ease, transform 160ms ease;
}

.pad-source-mode:hover:not(.is-disabled) :deep(.el-radio__inner) {
  border-color: var(--teal, #0f766e);
}

.pad-source-mode--active :deep(.el-radio__inner) {
  border-color: var(--teal, #0f766e);
  background-color: var(--teal, #0f766e);
}

.pad-source-mode--active :deep(.el-radio__inner)::after {
  width: 5px;
  height: 5px;
  background-color: #ffffff;
}

/* ElRadio Label Container */
.pad-source-mode :deep(.el-radio__label) {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  padding: 0;
  color: inherit;
  white-space: normal;
}

/* Icon Box */
.pad-source-mode :deep(.el-radio__label > svg),
.pad-source-mode :deep(.app-icon) {
  flex-shrink: 0;
  width: 38px;
  height: 38px;
  padding: 7px;
  border-radius: 10px;
  color: var(--teal, #0f766e);
  background: var(--teal-soft, #f0fdfa);
  border: 1px solid rgba(15, 118, 110, 0.12);
  transition: all 200ms cubic-bezier(0.22, 1, 0.36, 1);
}

/* Content Container */
.pad-source-mode__content {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.pad-source-mode :deep(strong),
.pad-source-mode__title {
  display: block;
  color: var(--ink, #1d2129);
  font-size: 13.5px;
  font-weight: 700;
  line-height: 1.3;
  transition: color 200ms ease;
}

.pad-source-mode :deep(small),
.pad-source-mode__desc {
  display: block !important;
  color: var(--muted, #86909c);
  font-size: 11.5px;
  font-weight: 400;
  line-height: 1.35;
  transition: color 200ms ease;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* Hover State */
.pad-source-mode:hover:not(.is-disabled) {
  transform: translateY(-2px);
  border-color: #a7d7d3;
  background: #f7fdfc;
  box-shadow: 0 4px 14px rgba(15, 118, 110, 0.08);
}

.pad-source-mode:hover:not(.is-disabled) :deep(.app-icon) {
  transform: scale(1.04);
  background: #e6f7f5;
  border-color: rgba(15, 118, 110, 0.2);
}

/* Active State */
.pad-source-mode--active {
  border-color: var(--teal, #0f766e);
  background: linear-gradient(135deg, #f0fdfa 0%, #e6fdfa 100%);
  box-shadow: 0 4px 16px rgba(15, 118, 110, 0.12), inset 0 0 0 1px var(--teal, #0f766e);
}

.pad-source-mode--active :deep(.app-icon) {
  color: #ffffff;
  background: linear-gradient(135deg, #0f766e 0%, #0b5f59 100%);
  border-color: transparent;
  box-shadow: 0 2px 8px rgba(15, 118, 110, 0.25);
}

.pad-source-mode--active :deep(strong),
.pad-source-mode--active .pad-source-mode__title {
  color: var(--teal-dark, #0b5f59);
}

.pad-source-mode--active :deep(small),
.pad-source-mode--active .pad-source-mode__desc {
  color: #3b7e78;
}

/* Disabled State */
.pad-source-mode.is-disabled {
  cursor: not-allowed;
  opacity: 0.55;
  background: var(--surface-muted, #f8fafc);
  border-color: var(--line, #dfe6f0);
  box-shadow: none;
  transform: none;
}

@media (max-width: 768px) {
  .pad-source-modes {
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
  }
  .pad-source-mode {
    min-height: 60px;
    padding: 10px 32px 10px 12px;
  }
}
</style>

