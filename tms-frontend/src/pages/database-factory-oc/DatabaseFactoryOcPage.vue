<template>
  <section class="oc-page">
    <header class="oc-page__header">
      <div class="oc-page__title">
        <h1>Factory OC</h1>
        <p>{{ total.toLocaleString() }} 条记录</p>
      </div>
      <div class="oc-page__actions">
        <RouterLink class="oc-page__factory-link" to="/database/factories">
          <ElButton :icon="OfficeBuilding">工厂资料</ElButton>
        </RouterLink>
        <ElButton :icon="Document" :disabled="batchEditing" @click="downloadTemplate">模板</ElButton>
        <ElButton :icon="Upload" :loading="importing" :disabled="batchEditing" @click="selectImportFile">导入</ElButton>
        <ElButton :icon="Download" :loading="exporting" :disabled="batchEditing" @click="exportData">导出</ElButton>
        <ElButton
          :icon="Calendar"
          :disabled="batchLocked || !factoryOptionsReady"
          @click="openGenerationDialog"
        >
          批量生成月份
        </ElButton>
        <ElButton type="primary" :icon="Plus" :disabled="batchEditing" @click="openCreateDialog">单条新增</ElButton>
        <OcBatchToolbar
          :editing="batchEditing"
          :selected-count="selectedDraftRows.length"
          :has-changes="hasBatchChanges && factoryOptionsReady"
          :saving="batchSaving"
          :disabled="loading || batchLocked || (!batchEditing && !factoryOptionsReady)"
          @begin="beginBatchEditing"
          @add="addDraftRow"
          @duplicate="duplicateSelectedRows"
          @delete="deleteSelectedRows"
          @save="confirmBatchSave"
          @cancel="cancelBatchEditing"
        />
        <input
          ref="importInput"
          class="oc-page__file-input"
          type="file"
          accept=".xlsx"
          @change="handleImportFile"
        />
      </div>
    </header>

    <form class="oc-filters oc-factory-oc-filters" @submit.prevent="applyFilters">
      <ElInput
        v-model="filters.search"
        class="oc-filter--search"
        clearable
        :disabled="batchEditing"
        placeholder="Factory Code / Factory，支持部分匹配"
        :prefix-icon="Search"
      />
      <ElSelect
        v-model="filters.factoryCodes"
        class="oc-filter oc-filter--wide"
        multiple
        filterable
        collapse-tags
        collapse-tags-tooltip
        clearable
        :disabled="batchEditing"
        placeholder="Factory"
        :filter-method="filterFactoryOptions"
        @visible-change="resetFactorySearch"
      >
        <ElOption
          v-for="option in filteredFactories"
          :key="option.factory_code"
          :label="`${option.factory_code} - ${option.factory_name}`"
          :value="option.factory_code"
        />
      </ElSelect>
      <ElSelect
        v-model="filters.months"
        class="oc-filter"
        multiple
        filterable
        collapse-tags
        collapse-tags-tooltip
        clearable
        :disabled="batchEditing"
        placeholder="Month"
        :filter-method="filterMonthOptions"
        @visible-change="resetMonthSearch"
      >
        <ElOption v-for="option in filteredMonths" :key="option" :label="option" :value="option" />
      </ElSelect>
      <ElButton type="primary" native-type="submit" :icon="Search" :disabled="batchEditing">查询</ElButton>
      <ElButton :disabled="batchEditing" @click="resetFilters">重置</ElButton>
      <ElButton circle :icon="Refresh" :disabled="batchLocked" title="刷新" aria-label="刷新" @click="requestReload" />
    </form>

    <ElAlert
      v-if="errorMessage"
      class="oc-page__alert"
      type="error"
      :title="errorMessage"
      show-icon
      :closable="false"
    />
    <ElAlert
      v-if="factoryOptionsError"
      class="oc-page__alert"
      type="error"
      title="工厂资料不可用"
      :description="factoryOptionsError"
      show-icon
      :closable="false"
    />
    <ElAlert
      v-if="batchErrorMessage"
      class="oc-page__alert"
      type="error"
      title="批量保存未完成"
      :description="batchErrorMessage"
      show-icon
      :closable="false"
    />
    <ElAlert
      v-if="revisionReloadRequired"
      class="oc-page__alert"
      type="warning"
      title="服务器数据已更新"
      show-icon
      :closable="false"
    >
      <template #default>
        <span class="oc-revision-message">当前草稿未被覆盖。请保存或取消编辑，也可以放弃草稿后重新加载。</span>
        <ElButton size="small" type="warning" plain @click="discardDraftAndReload">放弃草稿并重新加载</ElButton>
      </template>
    </ElAlert>

    <div v-if="batchEditing" class="oc-batch-controls">
      <p class="oc-batch-scope">批量编辑仅作用当前页（第 {{ page }} 页，每页 {{ pageSize }} 条）。</p>
      <div class="oc-batch-fill">
        <span>批量填充</span>
        <ElSelect v-model="batchFillField" class="oc-batch-fill__field" placeholder="选择字段" :disabled="batchLocked">
          <ElOption label="Factory" value="factory_code" />
          <ElOption label="Month" value="capacity_month" />
          <ElOption label="OC" value="capacity_value" />
        </ElSelect>
        <OcFactorySelect
          v-if="batchFillField === 'factory_code'"
          v-model="batchFillFactoryCode"
          class="oc-batch-fill__value"
          :factories="activeFactories"
          :loading="filterLoading"
          :disabled="batchLocked"
          aria-label="批量填充 Factory"
        />
        <ElDatePicker
          v-else-if="batchFillField === 'capacity_month'"
          v-model="batchFillMonth"
          class="oc-batch-fill__value"
          type="month"
          value-format="YYYY-MM"
          placeholder="Month"
          clearable
          :disabled="batchLocked"
        />
        <ElInputNumber
          v-else-if="batchFillField === 'capacity_value'"
          v-model="batchFillCapacity"
          class="oc-batch-fill__value"
          :min="0"
          :precision="2"
          controls-position="right"
          :disabled="batchLocked"
        />
        <ElInput v-else class="oc-batch-fill__value" disabled placeholder="填充值" />
        <ElButton :disabled="batchLocked || selectedDraftRows.length === 0 || !batchFillField" @click="fillSelectedRows">应用</ElButton>
      </div>
      <div class="oc-batch-adjust">
        <span>OC 调整</span>
        <ElInputNumber v-model="capacityAdjustment" :min="0" :precision="2" :step="1000" controls-position="right" :disabled="batchLocked" />
        <ElButton :icon="Plus" :disabled="batchLocked" title="增加 OC" aria-label="增加 OC" @click="adjustSelectedCapacity(1)" />
        <ElButton :icon="Minus" :disabled="batchLocked" title="减少 OC" aria-label="减少 OC" @click="adjustSelectedCapacity(-1)" />
      </div>
    </div>

    <div class="oc-table-frame" :class="{ 'oc-table-frame--batch': batchEditing }">
      <ElTable
        ref="tableRef"
        v-loading="loading"
        class="oc-factory-oc-table"
        :class="{ 'oc-factory-oc-table--editing': batchEditing }"
        :data="tableRows"
        :row-key="batchEditing ? 'key' : 'id'"
        :row-class-name="batchRowClassName"
        border
        stripe
        height="calc(100vh - 330px)"
        min-height="360"
        empty-text="暂无 Factory OC 数据"
        @selection-change="handleSelectionChange"
      >
        <ElTableColumn v-if="batchEditing" type="selection" width="48" fixed :selectable="isDraftRowSelectable" />
        <ElTableColumn label="Factory Code" min-width="200" fixed sortable>
          <template #default="scope">
            <div
              v-if="batchEditing"
              class="oc-edit-cell"
              :class="cellErrorClass(scope.row, 'factory_code')"
              @paste="handleBatchPaste($event, scope.$index, 'factory_code')"
              @focusin="setFocusedCell(scope.$index, 'factory_code')"
            >
              <OcFactorySelect
                v-model="scope.row.values.factory_code"
                :factories="factoryOptionsForDraft(scope.row)"
                :loading="filterLoading"
                :disabled="batchLocked"
                :aria-label="`第 ${scope.$index + 1} 行 Factory Code`"
                @change="(_code, selectedFactory) => syncDraftFactory(scope.row, selectedFactory)"
              />
              <small v-if="cellError(scope.row, 'factory_code')">{{ cellError(scope.row, 'factory_code') }}</small>
            </div>
            <span v-else class="oc-code-cell">{{ scope.row.factory_code }}</span>
          </template>
        </ElTableColumn>
        <ElTableColumn label="Factory" min-width="200" show-overflow-tooltip sortable>
          <template #default="scope">
            <span>{{ batchEditing ? scope.row.values.factory_name : scope.row.factory_name }}</span>
          </template>
        </ElTableColumn>
        <ElTableColumn label="Month" width="180" sortable>
          <template #default="scope">
            <div
              v-if="batchEditing"
              class="oc-edit-cell"
              :class="cellErrorClass(scope.row, 'capacity_month')"
              @paste="handleBatchPaste($event, scope.$index, 'capacity_month')"
            >
              <ElDatePicker
                v-model="scope.row.values.capacity_month"
                type="month"
                value-format="YYYY-MM"
                clearable
                :disabled="batchLocked"
                @focus="setFocusedCell(scope.$index, 'capacity_month')"
              />
              <small v-if="cellError(scope.row, 'capacity_month')">{{ cellError(scope.row, 'capacity_month') }}</small>
            </div>
            <span v-else>{{ scope.row.capacity_month }}</span>
          </template>
        </ElTableColumn>
        <ElTableColumn label="OC (pcs)" min-width="200" align="right" sortable>
          <template #default="scope">
            <div
              v-if="batchEditing"
              class="oc-edit-cell"
              :class="cellErrorClass(scope.row, 'capacity_value')"
              @paste="handleBatchPaste($event, scope.$index, 'capacity_value')"
            >
              <ElInputNumber
                v-model="scope.row.values.capacity_value"
                :min="0"
                :precision="2"
                :step="1000"
                controls-position="right"
                :disabled="batchLocked"
                @focus="setFocusedCell(scope.$index, 'capacity_value')"
              />
              <small v-if="cellError(scope.row, 'capacity_value')">{{ cellError(scope.row, 'capacity_value') }}</small>
            </div>
            <span v-else>{{ formatRawQuantity(scope.row.capacity_value) }}</span>
          </template>
        </ElTableColumn>
        <ElTableColumn v-if="!batchEditing" label="操作" width="112" fixed="right" align="center">
          <template #default="scope">
            <ElButton link type="primary" :icon="EditPen" title="编辑" aria-label="编辑" @click="openEditDialog(scope.row)" />
            <ElButton link type="danger" :icon="Delete" title="删除" aria-label="删除" @click="removeRecord(scope.row)" />
          </template>
        </ElTableColumn>
      </ElTable>
      <footer class="oc-page__pagination">
        <ElPagination
          v-model:current-page="page"
          v-model:page-size="pageSize"
          :disabled="batchEditing"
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
            <OcFactorySelect
              v-model="form.factoryCode"
              :factories="formFactoryOptions"
              :loading="filterLoading"
              @change="syncDialogFactory"
            />
          </ElFormItem>
          <ElFormItem label="Factory" required><ElInput v-model="form.factoryName" readonly /></ElFormItem>
          <ElFormItem label="Month" required>
            <ElDatePicker v-model="form.month" type="month" value-format="YYYY-MM" />
          </ElFormItem>
          <ElFormItem label="OC (pcs)" required>
            <ElInputNumber v-model="form.capacity" :min="0" :precision="2" :step="1000" controls-position="right" />
          </ElFormItem>
        </div>
      </ElForm>
      <template #footer>
        <ElButton @click="dialogVisible = false">取消</ElButton>
        <ElButton type="primary" :loading="saving" @click="saveRecord">保存</ElButton>
      </template>
    </ElDialog>

    <ElDialog
      v-model="generationDialogVisible"
      title="批量生成月份"
      width="min(620px, calc(100vw - 32px))"
    >
      <ElForm label-position="top">
        <ElFormItem label="Factory" required>
          <ElSelect
            v-model="generationForm.factoryCodes"
            class="oc-generation__factories"
            multiple
            filterable
            collapse-tags
            collapse-tags-tooltip
            placeholder="选择一个或多个 active Factory"
            :disabled="batchLocked"
          >
            <ElOption
              v-for="option in activeFactories"
              :key="option.factory_code"
              :label="`${option.factory_code} - ${option.factory_name}`"
              :value="option.factory_code"
            />
          </ElSelect>
        </ElFormItem>
        <div class="oc-dialog-grid">
          <ElFormItem label="开始月份" required>
            <ElInput v-model="generationForm.startMonth" class="oc-generation__start" type="month" />
          </ElFormItem>
          <ElFormItem label="结束月份" required>
            <ElInput v-model="generationForm.endMonth" class="oc-generation__end" type="month" />
          </ElFormItem>
        </div>
      </ElForm>
      <ElAlert
        v-if="generationError"
        type="error"
        :title="generationError"
        show-icon
        :closable="false"
      />
      <div v-if="generationConflicts.length" class="oc-generation-conflicts">
        <strong>以下 Factory / Month 已存在，未覆盖：</strong>
        <ul>
          <li v-for="key in generationConflicts" :key="key">{{ key }}</li>
        </ul>
      </div>
      <template #footer>
        <ElButton :disabled="batchLocked" @click="generationDialogVisible = false">关闭</ElButton>
        <ElButton
          type="primary"
          :loading="generationLoading"
          :disabled="batchLocked"
          @click="generateMonthRows"
        >
          生成草稿
        </ElButton>
      </template>
    </ElDialog>
  </section>
