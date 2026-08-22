<template>
  <OcWorkbookShell
    title="Factory OC"
    :subtitle="`工厂月度产能 · ${total.toLocaleString()} 条记录`"
    :range-label="selectedRangeLabel"
    :search="filters.search"
    search-placeholder="搜索 Factory Code、Factory 或 Month，支持部分匹配且不区分大小写"
    :error-message="errorMessage"
    page-class="factory-oc-workbook"
    :style="appearanceStyle"
    @update:search="filters.search = $event"
    @search="applyFilters"
  >
    <template #toolbar="{ isPageFullscreen, togglePageFullscreen }">
      <div class="workbook-toolbar" aria-label="Factory OC 操作栏">
        <ElButton
          class="workbook-save"
          type="primary"
          size="small"
          :icon="Check"
          :loading="saving"
          :disabled="unsavedCount === 0"
          @click="saveChanges"
        >
          保存更改
        </ElButton>
        <span v-if="unsavedCount" class="save-pulse" aria-hidden="true" />
        <span class="toolbar-divider" />
        <ElButton text size="small" :icon="ArrowLeft" :disabled="!undoStack.length" @click="undo">撤销</ElButton>
        <ElButton text size="small" :icon="ArrowRight" :disabled="!redoStack.length" @click="redo">重做</ElButton>
        <span class="toolbar-divider" />
        <ElButton text size="small" :icon="CopyDocument" @click="copySelectedRows">复制</ElButton>
        <ElButton text size="small" :icon="DocumentCopy" @click="pasteFromClipboard">粘贴</ElButton>
        <ElButton text size="small" :icon="Delete" :disabled="!selectedKeys.length" @click="deleteSelectedRows">删除行</ElButton>
        <ElButton text size="small" :icon="EditPen" @click="openBatchEdit">批量修改</ElButton>
        <ElButton text size="small" :icon="Calendar" :loading="generating" @click="openGenerationDrawer">按月份生成</ElButton>
        <span class="toolbar-divider" />
        <ElButton text size="small" :icon="Upload" :loading="importing" @click="selectImportFile">导入</ElButton>
        <ElButton text size="small" :icon="Download" :loading="exporting" @click="exportData">导出</ElButton>
        <OcWorkbookAppearancePopover :model-value="appearance" @update:model-value="updateAppearance" />
        <ElDropdown trigger="click" @command="handleMoreCommand">
          <ElButton text size="small" :icon="MoreFilled">更多</ElButton>
          <template #dropdown>
            <ElDropdownMenu>
              <ElDropdownItem command="refresh" :icon="Refresh">刷新数据</ElDropdownItem>
              <ElDropdownItem command="insert" :icon="Plus">插入空白行</ElDropdownItem>
              <ElDropdownItem command="template" :icon="Document">下载模板</ElDropdownItem>
              <ElDropdownItem command="factory" :icon="OfficeBuilding">管理工厂</ElDropdownItem>
              <ElDropdownItem command="clear" :icon="Close">清除筛选</ElDropdownItem>
            </ElDropdownMenu>
          </template>
        </ElDropdown>
        <span class="toolbar-divider" />
        <ElButton class="fullscreen-toggle" text size="small" :icon="FullScreen" @click="togglePageFullscreen">
          {{ isPageFullscreen ? '退出全屏' : '全屏' }}
        </ElButton>
        <input
          ref="importInput"
          class="workbook-file-input"
          type="file"
          accept=".xlsx"
          @change="handleImportFile"
        />
      </div>
    </template>

    <template #filters>
      <form class="workbook-filters factory-oc-filters" @submit.prevent="applyFilters">
      <ElSelect v-model="filters.factoryCodes" multiple filterable collapse-tags placeholder="Factory Code" @change="applyFilters">
        <ElOption
          v-for="factory in filterOptions.factories"
          :key="factory.factory_code"
          :label="`${factory.factory_code} · ${factory.factory_name}`"
          :value="factory.factory_code"
        />
      </ElSelect>
      <ElSelect v-model="filters.factoryNames" multiple filterable collapse-tags placeholder="Factory" @change="applyFilters">
        <ElOption
          v-for="factory in filterOptions.factories"
          :key="factory.factory_name"
          :label="factory.factory_name"
          :value="factory.factory_name"
        />
      </ElSelect>
      <ElSelect v-model="filters.months" multiple filterable collapse-tags placeholder="Month" @change="applyFilters">
        <ElOption v-for="month in filterOptions.months" :key="month" :label="month" :value="month" />
      </ElSelect>
      <ElButton class="filter-search" type="primary" size="small" :icon="Search" native-type="submit">筛选</ElButton>
      <ElButton v-if="activeFilterCount" text size="small" @click="resetFilters">清除 {{ activeFilterCount }}</ElButton>
      </form>
    </template>

    <div
      ref="gridFrame"
      v-loading="loading"
      class="spreadsheet-frame"
      tabindex="0"
      aria-label="Factory OC 可编辑数据表"
      @copy="handleCopyEvent"
      @paste="handlePasteEvent"
      @keydown="handleGridKeydown"
    >
      <div class="spreadsheet-scroll">
        <table class="spreadsheet-table factory-oc-table">
          <colgroup>
            <col class="selection-column" />
            <col class="row-number-column" />
            <col class="column-oc-factory-code" />
            <col class="column-oc-factory" />
            <col class="column-oc-month" />
            <col class="column-oc-capacity" />
          </colgroup>
          <thead>
            <tr class="spreadsheet-letters" aria-hidden="true">
              <th class="sheet-corner" colspan="2" />
              <th>A</th><th>B</th><th>C</th><th>D</th>
            </tr>
            <tr class="spreadsheet-headers">
              <th class="sheet-select-all">
                <input type="checkbox" :checked="allRowsSelected" aria-label="选择全部行" @change="toggleAllRows" />
              </th>
              <th class="row-number-heading">#</th>
              <th><button type="button" @click="toggleSort('factoryCode')">Factory Code <span>{{ sortMark('factoryCode') }}</span></button></th>
              <th><button type="button" @click="toggleSort('factoryName')">Factory <span>{{ sortMark('factoryName') }}</span></button></th>
              <th><button type="button" @click="toggleSort('month')">Month <span>{{ sortMark('month') }}</span></button></th>
              <th class="quantity-heading"><button type="button" @click="toggleSort('capacity')">OC (pcs) <span>{{ sortMark('capacity') }}</span></button></th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="(row, rowIndex) in displayRows"
              :key="row.key"
              :class="{
                'is-selected': isSelected(row.key),
                'is-dirty': row.dirty,
                'has-errors': attemptedSave && !isBlankFactoryOcRow(row) && validateFactoryOcRow(row, filterOptions.factories).length,
              }"
            >
              <td class="sheet-row-select">
                <input
                  type="checkbox"
                  :checked="isSelected(row.key)"
                  :aria-label="`选择第 ${rowIndex + 1} 行`"
                  @change="toggleRow(row.key)"
                />
              </td>
              <td class="sheet-row-number" @click="selectOnlyRow(row.key)">{{ rowIndex + 1 }}</td>
              <td :class="cellClass(row, 'factoryCode')" @mousedown="startCellSelection(row, 'factoryCode', $event)" @mouseenter="extendCellSelection(row, 'factoryCode')">
                <ElSelect
                  v-model="row.factoryCode"
                  clearable
                  filterable
                  :value-on-clear="''"
                  placeholder="选择工厂"
                  @focus="beginCellEdit(row, 'factoryCode')"
                  @change="handleFactoryChange(row)"
                >
                  <ElOption
                    v-for="factory in filterOptions.factories"
                    :key="factory.factory_code"
                    :label="`${factory.factory_code} · ${factory.factory_name}`"
                    :value="factory.factory_code"
                    :disabled="factory.is_active === false"
                  />
                  <template #footer>
                    <button class="factory-option-action" type="button" @click.stop="openFactoryDrawer">
                      <Plus class="factory-option-icon" /> 管理工厂
                    </button>
                  </template>
                </ElSelect>
              </td>
              <td :class="['factory-linked-cell', cellClass(row, 'factoryName')]" @mousedown="startCellSelection(row, 'factoryName', $event)" @mouseenter="extendCellSelection(row, 'factoryName')">
                <Link class="factory-link-icon" />
                <span>{{ row.factoryName || '自动填充' }}</span>
              </td>
              <td :class="cellClass(row, 'month')" @mousedown="startCellSelection(row, 'month', $event)" @mouseenter="extendCellSelection(row, 'month')">
                <ElDatePicker
                  v-model="row.month"
                  type="month"
                  value-format="YYYY-MM"
                  placeholder="选择月份"
                  @focus="beginCellEdit(row, 'month')"
                  @change="markDirty(row)"
                />
              </td>
              <td :class="['quantity-cell', cellClass(row, 'capacity')]" @mousedown="startCellSelection(row, 'capacity', $event)" @mouseenter="extendCellSelection(row, 'capacity')">
                <ElInputNumber
                  v-model="row.capacity"
                  :min="0"
                  :precision="2"
                  :controls="false"
                  :formatter="formatPcsInput"
                  :parser="parsePcsInput"
                  placeholder="输入产能"
                  @focus="beginCellEdit(row, 'capacity')"
                  @change="markDirty(row)"
                />
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <OcWorkbookTabs
        active="factory-oc"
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

    <ElDrawer v-model="batchDrawerVisible" title="批量修改 Factory OC" size="360px" append-to-body>
      <div class="batch-drawer-copy">已选择 {{ selectedKeys.length }} 行。只会修改勾选的字段。</div>
      <div class="batch-field">
        <ElCheckbox v-model="batchForm.changeFactory">修改 Factory Code</ElCheckbox>
        <ElSelect v-model="batchForm.factoryCode" filterable :disabled="!batchForm.changeFactory" placeholder="选择工厂">
          <ElOption
            v-for="factory in filterOptions.factories"
            :key="factory.factory_code"
            :label="`${factory.factory_code} · ${factory.factory_name}`"
            :value="factory.factory_code"
            :disabled="factory.is_active === false"
          />
        </ElSelect>
      </div>
      <div class="batch-field">
        <ElCheckbox v-model="batchForm.changeMonth">修改 Month</ElCheckbox>
        <ElDatePicker v-model="batchForm.month" :disabled="!batchForm.changeMonth" type="month" value-format="YYYY-MM" placeholder="选择月份" />
      </div>
      <div class="batch-field">
        <ElCheckbox v-model="batchForm.changeCapacity">修改 OC (pcs)</ElCheckbox>
        <ElRadioGroup v-model="batchForm.capacityMode" size="small" :disabled="!batchForm.changeCapacity">
          <ElRadioButton value="set">设置</ElRadioButton>
          <ElRadioButton value="increase">增加</ElRadioButton>
          <ElRadioButton value="decrease">减少</ElRadioButton>
        </ElRadioGroup>
        <ElInputNumber v-model="batchForm.capacity" :disabled="!batchForm.changeCapacity" :min="0" :precision="2" :controls="false" :formatter="formatPcsInput" :parser="parsePcsInput" placeholder="输入产能" />
      </div>
      <button class="drawer-link" type="button" @click="openFactoryDrawer"><Plus /> 管理工厂</button>
      <template #footer>
        <div class="drawer-footer">
          <ElButton @click="batchDrawerVisible = false">取消</ElButton>
          <ElButton type="primary" @click="applyBatchEdit">应用到 {{ selectedKeys.length }} 行</ElButton>
        </div>
      </template>
    </ElDrawer>

    <ElDrawer v-model="generationDrawerVisible" title="按工厂与月份生成" size="400px" append-to-body>
      <div class="batch-drawer-copy">为所选工厂生成连续月份的空白 OC 行；已有工厂月份不会被覆盖。</div>
      <div class="batch-field">
        <label>工厂</label>
        <ElSelect v-model="generationForm.factoryCodes" multiple filterable collapse-tags placeholder="选择一个或多个工厂">
          <ElOption
            v-for="factory in activeFactories"
            :key="factory.factory_code"
            :label="`${factory.factory_code} · ${factory.factory_name}`"
            :value="factory.factory_code"
          />
        </ElSelect>
      </div>
      <div class="batch-field">
        <label>开始月份</label>
        <ElDatePicker v-model="generationForm.startMonth" type="month" value-format="YYYY-MM" placeholder="开始月份" />
      </div>
      <div class="batch-field">
        <label>结束月份</label>
        <ElDatePicker v-model="generationForm.endMonth" type="month" value-format="YYYY-MM" placeholder="结束月份" />
      </div>
      <template #footer>
        <div class="drawer-footer">
          <ElButton :disabled="generating" @click="generationDrawerVisible = false">取消</ElButton>
          <ElButton type="primary" :loading="generating" @click="generateMonthRows">生成空白 OC 行</ElButton>
        </div>
      </template>
    </ElDrawer>

    <OcFactoryDirectoryDrawer
      v-model="factoryDrawerVisible"
      :factories="filterOptions.factories"
      :saving="factorySaving"
      :deleting-code="factoryDeletingCode"
      @save="saveFactories"
      @delete="removeFactory"
    />
  </OcWorkbookShell>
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
import { computed, onMounted, reactive, ref } from 'vue'
import {
  ArrowLeft,
  ArrowRight,
  Calendar,
  Check,
  Close,
  CopyDocument,
  Delete,
  Document,
  DocumentCopy,
  Download,
  EditPen,
  FullScreen,
  Link,
  MoreFilled,
  OfficeBuilding,
  Plus,
  Refresh,
  Search,
  Upload,
} from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'

