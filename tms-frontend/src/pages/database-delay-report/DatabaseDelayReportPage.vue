<template>
  <OcWorkbookShell
    title="Delay Report"
    :subtitle="`PO 延误数据库 · ${total.toLocaleString()} 条记录`"
    :range-label="rangeLabel"
    :search="filters.search"
    search-placeholder="搜索 PO、Factory、Ticket、Working Number、T2 或 Merchandiser"
    :error-message="errorMessage"
    page-class="delay-report-workbook"
    :style="appearanceStyle"
    @update:search="filters.search = $event"
    @search="applyFilters"
  >
    <template #toolbar="{ isPageFullscreen, togglePageFullscreen }">
      <OcWorkbookActionToolbar
        toolbar-label="Delay Report 操作栏"
        :appearance="appearance"
        :saving="saving"
        :exporting="exporting"
        :unsaved-count="unsavedCount"
        :save-disabled="unsavedCount === 0"
        :undo-disabled="!undoStack.length"
        :redo-disabled="!redoStack.length"
        :delete-disabled="!selectedKeys.length"
        :batch-edit-disabled="!selectedKeys.length"
        :is-page-fullscreen="isPageFullscreen"
        @save="saveChanges"
        @undo="undo"
        @redo="redo"
        @copy="copySelectedRows"
        @paste="pasteRows"
        @delete="deleteSelectedRows"
        @batch-edit="openBatchEdit"
        @import="importVisible = true"
        @export="exportCurrentData"
        @update:appearance="updateAppearance"
        @more-command="handleMoreCommand"
        @toggle-fullscreen="togglePageFullscreen"
      >
        <template #more-menu>
          <ElDropdownItem command="insert" :icon="Plus">新增行</ElDropdownItem>
          <ElDropdownItem command="refresh" :icon="Refresh">刷新数据</ElDropdownItem>
          <ElDropdownItem command="clear" :icon="Close">清除筛选</ElDropdownItem>
        </template>
      </OcWorkbookActionToolbar>
    </template>

    <template #filters>
      <form class="workbook-filters delay-report-filters" @submit.prevent="applyFilters">
        <ElSelect v-model="filters.factoryCodes" multiple collapse-tags clearable filterable placeholder="Factory Code">
          <ElOption v-for="value in filterOptions.factory_codes" :key="value" :label="value" :value="value" />
        </ElSelect>
        <ElSelect v-model="filters.poNumbers" multiple collapse-tags clearable filterable placeholder="PO Number">
          <ElOption v-for="value in filterOptions.po_numbers" :key="value" :label="value" :value="value" />
        </ElSelect>
        <ElDatePicker
          v-model="filters.newPoddRange"
          class="delay-report-date-range"
          type="daterange"
          value-format="YYYY-MM-DD"
          range-separator="至"
          start-placeholder="New PODD 起始"
          end-placeholder="New PODD 结束"
        />
        <ElSelect v-model="filters.t2Names" multiple collapse-tags clearable filterable placeholder="T2 Name">
          <ElOption v-for="value in filterOptions.t2_names" :key="value" :label="value" :value="value" />
        </ElSelect>
        <ElSelect v-model="filters.supplierConfirmed" multiple collapse-tags clearable placeholder="Supplier Confirmed">
          <ElOption v-for="value in filterOptions.supplier_confirmed_options" :key="value" :label="value" :value="value" />
        </ElSelect>
        <ElButton class="filter-search" type="primary" size="small" :icon="Search" native-type="submit">筛选</ElButton>
        <ElButton v-if="activeFilterCount" text size="small" @click="resetFilters">清除 {{ activeFilterCount }}</ElButton>
      </form>
    </template>

    <div ref="gridFrame" class="spreadsheet-frame" tabindex="0" @paste="handlePasteEvent">
      <div class="spreadsheet-scroll">
        <table class="spreadsheet-table">
          <colgroup>
            <col class="selection-column">
            <col class="row-number-column">
            <col v-for="field in DELAY_REPORT_FIELDS" :key="field.key" :style="{ width: `${field.width}px` }">
          </colgroup>
          <thead>
            <tr class="spreadsheet-letters">
              <th class="sheet-corner" colspan="2" />
              <th v-for="(_field, index) in DELAY_REPORT_FIELDS" :key="index">{{ columnLetter(index + 1) }}</th>
            </tr>
            <tr class="spreadsheet-headers">
              <th class="sheet-select-all">
                <input
                  type="checkbox"
                  :checked="allDisplayedSelected"
                  :aria-checked="someDisplayedSelected ? 'mixed' : allDisplayedSelected"
                  aria-label="选择全部行"
                  @change="toggleAllRows"
                >
              </th>
              <th class="row-number-heading">#</th>
              <th v-for="field in DELAY_REPORT_FIELDS" :key="field.key">
                <div class="workbook-column-header">
                  <span>{{ field.label }}</span>
                  <small>{{ groupLabel(field.group) }}</small>
                </div>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="loading">
              <td :colspan="DELAY_REPORT_FIELDS.length + 2"><ElSkeleton :rows="4" animated /></td>
            </tr>
            <tr v-for="(row, rowIndex) in rows" v-else :key="row.key" :class="{ 'is-selected': selectedKeys.includes(row.key) }">
              <td class="sheet-row-select">
                <input
                  type="checkbox"
                  :checked="selectedKeys.includes(row.key)"
                  :aria-label="`选择第 ${(page - 1) * pageSize + rowIndex + 1} 行`"
                  @change="toggleRow(row.key)"
                >
              </td>
              <td class="sheet-row-number">{{ (page - 1) * pageSize + rowIndex + 1 }}</td>
              <td
                v-for="field in DELAY_REPORT_FIELDS"
                :key="field.key"
                class="delay-report-cell"
                :class="{ 'is-invalid': attemptedSave && rowErrors(row).includes(field.label) }"
                :data-field="field.key"
                @click="activeCell = { rowKey: row.key, field: field.key }"
              >
                <ElSelect
                  v-if="field.dataType === 'supplier_confirmed'"
                  :model-value="row.values.supplier_confirmed"
                  @update:model-value="updateCell(rowIndex, field.key, $event)"
                >
                  <ElOption v-for="value in filterOptions.supplier_confirmed_options" :key="value" :label="value" :value="value" />
                </ElSelect>
                <ElSelect
                  v-else-if="field.dataType === 'reason'"
                  :model-value="row.values[field.key]"
                  filterable
                  clearable
                  @update:model-value="updateCell(rowIndex, field.key, $event)"
                >
                  <ElOption
                    v-for="reason in filterOptions.detail_reasons"
                    :key="reason.code"
                    :label="reason.label"
                    :value="reason.label"
                  />
                </ElSelect>
                <ElInput
                  v-else
                  :model-value="cellDisplayValue(row, field.key)"
                  :type="field.dataType === 'decimal' || field.dataType === 'integer' ? 'number' : field.dataType === 'date' ? 'date' : 'text'"
                  @update:model-value="updateCell(rowIndex, field.key, $event)"
                />
              </td>
            </tr>
          </tbody>
        </table>
        <div v-if="!loading && !rows.length" class="delay-report-empty-state">
          暂无 Delay Report 记录，可以新增行或导入 Excel。
        </div>
      </div>
      <OcWorkbookTabs
        active="delay-report"
        :total-rows="total"
        :selected-rows="selectedKeys.length"
        :unsaved-count="unsavedCount"
      />
    </div>

    <div class="workbook-pagination">
      <ElPagination
        v-model:current-page="page"
        v-model:page-size="pageSize"
        :total="total"
        :page-sizes="[20, 50, 100, 200]"
        layout="total, sizes, prev, pager, next"
        @current-change="changePage"
        @size-change="changePageSize"
      />
    </div>

    <DelayReportImportDrawer v-model="importVisible" @imported="handleImported" />

    <ElDialog v-model="batchVisible" title="批量修改" width="460px">
      <div class="delay-report-batch-form">
        <label>
          <span>修改字段</span>
          <ElSelect v-model="batchField" filterable>
            <ElOption v-for="field in DELAY_REPORT_FIELDS" :key="field.key" :label="field.label" :value="field.key" />
          </ElSelect>
        </label>
        <label>
          <span>新值</span>
          <ElInput v-model="batchValue" placeholder="留空表示清空字段" />
        </label>
      </div>
      <template #footer>
        <ElButton @click="batchVisible = false">取消</ElButton>
        <ElButton type="primary" :disabled="!batchField" @click="applyBatchEdit">应用到 {{ selectedKeys.length }} 行</ElButton>
      </template>
    </ElDialog>
  </OcWorkbookShell>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import { Close, Plus, Refresh, Search } from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'

