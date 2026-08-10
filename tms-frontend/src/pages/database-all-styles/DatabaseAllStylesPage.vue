<template>
  <section class="oc-page">
    <header class="oc-page__header">
      <div class="oc-page__title">
        <h1>All Styles</h1>
        <p>{{ total.toLocaleString() }} 条记录</p>
      </div>
      <div class="oc-page__actions">
        <RouterLink class="oc-page__factory-link" to="/database/factories">
          <ElButton :icon="OfficeBuilding">工厂资料</ElButton>
        </RouterLink>
        <ElButton :icon="Document" :disabled="batchEditing" @click="downloadTemplate">模板</ElButton>
        <ElButton :icon="Upload" :loading="importing" :disabled="batchEditing" @click="selectImportFile">导入</ElButton>
        <ElButton :icon="Download" :loading="exporting" :disabled="batchEditing" @click="exportData">导出</ElButton>
        <ElPopover placement="bottom-end" trigger="click" :width="210">
          <div class="oc-column-picker">
            <strong>显示列</strong>
            <ElCheckboxGroup v-model="visibleColumns" :disabled="batchLocked">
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
            <ElButton :icon="Operation" :disabled="batchLocked" title="列显示" aria-label="列显示" />
          </template>
        </ElPopover>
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

    <form class="oc-filters oc-all-styles-filters" @submit.prevent="applyFilters">
      <ElInput
        v-model="filters.search"
        class="oc-filter--search"
        clearable
        :disabled="batchEditing"
        placeholder="Working Number / Factory，支持部分匹配"
        :prefix-icon="Search"
      />
      <ElSelect
        v-model="filters.seasons"
        class="oc-filter"
        multiple
        filterable
        collapse-tags
        collapse-tags-tooltip
        clearable
        :disabled="batchEditing"
        placeholder="Season"
        :filter-method="filterSeasonOptions"
        @visible-change="resetSeasonSearch"
      >
        <ElOption v-for="option in filteredSeasons" :key="option" :label="option" :value="option" />
      </ElSelect>
      <ElSelect
        v-model="filters.packs"
        class="oc-filter oc-filter--wide"
        multiple
        filterable
        collapse-tags
        collapse-tags-tooltip
        clearable
        :disabled="batchEditing"
        placeholder="Pack"
        :filter-method="filterPackOptions"
        @visible-change="resetPackSearch"
      >
        <ElOption v-for="option in filteredPacks" :key="option" :label="option" :value="option" />
      </ElSelect>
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
        placeholder="FC Month"
        :filter-method="filterMonthOptions"
        @visible-change="resetMonthSearch"
      >
        <ElOption v-for="option in filteredMonths" :key="option" :label="option" :value="option" />
      </ElSelect>
      <ElSelect
        v-model="filters.merchs"
        class="oc-filter"
        multiple
        filterable
        collapse-tags
        collapse-tags-tooltip
        clearable
        :disabled="batchEditing"
        placeholder="Merch"
        :filter-method="filterMerchOptions"
        @visible-change="resetMerchSearch"
      >
        <ElOption v-for="option in filteredMerchs" :key="option" :label="option" :value="option" />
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
      description="当前草稿未被覆盖。请保存或取消编辑，也可以放弃草稿后重新加载。"
      show-icon
      :closable="false"
    >
      <template #default>
        <ElButton size="small" type="warning" plain @click="discardDraftAndReload">放弃草稿并重新加载</ElButton>
      </template>
    </ElAlert>

    <div v-if="batchEditing" class="oc-batch-controls">
      <p class="oc-batch-scope">批量编辑仅作用当前页（第 {{ page }} 页，每页 {{ pageSize }} 条）。</p>
      <div class="oc-batch-fill">
        <span>批量填充</span>
        <ElSelect v-model="batchFillField" class="oc-batch-fill__field" placeholder="选择字段" :disabled="batchLocked">
          <ElOption v-for="option in batchFillFieldOptions" :key="option.key" :label="option.label" :value="option.key" />
        </ElSelect>
        <OcFactorySelect
          v-if="batchFillField === 'factory_code'"
          v-model="batchFillText"
          class="oc-batch-fill__value"
          :factories="factories"
          :loading="filterLoading"
          :disabled="batchLocked"
          aria-label="批量填充 Factory"
        />
        <ElDatePicker
          v-else-if="batchFillField === 'fc_month'"
          v-model="batchFillMonth"
          class="oc-batch-fill__value"
          type="month"
          value-format="YYYY-MM"
          placeholder="FC Month"
          clearable
          :disabled="batchLocked"
        />
        <ElInputNumber
          v-else-if="batchFillField === 'fc_quantity'"
          v-model="batchFillQuantity"
          class="oc-batch-fill__value"
          :min="0"
          :precision="2"
          controls-position="right"
          :disabled="batchLocked"
        />
        <ElInput v-else v-model="batchFillText" class="oc-batch-fill__value" clearable placeholder="填充值" :disabled="batchLocked" />
        <ElButton :disabled="batchLocked || selectedDraftRows.length === 0 || !batchFillField" @click="fillSelectedRows">应用</ElButton>
      </div>
      <div class="oc-batch-adjust">
        <span>FC Quantity 调整</span>
        <ElInputNumber v-model="quantityAdjustment" :min="0" :precision="2" :step="1000" controls-position="right" :disabled="batchLocked" />
        <ElButton :icon="Plus" :disabled="batchLocked" title="增加 FC Quantity" aria-label="增加 FC Quantity" @click="adjustSelectedQuantity(1)" />
        <ElButton :icon="Minus" :disabled="batchLocked" title="减少 FC Quantity" aria-label="减少 FC Quantity" @click="adjustSelectedQuantity(-1)" />
      </div>
    </div>

    <div class="oc-table-frame" :class="{ 'oc-table-frame--batch': batchEditing }">
      <ElTable
        ref="tableRef"
        v-loading="loading"
        class="oc-all-styles-table"
        :class="{ 'oc-all-styles-table--editing': batchEditing }"
        :data="tableRows"
        :row-key="batchEditing ? 'key' : 'id'"
        :row-class-name="batchRowClassName"
        border
        stripe
        height="calc(100vh - 330px)"
        min-height="360"
        empty-text="暂无 All Styles 数据"
        @selection-change="handleSelectionChange"
      >
        <ElTableColumn v-if="batchEditing" type="selection" width="48" fixed :selectable="isDraftRowSelectable" />
        <ElTableColumn v-if="isColumnVisible('pack')" label="Pack" width="150" fixed sortable>
          <template #default="scope">
            <div v-if="batchEditing" class="oc-edit-cell" :class="cellErrorClass(scope.row, 'pack')" @paste="handleBatchPaste($event, scope.$index, 'pack')">
              <ElInput v-model="scope.row.values.pack" maxlength="64" :disabled="batchLocked" @focus="setFocusedCell(scope.$index, 'pack')" />
              <small v-if="cellError(scope.row, 'pack')">{{ cellError(scope.row, 'pack') }}</small>
            </div>
            <span v-else>{{ scope.row.pack }}</span>
          </template>
        </ElTableColumn>
        <ElTableColumn v-if="isColumnVisible('season')" label="Season" width="150" sortable>
          <template #default="scope">
            <div v-if="batchEditing" class="oc-edit-cell" :class="cellErrorClass(scope.row, 'season')" @paste="handleBatchPaste($event, scope.$index, 'season')">
              <ElInput v-model="scope.row.values.season" maxlength="96" :disabled="batchLocked" @focus="setFocusedCell(scope.$index, 'season')" />
              <small v-if="cellError(scope.row, 'season')">{{ cellError(scope.row, 'season') }}</small>
            </div>
            <span v-else>{{ scope.row.season }}</span>
          </template>
        </ElTableColumn>
        <ElTableColumn v-if="isColumnVisible('working_number')" label="Working Number" width="190" sortable>
          <template #default="scope">
            <div v-if="batchEditing" class="oc-edit-cell" :class="cellErrorClass(scope.row, 'working_number')" @paste="handleBatchPaste($event, scope.$index, 'working_number')">
              <ElInput v-model="scope.row.values.working_number" maxlength="128" :disabled="batchLocked" @focus="setFocusedCell(scope.$index, 'working_number')" />
              <small v-if="cellError(scope.row, 'working_number')">{{ cellError(scope.row, 'working_number') }}</small>
            </div>
            <span v-else>{{ scope.row.working_number }}</span>
          </template>
        </ElTableColumn>
        <ElTableColumn v-if="isColumnVisible('factory_code')" label="Factory Code" width="210" sortable>
          <template #default="scope">
            <div v-if="batchEditing" class="oc-edit-cell" :class="cellErrorClass(scope.row, 'factory_code')" @paste="handleBatchPaste($event, scope.$index, 'factory_code')" @focusin="setFocusedCell(scope.$index, 'factory_code')">
              <OcFactorySelect
                v-model="scope.row.values.factory_code"
                :factories="factories"
                :loading="filterLoading"
                :disabled="batchLocked"
                :aria-label="`第 ${scope.$index + 1} 行 Factory Code`"
                @change="(_code, factory) => syncDraftFactory(scope.row, factory)"
              />
              <small v-if="cellError(scope.row, 'factory_code')">{{ cellError(scope.row, 'factory_code') }}</small>
            </div>
            <span v-else class="oc-code-cell">{{ scope.row.factory_code }}</span>
          </template>
        </ElTableColumn>
        <ElTableColumn v-if="isColumnVisible('factory_name')" label="Factory" width="190" sortable show-overflow-tooltip>
          <template #default="scope">
            <span>{{ batchEditing ? scope.row.values.factory_name : scope.row.factory_name }}</span>
          </template>
        </ElTableColumn>
        <ElTableColumn v-if="isColumnVisible('merch')" label="Merch" width="160" sortable>
          <template #default="scope">
            <div v-if="batchEditing" class="oc-edit-cell" :class="cellErrorClass(scope.row, 'merch')" @paste="handleBatchPaste($event, scope.$index, 'merch')">
              <ElInput v-model="scope.row.values.merch" maxlength="128" :disabled="batchLocked" @focus="setFocusedCell(scope.$index, 'merch')" />
              <small v-if="cellError(scope.row, 'merch')">{{ cellError(scope.row, 'merch') }}</small>
            </div>
            <span v-else>{{ scope.row.merch }}</span>
          </template>
        </ElTableColumn>
        <ElTableColumn v-if="isColumnVisible('fc_month')" label="FC Month" width="170" sortable>
          <template #default="scope">
            <div v-if="batchEditing" class="oc-edit-cell" :class="cellErrorClass(scope.row, 'fc_month')" @paste="handleBatchPaste($event, scope.$index, 'fc_month')">
              <ElDatePicker v-model="scope.row.values.fc_month" type="month" value-format="YYYY-MM" clearable :disabled="batchLocked" @focus="setFocusedCell(scope.$index, 'fc_month')" />
              <small v-if="cellError(scope.row, 'fc_month')">{{ cellError(scope.row, 'fc_month') }}</small>
            </div>
            <span v-else>{{ scope.row.fc_month || '资料待补充' }}</span>
          </template>
        </ElTableColumn>
        <ElTableColumn v-if="isColumnVisible('fc_quantity')" label="FC Quantity (pcs)" width="190" align="right" sortable>
          <template #default="scope">
            <div v-if="batchEditing" class="oc-edit-cell" :class="cellErrorClass(scope.row, 'fc_quantity')" @paste="handleBatchPaste($event, scope.$index, 'fc_quantity')">
              <ElInputNumber
                v-model="scope.row.values.fc_quantity"
                :min="0"
                :precision="2"
                :step="1000"
                controls-position="right"
                :disabled="batchLocked"
                @focus="setFocusedCell(scope.$index, 'fc_quantity')"
              />
              <small v-if="cellError(scope.row, 'fc_quantity')">{{ cellError(scope.row, 'fc_quantity') }}</small>
            </div>
            <span v-else>{{ formatRawQuantity(scope.row.fc_quantity) }}</span>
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

    <ElDialog v-model="dialogVisible" :title="editingId ? '编辑 All Styles' : '新增 All Styles'" width="min(680px, calc(100vw - 32px))">
      <ElForm label-position="top">
        <div class="oc-dialog-grid">
          <ElFormItem label="Pack" required><ElInput v-model="form.pack" maxlength="64" /></ElFormItem>
          <ElFormItem label="Season" required><ElInput v-model="form.season" maxlength="96" /></ElFormItem>
          <ElFormItem label="Working Number" required><ElInput v-model="form.workingNumber" maxlength="128" /></ElFormItem>
          <ElFormItem label="Factory Code" required>
            <OcFactorySelect v-model="form.factoryCode" :factories="factories" :loading="filterLoading" @change="syncDialogFactory" />
          </ElFormItem>
          <ElFormItem label="Factory" required><ElInput v-model="form.factoryName" readonly /></ElFormItem>
          <ElFormItem label="Merch" required><ElInput v-model="form.merch" maxlength="128" /></ElFormItem>
          <ElFormItem label="FC Month"><ElDatePicker v-model="form.fcMonth" type="month" value-format="YYYY-MM" clearable /></ElFormItem>
          <ElFormItem label="FC Quantity (pcs)">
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
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, reactive, ref, watch } from 'vue'
import { Delete, Document, Download, EditPen, Minus, OfficeBuilding, Operation, Plus, Refresh, Search, Upload } from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'

