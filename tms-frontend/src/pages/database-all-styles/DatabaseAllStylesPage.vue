<template>
  <OcWorkbookShell
    title="All Styles"
    :subtitle="`${isSummaryView ? '按可见列汇总' : '款式主数据'} · ${total.toLocaleString()} 条记录`"
    :range-label="selectedRangeLabel"
    :search="filters.search"
    :error-message="errorMessage"
    :style="appearanceStyle"
    @update:search="filters.search = $event"
    @search="applyFilters"
  >
    <template #toolbar="{ isPageFullscreen, togglePageFullscreen }">
      <div class="workbook-toolbar" aria-label="All Styles 操作栏">
        <ElSelect v-model="activeDataView" class="workbook-data-view" size="small" @change="applyDataView">
          <ElOption label="Forecast View" value="forecast" />
          <ElOption label="Style Identity" value="identity" />
        </ElSelect>
        <span v-if="isSummaryView" class="summary-mode-indicator">汇总视图</span>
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
        <ElButton text size="small" :icon="DocumentCopy" :disabled="isSummaryView" @click="pasteFromClipboard">粘贴</ElButton>
        <ElButton text size="small" :icon="Delete" :disabled="isSummaryView || !selectedKeys.length" @click="deleteSelectedRows">删除行</ElButton>
        <ElButton text size="small" :icon="EditPen" :disabled="isSummaryView" @click="openBatchEdit">批量修改</ElButton>
        <span class="toolbar-divider" />
        <ElButton text size="small" :icon="Upload" :loading="importing" @click="selectImportFile">导入</ElButton>
        <ElButton text size="small" :icon="Download" :loading="exporting" @click="exportData">导出</ElButton>
        <OcWorkbookAppearancePopover :model-value="appearance" @update:model-value="updateAppearance" />
        <ElPopover placement="bottom-end" trigger="click" :width="210">
          <div class="column-picker">
            <strong>显示列</strong>
            <ElCheckboxGroup v-model="visibleColumns" @change="handleVisibleColumnsChange">
              <ElCheckbox v-for="column in columnDefinitions" :key="column.key" :value="column.key">
                {{ column.label }}
              </ElCheckbox>
            </ElCheckboxGroup>
            <p v-if="isSummaryView" class="column-picker__hint">
              当前数量按可见列合计；同时隐藏 Factory Code 与 Factory 时跨工厂汇总。
            </p>
          </div>
          <template #reference>
            <ElButton text size="small" :icon="Operation">显示列</ElButton>
          </template>
        </ElPopover>
        <ElDropdown trigger="click" @command="handleMoreCommand">
          <ElButton text size="small" :icon="MoreFilled">更多</ElButton>
          <template #dropdown>
            <ElDropdownMenu>
              <ElDropdownItem command="refresh" :icon="Refresh">刷新数据</ElDropdownItem>
              <ElDropdownItem command="insert" :icon="Plus" :disabled="isSummaryView">插入空白行</ElDropdownItem>
              <ElDropdownItem command="template" :icon="Document">下载模板</ElDropdownItem>
              <ElDropdownItem command="factory" :icon="OfficeBuilding">管理工厂</ElDropdownItem>
              <ElDropdownItem command="clear" :icon="Close">清除筛选</ElDropdownItem>
            </ElDropdownMenu>
          </template>
        </ElDropdown>
        <span class="toolbar-divider" />
        <ElButton
          class="fullscreen-toggle"
          text
          size="small"
          :icon="FullScreen"
          @click="togglePageFullscreen"
        >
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
      <form class="workbook-filters" @submit.prevent="applyFilters">
      <ElSelect v-model="filters.seasons" multiple filterable collapse-tags placeholder="Season" @change="applyFilters">
        <ElOption v-for="value in filterOptions.seasons" :key="value" :label="value" :value="value" />
      </ElSelect>
      <ElSelect v-model="filters.packs" multiple filterable collapse-tags placeholder="Pack" @change="applyFilters">
        <ElOption v-for="value in filterOptions.packs" :key="value" :label="value" :value="value" />
      </ElSelect>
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
      <ElSelect v-model="filters.merches" multiple filterable collapse-tags placeholder="Merch" @change="applyFilters">
        <ElOption v-for="value in filterOptions.merches" :key="value" :label="value" :value="value" />
      </ElSelect>
      <ElSelect v-model="filters.months" multiple filterable collapse-tags placeholder="FC Month" @change="applyFilters">
        <ElOption v-for="value in filterOptions.months" :key="value" :label="value" :value="value" />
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
      aria-label="All Styles 可编辑数据表"
      @copy="handleCopyEvent"
      @paste="handlePasteEvent"
      @keydown.delete.prevent="deleteSelectedRows"
    >
      <div class="spreadsheet-scroll">
        <table class="spreadsheet-table">
          <colgroup>
            <col class="selection-column" />
            <col class="row-number-column" />
            <col v-if="isColumnVisible('pack')" class="column-pack" />
            <col v-if="isColumnVisible('season')" class="column-season" />
            <col v-if="isColumnVisible('working_number')" class="column-working" />
            <col v-if="isColumnVisible('factory_code')" class="column-factory-code" />
            <col v-if="isColumnVisible('factory_name')" class="column-factory" />
            <col v-if="isColumnVisible('merch')" class="column-merch" />
            <col v-if="isColumnVisible('fc_month')" class="column-month" />
            <col v-if="isColumnVisible('fc_quantity')" class="column-quantity" />
          </colgroup>
          <thead>
            <tr class="spreadsheet-letters" aria-hidden="true">
              <th class="sheet-corner" colspan="2" />
              <th v-for="(column, index) in visibleColumnDefinitions" :key="column.key">
                {{ columnLetter(index) }}
              </th>
            </tr>
            <tr class="spreadsheet-headers">
              <th class="sheet-select-all">
                <input type="checkbox" :checked="allRowsSelected" aria-label="选择全部行" @change="toggleAllRows" />
              </th>
              <th class="row-number-heading">#</th>
              <th v-if="isColumnVisible('pack')"><button type="button" @click="toggleSort('pack')">Pack <span>{{ sortMark('pack') }}</span></button></th>
              <th v-if="isColumnVisible('season')"><button type="button" @click="toggleSort('season')">Season <span>{{ sortMark('season') }}</span></button></th>
              <th v-if="isColumnVisible('working_number')"><button type="button" @click="toggleSort('workingNumber')">Working Number <span>{{ sortMark('workingNumber') }}</span></button></th>
              <th v-if="isColumnVisible('factory_code')"><button type="button" @click="toggleSort('factoryCode')">Factory Code <span>{{ sortMark('factoryCode') }}</span></button></th>
              <th v-if="isColumnVisible('factory_name')"><button type="button" @click="toggleSort('factoryName')">Factory <span>{{ sortMark('factoryName') }}</span></button></th>
              <th v-if="isColumnVisible('merch')"><button type="button" @click="toggleSort('merch')">Merch <span>{{ sortMark('merch') }}</span></button></th>
              <th v-if="isColumnVisible('fc_month')"><button type="button" @click="toggleSort('fcMonth')">FC Month <small>可选</small> <span>{{ sortMark('fcMonth') }}</span></button></th>
              <th v-if="isColumnVisible('fc_quantity')" class="quantity-heading"><button type="button" @click="toggleSort('fcQuantity')">FC Qty (pcs) <small>可选</small> <span>{{ sortMark('fcQuantity') }}</span></button></th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="(row, rowIndex) in displayRows"
              :key="row.key"
              :class="{
                'is-selected': isSelected(row.key),
                'is-dirty': row.dirty,
                'is-summary-row': row.readonly,
                'has-errors': attemptedSave && !isBlankRow(row) && validateEditableRow(row, filterOptions.factories).length,
              }"
              :title="row.readonly ? `由 ${row.sourceCount} 条明细汇总` : undefined"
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
              <td v-if="isColumnVisible('pack')" :class="cellClass(row, 'pack')" @mousedown="startCellSelection(row, 'pack', $event)" @mouseenter="extendCellSelection(row, 'pack')">
                <span v-if="row.readonly" class="summary-cell-value">{{ row.pack || '—' }}</span>
                <input v-else v-model="row.pack" maxlength="64" @focus="beginCellEdit(row, 'pack')" @input="markDirty(row)" />
              </td>
              <td v-if="isColumnVisible('season')" :class="cellClass(row, 'season')" @mousedown="startCellSelection(row, 'season', $event)" @mouseenter="extendCellSelection(row, 'season')">
                <span v-if="row.readonly" class="summary-cell-value">{{ row.season || '—' }}</span>
                <input v-else v-model="row.season" maxlength="96" @focus="beginCellEdit(row, 'season')" @input="markDirty(row)" />
              </td>
              <td v-if="isColumnVisible('working_number')" :class="cellClass(row, 'workingNumber')" @mousedown="startCellSelection(row, 'workingNumber', $event)" @mouseenter="extendCellSelection(row, 'workingNumber')">
                <span v-if="row.readonly" class="summary-cell-value">{{ row.workingNumber || '—' }}</span>
                <input v-else v-model="row.workingNumber" maxlength="128" @focus="beginCellEdit(row, 'workingNumber')" @input="markDirty(row)" />
              </td>
              <td v-if="isColumnVisible('factory_code')" :class="cellClass(row, 'factoryCode')" @mousedown="startCellSelection(row, 'factoryCode', $event)" @mouseenter="extendCellSelection(row, 'factoryCode')">
                <span v-if="row.readonly" class="summary-cell-value">{{ row.factoryCode || '—' }}</span>
                <ElSelect
                  v-else
                  v-model="row.factoryCode"
                  filterable
                  placeholder="选择工厂"
                  @focus="beginCellEdit(row, 'factoryCode')"
                  @change="handleFactoryChange(row)"
                >
                  <ElOption
                    v-for="factory in filterOptions.factories"
                    :key="factory.factory_code"
                    :label="factory.factory_code"
                    :value="factory.factory_code"
                    :disabled="factory.is_active === false"
                  >
                    <span class="factory-option-code">{{ factory.factory_code }}</span>
                    <small class="factory-option-name">{{ factory.factory_name }}</small>
                  </ElOption>
                  <template #footer>
                    <button class="factory-option-action" type="button" @click.stop="openFactoryDrawer">
                      <Plus class="factory-option-icon" /> 管理工厂
                    </button>
                  </template>
                </ElSelect>
              </td>
              <td v-if="isColumnVisible('factory_name')" :class="['factory-linked-cell', cellClass(row, 'factoryName')]" @mousedown="startCellSelection(row, 'factoryName', $event)" @mouseenter="extendCellSelection(row, 'factoryName')">
                <Link v-if="!row.readonly" class="factory-link-icon" />
                <span :class="{ 'summary-cell-value': row.readonly }">{{ row.factoryName || (row.readonly ? '—' : '自动填充') }}</span>
              </td>
              <td v-if="isColumnVisible('merch')" :class="cellClass(row, 'merch')" @mousedown="startCellSelection(row, 'merch', $event)" @mouseenter="extendCellSelection(row, 'merch')">
                <span v-if="row.readonly" class="summary-cell-value">{{ row.merch || '—' }}</span>
                <input v-else v-model="row.merch" maxlength="128" @focus="beginCellEdit(row, 'merch')" @input="markDirty(row)" />
              </td>
              <td v-if="isColumnVisible('fc_month')" :class="cellClass(row, 'fcMonth')" @mousedown="startCellSelection(row, 'fcMonth', $event)" @mouseenter="extendCellSelection(row, 'fcMonth')">
                <span v-if="row.readonly" class="summary-cell-value">{{ row.fcMonth || '—' }}</span>
                <ElDatePicker
                  v-else
                  v-model="row.fcMonth"
                  type="month"
                  value-format="YYYY-MM"
                  placeholder="留空"
                  clearable
                  @focus="beginCellEdit(row, 'fcMonth')"
                  @change="markDirty(row)"
                />
              </td>
              <td v-if="isColumnVisible('fc_quantity')" :class="['quantity-cell', cellClass(row, 'fcQuantity')]" @mousedown="startCellSelection(row, 'fcQuantity', $event)" @mouseenter="extendCellSelection(row, 'fcQuantity')">
                <span v-if="row.readonly" class="summary-cell-value summary-cell-value--quantity">
                  {{ row.fcQuantity === null ? '—' : formatPcsInput(String(row.fcQuantity)) }}
                </span>
                <ElInputNumber
                  v-else
                  v-model="row.fcQuantity"
                  :min="0"
                  :precision="2"
                  :controls="false"
                  :formatter="formatPcsInput"
                  :parser="parsePcsInput"
                  placeholder="留空"
                  @focus="beginCellEdit(row, 'fcQuantity')"
                  @change="markDirty(row)"
                />
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <OcWorkbookTabs
        active="all-styles"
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

    <ElDrawer v-model="batchDrawerVisible" title="批量修改" size="360px" append-to-body>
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
        <ElCheckbox v-model="batchForm.changeMerch">修改 Merch</ElCheckbox>
        <ElInput v-model="batchForm.merch" :disabled="!batchForm.changeMerch" placeholder="输入 Merch" />
      </div>
      <div class="batch-field">
        <ElCheckbox v-model="batchForm.changeMonth">修改 FC Month（可选）</ElCheckbox>
        <ElDatePicker v-model="batchForm.fcMonth" :disabled="!batchForm.changeMonth" type="month" value-format="YYYY-MM" placeholder="留空或选择月份" clearable />
      </div>
      <div class="batch-field">
        <ElCheckbox v-model="batchForm.changeQuantity">修改 FC Qty (pcs)（可选）</ElCheckbox>
        <ElRadioGroup v-model="batchForm.quantityMode" size="small" :disabled="!batchForm.changeQuantity">
          <ElRadioButton value="set">设置</ElRadioButton>
          <ElRadioButton value="increase">增加</ElRadioButton>
          <ElRadioButton value="decrease">减少</ElRadioButton>
        </ElRadioGroup>
        <ElInputNumber v-model="batchForm.fcQuantity" :disabled="!batchForm.changeQuantity" :min="0" :precision="2" :controls="false" :formatter="formatPcsInput" :parser="parsePcsInput" placeholder="留空" />
      </div>
      <button class="drawer-link" type="button" @click="openFactoryDrawer"><Plus /> 管理工厂</button>
      <template #footer>
        <div class="drawer-footer">
          <ElButton @click="batchDrawerVisible = false">取消</ElButton>
          <ElButton type="primary" @click="applyBatchEdit">应用到 {{ selectedKeys.length }} 行</ElButton>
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
import type { AllStylePayload, AllStyleRecord, OcDraftRow, OcFactoryRecord } from '../../features/oc/ocTypes'

