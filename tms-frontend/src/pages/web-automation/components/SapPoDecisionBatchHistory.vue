<template>
  <section class="po-ledger">
    <header class="po-ledger__head">
      <div>
        <small>PO DECISION BATCH LEDGER</small>
        <h3>批次执行台账</h3>
        <p>每次上传、逐行结果、失败文件和重试批次都会独立保存。</p>
      </div>
      <button type="button" :disabled="loading" @click="loadRuns">
        <AppIcon name="refresh-cw" :class="{ spin: loading }" />刷新
      </button>
    </header>

    <div v-if="latestRun" class="po-ledger__latest">
      <div class="po-ledger__latest-title">
        <span :class="`status-dot status-dot--${statusKey(latestRun.status)}`" />
        <div>
          <b>最近一次：{{ statusLabel(latestRun.status) }}</b>
          <small>{{ formatRunDate(latestRun) }}</small>
        </div>
      </div>
      <div class="po-ledger__stats">
        <span><small>总计</small><b>{{ summaryOf(latestRun).total }}</b></span>
        <span class="is-success"><small>成功</small><b>{{ summaryOf(latestRun).completed }}</b></span>
        <span class="is-danger"><small>失败</small><b>{{ summaryOf(latestRun).failed }}</b></span>
        <span><small>待处理</small><b>{{ summaryOf(latestRun).pending }}</b></span>
      </div>
      <div class="po-ledger__track" :aria-label="`完成 ${completionPercent(latestRun)}%`">
        <i :style="{ width: `${completionPercent(latestRun)}%` }" />
      </div>
    </div>

    <div v-if="runs.length" class="po-ledger__runs">
      <button v-for="run in runs" :key="run.runId" type="button" @click="openRun(run)">
        <span :class="`status-dot status-dot--${statusKey(run.status)}`" />
        <span class="po-ledger__run-name">
          <b>{{ formatRunDate(run) }}</b>
          <small>{{ run.runName || 'SAP BTP PO Decision' }}</small>
        </span>
        <span class="po-ledger__run-counts">
          <em>{{ summaryOf(run).completed }} 成功</em>
          <em :class="{ 'has-failures': summaryOf(run).failed > 0 }">{{ summaryOf(run).failed }} 失败</em>
        </span>
        <AppIcon name="chevron-right" />
      </button>
    </div>
    <div v-else class="po-ledger__empty">{{ loading ? '正在读取执行记录…' : '暂无执行记录' }}</div>

    <Teleport to="body">
      <div v-if="detailOpen" class="po-ledger-modal" @click.self="closeDetail">
        <section class="po-ledger-modal__panel" role="dialog" aria-modal="true" aria-label="批次执行明细">
          <header>
            <div>
              <small>RUN {{ selectedRun?.runId }}</small>
              <h3>批次执行明细</h3>
              <p>{{ selectedRun ? formatRunDate(selectedRun) : '' }}</p>
            </div>
            <button type="button" class="icon-button" @click="closeDetail"><AppIcon name="x" /></button>
          </header>

          <div v-if="selectedRun" class="po-ledger-modal__body">
            <div class="po-ledger__stats po-ledger__stats--detail">
              <span><small>总计</small><b>{{ selectedSummary.total }}</b></span>
              <span class="is-success"><small>成功（含检查点跳过）</small><b>{{ selectedSummary.completed }}</b></span>
              <span class="is-danger"><small>失败</small><b>{{ selectedSummary.failed }}</b></span>
              <span><small>待处理</small><b>{{ selectedSummary.pending }}</b></span>
            </div>

            <div class="po-ledger-modal__actions">
              <button v-if="failedWorkbook" type="button" @click="downloadFile(failedWorkbook)">
                <AppIcon name="download" />下载失败 Excel
              </button>
              <button
                v-if="failedWorkbook && selectedSummary.failed > 0"
                type="button"
                class="is-primary"
                :disabled="retrying"
                @click="confirmRetry"
              >
                <AppIcon :name="retrying ? 'loader' : 'refresh-cw'" :class="{ spin: retrying }" />
                仅重试失败 {{ selectedSummary.failed }} 条
              </button>
              <span v-if="detailLoading">正在读取文件…</span>
            </div>

            <div class="po-ledger-table-wrap">
              <table class="po-ledger-table">
                <thead><tr><th>Excel 行</th><th>Case Number</th><th>PO</th><th>Decision</th><th>状态</th><th>说明</th></tr></thead>
                <tbody>
                  <tr v-for="row in pagedRows" :key="`${row.rowIndex}-${row.po}`">
                    <td>{{ row.rowIndex }}</td>
                    <td>{{ row.caseNumber || '-' }}</td>
                    <td>{{ row.po || '-' }}</td>
                    <td>{{ row.decision || '-' }}</td>
                    <td><span class="row-status" :class="`row-status--${row.status}`">{{ rowStatusLabel(row.status) }}</span></td>
                    <td :title="row.reason">{{ row.reason || '-' }}</td>
                  </tr>
                </tbody>
              </table>
              <div v-if="!selectedRows.length" class="po-ledger__empty">该历史记录没有逐行明细。</div>
            </div>

            <footer v-if="pageCount > 1" class="po-ledger-pagination">
              <span>第 {{ page }} / {{ pageCount }} 页，共 {{ selectedRows.length }} 行</span>
              <div>
                <button type="button" :disabled="page <= 1" @click="page -= 1">上一页</button>
                <button type="button" :disabled="page >= pageCount" @click="page += 1">下一页</button>
              </div>
            </footer>
          </div>
        </section>
      </div>
    </Teleport>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { ElMessageBox } from 'element-plus'