import {
  createAllStyle,
  deleteAllStyle,
  downloadOcWorkbook,
  getOcMasterFilterOptions,
  getOcRevision,
  importOcWorkbook,
  listAllStyles,
  listOcFactories,
  saveAllStylesBatch,
  updateAllStyle,
} from '../../features/oc/ocApi'
import { buildBatchRequest } from '../../features/oc/ocBatchEditor'
import { parseQuantity } from '../../features/oc/ocFormatters'
import { OC_REVISION_POLL_INTERVAL_MS } from '../../features/oc/ocRevision'
import OcBatchToolbar from '../../features/oc/components/OcBatchToolbar.vue'
import OcFactorySelect from '../../features/oc/components/OcFactorySelect.vue'
import type { OcMasterFilterOptions } from '../../features/oc/ocTypes'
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
  fcQuantity: number | null
}

interface AllStyleFilters {
  search: string
  seasons: string[]
  packs: string[]
  factoryCodes: string[]
  months: string[]
  merchs: string[]
}

interface FilterSearches {
  seasons: string
  packs: string
  factories: string
  months: string
  merchs: string
}

type FactoryOptionsStatus = 'loading' | 'ready' | 'error'

interface AllStylesTableRef {
  clearSelection: () => void
}

const allStyleColumnOptions = [
  { key: 'pack', label: 'Pack' },
  { key: 'season', label: 'Season' },
  { key: 'working_number', label: 'Working Number' },
  { key: 'factory_code', label: 'Factory Code' },
  { key: 'factory_name', label: 'Factory' },
  { key: 'merch', label: 'Merch' },
  { key: 'fc_month', label: 'FC Month' },
  { key: 'fc_quantity', label: 'FC Quantity (pcs)' },
] as const
type AllStyleColumnKey = (typeof allStyleColumnOptions)[number]['key']
type BatchFillField = 'pack' | 'season' | 'factory_code' | 'merch' | 'fc_month' | 'fc_quantity'