</template>

<script lang="ts">
import { applyClipboardMatrix, parseClipboardMatrix } from '../../features/oc/ocBatchEditor'
import { parseQuantity as parseBatchQuantity } from '../../features/oc/ocFormatters'
import type {
  FactoryCapacityPayload,
  FactoryCapacityRecord,
  OcDraftRow,
  OcFactoryOption,
  OcFactoryRecord,
} from '../../features/oc/ocTypes'

export type FactoryOcEditableKey = 'factory_code' | 'capacity_month' | 'capacity_value'
type FactoryOcTemplateKey = FactoryOcEditableKey | 'factory_name'
export type FactoryOcDraftRow = OcDraftRow<FactoryCapacityPayload>
export type FactoryOcFieldErrors = Partial<Record<keyof FactoryCapacityPayload, string>>
export type FactoryOcBatchErrors = Record<string, FactoryOcFieldErrors>
export type FactoryOcRevisionAction = 'none' | 'reload' | 'banner'

interface ClipboardFactoryOcRow extends Record<string, unknown> {
  factory_code: string
  capacity_month: string
  capacity_value: string
}

const editableColumns: readonly FactoryOcEditableKey[] = ['factory_code', 'capacity_month', 'capacity_value']
const templateColumns: readonly FactoryOcTemplateKey[] = [
  'factory_code',
  'factory_name',
  'capacity_month',
  'capacity_value',
]
let draftSequence = 0