import {
  deleteFactoryDirectory,
  downloadOcWorkbook,
  getFactoryCapacityFilterOptions,
  importOcWorkbook,
  listFactoryCapacities,
  listOcFactories,
  saveFactoryCapacitiesBatch,
  saveFactoryDirectoryBatch,
} from '../../features/oc/ocApi'
import type {
  FactoryCapacityFilterOptions,
  FactoryDirectoryRecord,
} from '../../features/oc/ocTypes'
import { readErrorMessage } from '../../shared/api/backendClient'
import OcFactoryDirectoryDrawer from '../../features/oc/components/OcFactoryDirectoryDrawer.vue'
import OcWorkbookAppearancePopover from '../../features/oc/components/OcWorkbookAppearancePopover.vue'
import OcWorkbookShell from '../../features/oc/components/OcWorkbookShell.vue'
import OcWorkbookTabs from '../../features/oc/components/OcWorkbookTabs.vue'
import { formatPcsInput, parsePcsInput } from '../../features/oc/components/pcsInputFormatting'
import {
  parseTabularClipboard,
  serializeTabularCells,
  shouldHandleSpreadsheetClearKey,
  useSpreadsheetRangeSelection,
} from '../../features/oc/components/useSpreadsheetRangeSelection'
import { useWorkbookAppearance, type WorkbookAppearance } from '../../features/oc/components/workbookAppearance'
import { ensureSpreadsheetDraftRows } from '../../features/oc/components/spreadsheetDraftRows'
import {
  applyFactoryCapacityBatch,
  buildFactoryCapacityBatchRequest,
  clearFactoryOcSpreadsheetCell,
  createEmptyFactoryOcRow,
  generateFactoryOcRows,
  isBlankFactoryOcRow,
  parseFactoryOcClipboard,
  serializeFactoryOcRows,
  toEditableFactoryOcRow,
  validateFactoryOcRow,
  type DeletedFactoryOcVersion,
  type EditableFactoryOcRow,
  type FactoryCapacityBatchMode,
  type FactoryOcSpreadsheetColumn,
} from './factoryOcWorkspace'
import '../../features/oc/oc-page.scss'
import '../database-all-styles/database-all-styles.scss'