const batchFillFieldOptions: readonly { key: BatchFillField; label: string }[] = [
  { key: 'season', label: 'Season' },
  { key: 'pack', label: 'Pack' },
  { key: 'factory_code', label: 'Factory' },
  { key: 'merch', label: 'Merch' },
  { key: 'fc_month', label: 'FC Month' },
  { key: 'fc_quantity', label: 'FC Quantity' },
]

const records = ref<AllStyleRecord[]>([])
const draftRows = ref<AllStyleDraftRow[]>([])
const selectedDraftRows = ref<AllStyleDraftRow[]>([])
const conflictRowKeys = ref<Set<string>>(new Set())
const batchFieldErrors = ref<AllStyleBatchErrors>({})
const loading = ref(false)
const filterLoading = ref(false)
const importing = ref(false)
const exporting = ref(false)
const saving = ref(false)
const batchSaving = ref(false)
const revisionReloading = ref(false)
const draftGeneration = ref(0)
const errorMessage = ref('')
const batchErrorMessage = ref('')
const page = ref(1)
const pageSize = ref(50)
const total = ref(0)
const dialogVisible = ref(false)
const editingId = ref<number | null>(null)
const batchEditing = ref(false)
const revisionReloadRequired = ref(false)
const currentRevision = ref<number | null>(null)
const pendingRemoteRevision = ref<number | null>(null)
const factoryOptionsStatus = ref<FactoryOptionsStatus>('loading')
const factoryOptionsError = ref('')
const pageActive = ref(true)
const importInput = ref<HTMLInputElement | null>(null)
const tableRef = ref<AllStylesTableRef | null>(null)
const visibleColumns = ref<AllStyleColumnKey[]>(allStyleColumnOptions.map((column) => column.key))
const filters = reactive<AllStyleFilters>(emptyFilters())
const filterSearches = reactive<FilterSearches>({ seasons: '', packs: '', factories: '', months: '', merchs: '' })
const filterOptions = reactive<OcMasterFilterOptions>({ factories: [], seasons: [], packs: [], months: [], merchs: [] })
const factories = ref<OcFactoryRecord[]>([])
const form = reactive<AllStyleForm>(emptyForm())
const batchFillField = ref<BatchFillField | ''>('')
const batchFillText = ref('')
const batchFillMonth = ref('')
const batchFillQuantity = ref<number | null>(null)
const quantityAdjustment = ref(1000)
const focusedCell = ref<{ row: number; column: AllStyleEditableKey } | null>(null)
let revisionPollTimer: number | undefined
let revisionPollPending = false
let recordsRequestEpoch = 0

