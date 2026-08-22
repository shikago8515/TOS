<template>
  <OcWorkbookShell
    title="OC Available"
    :subtitle="`${matrix.details.length} 个工厂月份 · ${displayPacks.length} 个 Pack`"
    :range-label="selectedRangeLabel"
    :search="matrixSearch"
    search-placeholder="搜索 Factory、Month 或 Pack，支持部分匹配且不区分大小写"
    :error-message="errorMessage"
    page-class="oc-available-workbook"
    :style="appearanceStyle"
    @update:search="updateMatrixSearch"
  >
    <template #toolbar="{ isPageFullscreen, togglePageFullscreen }">
      <div class="workbook-toolbar" aria-label="OC Available 操作栏">
        <ElRadioGroup v-model="activeView" size="small" class="workbook-view-switch">
          <ElRadioButton value="detail">明细</ElRadioButton>
          <ElRadioButton value="summary">汇总</ElRadioButton>
        </ElRadioGroup>
        <span class="toolbar-divider" />
        <ElButton
          text
          size="small"
          :icon="Refresh"
          :loading="loading || filtersLoading"
          @click="refreshFiltersAndMatrix"
        >
          刷新
        </ElButton>
        <ElPopover v-if="matrix.warnings.length" placement="bottom" trigger="click" :width="420">
          <div class="oc-warning-popover">
            <strong>需要处理的数据</strong>
            <ul class="oc-warning-list">
              <li v-for="(warning, index) in matrix.warnings" :key="`${warning.code}-${index}`">
                {{ warningLabel(warning) }}
              </li>
            </ul>
          </div>
          <template #reference>
            <ElBadge :value="matrix.warnings.length" :max="99">
              <ElButton text size="small" :icon="WarningFilled">异常</ElButton>
            </ElBadge>
          </template>
        </ElPopover>
        <ElButton text size="small" :icon="Upload" :loading="importing" @click="selectReleaseFile">
          导入 Release
        </ElButton>
        <ElButton text size="small" :icon="CopyDocument" @click="copyCurrentView">
          复制当前视图
        </ElButton>
        <ElButton text size="small" :icon="Download" :loading="exportingDetail" @click="exportView('detail')">
          导出明细
        </ElButton>
        <ElButton text size="small" :icon="Download" :loading="exportingSummary" @click="exportView('summary')">
          导出汇总
        </ElButton>
        <OcWorkbookAppearancePopover :model-value="appearance" @update:model-value="updateAppearance" />
        <span class="toolbar-divider" />
        <ElButton class="fullscreen-toggle" text size="small" :icon="FullScreen" @click="togglePageFullscreen">
          {{ isPageFullscreen ? '退出全屏' : '全屏' }}
        </ElButton>
        <input
          ref="releaseInput"
          class="workbook-file-input"
          type="file"
          accept=".xlsx"
          @change="handleReleaseFile"
        />
      </div>
    </template>

    <template #filters>
      <form class="workbook-filters oc-available-filters oc-filters" @submit.prevent="submitFilters">
        <ElSelect v-model="year" filterable placeholder="Year" @change="handleYearChange">
          <ElOption v-for="option in yearOptions" :key="option" :label="option" :value="option" />
        </ElSelect>
        <ElSelect
          v-model="selectedSeasons"
          multiple
          collapse-tags
          collapse-tags-tooltip
          clearable
          filterable
          placeholder="Season"
          @change="handleSeasonChange"
        >
          <ElOption v-for="season in filterOptions.seasons" :key="season" :label="season" :value="season" />
        </ElSelect>
        <ElSelect
          v-model="selectedPacks"
          multiple
          collapse-tags
          collapse-tags-tooltip
          clearable
          filterable
          placeholder="Pack"
        >
          <ElOption
            v-for="pack in packOptions"
            :key="pack.pack"
            :label="pack.season ? `${pack.pack} · ${pack.season}` : pack.pack"
            :value="pack.pack"
          />
        </ElSelect>
        <ElSelect
          v-model="selectedFactoryCodes"
          multiple
          collapse-tags
          collapse-tags-tooltip
          clearable
          filterable
          placeholder="Factory"
        >
          <ElOption
            v-for="factory in filterOptions.factories"
            :key="factory.factory_code"
            :label="`${factory.factory_code} - ${factory.factory_name}`"
            :value="factory.factory_code"
          />
        </ElSelect>
        <ElSelect
          v-model="selectedMonths"
          multiple
          collapse-tags
          collapse-tags-tooltip
          clearable
          filterable
          placeholder="Month"
        >
          <ElOption v-for="month in filterOptions.months" :key="month" :label="month" :value="month" />
        </ElSelect>
        <ElButton class="filter-search" type="primary" size="small" :icon="Search" native-type="submit">
          查询
        </ElButton>
        <ElButton text size="small" @click="resetFilters">重置</ElButton>
      </form>
    </template>

    <div v-loading="loading || filtersLoading" class="spreadsheet-frame oc-available-frame">
      <div class="oc-available-contextbar">
        <span>{{ activeView === 'detail' ? '工厂产能明细' : '月份汇总' }}</span>
        <span class="oc-unit-note">Unit: K（数据库按 pcs 保存）</span>
      </div>

      <div v-if="activeView === 'detail'" class="oc-status-toolbar">
        <span>已选 {{ selectedRows.length }} 行</span>
        <ElSelect
          v-model="selectedBulkPack"
          class="oc-status-toolbar__pack"
          :disabled="!canMutateStatus"
          filterable
          clearable
          placeholder="选择 Pack"
        >
          <ElOption v-for="pack in displayPacks" :key="pack" :label="pack" :value="pack" />
        </ElSelect>
        <ElButton type="success" plain :disabled="!canApplySelectedStatus" :loading="statusSaving" @click="applySelectedStatus('Y')">
          设为 Y
        </ElButton>
        <ElButton type="warning" plain :disabled="!canApplySelectedStatus" :loading="statusSaving" @click="applySelectedStatus('N')">
          设为 N
        </ElButton>
        <ElButton :disabled="!canApplySelectedStatus" :loading="statusSaving" @click="applySelectedStatus(null)">
          恢复默认
        </ElButton>
      </div>

      <div class="oc-available-grid oc-table-frame--batch">
        <ElTable
          v-if="activeView === 'detail'"
          :data="pagedDetails"
          :row-key="rowKey"
          :default-sort="{ prop: 'factory_code', order: 'ascending' }"
          class="workbook-data-table"
          border
          height="100%"
          empty-text="当前筛选条件下暂无 OC 数据"
          @selection-change="handleSelectionChange"
          @sort-change="handleSortChange"
        >
          <ElTableColumn type="selection" width="48" fixed />
          <ElTableColumn type="index" :index="tableRowIndex" label="#" width="54" fixed align="center" />
          <ElTableColumn prop="factory_code" label="Factory Code" width="125" fixed sortable="custom" />
          <ElTableColumn prop="factory_name" label="Factory" min-width="160" fixed sortable="custom" show-overflow-tooltip />
          <ElTableColumn prop="month" label="Month" width="100" fixed sortable="custom" />
          <ElTableColumn prop="capacity_value" label="Factory OC" width="130" align="right" sortable="custom">
            <template #default="scope">{{ formatQuantityInK(scope.row.capacity_value) }}</template>
          </ElTableColumn>
          <ElTableColumn prop="existing_order_quantity" label="Existing Order Qtty" width="185" align="right" sortable="custom">
            <template #default="scope">{{ formatQuantityInK(scope.row.existing_order_quantity) }}</template>
          </ElTableColumn>
          <ElTableColumn prop="planned_total_order" label="Planned Total Order" width="180" align="right" sortable="custom">
            <template #default="scope">{{ formatQuantityInK(scope.row.planned_total_order) }}</template>
          </ElTableColumn>
          <ElTableColumn prop="oc_available" label="OC available" width="155" align="right" sortable="custom">
            <template #default="scope">
              <span :class="availableClass(scope.row.oc_available)">{{ formatQuantityInK(scope.row.oc_available) }}</span>
            </template>
          </ElTableColumn>
          <ElTableColumn v-for="pack in displayPacks" :key="pack" :label="pack" align="center">
            <ElTableColumn label="Forecast" width="115" align="right">
              <template #default="scope">{{ formatQuantityInK(scope.row.packs[pack]?.forecast_quantity) }}</template>
            </ElTableColumn>
            <ElTableColumn label="Existing Order Qtty" width="170" align="right">
              <template #default="scope">{{ formatQuantityInK(scope.row.packs[pack]?.existing_quantity) }}</template>
            </ElTableColumn>
            <ElTableColumn label="Y/N" width="170" align="center">
              <template #header>
                <div class="oc-status-header">
                  <span>Y/N</span>
                  <ElDropdown
                    :disabled="!canMutateStatus"
                    trigger="click"
                    @command="(status: 'Y' | 'N' | null) => applyStatus(pack, status, 'filtered')"
                  >
                    <ElButton text :icon="MoreFilled" :disabled="!canMutateStatus" :aria-label="`${pack} 批量状态`" />
                    <template #dropdown>
                      <ElDropdownMenu>
                        <ElDropdownItem command="Y">批量设为 Y</ElDropdownItem>
                        <ElDropdownItem command="N">批量设为 N</ElDropdownItem>
                        <ElDropdownItem :command="null" divided>恢复默认</ElDropdownItem>
                      </ElDropdownMenu>
                    </template>
                  </ElDropdown>
                </div>
              </template>
              <template #default="scope">
                <div class="oc-status-cell-actions">
                  <ElSelect
                    class="oc-status-select"
                    :model-value="scope.row.packs[pack]?.status"
                    :disabled="!canMutateStatus"
                    clearable
                    placeholder="默认"
                    @change="(value: unknown) => applyCellStatus(scope.row, pack, normalizeStatus(value))"
                  >
                    <ElOption label="Y" value="Y" />
                    <ElOption label="N" value="N" />
                  </ElSelect>
                  <ElButton
                    circle
                    text
                    :icon="RefreshLeft"
                    :disabled="!canMutateStatus"
                    :aria-label="`${scope.row.factory_code} / ${scope.row.month} / ${pack} 恢复默认`"
                    title="恢复默认"
                    @click="applyCellStatus(scope.row, pack, null)"
                  />
                </div>
              </template>
            </ElTableColumn>
          </ElTableColumn>
        </ElTable>

        <ElTable
          v-else-if="hasSummaryFactorySelection"
          :data="filteredSummaryRows"
          :span-method="summarySpanMethod"
          :row-key="summaryRowKey"
          class="workbook-data-table oc-summary-table"
          border
          height="100%"
          empty-text="当前筛选条件下暂无汇总数据"
        >
          <ElTableColumn prop="factoryLabel" label="Factory" min-width="210" fixed align="center" />
          <ElTableColumn prop="month" label="Month" width="130" fixed />
          <ElTableColumn label="Factory OC" min-width="140" align="right">
            <template #default="scope">{{ formatQuantityInK(scope.row.capacity_value) }}</template>
          </ElTableColumn>
          <ElTableColumn label="Existing Order Qtty" min-width="185" align="right">
            <template #default="scope">{{ formatQuantityInK(scope.row.existing_order_quantity) }}</template>
          </ElTableColumn>
          <ElTableColumn label="Planned Total Order" min-width="185" align="right">
            <template #default="scope">{{ formatQuantityInK(scope.row.planned_total_order) }}</template>
          </ElTableColumn>
          <ElTableColumn label="OC available" min-width="170" align="right">
            <template #default="scope">
              <span :class="availableClass(scope.row.oc_available)">{{ formatQuantityInK(scope.row.oc_available) }}</span>
            </template>
          </ElTableColumn>
        </ElTable>
        <ElEmpty v-else description="请先选择需要汇总的工厂" />
      </div>

      <OcWorkbookTabs
        active="oc-available"
        :show-selection="false"
        :total-text="activeView === 'detail' ? `共 ${filteredDetails.length} 行` : `共 ${filteredSummaryRows.length} 行`"
      />
    </div>

    <div v-if="activeView === 'detail'" class="workbook-pagination">
      <ElPagination
        v-model:current-page="page"
        v-model:page-size="pageSize"
        :total="activeTotal"
        :page-sizes="[20, 50, 100, 200]"
        layout="total, sizes, prev, pager, next"
        @size-change="handlePageSizeChange"
      />
    </div>
  </OcWorkbookShell>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  CopyDocument,
  Download,
  FullScreen,
  MoreFilled,
  Refresh,
  RefreshLeft,
  Search,
  Upload,
  WarningFilled,
} from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'