type SortKey = FactoryOcSpreadsheetColumn

interface WorkspaceSnapshot {
  rows: EditableFactoryOcRow[]
  deletedRows: DeletedFactoryOcVersion[]
  selectedKeys: string[]
}

const defaultFactories: FactoryDirectoryRecord[] = [
  { factory_code: '1L8006', factory_name: 'DDSLT', is_active: true },
  { factory_code: '1L8012', factory_name: 'VENT', is_active: true },
  { factory_code: '3LP001', factory_name: 'XO', is_active: true },
]

const rows = ref<EditableFactoryOcRow[]>([])
const loading = ref(false)
const importing = ref(false)
const exporting = ref(false)
const generating = ref(false)
const saving = ref(false)
const factorySaving = ref(false)
const errorMessage = ref('')
const page = ref(1)
const pageSize = ref(50)
const loadedPage = ref(1)
const loadedPageSize = ref(50)
const total = ref(0)
const selectedKeys = ref<string[]>([])
const deletedRows = ref<DeletedFactoryOcVersion[]>([])
const undoStack = ref<WorkspaceSnapshot[]>([])
const redoStack = ref<WorkspaceSnapshot[]>([])
const attemptedSave = ref(false)
const importInput = ref<HTMLInputElement | null>(null)
const gridFrame = ref<HTMLElement | null>(null)
const internalClipboardText = ref('')
const internalClipboardKind = ref<'cells' | 'rows' | ''>('')
const activeCell = ref<{ rowKey: string; column: SortKey } | null>(null)
const lastEditToken = ref('')
let loadRequestSequence = 0
const batchDrawerVisible = ref(false)
const generationDrawerVisible = ref(false)
const factoryDrawerVisible = ref(false)
const factoryDeletingCode = ref('')
const filters = reactive({ search: '', factoryCodes: [] as string[], factoryNames: [] as string[], months: [] as string[] })
const appliedFilters = ref(cloneFilterState(filters))
const filterOptions = reactive<FactoryCapacityFilterOptions>({ factories: [...defaultFactories], months: [] })
const sortState = reactive<{ key: SortKey | ''; direction: 'asc' | 'desc' }>({ key: '', direction: 'asc' })
const batchForm = reactive({
  changeFactory: false,
  factoryCode: '',
  changeMonth: false,
  month: '',
  changeCapacity: false,
  capacityMode: 'set' as FactoryCapacityBatchMode,
  capacity: null as number | null,
})
const generationForm = reactive({
  factoryCodes: [] as string[],
  startMonth: '',
  endMonth: '',
})
const { appearance, appearanceStyle } = useWorkbookAppearance('tos:oc:factory-oc:appearance')