function nextDraftKey(): string {
  draftSequence += 1
  return `new-${Date.now()}-${draftSequence}`
}

function recordPayload(record: FactoryCapacityRecord): FactoryCapacityPayload {
  const parsed = parseBatchQuantity(record.capacity_value)
  const capacity = record.capacity_value === null || record.capacity_value === undefined || record.capacity_value === ''
    ? null
    : parsed ?? record.capacity_value
  return {
    factory_code: record.factory_code,
    factory_name: record.factory_name,
    capacity_month: record.capacity_month,
    capacity_value: capacity,
  }
}

export function createEmptyFactoryOcDraftRow(values?: Partial<FactoryCapacityPayload>): FactoryOcDraftRow {
  return {
    key: nextDraftKey(),
    values: {
      factory_code: '',
      factory_name: '',
      capacity_month: '',
      capacity_value: null,
      ...values,
    },
    deleted: false,
  }
}

export function createFactoryOcDraftRows(records: readonly FactoryCapacityRecord[]): FactoryOcDraftRow[] {
  return records.map((record) => {
    const original = recordPayload(record)
    return {
      key: `record-${record.id}`,
      id: record.id,
      expectedUpdatedAt: record.updated_at || '',
      values: { ...original },
      original: { ...original },
      deleted: false,
    }
  })
}

function clipboardRow(values: FactoryCapacityPayload): ClipboardFactoryOcRow {
  return {
    factory_code: values.factory_code,
    capacity_month: values.capacity_month,
    capacity_value: values.capacity_value === null || values.capacity_value === undefined ? '' : String(values.capacity_value),
  }
}

function clipboardPayload(
  values: ClipboardFactoryOcRow,
  previous: FactoryCapacityPayload | undefined,
  factories: readonly OcFactoryRecord[],
): FactoryCapacityPayload {
  const requestedFactoryCode = values.factory_code.trim().toUpperCase()
  const factory = factories.find(
    (option) => option.is_active && option.factory_code.toUpperCase() === requestedFactoryCode,
  )
  const capacityText = values.capacity_value.trim()
  const parsedCapacity = capacityText === '' ? null : Number(capacityText)
  return {
    factory_code: factory?.factory_code || requestedFactoryCode,
    factory_name: factory?.factory_name || (previous?.factory_code.toUpperCase() === requestedFactoryCode ? previous.factory_name : ''),
    capacity_month: values.capacity_month.trim(),
    capacity_value: capacityText === '' ? null : Number.isFinite(parsedCapacity) ? parsedCapacity : capacityText,
  }
}

export function applyFactoryOcPaste(
  rows: readonly FactoryOcDraftRow[],
  text: string,
  startRow: number,
  startColumn: FactoryOcEditableKey,
  factories: readonly OcFactoryRecord[],
): FactoryOcDraftRow[] {
  const clipboardMatrix = parseClipboardMatrix(text)
  const templateStartIndex = templateColumns.indexOf(startColumn)
  const templateSuffix = templateStartIndex >= 0 ? templateColumns.slice(templateStartIndex) : []
  const isCompleteTemplatePaste = templateSuffix.includes('factory_name')
    && clipboardMatrix.length > 0
    && clipboardMatrix.every((row) => row.length === templateSuffix.length)
  const columnIndex = editableColumns.indexOf(startColumn)
  if (columnIndex < 0) return rows.map((row) => ({ ...row, values: { ...row.values } }))
  const normalizedMatrix = isCompleteTemplatePaste
    ? clipboardMatrix.map((row) => row.filter((_, index) => templateSuffix[index] !== 'factory_name'))
    : clipboardMatrix
  const pastedRows = applyClipboardMatrix(
    rows.map((row) => clipboardRow(row.values)),
    normalizedMatrix,
    startRow,
    columnIndex,
    editableColumns,
    () => clipboardRow(createEmptyFactoryOcDraftRow().values),
  )
  return pastedRows.map((values, index) => {
    const existing = rows[index]
    const payload = clipboardPayload(values, existing?.values, factories)
    return existing
      ? { ...existing, values: payload }
      : { ...createEmptyFactoryOcDraftRow(), values: payload }
  })
}

function canUseFactory(row: FactoryOcDraftRow, factory: OcFactoryRecord): boolean {
  if (factory.is_active) return true
  return row.id !== undefined
    && row.original?.factory_code.toUpperCase() === factory.factory_code.toUpperCase()
    && row.values.factory_code.toUpperCase() === factory.factory_code.toUpperCase()
}