import OcWorkbookActionToolbar from '../../features/oc/components/OcWorkbookActionToolbar.vue'
import OcWorkbookShell from '../../features/oc/components/OcWorkbookShell.vue'
import OcWorkbookTabs from '../../features/oc/components/OcWorkbookTabs.vue'
import { useWorkbookAppearance, type WorkbookAppearance } from '../../features/oc/components/workbookAppearance'
import DelayReportImportDrawer from './DelayReportImportDrawer.vue'
import {
  exportDelayReports,
  getDelayReportFilterOptions,
  listDelayReports,
  saveDelayReportBatch,
} from './delayReportApi'
import type { DelayReportFilterOptions, DelayReportImportResult } from './delayReportApi'
import {
  DELAY_REPORT_FIELDS,
  applyReasonSelection,
  buildDelayReportBatchRequest,
  createEmptyDelayReportRow,
  isBlankDelayReportRow,
  toEditableDelayReportRow,
  validateDelayReportRow,
} from './delayReportModel'
import type {
  DelayReportFieldKey,
  DelayReportGroup,
  DeletedDelayReportRow,
  EditableDelayReportRow,
  SupplierConfirmed,
} from './delayReportModel'

interface WorkbookSnapshot {
  rows: EditableDelayReportRow[]
  deletedRows: DeletedDelayReportRow[]
}