const activeFilterCount = computed(() => filters.factoryCodes.length + filters.factoryNames.length + filters.months.length + (filters.search.trim() ? 1 : 0))
const unsavedCount = computed(() => rows.value.filter((row) => row.dirty && !isBlankFactoryOcRow(row)).length + deletedRows.value.length)
const activeFactories = computed(() => filterOptions.factories.filter((factory) => factory.is_active !== false))
const allRowsSelected = computed(() => rows.value.length > 0 && rows.value.every((row) => selectedKeys.value.includes(row.key)))
const displayRows = computed(() => {
  if (!sortState.key) return rows.value
  const key = sortState.key
  const multiplier = sortState.direction === 'asc' ? 1 : -1
  return [...rows.value].sort((left, right) => {
    const leftValue = left[key]
    const rightValue = right[key]
    if (leftValue === rightValue) return 0
    if (leftValue === null || leftValue === '') return 1
    if (rightValue === null || rightValue === '') return -1
    return String(leftValue).localeCompare(String(rightValue), undefined, { numeric: true, sensitivity: 'base' }) * multiplier
  })
})
const spreadsheetColumns = computed<SortKey[]>(() => ['factoryCode', 'factoryName', 'month', 'capacity'])
const cellRange = useSpreadsheetRangeSelection(displayRows, spreadsheetColumns)
const selectedRangeLabel = computed(() => {
  if (cellRange.rangeLabel.value) return cellRange.rangeLabel.value
  if (!selectedKeys.value.length) {
    if (!activeCell.value) return 'A1'
    const rowIndex = displayRows.value.findIndex((row) => row.key === activeCell.value?.rowKey)
    const columnIndex = ['factoryCode', 'factoryName', 'month', 'capacity'].indexOf(activeCell.value.column)
    return `${String.fromCharCode(65 + Math.max(0, columnIndex))}${Math.max(0, rowIndex) + 1}`
  }
  const positions = selectedKeys.value.map((key) => displayRows.value.findIndex((row) => row.key === key)).filter((index) => index >= 0).sort((a, b) => a - b)
  if (!positions.length) return 'A1'
  return `A${positions[0] + 1}:D${positions[positions.length - 1] + 1}`
})

function cloneRows(value: EditableFactoryOcRow[]): EditableFactoryOcRow[] {
  return value.map((row) => ({ ...row }))
}

function snapshot(): WorkspaceSnapshot {
  return {
    rows: cloneRows(rows.value),
    deletedRows: deletedRows.value.map((row) => ({ ...row })),
    selectedKeys: [...selectedKeys.value],
  }
}

function restoreSnapshot(value: WorkspaceSnapshot): void {
  rows.value = cloneRows(value.rows)
  deletedRows.value = value.deletedRows.map((row) => ({ ...row }))
  selectedKeys.value = [...value.selectedKeys]
  lastEditToken.value = ''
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
  restoreSnapshot(previous)
}

function redo(): void {
  const next = redoStack.value.pop()
  if (!next) return
  undoStack.value.push(snapshot())
  restoreSnapshot(next)
}

function sortMark(key: SortKey): string {
  if (sortState.key !== key) return '↕'
  return sortState.direction === 'asc' ? '↑' : '↓'
}

function toggleSort(key: SortKey): void {
  if (sortState.key === key) sortState.direction = sortState.direction === 'asc' ? 'desc' : 'asc'
  else Object.assign(sortState, { key, direction: 'asc' })
}

function isSelected(key: string): boolean {
  return selectedKeys.value.includes(key)
}

function updateAppearance(value: WorkbookAppearance): void {
  Object.assign(appearance, value)
}

function toggleRow(key: string): void {
  cellRange.clearSelection()
  selectedKeys.value = isSelected(key) ? selectedKeys.value.filter((value) => value !== key) : [...selectedKeys.value, key]
}

function selectOnlyRow(key: string): void {
  cellRange.clearSelection()
  selectedKeys.value = [key]
}

function toggleAllRows(): void {
  cellRange.clearSelection()
  selectedKeys.value = allRowsSelected.value ? [] : rows.value.map((row) => row.key)
}

function beginCellEdit(row: EditableFactoryOcRow, column: SortKey): void {
  activeCell.value = { rowKey: row.key, column }
  if (!cellRange.isSelected(row.key, column)) cellRange.selectSingle(row.key, column)
  const token = `${row.key}:${column}`
  if (lastEditToken.value !== token) {
    pushHistory()
    lastEditToken.value = token
  }
}

function markDirty(row: EditableFactoryOcRow): void {
  row.dirty = true
  ensureDraftRows()
}

function handleFactoryChange(row: EditableFactoryOcRow): void {
  row.factoryName = filterOptions.factories.find((factory) => factory.factory_code === row.factoryCode)?.factory_name || ''
  markDirty(row)
}

function cellClass(row: EditableFactoryOcRow, column: SortKey): Record<string, boolean> {
  return {
    'spreadsheet-cell': true,
    'is-range-selected': cellRange.isSelected(row.key, column),
    'is-active': activeCell.value?.rowKey === row.key && activeCell.value.column === column,
    'is-invalid': attemptedSave.value && !isBlankFactoryOcRow(row) && fieldIsInvalid(row, column),
  }
}