export function validateFactoryOcDraftRows(
  rows: readonly FactoryOcDraftRow[],
  factories: readonly OcFactoryRecord[] = [],
): FactoryOcBatchErrors {
  const errors: FactoryOcBatchErrors = {}
  const keyRows = new Map<string, FactoryOcDraftRow[]>()

  rows.forEach((row) => {
    if (row.deleted) return
    const rowErrors: FactoryOcFieldErrors = {}
    const factoryCode = row.values.factory_code.trim().toUpperCase()
    const factory = factories.find((option) => option.factory_code.toUpperCase() === factoryCode)
    if (!factoryCode) rowErrors.factory_code = 'factory_code 不能为空。'
    else if (!factory || !canUseFactory(row, factory)) rowErrors.factory_code = 'Factory Code 不存在或已停用。'
    if (!row.values.factory_name.trim()) rowErrors.factory_name = 'factory_name 不能为空。'

    const month = row.values.capacity_month.trim()
    if (!month) rowErrors.capacity_month = 'capacity_month 不能为空。'
    else if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) rowErrors.capacity_month = 'Month 格式必须为 YYYY-MM。'

    const hasCapacity = row.values.capacity_value !== null
      && row.values.capacity_value !== undefined
      && row.values.capacity_value !== ''
    const capacity = parseBatchQuantity(row.values.capacity_value)
    if (!hasCapacity || capacity === null || capacity < 0) {
      rowErrors.capacity_value = 'OC 必须是大于或等于 0 的数字。'
    }
    if (row.id !== undefined && !row.expectedUpdatedAt) {
      rowErrors.capacity_month = '缺少更新版本信息，请重新加载后再编辑。'
    }
    if (factoryCode && month) {
      const key = `${factoryCode}/${month}`
      keyRows.set(key, [...(keyRows.get(key) || []), row])
    }
    if (Object.keys(rowErrors).length > 0) errors[row.key] = rowErrors
  })

  keyRows.forEach((duplicateRows) => {
    if (duplicateRows.length < 2) return
    duplicateRows.forEach((row) => {
      errors[row.key] = {
        ...(errors[row.key] || {}),
        capacity_month: 'Factory Code 与 Month 不能重复。',
      }
    })
  })
  return errors
}

function rowChanged(row: FactoryOcDraftRow): boolean {
  if (row.deleted || row.id === undefined || row.original === undefined) return true
  return JSON.stringify(row.values) !== JSON.stringify(row.original)
}

export function adjustFactoryOcDraftQuantities(
  rows: readonly FactoryOcDraftRow[],
  selectedRowKeys: ReadonlySet<string>,
  direction: 1 | -1,
  amount: number,
): FactoryOcDraftRow[] {
  if (!Number.isFinite(amount) || amount < 0) {
    return rows.map((row) => ({ ...row, values: { ...row.values } }))
  }
  return rows.map((row) => {
    if (!selectedRowKeys.has(row.key)) return row
    const current = row.values.capacity_value
    if (typeof current !== 'number' || !Number.isFinite(current)) return row
    return { ...row, values: { ...row.values, capacity_value: Math.max(0, current + direction * amount) } }
  })
}

export function markFactoryOcConflicts(
  rows: readonly FactoryOcDraftRow[],
  submittedRowKeys: ReadonlySet<string>,
): { rows: FactoryOcDraftRow[]; conflictRowKeys: Set<string>; deletedConflictCount: number } {
  const clonedRows = rows.map((row) => ({
    ...row,
    values: { ...row.values },
    original: row.original ? { ...row.original } : undefined,
  }))
  return {
    rows: clonedRows,
    conflictRowKeys: new Set(
      clonedRows.filter((row) => submittedRowKeys.has(row.key) && !row.deleted).map((row) => row.key),
    ),
    deletedConflictCount: clonedRows.filter((row) => submittedRowKeys.has(row.key) && row.deleted).length,
  }
}

export function resolveFactoryOcRevisionAction(
  currentRevision: number | null,
  serverRevision: number,
  dirty: boolean,
): FactoryOcRevisionAction {
  if (currentRevision === null || currentRevision === serverRevision) return 'none'
  return dirty ? 'banner' : 'reload'
}
</script>

<script setup lang="ts">
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, reactive, ref, watch } from 'vue'
import { Calendar, Delete, Document, Download, EditPen, Minus, OfficeBuilding, Plus, Refresh, Search, Upload } from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'

import {
  createFactoryCapacity,
  deleteFactoryCapacity,
  downloadOcWorkbook,
  getOcMasterFilterOptions,
  getOcRevision,
  importOcWorkbook,
  listFactoryCapacities,
  listOcFactories,
  saveFactoryCapacitiesBatch,
  updateFactoryCapacity,
} from '../../features/oc/ocApi'
import { buildBatchRequest } from '../../features/oc/ocBatchEditor'
import { parseQuantity } from '../../features/oc/ocFormatters'
import { OC_REVISION_POLL_INTERVAL_MS } from '../../features/oc/ocRevision'
import OcBatchToolbar from '../../features/oc/components/OcBatchToolbar.vue'
import OcFactorySelect from '../../features/oc/components/OcFactorySelect.vue'
import { readErrorMessage } from '../../shared/api/backendClient'
import { generateFactoryMonthRows } from './factoryOcPageModel'
import '../../features/oc/oc-page.scss'

interface FactoryOcForm {
  factoryCode: string
  factoryName: string
  month: string
  capacity: number | null
}

interface FactoryOcFilters {
  search: string
  factoryCodes: string[]
  months: string[]
}

interface GenerationForm {
  factoryCodes: string[]
  startMonth: string
  endMonth: string
}

type FactoryOptionsStatus = 'loading' | 'ready' | 'error'
type BatchFillField = FactoryOcEditableKey | ''
type RecordsLoadResult = 'committed' | 'failed' | 'stale'

interface FactoryOcTableRef {
  clearSelection: () => void
}