const rows = ref<EditableDelayReportRow[]>([])
const deletedRows = ref<DeletedDelayReportRow[]>([])
const selectedKeys = ref<string[]>([])
const loading = ref(false)
const saving = ref(false)
const exporting = ref(false)
const errorMessage = ref('')
const attemptedSave = ref(false)
const page = ref(1)
const pageSize = ref(50)
const total = ref(0)
const importVisible = ref(false)
const batchVisible = ref(false)
const batchField = ref<DelayReportFieldKey | ''>('')
const batchValue = ref('')
const gridFrame = ref<HTMLElement | null>(null)
const activeCell = ref<{ rowKey: string; field: DelayReportFieldKey } | null>(null)
const undoStack = ref<WorkbookSnapshot[]>([])
const redoStack = ref<WorkbookSnapshot[]>([])
let internalClipboard = ''

const { appearance, appearanceStyle } = useWorkbookAppearance('tos:oc:delay-report:appearance')

const filters = reactive({
  search: '',
  factoryCodes: [] as string[],
  poNumbers: [] as string[],
  newPoddRange: [] as string[],
  t2Names: [] as string[],
  supplierConfirmed: [] as SupplierConfirmed[],
})

const filterOptions = reactive<DelayReportFilterOptions>({
  factory_codes: [],
  po_numbers: [],
  t2_names: [],
  supplier_confirmed: [],
  supplier_confirmed_options: ['Yes', 'No', 'Null'],
  detail_reasons: [],
})

