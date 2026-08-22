<template>
  <section class="ir-filter-card">
    <header class="ir-filter-card__header">
      <div>
        <span class="ir-filter-card__eyebrow">TradeBeyond live filters</span>
        <h4>{{ text('筛选下载范围') }}</h4>
        <p>{{ text('字段和可选工厂由当前登录账号实时返回，不在页面写死。') }}</p>
      </div>
      <ElButton class="ir-filter-card__refresh" plain :disabled="disabled || loading" :loading="loading" @click="$emit('refresh')">
        <AppIcon name="refresh-cw" />
        {{ text('刷新选项') }}
      </ElButton>
    </header>

    <div v-if="error" class="ir-filter-card__notice is-error"><AppIcon name="alert-circle" /><span>{{ text(error) }}</span></div>
    <div v-else-if="loading" class="ir-filter-card__notice"><AppIcon name="loader" /><span>{{ text('正在从 TradeBeyond 读取字段、验货人和工厂…') }}</span></div>

    <div class="ir-filter-card__grid">
      <!-- 1. Report Date 列 -->
      <div class="ir-filter-field ir-filter-field--date">
        <div class="ir-filter-field__label">
          <span class="ir-filter-field__title">
            <AppIcon name="calendar" />
            <b>{{ fields.reportDate?.label || 'Report Date' }}</b>
          </span>
          <div class="ir-date-mode-wrap">
            <ElRadioGroup v-model="dateMode" class="ir-date-mode" :disabled="disabled" size="small">
              <ElRadioButton value="after">{{ text('某日之后') }}</ElRadioButton>
              <ElRadioButton value="range">{{ text('日期区间') }}</ElRadioButton>
            </ElRadioGroup>
          </div>
        </div>

        <div class="ir-date-picker-wrap">
          <ElDatePicker
            v-if="dateMode === 'after'"
            v-model="dateFrom"
            class="ir-filter-control ir-filter-control--date"
            type="date"
            format="YYYY-MM-DD"
            value-format="YYYY-MM-DD"
            clearable
            :disabled="disabled"
            :disabled-date="disabledDate"
            :placeholder="text('选择开始日期（留空不限）')"
          />
          <ElDatePicker
            v-else
            v-model="dateRange"
            class="ir-filter-control ir-filter-control--daterange"
            type="daterange"
            format="YYYY-MM-DD"
            value-format="YYYY-MM-DD"
            clearable
            unlink-panels
            :disabled="disabled"
            :disabled-date="disabledDate"
            :start-placeholder="text('开始日期')"
            :end-placeholder="text('结束日期')"
          />
        </div>

        <small class="ir-filter-field__hint">
          {{ dateMode === 'range' ? text('按日期区间检索并下载验货报告') : text('检索指定日期之后的全部验货报告') }}
        </small>
      </div>

      <!-- 2. Inspector(s) 列 -->
      <div class="ir-filter-field">
        <div class="ir-filter-field__label">
          <span class="ir-filter-field__title">
            <AppIcon name="user" />
            <b>{{ fields.inspectors?.label || 'Inspector(s)' }}</b>
          </span>
          <small class="ir-filter-field__badge">{{ text('可选') }}</small>
        </div>
        <ElSelect
          v-model="selectedInspectors"
          class="ir-filter-control"
          multiple
          filterable
          allow-create
          default-first-option
          collapse-tags
          collapse-tags-tooltip
          :disabled="disabled"
          :placeholder="text('选择或输入验货人')"
        >
          <ElOption v-for="name in inspectorOptions" :key="name" :label="name" :value="name" />
        </ElSelect>
        <small class="ir-filter-field__hint">{{ text('候选值来自当前报告记录；新名字可直接输入。') }}</small>
      </div>

      <!-- 3. Factory Name 列 -->
      <div class="ir-filter-field ir-filter-field--factory">
        <div class="ir-filter-field__label">
          <span class="ir-filter-field__title">
            <AppIcon name="package" />
            <b>{{ fields.factory?.label || 'Factory Name' }}</b>
          </span>
          <small class="ir-filter-field__badge is-required">{{ text('必选') }}</small>
        </div>
        <ElSelect
          v-model="selectedFactoryKeys"
          class="ir-filter-control"
          multiple
          filterable
          collapse-tags
          collapse-tags-tooltip
          :disabled="disabled || loading"
          :placeholder="text('请选择至少一个工厂')"
        >
          <ElOption v-for="factory in factories" :key="factoryKey(factory)" :label="factory.name" :value="factoryKey(factory)">
            <span class="ir-factory-option"><b>{{ factory.code || factory.refNo }}</b><span>{{ factory.name }}</span></span>
          </ElOption>
        </ElSelect>
        <small class="ir-filter-field__hint">{{ factories.length ? text(`已从账号读取 ${factories.length} 个工厂`) : text('登录后刷新实际工厂列表') }}</small>
      </div>
    </div>

    <footer class="ir-filter-card__summary">
      <span class="ir-filter-card__summary-icon"><AppIcon name="filter" /></span>
      <div><small>{{ text('本次请求条件') }}</small><strong>{{ summary }}</strong></div>
      <time v-if="fetchedAt">{{ text('更新于') }} {{ formattedFetchedAt }}</time>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { ElButton, ElDatePicker, ElOption, ElRadioButton, ElRadioGroup, ElSelect } from 'element-plus'