const activeDraftRows = computed(() => draftRows.value.filter((row) => !row.deleted))
const tableRows = computed(() => batchEditing.value ? activeDraftRows.value : records.value)
const batchLocked = computed(() => batchSaving.value || revisionReloading.value)
const activeFactories = computed(() => factories.value.filter((factory) => factory.is_active))
const factoryOptionsReady = computed(
  () => factoryOptionsStatus.value === 'ready' && activeFactories.value.length > 0,
)
const visibleEditableColumns = computed<AllStyleEditableKey[]>(() => {
  const visibleSet = new Set<AllStyleColumnKey>(visibleColumns.value)
  return allStyleColumnOptions
    .filter((column) => column.key !== 'factory_name' && visibleSet.has(column.key))
    .map((column) => column.key)
})
const hasBatchChanges = computed(() => draftRows.value.some((row) => {
  if (row.deleted || row.id === undefined || row.original === undefined) return true
  return JSON.stringify(row.values) !== JSON.stringify(row.original)
}))
const filteredSeasons = computed(() => filterByPartialSearch(filterOptions.seasons, filterSearches.seasons))
const filteredPacks = computed(() => filterByPartialSearch(filterOptions.packs, filterSearches.packs))
const filteredMonths = computed(() => filterByPartialSearch(filterOptions.months, filterSearches.months))
const filteredMerchs = computed(() => filterByPartialSearch(filterOptions.merchs, filterSearches.merchs))
const filteredFactories = computed(() => factories.value.filter((factory) => partialSearchMatcher(`${factory.factory_code} ${factory.factory_name}`, filterSearches.factories)))

