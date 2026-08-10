<template>
  <OcWorkbookShell
    title="OC Available"
    :subtitle="`${matrix.details.length} 个工厂月份 · ${matrix.packs.length} 个 Pack`"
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
        <ElButton text size="small" :icon="Refresh" :loading="loading" @click="loadMatrix">刷新</ElButton>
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
        <ElButton text size="small" :icon="Upload" :loading="importing" @click="selectReleaseFile">导入 Release</ElButton>
        <ElButton text size="small" :icon="CopyDocument" @click="copyCurrentView">复制当前视图</ElButton>
        <ElButton text size="small" :icon="Download" :loading="exportingDetail" @click="exportView('detail')">导出明细</ElButton>
        <ElButton text size="small" :icon="Download" :loading="exportingSummary" @click="exportView('summary')">导出汇总</ElButton>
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
      <form class="workbook-filters oc-available-filters" @submit.prevent="loadMatrix">
        <ElSelect v-model="year" placeholder="Year" @change="handleYearChange">
          <ElOption v-for="option in yearOptions" :key="option" :label="option" :value="option" />
        </ElSelect>
        <ElSelect
          v-model="selectedFactories"
          multiple
          collapse-tags
          collapse-tags-tooltip
          clearable
          filterable
          placeholder="Factory"
          @change="loadMatrix"
        >
          <ElOption
            v-for="factory in filterOptions.factories"
            :key="factory.factory_code"
            :label="`${factory.factory_code} · ${factory.factory_name}`"
            :value="factory.factory_code"
          />
        </ElSelect>
        <ElSelect
          v-model="selectedPacks"
          multiple
          collapse-tags
          collapse-tags-tooltip
          clearable
          filterable
          placeholder="Pack"
          @change="loadMatrix"
        >
          <ElOption
            v-for="pack in filterOptions.packs"
            :key="pack"
            :label="packOptionLabel(pack)"
            :value="pack"
          />
        </ElSelect>
        <ElSelect
          v-model="selectedMonths"
          multiple
          collapse-tags
          clearable
          placeholder="Month"
          @change="handleMonthChange"
        >
          <ElOption v-for="month in availableMonths" :key="month" :label="month" :value="month" />
        </ElSelect>
        <ElButton class="filter-search" type="primary" size="small" :icon="Search" native-type="submit">筛选</ElButton>
        <ElButton text size="small" @click="resetFilters">重置</ElButton>
      </form>
    </template>

    <div v-loading="loading" class="spreadsheet-frame oc-available-frame">
      <div class="oc-available-contextbar">
        <span>{{ activeView === 'detail' ? '工厂产能明细' : '月份汇总' }}</span>
        <span class="oc-unit-note">单位：千件（K pcs，数据库按 pcs 保存）</span>
      </div>

      <div class="oc-available-grid">
        <ElTable
          v-if="activeView === 'detail'"
          :data="pagedDetails"
          :row-key="rowKey"
          class="workbook-data-table"
          border
          height="100%"
          empty-text="当前筛选条件下暂无 OC 数据"
        >
          <ElTableColumn type="index" :index="tableRowIndex" label="#" width="54" fixed align="center" />
          <ElTableColumn prop="factory_code" label="Factory Code" width="125" fixed />
          <ElTableColumn prop="factory_name" label="Factory" min-width="160" fixed show-overflow-tooltip />
          <ElTableColumn prop="month" label="Month" width="100" fixed />
          <ElTableColumn label="OC (K pcs)" width="120" align="right">
            <template #default="scope">{{ formatQuantityInK(scope.row.capacity_value) }}</template>
          </ElTableColumn>
          <ElTableColumn label="Existing (K pcs)" width="135" align="right">
            <template #default="scope">{{ formatQuantityInK(scope.row.existing_order_quantity) }}</template>
          </ElTableColumn>
          <ElTableColumn label="Planned (K pcs)" width="135" align="right">
            <template #default="scope">{{ formatQuantityInK(scope.row.planned_total_order) }}</template>
          </ElTableColumn>
          <ElTableColumn label="Available (K pcs)" width="140" align="right">
            <template #default="scope">
              <span :class="availableClass(scope.row.oc_available)">{{ formatQuantityInK(scope.row.oc_available) }}</span>
            </template>
          </ElTableColumn>
          <ElTableColumn v-for="pack in matrix.packs" :key="pack" min-width="210">
            <template #header>
              <div class="oc-pack-heading">
                <span :title="pack">{{ pack }}</span>
                <div class="oc-pack-heading__actions" aria-label="整列设置下单状态">
                  <button type="button" :disabled="isPackStatusSaving(pack)" @click.stop="changePackStatus(pack, 'Y')">全 Y</button>
                  <button type="button" :disabled="isPackStatusSaving(pack)" @click.stop="changePackStatus(pack, 'N')">全 N</button>
                </div>
              </div>
            </template>
            <template #default="scope">
              <div class="oc-pack-metric">
                <div>
                  <strong>{{ formatQuantityInK(scope.row.packs[pack]?.forecast_quantity) }}</strong>
                  <small>FC · 已下 {{ formatQuantityInK(scope.row.packs[pack]?.existing_quantity) }}</small>
                </div>
                <ElSelect
                  class="oc-status-select"
                  :model-value="scope.row.packs[pack]?.status || 'N'"
                  :loading="isStatusSaving(scope.row, pack)"
                  @change="(value: string) => changeStatus(scope.row, pack, value)"
                >
                  <ElOption label="Y" value="Y" />
                  <ElOption label="N" value="N" />
                </ElSelect>
              </div>
            </template>
          </ElTableColumn>
        </ElTable>

        <ElTable
          v-else
          :data="pagedSummary"
          row-key="month"
          class="workbook-data-table"
          border
          height="100%"
          empty-text="当前筛选条件下暂无汇总数据"
        >
          <ElTableColumn type="index" :index="tableRowIndex" label="#" width="54" fixed align="center" />
          <ElTableColumn prop="month" label="Month" width="130" fixed />
          <ElTableColumn label="Factories" min-width="250">
            <template #default="scope">{{ summaryFactories(scope.row) }}</template>
          </ElTableColumn>
          <ElTableColumn label="OC (K pcs)" min-width="140" align="right">
            <template #default="scope">{{ formatQuantityInK(scope.row.capacity_value) }}</template>
          </ElTableColumn>
          <ElTableColumn label="Existing Order (K pcs)" min-width="185" align="right">
            <template #default="scope">{{ formatQuantityInK(scope.row.existing_order_quantity) }}</template>
          </ElTableColumn>
          <ElTableColumn label="Planned Total (K pcs)" min-width="185" align="right">
            <template #default="scope">{{ formatQuantityInK(scope.row.planned_total_order) }}</template>
          </ElTableColumn>
          <ElTableColumn label="OC Available (K pcs)" min-width="185" align="right">
            <template #default="scope">
              <span :class="availableClass(scope.row.oc_available)">{{ formatQuantityInK(scope.row.oc_available) }}</span>
            </template>
          </ElTableColumn>
        </ElTable>
      </div>

      <OcWorkbookTabs
        active="oc-available"
        :show-selection="false"
        :total-text="activeView === 'detail' ? `共 ${filteredDetails.length} 行` : `共 ${filteredSummary.length} 行`"
      />
    </div>

    <div class="workbook-pagination">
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
import { computed, onMounted, ref, watch } from 'vue'
import { CopyDocument, Download, FullScreen, Refresh, Search, Upload, WarningFilled } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'

