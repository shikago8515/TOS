<template>
  <section class="oc-page">
    <header class="oc-page__header">
      <div class="oc-page__title">
        <h1>All Styles</h1>
        <p>{{ total.toLocaleString() }} 条记录</p>
      </div>
      <div class="oc-page__actions">
        <ElButton :icon="Document" @click="downloadTemplate">模板</ElButton>
        <ElButton :icon="Upload" :loading="importing" @click="selectImportFile">导入</ElButton>
        <ElButton :icon="Download" :loading="exporting" @click="exportData">导出</ElButton>
        <ElPopover placement="bottom-end" trigger="click" :width="190">
          <div class="oc-column-picker">
            <strong>显示列</strong>
            <ElCheckboxGroup v-model="visibleColumns">
              <ElCheckbox
                v-for="column in allStyleColumnOptions"
                :key="column.key"
                :value="column.key"
              >
                {{ column.label }}
              </ElCheckbox>
            </ElCheckboxGroup>
          </div>
          <template #reference>
            <ElButton :icon="Operation" title="列显示" />
          </template>
        </ElPopover>
        <ElButton type="primary" :icon="Plus" @click="openCreateDialog">新增</ElButton>
        <input
          ref="importInput"
          class="oc-page__file-input"
          type="file"
          accept=".xlsx"
          @change="handleImportFile"
        />
      </div>
    </header>

    <form class="oc-filters" @submit.prevent="applyFilters">
      <ElInput
        v-model="filters.search"
        class="oc-filter--search"
        clearable
        placeholder="Working Number / Factory"
        :prefix-icon="Search"
      />
      <ElInput v-model="filters.pack" class="oc-filter" clearable placeholder="Pack" />
      <ElInput
        v-model="filters.factoryCode"
        class="oc-filter"
        clearable
        placeholder="Factory Code"
      />
      <ElDatePicker
        v-model="filters.month"
        class="oc-filter"
        type="month"
        value-format="YYYY-MM"
        placeholder="FC Month"
        clearable
      />
      <ElButton type="primary" native-type="submit" :icon="Search">查询</ElButton>
      <ElButton @click="resetFilters">重置</ElButton>
      <ElButton circle :icon="Refresh" title="刷新" @click="loadRecords" />
    </form>

    <ElAlert
      v-if="errorMessage"
      class="oc-page__alert"
      type="error"
      :title="errorMessage"
      show-icon
      :closable="false"
    />

    <div class="oc-table-frame">
      <ElTable
        v-loading="loading"
        :data="records"
        row-key="id"
        border
        stripe
        height="calc(100vh - 300px)"
        min-height="360"
        empty-text="暂无 All Styles 数据"
      >
        <ElTableColumn v-if="isColumnVisible('pack')" prop="pack" label="Pack" width="100" fixed sortable />
        <ElTableColumn v-if="isColumnVisible('season')" prop="season" label="Season" min-width="120" sortable />
        <ElTableColumn
          v-if="isColumnVisible('working_number')"
          prop="working_number"
          label="Working Number"
          min-width="160"
          sortable
        />
        <ElTableColumn
          v-if="isColumnVisible('factory_code')"
          prop="factory_code"
          label="Factory Code"
          min-width="130"
          sortable
        />
        <ElTableColumn
          v-if="isColumnVisible('factory_name')"
          prop="factory_name"
          label="Factory"
          min-width="180"
          show-overflow-tooltip
          sortable
        />
        <ElTableColumn v-if="isColumnVisible('merch')" prop="merch" label="Merch" min-width="120" sortable />
        <ElTableColumn v-if="isColumnVisible('fc_month')" prop="fc_month" label="FC Month" width="110" sortable />
        <ElTableColumn
          v-if="isColumnVisible('fc_quantity')"
          prop="fc_quantity"
          label="FC Qty (件)"
          width="140"
          align="right"
          sortable
        >
          <template #default="scope">
            {{ formatRawQuantity(scope.row.fc_quantity) }}
          </template>
        </ElTableColumn>
        <ElTableColumn label="操作" width="112" fixed="right" align="center">
          <template #default="scope">
            <ElButton link type="primary" :icon="EditPen" title="编辑" @click="openEditDialog(scope.row)" />
            <ElButton link type="danger" :icon="Delete" title="删除" @click="removeRecord(scope.row)" />
          </template>
        </ElTableColumn>
      </ElTable>
      <footer class="oc-page__pagination">
        <ElPagination
          v-model:current-page="page"
          v-model:page-size="pageSize"
          :total="total"
          :page-sizes="[20, 50, 100, 200]"
          layout="total, sizes, prev, pager, next"
          @current-change="loadRecords"
          @size-change="handlePageSizeChange"
        />
      </footer>
    </div>

    <ElDialog
      v-model="dialogVisible"
      :title="editingId ? '编辑 All Styles' : '新增 All Styles'"
      width="min(680px, calc(100vw - 32px))"
    >
      <ElForm label-position="top">
        <div class="oc-dialog-grid">
          <ElFormItem label="Pack" required><ElInput v-model="form.pack" maxlength="64" /></ElFormItem>
          <ElFormItem label="Season" required><ElInput v-model="form.season" maxlength="96" /></ElFormItem>
          <ElFormItem label="Working Number" required>
            <ElInput v-model="form.workingNumber" maxlength="128" />
          </ElFormItem>
          <ElFormItem label="Factory Code" required>
            <ElInput v-model="form.factoryCode" maxlength="64" />
          </ElFormItem>
          <ElFormItem label="Factory" required>
            <ElInput v-model="form.factoryName" maxlength="255" />
          </ElFormItem>
          <ElFormItem label="Merch" required><ElInput v-model="form.merch" maxlength="128" /></ElFormItem>
          <ElFormItem label="FC Month" required>
            <ElDatePicker v-model="form.fcMonth" type="month" value-format="YYYY-MM" />
          </ElFormItem>
          <ElFormItem label="FC Quantity (件)" required>
            <ElInputNumber v-model="form.fcQuantity" :min="0" :precision="2" :step="1000" controls-position="right" />
          </ElFormItem>
        </div>
      </ElForm>
      <template #footer>
        <ElButton @click="dialogVisible = false">取消</ElButton>
        <ElButton type="primary" :loading="saving" @click="saveRecord">保存</ElButton>
      </template>
    </ElDialog>
  </section>
