<template>
  <section class="oc-page">
    <header class="oc-page__header">
      <div class="oc-page__title">
        <h1>OC Available</h1>
        <p>{{ matrix.details.length }} 个工厂月份</p>
      </div>
      <div class="oc-page__actions">
        <ElButton :icon="Upload" :loading="importing" @click="selectReleaseFile">导入 Release</ElButton>
        <ElButton :icon="Download" :loading="exportingDetail" @click="exportView('detail')">导出明细</ElButton>
        <ElButton :icon="Download" :loading="exportingSummary" @click="exportView('summary')">导出汇总</ElButton>
        <input
          ref="releaseInput"
          class="oc-page__file-input"
          type="file"
          accept=".xlsx"
          @change="handleReleaseFile"
        />
      </div>
    </header>

    <form class="oc-filters" @submit.prevent="loadMatrix">
      <ElSelect
        v-model="year"
        class="oc-filter"
        filterable
        placeholder="Year"
        @change="handleYearChange"
      >
        <ElOption v-for="option in yearOptions" :key="option" :label="option" :value="option" />
      </ElSelect>
      <ElSelect
        v-model="selectedSeasons"
        class="oc-filter--wide"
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
        class="oc-filter--wide"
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
          :label="pack.pack"
          :value="pack.pack"
        />
      </ElSelect>
      <ElSelect
        v-model="selectedFactoryCodes"
        class="oc-filter--wide"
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
        class="oc-filter--wide"
        multiple
        collapse-tags
        collapse-tags-tooltip
        clearable
        filterable
        placeholder="Month"
      >
        <ElOption v-for="month in filterOptions.months" :key="month" :label="month" :value="month" />
      </ElSelect>
      <ElButton type="primary" native-type="submit" :icon="Search">查询</ElButton>
      <ElButton @click="resetFilters">重置</ElButton>
      <ElButton circle :icon="Refresh" title="刷新" @click="refreshFiltersAndMatrix" />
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
      v-if="matrix.warnings.length"
      class="oc-page__alert"
      type="warning"
      title="部分数据需要处理"
      show-icon
      :closable="false"
    >
      <ul class="oc-warning-list">
        <li v-for="(warning, index) in matrix.warnings" :key="`${warning.code}-${index}`">
          {{ warningLabel(warning) }}
        </li>
      </ul>
    </ElAlert>

    <div class="oc-viewbar">
      <ElRadioGroup v-model="activeView">
        <ElRadioButton value="detail">明细</ElRadioButton>
        <ElRadioButton value="summary">汇总</ElRadioButton>
      </ElRadioGroup>
      <span class="oc-unit-note">Unit: K</span>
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
      <ElButton
        type="success"
        plain
        :disabled="!canApplySelectedStatus"
        :loading="statusSaving"
        @click="applySelectedStatus('Y')"
      >
        设为 Y
      </ElButton>
      <ElButton
        type="warning"
        plain
        :disabled="!canApplySelectedStatus"
        :loading="statusSaving"
        @click="applySelectedStatus('N')"
      >
        设为 N
      </ElButton>
      <ElButton
        :disabled="!canApplySelectedStatus"
        :loading="statusSaving"
        @click="applySelectedStatus(null)"
      >
        恢复默认
      </ElButton>
    </div>

    <div v-if="activeView === 'detail'" class="oc-table-frame oc-table-frame--batch">
      <ElTable
        v-loading="loading || filtersLoading"
        :data="matrix.details"
        :row-key="rowKey"
        :default-sort="{ prop: 'factory_code', order: 'ascending' }"
        border
        stripe
        height="calc(100vh - 410px)"
        empty-text="当前筛选条件下暂无 OC 数据"
        @selection-change="handleSelectionChange"
        @sort-change="handleSortChange"
      >
        <ElTableColumn type="selection" width="48" fixed />
        <ElTableColumn prop="factory_code" label="Factory Code" width="125" fixed sortable="custom" />
        <ElTableColumn
          prop="factory_name"
          label="Factory"
          min-width="170"
          fixed
          sortable="custom"
          show-overflow-tooltip
        />
        <ElTableColumn prop="month" label="Month" width="100" fixed sortable="custom" />
        <ElTableColumn prop="capacity_value" label="OC" width="110" align="right" sortable="custom">
          <template #default="scope">{{ formatQuantityInK(scope.row.capacity_value) }}</template>
        </ElTableColumn>
        <ElTableColumn
          prop="existing_order_quantity"
          label="Existing Order Qtty"
          width="175"
          align="right"
          sortable="custom"
        >
          <template #default="scope">{{ formatQuantityInK(scope.row.existing_order_quantity) }}</template>
        </ElTableColumn>
        <ElTableColumn
          prop="planned_total_order"
          label="Planned Total Order"
          width="170"
          align="right"
          sortable="custom"
        >
          <template #default="scope">{{ formatQuantityInK(scope.row.planned_total_order) }}</template>
        </ElTableColumn>
        <ElTableColumn
          prop="oc_available"
          label="OC available"
          width="150"
          align="right"
          sortable="custom"
        >
          <template #default="scope">
            <span :class="availableClass(scope.row.oc_available)">
              {{ formatQuantityInK(scope.row.oc_available) }}
            </span>
          </template>
        </ElTableColumn>
        <ElTableColumn v-for="pack in displayPacks" :key="pack" :label="pack" align="center">
          <ElTableColumn label="Forecast" width="115" align="right">
            <template #default="scope">
              {{ formatQuantityInK(scope.row.packs[pack]?.forecast_quantity) }}
            </template>
          </ElTableColumn>
          <ElTableColumn label="Y/N" width="148" align="center">
            <template #header>
              <div class="oc-status-header">
                <span>Y/N</span>
                <ElDropdown
                  :disabled="!canMutateStatus"
                  trigger="click"
                  @command="(status: 'Y' | 'N' | null) => applyStatus(pack, status, 'filtered')"
                >
                  <ElButton
                    text
                    :icon="MoreFilled"
                    :disabled="!canMutateStatus"
                    :aria-label="`${pack} 批量状态`"
                  />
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
    </div>

    <div v-else class="oc-table-frame">
      <ElTable
        v-loading="loading || filtersLoading"
        :data="matrix.summary"
        row-key="month"
        border
        stripe
        height="calc(100vh - 360px)"
        empty-text="当前筛选条件下暂无汇总数据"
      >
        <ElTableColumn prop="month" label="Month" width="120" fixed />
        <ElTableColumn label="Factories" min-width="280" show-overflow-tooltip>
          <template #default="scope">{{ formatSummaryFactories(scope.row) }}</template>
        </ElTableColumn>
        <ElTableColumn label="OC" min-width="120" align="right">
          <template #default="scope">{{ formatQuantityInK(scope.row.capacity_value) }}</template>
        </ElTableColumn>
        <ElTableColumn label="Existing Order Qtty" min-width="175" align="right">
          <template #default="scope">{{ formatQuantityInK(scope.row.existing_order_quantity) }}</template>
        </ElTableColumn>
        <ElTableColumn label="Planned Total Order" min-width="170" align="right">
          <template #default="scope">{{ formatQuantityInK(scope.row.planned_total_order) }}</template>
        </ElTableColumn>
        <ElTableColumn label="OC available" min-width="150" align="right">
          <template #default="scope">
            <span :class="availableClass(scope.row.oc_available)">
              {{ formatQuantityInK(scope.row.oc_available) }}
            </span>
          </template>
        </ElTableColumn>
      </ElTable>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { Download, MoreFilled, Refresh, RefreshLeft, Search, Upload } from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'

import { formatQuantityInK } from '../../features/oc/ocFormatters'
import type { OcDetailRow, OcSortBy, OcSortOrder } from '../../features/oc/ocTypes'
import '../../features/oc/oc-page.scss'
import { useSophiaOcAvailable } from './useSophiaOcAvailable'

const releaseInput = ref<HTMLInputElement | null>(null)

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
  formatSummaryFactories,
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

const canApplySelectedStatus = computed(
  () => canMutateStatus.value
    && selectedRows.value.length > 0
    && selectedBulkPack.value.length > 0,
)

const sortFieldMap: Record<string, OcSortBy> = {
  factory_code: 'factory_code',
  factory_name: 'factory_name',
  month: 'month',
  capacity_value: 'capacity_value',
  existing_order_quantity: 'existing_order_quantity',
  planned_total_order: 'planned_total_order',
  oc_available: 'oc_available',
}

function handleSelectionChange(rows: OcDetailRow[]): void {
  selectedRows.value = rows
}

async function handleSortChange(sort: {
  prop?: string
  order?: 'ascending' | 'descending' | null
}): Promise<void> {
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
</script>