function startCellSelection(row: EditableFactoryOcRow, column: SortKey, event: MouseEvent): void {
  selectedKeys.value = []
  activeCell.value = { rowKey: row.key, column }
  cellRange.startSelection(row.key, column, event)
}

function extendCellSelection(row: EditableFactoryOcRow, column: SortKey): void {
  cellRange.extendSelection(row.key, column)
}

function fieldIsInvalid(row: EditableFactoryOcRow, column: SortKey): boolean {
  const errors = validateFactoryOcRow(row, filterOptions.factories)
  if (column === 'factoryCode') return errors.includes('Factory Code')
  if (column === 'factoryName') return errors.includes('Factory')
  if (column === 'month') return errors.includes('Month') || errors.includes('更新版本')
  return errors.includes('OC (pcs)')
}

function ensureDraftRows(): void {
  ensureSpreadsheetDraftRows(
    rows.value,
    pageSize.value,
    createEmptyFactoryOcRow,
    isBlankFactoryOcRow,
  )
}

function cloneFilterState(value: typeof filters): typeof filters {
  return { search: value.search, factoryCodes: [...value.factoryCodes], factoryNames: [...value.factoryNames], months: [...value.months] }
}

function mergeFactories(...groups: FactoryDirectoryRecord[][]): FactoryDirectoryRecord[] {
  const byCode = new Map<string, FactoryDirectoryRecord>()
  groups.flat().forEach((factory) => {
    const code = String(factory.factory_code || '').trim().toUpperCase()
    const name = String(factory.factory_name || '').trim()
    if (code && name) {
      byCode.set(code, {
        ...factory,
        factory_code: code,
        factory_name: name,
        is_active: factory.is_active !== false,
      })
    }
  })
  return [...byCode.values()].sort((left, right) => left.factory_code.localeCompare(right.factory_code))
}

async function loadRecords(): Promise<void> {
  const requestSequence = ++loadRequestSequence
  loading.value = true
  errorMessage.value = ''
  try {
    const response = await listFactoryCapacities({
      page: page.value,
      pageSize: pageSize.value,
      factoryCodes: filters.factoryCodes,
      factoryNames: filters.factoryNames,
      months: filters.months,
      search: filters.search,
    })
    if (requestSequence !== loadRequestSequence) return
    rows.value = response.items.map(toEditableFactoryOcRow)
    ensureDraftRows()
    total.value = response.total
    loadedPage.value = page.value
    loadedPageSize.value = pageSize.value
    appliedFilters.value = cloneFilterState(filters)
    selectedKeys.value = []
    deletedRows.value = []
    undoStack.value = []
    redoStack.value = []
    attemptedSave.value = false
    lastEditToken.value = ''
  } catch (error) {
    if (requestSequence !== loadRequestSequence) return
    errorMessage.value = readErrorMessage(error, 'Factory OC 数据加载失败。')
    rows.value = []
    ensureDraftRows()
    total.value = 0
  } finally {
    if (requestSequence === loadRequestSequence) loading.value = false
  }
}

async function loadFilterOptions(): Promise<void> {
  try {
    const [response, directory] = await Promise.all([
      getFactoryCapacityFilterOptions(),
      listOcFactories('', true),
    ])
    filterOptions.factories = mergeFactories(defaultFactories, response.factories || [], directory)
    filterOptions.months = response.months || []
  } catch (_error) {
    filterOptions.factories = mergeFactories(defaultFactories, rows.value.map((row) => ({ factory_code: row.factoryCode, factory_name: row.factoryName })))
    filterOptions.months = [...new Set(rows.value.map((row) => row.month).filter(Boolean))].sort().reverse()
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
  if (!(await confirmDiscardChanges())) {
    Object.assign(filters, cloneFilterState(appliedFilters.value))
    return
  }
  page.value = 1
  await loadRecords()
}

async function resetFilters(): Promise<void> {
  Object.assign(filters, { search: '', factoryCodes: [], factoryNames: [], months: [] })
  await applyFilters()
}

async function changePage(): Promise<void> {
  if (!(await confirmDiscardChanges())) {
    page.value = loadedPage.value
    return
  }
  await loadRecords()
}

async function changePageSize(): Promise<void> {
  if (!(await confirmDiscardChanges())) {
    page.value = loadedPage.value
    pageSize.value = loadedPageSize.value
    return
  }
  page.value = 1
  await loadRecords()
}

function insertRow(): void {
  pushHistory()
  const row = createEmptyFactoryOcRow()
  const activeIndex = activeCell.value ? rows.value.findIndex((entry) => entry.key === activeCell.value?.rowKey) : -1
  rows.value.splice(activeIndex >= 0 ? activeIndex + 1 : 0, 0, row)
  ensureDraftRows()
  selectedKeys.value = [row.key]
  activeCell.value = { rowKey: row.key, column: 'factoryCode' }
  lastEditToken.value = ''
  requestAnimationFrame(() => gridFrame.value?.focus())
}

function deleteSelectedRows(): void {
  if (!selectedKeys.value.length) {
    ElMessage.info('请先选择需要删除的行。')
    return
  }
  pushHistory()
  const selected = new Set(selectedKeys.value)
  rows.value.forEach((row) => {
    if (selected.has(row.key) && row.id) {
      deletedRows.value.push({
        id: row.id,
        expectedUpdatedAt: row.updatedAt || '',
        factoryCode: row.factoryCode,
        month: row.month,
      })
    }
  })
  deletedRows.value = [...new Map(deletedRows.value.map((row) => [row.id, row])).values()]
  rows.value = rows.value.filter((row) => !selected.has(row.key))
  ensureDraftRows()
  selectedKeys.value = []
  activeCell.value = null
  lastEditToken.value = ''
}

function clearSelectedCells(): boolean {
  const selection = cellRange.rangeSlice.value
  if (!selection) return false

  const hasClearableValue = selection.rows.some((row) => selection.columns.some((column) => {
    if (column === 'factoryName') return false
    if (column === 'factoryCode') return Boolean(row.factoryCode || row.factoryName)
    const value = readCellValue(row, column)
    return value !== '' && value !== null
  }))
  if (!hasClearableValue) return false

  pushHistory()
  selection.rows.forEach((row) => {
    selection.columns.forEach((column) => {
      clearFactoryOcSpreadsheetCell(row, column)
    })
  })
  ensureDraftRows()
  lastEditToken.value = ''
  return true
}

function handleGridKeydown(event: KeyboardEvent): void {
  if (!shouldHandleSpreadsheetClearKey(event)) return
  if (!clearSelectedCells()) return
  event.preventDefault()
}

async function copySelectedRows(): Promise<void> {
  const range = cellRange.rangeSlice.value
  if (range) {
    const text = serializeTabularCells(range.rows, range.columns, readCellValue)
    internalClipboardText.value = text
    internalClipboardKind.value = 'cells'
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      // 页面内剪贴板仍然可用。
    }
    ElMessage.success(`已复制 ${cellRange.selectedCellCount.value} 个单元格。`)
    return
  }
  const selectedRows = displayRows.value.filter((row) => selectedKeys.value.includes(row.key))
  if (!selectedRows.length) {
    ElMessage.info('请先选择需要复制的行。')
    return
  }
  const text = serializeFactoryOcRows(selectedRows)
  internalClipboardText.value = text
  internalClipboardKind.value = 'rows'
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    // 页面内剪贴板仍然可用，不依赖嵌入式浏览器的 Clipboard 权限。
  }
  ElMessage.success(`已复制 ${selectedRows.length} 行；点击“粘贴”会插入到所选行下方。`)
}