import AppIcon from '../../../shared/ui/AppIcon.vue'
import { showAppAlert } from '../../../shared/ui/appAlert'
import {
  downloadAutomationRunFile,
  fetchAutomationRunDetail,
  fetchAutomationRuns,
  type AutomationRunFileRecord,
  type AutomationRunRecord,
} from '../webAutomationApi'

type ExecutionRow = {
  rowIndex: number
  caseNumber: string
  po: string
  decision: string
  status: string
  reason: string
}

const props = defineProps<{
  automationId: string
  refreshSignal?: unknown
}>()

const emit = defineEmits<{
  retryFailed: [payload: { run: AutomationRunRecord; file: AutomationRunFileRecord }]
}>()

const loading = ref(false)
const detailLoading = ref(false)
const retrying = ref(false)
const runs = ref<AutomationRunRecord[]>([])
const selectedRun = ref<AutomationRunRecord | null>(null)
const selectedFiles = ref<AutomationRunFileRecord[]>([])
const detailOpen = ref(false)
const page = ref(1)
const pageSize = 100

const latestRun = computed(() => runs.value[0] || null)
const selectedRows = computed<ExecutionRow[]>(() => {
  const rows = (selectedRun.value?.result as Record<string, any> | undefined)?.executionRows
  return Array.isArray(rows) ? rows : []
})
const selectedSummary = computed(() => summaryOf(selectedRun.value))
const failedWorkbook = computed(() => selectedFiles.value.find((file) => file.fileRole === 'failed_rows_excel') || null)
const pageCount = computed(() => Math.max(1, Math.ceil(selectedRows.value.length / pageSize)))
const pagedRows = computed(() => selectedRows.value.slice((page.value - 1) * pageSize, page.value * pageSize))

onMounted(() => void loadRuns())
watch(() => props.automationId, () => void loadRuns())
watch(() => props.refreshSignal, () => void loadRuns())

async function loadRuns(): Promise<void> {
  if (!props.automationId) return
  loading.value = true
  try {
    const payload = await fetchAutomationRuns({ automationId: props.automationId, page: 1, pageSize: 8 })
    const detailedRuns = await Promise.all(payload.runs.map(async (run) => {
      try {
        return (await fetchAutomationRunDetail(run.runId)).run
      } catch {
        return run
      }
    }))
    runs.value = detailedRuns.sort((left, right) => runTime(right) - runTime(left))
  } finally {
    loading.value = false
  }
}

async function openRun(run: AutomationRunRecord): Promise<void> {
  selectedRun.value = run
  selectedFiles.value = []
  page.value = 1
  detailOpen.value = true
  detailLoading.value = true
  try {
    const detail = await fetchAutomationRunDetail(run.runId)
    selectedRun.value = detail.run
    selectedFiles.value = detail.files
  } finally {
    detailLoading.value = false
  }
}

function closeDetail(): void {
  detailOpen.value = false
  selectedRun.value = null
  selectedFiles.value = []
}

async function confirmRetry(): Promise<void> {
  const run = selectedRun.value
  const file = failedWorkbook.value
  if (!run || !file || retrying.value) return
  try {
    await ElMessageBox.confirm(
      `本批次有 ${selectedSummary.value.failed} 条失败数据。是否只用失败 Excel 再执行一次？`,
      '重新执行失败数据',
      {
        confirmButtonText: '是，再执行一次',
        cancelButtonText: '否，仅保留记录',
        type: 'warning',
        closeOnClickModal: false,
        distinguishCancelAndClose: true,
      },
    )
  } catch {
    return
  }
  retrying.value = true
  emit('retryFailed', { run, file })
  closeDetail()
  retrying.value = false
}

