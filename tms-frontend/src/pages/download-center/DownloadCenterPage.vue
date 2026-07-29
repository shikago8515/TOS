<template>
  <section class="download-center">
    <div class="dc-summary" aria-label="下载中心概览">
      <article v-for="metric in metrics" :key="metric.label" class="dc-metric">
        <span class="dc-metric__icon" :class="`dc-metric__icon--${metric.tone}`">
          <AppIcon :name="metric.icon" />
        </span>
        <span>{{ text(metric.label) }}</span>
        <strong>{{ metric.value }}</strong>
        <small v-if="metric.note" :class="{ 'dc-metric__note--danger': metric.tone === 'danger' }">
          {{ text(metric.note) }}
        </small>
      </article>
      <span class="dc-demo-pill">{{ text('前端演示数据') }}</span>
    </div>

    <form class="dc-filters" @submit.prevent="applySearch">
      <label class="dc-field dc-field--keyword">
        <span>{{ text('关键词搜索') }} <small>{{ text('（文件名 / PO / 批次号 / 任务名）') }}</small></span>
        <div class="dc-control dc-control--with-icon">
          <input
            v-model.trim="filters.keyword"
            type="search"
            :placeholder="text('请输入关键词')"
          />
          <AppIcon name="file-search" />
        </div>
      </label>

      <label class="dc-field">
        <span>{{ text('功能模块') }}</span>
        <ElSelect
          v-model="filters.module"
          class="dc-element-select"
          :placeholder="text('全部模块')"
          popper-class="dc-download-select-popper"
        >
          <ElOption :label="text('全部模块')" value="" />
          <ElOption v-for="option in moduleOptions" :key="option" :label="option" :value="option" />
        </ElSelect>
      </label>

      <label class="dc-field">
        <span>{{ text('文件类型') }}</span>
        <ElSelect
          v-model="filters.fileType"
          class="dc-element-select"
          :placeholder="text('全部类型')"
          popper-class="dc-download-select-popper"
        >
          <ElOption :label="text('全部类型')" value="" />
          <ElOption v-for="option in fileTypeOptions" :key="option" :label="option" :value="option" />
        </ElSelect>
      </label>

      <label class="dc-field">
        <span>{{ text('执行状态') }}</span>
        <ElSelect
          v-model="filters.status"
          class="dc-element-select"
          :placeholder="text('全部状态')"
          popper-class="dc-download-select-popper"
        >
          <ElOption :label="text('全部状态')" value="" />
          <ElOption :label="text('成功')" value="success" />
          <ElOption :label="text('部分成功')" value="partial" />
          <ElOption :label="text('失败')" value="failed" />
        </ElSelect>
      </label>

      <label class="dc-field">
        <span>{{ text('执行位置') }}</span>
        <ElSelect
          v-model="filters.location"
          class="dc-element-select"
          :placeholder="text('全部位置')"
          popper-class="dc-download-select-popper"
        >
          <ElOption :label="text('全部位置')" value="" />
          <ElOption v-for="option in locationOptions" :key="option" :label="option" :value="option" />
        </ElSelect>
      </label>

      <label class="dc-field">
        <span>{{ text('来源系统') }}</span>
        <ElSelect
          v-model="filters.sourceSystem"
          class="dc-element-select"
          :placeholder="text('全部来源')"
          popper-class="dc-download-select-popper"
        >
          <ElOption :label="text('全部来源')" value="" />
          <ElOption v-for="option in sourceOptions" :key="option" :label="option" :value="option" />
        </ElSelect>
      </label>

      <fieldset class="dc-field dc-field--date">
        <legend>{{ text('时间范围') }}</legend>
        <ElDatePicker
          v-model="dateRange"
          class="dc-date-picker"
          type="daterange"
          value-format="YYYY-MM-DD"
          format="YYYY/MM/DD"
          :range-separator="'—'"
          :start-placeholder="text('开始日期')"
          :end-placeholder="text('结束日期')"
          popper-class="dc-download-date-popper"
        />
      </fieldset>

      <button class="dc-button dc-button--secondary" type="button" @click="resetFilters">
        {{ text('重置') }}
      </button>
      <button class="dc-button dc-button--primary" type="submit">
        <AppIcon name="file-search" />
        {{ text('搜索') }}
      </button>
    </form>

    <div class="dc-table-shell">
      <table class="dc-table">
        <thead>
          <tr>
            <th class="dc-checkbox-cell">
              <input
                type="checkbox"
                :checked="allVisibleSelected"
                :aria-label="text('全选当前页')"
                @change="toggleAllVisible"
              />
            </th>
            <th>{{ text('功能模块') }}</th>
            <th>{{ text('任务名称') }}</th>
            <th>{{ text('结果文件名') }}</th>
            <th>{{ text('文件类型') }}</th>
            <th>{{ text('执行状态') }}</th>
            <th>{{ text('来源/PO/批次号') }}</th>
            <th>{{ text('文件大小') }}</th>
            <th
              class="dc-sort-heading"
              :aria-sort="timeSortDirection === 'desc' ? 'descending' : 'ascending'"
            >
              <button
                class="dc-sort-control"
                type="button"
                :aria-label="text('生成时间')"
                @click="toggleTimeSort"
              >
                <span>{{ text('生成时间') }}</span>
                <AppIcon :name="timeSortDirection === 'desc' ? 'chevron-down' : 'chevron-up'" />
              </button>
            </th>
            <th>{{ text('存储位置') }}</th>
            <th class="dc-action-heading">{{ text('操作') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in filteredRows" :key="row.id">
            <td class="dc-checkbox-cell">
              <input
                type="checkbox"
                :checked="selectedIds.includes(row.id)"
                :aria-label="`${text('选择')} ${row.fileName}`"
                @change="toggleRow(row.id)"
              />
            </td>
            <td>
              <div class="dc-module">
                <span class="dc-module__icon" :class="`dc-module__icon--${row.moduleTone}`">
                  <AppIcon :name="row.moduleIcon" />
                </span>
                <span>{{ row.module }}</span>
              </div>
            </td>
            <td>{{ row.taskName }}</td>
            <td>
              <div class="dc-file-name">
                <span class="dc-file-name__icon" :class="`dc-file-name__icon--${fileTypeKey(row.fileType)}`">
                  <AppIcon name="files" />
                </span>
                <span :title="row.fileName">{{ row.fileName }}</span>
              </div>
            </td>
            <td>
              <span class="dc-file-type" :class="`dc-file-type--${fileTypeKey(row.fileType)}`">
                {{ row.fileType }}
              </span>
            </td>
            <td>
              <span class="dc-status" :class="`dc-status--${row.status}`">
                <AppIcon :name="statusIcon(row.status)" />
                {{ text(statusLabel(row.status)) }}
              </span>
            </td>
            <td>{{ row.sourceReference }}</td>
            <td>{{ row.fileSize }}</td>
            <td class="dc-time">{{ row.generatedAt }}</td>
            <td>{{ row.storageLocation }}</td>
            <td>
              <div class="dc-actions">
                <button type="button" :title="text('预览')" @click="showFrontendNotice">
                  <AppIcon name="eye" />
                </button>
                <button type="button" :title="text('下载')" @click="showFrontendNotice">
                  <AppIcon name="download" />
                </button>
                <button
                  class="dc-more-button"
                  type="button"
                  :title="text('更多操作')"
                  @click="showFrontendNotice"
                >
                  <span /><span /><span />
                </button>
              </div>
            </td>
          </tr>
          <tr v-if="!filteredRows.length">
            <td class="dc-empty" colspan="11">
              <AppIcon name="file-search" />
              <strong>{{ text('没有匹配的结果文件') }}</strong>
              <span>{{ text('请调整筛选条件后重新搜索') }}</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <footer class="dc-footer">
      <span>{{ text('共') }} <strong>{{ displayTotal.toLocaleString() }}</strong> {{ text('条') }}</span>
      <div class="dc-pagination">
        <ElSelect
          v-model="pageSize"
          class="dc-page-size-select"
          popper-class="dc-download-select-popper"
          :aria-label="text('每页条数')"
        >
          <ElOption :label="`20${text('条/页')}`" :value="20" />
          <ElOption :label="`50${text('条/页')}`" :value="50" />
          <ElOption :label="`100${text('条/页')}`" :value="100" />
        </ElSelect>

        <button type="button" :disabled="currentPage === 1" @click="currentPage -= 1">
          <AppIcon name="chevron-left" />
        </button>
        <button
          v-for="page in visiblePageButtons"
          :key="page"
          type="button"
          :class="{ active: page === currentPage }"
          @click="currentPage = page"
        >
          {{ page }}
        </button>
        <span v-if="pageCount > 6">…</span>
        <button
          v-if="pageCount > 6"
          type="button"
          :class="{ active: currentPage === pageCount }"
          @click="currentPage = pageCount"
        >
          {{ pageCount }}
        </button>
        <button type="button" :disabled="currentPage === pageCount" @click="currentPage += 1">
          <AppIcon name="chevron-right" />
        </button>

        <label class="dc-page-jump">
          {{ text('前往') }}
          <input
            v-model.number="pageJump"
            type="number"
            min="1"
            :max="pageCount"
            @change="applyPageJump"
          />
          {{ text('页') }}
        </label>
      </div>
    </footer>

    <transition name="dc-toast">
      <div v-if="actionNotice" class="dc-toast" role="status">
        <AppIcon name="info" />
        <span>{{ actionNotice }}</span>
      </div>
    </transition>
  </section>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { ElDatePicker, ElOption, ElSelect } from 'element-plus'

import AppIcon from '../../shared/ui/AppIcon.vue'
import { useAppLanguage } from '../../shared/i18n/appLanguage'

type DownloadStatus = 'success' | 'partial' | 'failed'
type MetricTone = 'orange' | 'blue' | 'green' | 'purple' | 'danger'

interface DownloadRecord {
  id: string
  module: string
  moduleIcon: string
  moduleTone: 'purple' | 'blue' | 'green' | 'orange'
  taskName: string
  fileName: string
  fileType: 'PDF' | 'ZIP' | 'Excel' | 'CSV' | '图片'
  status: DownloadStatus
  sourceReference: string
  fileSize: string
  generatedAt: string
  storageLocation: string
  location: string
  sourceSystem: string
}

const { text } = useAppLanguage()

const metrics: Array<{
  icon: string
  label: string
  value: string
  tone: MetricTone
  note?: string
}> = [
  { icon: 'folder', label: '历史文件总数', value: '2,846', tone: 'orange' },
  { icon: 'package', label: '功能模块数', value: '18', tone: 'blue' },
  { icon: 'trending-up', label: '今日新增', value: '126', tone: 'green', note: '↑ 18.7%' },
  { icon: 'download-cloud', label: '可下载文件', value: '2,701', tone: 'purple' },
  { icon: 'alert-circle', label: '失败任务', value: '23', tone: 'danger', note: '需处理' },
]

const demoRows: DownloadRecord[] = [
  {
    id: 'demo-01',
    module: '检验报告下载',
    moduleIcon: 'file-search',
    moduleTone: 'purple',
    taskName: 'PO批量下载',
    fileName: 'InspectionReport_0902769037.pdf',
    fileType: 'PDF',
    status: 'success',
    sourceReference: 'PO: 0902769037',
    fileSize: '1.24 MB',
    generatedAt: '2026/07/28 10:23:45',
    storageLocation: '北美服务器 / 检验库',
    location: '北美服务器',
    sourceSystem: 'TradeBeyond',
  },
  {
    id: 'demo-02',
    module: 'Packing List下载',
    moduleIcon: 'package',
    moduleTone: 'blue',
    taskName: '周期归档',
    fileName: 'PackingList_Jessica_0728.zip',
    fileType: 'ZIP',
    status: 'success',
    sourceReference: 'PO: 0891638472',
    fileSize: '8.73 MB',
    generatedAt: '2026/07/28 09:58:21',
    storageLocation: '上海服务器 / 托盘库',
    location: '上海服务器',
    sourceSystem: 'Infor Nexus',
  },
  {
    id: 'demo-03',
    module: 'Invoice下载',
    moduleIcon: 'files',
    moduleTone: 'green',
    taskName: 'TMS Invoice生成',
    fileName: 'INV_TC_20260728.xlsx',
    fileType: 'Excel',
    status: 'success',
    sourceReference: 'PO: 0875543210',
    fileSize: '243.56 KB',
    generatedAt: '2026/07/28 09:41:12',
    storageLocation: '上海服务器 / 发票库',
    location: '上海服务器',
    sourceSystem: 'Infor Nexus',
  },
  {
    id: 'demo-04',
    module: 'Dispatch自动化',
    moduleIcon: 'send',
    moduleTone: 'orange',
    taskName: 'Dispatch日报',
    fileName: 'Dispatch_Result_0728.csv',
    fileType: 'CSV',
    status: 'partial',
    sourceReference: '批次: DIS-0728',
    fileSize: '512.18 KB',
    generatedAt: '2026/07/28 09:30:05',
    storageLocation: '深圳服务器 / 结果库',
    location: '深圳服务器',
    sourceSystem: 'TOS',
  },
  {
    id: 'demo-05',
    module: '报表合并',
    moduleIcon: 'layers',
    moduleTone: 'purple',
    taskName: '月度合并报表',
    fileName: 'Merge_Report_July.pdf',
    fileType: 'PDF',
    status: 'success',
    sourceReference: '批次: MR-202607',
    fileSize: '2.45 MB',
    generatedAt: '2026/07/28 08:56:33',
    storageLocation: '北京服务器 / 结果库',
    location: '北京服务器',
    sourceSystem: 'TOS',
  },
  {
    id: 'demo-06',
    module: '浏览器自动化',
    moduleIcon: 'browser',
    moduleTone: 'blue',
    taskName: '样品系统任务',
    fileName: 'sample_capture_0728.png',
    fileType: '图片',
    status: 'failed',
    sourceReference: '批次: SC-0728',
    fileSize: '1.11 MB',
    generatedAt: '2026/07/28 08:22:17',
    storageLocation: '杭州服务器 / 结果库',
    location: '杭州服务器',
    sourceSystem: '浏览器自动化',
  },
  {
    id: 'demo-07',
    module: 'Excel处理',
    moduleIcon: 'grid',
    moduleTone: 'green',
    taskName: '数据清洗',
    fileName: 'CleanedData_0727.xlsx',
    fileType: 'Excel',
    status: 'success',
    sourceReference: '批次: CD-0727',
    fileSize: '324.71 KB',
    generatedAt: '2026/07/27 18:43:09',
    storageLocation: '上海服务器 / 数据库',
    location: '上海服务器',
    sourceSystem: 'TOS',
  },
  {
    id: 'demo-08',
    module: 'Packing List下载',
    moduleIcon: 'package',
    moduleTone: 'blue',
    taskName: '美国仓发货',
    fileName: 'US_Packing_0727.zip',
    fileType: 'ZIP',
    status: 'success',
    sourceReference: 'PO: 0889476213',
    fileSize: '6.19 MB',
    generatedAt: '2026/07/27 17:22:11',
    storageLocation: '上海服务器 / 托盘库',
    location: '上海服务器',
    sourceSystem: 'Infor Nexus',
  },
  {
    id: 'demo-09',
    module: 'Invoice下载',
    moduleIcon: 'files',
    moduleTone: 'green',
    taskName: 'Invoice批量下载',
    fileName: 'Invoice_Batch_0727.xlsx',
    fileType: 'Excel',
    status: 'success',
    sourceReference: '批次: INV-0727',
    fileSize: '1.02 MB',
    generatedAt: '2026/07/27 16:09:38',
    storageLocation: '深圳服务器 / 发票库',
    location: '深圳服务器',
    sourceSystem: 'Infor Nexus',
  },
  {
    id: 'demo-10',
    module: 'Dispatch自动化',
    moduleIcon: 'send',
    moduleTone: 'orange',
    taskName: 'Dispatch汇总',
    fileName: 'Dispatch_Summary_0727.csv',
    fileType: 'CSV',
    status: 'partial',
    sourceReference: '批次: DS-0727',
    fileSize: '788.45 KB',
    generatedAt: '2026/07/27 15:31:22',
    storageLocation: '深圳服务器 / 结果库',
    location: '深圳服务器',
    sourceSystem: 'TOS',
  },
  {
    id: 'demo-11',
    module: '检验报告下载',
    moduleIcon: 'file-search',
    moduleTone: 'purple',
    taskName: '检验报告归档',
    fileName: 'Inspection_0727.pdf',
    fileType: 'PDF',
    status: 'success',
    sourceReference: 'PO: 0871122334',
    fileSize: '1.67 MB',
    generatedAt: '2026/07/27 14:18:54',
    storageLocation: '北美服务器 / 检验库',
    location: '北美服务器',
    sourceSystem: 'TradeBeyond',
  },
  {
    id: 'demo-12',
    module: 'Excel处理',
    moduleIcon: 'grid',
    moduleTone: 'green',
    taskName: '费用统计',
    fileName: 'Expense_0727.xlsx',
    fileType: 'Excel',
    status: 'success',
    sourceReference: '批次: EXP-0727',
    fileSize: '451.32 KB',
    generatedAt: '2026/07/27 11:07:03',
    storageLocation: '上海服务器 / 数据库',
    location: '上海服务器',
    sourceSystem: 'TOS',
  },
]

const filters = reactive({
  keyword: '',
  module: '',
  fileType: '',
  status: '',
  location: '',
  sourceSystem: '',
  dateFrom: '',
  dateTo: '',
})

const selectedIds = ref<string[]>([])
const currentPage = ref(1)
const pageSize = ref(20)
const pageJump = ref(1)
const timeSortDirection = ref<'asc' | 'desc'>('desc')
const actionNotice = ref('')
let actionNoticeTimer: ReturnType<typeof setTimeout> | null = null

const moduleOptions = computed(() => uniqueOptions(demoRows.map((row) => row.module)))
const fileTypeOptions = computed(() => uniqueOptions(demoRows.map((row) => row.fileType)))
const locationOptions = computed(() => uniqueOptions(demoRows.map((row) => row.location)))
const sourceOptions = computed(() => uniqueOptions(demoRows.map((row) => row.sourceSystem)))
const dateRange = computed<[string, string] | null>({
  get: (): [string, string] | null => (
    filters.dateFrom && filters.dateTo
      ? [filters.dateFrom, filters.dateTo]
      : null
  ),
  set: (value: [string, string] | null) => {
    filters.dateFrom = value?.[0] || ''
    filters.dateTo = value?.[1] || ''
  },
})

const hasFilters = computed(() => Object.values(filters).some((value) => Boolean(String(value).trim())))

const filteredRows = computed(() => {
  const keyword = filters.keyword.toLowerCase()
  const rows = demoRows.filter((row) => {
    const searchable = [
      row.module,
      row.taskName,
      row.fileName,
      row.sourceReference,
      row.storageLocation,
    ].join(' ').toLowerCase()
    const rowDate = row.generatedAt.slice(0, 10).replaceAll('/', '-')
    return (!keyword || searchable.includes(keyword))
      && (!filters.module || row.module === filters.module)
      && (!filters.fileType || row.fileType === filters.fileType)
      && (!filters.status || row.status === filters.status)
      && (!filters.location || row.location === filters.location)
      && (!filters.sourceSystem || row.sourceSystem === filters.sourceSystem)
      && (!filters.dateFrom || rowDate >= filters.dateFrom)
      && (!filters.dateTo || rowDate <= filters.dateTo)
  })

  return rows.sort((left, right) => {
    const comparison = left.generatedAt.localeCompare(right.generatedAt)
    return timeSortDirection.value === 'desc' ? -comparison : comparison
  })
})

const displayTotal = computed(() => hasFilters.value ? filteredRows.value.length : 2846)
const pageCount = computed(() => Math.max(1, Math.ceil(displayTotal.value / pageSize.value)))
const visiblePageButtons = computed(() => {
  const limit = Math.min(5, pageCount.value)
  return Array.from({ length: limit }, (_value, index) => index + 1)
})
const allVisibleSelected = computed(() => (
  filteredRows.value.length > 0
  && filteredRows.value.every((row) => selectedIds.value.includes(row.id))
))

function uniqueOptions(values: string[]): string[] {
  return Array.from(new Set(values))
}

function fileTypeKey(fileType: DownloadRecord['fileType']): string {
  if (fileType === 'Excel') return 'excel'
  if (fileType === '图片') return 'image'
  return fileType.toLowerCase()
}

function statusIcon(status: DownloadStatus): string {
  return status === 'success' ? 'check-circle' : 'alert-circle'
}

function statusLabel(status: DownloadStatus): string {
  if (status === 'success') return '成功'
  if (status === 'partial') return '部分成功'
  return '失败'
}

function applySearch(): void {
  currentPage.value = 1
  pageJump.value = 1
}

function resetFilters(): void {
  Object.assign(filters, {
    keyword: '',
    module: '',
    fileType: '',
    status: '',
    location: '',
    sourceSystem: '',
    dateFrom: '',
    dateTo: '',
  })
  applySearch()
}

function toggleTimeSort(): void {
  timeSortDirection.value = timeSortDirection.value === 'desc' ? 'asc' : 'desc'
  currentPage.value = 1
  pageJump.value = 1
}

function toggleRow(id: string): void {
  selectedIds.value = selectedIds.value.includes(id)
    ? selectedIds.value.filter((item) => item !== id)
    : [...selectedIds.value, id]
}

function toggleAllVisible(): void {
  const visibleIds = filteredRows.value.map((row) => row.id)
  if (allVisibleSelected.value) {
    selectedIds.value = selectedIds.value.filter((id) => !visibleIds.includes(id))
    return
  }
  selectedIds.value = Array.from(new Set([...selectedIds.value, ...visibleIds]))
}

function applyPageJump(): void {
  const nextPage = Math.min(pageCount.value, Math.max(1, Number(pageJump.value) || 1))
  currentPage.value = nextPage
  pageJump.value = nextPage
}

function showFrontendNotice(): void {
  actionNotice.value = text('前端页面暂未接入后端，功能将在后端接入后启用')
  if (actionNoticeTimer) clearTimeout(actionNoticeTimer)
  actionNoticeTimer = setTimeout(() => {
    actionNotice.value = ''
    actionNoticeTimer = null
  }, 2600)
}
</script>

<style scoped>
.download-center {
  --dc-accent: #ff5a12;
  --dc-accent-strong: #ed4b08;
  --dc-line: #e8edf4;
  --dc-text: #25324b;
  --dc-muted: #7f8ba1;
  position: relative;
  display: grid;
  width: 100%;
  height: 100%;
  max-height: 100%;
  min-width: 0;
  min-height: 0;
  grid-template-rows: auto auto minmax(0, 1fr) auto;
  overflow: hidden;
  border: 1px solid var(--dc-line);
  border-radius: 14px;
  background: #fff;
  color: var(--dc-text);
  box-shadow: 0 8px 24px rgba(23, 40, 72, 0.05);
}

.dc-summary {
  position: relative;
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  min-height: 72px;
  align-items: center;
  border-bottom: 1px solid var(--dc-line);
  padding: 0 22px;
}

.dc-metric {
  display: flex;
  min-width: 0;
  gap: 9px;
  align-items: center;
  padding: 0 18px;
  border-right: 1px solid var(--dc-line);
  color: #526079;
  font-size: 13px;
}

.dc-metric:first-child {
  padding-left: 0;
}

.dc-metric:nth-child(5) {
  border-right: 0;
}

.dc-metric strong {
  color: #111827;
  font-size: 21px;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.03em;
}

.dc-metric small {
  color: #16a34a;
  font-size: 11px;
  font-weight: 700;
}

.dc-metric .dc-metric__note--danger {
  color: #ef4444;
}

.dc-metric__icon,
.dc-module__icon,
.dc-file-name__icon {
  display: inline-grid;
  flex: 0 0 auto;
  place-items: center;
}

.dc-metric__icon {
  width: 27px;
  height: 27px;
  border-radius: 8px;
}

.dc-metric__icon :deep(svg) {
  width: 16px;
  height: 16px;
}

.dc-metric__icon--orange {
  background: #fff2e9;
  color: #ff5a12;
}

.dc-metric__icon--blue {
  background: #edf5ff;
  color: #2f80ed;
}

.dc-metric__icon--green {
  background: #effbf2;
  color: #22a447;
}

.dc-metric__icon--purple {
  background: #f5efff;
  color: #8b5cf6;
}

.dc-metric__icon--danger {
  background: #fff0f1;
  color: #ef4444;
}

.dc-demo-pill {
  position: absolute;
  top: 5px;
  right: 10px;
  border: 1px solid #ffd8c2;
  border-radius: 999px;
  background: #fff8f3;
  padding: 2px 7px;
  color: #d9480f;
  font-size: 9px;
  font-weight: 700;
}

.dc-filters {
  display: grid;
  grid-template-columns:
    minmax(215px, 1.5fr)
    repeat(5, minmax(110px, 0.7fr))
    minmax(235px, 1.4fr)
    auto
    auto;
  gap: 12px;
  align-items: end;
  border-bottom: 1px solid var(--dc-line);
  padding: 18px 22px 20px;
  background: #fff;
}

.dc-field {
  display: grid;
  min-width: 0;
  gap: 8px;
  margin: 0;
  border: 0;
  padding: 0;
}

.dc-field > span,
.dc-field legend {
  color: #344158;
  font-size: 12px;
  font-weight: 700;
}

.dc-field small {
  color: #8b97a9;
  font-size: 10px;
  font-weight: 500;
}

.dc-field input,
.dc-page-jump input {
  height: 40px;
  box-sizing: border-box;
  border: 1px solid #dce3ed;
  border-radius: 7px;
  background-color: #fff;
  color: #344158;
  outline: none;
  transition: border-color 0.16s ease, box-shadow 0.16s ease;
  font: inherit;
}

.dc-field input:focus,
.dc-page-jump input:focus {
  border-color: #ff9b6d;
  box-shadow: 0 0 0 3px rgba(255, 90, 18, 0.1);
}

.dc-element-select,
.dc-date-picker {
  width: 100%;
}

:global(.download-center .dc-element-select .el-select__wrapper),
:global(.download-center .dc-date-picker.el-date-editor) {
  min-height: 40px;
  box-sizing: border-box;
  border-radius: 7px;
  background: #fff;
  box-shadow: 0 0 0 1px #dce3ed inset;
  transition: box-shadow 0.16s ease;
}

:global(.download-center .dc-element-select .el-select__wrapper:hover),
:global(.download-center .dc-date-picker.el-date-editor:hover) {
  box-shadow: 0 0 0 1px #bdc7d5 inset;
}

:global(.download-center .dc-element-select .el-select__wrapper.is-focused),
:global(.download-center .dc-date-picker.el-date-editor.is-active) {
  box-shadow:
    0 0 0 1px #ff9b6d inset,
    0 0 0 3px rgba(255, 90, 18, 0.1);
}

:global(.download-center .dc-element-select .el-select__selected-item),
:global(.download-center .dc-date-picker .el-range-input),
:global(.download-center .dc-date-picker .el-range-separator) {
  color: #344158;
  font-size: 12px;
}

.dc-control {
  position: relative;
}

.dc-control input {
  width: 100%;
  padding: 0 38px 0 12px;
}

.dc-control :deep(svg) {
  position: absolute;
  top: 50%;
  right: 12px;
  width: 16px;
  height: 16px;
  color: #8490a5;
  pointer-events: none;
  transform: translateY(-50%);
}

.dc-button {
  display: inline-flex;
  height: 40px;
  align-items: center;
  justify-content: center;
  gap: 7px;
  border-radius: 7px;
  padding: 0 19px;
  cursor: pointer;
  font: inherit;
  font-size: 13px;
  font-weight: 700;
  transition: transform 0.16s ease, border-color 0.16s ease, background 0.16s ease;
}

.dc-button:active {
  transform: translateY(1px);
}

.dc-button :deep(svg) {
  width: 16px;
  height: 16px;
}

.dc-button--secondary {
  border: 1px solid #dce3ed;
  background: #fff;
  color: #536078;
}

.dc-button--secondary:hover {
  border-color: #b9c4d3;
  background: #f8fafc;
}

.dc-button--primary {
  border: 1px solid var(--dc-accent);
  background: var(--dc-accent);
  color: #fff;
  box-shadow: 0 8px 18px rgba(255, 90, 18, 0.2);
}

.dc-button--primary:hover {
  border-color: var(--dc-accent-strong);
  background: var(--dc-accent-strong);
}

.dc-table-shell {
  min-height: 0;
  min-width: 0;
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-color: #cbd5e1 transparent;
  scrollbar-width: thin;
}

.dc-table {
  width: 100%;
  min-width: 1420px;
  border-collapse: collapse;
  table-layout: fixed;
  background: #fff;
  font-size: 12px;
}

.dc-table th,
.dc-table td {
  height: 50px;
  box-sizing: border-box;
  border-bottom: 1px solid #edf1f5;
  padding: 0 12px;
  color: #3f4d64;
  text-align: left;
  vertical-align: middle;
}

.dc-table th {
  position: sticky;
  z-index: 2;
  top: 0;
  height: 48px;
  background: #fbfcfe;
  color: #26344d;
  font-weight: 700;
  white-space: nowrap;
}

.dc-table th:nth-child(1) { width: 42px; }
.dc-table th:nth-child(2) { width: 130px; }
.dc-table th:nth-child(3) { width: 120px; }
.dc-table th:nth-child(4) { width: 235px; }
.dc-table th:nth-child(5) { width: 82px; }
.dc-table th:nth-child(6) { width: 100px; }
.dc-table th:nth-child(7) { width: 140px; }
.dc-table th:nth-child(8) { width: 86px; }
.dc-table th:nth-child(9) { width: 152px; }
.dc-table th:nth-child(10) { width: 155px; }
.dc-table th:nth-child(11) { width: 112px; }

.dc-table tbody tr {
  transition: background 0.14s ease;
}

.dc-table tbody tr:hover {
  background: #fffaf7;
}

.dc-table input[type='checkbox'] {
  width: 15px;
  height: 15px;
  accent-color: var(--dc-accent);
}

.dc-checkbox-cell {
  text-align: center !important;
}

.dc-module,
.dc-file-name,
.dc-status,
.dc-actions {
  display: flex;
  align-items: center;
}

.dc-module,
.dc-file-name {
  min-width: 0;
  gap: 8px;
}

.dc-module__icon,
.dc-file-name__icon {
  width: 22px;
  height: 22px;
  border-radius: 6px;
}

.dc-module__icon :deep(svg),
.dc-file-name__icon :deep(svg) {
  width: 14px;
  height: 14px;
}

.dc-module__icon--purple {
  background: #f4efff;
  color: #8b5cf6;
}

.dc-module__icon--blue {
  background: #edf5ff;
  color: #2684ff;
}

.dc-module__icon--green {
  background: #edf9f1;
  color: #20a559;
}

.dc-module__icon--orange {
  background: #fff2e7;
  color: #ff7a18;
}

.dc-file-name > span:last-child {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dc-file-name__icon--pdf {
  color: #ef4444;
}

.dc-file-name__icon--zip {
  color: #64748b;
}

.dc-file-name__icon--excel {
  color: #169b4c;
}

.dc-file-name__icon--csv {
  color: #0f9f87;
}

.dc-file-name__icon--image {
  color: #3b82f6;
}

.dc-file-type {
  display: inline-flex;
  min-width: 40px;
  height: 23px;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  border-radius: 5px;
  padding: 0 7px;
  font-size: 11px;
  font-weight: 700;
}

.dc-file-type--pdf {
  border-color: #ffcbd0;
  background: #fff1f2;
  color: #ef3340;
}

.dc-file-type--zip {
  border-color: #ddd3ff;
  background: #f5f1ff;
  color: #7048e8;
}

.dc-file-type--excel {
  border-color: #c9ead5;
  background: #edf9f1;
  color: #148543;
}

.dc-file-type--csv {
  border-color: #c8eaec;
  background: #effafb;
  color: #0f8290;
}

.dc-file-type--image {
  border-color: #c9dcff;
  background: #eef5ff;
  color: #3276d7;
}

.dc-status {
  gap: 6px;
  font-weight: 700;
  white-space: nowrap;
}

.dc-status :deep(svg) {
  width: 16px;
  height: 16px;
}

.dc-status--success {
  color: #16a34a;
}

.dc-status--partial {
  color: #f97316;
}

.dc-status--failed {
  color: #ef4444;
}

.dc-time {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.dc-sort-heading {
  text-align: left;
}

.dc-sort-control {
  display: inline-flex;
  min-height: 28px;
  align-items: center;
  gap: 4px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  padding: 3px 5px;
  color: inherit;
  font: inherit;
  font-weight: inherit;
  cursor: pointer;
}

.dc-sort-control:hover {
  background: #edf2f7;
}

.dc-sort-control:focus-visible {
  outline: 2px solid rgba(255, 90, 18, 0.35);
  outline-offset: 1px;
}

.dc-sort-control :deep(svg) {
  width: 13px;
  height: 13px;
  flex: 0 0 auto;
}

.dc-action-heading {
  text-align: center !important;
}

.dc-actions {
  justify-content: center;
  gap: 6px;
}

.dc-actions button {
  display: inline-grid;
  width: 30px;
  height: 30px;
  box-sizing: border-box;
  place-items: center;
  border: 1px solid #dfe6ef;
  border-radius: 7px;
  background: #fff;
  color: #536078;
  cursor: pointer;
  transition: border-color 0.14s ease, background 0.14s ease, color 0.14s ease;
}

.dc-actions button:hover {
  border-color: #ffb58f;
  background: #fff7f2;
  color: var(--dc-accent-strong);
}

.dc-actions button :deep(svg) {
  width: 15px;
  height: 15px;
}

.dc-more-button {
  grid-template-columns: repeat(3, 3px);
  gap: 2px;
}

.dc-more-button span {
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: currentColor;
}

.dc-empty {
  height: 280px !important;
  color: #94a3b8 !important;
  text-align: center !important;
}

.dc-empty :deep(svg) {
  display: block;
  width: 28px;
  height: 28px;
  margin: 0 auto 10px;
}

.dc-empty strong,
.dc-empty span {
  display: block;
}

.dc-empty span {
  margin-top: 4px;
  font-size: 11px;
}

.dc-footer {
  display: flex;
  min-height: 64px;
  align-items: center;
  justify-content: space-between;
  gap: 18px;
  border-top: 1px solid var(--dc-line);
  background: #fff;
  padding: 0 22px;
  color: #627087;
  font-size: 12px;
}

.dc-footer > span strong {
  color: #2d3b52;
}

.dc-pagination {
  display: flex;
  align-items: center;
  gap: 7px;
}

.dc-page-size-select {
  width: 112px;
  margin-right: 14px;
}

:global(.download-center .dc-page-size-select .el-select__wrapper) {
  min-height: 34px;
  border-radius: 7px;
  background: #fff;
  box-shadow: 0 0 0 1px #dce3ed inset;
}

:global(.dc-download-select-popper.el-popper),
:global(.dc-download-date-popper.el-popper) {
  overflow: hidden;
  border: 1px solid #e0e6ee;
  border-radius: 9px;
  box-shadow: 0 14px 32px rgba(27, 39, 61, 0.14);
}

:global(.dc-download-select-popper .el-select-dropdown__item) {
  min-height: 34px;
  margin: 2px 6px;
  border-radius: 6px;
  color: #526078;
  font-size: 12px;
  line-height: 34px;
}

:global(.dc-download-select-popper .el-select-dropdown__item.is-hovering) {
  background: #fff5ef;
  color: #d9480f;
}

:global(.dc-download-select-popper .el-select-dropdown__item.is-selected) {
  background: #fff0e7;
  color: #d9480f;
  font-weight: 700;
}

.dc-pagination > button {
  display: inline-grid;
  min-width: 34px;
  height: 34px;
  box-sizing: border-box;
  place-items: center;
  border: 1px solid #e0e6ee;
  border-radius: 7px;
  background: #fff;
  color: #3f4d64;
  cursor: pointer;
  font: inherit;
}

.dc-pagination > button:hover:not(:disabled),
.dc-pagination > button.active {
  border-color: var(--dc-accent);
  background: var(--dc-accent);
  color: #fff;
}

.dc-pagination > button:disabled {
  background: #f7f9fb;
  color: #c0c8d4;
  cursor: not-allowed;
}

.dc-pagination > button :deep(svg) {
  width: 15px;
  height: 15px;
}

.dc-page-jump {
  display: flex;
  gap: 7px;
  align-items: center;
  margin-left: 16px;
  white-space: nowrap;
}

.dc-page-jump input {
  width: 50px;
  height: 34px;
  padding: 0 5px;
  text-align: center;
}

.dc-toast {
  position: fixed;
  z-index: 500;
  right: 28px;
  bottom: 28px;
  display: flex;
  max-width: 360px;
  gap: 9px;
  align-items: center;
  border: 1px solid #ffd2ba;
  border-radius: 10px;
  background: #fff8f3;
  padding: 12px 15px;
  color: #b9400b;
  box-shadow: 0 14px 36px rgba(47, 32, 24, 0.16);
  font-size: 12px;
}

.dc-toast :deep(svg) {
  width: 17px;
  height: 17px;
}

.dc-toast-enter-active,
.dc-toast-leave-active {
  transition: opacity 0.18s ease, transform 0.18s ease;
}

.dc-toast-enter-from,
.dc-toast-leave-to {
  opacity: 0;
  transform: translateY(8px);
}

:global(html.dark) .download-center {
  --dc-line: #303844;
  --dc-text: #e5e7eb;
  background: #1f252d;
  box-shadow: none;
}

:global(html.dark) .dc-summary,
:global(html.dark) .dc-filters,
:global(html.dark) .dc-table,
:global(html.dark) .dc-table th,
:global(html.dark) .dc-footer {
  background: #1f252d;
}

:global(html.dark) .dc-table tbody tr:hover {
  background: #292f38;
}

:global(html.dark) .dc-table th,
:global(html.dark) .dc-table td,
:global(html.dark) .dc-field > span,
:global(html.dark) .dc-field legend,
:global(html.dark) .dc-metric strong {
  color: #e5e7eb;
}

:global(html.dark) .dc-field input,
:global(html.dark) .dc-pagination > button,
:global(html.dark) .dc-page-jump input,
:global(html.dark) .dc-actions button {
  border-color: #3b4654;
  background-color: #252c35;
  color: #d6dce5;
}

:global(html.dark .download-center .dc-element-select .el-select__wrapper),
:global(html.dark .download-center .dc-date-picker.el-date-editor),
:global(html.dark .download-center .dc-page-size-select .el-select__wrapper) {
  background: #252c35;
  box-shadow: 0 0 0 1px #3b4654 inset;
}

:global(html.dark .download-center .dc-element-select .el-select__selected-item),
:global(html.dark .download-center .dc-date-picker .el-range-input),
:global(html.dark .download-center .dc-date-picker .el-range-separator) {
  color: #d6dce5;
}

@media (max-width: 1500px) {
  .dc-filters {
    grid-template-columns: repeat(6, minmax(140px, 1fr));
    max-height: 210px;
    overflow: auto;
  }

  .dc-field--keyword {
    grid-column: span 2;
  }

  .dc-field--date {
    grid-column: span 2;
  }
}

@media (max-width: 980px) {
  .dc-summary {
    display: flex;
    min-height: 72px;
    overflow-x: auto;
    padding: 10px 16px;
  }

  .dc-metric {
    min-width: 190px;
    min-height: 50px;
    border-right: 1px solid var(--dc-line);
    border-bottom: 0;
    padding: 0 8px;
  }

  .dc-metric:nth-child(5) {
    border-bottom: 0;
  }

  .dc-filters {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    max-height: 200px;
    overflow: auto;
    padding: 16px;
  }

  .dc-field--keyword,
  .dc-field--date {
    grid-column: span 2;
  }

  .dc-footer {
    min-height: 88px;
    align-items: flex-start;
    flex-direction: column;
    padding: 14px 16px;
  }

  .dc-pagination {
    max-width: 100%;
    flex-wrap: wrap;
  }
}

@media (max-width: 600px) {
  .dc-filters {
    grid-template-columns: 1fr;
    max-height: 220px;
  }

  .dc-field--keyword,
  .dc-field--date {
    grid-column: auto;
  }

  :global(.download-center .dc-date-picker.el-date-editor) {
    width: 100% !important;
  }

  .dc-page-jump {
    margin-left: 0;
  }
}

@media (max-height: 720px) {
  .dc-filters {
    max-height: 150px;
  }

  .dc-footer {
    min-height: 60px;
    padding-top: 8px;
    padding-bottom: 8px;
  }
}
</style>