import OcWorkbookShell from '../../features/oc/components/OcWorkbookShell.vue'
import OcWorkbookTabs from '../../features/oc/components/OcWorkbookTabs.vue'
import OcWorkbookAppearancePopover from '../../features/oc/components/OcWorkbookAppearancePopover.vue'
import { useWorkbookAppearance, type WorkbookAppearance } from '../../features/oc/components/workbookAppearance'
import {
  exportOcMatrix,
  getOcFilters,
  getOcMatrix,
  importReleaseOrders,
  saveStatusOverride,
  saveStatusOverridesBatch,
} from '../../features/oc/ocApi'
import { formatQuantityInK, parseQuantity } from '../../features/oc/ocFormatters'
import type {
  OcDetailRow,
  OcFiltersResponse,
  OcMatrixResponse,
  OcQuery,
  OcSummaryRow,
  OcWarning,
} from '../../features/oc/ocTypes'
import { readErrorMessage } from '../../shared/api/backendClient'
import '../database-all-styles/database-all-styles.scss'
import './oc-available-workbook.scss'

const currentYear = new Date().getFullYear()
const yearOptions = computed(() => Array.from({ length: 8 }, (_, index) => currentYear - 2 + index))
const year = ref(currentYear)
const selectedFactories = ref<string[]>([])
const selectedPacks = ref<string[]>([])
const selectedMonths = ref<string[]>([])
const matrixSearch = ref('')
const page = ref(1)
const pageSize = ref(50)
const filterOptions = ref<OcFiltersResponse>({
  year: currentYear,
  factories: [],
  packs: [],
  pack_options: [],
  default_packs: [],
  seasons: [],
})
const matrix = ref<OcMatrixResponse>({ year: currentYear, packs: [], details: [], summary: [], warnings: [] })
const activeView = ref<'detail' | 'summary'>('detail')
const loading = ref(false)
const importing = ref(false)
const exportingDetail = ref(false)
const exportingSummary = ref(false)
const errorMessage = ref('')
const releaseInput = ref<HTMLInputElement | null>(null)
const savingStatusKeys = ref<Set<string>>(new Set())
const savingPackKeys = ref<Set<string>>(new Set())
const { appearance, appearanceStyle } = useWorkbookAppearance('tos:oc:available:appearance')