import { useAppLanguage } from '../../../../shared/i18n/appLanguage'
import AppIcon from '../../../../shared/ui/AppIcon.vue'
import type { InspectionReportFactoryOption, InspectionReportFilterField } from '../../inspectionReportAutoDownloadApi'

const props = defineProps<{
  disabled: boolean
  disabledDate: (value: Date) => boolean
  todayIsoDate: string
  loading: boolean
  error: string
  fetchedAt: string
  fields: Partial<Record<'reportDate' | 'inspectors' | 'factory', InspectionReportFilterField>>
  factories: InspectionReportFactoryOption[]
  inspectorOptions: string[]
}>()

defineEmits<{ refresh: [] }>()
const dateMode = defineModel<'after' | 'range'>('dateMode', { default: 'after' })
const dateFrom = defineModel<string>('dateFrom', { default: '' })
const dateTo = defineModel<string>('dateTo', { default: '' })
const selectedInspectors = defineModel<string[]>('inspectors', { default: [] })
const selectedFactoryKeys = defineModel<string[]>('factoryKeys', { default: [] })
const { text } = useAppLanguage()

const dateRange = computed<string[]>({
  get: () => dateFrom.value && dateTo.value ? [dateFrom.value, dateTo.value] : [],
  set: (value: string[]) => { dateFrom.value = value?.[0] || ''; dateTo.value = value?.[1] || '' },
})
const summary = computed(() => {
  const dimensions: string[] = []
  if (dateFrom.value) dimensions.push(dateMode.value === 'range' && dateTo.value ? `${dateFrom.value} < Report Date < ${dateTo.value}` : `Report Date > ${dateFrom.value}`)
  if (selectedInspectors.value.length) dimensions.push(`${selectedInspectors.value.length} ${text('位验货人')}`)
  if (selectedFactoryKeys.value.length) dimensions.push(`${selectedFactoryKeys.value.length} ${text('个工厂')}`)
  return dimensions.length ? dimensions.join(` ${text('且')} `) : text('请选择至少一个工厂；日期和验货人可留空。')
})
const formattedFetchedAt = computed(() => {
  const parsed = new Date(props.fetchedAt)
  return Number.isNaN(parsed.getTime()) ? props.fetchedAt : parsed.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
})
function factoryKey(factory: InspectionReportFactoryOption): string { return String(factory.domainId || factory.id || factory.code || factory.refNo || factory.name).trim() }
</script>