</template>

<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { Delete, Document, Download, EditPen, Operation, Plus, Refresh, Search, Upload } from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'

import {
  createAllStyle,
  deleteAllStyle,
  downloadOcWorkbook,
  importOcWorkbook,
  listAllStyles,
  updateAllStyle,
} from '../../features/oc/ocApi'
import { parseQuantity } from '../../features/oc/ocFormatters'
import type { AllStylePayload, AllStyleRecord } from '../../features/oc/ocTypes'
import { readErrorMessage } from '../../shared/api/backendClient'
import '../../features/oc/oc-page.scss'

interface AllStyleForm {
  pack: string
  season: string
  workingNumber: string
  factoryCode: string
  factoryName: string
  merch: string
  fcMonth: string
  fcQuantity: number
}

const allStyleColumnOptions = [
  { key: 'pack', label: 'Pack' },
  { key: 'season', label: 'Season' },
  { key: 'working_number', label: 'Working Number' },
  { key: 'factory_code', label: 'Factory Code' },
  { key: 'factory_name', label: 'Factory' },
  { key: 'merch', label: 'Merch' },
  { key: 'fc_month', label: 'FC Month' },
  { key: 'fc_quantity', label: 'FC Quantity (件)' },
] as const
type AllStyleColumnKey = (typeof allStyleColumnOptions)[number]['key']

const records = ref<AllStyleRecord[]>([])
const loading = ref(false)
const importing = ref(false)
const exporting = ref(false)
const saving = ref(false)
const errorMessage = ref('')
const page = ref(1)
const pageSize = ref(50)
const total = ref(0)
const dialogVisible = ref(false)
const editingId = ref<number | null>(null)
const importInput = ref<HTMLInputElement | null>(null)
const visibleColumns = ref<AllStyleColumnKey[]>(allStyleColumnOptions.map((column) => column.key))
const filters = reactive({ search: '', pack: '', factoryCode: '', month: '' })
const form = reactive<AllStyleForm>(emptyForm())

function emptyForm(): AllStyleForm {
  return {
    pack: '',
    season: '',
    workingNumber: '',
    factoryCode: '',
    factoryName: '',
    merch: '',
    fcMonth: '',
    fcQuantity: 0,
  }
}

function formatRawQuantity(value: AllStyleRecord['fc_quantity']): string {
  const parsed = parseQuantity(value)
  return parsed === null ? '—' : parsed.toLocaleString('en-US', { maximumFractionDigits: 2 })
}

function isColumnVisible(column: AllStyleColumnKey): boolean {
  return visibleColumns.value.includes(column)
}