const availableMonths = computed(() => [...new Set([
  ...matrix.value.details.map((row) => row.month),
  ...matrix.value.summary.map((row) => row.month),
])].sort())

const filteredDetails = computed(() => {
  const term = matrixSearch.value.trim().toLowerCase()
  return matrix.value.details.filter((row) => {
    if (selectedMonths.value.length && !selectedMonths.value.includes(row.month)) return false
    if (!term) return true
    const packText = Object.keys(row.packs || {}).join(' ')
    return `${row.factory_code} ${row.factory_name} ${row.month} ${packText}`.toLowerCase().includes(term)
  })
})

const filteredSummary = computed(() => {
  const term = matrixSearch.value.trim().toLowerCase()
  return matrix.value.summary.filter((row) => {
    if (selectedMonths.value.length && !selectedMonths.value.includes(row.month)) return false
    return !term || `${row.month} ${summaryFactories(row)}`.toLowerCase().includes(term)
  })
})

const activeTotal = computed(() => activeView.value === 'detail' ? filteredDetails.value.length : filteredSummary.value.length)
const pagedDetails = computed(() => {
  const start = (page.value - 1) * pageSize.value
  return filteredDetails.value.slice(start, start + pageSize.value)
})
const pagedSummary = computed(() => {
  const start = (page.value - 1) * pageSize.value
  return filteredSummary.value.slice(start, start + pageSize.value)
})

const selectedRangeLabel = computed(() => {
  const count = activeView.value === 'detail' ? filteredDetails.value.length : filteredSummary.value.length
  return count ? `A1:${activeView.value === 'detail' ? 'H' : 'G'}${count}` : 'A1'
})

function tableRowIndex(index: number): number {
  return (page.value - 1) * pageSize.value + index + 1
}

function query(): OcQuery {
  return {
    year: year.value,
    factoryCodes: selectedFactories.value,
    packs: selectedPacks.value,
    months: selectedMonths.value,
  }
}

function updateMatrixSearch(value: string): void {
  matrixSearch.value = value
  page.value = 1
}

function handlePageSizeChange(): void {
  page.value = 1
}