<style scoped>
.ir-filter-card {
  display: grid;
  gap: 14px;
  padding: 16px;
  border: 1px solid #cfe1df;
  border-radius: 14px;
  background: linear-gradient(145deg, #ffffff 0%, #f8fcfb 100%);
  box-shadow: 0 10px 28px rgba(17, 94, 89, 0.07);
  box-sizing: border-box;
}

.ir-filter-card__header,
.ir-filter-card__summary,
.ir-filter-field__label,
.ir-factory-option {
  display: flex;
  align-items: center;
}

.ir-filter-card__header {
  justify-content: space-between;
  gap: 18px;
}

.ir-filter-card__header h4 {
  margin: 2px 0 3px;
  color: var(--ink, #1d2129);
  font-size: 15px;
}

.ir-filter-card__header p {
  margin: 0;
  color: var(--muted, #86909c);
  font-size: 11px;
}

.ir-filter-card__eyebrow {
  color: var(--teal, #0f766e);
  font-size: 9px;
  font-weight: 800;
  letter-spacing: 0.14em;
  text-transform: uppercase;
}

.ir-filter-card__refresh {
  flex: 0 0 auto;
  gap: 6px;
  border-color: #b8d7d4;
  color: var(--teal-dark, #0b5f59);
}

.ir-filter-card__refresh :deep(svg) {
  width: 14px;
  height: 14px;
}

.ir-filter-card__notice {
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 9px 11px;
  border-radius: 9px;
  color: #376b67;
  background: #edf8f6;
  font-size: 11px;
}

.ir-filter-card__notice.is-error {
  color: #9f3a31;
  background: #fff3f1;
}

.ir-filter-card__notice :deep(svg) {
  width: 15px;
  height: 15px;
}

.ir-filter-card__grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
  width: 100%;
  box-sizing: border-box;
}

.ir-filter-field {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
  width: 100%;
  box-sizing: border-box;
  padding: 12px 14px;
  border: 1px solid var(--line, #dfe6f0);
  border-radius: 11px;
  background: #ffffff;
  overflow: hidden;
}

.ir-filter-field__label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 24px;
  width: 100%;
  gap: 8px;
}

.ir-filter-field__title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--ink, #1d2129);
  font-size: 11.5px;
  font-weight: 600;
  min-width: 0;
}

.ir-filter-field__title :deep(svg) {
  width: 15px;
  height: 15px;
  flex: 0 0 15px;
  color: var(--teal, #0f766e);
}

.ir-filter-field__title b {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ir-filter-field__badge {
  color: var(--muted, #86909c);
  font-size: 10px;
  font-weight: 500;
  flex: 0 0 auto;
}

.ir-filter-field__badge.is-required {
  color: #ba5b16;
  font-weight: 600;
}

.ir-filter-field__hint {
  min-height: 14px;
  color: var(--muted, #86909c);
  font-size: 9.5px;
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ════════════ 顶部模式分段切换器（精致胶囊） ════════════ */
.ir-date-mode-wrap {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
}

.ir-date-mode {
  display: inline-flex !important;
  background: #f1f5f9;
  border-radius: 6px;
  padding: 2px;
  border: 1px solid #e2e8f0;
  box-sizing: border-box;
}

.ir-date-mode :deep(.el-radio-button) {
  display: inline-flex;
  margin: 0;
}

.ir-date-mode :deep(.el-radio-button__inner) {
  border: none !important;
  background: transparent !important;
  box-shadow: none !important;
  color: #64748b !important;
  padding: 3px 8px !important;
  font-size: 10.5px !important;
  font-weight: 600 !important;
  border-radius: 4px !important;
  line-height: 1.2 !important;
  transition: all 0.15s ease;
  user-select: none;
}

.ir-date-mode :deep(.el-radio-button.is-active .el-radio-button__inner) {
  background: #ffffff !important;
  color: #0f766e !important;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08) !important;
  font-weight: 700 !important;
}

/* ════════════ 日期与下拉控件（统一 100% 宽度） ════════════ */
.ir-date-picker-wrap {
  width: 100%;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
  overflow: hidden;
}

.ir-filter-field :deep(.el-select),
.ir-filter-field :deep(.el-date-editor),
.ir-filter-field :deep(.el-range-editor),
.ir-filter-field :deep(.el-input),
.ir-filter-field :deep(.el-input__wrapper),
.ir-filter-field :deep(.el-select__wrapper) {
  width: 100% !important;
  max-width: 100% !important;
  min-width: 0 !important;
  box-sizing: border-box !important;
}

.ir-filter-field :deep(.el-input__wrapper),
.ir-filter-field :deep(.el-select__wrapper) {
  height: 38px !important;
  min-height: 38px !important;
  max-height: 38px !important;
  border-radius: 9px !important;
  background: var(--surface-muted, #f8fafc) !important;
  box-shadow: 0 0 0 1px var(--line, #dfe6f0) inset !important;
  padding: 0 10px !important;
}

.ir-filter-field :deep(.el-input__wrapper:hover),
.ir-filter-field :deep(.el-select__wrapper:hover),
.ir-filter-field :deep(.el-range-editor.is-active) {
  box-shadow: 0 0 0 1px var(--teal, #0f766e) inset !important;
}

/* 针对日期范围 daterange 内部精确对齐与全宽适配 */
.ir-date-picker-wrap :deep(.el-date-editor--daterange),
.ir-date-picker-wrap :deep(.el-range-editor.el-input__wrapper) {
  width: 100% !important;
  max-width: 100% !important;
  min-width: 0 !important;
  height: 38px !important;
  min-height: 38px !important;
  max-height: 38px !important;
  display: flex !important;
  align-items: center !important;
  justify-content: space-between !important;
  padding: 0 8px !important;
  overflow: hidden !important;
  box-sizing: border-box !important;
}

.ir-date-picker-wrap :deep(.el-range__icon) {
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
  margin-right: 4px !important;
  font-size: 14px !important;
  flex: 0 0 14px !important;
  color: var(--teal, #0f766e) !important;
}

.ir-date-picker-wrap :deep(.el-range-input) {
  flex: 1 1 0% !important;
  width: 0 !important;
  min-width: 0 !important;
  max-width: 100% !important;
  height: 100% !important;
  line-height: 38px !important;
  font-size: 11px !important;
  color: var(--ink, #1d2129) !important;
  padding: 0 !important;
  margin: 0 !important;
  text-align: center !important;
  background: transparent !important;
  border: none !important;
  outline: none !important;
  box-shadow: none !important;
}

.ir-date-picker-wrap :deep(.el-range-separator) {
  flex: 0 0 auto !important;
  height: 100% !important;
  line-height: 38px !important;
  padding: 0 2px !important;
  font-size: 11px !important;
  color: var(--muted, #86909c) !important;
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
}

.ir-date-picker-wrap :deep(.el-range__close-icon) {
  flex: 0 0 auto !important;
  margin-left: 2px !important;
  font-size: 13px !important;
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
}

/* 针对单日 date 内部精确对齐与全宽适配 */
.ir-date-picker-wrap :deep(.el-date-editor--date) {
  width: 100% !important;
  max-width: 100% !important;
  min-width: 0 !important;
  height: 38px !important;
  box-sizing: border-box !important;
}

.ir-date-picker-wrap :deep(.el-date-editor--date .el-input__wrapper) {
  width: 100% !important;
  max-width: 100% !important;
  min-width: 0 !important;
  display: flex !important;
  align-items: center !important;
  box-sizing: border-box !important;
}

.ir-date-picker-wrap :deep(.el-date-editor--date .el-input__inner) {
  height: 38px !important;
  line-height: 38px !important;
  font-size: 12px !important;
}

.ir-factory-option {
  gap: 8px;
}

.ir-factory-option b {
  min-width: 54px;
  color: var(--teal-dark, #0b5f59);
  font-size: 10px;
}

.ir-factory-option span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ir-filter-card__summary {
  gap: 10px;
  min-width: 0;
  padding: 10px 12px;
  border-left: 3px solid var(--teal, #0f766e);
  border-radius: 9px;
  color: var(--teal-dark, #0b5f59);
  background: #edf9f7;
}

.ir-filter-card__summary-icon {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border-radius: 8px;
  color: #ffffff;
  background: var(--teal, #0f766e);
}

.ir-filter-card__summary-icon :deep(svg) {
  width: 14px;
  height: 14px;
}

.ir-filter-card__summary div {
  min-width: 0;
}

.ir-filter-card__summary small,
.ir-filter-card__summary strong {
  display: block;
}

.ir-filter-card__summary small {
  color: var(--muted, #86909c);
  font-size: 9px;
}

.ir-filter-card__summary strong {
  margin-top: 2px;
  overflow: hidden;
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ir-filter-card__summary time {
  margin-left: auto;
  color: var(--muted, #86909c);
  font-size: 9px;
  white-space: nowrap;
}

@media (max-width: 1080px) {
  .ir-filter-card__grid {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  }
  .ir-filter-field--factory {
    grid-column: 1 / -1;
  }
}

@media (max-width: 720px) {
  .ir-filter-card__grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .ir-filter-field--factory {
    grid-column: auto;
  }
  .ir-filter-card__header {
    align-items: flex-start;
  }
  .ir-filter-card__summary time {
    display: none;
  }
}
</style>