import OcWorkbookAppearancePopover from '../../features/oc/components/OcWorkbookAppearancePopover.vue'
import OcWorkbookShell from '../../features/oc/components/OcWorkbookShell.vue'
import OcWorkbookTabs from '../../features/oc/components/OcWorkbookTabs.vue'
import { useWorkbookAppearance, type WorkbookAppearance } from '../../features/oc/components/workbookAppearance'
import { formatQuantityInK } from '../../features/oc/ocFormatters'
import type { OcDetailRow, OcSortBy, OcSortOrder } from '../../features/oc/ocTypes'
import '../database-all-styles/database-all-styles.scss'
import './oc-available-workbook.scss'
import {
  buildOcSummaryDisplayRows,
  filterOcSummaryDisplayRows,
  getSummaryFactorySpan,
  type OcSummaryDisplayRow,
} from './ocSummaryTable'
import { useSophiaOcAvailable } from './useSophiaOcAvailable'

const releaseInput = ref<HTMLInputElement | null>(null)
const matrixSearch = ref('')
const page = ref(1)
const pageSize = ref(50)
const { appearance, appearanceStyle } = useWorkbookAppearance('tos:oc:available:appearance')

const {
  year,
  selectedSeasons,
  selectedPacks,
  selectedFactoryCodes,
  selectedMonths,
  selectedRows,
  selectedBulkPack,
  filterOptions,
  yearOptions,
  packOptions,
  displayPacks,
  matrix,
  appliedFactoryCodes,
  activeView,
  loading,
  filtersLoading,
  canMutateStatus,
  statusSaving,
  importing,
  exportingDetail,
  exportingSummary,
  errorMessage,
  loadMatrix,
  refreshFiltersAndMatrix,
  handleYearChange,
  handleSeasonChange,
  resetFilters,
  applyStatus,
  applyCellStatus,
  changeSort,
  exportView,
  importRelease,
  availableClass,
  warningLabel,
  rowKey,
} = useSophiaOcAvailable({
  confirmStatusChange: async ({ cellCount, pack, status }) => {
    try {
      await ElMessageBox.confirm(
        `确认将 ${pack} 的 ${cellCount} 个单元格设置为 ${status ?? '默认状态'}？`,
        '确认状态更新',
        {
          type: 'warning',
          confirmButtonText: '确认更新',
          cancelButtonText: '取消',
        },
      )
      return true
    } catch {
      return false
    }
  },
  notifySuccess: (message) => ElMessage.success(message),
  notifyError: (message) => ElMessage.error(message),
})

