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
      <label class="ir-filter-field ir-filter-field--date">
        <span class="ir-filter-field__label"><AppIcon name="calendar" /><b>{{ fields.reportDate?.label || 'Report Date' }}</b><small>{{ text('可选') }}</small></span>
        <ElRadioGroup v-model="dateMode" class="ir-date-mode" :disabled="disabled">
          <ElRadioButton value="after">{{ text('某日之后') }}</ElRadioButton>
          <ElRadioButton value="range">{{ text('日期区间') }}</ElRadioButton>
        </ElRadioGroup>
        <ElDatePicker
          v-if="dateMode === 'after'" v-model="dateFrom" class="ir-filter-control" type="date"
          format="YYYY-MM-DD" value-format="YYYY-MM-DD" clearable :disabled="disabled"
          :disabled-date="disabledDate" :placeholder="text('不选择则不限制日期')"
        />
        <ElDatePicker
          v-else v-model="dateRange" class="ir-filter-control" type="daterange" format="YYYY-MM-DD"
          value-format="YYYY-MM-DD" clearable unlink-panels :disabled="disabled" :disabled-date="disabledDate"
          :start-placeholder="text('开始日期')" :end-placeholder="text('结束日期')"
        />
      </label>

      <label class="ir-filter-field">
        <span class="ir-filter-field__label"><AppIcon name="user" /><b>{{ fields.inspectors?.label || 'Inspector(s)' }}</b><small>{{ text('可选 · 多选按 OR') }}</small></span>
        <ElSelect
          v-model="selectedInspectors" class="ir-filter-control" multiple filterable allow-create
          default-first-option collapse-tags collapse-tags-tooltip :disabled="disabled" :placeholder="text('选择或输入验货人')"
        >
          <ElOption v-for="name in inspectorOptions" :key="name" :label="name" :value="name" />
        </ElSelect>
        <small class="ir-filter-field__hint">{{ text('候选值来自当前报告记录；新名字可直接输入。') }}</small>
      </label>

      <label class="ir-filter-field ir-filter-field--factory">
        <span class="ir-filter-field__label"><AppIcon name="package" /><b>{{ fields.factory?.label || 'Factory Name' }}</b><small class="is-required">{{ text('必选 · 多选按 OR') }}</small></span>
        <ElSelect
          v-model="selectedFactoryKeys" class="ir-filter-control" multiple filterable collapse-tags collapse-tags-tooltip
          :disabled="disabled || loading" :placeholder="text('请选择至少一个工厂')"
        >
          <ElOption v-for="factory in factories" :key="factoryKey(factory)" :label="factory.name" :value="factoryKey(factory)">
            <span class="ir-factory-option"><b>{{ factory.code || factory.refNo }}</b><span>{{ factory.name }}</span></span>
          </ElOption>
        </ElSelect>
        <small class="ir-filter-field__hint">{{ factories.length ? text(`已从账号读取 ${factories.length} 个工厂`) : text('登录后刷新实际工厂列表') }}</small>
      </label>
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
.ir-filter-card { display:grid; gap:14px; padding:16px; border:1px solid #cfe1df; border-radius:14px; background:linear-gradient(145deg,#fff 0%,#f8fcfb 100%); box-shadow:0 10px 28px rgba(17,94,89,.07); }
.ir-filter-card__header,.ir-filter-card__summary,.ir-filter-field__label,.ir-factory-option { display:flex; align-items:center; }
.ir-filter-card__header { justify-content:space-between; gap:18px; }
.ir-filter-card__header h4 { margin:2px 0 3px; color:var(--ink); font-size:15px; }
.ir-filter-card__header p { margin:0; color:var(--muted); font-size:11px; }
.ir-filter-card__eyebrow { color:var(--teal); font-size:9px; font-weight:800; letter-spacing:.14em; text-transform:uppercase; }
.ir-filter-card__refresh { flex:0 0 auto; gap:6px; border-color:#b8d7d4; color:var(--teal-dark); }
.ir-filter-card__refresh :deep(svg) { width:14px; height:14px; }
.ir-filter-card__notice { display:flex; gap:8px; align-items:center; padding:9px 11px; border-radius:9px; color:#376b67; background:#edf8f6; font-size:11px; }
.ir-filter-card__notice.is-error { color:#9f3a31; background:#fff3f1; }
.ir-filter-card__notice :deep(svg) { width:15px; height:15px; }
.ir-filter-card__grid { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:10px; }
.ir-filter-field { display:grid; align-content:start; gap:8px; min-width:0; padding:12px; border:1px solid var(--line); border-radius:11px; background:#fff; }
.ir-filter-field__label { min-height:20px; gap:6px; color:var(--ink); font-size:11px; }
.ir-filter-field__label :deep(svg) { width:15px; height:15px; color:var(--teal); }
.ir-filter-field__label small { margin-left:auto; color:var(--muted); font-size:9px; }
.ir-filter-field__label small.is-required { color:#ba5b16; }
.ir-filter-field__hint { min-height:14px; color:var(--muted); font-size:9px; line-height:1.4; }
.ir-filter-control { width:100%!important; --el-input-height:38px; }
.ir-filter-control :deep(.el-input__wrapper),.ir-filter-control :deep(.el-select__wrapper) { min-height:38px; border-radius:9px; background:var(--surface-muted); box-shadow:0 0 0 1px var(--line) inset; }
.ir-date-mode { display:grid; grid-template-columns:repeat(2,1fr); }
.ir-date-mode :deep(.el-radio-button) { width:100%; }
.ir-date-mode :deep(.el-radio-button__inner) { width:100%; padding:8px 10px; font-size:10px; }
.ir-factory-option { gap:8px; }
.ir-factory-option b { min-width:54px; color:var(--teal-dark); font-size:10px; }
.ir-factory-option span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.ir-filter-card__summary { gap:10px; min-width:0; padding:10px 12px; border-left:3px solid var(--teal); border-radius:9px; color:var(--teal-dark); background:#edf9f7; }
.ir-filter-card__summary-icon { display:grid; place-items:center; width:30px; height:30px; border-radius:8px; color:#fff; background:var(--teal); }
.ir-filter-card__summary-icon :deep(svg) { width:14px; height:14px; }
.ir-filter-card__summary div { min-width:0; }
.ir-filter-card__summary small,.ir-filter-card__summary strong { display:block; }
.ir-filter-card__summary small { color:var(--muted); font-size:9px; }
.ir-filter-card__summary strong { margin-top:2px; overflow:hidden; font-size:11px; text-overflow:ellipsis; white-space:nowrap; }
.ir-filter-card__summary time { margin-left:auto; color:var(--muted); font-size:9px; white-space:nowrap; }
@media (max-width:1050px) { .ir-filter-card__grid { grid-template-columns:minmax(0,1fr) minmax(0,1fr); } .ir-filter-field--factory { grid-column:1/-1; } }
@media (max-width:720px) { .ir-filter-card__grid { grid-template-columns:minmax(0,1fr); } .ir-filter-field--factory { grid-column:auto; } .ir-filter-card__header { align-items:flex-start; } .ir-filter-card__summary time { display:none; } }
</style>