export type AllStyleEditableKey = keyof AllStylePayload
export type AllStyleDraftRow = OcDraftRow<AllStylePayload>
export type AllStyleFieldErrors = Partial<Record<AllStyleEditableKey, string>>
export type AllStyleBatchErrors = Record<string, AllStyleFieldErrors>
export type AllStylesRevisionAction = 'none' | 'reload' | 'banner'

interface ClipboardAllStyleRow extends Record<string, unknown> {
  pack: string
  season: string
  working_number: string
  factory_code: string
  factory_name: string
  merch: string
  fc_month: string
  fc_quantity: string
}

const defaultEditableColumns: readonly AllStyleEditableKey[] = [
  'pack',
  'season',
  'working_number',
  'factory_code',
  'merch',
  'fc_month',
  'fc_quantity',
]
const templateColumns: readonly AllStyleEditableKey[] = [
  'pack',
  'season',
  'working_number',
  'factory_code',
  'factory_name',
  'merch',
  'fc_month',
  'fc_quantity',
]
let draftSequence = 0

function nextDraftKey(): string {
  draftSequence += 1
  return `new-${Date.now()}-${draftSequence}`
}

function recordPayload(record: AllStyleRecord): AllStylePayload {
  const parsedQuantity = parseBatchQuantity(record.fc_quantity)
  const draftQuantity = record.fc_quantity === null || record.fc_quantity === undefined || record.fc_quantity === ''
    ? null
    : parsedQuantity ?? record.fc_quantity
  return {
    pack: record.pack,
    season: record.season,
    working_number: record.working_number,
    factory_code: record.factory_code,
    factory_name: record.factory_name,
    merch: record.merch,
    fc_month: record.fc_month || null,
    fc_quantity: draftQuantity,
  }
}