const filteredDetails = computed(() => {
  const term = matrixSearch.value.trim().toLocaleLowerCase()
  if (!term) return matrix.value.details
  return matrix.value.details.filter((row) => {
    const packText = Object.keys(row.packs).join(' ')
    return `${row.factory_code} ${row.factory_name} ${row.month} ${packText}`
      .toLocaleLowerCase()
      .includes(term)
  })
})

const hasSummaryFactorySelection = computed(() => appliedFactoryCodes.value.length > 0)
const summaryRows = computed(() => buildOcSummaryDisplayRows(
  matrix.value.details,
  matrix.value.summary,
  appliedFactoryCodes.value,
))
const filteredSummaryRows = computed(() => filterOcSummaryDisplayRows(
  summaryRows.value,
  matrixSearch.value,
))

const pagedDetails = computed(() => {
  const start = (page.value - 1) * pageSize.value
  return filteredDetails.value.slice(start, start + pageSize.value)
})

const activeTotal = computed(() => (
  activeView.value === 'detail' ? filteredDetails.value.length : filteredSummaryRows.value.length
))
const canApplySelectedStatus = computed(
  () => canMutateStatus.value && selectedRows.value.length > 0 && selectedBulkPack.value.length > 0,
)
const selectedRangeLabel = computed(() => {
  const count = activeView.value === 'detail' ? filteredDetails.value.length : filteredSummaryRows.value.length
  return count ? `A1:${activeView.value === 'detail' ? 'H' : 'F'}${count}` : 'A1'
})