async function pasteFromClipboard(): Promise<void> {
  let text = internalClipboardText.value
  if (!text) {
    try {
      text = await navigator.clipboard.readText()
    } catch {
      // The next message explains the keyboard fallback.
    }
  }
  if (!text.trim()) {
    gridFrame.value?.focus()
    ElMessage.info('请先复制表格行，或在表格中按 Ctrl+V 粘贴 Excel 数据。')
    return
  }
  if (cellRange.rangeSlice.value && internalClipboardKind.value !== 'rows') applyCellClipboardText(text)
  else applyClipboardText(text, 'insert')
}

function handleCopyEvent(event: ClipboardEvent): void {
  const range = cellRange.rangeSlice.value
  if (range) {
    const text = serializeTabularCells(range.rows, range.columns, readCellValue)
    event.preventDefault()
    event.clipboardData?.setData('text/plain', text)
    internalClipboardText.value = text
    internalClipboardKind.value = 'cells'
    ElMessage.success(`已复制 ${cellRange.selectedCellCount.value} 个单元格。`)
    return
  }
  const selectedRows = displayRows.value.filter((row) => selectedKeys.value.includes(row.key))
  if (!selectedRows.length) return
  const text = serializeFactoryOcRows(selectedRows)
  event.preventDefault()
  event.clipboardData?.setData('text/plain', text)
  internalClipboardText.value = text
  internalClipboardKind.value = 'rows'
  ElMessage.success(`已复制 ${selectedRows.length} 行。`)
}

function handlePasteEvent(event: ClipboardEvent): void {
  const text = event.clipboardData?.getData('text/plain') || ''
  if (!text.trim()) return
  event.preventDefault()
  if (cellRange.rangeSlice.value) applyCellClipboardText(text)
  else applyClipboardText(text, 'overwrite')
}

function readCellValue(row: EditableFactoryOcRow, column: SortKey): unknown {
  return row[column]
}

function writeCellValue(row: EditableFactoryOcRow, column: SortKey, rawValue: string): void {
  const value = rawValue.trim()
  if (column === 'factoryName') return
  if (column === 'factoryCode') {
    row.factoryCode = value.toUpperCase()
    row.factoryName = filterOptions.factories.find((factory) => factory.factory_code === row.factoryCode)?.factory_name || ''
  } else if (column === 'capacity') {
    const parsed = Number(value.replace(/,/g, ''))
    row.capacity = value && Number.isFinite(parsed) ? parsed : null
  } else if (column === 'month') {
    const match = /^(\d{4})[-/.](\d{1,2})$/.exec(value)
    row.month = match ? `${match[1]}-${String(Number(match[2])).padStart(2, '0')}` : value
  }
  row.dirty = true
}

function applyCellClipboardText(text: string): void {
  const matrix = parseTabularClipboard(text)
  const selection = cellRange.rangeSlice.value
  if (!selection || !matrix.length) return
  pushHistory()
  const targetRows = displayRows.value.slice(selection.startRowIndex)
  while (targetRows.length < matrix.length) {
    const row = createEmptyFactoryOcRow()
    rows.value.push(row)
    targetRows.push(row)
  }
  const targetColumns = spreadsheetColumns.value.slice(selection.startColumnIndex)
  matrix.forEach((cells, rowOffset) => {
    const target = targetRows[rowOffset]
    cells.forEach((value, columnOffset) => {
      const column = targetColumns[columnOffset]
      if (column) writeCellValue(target, column, value)
    })
  })
  const usedRowCount = Math.min(matrix.length, targetRows.length)
  const usedColumnCount = Math.min(Math.max(...matrix.map((cells) => cells.length)), targetColumns.length)
  const endRow = targetRows[Math.max(0, usedRowCount - 1)]
  const endColumn = targetColumns[Math.max(0, usedColumnCount - 1)]
  if (endRow && endColumn) {
    const startColumn = targetColumns[0]
    cellRange.setSelection(
      { rowKey: targetRows[0].key, column: startColumn },
      { rowKey: endRow.key, column: endColumn },
    )
    activeCell.value = { rowKey: targetRows[0].key, column: startColumn }
  }
  selectedKeys.value = []
  lastEditToken.value = ''
  ensureDraftRows()
  ElMessage.success(`已粘贴 ${usedRowCount} 行 × ${usedColumnCount} 列。`)
}

