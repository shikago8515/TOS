<template>
  <div class="pad-date-source">
    <div class="pad-date-source__control">
      <div class="pad-date-source__label">
        <span class="pad-date-source__label-icon">
          <AppIcon name="calendar" />
        </span>
        <span>
          <strong>Report Date</strong>
          <small>{{ text('开始日期') }}</small>
        </span>
      </div>

      <ElDatePicker
        v-model="dateValue"
        class="pad-date-source__picker"
        type="date"
        format="YYYY-MM-DD"
        value-format="YYYY-MM-DD"
        :clearable="false"
        :disabled="disabled"
        :disabled-date="disabledDate"
        :placeholder="text('选择开始日期')"
      />
    </div>

    <div class="pad-date-source__range" :class="{ 'is-ready': dateValue }">
      <span class="pad-date-source__range-icon">
        <AppIcon :name="dateValue ? 'check-circle' : 'filter'" />
      </span>
      <span class="pad-date-source__range-text">
        <small>{{ text('下载范围') }}</small>
        <strong v-if="dateValue">
          {{ text(`${dateValue} 之后至 ${todayIsoDate}`) }}
        </strong>
        <strong v-else>{{ text('选择日期后自动确定范围') }}</strong>
      </span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ElDatePicker } from 'element-plus'
import { useAppLanguage } from '../../../../shared/i18n/appLanguage'
import AppIcon from '../../../../shared/ui/AppIcon.vue'

defineProps<{
  disabled: boolean
  disabledDate: (value: Date) => boolean
  todayIsoDate: string
}>()

const dateValue = defineModel<string>({ default: '' })
const { text } = useAppLanguage()
</script>

<style scoped>
.pad-date-source {
  display: grid;
  grid-template-columns: minmax(330px, .95fr) minmax(300px, 1.05fr);
  gap: 10px;
  min-width: 0;
}

.pad-date-source__control,
.pad-date-source__range {
  display: grid;
  align-items: center;
  min-width: 0;
  min-height: 62px;
  border: 1px solid var(--line);
  border-radius: 12px;
}

.pad-date-source__control {
  grid-template-columns: minmax(125px, auto) minmax(170px, 1fr);
  gap: 14px;
  padding: 10px 11px;
  background: var(--surface);
}

.pad-date-source__label {
  display: grid;
  grid-template-columns: 34px minmax(0, 1fr);
  gap: 9px;
  align-items: center;
  min-width: 0;
}

.pad-date-source__label-icon,
.pad-date-source__range-icon {
  display: grid;
  place-items: center;
  flex: 0 0 auto;
  width: 34px;
  height: 34px;
  border-radius: 9px;
  color: var(--teal);
  background: var(--teal-soft);
}

.pad-date-source__label-icon :deep(svg),
.pad-date-source__range-icon :deep(svg) {
  width: 16px;
  height: 16px;
}

.pad-date-source__label strong,
.pad-date-source__label small,
.pad-date-source__range-text strong,
.pad-date-source__range-text small {
  display: block;
}

.pad-date-source__label strong {
  color: var(--ink);
  font-size: 12px;
  font-weight: 800;
  letter-spacing: .01em;
}

.pad-date-source__label small {
  margin-top: 2px;
  color: var(--muted);
  font-size: 10px;
}

.pad-date-source__picker {
  width: 100% !important;
  --el-input-height: 38px;
}

.pad-date-source__picker :deep(.el-input__wrapper) {
  padding: 0 11px;
  border-radius: 9px;
  background: var(--surface-muted);
  box-shadow: 0 0 0 1px var(--line) inset;
  transition: background 160ms ease, box-shadow 160ms ease;
}

.pad-date-source__picker :deep(.el-input__wrapper:hover) {
  background: var(--surface);
  box-shadow: 0 0 0 1px #9fc6c3 inset;
}

.pad-date-source__picker :deep(.el-input__wrapper.is-focus) {
  background: var(--surface);
  box-shadow: 0 0 0 1px var(--teal) inset, var(--focus-ring);
}

.pad-date-source__picker :deep(.el-input__prefix) {
  color: var(--teal);
}

.pad-date-source__picker :deep(.el-input__inner) {
  color: var(--ink);
  font-size: 12px;
  font-weight: 650;
}

.pad-date-source__range {
  position: relative;
  grid-template-columns: 34px minmax(0, 1fr);
  gap: 10px;
  padding: 10px 13px;
  overflow: hidden;
  color: var(--muted);
  background: var(--surface-muted);
  transition: border-color 180ms ease, color 180ms ease, background 180ms ease;
}

.pad-date-source__range::before {
  position: absolute;
  inset: 0 auto 0 0;
  width: 3px;
  background: #b8c3cf;
  content: "";
}

.pad-date-source__range.is-ready {
  border-color: #b7d4d2;
  color: var(--teal-dark);
  background: linear-gradient(90deg, var(--teal-soft), #f8fffe);
}

.pad-date-source__range.is-ready::before {
  background: var(--teal);
}

.pad-date-source__range.is-ready .pad-date-source__range-icon {
  color: #fff;
  background: var(--teal);
}

.pad-date-source__range-text {
  min-width: 0;
}

.pad-date-source__range-text small {
  color: var(--muted);
  font-size: 10px;
  font-weight: 700;
}

.pad-date-source__range-text strong {
  margin-top: 3px;
  overflow: hidden;
  color: currentColor;
  font-size: 12px;
  font-weight: 750;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (max-width: 820px) {
  .pad-date-source {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 480px) {
  .pad-date-source__control {
    grid-template-columns: minmax(0, 1fr);
    gap: 9px;
  }
}
</style>