async function loadRecords(): Promise<void> {
  loading.value = true
  errorMessage.value = ''
  try {
    const response = await listAllStyles({
      page: page.value,
      pageSize: pageSize.value,
      pack: filters.pack,
      factoryCode: filters.factoryCode,
      month: filters.month,
      search: filters.search,
    })
    records.value = response.items
    total.value = response.total
  } catch (error) {
    errorMessage.value = readErrorMessage(error, 'All Styles 数据加载失败。')
    records.value = []
    total.value = 0
  } finally {
    loading.value = false
  }
}

function applyFilters(): void {
  page.value = 1
  void loadRecords()
}

function resetFilters(): void {
  Object.assign(filters, { search: '', pack: '', factoryCode: '', month: '' })
  applyFilters()
}

function handlePageSizeChange(): void {
  page.value = 1
  void loadRecords()
}

function openCreateDialog(): void {
  editingId.value = null
  Object.assign(form, emptyForm())
  dialogVisible.value = true
}

function openEditDialog(record: AllStyleRecord): void {
  editingId.value = record.id
  Object.assign(form, {
    pack: record.pack,
    season: record.season,
    workingNumber: record.working_number,
    factoryCode: record.factory_code,
    factoryName: record.factory_name,
    merch: record.merch,
    fcMonth: record.fc_month,
    fcQuantity: parseQuantity(record.fc_quantity) ?? 0,
  })
  dialogVisible.value = true
}

function formPayload(): AllStylePayload | null {
  const requiredValues = [
    form.pack,
    form.season,
    form.workingNumber,
    form.factoryCode,
    form.factoryName,
    form.merch,
    form.fcMonth,
  ]
  if (requiredValues.some((value) => !value.trim())) {
    ElMessage.warning('请填写全部必填字段。')
    return null
  }
  return {
    pack: form.pack.trim().toUpperCase(),
    season: form.season.trim(),
    working_number: form.workingNumber.trim(),
    factory_code: form.factoryCode.trim().toUpperCase(),
    factory_name: form.factoryName.trim(),
    merch: form.merch.trim(),
    fc_month: form.fcMonth,
    fc_quantity: form.fcQuantity,
  }
}

async function saveRecord(): Promise<void> {
  const payload = formPayload()
  if (!payload) return
  saving.value = true
  try {
    if (editingId.value === null) {
      await createAllStyle(payload)
    } else {
      await updateAllStyle(editingId.value, payload)
    }
    dialogVisible.value = false
    ElMessage.success('All Styles 已保存。')
    await loadRecords()
  } catch (error) {
    ElMessage.error(readErrorMessage(error, '保存失败。'))
  } finally {
    saving.value = false
  }
}

async function removeRecord(record: AllStyleRecord): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `删除 ${record.working_number} / ${record.factory_code} / ${record.pack}？`,
      '删除 All Styles',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' },
    )
    await deleteAllStyle(record.id)
    ElMessage.success('记录已删除。')
    await loadRecords()
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    ElMessage.error(readErrorMessage(error, '删除失败。'))
  }
}

function selectImportFile(): void {
  importInput.value?.click()
}

async function handleImportFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  importing.value = true
  try {
    const result = await importOcWorkbook('/api/oc-master-data/all-styles/import', file)
    ElMessage.success(result.duplicate ? '该文件已导入，无需重复处理。' : `已导入 ${result.imported_count} 条记录。`)
    await loadRecords()
  } catch (error) {
    ElMessage.error(readErrorMessage(error, 'All Styles 导入失败。'))
  } finally {
    importing.value = false
  }
}

function downloadTemplate(): void {
  void downloadOcWorkbook('/api/oc-master-data/all-styles/template', 'all-styles-template.xlsx')
    .catch((error) => ElMessage.error(readErrorMessage(error, '模板下载失败。')))
}

async function exportData(): Promise<void> {
  exporting.value = true
  const params = new URLSearchParams()
  if (filters.pack) params.set('pack', filters.pack)
  if (filters.factoryCode) params.set('factory_code', filters.factoryCode)
  if (filters.month) params.set('month', filters.month)
  if (filters.search) params.set('search', filters.search)
  try {
    const query = params.toString()
    await downloadOcWorkbook(
      `/api/oc-master-data/all-styles/export${query ? `?${query}` : ''}`,
      'all-styles.xlsx',
    )
  } catch (error) {
    ElMessage.error(readErrorMessage(error, 'All Styles 导出失败。'))
  } finally {
    exporting.value = false
  }
}

onMounted(loadRecords)
</script>