function applyClipboardText(text: string, mode: 'insert' | 'overwrite'): void {
  const pastedRows = parseFactoryOcClipboard(text, filterOptions.factories)
  if (!pastedRows.length) {
    ElMessage.warning('没有识别到可粘贴的数据。')
    return
  }
  pushHistory()
  const activeIndex = activeCell.value ? rows.value.findIndex((row) => row.key === activeCell.value?.rowKey) : -1
  if (mode === 'insert') {
    const selectedPositions = selectedKeys.value
      .map((key) => rows.value.findIndex((row) => row.key === key))
      .filter((index) => index >= 0)
    const insertionIndex = selectedPositions.length
      ? Math.max(...selectedPositions) + 1
      : activeIndex >= 0 ? activeIndex + 1 : 0
    rows.value.splice(insertionIndex, 0, ...pastedRows)
    selectedKeys.value = pastedRows.map((row) => row.key)
    activeCell.value = { rowKey: pastedRows[0].key, column: 'factoryCode' }
  } else if (activeIndex >= 0) {
    pastedRows.forEach((pasted, offset) => {
      const target = rows.value[activeIndex + offset]
      if (target) {
        const identity = { key: target.key, id: target.id, isNew: target.isNew }
        Object.assign(target, pasted, identity, { dirty: true })
      } else rows.value.push(pasted)
    })
    selectedKeys.value = pastedRows.map((_row, offset) => rows.value[activeIndex + offset]?.key).filter(Boolean)
  } else {
    rows.value.unshift(...pastedRows)
    selectedKeys.value = pastedRows.map((row) => row.key)
    activeCell.value = { rowKey: pastedRows[0].key, column: 'factoryCode' }
  }
  ensureDraftRows()
  lastEditToken.value = ''
  ElMessage.success(`${mode === 'insert' ? '已插入' : '已粘贴'} ${pastedRows.length} 行，请核对后保存。`)
}

function openBatchEdit(): void {
  if (!selectedKeys.value.length) {
    ElMessage.info('请先选择需要批量修改的行。')
    return
  }
  Object.assign(batchForm, {
    changeFactory: false,
    factoryCode: '',
    changeMonth: false,
    month: '',
    changeCapacity: false,
    capacityMode: 'set',
    capacity: null,
  })
  batchDrawerVisible.value = true
}

function applyBatchEdit(): void {
  if (!batchForm.changeFactory && !batchForm.changeMonth && !batchForm.changeCapacity) {
    ElMessage.warning('请至少勾选一个需要修改的字段。')
    return
  }
  if (batchForm.changeFactory && !batchForm.factoryCode) {
    ElMessage.warning('请选择 Factory Code。')
    return
  }
  if (batchForm.changeMonth && !batchForm.month) {
    ElMessage.warning('请选择 Month。')
    return
  }
  if (batchForm.changeCapacity && batchForm.capacity === null) {
    ElMessage.warning('请输入 OC (pcs)。')
    return
  }
  pushHistory()
  const selected = new Set(selectedKeys.value)
  const factory = filterOptions.factories.find((entry) => entry.factory_code === batchForm.factoryCode)
  rows.value = rows.value.map((row) => {
    if (!selected.has(row.key)) return row
    const updated = { ...row }
    if (batchForm.changeFactory) {
      updated.factoryCode = batchForm.factoryCode
      updated.factoryName = factory?.factory_name || ''
    }
    if (batchForm.changeMonth) updated.month = batchForm.month
    if (batchForm.changeFactory || batchForm.changeMonth) updated.dirty = true
    return updated
  })
  if (batchForm.changeCapacity && batchForm.capacity !== null) {
    rows.value = applyFactoryCapacityBatch(
      rows.value,
      selected,
      batchForm.capacityMode,
      batchForm.capacity,
    )
  }
  batchDrawerVisible.value = false
  lastEditToken.value = ''
  ElMessage.success(`已更新 ${selectedKeys.value.length} 行，保存后生效。`)
}

async function saveChanges(): Promise<void> {
  const changedRows = rows.value.filter((row) => row.dirty && !isBlankFactoryOcRow(row))
  if (!changedRows.length && !deletedRows.value.length) {
    ElMessage.info('没有需要保存的更改。')
    return
  }
  attemptedSave.value = true
  if (deletedRows.value.some((row) => !row.expectedUpdatedAt)) {
    ElMessage.error('删除记录缺少更新版本，请刷新后重试。')
    return
  }
  const invalid = changedRows.find((row) => validateFactoryOcRow(row, filterOptions.factories).length)
  if (invalid) {
    selectedKeys.value = [invalid.key]
    ElMessage.error(`第 ${displayRows.value.findIndex((row) => row.key === invalid.key) + 1} 行需要补充：${validateFactoryOcRow(invalid, filterOptions.factories).join('、')}。`)
    return
  }
  saving.value = true
  try {
    const result = await saveFactoryCapacitiesBatch(
      buildFactoryCapacityBatchRequest(changedRows, deletedRows.value),
    )
    ElMessage.success(`已新增 ${result.created_count} 行，更新 ${result.updated_count} 行，删除 ${result.deleted_count} 行。`)
    await Promise.all([loadRecords(), loadFilterOptions()])
  } catch (error) {
    ElMessage.error(readErrorMessage(error, '批量保存失败，所有本地更改均已保留。'))
  } finally {
    saving.value = false
  }
}

function selectImportFile(): void {
  importInput.value?.click()
}

async function handleImportFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || !(await confirmDiscardChanges())) return
  importing.value = true
  try {
    const result = await importOcWorkbook('/api/oc-master-data/factory-capacities/import', file)
    ElMessage.success(result.duplicate ? '该文件已经导入，无需重复处理。' : `已导入 ${result.imported_count} 条记录。`)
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

function openGenerationDrawer(): void {
  if (!activeFactories.value.length) {
    ElMessage.warning('请先在“管理工厂”中添加可用工厂。')
    return
  }
  const currentMonth = new Date().toISOString().slice(0, 7)
  Object.assign(generationForm, {
    factoryCodes: activeFactories.value.map((factory) => factory.factory_code),
    startMonth: currentMonth,
    endMonth: currentMonth,
  })
  generationDrawerVisible.value = true
}

function monthIndex(month: string): number | null {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month)
  if (!match) return null
  return Number(match[1]) * 12 + Number(match[2]) - 1
}