async function downloadFile(file: AutomationRunFileRecord): Promise<void> {
  try {
    await downloadAutomationRunFile(file)
  } catch (error) {
    void showAppAlert(error instanceof Error ? error.message : '下载失败 Excel 失败。', { tone: 'warning' })
  }
}

function summaryOf(run: AutomationRunRecord | null): { total: number; completed: number; failed: number; pending: number } {
  const result = (run?.result || {}) as Record<string, any>
  const summary = result.batchSummary || {}
  const total = numberOf(summary.totalRowCount, result.uploadedRowCount)
  const failed = numberOf(summary.failedRowCount, result.taskCenter?.failedRowCount)
  const completed = numberOf(summary.completedRowCount, result.taskCenter?.completedRowCount, Math.max(0, total - failed))
  const pending = numberOf(summary.pendingRowCount, Math.max(0, total - completed - failed))
  return { total, completed, failed, pending }
}

function numberOf(...values: unknown[]): number {
  for (const value of values) {
    const number = Number(value)
    if (Number.isFinite(number) && number >= 0) return number
  }
  return 0
}

function completionPercent(run: AutomationRunRecord): number {
  const summary = summaryOf(run)
  return summary.total ? Math.min(100, Math.round((summary.completed / summary.total) * 100)) : 0
}

function statusKey(status: string): string {
  const normalized = String(status || '').toLowerCase()
  if (['running', 'started', 'pending', 'processing'].includes(normalized)) return 'running'
  return normalized === 'success' ? 'success' : 'failed'
}

function statusLabel(status: string): string {
  return statusKey(status) === 'success' ? '全部成功' : statusKey(status) === 'running' ? '执行中' : '存在失败项'
}

function rowStatusLabel(status: string): string {
  if (status === 'success') return '成功'
  if (status === 'skipped') return '检查点跳过'
  return '失败'
}

function runTime(run: AutomationRunRecord): number {
  return new Date(run.finishedAt || run.startedAt || run.createdAt || 0).getTime()
}

function formatRunDate(run: AutomationRunRecord): string {
  if (run.finishedAtBeijing || run.startedAtBeijing || run.createdAtBeijing) {
    return run.finishedAtBeijing || run.startedAtBeijing || run.createdAtBeijing || '-'
  }
  const raw = run.finishedAt || run.startedAt || run.createdAt
  if (!raw) return '-'
  const normalized = /[zZ]$|[+-]\d{2}:?\d{2}$/.test(raw) ? raw : `${raw}Z`
  const date = new Date(normalized)
  return Number.isNaN(date.getTime()) ? raw : date.toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' })
}
</script>