function handleMonthChange(): void {
  page.value = 1
}

async function loadFilters(resetPacks = false): Promise<void> {
  try {
    filterOptions.value = await getOcFilters(year.value)
    if (resetPacks || selectedPacks.value.length === 0) {
      selectedPacks.value = [...filterOptions.value.default_packs]
    }
  } catch (error) {
    errorMessage.value = readErrorMessage(error, 'OC 筛选项加载失败。')
    filterOptions.value = {
      year: year.value,
      factories: [],
      packs: [],
      pack_options: [],
      default_packs: [],
      seasons: [],
    }
  }
}

async function loadMatrix(): Promise<void> {
  page.value = 1
  loading.value = true
  errorMessage.value = ''
  try {
    matrix.value = await getOcMatrix(query())
  } catch (error) {
    errorMessage.value = readErrorMessage(error, 'OC Available 计算失败。')
    matrix.value = { year: year.value, packs: selectedPacks.value, details: [], summary: [], warnings: [] }
  } finally {
    loading.value = false
  }
}

async function handleYearChange(): Promise<void> {
  selectedFactories.value = []
  selectedPacks.value = []
  selectedMonths.value = []
  await loadFilters(true)
  await loadMatrix()
}

async function resetFilters(): Promise<void> {
  selectedFactories.value = []
  selectedPacks.value = [...filterOptions.value.default_packs]
  selectedMonths.value = []
  matrixSearch.value = ''
  await loadMatrix()
}

function rowKey(row: OcDetailRow): string {
  return `${row.factory_code}-${row.month}`
}

function packOptionLabel(pack: string): string {
  const option = filterOptions.value.pack_options.find((item) => item.pack === pack)
  return option?.season ? `${pack} · ${option.season}` : pack
}

function updateAppearance(value: WorkbookAppearance): void {
  Object.assign(appearance, value)
}

function statusKey(row: OcDetailRow, pack: string): string {
  return `${row.factory_code}-${row.month}-${pack}`
}

function isStatusSaving(row: OcDetailRow, pack: string): boolean {
  return savingStatusKeys.value.has(statusKey(row, pack))
}

function isPackStatusSaving(pack: string): boolean {
  return savingPackKeys.value.has(pack)
}

async function changeStatus(row: OcDetailRow, pack: string, value: string): Promise<void> {
  if (value !== 'Y' && value !== 'N') return
  const key = statusKey(row, pack)
  savingStatusKeys.value = new Set([...savingStatusKeys.value, key])
  try {
    await saveStatusOverride({ factory_code: row.factory_code, order_month: row.month, pack, status: value })
    await loadMatrix()
    ElMessage.success(`${row.factory_code} / ${row.month} / ${pack} 已更新为 ${value}。`)
  } catch (error) {
    ElMessage.error(readErrorMessage(error, '状态更新失败。'))
  } finally {
    const next = new Set(savingStatusKeys.value)
    next.delete(key)
    savingStatusKeys.value = next
  }
}

async function changePackStatus(pack: string, value: 'Y' | 'N'): Promise<void> {
  const targets = filteredDetails.value
  if (!targets.length) {
    ElMessage.info('当前筛选条件下没有可以更新的工厂月份。')
    return
  }
  savingPackKeys.value = new Set([...savingPackKeys.value, pack])
  try {
    const result = await saveStatusOverridesBatch(targets.map((row) => ({
      factory_code: row.factory_code,
      order_month: row.month,
      pack,
      status: value,
    })))
    await loadMatrix()
    ElMessage.success(`${pack} 已批量设置为 ${value}，共更新 ${result.updated_count} 个工厂月份。`)
  } catch (error) {
    ElMessage.error(readErrorMessage(error, `${pack} 批量状态更新失败。`))
  } finally {
    const next = new Set(savingPackKeys.value)
    next.delete(pack)
    savingPackKeys.value = next
  }
}

