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
      <ElSelect v-model="year" class="oc-filter" placeholder="Year" @change="handleYearChange">
        <ElOption v-for="option in yearOptions" :key="option" :label="option" :value="option" />
      </ElSelect>
      <ElSelect
        v-model="selectedFactories"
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
          :label="`${factory.factory_code} · ${factory.factory_name}`"
          :value="factory.factory_code"
        />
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
          v-for="pack in filterOptions.packs"
          :key="pack.pack"
          :label="pack.pack"
          :value="pack.pack"
        />
      </ElSelect>
      <ElButton type="primary" native-type="submit" :icon="Search">查询</ElButton>
      <ElButton @click="resetFilters">重置</ElButton>
      <ElButton circle :icon="Refresh" title="刷新" @click="loadMatrix" />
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
      <span class="oc-unit-note">单位：千件（K pcs，数据库按件保存）</span>
    </div>

    <div v-if="activeView === 'detail'" class="oc-table-frame">
      <ElTable
        v-loading="loading"
        :data="matrix.details"
        :row-key="rowKey"
        border
        stripe
        height="calc(100vh - 360px)"
        empty-text="当前筛选条件下暂无 OC 数据"
      >
        <ElTableColumn prop="factory_code" label="Factory Code" width="125" fixed />
        <ElTableColumn prop="factory_name" label="Factory" min-width="170" fixed show-overflow-tooltip />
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
            <span :class="availableClass(scope.row.oc_available)">
              {{ formatQuantityInK(scope.row.oc_available) }}
            </span>
          </template>
        </ElTableColumn>
        <ElTableColumn v-for="pack in matrix.packs" :key="pack" :label="pack" min-width="210">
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
    </div>

    <div v-else class="oc-table-frame">
      <ElTable
        v-loading="loading"
        :data="matrix.summary"
        row-key="month"
        border
        stripe
        height="calc(100vh - 360px)"
        empty-text="当前筛选条件下暂无汇总数据"
      >
        <ElTableColumn prop="month" label="Month" min-width="130" fixed />
        <ElTableColumn prop="factory_count" label="Factories" min-width="120" align="right" />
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
import { computed, onMounted, ref } from 'vue'
import { Download, Refresh, Search, Upload } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'

import {
  exportOcMatrix,
  getOcFilters,
  getOcMatrix,
  importReleaseOrders,
  saveStatusOverride,
} from '../../features/oc/ocApi'
import { defaultPacksForYear, formatQuantityInK, parseQuantity } from '../../features/oc/ocFormatters'
import type {
  OcDetailRow,
  OcFiltersResponse,
  OcMatrixResponse,
  OcQuery,
  OcWarning,
} from '../../features/oc/ocTypes'
import { readErrorMessage } from '../../shared/api/backendClient'
import '../../features/oc/oc-page.scss'

const currentYear = new Date().getFullYear()
const yearOptions = computed(() => Array.from({ length: 8 }, (_, index) => currentYear - 2 + index))
const year = ref(currentYear)
const selectedFactories = ref<string[]>([])
const selectedPacks = ref<string[]>(defaultPacksForYear(currentYear))
const filterOptions = ref<OcFiltersResponse>({
  year: currentYear,
  factories: [],
  seasons: [],
  packs: [],
  months: [],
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

function query(): OcQuery {
  return {
    year: year.value,
    factoryCodes: selectedFactories.value,
    seasons: [],
    packs: selectedPacks.value,
    months: [],
    sortBy: 'factory_code',
    sortOrder: 'asc',
  }
}

async function loadFilters(resetPacks = false): Promise<void> {
  try {
    filterOptions.value = await getOcFilters(year.value)
    if (resetPacks || selectedPacks.value.length === 0) {
      selectedPacks.value = defaultPacksForYear(year.value).filter((pack) =>
        filterOptions.value.packs.some((option) => option.pack === pack),
      )
    }
  } catch (error) {
    errorMessage.value = readErrorMessage(error, 'OC 筛选项加载失败。')
    filterOptions.value = {
      year: year.value,
      factories: [],
      seasons: defaultPacksForYear(year.value),
      packs: defaultPacksForYear(year.value).map((pack) => ({ season: pack, pack })),
      months: [],
    }
  }
}

async function loadMatrix(): Promise<void> {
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
  selectedPacks.value = defaultPacksForYear(year.value)
  await loadFilters(true)
  await loadMatrix()
}

async function resetFilters(): Promise<void> {
  selectedFactories.value = []
  selectedPacks.value = defaultPacksForYear(year.value).filter((pack) =>
    filterOptions.value.packs.some((option) => option.pack === pack),
  )
  await loadMatrix()
}

function rowKey(row: OcDetailRow): string {
  return `${row.factory_code}-${row.month}`
}

function statusKey(row: OcDetailRow, pack: string): string {
  return `${row.factory_code}-${row.month}-${pack}`
}

function isStatusSaving(row: OcDetailRow, pack: string): boolean {
  return savingStatusKeys.value.has(statusKey(row, pack))
}

async function changeStatus(row: OcDetailRow, pack: string, value: string): Promise<void> {
  if (value !== 'Y' && value !== 'N') return
  const key = statusKey(row, pack)
  savingStatusKeys.value = new Set([...savingStatusKeys.value, key])
  try {
    await saveStatusOverride({
      factory_code: row.factory_code,
      order_month: row.month,
      pack,
      status: value,
    })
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

function warningLabel(warning: OcWarning): string {
  if (warning.code === 'missing_capacity') {
    return `${warning.factory_code || '未知工厂'} / ${warning.month || '未知月份'} 缺少 Factory OC。`
  }
  if (warning.code === 'ambiguous_working_number') {
    return `${warning.count || 0} 个 Working Number 匹配到多个工厂或 Pack：${warning.examples?.join(', ') || '无示例'}`
  }
  if (warning.code === 'unmatched_working_number') {
    return `${warning.count || 0} 个 Release Working Number 无法映射 All Styles：${warning.examples?.join(', ') || '无示例'}`
  }
  return warning.code
}

onMounted(async () => {
  await loadFilters()
  await loadMatrix()
})
</script>