<style scoped>
.po-ledger { border: 1px solid #dbe5ef; border-radius: 14px; background: #fff; box-shadow: 0 8px 24px rgba(15, 23, 42, .05); overflow: hidden; }
.po-ledger__head { display: flex; align-items: center; justify-content: space-between; gap: 20px; padding: 18px 20px 14px; border-bottom: 1px solid #edf2f7; }
.po-ledger__head small, .po-ledger-modal header small { color: #0877c9; font-size: 10px; font-weight: 900; letter-spacing: .09em; }
.po-ledger__head h3, .po-ledger-modal h3 { margin: 3px 0 2px; color: #17243b; font-size: 17px; }
.po-ledger__head p, .po-ledger-modal header p { margin: 0; color: #738198; font-size: 12px; }
.po-ledger button, .po-ledger-modal button { display: inline-flex; align-items: center; justify-content: center; gap: 7px; border: 1px solid #dbe5ef; border-radius: 9px; background: #fff; color: #25344f; font: inherit; font-size: 12px; font-weight: 800; cursor: pointer; }
.po-ledger button:disabled, .po-ledger-modal button:disabled { opacity: .5; cursor: not-allowed; }
.po-ledger__head > button { min-height: 34px; padding: 0 12px; }
.po-ledger__latest { margin: 14px 16px 10px; padding: 14px; border: 1px solid #dbeafe; border-radius: 12px; background: linear-gradient(135deg, #f8fbff, #eff8ff); }
.po-ledger__latest-title { display: flex; align-items: center; gap: 9px; margin-bottom: 12px; }
.po-ledger__latest-title div { display: grid; }
.po-ledger__latest-title b { color: #17243b; font-size: 13px; }
.po-ledger__latest-title small { color: #738198; font-size: 11px; }
.po-ledger__stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
.po-ledger__stats span { display: grid; padding: 8px 10px; border: 1px solid rgba(148, 163, 184, .2); border-radius: 9px; background: rgba(255,255,255,.82); }
.po-ledger__stats small { color: #738198; font-size: 10px; }
.po-ledger__stats b { color: #17243b; font-size: 18px; }
.po-ledger__stats .is-success b { color: #07865d; }
.po-ledger__stats .is-danger b { color: #d83b4b; }
.po-ledger__track { height: 5px; margin-top: 11px; overflow: hidden; border-radius: 99px; background: #dbe8f4; }
.po-ledger__track i { display: block; height: 100%; border-radius: inherit; background: linear-gradient(90deg, #0877c9, #18a273); }
.po-ledger__runs { display: grid; padding: 4px 10px 12px; }
.po-ledger__runs > button { display: grid; grid-template-columns: auto minmax(0, 1fr) auto auto; gap: 10px; min-height: 48px; padding: 7px 10px; border-color: transparent; text-align: left; }
.po-ledger__runs > button:hover { border-color: #c8deef; background: #f7fbff; }
.po-ledger__run-name { display: grid; min-width: 0; }
.po-ledger__run-name b { color: #24334e; font-size: 12px; }
.po-ledger__run-name small { overflow: hidden; color: #8290a6; font-size: 10px; text-overflow: ellipsis; white-space: nowrap; }
.po-ledger__run-counts { display: flex; gap: 5px; }
.po-ledger__run-counts em { padding: 3px 7px; border-radius: 99px; background: #ecf8f3; color: #07865d; font-size: 10px; font-style: normal; }
.po-ledger__run-counts em.has-failures { background: #fff0f1; color: #d83b4b; }
.status-dot { width: 8px; height: 8px; border-radius: 99px; background: #94a3b8; }
.status-dot--success { background: #0c9b6c; }.status-dot--failed { background: #e54857; }.status-dot--running { background: #1688d4; animation: pulse 1.2s ease-in-out infinite; }
.po-ledger__empty { padding: 22px; color: #8290a6; font-size: 12px; text-align: center; }
.po-ledger-modal { position: fixed; inset: 0; z-index: 3100; display: grid; place-items: center; padding: 22px; background: rgba(15, 23, 42, .42); backdrop-filter: blur(3px); }
.po-ledger-modal__panel { display: flex; flex-direction: column; width: min(1100px, 96vw); max-height: 90vh; overflow: hidden; border: 1px solid #dbe5ef; border-radius: 16px; background: #fff; box-shadow: 0 24px 70px rgba(15,23,42,.24); }
.po-ledger-modal__panel > header { display: flex; align-items: flex-start; justify-content: space-between; gap: 20px; padding: 18px 22px; border-bottom: 1px solid #e8eef5; }
.icon-button { width: 34px; height: 34px; }
.po-ledger-modal__body { display: flex; flex-direction: column; min-height: 0; padding: 16px 20px 14px; }
.po-ledger__stats--detail { margin-bottom: 12px; }
.po-ledger-modal__actions { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; }
.po-ledger-modal__actions button { min-height: 34px; padding: 0 12px; }
.po-ledger-modal__actions button.is-primary { border-color: #0877c9; background: #0877c9; color: #fff; }
.po-ledger-modal__actions > span { color: #738198; font-size: 11px; }
.po-ledger-table-wrap { min-height: 0; overflow: auto; border: 1px solid #e2e9f1; border-radius: 10px; }
.po-ledger-table { width: 100%; border-collapse: collapse; color: #263650; font-size: 11px; }
.po-ledger-table th { position: sticky; top: 0; z-index: 1; padding: 9px 10px; background: #f5f8fc; color: #637087; text-align: left; white-space: nowrap; }
.po-ledger-table td { max-width: 300px; padding: 8px 10px; overflow: hidden; border-top: 1px solid #edf1f5; text-overflow: ellipsis; white-space: nowrap; }
.row-status { display: inline-flex; padding: 3px 7px; border-radius: 99px; background: #fff0f1; color: #d83b4b; font-weight: 800; }
.row-status--success { background: #eaf8f2; color: #07865d; }.row-status--skipped { background: #edf6ff; color: #0877c9; }
.po-ledger-pagination { display: flex; align-items: center; justify-content: space-between; padding-top: 11px; color: #738198; font-size: 11px; }
.po-ledger-pagination div { display: flex; gap: 6px; }.po-ledger-pagination button { min-height: 30px; padding: 0 10px; }
.spin { animation: spin .8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } } @keyframes pulse { 50% { opacity: .35; } }
@media (max-width: 760px) { .po-ledger__stats { grid-template-columns: repeat(2, 1fr); }.po-ledger__run-counts { display: none; }.po-ledger-modal { padding: 0; }.po-ledger-modal__panel { width: 100vw; max-height: 100vh; height: 100vh; border-radius: 0; } }
</style>