watch(draftRows, () => {
  draftGeneration.value += 1
}, { deep: true, flush: 'sync' })

function emptyFilters(): AllStyleFilters {
  return { search: '', seasons: [], packs: [], factoryCodes: [], months: [], merchs: [] }
}

function emptyForm(): AllStyleForm {
  return { pack: '', season: '', workingNumber: '', factoryCode: '', factoryName: '', merch: '', fcMonth: '', fcQuantity: null }
}

function partialSearchMatcher(value: string, query: string): boolean {
  return value.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
}

function filterByPartialSearch(values: readonly string[], query: string): string[] {
  return values.filter((value) => partialSearchMatcher(value, query))
}

function filterSeasonOptions(query: string): void { filterSearches.seasons = query }
function filterPackOptions(query: string): void { filterSearches.packs = query }
function filterFactoryOptions(query: string): void { filterSearches.factories = query }
function filterMonthOptions(query: string): void { filterSearches.months = query }
function filterMerchOptions(query: string): void { filterSearches.merchs = query }
function resetSeasonSearch(open: boolean): void { if (!open) filterSearches.seasons = '' }
function resetPackSearch(open: boolean): void { if (!open) filterSearches.packs = '' }
function resetFactorySearch(open: boolean): void { if (!open) filterSearches.factories = '' }
function resetMonthSearch(open: boolean): void { if (!open) filterSearches.months = '' }
function resetMerchSearch(open: boolean): void { if (!open) filterSearches.merchs = '' }

function formatRawQuantity(value: AllStyleRecord['fc_quantity']): string {
  const parsed = parseQuantity(value)
  return parsed === null ? '资料待补充' : parsed.toLocaleString('en-US', { maximumFractionDigits: 2 })
}

function isColumnVisible(column: AllStyleColumnKey): boolean {
  return visibleColumns.value.includes(column)
}