const unsavedCount = computed(() => rows.value.filter((row) => row.dirty && !isBlankDelayReportRow(row)).length + deletedRows.value.length)
const activeFilterCount = computed(() => (
  filters.factoryCodes.length
  + filters.poNumbers.length
  + (filters.newPoddRange.length ? 1 : 0)
  + filters.t2Names.length
  + filters.supplierConfirmed.length
  + (filters.search.trim() ? 1 : 0)
))
const rangeLabel = computed(() => {
  if (!activeCell.value) return 'A1'
  const rowIndex = rows.value.findIndex((row) => row.key === activeCell.value?.rowKey)
  const columnIndex = DELAY_REPORT_FIELDS.findIndex((field) => field.key === activeCell.value?.field)
  return `${columnLetter(columnIndex + 1)}${Math.max(1, rowIndex + 2)}`
})
const allDisplayedSelected = computed(() => rows.value.length > 0 && rows.value.every((row) => selectedKeys.value.includes(row.key)))
const someDisplayedSelected = computed(() => selectedKeys.value.length > 0 && !allDisplayedSelected.value)

function snapshot(): WorkbookSnapshot {
  return {
    rows: rows.value.map((row) => ({ ...row, values: { ...row.values } })),
    deletedRows: deletedRows.value.map((row) => ({ ...row })),
  }
}

function restore(next: WorkbookSnapshot): void {
  rows.value = next.rows.map((row) => ({ ...row, values: { ...row.values } }))
  deletedRows.value = next.deletedRows.map((row) => ({ ...row }))
  selectedKeys.value = []
}

function pushHistory(): void {
  undoStack.value.push(snapshot())
  if (undoStack.value.length > 30) undoStack.value.shift()
  redoStack.value = []
}

function undo(): void {
  const previous = undoStack.value.pop()
  if (!previous) return
  redoStack.value.push(snapshot())
  restore(previous)
}

function redo(): void {
  const next = redoStack.value.pop()
  if (!next) return
  undoStack.value.push(snapshot())
  restore(next)
}

async function loadRecords(): Promise<void> {
  loading.value = true
  errorMessage.value = ''
  try {
    const response = await listDelayReports({
      page: page.value,
      pageSize: pageSize.value,
      search: filters.search,
      factoryCodes: filters.factoryCodes,
      poNumbers: filters.poNumbers,
      newPoddFrom: filters.newPoddRange[0],
      newPoddTo: filters.newPoddRange[1],
      t2Names: filters.t2Names,
      supplierConfirmed: filters.supplierConfirmed,
    })
    rows.value = response.items.map(toEditableDelayReportRow)
    total.value = response.total
    deletedRows.value = []
    selectedKeys.value = []
    undoStack.value = []
    redoStack.value = []
    attemptedSave.value = false
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : 'Delay Report 数据加载失败。'
    rows.value = []
    total.value = 0
  } finally {
    loading.value = false
  }
}

async function loadOptions(): Promise<void> {
  try {
    Object.assign(filterOptions, await getDelayReportFilterOptions())
  } catch {
    // 筛选选项失败不阻断台账加载，用户仍可使用搜索。
  }
}

async function confirmDiscardChanges(): Promise<boolean> {
  if (!unsavedCount.value) return true
  try {
    await ElMessageBox.confirm('当前有未保存的更改，继续会丢失这些更改。', '切换数据', {
      type: 'warning', confirmButtonText: '放弃并继续', cancelButtonText: '返回保存',
    })
    return true
  } catch {
    return false
  }
}

async function applyFilters(): Promise<void> {
  if (!(await confirmDiscardChanges())) return
  page.value = 1
  await loadRecords()
}

async function resetFilters(): Promise<void> {
  Object.assign(filters, {
    search: '', factoryCodes: [], poNumbers: [], newPoddRange: [], t2Names: [], supplierConfirmed: [],
  })
  await applyFilters()
}

async function changePage(): Promise<void> {
  if (await confirmDiscardChanges()) await loadRecords()
}

async function changePageSize(): Promise<void> {
  if (!(await confirmDiscardChanges())) return
  page.value = 1
  await loadRecords()
}

function insertRow(): void {
  pushHistory()
  const row = createEmptyDelayReportRow()
  rows.value.unshift(row)
  selectedKeys.value = [row.key]
  activeCell.value = { rowKey: row.key, field: 'po_number' }
}

function toggleRow(key: string): void {
  selectedKeys.value = selectedKeys.value.includes(key)
    ? selectedKeys.value.filter((item) => item !== key)
    : [...selectedKeys.value, key]
}