export function createEmptyAllStyleDraftRow(): AllStyleDraftRow {
  return {
    key: nextDraftKey(),
    values: {
      pack: '',
      season: '',
      working_number: '',
      factory_code: '',
      factory_name: '',
      merch: '',
      fc_month: null,
      fc_quantity: null,
    },
    deleted: false,
  }
}

export function createAllStyleDraftRows(records: readonly AllStyleRecord[]): AllStyleDraftRow[] {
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

function clipboardRow(values: AllStylePayload): ClipboardAllStyleRow {
  return {
    pack: values.pack,
    season: values.season,
    working_number: values.working_number,
    factory_code: values.factory_code,
    factory_name: values.factory_name,
    merch: values.merch,
    fc_month: values.fc_month || '',
    fc_quantity: values.fc_quantity === null || values.fc_quantity === undefined ? '' : String(values.fc_quantity),
  }
}

function clipboardPayload(values: ClipboardAllStyleRow, factories: readonly OcFactoryRecord[]): AllStylePayload {
  const requestedFactoryCode = values.factory_code.trim().toUpperCase()
  const factory = factories.find(
    (option) => option.is_active && option.factory_code.toUpperCase() === requestedFactoryCode,
  )
  const quantityText = values.fc_quantity.trim()
  const parsedQuantity = quantityText === '' ? null : Number(quantityText)
  return {
    pack: values.pack,
    season: values.season,
    working_number: values.working_number,
    factory_code: factory?.factory_code || requestedFactoryCode,
    factory_name: factory?.factory_name || values.factory_name,
    merch: values.merch,
    fc_month: values.fc_month.trim() || null,
    fc_quantity: quantityText === '' ? null : Number.isFinite(parsedQuantity) ? parsedQuantity : quantityText,
  }
}

export function applyAllStylesPaste(
  rows: readonly AllStyleDraftRow[],
  text: string,
  startRow: number,
  startColumn: AllStyleEditableKey,
  factories: readonly OcFactoryRecord[],
  columns: readonly AllStyleEditableKey[] = defaultEditableColumns,
): AllStyleDraftRow[] {
  const editableColumns = columns.filter((column) => defaultEditableColumns.includes(column))
  const clipboardMatrix = parseClipboardMatrix(text)
  const templateStartIndex = templateColumns.indexOf(startColumn)
  const templateSuffix = templateStartIndex >= 0 ? templateColumns.slice(templateStartIndex) : []
  const isCompleteTemplatePaste = templateSuffix.includes('factory_name')
    && clipboardMatrix.length > 0
    && clipboardMatrix.every((row) => row.length === templateSuffix.length)
  const pasteColumns = isCompleteTemplatePaste ? defaultEditableColumns : editableColumns
  const columnIndex = pasteColumns.indexOf(startColumn)
  if (columnIndex < 0) return rows.map((row) => ({ ...row, values: { ...row.values } }))
  const normalizedMatrix = isCompleteTemplatePaste
    ? clipboardMatrix.map((row) => row.filter((_, index) => templateSuffix[index] !== 'factory_name'))
    : clipboardMatrix

  const clipboardRows = rows.map((row) => clipboardRow(row.values))
  const pastedRows = applyClipboardMatrix(
    clipboardRows,
    normalizedMatrix,
    startRow,
    columnIndex,
    pasteColumns,
    () => clipboardRow(createEmptyAllStyleDraftRow().values),
  )

  return pastedRows.map((values, index) => {
    const existing = rows[index]
    return existing
      ? { ...existing, values: clipboardPayload(values, factories) }
      : { ...createEmptyAllStyleDraftRow(), values: clipboardPayload(values, factories) }
  })
}

function canUseFactory(row: AllStyleDraftRow, factory: OcFactoryRecord): boolean {
  if (factory.is_active) return true
  return row.id !== undefined
    && row.original?.factory_code.toUpperCase() === factory.factory_code.toUpperCase()
    && row.values.factory_code.toUpperCase() === factory.factory_code.toUpperCase()
}

export function validateAllStyleDraftRows(
  rows: readonly AllStyleDraftRow[],
  factories: readonly OcFactoryRecord[] = [],
): AllStyleBatchErrors {
  const errors: AllStyleBatchErrors = {}
  const requiredFields: readonly AllStyleEditableKey[] = [
    'pack',
    'season',
    'working_number',
    'factory_code',
    'factory_name',
    'merch',
  ]

  rows.forEach((row) => {
    if (row.deleted) return
    const rowErrors: AllStyleFieldErrors = {}
    requiredFields.forEach((field) => {
      if (!String(row.values[field] ?? '').trim()) rowErrors[field] = `${field} 不能为空。`
    })

    const factoryCode = row.values.factory_code.trim().toUpperCase()
    const factory = factories.find((option) => option.factory_code.toUpperCase() === factoryCode)
    if (factoryCode && (!factory || !canUseFactory(row, factory))) {
      rowErrors.factory_code = 'Factory Code 不存在或已停用。'
    }

    const hasMonth = Boolean(row.values.fc_month?.trim())
    const quantity = parseBatchQuantity(row.values.fc_quantity)
    const hasQuantity = row.values.fc_quantity !== null && row.values.fc_quantity !== undefined && row.values.fc_quantity !== ''
    if (hasMonth && !hasQuantity) {
      rowErrors.fc_quantity = 'FC Quantity 必须与 FC Month 同时填写或同时为空。'
    } else if (!hasMonth && hasQuantity) {
      rowErrors.fc_month = 'FC Month 必须与 FC Quantity 同时填写或同时为空。'
    }
    if (hasMonth && !/^\d{4}-(0[1-9]|1[0-2])$/.test(row.values.fc_month || '')) {
      rowErrors.fc_month = 'FC Month 格式必须为 YYYY-MM。'
    }
    if (hasQuantity && (quantity === null || quantity < 0)) {
      rowErrors.fc_quantity = 'FC Quantity 必须是大于或等于 0 的数字。'
    }
    if (row.id !== undefined && !row.expectedUpdatedAt) {
      rowErrors.working_number = '缺少更新版本信息，请重新加载后再编辑。'
    }
    if (Object.keys(rowErrors).length > 0) errors[row.key] = rowErrors
  })
  return errors
}

function rowChanged(row: AllStyleDraftRow): boolean {
  if (row.deleted || row.id === undefined || row.original === undefined) return true
  return JSON.stringify(row.values) !== JSON.stringify(row.original)
}

export function adjustAllStyleDraftQuantities(
  rows: readonly AllStyleDraftRow[],
  selectedRowKeys: ReadonlySet<string>,
  direction: 1 | -1,
  amount: number,
): AllStyleDraftRow[] {
  if (!Number.isFinite(amount) || amount < 0) {
    return rows.map((row) => ({ ...row, values: { ...row.values } }))
  }
  return rows.map((row) => {
    if (!selectedRowKeys.has(row.key)) return row
    const current = row.values.fc_quantity
    if (typeof current !== 'number' || !Number.isFinite(current)) return row
    return {
      ...row,
      values: { ...row.values, fc_quantity: Math.max(0, current + direction * amount) },
    }
  })
}

export function markAllStyleConflicts(
  rows: readonly AllStyleDraftRow[],
  submittedRowKeys: ReadonlySet<string>,
): {
  rows: AllStyleDraftRow[]
  conflictRowKeys: Set<string>
  deletedConflictCount: number
} {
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

export function resolveAllStylesRevisionAction(
  currentRevision: number | null,
  serverRevision: number,
  dirty: boolean,
): AllStylesRevisionAction {
  if (currentRevision === null || currentRevision === serverRevision) return 'none'
  return dirty ? 'banner' : 'reload'
}
</script>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import {
  ArrowLeft,
  ArrowRight,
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
  Operation,
  Plus,
  Refresh,
  Search,
  Upload,
} from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'

import {
  deleteFactoryDirectory,
  downloadOcWorkbook,
  getAllStyleFilterOptions,
  importOcWorkbook,
  listAllStyles,
  listAllStylesSummary,
  listOcFactories,
  saveFactoryDirectoryBatch,
  saveAllStylesBatch,
} from '../../features/oc/ocApi'
import type {
  AllStyleFilterOptions,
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
  useSpreadsheetRangeSelection,
} from '../../features/oc/components/useSpreadsheetRangeSelection'
import { useWorkbookAppearance, type WorkbookAppearance } from '../../features/oc/components/workbookAppearance'
import { ensureSpreadsheetDraftRows } from '../../features/oc/components/spreadsheetDraftRows'
import {
  applyAllStyleQuantityBatch,
  buildAllStylesBatchRequest,
  createEmptyAllStyleRow,
  parseClipboardRows,
  serializeRowsForClipboard,
  toEditableAllStyleRow,
  toEditableAllStyleSummaryRow,
  validateEditableRow,
  type DeletedRowVersion,
  type EditableAllStyleRow,
  type QuantityBatchMode,
} from './allStylesWorkspace'
import '../../features/oc/oc-page.scss'
import './database-all-styles.scss'

type ColumnKey = 'pack' | 'season' | 'working_number' | 'factory_code' | 'factory_name' | 'merch' | 'fc_month' | 'fc_quantity'
type SortKey = 'pack' | 'season' | 'workingNumber' | 'factoryCode' | 'factoryName' | 'merch' | 'fcMonth' | 'fcQuantity'

interface WorkspaceSnapshot {
  rows: EditableAllStyleRow[]
  deletedRows: DeletedRowVersion[]
  selectedKeys: string[]
}

const defaultFactories: FactoryDirectoryRecord[] = [
  { factory_code: '1L8006', factory_name: 'DDSLT', is_active: true },
  { factory_code: '1L8012', factory_name: 'VENT', is_active: true },
  { factory_code: '3LP001', factory_name: 'XO', is_active: true },
]

const columnDefinitions: Array<{ key: ColumnKey; label: string }> = [
  { key: 'pack', label: 'Pack' },
  { key: 'season', label: 'Season' },
  { key: 'working_number', label: 'Working Number' },
  { key: 'factory_code', label: 'Factory Code' },
  { key: 'factory_name', label: 'Factory' },
  { key: 'merch', label: 'Merch' },
  { key: 'fc_month', label: 'FC Month（可选）' },
  { key: 'fc_quantity', label: 'FC Qty (pcs)（可选）' },
]

const rows = ref<EditableAllStyleRow[]>([])
const loading = ref(false)
const importing = ref(false)
const exporting = ref(false)
const saving = ref(false)
const factorySaving = ref(false)
const errorMessage = ref('')
const page = ref(1)
const pageSize = ref(50)
const loadedPage = ref(1)
const loadedPageSize = ref(50)
const total = ref(0)
const selectedKeys = ref<string[]>([])
const deletedRows = ref<DeletedRowVersion[]>([])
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
const visibleColumns = ref<ColumnKey[]>(columnDefinitions.map((column) => column.key))
const loadedVisibleColumns = ref<ColumnKey[]>([...visibleColumns.value])
const activeDataView = ref<'forecast' | 'identity'>('forecast')
const batchDrawerVisible = ref(false)
const factoryDrawerVisible = ref(false)
const factoryDeletingCode = ref('')
const sortState = reactive<{ key: SortKey | ''; direction: 'asc' | 'desc' }>({ key: '', direction: 'asc' })
const filters = reactive({
  search: '',
  packs: [] as string[],
  seasons: [] as string[],
  factoryCodes: [] as string[],
  factoryNames: [] as string[],
  merches: [] as string[],
  months: [] as string[],
})
const appliedFilters = ref(cloneFilterState(filters))
const filterOptions = reactive<AllStyleFilterOptions>({
  packs: [],
  seasons: [],
  factories: [...defaultFactories],
  merches: [],
  months: [],
})
const batchForm = reactive({
  changeFactory: false,
  factoryCode: '',
  changeMerch: false,
  merch: '',
  changeMonth: false,
  fcMonth: '',
  changeQuantity: false,
  quantityMode: 'set' as QuantityBatchMode,
  fcQuantity: null as number | null,
})
const { appearance, appearanceStyle } = useWorkbookAppearance('tos:oc:all-styles:appearance')

const visibleColumnDefinitions = computed(() => columnDefinitions.filter((column) => visibleColumns.value.includes(column.key)))
const isSummaryView = computed(() => visibleColumns.value.length !== columnDefinitions.length)
const activeFilterCount = computed(() =>
  filters.packs.length
  + filters.seasons.length
  + filters.factoryCodes.length
  + filters.factoryNames.length
  + filters.merches.length
  + filters.months.length
  + (filters.search.trim() ? 1 : 0),
)
const unsavedCount = computed(() => rows.value.filter((row) => row.dirty && !isBlankRow(row)).length + deletedRows.value.length)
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
const visibleSortColumns = computed<SortKey[]>(() => visibleColumnDefinitions.value.map((column) => ({
  pack: 'pack',
  season: 'season',
  working_number: 'workingNumber',
  factory_code: 'factoryCode',
  factory_name: 'factoryName',
  merch: 'merch',
  fc_month: 'fcMonth',
  fc_quantity: 'fcQuantity',
}[column.key] as SortKey)))
const cellRange = useSpreadsheetRangeSelection(displayRows, visibleSortColumns)
const selectedRangeLabel = computed(() => {
  if (cellRange.rangeLabel.value) return cellRange.rangeLabel.value
  if (!selectedKeys.value.length) {
    if (!activeCell.value) return 'A1'
    const rowIndex = displayRows.value.findIndex((row) => row.key === activeCell.value?.rowKey)
    const columnIndex = columnIndexForSortKey(activeCell.value.column)
    return `${columnLetter(columnIndex)}${Math.max(0, rowIndex) + 1}`
  }
  const positions = selectedKeys.value
    .map((key) => displayRows.value.findIndex((row) => row.key === key))
    .filter((index) => index >= 0)
    .sort((a, b) => a - b)
  if (!positions.length) return 'A1'
  const start = positions[0] + 1
  const end = positions[positions.length - 1] + 1
  const finalLetter = columnLetter(Math.max(0, visibleColumnDefinitions.value.length - 1))
  return start === end ? `A${start}:${finalLetter}${end}` : `A${start}:${finalLetter}${end}`
})

function cloneRows(value: EditableAllStyleRow[]): EditableAllStyleRow[] {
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

function isColumnVisible(column: ColumnKey): boolean {
  return visibleColumns.value.includes(column)
}

function applyDataView(value: string): void {
  visibleColumns.value = value === 'identity'
    ? ['pack', 'season', 'working_number', 'factory_code', 'factory_name', 'merch']
    : columnDefinitions.map((column) => column.key)
  cellRange.clearSelection()
  activeCell.value = null
  void refreshColumnLayout()
}

function handleVisibleColumnsChange(): void {
  cellRange.clearSelection()
  activeCell.value = null
  void refreshColumnLayout()
}

async function refreshColumnLayout(): Promise<void> {
  if (!(await confirmDiscardChanges())) {
    visibleColumns.value = [...loadedVisibleColumns.value]
    return
  }
  page.value = 1
  await loadRecords()
}

function updateAppearance(value: WorkbookAppearance): void {
  Object.assign(appearance, value)
}

function columnLetter(index: number): string {
  return String.fromCharCode(65 + Math.max(0, index))
}

function columnIndexForSortKey(key: SortKey): number {
  const map: Record<SortKey, ColumnKey> = {
    pack: 'pack',
    season: 'season',
    workingNumber: 'working_number',
    factoryCode: 'factory_code',
    factoryName: 'factory_name',
    merch: 'merch',
    fcMonth: 'fc_month',
    fcQuantity: 'fc_quantity',
  }
  return Math.max(0, visibleColumnDefinitions.value.findIndex((column) => column.key === map[key]))
}

function sortMark(key: SortKey): string {
  if (sortState.key !== key) return '↕'
  return sortState.direction === 'asc' ? '↑' : '↓'
}

function toggleSort(key: SortKey): void {
  if (sortState.key === key) {
    sortState.direction = sortState.direction === 'asc' ? 'desc' : 'asc'
  } else {
    sortState.key = key
    sortState.direction = 'asc'
  }
}

function isSelected(key: string): boolean {
  return selectedKeys.value.includes(key)
}

function toggleRow(key: string): void {
  cellRange.clearSelection()
  selectedKeys.value = isSelected(key)
    ? selectedKeys.value.filter((entry) => entry !== key)
    : [...selectedKeys.value, key]
}

function selectOnlyRow(key: string): void {
  cellRange.clearSelection()
  selectedKeys.value = [key]
}

function toggleAllRows(): void {
  cellRange.clearSelection()
  selectedKeys.value = allRowsSelected.value ? [] : rows.value.map((row) => row.key)
}

function beginCellEdit(row: EditableAllStyleRow, column: SortKey): void {
  if (row.readonly) return
  activeCell.value = { rowKey: row.key, column }
  if (!cellRange.isSelected(row.key, column)) cellRange.selectSingle(row.key, column)
  const token = `${row.key}:${column}`
  if (lastEditToken.value !== token) {
    pushHistory()
    lastEditToken.value = token
  }
}

function markDirty(row: EditableAllStyleRow): void {
  if (row.readonly) return
  row.dirty = true
  ensureDraftRows()
}

function handleFactoryChange(row: EditableAllStyleRow): void {
  if (row.readonly) return
  const match = filterOptions.factories.find((factory) => factory.factory_code === row.factoryCode)
  row.factoryName = match?.factory_name || ''
  markDirty(row)
}

function cellClass(row: EditableAllStyleRow, column: SortKey): Record<string, boolean> {
  return {
    'spreadsheet-cell': true,
    'is-range-selected': cellRange.isSelected(row.key, column),
    'is-active': activeCell.value?.rowKey === row.key && activeCell.value.column === column,
    'is-invalid': attemptedSave.value && !isBlankRow(row) && fieldIsInvalid(row, column),
  }
}

function startCellSelection(row: EditableAllStyleRow, column: SortKey, event: MouseEvent): void {
  selectedKeys.value = []
  activeCell.value = { rowKey: row.key, column }
  cellRange.startSelection(row.key, column, event)
}

function extendCellSelection(row: EditableAllStyleRow, column: SortKey): void {
  cellRange.extendSelection(row.key, column)
}

function fieldIsInvalid(row: EditableAllStyleRow, column: SortKey): boolean {
  const errors = validateEditableRow(row, filterOptions.factories)
  if (column === 'pack') return errors.includes('Pack')
  if (column === 'season') return errors.includes('Season')
  if (column === 'workingNumber') return errors.includes('Working Number') || errors.includes('更新版本')
  if (column === 'factoryCode') return errors.includes('Factory Code')
  if (column === 'factoryName') return errors.includes('Factory')
  if (column === 'merch') return errors.includes('Merch')
  if (column === 'fcMonth') return errors.includes('FC Month')
  if (column === 'fcQuantity') return errors.includes('FC Qty (pcs)')
  return false
}

function isBlankRow(row: EditableAllStyleRow): boolean {
  return !row.pack.trim()
    && !row.season.trim()
    && !row.workingNumber.trim()
    && !row.factoryCode.trim()
    && !row.merch.trim()
    && !row.fcMonth.trim()
    && row.fcQuantity === null
}

function ensureDraftRows(): void {
  ensureSpreadsheetDraftRows(
    rows.value,
    pageSize.value,
    createEmptyAllStyleRow,
    isBlankRow,
  )
}

async function loadRecords(): Promise<void> {
  const requestSequence = ++loadRequestSequence
  const requestedVisibleColumns = [...visibleColumns.value]
  const summaryRequested = requestedVisibleColumns.length !== columnDefinitions.length
  const requestedGroupBy = requestedVisibleColumns.filter((column) => column !== 'fc_quantity')
  loading.value = true
  errorMessage.value = ''
  try {
    const query = {
      page: page.value,
      pageSize: pageSize.value,
      packs: filters.packs,
      seasons: filters.seasons,
      factoryCodes: filters.factoryCodes,
      factoryNames: filters.factoryNames,
      merches: filters.merches,
      months: filters.months,
      search: filters.search,
    }
    const response = summaryRequested
      ? await listAllStylesSummary({ ...query, groupBy: requestedGroupBy })
      : await listAllStyles(query)
    if (requestSequence !== loadRequestSequence) return
    rows.value = summaryRequested
      ? response.items.map((record, index) => toEditableAllStyleSummaryRow(
          record as Parameters<typeof toEditableAllStyleSummaryRow>[0],
          (page.value - 1) * pageSize.value + index,
        ))
      : response.items.map((record) => toEditableAllStyleRow(
          record as Parameters<typeof toEditableAllStyleRow>[0],
        ))
    if (!summaryRequested) ensureDraftRows()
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
    loadedVisibleColumns.value = requestedVisibleColumns
  } catch (error) {
    if (requestSequence !== loadRequestSequence) return
    errorMessage.value = readErrorMessage(error, 'All Styles 数据加载失败。')
    rows.value = []
    if (!summaryRequested) ensureDraftRows()
    total.value = 0
  } finally {
    if (requestSequence === loadRequestSequence) loading.value = false
  }
}

async function loadFilterOptions(): Promise<void> {
  try {
    const [response, directory] = await Promise.all([
      getAllStyleFilterOptions(),
      listOcFactories('', true),
    ])
    filterOptions.packs = response.packs || []
    filterOptions.seasons = response.seasons || []
    filterOptions.merches = response.merches || []
    filterOptions.months = response.months || []
    filterOptions.factories = mergeFactories(defaultFactories, response.factories || [], directory)
  } catch (_error) {
    filterOptions.factories = mergeFactories(defaultFactories, rows.value.map((row) => ({
      factory_code: row.factoryCode,
      factory_name: row.factoryName,
    })))
  }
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

function cloneFilterState(value: typeof filters): typeof filters {
  return {
    search: value.search,
    packs: [...value.packs],
    seasons: [...value.seasons],
    factoryCodes: [...value.factoryCodes],
    factoryNames: [...value.factoryNames],
    merches: [...value.merches],
    months: [...value.months],
  }
}

async function confirmDiscardChanges(): Promise<boolean> {
  if (!unsavedCount.value) return true
  try {
    await ElMessageBox.confirm('当前有未保存的更改，继续会丢失这些更改。', '切换数据', {
      type: 'warning',
      confirmButtonText: '放弃并继续',
      cancelButtonText: '返回保存',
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
  Object.assign(filters, {
    search: '',
    packs: [],
    seasons: [],
    factoryCodes: [],
    factoryNames: [],
    merches: [],
    months: [],
  })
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
  if (isSummaryView.value) {
    ElMessage.info('汇总视图仅用于核对合计；显示全部列后可以新增或修改明细。')
    return
  }
  pushHistory()
  const row = createEmptyAllStyleRow()
  const activeIndex = activeCell.value
    ? rows.value.findIndex((entry) => entry.key === activeCell.value?.rowKey)
    : -1
  rows.value.splice(activeIndex >= 0 ? activeIndex + 1 : 0, 0, row)
  ensureDraftRows()
  selectedKeys.value = [row.key]
  activeCell.value = { rowKey: row.key, column: 'pack' }
  lastEditToken.value = ''
  requestAnimationFrame(() => gridFrame.value?.focus())
}

function deleteSelectedRows(): void {
  if (isSummaryView.value) {
    ElMessage.info('汇总视图不能删除底层明细，请显示全部列后操作。')
    return
  }
  if (!selectedKeys.value.length) {
    ElMessage.info('请先选择需要删除的行。')
    return
  }
  pushHistory()
  const selected = new Set(selectedKeys.value)
  rows.value.forEach((row) => {
    if (selected.has(row.key) && row.id) {
      deletedRows.value.push({ id: row.id, expectedUpdatedAt: row.updatedAt || '' })
    }
  })
  deletedRows.value = [...new Map(deletedRows.value.map((row) => [row.id, row])).values()]
  rows.value = rows.value.filter((row) => !selected.has(row.key))
  ensureDraftRows()
  selectedKeys.value = []
  activeCell.value = null
  lastEditToken.value = ''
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
  const text = serializeRowsForClipboard(selectedRows)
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
  if (isSummaryView.value) {
    ElMessage.info('汇总视图不能粘贴数据，请显示全部列后操作。')
    return
  }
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
  const text = serializeRowsForClipboard(selectedRows)
  event.preventDefault()
  event.clipboardData?.setData('text/plain', text)
  internalClipboardText.value = text
  internalClipboardKind.value = 'rows'
  ElMessage.success(`已复制 ${selectedRows.length} 行。`)
}

function handlePasteEvent(event: ClipboardEvent): void {
  if (isSummaryView.value) {
    event.preventDefault()
    ElMessage.info('汇总视图不能粘贴数据，请显示全部列后操作。')
    return
  }
  const text = event.clipboardData?.getData('text/plain') || ''
  if (!text.trim()) return
  event.preventDefault()
  if (cellRange.rangeSlice.value) applyCellClipboardText(text)
  else applyClipboardText(text, 'overwrite')
}

function readCellValue(row: EditableAllStyleRow, column: SortKey): unknown {
  return row[column]
}

function writeCellValue(row: EditableAllStyleRow, column: SortKey, rawValue: string): void {
  const value = rawValue.trim()
  if (column === 'factoryName') return
  if (column === 'factoryCode') {
    row.factoryCode = value.toUpperCase()
    row.factoryName = filterOptions.factories.find((factory) => factory.factory_code === row.factoryCode)?.factory_name || ''
  } else if (column === 'fcQuantity') {
    const parsed = Number(value.replace(/,/g, ''))
    row.fcQuantity = value && Number.isFinite(parsed) ? parsed : null
  } else if (column === 'fcMonth') {
    const match = /^(\d{4})[-/.](\d{1,2})$/.exec(value)
    row.fcMonth = match ? `${match[1]}-${String(Number(match[2])).padStart(2, '0')}` : value
  } else {
    row[column] = value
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
    const row = createEmptyAllStyleRow()
    rows.value.push(row)
    targetRows.push(row)
  }
  const targetColumns = visibleSortColumns.value.slice(selection.startColumnIndex)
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
  const pastedRows = parseClipboardRows(text, filterOptions.factories)
  if (!pastedRows.length) {
    ElMessage.warning('没有识别到可粘贴的数据。')
    return
  }
  pushHistory()
  const activeIndex = activeCell.value
    ? rows.value.findIndex((row) => row.key === activeCell.value?.rowKey)
    : -1
  if (mode === 'insert') {
    const selectedPositions = selectedKeys.value
      .map((key) => rows.value.findIndex((row) => row.key === key))
      .filter((index) => index >= 0)
    const insertionIndex = selectedPositions.length
      ? Math.max(...selectedPositions) + 1
      : activeIndex >= 0 ? activeIndex + 1 : 0
    rows.value.splice(insertionIndex, 0, ...pastedRows)
    selectedKeys.value = pastedRows.map((row) => row.key)
    activeCell.value = { rowKey: pastedRows[0].key, column: 'pack' }
  } else if (activeIndex >= 0) {
    pastedRows.forEach((pasted, offset) => {
      const target = rows.value[activeIndex + offset]
      if (target) {
        const identity = { key: target.key, id: target.id, isNew: target.isNew }
        Object.assign(target, pasted, identity, { dirty: true })
      } else {
        rows.value.push(pasted)
      }
    })
    selectedKeys.value = pastedRows
      .map((_row, offset) => rows.value[activeIndex + offset]?.key)
      .filter(Boolean)
  } else {
    rows.value.unshift(...pastedRows)
    selectedKeys.value = pastedRows.map((row) => row.key)
    activeCell.value = { rowKey: pastedRows[0].key, column: 'pack' }
  }
  ensureDraftRows()
  lastEditToken.value = ''
  ElMessage.success(`${mode === 'insert' ? '已插入' : '已粘贴'} ${pastedRows.length} 行，请核对后保存。`)
}

function openBatchEdit(): void {
  if (isSummaryView.value) {
    ElMessage.info('汇总视图不能修改底层明细，请显示全部列后操作。')
    return
  }
  if (!selectedKeys.value.length) {
    ElMessage.info('请先选择需要批量修改的行。')
    return
  }
  Object.assign(batchForm, {
    changeFactory: false,
    factoryCode: '',
    changeMerch: false,
    merch: '',
    changeMonth: false,
    fcMonth: '',
    changeQuantity: false,
    quantityMode: 'set',
    fcQuantity: null,
  })
  batchDrawerVisible.value = true
}

function applyBatchEdit(): void {
  if (!batchForm.changeFactory && !batchForm.changeMerch && !batchForm.changeMonth && !batchForm.changeQuantity) {
    ElMessage.warning('请至少勾选一个需要修改的字段。')
    return
  }
  if (batchForm.changeFactory && !batchForm.factoryCode) {
    ElMessage.warning('请选择 Factory Code。')
    return
  }
  if (batchForm.changeQuantity && batchForm.quantityMode !== 'set' && batchForm.fcQuantity === null) {
    ElMessage.warning('请输入需要增加或减少的 FC Qty。')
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
    if (batchForm.changeMerch) updated.merch = batchForm.merch
    if (batchForm.changeMonth) updated.fcMonth = batchForm.fcMonth || ''
    if (batchForm.changeFactory || batchForm.changeMerch || batchForm.changeMonth) updated.dirty = true
    return updated
  })
  if (batchForm.changeQuantity) {
    rows.value = applyAllStyleQuantityBatch(
      rows.value,
      selected,
      batchForm.quantityMode,
      batchForm.fcQuantity,
    )
  }
  batchDrawerVisible.value = false
  lastEditToken.value = ''
  ElMessage.success(`已更新 ${selectedKeys.value.length} 行，保存后生效。`)
}

async function saveChanges(): Promise<void> {
  const changedRows = rows.value.filter((row) => row.dirty && !isBlankRow(row))
  if (!changedRows.length && !deletedRows.value.length) {
    ElMessage.info('没有需要保存的更改。')
    return
  }
  attemptedSave.value = true
  if (deletedRows.value.some((row) => !row.expectedUpdatedAt)) {
    ElMessage.error('删除记录缺少更新版本，请刷新后重试。')
    return
  }
  const invalid = changedRows.find((row) => validateEditableRow(row, filterOptions.factories).length)
  if (invalid) {
    selectedKeys.value = [invalid.key]
    const missing = validateEditableRow(invalid, filterOptions.factories)
    ElMessage.error(`第 ${displayRows.value.findIndex((row) => row.key === invalid.key) + 1} 行需要补充：${missing.join('、')}。`)
    return
  }

  saving.value = true
  try {
    const result = await saveAllStylesBatch(buildAllStylesBatchRequest(changedRows, deletedRows.value))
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
  if (!file) return
  if (!(await confirmDiscardChanges())) return
  importing.value = true
  try {
    const result = await importOcWorkbook('/api/oc-master-data/all-styles/import', file)
    ElMessage.success(result.duplicate ? '该文件已经导入，无需重复处理。' : `已导入 ${result.imported_count} 条记录。`)
    await Promise.all([loadRecords(), loadFilterOptions()])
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
  filters.packs.forEach((value) => params.append('pack', value))
  filters.seasons.forEach((value) => params.append('season', value))
  filters.factoryCodes.forEach((value) => params.append('factory_code', value))
  filters.factoryNames.forEach((value) => params.append('factory_name', value))
  filters.merches.forEach((value) => params.append('merch', value))
  filters.months.forEach((value) => params.append('month', value))
  if (filters.search.trim()) params.set('search', filters.search.trim())
  try {
    const query = params.toString()
    await downloadOcWorkbook(`/api/oc-master-data/all-styles/export${query ? `?${query}` : ''}`, 'all-styles.xlsx')
  } catch (error) {
    ElMessage.error(readErrorMessage(error, 'All Styles 导出失败。'))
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