const records = ref<FactoryCapacityRecord[]>([])
const draftRows = ref<FactoryOcDraftRow[]>([])
const selectedDraftRows = ref<FactoryOcDraftRow[]>([])
const conflictRowKeys = ref<Set<string>>(new Set())
const batchFieldErrors = ref<FactoryOcBatchErrors>({})
const loading = ref(false)
const filterLoading = ref(false)
const importing = ref(false)
const exporting = ref(false)
const saving = ref(false)
const batchSaving = ref(false)
const revisionReloading = ref(false)
const generationLoading = ref(false)
const draftGeneration = ref(0)
const errorMessage = ref('')
const batchErrorMessage = ref('')
const page = ref(1)
const pageSize = ref(50)
const total = ref(0)
const dialogVisible = ref(false)
const generationDialogVisible = ref(false)
const generationError = ref('')
const generationConflicts = ref<string[]>([])
const editingId = ref<number | null>(null)
const batchEditing = ref(false)
const revisionReloadRequired = ref(false)
const currentRevision = ref<number | null>(null)
const pendingRemoteRevision = ref<number | null>(null)
const factoryOptionsStatus = ref<FactoryOptionsStatus>('loading')
const factoryOptionsError = ref('')
const pageActive = ref(true)
const importInput = ref<HTMLInputElement | null>(null)
const tableRef = ref<FactoryOcTableRef | null>(null)
const filters = reactive<FactoryOcFilters>(emptyFilters())
const filterSearches = reactive({ factories: '', months: '' })
const filterMonths = ref<string[]>([])
const filterFactories = ref<OcFactoryOption[]>([])
const factories = ref<OcFactoryRecord[]>([])
const form = reactive<FactoryOcForm>(emptyForm())
const generationForm = reactive<GenerationForm>(emptyGenerationForm())
const batchFillField = ref<BatchFillField>('')
const batchFillFactoryCode = ref('')
const batchFillMonth = ref('')
const batchFillCapacity = ref<number | null>(null)
const capacityAdjustment = ref(1000)
const focusedCell = ref<{ row: number; column: FactoryOcEditableKey } | null>(null)
let revisionPollTimer: number | undefined
let revisionPollPending = false
let recordsRequestEpoch = 0

const activeDraftRows = computed(() => draftRows.value.filter((row) => !row.deleted))
const tableRows = computed(() => batchEditing.value ? activeDraftRows.value : records.value)
const batchLocked = computed(() => batchSaving.value || revisionReloading.value || generationLoading.value)
const activeFactories = computed(() => factories.value.filter((factory) => factory.is_active))
const factoryOptionsReady = computed(
  () => factoryOptionsStatus.value === 'ready' && activeFactories.value.length > 0,
)
const hasBatchChanges = computed(() => draftRows.value.some(rowChanged))
const filteredFactories = computed(() => filterFactories.value.filter((factory) => (
  partialSearchMatcher(`${factory.factory_code} ${factory.factory_name}`, filterSearches.factories)
)))
const filteredMonths = computed(() => filterMonths.value.filter((month) => partialSearchMatcher(month, filterSearches.months)))
const formFactoryOptions = computed(() => {
  if (editingId.value === null) return activeFactories.value
  const current = factories.value.find((factory) => factory.factory_code === form.factoryCode)
  return current && !current.is_active ? [...activeFactories.value, current] : activeFactories.value
})

watch(draftRows, () => { draftGeneration.value += 1 }, { deep: true, flush: 'sync' })

function emptyFilters(): FactoryOcFilters {
  return { search: '', factoryCodes: [], months: [] }
}

function emptyForm(): FactoryOcForm {
  return { factoryCode: '', factoryName: '', month: '', capacity: null }
}

function emptyGenerationForm(): GenerationForm {
  return { factoryCodes: [], startMonth: '', endMonth: '' }
}

function partialSearchMatcher(value: string, query: string): boolean {
  return value.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
}

function filterFactoryOptions(query: string): void { filterSearches.factories = query }
function filterMonthOptions(query: string): void { filterSearches.months = query }
function resetFactorySearch(open: boolean): void { if (!open) filterSearches.factories = '' }
function resetMonthSearch(open: boolean): void { if (!open) filterSearches.months = '' }

function formatRawQuantity(value: FactoryCapacityRecord['capacity_value']): string {
  const parsed = parseQuantity(value)
  return parsed === null ? '—' : parsed.toLocaleString('en-US', { maximumFractionDigits: 2 })
}

async function loadFilterOptions(): Promise<boolean> {
  filterLoading.value = true
  factoryOptionsStatus.value = 'loading'
  factoryOptionsError.value = ''
  try {
    const [options, factoryRecords] = await Promise.all([
      getOcMasterFilterOptions(),
      listOcFactories('', true),
    ])
    factories.value = factoryRecords
    filterFactories.value = options.factories
    filterMonths.value = [...new Set(options.months)].sort()
    if (!factoryRecords.some((factory) => factory.is_active)) {
      factoryOptionsStatus.value = 'error'
      factoryOptionsError.value = '没有可用的 active Factory，新增和批量保存已禁用。'
      return false
    }
    factoryOptionsStatus.value = 'ready'
    return true
  } catch (error) {
    factories.value = []
    filterFactories.value = []
    filterMonths.value = []
    factoryOptionsStatus.value = 'error'
    factoryOptionsError.value = `工厂资料加载失败：${readErrorMessage(error, '筛选项和工厂资料加载失败。')}`
    ElMessage.error(factoryOptionsError.value)
    return false
  } finally {
    filterLoading.value = false
  }
}

async function loadRecords(): Promise<RecordsLoadResult> {
  const requestEpoch = ++recordsRequestEpoch
  const query = {
    page: page.value,
    pageSize: pageSize.value,
    factoryCodes: [...filters.factoryCodes],
    months: [...filters.months],
    factoryCode: '',
    month: '',
    search: filters.search.trim(),
  }
  loading.value = true
  errorMessage.value = ''
  try {
    const response = await listFactoryCapacities(query)
    if (requestEpoch !== recordsRequestEpoch) return 'stale'
    records.value = response.items
    total.value = response.total
    return 'committed'
  } catch (error) {
    if (requestEpoch !== recordsRequestEpoch) return 'stale'
    errorMessage.value = readErrorMessage(error, 'Factory OC 数据加载失败。')
    records.value = []
    total.value = 0
    return 'failed'
  } finally {
    if (requestEpoch === recordsRequestEpoch) loading.value = false
  }
}

function applyFilters(): void {
  page.value = 1
  void loadRecords()
}

function resetFilters(): void {
  Object.assign(filters, emptyFilters())
  applyFilters()
}

function requestReload(): void {
  if (batchLocked.value) return
  if (batchEditing.value && hasBatchChanges.value) {
    revisionReloadRequired.value = true
    return
  }
  void loadRecords()
}

function handlePageSizeChange(): void {
  page.value = 1
  void loadRecords()
}

function openCreateDialog(): void {
  if (!factoryOptionsReady.value) {
    ElMessage.error(factoryOptionsError.value || '工厂资料尚未成功加载。')
    return
  }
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
    capacity: parseQuantity(record.capacity_value),
  })
  dialogVisible.value = true
}