function toggleAllRows(event: Event): void {
  const target = event.target
  if (!(target instanceof HTMLInputElement)) return
  selectedKeys.value = target.checked ? rows.value.map((row) => row.key) : []
}

function deleteSelectedRows(): void {
  if (!selectedKeys.value.length) return
  pushHistory()
  const selected = new Set(selectedKeys.value)
  for (const row of rows.value) {
    if (selected.has(row.key) && row.id && row.rowVersion) {
      deletedRows.value.push({ id: row.id, expectedRowVersion: row.rowVersion })
    }
  }
  rows.value = rows.value.filter((row) => !selected.has(row.key))
  selectedKeys.value = []
}

function updateCell(rowIndex: number, field: DelayReportFieldKey, rawValue: unknown): void {
  const original = rows.value[rowIndex]
  if (!original) return
  if (!original.dirty) pushHistory()
  const definition = DELAY_REPORT_FIELDS.find((item) => item.key === field)
  if (!definition) return
  if (field === 'lpd_detail_reason' || field === 'podd_detail_reason') {
    rows.value[rowIndex] = applyReasonSelection(original, field, String(rawValue || ''), filterOptions.detail_reasons)
    return
  }
  let value: string | number | null = rawValue === '' ? null : String(rawValue ?? '')
  if (field === 'po_number') value = String(rawValue ?? '')
  if (definition.dataType === 'decimal' || definition.dataType === 'integer') {
    value = rawValue === '' || rawValue === null ? null : Number(rawValue)
  }
  if (field === 'supplier_confirmed') value = String(rawValue || 'Null') as SupplierConfirmed
  rows.value[rowIndex] = {
    ...original,
    dirty: true,
    values: { ...original.values, [field]: value },
  }
}

function cellDisplayValue(row: EditableDelayReportRow, field: DelayReportFieldKey): string | number {
  return row.values[field] ?? ''
}

function rowErrors(row: EditableDelayReportRow): string[] {
  return validateDelayReportRow(row)
}

async function saveChanges(): Promise<void> {
  const changedRows = rows.value.filter((row) => row.dirty && !isBlankDelayReportRow(row))
  if (!changedRows.length && !deletedRows.value.length) {
    ElMessage.info('没有需要保存的更改。')
    return
  }
  attemptedSave.value = true
  const invalid = changedRows.find((row) => validateDelayReportRow(row).length)
  if (invalid) {
    ElMessage.error(`请补充或修正：${validateDelayReportRow(invalid).join('、')}`)
    return
  }
  saving.value = true
  try {
    const result = await saveDelayReportBatch(buildDelayReportBatchRequest(changedRows, deletedRows.value))
    ElMessage.success(`已新增 ${result.created}，更新 ${result.updated}，删除 ${result.deleted}。`)
    await Promise.all([loadRecords(), loadOptions()])
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存失败，本地更改已保留。')
  } finally {
    saving.value = false
  }
}

async function copySelectedRows(): Promise<void> {
  const selected = rows.value.filter((row) => selectedKeys.value.includes(row.key))
  if (!selected.length) {
    ElMessage.info('请先选择需要复制的行。')
    return
  }
  internalClipboard = selected
    .map((row) => DELAY_REPORT_FIELDS.map((field) => String(row.values[field.key] ?? '').replace(/[\t\r\n]+/g, ' ')).join('\t'))
    .join('\n')
  try {
    await navigator.clipboard.writeText(internalClipboard)
  } catch {
    // 页面内剪贴板仍可使用。
  }
  ElMessage.success(`已复制 ${selected.length} 行。`)
}

async function pasteRows(): Promise<void> {
  let text = internalClipboard
  if (!text) {
    try { text = await navigator.clipboard.readText() } catch { text = '' }
  }
  applyPastedText(text)
}

function handlePasteEvent(event: ClipboardEvent): void {
  const text = event.clipboardData?.getData('text/plain') || ''
  if (!text) return
  event.preventDefault()
  applyPastedText(text)
}