async function copyCurrentView(): Promise<void> {
  const text = activeView.value === 'detail' ? detailClipboardText() : summaryClipboardText()
  try {
    await copyText(text)
    ElMessage.success(`已复制${activeView.value === 'detail' ? '明细' : '汇总'}视图，共 ${activeTotal.value} 行。`)
  } catch {
    ElMessage.error('复制失败，请使用导出功能下载结果。')
  }
}

function detailClipboardText(): string {
  const headers = ['Factory Code', 'Factory', 'Month', 'OC (K pcs)', 'Existing (K pcs)', 'Planned (K pcs)', 'Available (K pcs)']
  matrix.value.packs.forEach((pack) => headers.push(`${pack} FC`, `${pack} Existing`, `${pack} Status`))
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
    matrix.value.packs.forEach((pack) => {
      const item = row.packs[pack]
      values.push(
        formatQuantityInK(item?.forecast_quantity),
        formatQuantityInK(item?.existing_quantity),
        item?.status || 'N',
      )
    })
    return values.join('\t')
  })
  return [headers.join('\t'), ...lines].join('\n')
}

function summaryClipboardText(): string {
  const headers = ['Month', 'Factories', 'OC (K pcs)', 'Existing Order (K pcs)', 'Planned Total (K pcs)', 'OC Available (K pcs)']
  const lines = filteredSummary.value.map((row) => [
    row.month,
    summaryFactories(row),
    formatQuantityInK(row.capacity_value),
    formatQuantityInK(row.existing_order_quantity),
    formatQuantityInK(row.planned_total_order),
    formatQuantityInK(row.oc_available),
  ].join('\t'))
  return [headers.join('\t'), ...lines].join('\n')
}

async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text)
    return
  }
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.style.position = 'fixed'
  textarea.style.opacity = '0'
  document.body.appendChild(textarea)
  textarea.select()
  const copied = document.execCommand('copy')
  textarea.remove()
  if (!copied) throw new Error('copy failed')
}

function selectReleaseFile(): void {
  releaseInput.value?.click()
}

async function handleReleaseFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  importing.value = true
  try {
    const result = await importReleaseOrders(file)
    ElMessage.success(result.duplicate ? '该 Release 文件已导入。' : `Release 快照已更新，共 ${result.imported_count} 条。`)
    await loadMatrix()
  } catch (error) {
    ElMessage.error(readErrorMessage(error, 'Release 导入失败。'))
  } finally {
    importing.value = false
  }
}

async function exportView(view: 'detail' | 'summary'): Promise<void> {
  const loadingRef = view === 'detail' ? exportingDetail : exportingSummary
  loadingRef.value = true
  try {
    await exportOcMatrix(query(), view)
  } catch (error) {
    ElMessage.error(readErrorMessage(error, 'OC Available 导出失败。'))
  } finally {
    loadingRef.value = false
  }
}

function availableClass(value: OcDetailRow['oc_available']): string {
  const parsed = parseQuantity(value)
  if (parsed === null || parsed === 0) return ''
  return parsed < 0 ? 'oc-quantity--negative' : 'oc-quantity--positive'
}

function summaryFactories(row: OcSummaryRow): string {
  const factories = row.factories || []
  if (factories.length) return factories.map((factory) => `${factory.factory_code} · ${factory.factory_name}`).join('、')
  return row.factory_count ? `${row.factory_count} 个工厂` : '—'
}

function warningLabel(warning: OcWarning): string {
  if (warning.code === 'missing_capacity') return `${warning.factory_code || '未知工厂'} / ${warning.month || '未知月份'} 缺少 Factory OC。`
  if (warning.code === 'ambiguous_working_number') return `${warning.count || 0} 个 Working Number 匹配到多个工厂或 Pack：${warning.examples?.join(', ') || '无示例'}`
  if (warning.code === 'unmatched_working_number') return `${warning.count || 0} 个 Release Working Number 无法映射 All Styles：${warning.examples?.join(', ') || '无示例'}`
  return warning.code
}

onMounted(async () => {
  await loadFilters()
  await loadMatrix()
})

watch(activeView, () => {
  page.value = 1
})
</script>