const sortFieldMap: Record<string, OcSortBy> = {
  factory_code: 'factory_code',
  factory_name: 'factory_name',
  month: 'month',
  capacity_value: 'capacity_value',
  existing_order_quantity: 'existing_order_quantity',
  planned_total_order: 'planned_total_order',
  oc_available: 'oc_available',
}

function updateAppearance(value: WorkbookAppearance): void {
  Object.assign(appearance, value)
}

function updateMatrixSearch(value: string): void {
  matrixSearch.value = value
  page.value = 1
}

function tableRowIndex(index: number): number {
  return (page.value - 1) * pageSize.value + index + 1
}

function handlePageSizeChange(): void {
  page.value = 1
}

function summarySpanMethod({ rowIndex, columnIndex }: { rowIndex: number; columnIndex: number }): [number, number] {
  return getSummaryFactorySpan(filteredSummaryRows.value, rowIndex, columnIndex)
}

function summaryRowKey(row: OcSummaryDisplayRow): string {
  return `${row.groupKey}-${row.month}`
}

async function submitFilters(): Promise<void> {
  page.value = 1
  await loadMatrix()
}

function handleSelectionChange(rows: OcDetailRow[]): void {
  selectedRows.value = rows
}

async function handleSortChange(sort: {
  prop?: string
  order?: 'ascending' | 'descending' | null
}): Promise<void> {
  page.value = 1
  if (!sort.order) {
    await changeSort('factory_code', 'asc')
    return
  }
  const sortBy = sortFieldMap[sort.prop ?? ''] ?? 'factory_code'
  const sortOrder: OcSortOrder = sort.order === 'descending' ? 'desc' : 'asc'
  await changeSort(sortBy, sortOrder)
}