async function loadFilterOptions(): Promise<boolean> {
  filterLoading.value = true
  factoryOptionsStatus.value = 'loading'
  factoryOptionsError.value = ''
  try {
    const [options, factoryRecords] = await Promise.all([getOcMasterFilterOptions(), listOcFactories('', true)])
    Object.assign(filterOptions, options)
    factories.value = factoryRecords
    if (!factoryRecords.some((factory) => factory.is_active)) {
      factoryOptionsStatus.value = 'error'
      factoryOptionsError.value = '没有可用的 active Factory，批量编辑和保存已禁用。'
      return false
    }
    factoryOptionsStatus.value = 'ready'
    return true
  } catch (error) {
    factories.value = []
    factoryOptionsStatus.value = 'error'
    factoryOptionsError.value = `工厂资料加载失败：${readErrorMessage(error, '筛选项和工厂资料加载失败。')}`
    ElMessage.error(factoryOptionsError.value)
    return false
  } finally {
    filterLoading.value = false
  }
}

async function loadRecords(): Promise<boolean> {
  const requestEpoch = ++recordsRequestEpoch
  const query = {
    page: page.value,
    pageSize: pageSize.value,
    seasons: [...filters.seasons],
    packs: [...filters.packs],
    factoryCodes: [...filters.factoryCodes],
    months: [...filters.months],
    merchs: [...filters.merchs],
    pack: '',
    factoryCode: '',
    month: '',
    search: filters.search.trim(),
  }
  loading.value = true
  errorMessage.value = ''
  try {
    const response = await listAllStyles(query)
    if (requestEpoch !== recordsRequestEpoch) return false
    records.value = response.items
    total.value = response.total
    return true
  } catch (error) {
    if (requestEpoch !== recordsRequestEpoch) return false
    errorMessage.value = readErrorMessage(error, 'All Styles 数据加载失败。')
    records.value = []
    total.value = 0
    return false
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
    fcMonth: record.fc_month || '',
    fcQuantity: parseQuantity(record.fc_quantity),
  })
  dialogVisible.value = true
}

function syncDialogFactory(_factoryCode: string, factory: OcFactoryRecord | null): void {
  form.factoryName = factory?.factory_name || ''
}

function formPayload(): AllStylePayload | null {
  const requiredValues = [form.pack, form.season, form.workingNumber, form.factoryCode, form.factoryName, form.merch]
  if (requiredValues.some((value) => !value.trim())) {
    ElMessage.warning('请填写全部必填字段。')
    return null
  }
  const hasMonth = Boolean(form.fcMonth)
  const hasQuantity = form.fcQuantity !== null
  if (hasMonth !== hasQuantity) {
    ElMessage.warning('FC Month 与 FC Quantity 必须同时填写或同时为空。')
    return null
  }
  return {
    pack: form.pack.trim().toUpperCase(),
    season: form.season.trim(),
    working_number: form.workingNumber.trim(),
    factory_code: form.factoryCode.trim().toUpperCase(),
    factory_name: form.factoryName.trim(),
    merch: form.merch.trim(),
    fc_month: form.fcMonth || null,
    fc_quantity: form.fcQuantity,
  }
}

async function saveRecord(): Promise<void> {
  const payload = formPayload()
  if (!payload) return
  saving.value = true
  try {
    if (editingId.value === null) await createAllStyle(payload)
    else await updateAllStyle(editingId.value, payload)
    dialogVisible.value = false
    ElMessage.success('All Styles 已保存。')
    await Promise.all([loadRecords(), loadFilterOptions()])
  } catch (error) {
    ElMessage.error(readErrorMessage(error, '保存失败。'))
  } finally {
    saving.value = false
  }
}

