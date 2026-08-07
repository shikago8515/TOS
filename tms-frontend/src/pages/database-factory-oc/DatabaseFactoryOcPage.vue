<template>
  <section class="oc-page">
    <header class="oc-page__header">
      <div class="oc-page__title">
        <h1>Factory OC</h1>
        <p>{{ total.toLocaleString() }} 条记录</p>
      </div>
      <div class="oc-page__actions">
        <ElButton :icon="Document" @click="downloadTemplate">模板</ElButton>
        <ElButton :icon="Upload" :loading="importing" @click="selectImportFile">导入</ElButton>
        <ElButton :icon="Download" :loading="exporting" @click="exportData">导出</ElButton>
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
        placeholder="Factory Code / Factory"
        :prefix-icon="Search"
      />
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
        placeholder="Month"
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
        empty-text="暂无 Factory OC 数据"
      >
        <ElTableColumn prop="factory_code" label="Factory Code" min-width="150" fixed sortable />
        <ElTableColumn prop="factory_name" label="Factory" min-width="240" show-overflow-tooltip sortable />
        <ElTableColumn prop="capacity_month" label="Month" width="140" sortable />
        <ElTableColumn prop="capacity_value" label="OC (件)" min-width="180" align="right" sortable>
          <template #default="scope">{{ formatRawQuantity(scope.row.capacity_value) }}</template>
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
      :title="editingId ? '编辑 Factory OC' : '新增 Factory OC'"
      width="min(560px, calc(100vw - 32px))"
    >
      <ElForm label-position="top">
        <div class="oc-dialog-grid">
          <ElFormItem label="Factory Code" required>
            <ElInput v-model="form.factoryCode" maxlength="64" />
          </ElFormItem>
          <ElFormItem label="Factory" required>
            <ElInput v-model="form.factoryName" maxlength="255" />
          </ElFormItem>
          <ElFormItem label="Month" required>
            <ElDatePicker v-model="form.month" type="month" value-format="YYYY-MM" />
          </ElFormItem>
          <ElFormItem label="OC (件)" required>
            <ElInputNumber v-model="form.capacity" :min="0" :precision="2" :step="1000" controls-position="right" />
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
import { Delete, Document, Download, EditPen, Plus, Refresh, Search, Upload } from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'

import {
  createFactoryCapacity,
  deleteFactoryCapacity,
  downloadOcWorkbook,
  importOcWorkbook,
  listFactoryCapacities,
  updateFactoryCapacity,
} from '../../features/oc/ocApi'
import { parseQuantity } from '../../features/oc/ocFormatters'
import type { FactoryCapacityPayload, FactoryCapacityRecord } from '../../features/oc/ocTypes'
import { readErrorMessage } from '../../shared/api/backendClient'
import '../../features/oc/oc-page.scss'

interface FactoryOcForm {
  factoryCode: string
  factoryName: string
  month: string
  capacity: number
}

const records = ref<FactoryCapacityRecord[]>([])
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
const filters = reactive({ search: '', factoryCode: '', month: '' })
const form = reactive<FactoryOcForm>(emptyForm())

function emptyForm(): FactoryOcForm {
  return { factoryCode: '', factoryName: '', month: '', capacity: 0 }
}

function formatRawQuantity(value: FactoryCapacityRecord['capacity_value']): string {
  const parsed = parseQuantity(value)
  return parsed === null ? '—' : parsed.toLocaleString('en-US', { maximumFractionDigits: 2 })
}

async function loadRecords(): Promise<void> {
  loading.value = true
  errorMessage.value = ''
  try {
    const response = await listFactoryCapacities({
      page: page.value,
      pageSize: pageSize.value,
      factoryCode: filters.factoryCode,
      month: filters.month,
      search: filters.search,
    })
    records.value = response.items
    total.value = response.total
  } catch (error) {
    errorMessage.value = readErrorMessage(error, 'Factory OC 数据加载失败。')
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
  Object.assign(filters, { search: '', factoryCode: '', month: '' })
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

function openEditDialog(record: FactoryCapacityRecord): void {
  editingId.value = record.id
  Object.assign(form, {
    factoryCode: record.factory_code,
    factoryName: record.factory_name,
    month: record.capacity_month,
    capacity: parseQuantity(record.capacity_value) ?? 0,
  })
  dialogVisible.value = true
}

function formPayload(): FactoryCapacityPayload | null {
  if (!form.factoryCode.trim() || !form.factoryName.trim() || !form.month) {
    ElMessage.warning('请填写全部必填字段。')
    return null
  }
  return {
    factory_code: form.factoryCode.trim().toUpperCase(),
    factory_name: form.factoryName.trim(),
    capacity_month: form.month,
    capacity_value: form.capacity,
  }
}

async function saveRecord(): Promise<void> {
  const payload = formPayload()
  if (!payload) return
  saving.value = true
  try {
    if (editingId.value === null) {
      await createFactoryCapacity(payload)
    } else {
      await updateFactoryCapacity(editingId.value, payload)
    }
    dialogVisible.value = false
    ElMessage.success('Factory OC 已保存。')
    await loadRecords()
  } catch (error) {
    ElMessage.error(readErrorMessage(error, '保存失败。'))
  } finally {
    saving.value = false
  }
}

async function removeRecord(record: FactoryCapacityRecord): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `删除 ${record.factory_code} / ${record.capacity_month} 的 OC？`,
      '删除 Factory OC',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' },
    )
    await deleteFactoryCapacity(record.id)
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
    const result = await importOcWorkbook('/api/oc-master-data/factory-capacities/import', file)
    ElMessage.success(result.duplicate ? '该文件已导入，无需重复处理。' : `已导入 ${result.imported_count} 条记录。`)
    await loadRecords()
  } catch (error) {
    ElMessage.error(readErrorMessage(error, 'Factory OC 导入失败。'))
  } finally {
    importing.value = false
  }
}

function downloadTemplate(): void {
  void downloadOcWorkbook('/api/oc-master-data/factory-capacities/template', 'factory-oc-template.xlsx')
    .catch((error) => ElMessage.error(readErrorMessage(error, '模板下载失败。')))
}

async function exportData(): Promise<void> {
  exporting.value = true
  const params = new URLSearchParams()
  if (filters.factoryCode) params.set('factory_code', filters.factoryCode)
  if (filters.month) params.set('month', filters.month)
  if (filters.search) params.set('search', filters.search)
  try {
    const query = params.toString()
    await downloadOcWorkbook(
      `/api/oc-master-data/factory-capacities/export${query ? `?${query}` : ''}`,
      'factory-oc.xlsx',
    )
  } catch (error) {
    ElMessage.error(readErrorMessage(error, 'Factory OC 导出失败。'))
  } finally {
    exporting.value = false
  }
}

onMounted(loadRecords)
</script>