async function loadAllCapacityKeys(): Promise<Set<string>> {
  const keys = new Set<string>()
  const pageSize = 200
  let currentPage = 1
  let totalCount = 0
  do {
    const response = await listFactoryCapacities({ page: currentPage, pageSize })
    response.items.forEach((record) => {
      keys.add(`${record.factory_code.trim().toUpperCase()}/${record.capacity_month}`)
    })
    totalCount = response.total
    currentPage += 1
  } while ((currentPage - 1) * pageSize < totalCount)
  return keys
}

async function generateMonthRows(): Promise<void> {
  if (!generationForm.factoryCodes.length) {
    ElMessage.warning('请至少选择一个工厂。')
    return
  }
  const startIndex = monthIndex(generationForm.startMonth)
  const endIndex = monthIndex(generationForm.endMonth)
  if (startIndex === null || endIndex === null || startIndex > endIndex) {
    ElMessage.warning('请选择有效的开始月份和结束月份。')
    return
  }
  if (endIndex - startIndex > 59) {
    ElMessage.warning('一次最多生成 60 个月。')
    return
  }

  generating.value = true
  try {
    const reservedKeys = await loadAllCapacityKeys()
    rows.value.filter((row) => !isBlankFactoryOcRow(row)).forEach((row) => {
      reservedKeys.add(`${row.factoryCode.trim().toUpperCase()}/${row.month}`)
    })
    deletedRows.value.forEach((row) => {
      if (row.factoryCode && row.month) {
        reservedKeys.add(`${row.factoryCode.trim().toUpperCase()}/${row.month}`)
      }
    })
    const result = generateFactoryOcRows(
      activeFactories.value,
      generationForm.factoryCodes,
      generationForm.startMonth,
      generationForm.endMonth,
      reservedKeys,
    )
    if (!result.rows.length) {
      ElMessage.info(result.skippedCount ? `所选范围已有 ${result.skippedCount} 条记录，没有新增行。` : '没有可生成的行。')
      return
    }
    pushHistory()
    rows.value = [...result.rows, ...rows.value.filter((row) => !isBlankFactoryOcRow(row))]
    ensureDraftRows()
    selectedKeys.value = result.rows.map((row) => row.key)
    activeCell.value = { rowKey: result.rows[0].key, column: 'capacity' }
    generationDrawerVisible.value = false
    lastEditToken.value = ''
    const conflictText = result.skippedCount ? `，跳过 ${result.skippedCount} 个已有工厂月份` : ''
    ElMessage.success(`已生成 ${result.rows.length} 行${conflictText}；请批量填写 OC 后保存。`)
  } catch (error) {
    ElMessage.error(readErrorMessage(error, '检查已有 Factory OC 失败，当前草稿未改变。'))
  } finally {
    generating.value = false
  }
}

async function exportData(): Promise<void> {
  exporting.value = true
  const params = new URLSearchParams()
  filters.factoryCodes.forEach((value) => params.append('factory_code', value))
  filters.factoryNames.forEach((value) => params.append('factory_name', value))
  filters.months.forEach((value) => params.append('month', value))
  if (filters.search.trim()) params.set('search', filters.search.trim())
  try {
    const query = params.toString()
    await downloadOcWorkbook(`/api/oc-master-data/factory-capacities/export${query ? `?${query}` : ''}`, 'factory-oc.xlsx')
  } catch (error) {
    ElMessage.error(readErrorMessage(error, 'Factory OC 导出失败。'))
  } finally {
    exporting.value = false
  }
}

function handleMoreCommand(command: string): void {
  if (command === 'refresh') void applyFilters()
  if (command === 'insert') insertRow()
  if (command === 'template') downloadTemplate()
  if (command === 'factory') openFactoryDrawer()
  if (command === 'clear') void resetFilters()
}

function openFactoryDrawer(): void {
  factoryDrawerVisible.value = true
}

async function saveFactories(payloads: FactoryDirectoryRecord[]): Promise<void> {
  factorySaving.value = true
  try {
    const result = await saveFactoryDirectoryBatch(payloads)
    filterOptions.factories = mergeFactories(filterOptions.factories, result.items)
    factoryDrawerVisible.value = false
    ElMessage.success(`已保存 ${result.saved_count} 条工厂映射。`)
  } catch (error) {
    ElMessage.error(readErrorMessage(error, '工厂目录保存失败。'))
  } finally {
    factorySaving.value = false
  }
}

async function removeFactory(factory: FactoryDirectoryRecord): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `确定删除 ${factory.factory_code} · ${factory.factory_name}？已被业务数据引用的工厂不会被删除。`,
      '删除工厂',
      {
        type: 'warning',
        confirmButtonText: '删除',
        cancelButtonText: '取消',
      },
    )
  } catch (_error) {
    return
  }
  factoryDeletingCode.value = factory.factory_code
  try {
    await deleteFactoryDirectory(factory.factory_code)
    filterOptions.factories = filterOptions.factories.filter(
      (entry) => entry.factory_code !== factory.factory_code,
    )
    filters.factoryCodes = filters.factoryCodes.filter((value) => value !== factory.factory_code)
    filters.factoryNames = filters.factoryNames.filter((value) => value !== factory.factory_name)
    ElMessage.success(`${factory.factory_code} · ${factory.factory_name} 已删除。`)
  } catch (error) {
    ElMessage.error(readErrorMessage(error, '工厂删除失败。'))
  } finally {
    factoryDeletingCode.value = ''
  }
}

onMounted(async () => {
  await Promise.all([loadRecords(), loadFilterOptions()])
})
</script>