async function removeRecord(record: AllStyleRecord): Promise<void> {
  try {
    await ElMessageBox.confirm(`删除 ${record.working_number} / ${record.factory_code} / ${record.pack}？`, '删除 All Styles', { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' })
    await deleteAllStyle(record.id)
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
  draftRows.value = createAllStyleDraftRows(records.value)
  resetBatchTransientState()
  batchEditing.value = true
}

function addDraftRow(): void {
  if (batchLocked.value) return
  draftRows.value.push(createEmptyAllStyleDraftRow())
}

function duplicateSelectedRows(): void {
  if (batchLocked.value) return
  const duplicates = selectedDraftRows.value.map((row) => ({
    ...createEmptyAllStyleDraftRow(),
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

function handleSelectionChange(rows: AllStyleDraftRow[]): void {
  if (batchLocked.value) return
  selectedDraftRows.value = batchEditing.value ? rows : []
}

function isDraftRowSelectable(): boolean {
  return !batchLocked.value
}

function clearDraftSelection(): void {
  selectedDraftRows.value = []
  tableRef.value?.clearSelection()
}

function syncDraftFactory(row: AllStyleDraftRow, factory: OcFactoryRecord | null): void {
  if (batchLocked.value) return
  row.values.factory_name = factory?.factory_name || ''
  clearRowErrors(row.key, ['factory_code', 'factory_name'])
}

function fillSelectedRows(): void {
  if (batchLocked.value) return
  if (!batchFillField.value) return
  const selectedKeys = new Set(selectedDraftRows.value.map((row) => row.key))
  const selectedFactory = batchFillField.value === 'factory_code'
    ? factories.value.find((factory) => factory.is_active && factory.factory_code === batchFillText.value)
    : undefined
  draftRows.value = draftRows.value.map((row) => {
    if (!selectedKeys.has(row.key)) return row
    const values = { ...row.values }
    if (batchFillField.value === 'factory_code') {
      values.factory_code = selectedFactory?.factory_code || ''
      values.factory_name = selectedFactory?.factory_name || ''
    } else if (batchFillField.value === 'fc_month') {
      values.fc_month = batchFillMonth.value || null
    } else if (batchFillField.value === 'fc_quantity') {
      values.fc_quantity = batchFillQuantity.value
    } else {
      Object.assign(values, { [batchFillField.value]: batchFillText.value })
    }
    return { ...row, values }
  })
  batchFieldErrors.value = validateAllStyleDraftRows(draftRows.value, factories.value)
}

function adjustSelectedQuantity(direction: 1 | -1): void {
  if (batchLocked.value) return
  if (selectedDraftRows.value.length === 0) {
    ElMessage.warning('请先选择需要调整的行。')
    return
  }
  const selectedKeys = new Set(selectedDraftRows.value.map((row) => row.key))
  draftRows.value = adjustAllStyleDraftQuantities(
    draftRows.value,
    selectedKeys,
    direction,
    quantityAdjustment.value,
  )
  batchFieldErrors.value = validateAllStyleDraftRows(draftRows.value, factories.value)
}

function setFocusedCell(row: number, column: AllStyleEditableKey): void {
  if (batchLocked.value) return
  focusedCell.value = { row, column }
}

function handleBatchPaste(event: ClipboardEvent, row: number, column: AllStyleEditableKey): void {
  if (batchLocked.value) return
  const text = event.clipboardData?.getData('text/plain') || ''
  if (!text) return
  event.preventDefault()
  setFocusedCell(row, column)
  const deletedRows = draftRows.value.filter((draftRow) => draftRow.deleted)
  const focus = focusedCell.value || { row, column }
  draftRows.value = [
    ...applyAllStylesPaste(
      activeDraftRows.value,
      text,
      focus.row,
      focus.column,
      factories.value,
      visibleEditableColumns.value,
    ),
    ...deletedRows,
  ]
  batchFieldErrors.value = validateAllStyleDraftRows(draftRows.value, factories.value)
  clearDraftSelection()
}

function normalizeDraftPayload(values: AllStylePayload): AllStylePayload {
  return {
    pack: values.pack.trim().toUpperCase(),
    season: values.season.trim(),
    working_number: values.working_number.trim(),
    factory_code: values.factory_code.trim().toUpperCase(),
    factory_name: values.factory_name.trim(),
    merch: values.merch.trim(),
    fc_month: values.fc_month?.trim() || null,
    fc_quantity: parseQuantity(values.fc_quantity),
  }
}

async function confirmBatchSave(): Promise<void> {
  if (batchLocked.value) return
  if (!factoryOptionsReady.value) {
    batchErrorMessage.value = factoryOptionsError.value || '工厂资料尚未成功加载，无法批量保存。'
    return
  }
  batchFieldErrors.value = validateAllStyleDraftRows(draftRows.value, factories.value)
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
      '保存 All Styles 批量修改',
      { type: 'warning', confirmButtonText: '保存', cancelButtonText: '取消' },
    )
    const result = await saveAllStylesBatch(request)
    currentRevision.value = result.revision
    resetBatchState()
    ElMessage.success(`批量保存完成：创建 ${result.created_count} 条，更新 ${result.updated_count} 条，删除 ${result.deleted_count} 条。`)
    await Promise.all([loadRecords(), loadFilterOptions()])
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    const message = readErrorMessage(error, '批量保存失败。')
    if (isBatchConflictMessage(message)) {
      const conflict = markAllStyleConflicts(draftRows.value, submittedRowKeys)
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
      await ElMessageBox.confirm('取消后将丢弃当前批量草稿，确认继续？', '取消批量编辑', { type: 'warning', confirmButtonText: '丢弃草稿', cancelButtonText: '继续编辑' })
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
  batchFillText.value = ''
  batchFillMonth.value = ''
  batchFillQuantity.value = null
  quantityAdjustment.value = 1000
  revisionReloadRequired.value = false
  pendingRemoteRevision.value = null
}

function resetBatchState(): void {
  batchEditing.value = false
  draftRows.value = []
  resetBatchTransientState()
}

async function reloadServerSnapshot(revision: number, rebuildDraft: boolean): Promise<void> {
  const shouldGuardDraft = rebuildDraft && batchEditing.value
  const generationAtStart = draftGeneration.value
  if (shouldGuardDraft) revisionReloading.value = true
  try {
    const [recordsLoaded, factoriesLoaded] = await Promise.all([loadRecords(), loadFilterOptions()])
    if (!shouldGuardDraft || !batchEditing.value) {
      if (recordsLoaded) currentRevision.value = revision
      return
    }

    const draftChangedDuringReload = draftGeneration.value !== generationAtStart || hasBatchChanges.value
    if (!recordsLoaded || !factoriesLoaded || draftChangedDuringReload) {
      pendingRemoteRevision.value = revision
      revisionReloadRequired.value = true
      return
    }

    currentRevision.value = revision
    draftRows.value = createAllStyleDraftRows(records.value)
    resetBatchTransientState()
  } finally {
    if (shouldGuardDraft) revisionReloading.value = false
  }
}

async function discardDraftAndReload(): Promise<void> {
  if (batchLocked.value) return
  try {
    await ElMessageBox.confirm('当前批量草稿将被丢弃，确认重新加载服务器数据？', '重新加载 All Styles', { type: 'warning', confirmButtonText: '丢弃并重新加载', cancelButtonText: '保留草稿' })
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    throw error
  }
  const pendingRevision = pendingRemoteRevision.value ?? (await getOcRevision()).revision
  resetBatchState()
  await reloadServerSnapshot(pendingRevision, false)
}

function cellError(row: AllStyleDraftRow, field: AllStyleEditableKey): string {
  return batchFieldErrors.value[row.key]?.[field] || ''
}

function cellErrorClass(row: AllStyleDraftRow, field: AllStyleEditableKey): Record<string, boolean> {
  return { 'oc-edit-cell--error': Boolean(cellError(row, field)) }
}

function clearRowErrors(rowKey: string, fields: readonly AllStyleEditableKey[]): void {
  const existing = batchFieldErrors.value[rowKey]
  if (!existing) return
  const next = { ...existing }
  fields.forEach((field) => delete next[field])
  batchFieldErrors.value = { ...batchFieldErrors.value, [rowKey]: next }
}

function batchRowClassName({ row }: { row: AllStyleDraftRow | AllStyleRecord }): string {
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
    const result = await importOcWorkbook('/api/oc-master-data/all-styles/import', file)
    ElMessage.success(result.duplicate ? '该文件已导入，无需重复处理。' : `已导入 ${result.imported_count} 条记录。`)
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

function appendQueryValues(params: URLSearchParams, key: string, values: readonly string[]): void {
  values.forEach((value) => params.append(key, value))
}

async function exportData(): Promise<void> {
  exporting.value = true
  const params = new URLSearchParams()
  appendQueryValues(params, 'seasons', filters.seasons)
  appendQueryValues(params, 'packs', filters.packs)
  appendQueryValues(params, 'factory_codes', filters.factoryCodes)
  appendQueryValues(params, 'months', filters.months)
  appendQueryValues(params, 'merchs', filters.merchs)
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

async function pollRevision(): Promise<void> {
  if (batchLocked.value || revisionPollPending || !pageActive.value || document.visibilityState !== 'visible') return
  revisionPollPending = true
  try {
    const serverRevision = await getOcRevision()
    const action = resolveAllStylesRevisionAction(currentRevision.value, serverRevision.revision, hasBatchChanges.value)
    if (currentRevision.value === null) currentRevision.value = serverRevision.revision
    else if (action === 'banner') {
      pendingRemoteRevision.value = serverRevision.revision
      revisionReloadRequired.value = true
    }
    else if (action === 'reload') {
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