function applyPastedText(text: string): void {
  if (!text.trim()) {
    ElMessage.info('剪贴板中没有可粘贴的数据。')
    return
  }
  pushHistory()
  const pastedRows = text.replace(/\r\n?/g, '\n').split('\n').filter(Boolean).map((line) => {
    const row = createEmptyDelayReportRow()
    line.split('\t').slice(0, DELAY_REPORT_FIELDS.length).forEach((value, index) => {
      const field = DELAY_REPORT_FIELDS[index]
      if (!field) return
      let normalized: string | number | null = value.trim() || null
      if (field.key === 'po_number') normalized = value.trim()
      if (field.dataType === 'decimal' || field.dataType === 'integer') normalized = value.trim() ? Number(value.replace(/,/g, '')) : null
      if (field.key === 'supplier_confirmed') normalized = (value || 'Null') as SupplierConfirmed
      Object.assign(row.values, { [field.key]: normalized })
    })
    return row
  })
  rows.value.unshift(...pastedRows)
  selectedKeys.value = pastedRows.map((row) => row.key)
  ElMessage.success(`已粘贴 ${pastedRows.length} 行，请核对后保存。`)
}

function openBatchEdit(): void {
  batchField.value = ''
  batchValue.value = ''
  batchVisible.value = true
}

function applyBatchEdit(): void {
  if (!batchField.value) return
  pushHistory()
  const selected = new Set(selectedKeys.value)
  rows.value = rows.value.map((row) => {
    if (!selected.has(row.key)) return row
    return withUpdatedCell(row, batchField.value as DelayReportFieldKey, batchValue.value)
  })
  batchVisible.value = false
}

function withUpdatedCell(row: EditableDelayReportRow, field: DelayReportFieldKey, rawValue: unknown): EditableDelayReportRow {
  const definition = DELAY_REPORT_FIELDS.find((item) => item.key === field)
  if (!definition) return row
  let value: string | number | null = String(rawValue || '') || null
  if (field === 'po_number') value = String(rawValue || '')
  if (definition.dataType === 'decimal' || definition.dataType === 'integer') value = rawValue === '' ? null : Number(rawValue)
  if (field === 'supplier_confirmed') value = String(rawValue || 'Null') as SupplierConfirmed
  return { ...row, dirty: true, values: { ...row.values, [field]: value } }
}

async function exportCurrentData(): Promise<void> {
  exporting.value = true
  try {
    await exportDelayReports({
      search: filters.search,
      factoryCodes: filters.factoryCodes,
      poNumbers: filters.poNumbers,
      newPoddFrom: filters.newPoddRange[0],
      newPoddTo: filters.newPoddRange[1],
      t2Names: filters.t2Names,
      supplierConfirmed: filters.supplierConfirmed,
    })
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '导出失败。')
  } finally {
    exporting.value = false
  }
}

function handleMoreCommand(command: string): void {
  if (command === 'insert') insertRow()
  if (command === 'refresh') void applyFilters()
  if (command === 'clear') void resetFilters()
}

async function handleImported(_result: DelayReportImportResult): Promise<void> {
  await Promise.all([loadRecords(), loadOptions()])
}

function columnLetter(index: number): string {
  let value = index
  let result = ''
  while (value > 0) {
    value -= 1
    result = String.fromCharCode(65 + (value % 26)) + result
    value = Math.floor(value / 26)
  }
  return result
}

function groupLabel(group: DelayReportGroup): string {
  return { order: 'Order', quantity: 'Quantity', lpd: 'LPD', podd: 'PODD', follow_up: 'Follow Up' }[group]
}

function updateAppearance(value: WorkbookAppearance): void {
  Object.assign(appearance, value)
}

onBeforeRouteLeave(() => !unsavedCount.value || window.confirm('当前有未保存的 Delay Report 更改，确定离开吗？'))

onMounted(async () => {
  await Promise.all([loadRecords(), loadOptions()])
})
</script>

<style src="../database-all-styles/database-all-styles.scss"></style>
<style scoped src="./delay-report.scss"></style>