function normalizeStatus(value: unknown): 'Y' | 'N' | null {
  return value === 'Y' || value === 'N' ? value : null
}

async function applySelectedStatus(status: 'Y' | 'N' | null): Promise<void> {
  if (!selectedBulkPack.value) return
  await applyStatus(selectedBulkPack.value, status, 'selected')
}

function selectReleaseFile(): void {
  releaseInput.value?.click()
}

async function handleReleaseFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) await importRelease(file)
}

async function copyCurrentView(): Promise<void> {
  if (activeView.value === 'summary' && !hasSummaryFactorySelection.value) {
    ElMessage.info('请先选择需要汇总的工厂。')
    return
  }
  const text = activeView.value === 'detail' ? detailClipboardText() : summaryClipboardText()
  try {
    await navigator.clipboard.writeText(text)
    ElMessage.success(`已复制${activeView.value === 'detail' ? '明细' : '汇总'}视图，共 ${activeTotal.value} 行。`)
  } catch {
    ElMessage.error('复制失败，请使用导出功能下载结果。')
  }
}

function detailClipboardText(): string {
  const headers = [
    'Factory Code',
    'Factory',
    'Month',
    'Factory OC',
    'Existing Order Qtty',
    'Planned Total Order',
    'OC available',
  ]
  displayPacks.value.forEach((pack) => headers.push(`${pack} Forecast`, `${pack} Existing Order Qtty`, `${pack} Y/N`))
  const lines = filteredDetails.value.map((row) => {
    const values = [
      row.factory_code,
      row.factory_name,
      row.month,
      formatQuantityInK(row.capacity_value),
      formatQuantityInK(row.existing_order_quantity),
      formatQuantityInK(row.planned_total_order),
      formatQuantityInK(row.oc_available),
    ]
    displayPacks.value.forEach((pack) => {
      const metrics = row.packs[pack]
      values.push(
        formatQuantityInK(metrics?.forecast_quantity),
        formatQuantityInK(metrics?.existing_quantity),
        metrics?.status ?? 'N',
      )
    })
    return values.join('\t')
  })
  return [headers.join('\t'), ...lines].join('\n')
}

function summaryClipboardText(): string {
  const headers = [
    'Factory',
    'Month',
    'Factory OC',
    'Existing Order Qtty',
    'Planned Total Order',
    'OC available',
  ]
  const lines = filteredSummaryRows.value.map((row) => [
    row.factoryLabel,
    row.month,
    formatQuantityInK(row.capacity_value),
    formatQuantityInK(row.existing_order_quantity),
    formatQuantityInK(row.planned_total_order),
    formatQuantityInK(row.oc_available),
  ].join('\t'))
  return [headers.join('\t'), ...lines].join('\n')
}

watch(activeView, () => {
  page.value = 1
  selectedRows.value = []
})
</script>