function syncDialogFactory(_factoryCode: string, selectedFactory: OcFactoryRecord | null): void {
  form.factoryName = selectedFactory?.factory_name || ''
}

function formPayload(): FactoryCapacityPayload | null {
  const factory = factories.value.find((option) => option.factory_code === form.factoryCode)
  const existingRecord = editingId.value === null ? undefined : records.value.find((record) => record.id === editingId.value)
  const preservingInactive = Boolean(
    existingRecord
    && existingRecord.factory_code === form.factoryCode
    && factory
    && !factory.is_active,
  )
  if (!factory || (!factory.is_active && !preservingInactive) || !form.month) {
    ElMessage.warning('请选择可用 Factory 并填写 Month。')
    return null
  }
  if (form.capacity === null || !Number.isFinite(form.capacity) || form.capacity < 0) {
    ElMessage.warning('OC 必须是大于或等于 0 的数字。')
    return null
  }
  return {
    factory_code: factory.factory_code,
    factory_name: factory.factory_name,
    capacity_month: form.month,
    capacity_value: form.capacity,
  }
}

async function saveRecord(): Promise<void> {
  const payload = formPayload()
  if (!payload) return
  saving.value = true
  try {
    if (editingId.value === null) await createFactoryCapacity(payload)
    else await updateFactoryCapacity(editingId.value, payload)
    dialogVisible.value = false
    ElMessage.success('Factory OC 已保存。')
    await Promise.all([loadRecords(), loadFilterOptions()])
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

function beginBatchEditing(): void {
  if (batchLocked.value || !factoryOptionsReady.value) {
    if (!factoryOptionsReady.value) ElMessage.error(factoryOptionsError.value || '工厂资料尚未成功加载。')
    return
  }
  draftRows.value = createFactoryOcDraftRows(records.value)
  resetBatchTransientState()
  batchEditing.value = true
}

function addDraftRow(): void {
  if (batchLocked.value) return
  draftRows.value.push(createEmptyFactoryOcDraftRow())
}

function duplicateSelectedRows(): void {
  if (batchLocked.value) return
  const duplicates = selectedDraftRows.value.map((row) => ({
    ...createEmptyFactoryOcDraftRow(),
    values: { ...row.values },
  }))
  draftRows.value.push(...duplicates)
  clearDraftSelection()
}

function deleteSelectedRows(): void {
  if (batchLocked.value) return
  const selectedKeys = new Set(selectedDraftRows.value.map((row) => row.key))
  draftRows.value = draftRows.value
    .map((row) => selectedKeys.has(row.key) ? { ...row, deleted: true } : row)
    .filter((row) => !(row.deleted && row.id === undefined))
  clearDraftSelection()
}

function handleSelectionChange(rows: FactoryOcDraftRow[]): void {
  if (batchLocked.value) return
  selectedDraftRows.value = batchEditing.value ? rows : []
}

function isDraftRowSelectable(): boolean { return !batchLocked.value }

function clearDraftSelection(): void {
  selectedDraftRows.value = []
  tableRef.value?.clearSelection()
}

function factoryOptionsForDraft(row: FactoryOcDraftRow): OcFactoryRecord[] {
  const originalFactory = factories.value.find((factory) => factory.factory_code === row.original?.factory_code)
  return originalFactory && !originalFactory.is_active
    ? [...activeFactories.value, originalFactory]
    : activeFactories.value
}

function syncDraftFactory(row: FactoryOcDraftRow, selectedFactory: OcFactoryRecord | null): void {
  if (batchLocked.value) return
  row.values.factory_name = selectedFactory?.factory_name || ''
  clearRowErrors(row.key, ['factory_code', 'factory_name'])
}

function fillSelectedRows(): void {
  if (batchLocked.value || !batchFillField.value) return
  const selectedKeys = new Set(selectedDraftRows.value.map((row) => row.key))
  const selectedFactory = batchFillField.value === 'factory_code'
    ? activeFactories.value.find((factory) => factory.factory_code === batchFillFactoryCode.value)
    : undefined
  draftRows.value = draftRows.value.map((row) => {
    if (!selectedKeys.has(row.key)) return row
    const values = { ...row.values }
    if (batchFillField.value === 'factory_code') {
      values.factory_code = selectedFactory?.factory_code || ''
      values.factory_name = selectedFactory?.factory_name || ''
    } else if (batchFillField.value === 'capacity_month') {
      values.capacity_month = batchFillMonth.value
    } else if (batchFillField.value === 'capacity_value') {
      values.capacity_value = batchFillCapacity.value
    }
    return { ...row, values }
  })
  batchFieldErrors.value = validateFactoryOcDraftRows(draftRows.value, factories.value)
}

function adjustSelectedCapacity(direction: 1 | -1): void {
  if (batchLocked.value) return
  if (selectedDraftRows.value.length === 0) {
    ElMessage.warning('请先选择需要调整的行。')
    return
  }
  draftRows.value = adjustFactoryOcDraftQuantities(
    draftRows.value,
    new Set(selectedDraftRows.value.map((row) => row.key)),
    direction,
    capacityAdjustment.value,
  )
  batchFieldErrors.value = validateFactoryOcDraftRows(draftRows.value, factories.value)
}

function setFocusedCell(row: number, column: FactoryOcEditableKey): void {
  if (batchLocked.value) return
  focusedCell.value = { row, column }
}

function handleBatchPaste(event: ClipboardEvent, row: number, column: FactoryOcEditableKey): void {
  if (batchLocked.value) return
  const text = event.clipboardData?.getData('text/plain') || ''
  if (!text) return
  event.preventDefault()
  setFocusedCell(row, column)
  const deletedRows = draftRows.value.filter((draftRow) => draftRow.deleted)
  const focus = focusedCell.value || { row, column }
  draftRows.value = [
    ...applyFactoryOcPaste(activeDraftRows.value, text, focus.row, focus.column, factories.value),
    ...deletedRows,
  ]
  batchFieldErrors.value = validateFactoryOcDraftRows(draftRows.value, factories.value)
  clearDraftSelection()
}

function normalizeDraftPayload(values: FactoryCapacityPayload): FactoryCapacityPayload {
  const factoryCode = values.factory_code.trim().toUpperCase()
  const factory = factories.value.find((option) => option.factory_code.toUpperCase() === factoryCode)
  return {
    factory_code: factory?.factory_code || factoryCode,
    factory_name: factory?.factory_name || values.factory_name.trim(),
    capacity_month: values.capacity_month.trim(),
    capacity_value: parseQuantity(values.capacity_value),
  }
}

async function confirmBatchSave(): Promise<void> {
  if (batchLocked.value) return
  if (!factoryOptionsReady.value) {
    batchErrorMessage.value = factoryOptionsError.value || '工厂资料尚未成功加载，无法批量保存。'
    return
  }
  batchFieldErrors.value = validateFactoryOcDraftRows(draftRows.value, factories.value)
  if (Object.keys(batchFieldErrors.value).length > 0) {
    batchErrorMessage.value = `发现 ${Object.keys(batchFieldErrors.value).length} 行错误，请修正标红单元格后再保存。`
    return
  }
  const normalizedRows = draftRows.value.map((row) => ({ ...row, values: normalizeDraftPayload(row.values) }))
  const request = buildBatchRequest(normalizedRows)
  const createCount = request.creates.length
  const updateCount = request.updates.length
  const deleteCount = request.deletes.length
  if (createCount + updateCount + deleteCount === 0) return
  const submittedRowKeys = new Set(normalizedRows.filter(rowChanged).map((row) => row.key))

  batchSaving.value = true
  batchErrorMessage.value = ''
  conflictRowKeys.value = new Set()
  try {
    await ElMessageBox.confirm(
      `批量保存仅作用当前页（第 ${page.value} 页，每页 ${pageSize.value} 条）。将创建 ${createCount} 条、更新 ${updateCount} 条、删除 ${deleteCount} 条。确认保存？`,
      '保存 Factory OC 批量修改',
      { type: 'warning', confirmButtonText: '保存', cancelButtonText: '取消' },
    )
    const result = await saveFactoryCapacitiesBatch(request)
    currentRevision.value = result.revision
    resetBatchState()
    ElMessage.success(`批量保存完成：创建 ${result.created_count} 条，更新 ${result.updated_count} 条，删除 ${result.deleted_count} 条。`)
    await Promise.all([loadRecords(), loadFilterOptions()])
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    const message = readErrorMessage(error, '批量保存失败。')
    if (isBatchConflictMessage(message)) {
      const conflict = markFactoryOcConflicts(draftRows.value, submittedRowKeys)
      draftRows.value = conflict.rows
      conflictRowKeys.value = conflict.conflictRowKeys
      const deletedScope = conflict.deletedConflictCount > 0
        ? `另有 ${conflict.deletedConflictCount} 条本次提交的删除记录可能冲突，删除记录无法在当前表格标行。`
        : ''
      batchErrorMessage.value = `409 冲突：${message} 本次提交行可能冲突，服务器未返回具体行；已标记 ${conflict.conflictRowKeys.size} 条本次提交的可见行。${deletedScope} 全部草稿已保留。`
    } else {
      batchErrorMessage.value = `${message} 草稿已保留。`
    }
  } finally {
    batchSaving.value = false
  }
}

function isBatchConflictMessage(message: string): boolean {
  return /409|冲突|已被其他用户修改|相同业务键/i.test(message)
}

async function cancelBatchEditing(): Promise<void> {
  if (batchLocked.value) return
  if (hasBatchChanges.value) {
    try {
      await ElMessageBox.confirm(
        '取消后将丢弃当前批量草稿，确认继续？',
        '取消批量编辑',
        { type: 'warning', confirmButtonText: '丢弃草稿', cancelButtonText: '继续编辑' },
      )
    } catch (error) {
      if (error === 'cancel' || error === 'close') return
      throw error
    }
  }
  const pendingRevision = pendingRemoteRevision.value
  resetBatchState()
  if (pendingRevision !== null) await reloadServerSnapshot(pendingRevision, false)
}

function resetBatchTransientState(): void {
  selectedDraftRows.value = []
  tableRef.value?.clearSelection()
  conflictRowKeys.value = new Set()
  batchFieldErrors.value = {}
  batchErrorMessage.value = ''
  focusedCell.value = null
  batchFillField.value = ''
  batchFillFactoryCode.value = ''
  batchFillMonth.value = ''
  batchFillCapacity.value = null
  capacityAdjustment.value = 1000
  revisionReloadRequired.value = false
  pendingRemoteRevision.value = null
  generationDialogVisible.value = false
  generationError.value = ''
  generationConflicts.value = []
  Object.assign(generationForm, emptyGenerationForm())
}

function resetBatchState(): void {
  batchEditing.value = false
  draftRows.value = []
  resetBatchTransientState()
}

function openGenerationDialog(): void {
  if (batchLocked.value || !factoryOptionsReady.value) return
  if (!batchEditing.value) beginBatchEditing()
  if (!batchEditing.value) return
  generationError.value = ''
  generationConflicts.value = []
  Object.assign(generationForm, emptyGenerationForm())
  generationDialogVisible.value = true
}

function appendFactoryMonthKey(
  keys: Set<string>,
  values: Pick<FactoryCapacityPayload, 'factory_code' | 'capacity_month'> | undefined,
): void {
  const factoryCode = values?.factory_code.trim().toUpperCase() || ''
  const month = values?.capacity_month.trim() || ''
  if (factoryCode && month) keys.add(`${factoryCode}/${month}`)
}

async function loadServerFactoryMonthKeys(
  factoryCodes: string[],
  months: string[],
): Promise<Set<string>> {
  const keys = new Set<string>()
  const pageSize = 200
  let requestPage = 1
  let total = 0
  do {
    const response = await listFactoryCapacities({
      page: requestPage,
      pageSize,
      factoryCodes,
      months,
      factoryCode: '',
      month: '',
      search: '',
    })
    response.items.forEach((record) => appendFactoryMonthKey(keys, record))
    total = response.total
    requestPage += 1
  } while ((requestPage - 1) * pageSize < total)
  return keys
}

async function generateMonthRows(): Promise<void> {
  if (batchLocked.value) return
  generationError.value = ''
  generationConflicts.value = []
  const activeCodes = new Set(activeFactories.value.map((factory) => factory.factory_code))
  const requestedCodes = generationForm.factoryCodes.filter((code) => activeCodes.has(code))
  if (requestedCodes.length === 0) {
    generationError.value = '请选择至少一个 active Factory。'
    return
  }
  if (!generationForm.startMonth) {
    generationError.value = '请选择开始月份。'
    return
  }
  if (!generationForm.endMonth) {
    generationError.value = '请选择结束月份。'
    return
  }
  try {
    const requested = generateFactoryMonthRows(
      requestedCodes,
      generationForm.startMonth,
      generationForm.endMonth,
      new Set(),
    )
    const requestedMonths = [...new Set(requested.rows.map((row) => row.capacity_month))]
    generationLoading.value = true
    const existingKeys = await loadServerFactoryMonthKeys(requestedCodes, requestedMonths)
    draftRows.value.forEach((row) => {
      appendFactoryMonthKey(existingKeys, row.values)
      appendFactoryMonthKey(existingKeys, row.original)
    })
    const result = generateFactoryMonthRows(
      requestedCodes,
      generationForm.startMonth,
      generationForm.endMonth,
      existingKeys,
    )
    const generatedDrafts = result.rows.map((generated) => {
      const factory = activeFactories.value.find((option) => option.factory_code === generated.factory_code)
      return createEmptyFactoryOcDraftRow({
        ...generated,
        factory_name: factory?.factory_name || '',
      })
    })
    const deletedRows = draftRows.value.filter((row) => row.deleted)
    draftRows.value = [...activeDraftRows.value, ...generatedDrafts]
      .sort((left, right) => (
        left.values.factory_code.localeCompare(right.values.factory_code, 'en')
        || left.values.capacity_month.localeCompare(right.values.capacity_month, 'en')
      ))
      .concat(deletedRows)
    generationConflicts.value = result.conflicts
    clearDraftSelection()
    ElMessage.success(`已生成 ${generatedDrafts.length} 条待填写 OC 的草稿。`)
    if (result.conflicts.length === 0) generationDialogVisible.value = false
  } catch (error) {
    generationError.value = readErrorMessage(error, '月份草稿生成失败。')
  } finally {
    generationLoading.value = false
  }
}

async function reloadServerSnapshot(revision: number, rebuildDraft: boolean): Promise<void> {
  const shouldGuardDraft = rebuildDraft && batchEditing.value
  const generationAtStart = draftGeneration.value
  if (shouldGuardDraft) revisionReloading.value = true
  try {
    const [recordsLoadResult, factoriesLoaded] = await Promise.all([loadRecords(), loadFilterOptions()])
    if (!shouldGuardDraft || !batchEditing.value) {
      if (recordsLoadResult === 'committed') currentRevision.value = revision
      return
    }
    const draftChangedDuringReload = draftGeneration.value !== generationAtStart || hasBatchChanges.value
    if (recordsLoadResult !== 'committed' || !factoriesLoaded || draftChangedDuringReload) {
      pendingRemoteRevision.value = revision
      revisionReloadRequired.value = true
      return
    }
    currentRevision.value = revision
    draftRows.value = createFactoryOcDraftRows(records.value)
    resetBatchTransientState()
  } finally {
    if (shouldGuardDraft) revisionReloading.value = false
  }
}

async function discardDraftAndReload(): Promise<void> {
  if (batchLocked.value) return
  try {
    await ElMessageBox.confirm(
      '当前批量草稿将被丢弃，确认重新加载服务器数据？',
      '重新加载 Factory OC',
      { type: 'warning', confirmButtonText: '丢弃并重新加载', cancelButtonText: '保留草稿' },
    )
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    throw error
  }
  const pendingRevision = pendingRemoteRevision.value ?? (await getOcRevision()).revision
  resetBatchState()
  await reloadServerSnapshot(pendingRevision, false)
}

function cellError(row: FactoryOcDraftRow, field: keyof FactoryCapacityPayload): string {
  return batchFieldErrors.value[row.key]?.[field] || ''
}

function cellErrorClass(row: FactoryOcDraftRow, field: keyof FactoryCapacityPayload): Record<string, boolean> {
  return { 'oc-edit-cell--error': Boolean(cellError(row, field)) }
}

function clearRowErrors(rowKey: string, fields: readonly (keyof FactoryCapacityPayload)[]): void {
  const existing = batchFieldErrors.value[rowKey]
  if (!existing) return
  const next = { ...existing }
  fields.forEach((field) => delete next[field])
  batchFieldErrors.value = { ...batchFieldErrors.value, [rowKey]: next }
}

function batchRowClassName({ row }: { row: FactoryOcDraftRow | FactoryCapacityRecord }): string {
  return batchEditing.value && 'key' in row && conflictRowKeys.value.has(row.key) ? 'oc-batch-row--conflict' : ''
}

function selectImportFile(): void { importInput.value?.click() }

async function handleImportFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  importing.value = true
  try {
    const result = await importOcWorkbook('/api/oc-master-data/factory-capacities/import', file)
    ElMessage.success(result.duplicate ? '该文件已导入，无需重复处理。' : `已导入 ${result.imported_count} 条记录。`)
    await Promise.all([loadRecords(), loadFilterOptions()])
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

function appendQueryValues(params: URLSearchParams, key: string, values: readonly string[]): void {
  values.forEach((value) => params.append(key, value))
}

async function exportData(): Promise<void> {
  exporting.value = true
  const params = new URLSearchParams()
  appendQueryValues(params, 'factory_codes', filters.factoryCodes)
  appendQueryValues(params, 'months', filters.months)
  if (filters.search.trim()) params.set('search', filters.search.trim())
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

async function pollRevision(): Promise<void> {
  if (batchLocked.value || revisionPollPending || !pageActive.value || document.visibilityState !== 'visible') return
  revisionPollPending = true
  try {
    const serverRevision = await getOcRevision()
    const action = resolveFactoryOcRevisionAction(currentRevision.value, serverRevision.revision, hasBatchChanges.value)
    if (currentRevision.value === null) currentRevision.value = serverRevision.revision
    else if (action === 'banner') {
      pendingRemoteRevision.value = serverRevision.revision
      revisionReloadRequired.value = true
    } else if (action === 'reload') {
      await reloadServerSnapshot(serverRevision.revision, batchEditing.value)
    }
  } catch {
    // 轮询失败不覆盖主流程错误，下一周期自动重试。
  } finally {
    revisionPollPending = false
  }
}

function startRevisionPolling(): void {
  if (revisionPollTimer !== undefined) return
  revisionPollTimer = window.setInterval(() => void pollRevision(), OC_REVISION_POLL_INTERVAL_MS)
}

function stopRevisionPolling(): void {
  if (revisionPollTimer === undefined) return
  window.clearInterval(revisionPollTimer)
  revisionPollTimer = undefined
}

onMounted(async () => {
  pageActive.value = true
  await Promise.all([loadRecords(), loadFilterOptions()])
  await pollRevision()
  startRevisionPolling()
})
onActivated(() => { pageActive.value = true; startRevisionPolling() })
onDeactivated(() => { pageActive.value = false; stopRevisionPolling() })
onBeforeUnmount(() => { pageActive.value = false; stopRevisionPolling() })
</script>
