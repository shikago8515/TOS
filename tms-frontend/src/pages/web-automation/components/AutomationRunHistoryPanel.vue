<template>
  <AutomationRunHistoryDrawerShell
    :open="drawerOpen"
    :trigger-title="text('执行记录')"
    :trigger-summary="triggerSummary"
    :eyebrow="text('运行记录')"
    :title="text('执行记录')"
    :subtitle="`${text('最近')} ${runs.length} ${text('次任务')}`"
    :aria-label="text('执行记录')"
    @open="openDrawer"
    @close="closeDrawer"
  >
    <template #toolbar>
        <div class="run-history-drawer__toolbar">
          <button class="run-history-action" type="button" :disabled="loading" @click="loadRuns">
            <AppIcon name="refresh-cw" :class="{ spin: loading }" />
            {{ text('刷新') }}
          </button>
          <button class="run-history-action run-history-action--primary" type="button" @click="openAllRuns">
            <AppIcon name="external-link" />
            {{ text('全部') }}
          </button>
          <span class="run-history-toolbar-sep" />
          <el-date-picker
            v-model="dateFrom"
            type="date"
            value-format="YYYY-MM-DD"
            :placeholder="text('开始日期')"
            clearable
            @change="reloadRuns"
          />
          <span class="run-history-date-dash">-</span>
          <el-date-picker
            v-model="dateTo"
            type="date"
            value-format="YYYY-MM-DD"
            :placeholder="text('结束日期')"
            clearable
            @change="reloadRuns"
          />
        </div>
    </template>

    <template #default>
        <div v-if="runs.length" class="run-history-list">
          <div
            v-for="run in runs"
            :key="run.runId"
            class="run-history-row"
            :class="{ 'run-history-row--active': expandedRunId === run.runId }"
          >
            <button class="run-history-row__body" type="button" @click="toggleRun(run)">
            <span class="run-history-row__status" :class="`run-history-row__status--${statusKey(run.status)}`" />
            <span class="run-history-row__main">
              <b>{{ statusLabel(run.status) }}</b>
              <small>{{ run.finishedAtBeijing || run.startedAtBeijing || run.createdAtBeijing || formatDate(run.finishedAt || run.startedAt || run.createdAt) }}</small>
            </span>
            <em>{{ run.finishedAt ? text('完成') : text('详情') }}</em>
            </button>
            <button
              class="run-history-row__delete"
              type="button"
              :disabled="deletingRunId === run.runId"
              :title="text('删除执行记录')"
              @click.stop="deleteRun(run)"
            >
              <AppIcon :name="deletingRunId === run.runId ? 'loader' : 'trash'" :class="{ spin: deletingRunId === run.runId }" />
            </button>
          </div>
        </div>
        <div v-else class="run-history-empty">
          {{ loading ? text('正在读取执行记录...') : text('暂无执行记录') }}
        </div>
    </template>
  </AutomationRunHistoryDrawerShell>

  <Teleport to="body">
    <AutomationRunFilesModal
      :open="filesModalOpen"
      :files="files"
      :loading="detailLoading"
      :extra-action-label="failedRowsRetryLabel"
      :extra-action-disabled="!failedRowsFile"
      @extra-action="retryFailedRows"
      @close="handleCloseFilesModal"
    />
  </Teleport>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { onBeforeRouteLeave, useRouter } from 'vue-router'
import { ElMessageBox } from 'element-plus'
import AppIcon from '../../../shared/ui/AppIcon.vue'
import { useAppLanguage } from '../../../shared/i18n/appLanguage'
import { showAppAlert } from '../../../shared/ui/appAlert'
import AutomationRunFilesModal from '../../automation-runs/components/AutomationRunFilesModal.vue'
import AutomationRunHistoryDrawerShell from './AutomationRunHistoryDrawerShell.vue'
import {
  deleteAutomationRunRecord,
  fetchAutomationRunDetail,
  fetchAutomationRuns,
  type AutomationRunFileRecord,
  type AutomationRunRecord,
} from '../webAutomationApi'

const props = withDefaults(defineProps<{
  automationId: string
  pageSize?: number
  refreshSignal?: unknown
  enableFailedRowsRetry?: boolean
}>(), {
  pageSize: 8,
  enableFailedRowsRetry: false,
})

const emit = defineEmits<{
  retryFailed: [payload: { run: AutomationRunRecord; file: AutomationRunFileRecord }]
}>()

defineExpose({ refresh: loadRuns })

const router = useRouter()
const { isEnglish, text } = useAppLanguage()
const drawerOpen = ref(false)
const loading = ref(false)
const detailLoading = ref(false)
const runs = ref<AutomationRunRecord[]>([])
const files = ref<AutomationRunFileRecord[]>([])
const filesModalOpen = ref(false)
const expandedRunId = ref('')
const selectedRun = ref<AutomationRunRecord | null>(null)
const deletingRunId = ref('')
const dateFrom = ref('')
const dateTo = ref('')

const triggerSummary = computed(() => {
  if (loading.value) return text('同步中')
  if (!runs.value.length) return text('暂无记录')
  const latest = runs.value[0]
  return `${statusLabel(latest.status)} · ${formatRunDate(latest)}`
})
const failedRowsFile = computed(() => files.value.find((file) => file.fileRole === 'failed_rows_excel') || null)
const failedRowsCount = computed(() => {
  const result = (selectedRun.value?.result || {}) as Record<string, any>
  const count = Number(result.batchSummary?.failedRowCount ?? result.taskCenter?.failedRowCount ?? 0)
  return Number.isFinite(count) && count > 0 ? count : 0
})
const failedRowsRetryLabel = computed(() => {
  if (!props.enableFailedRowsRetry || !failedRowsFile.value || failedRowsCount.value <= 0) return ''
  return `仅重试失败 ${failedRowsCount.value} 条`
})

onMounted(() => {
  void loadRuns()
})

onBeforeRouteLeave(() => {
  resetOverlayState()
})

onDeactivated(() => {
  resetOverlayState()
})

onBeforeUnmount(() => {
  resetOverlayState()
})

watch(() => props.automationId, () => {
  expandedRunId.value = ''
  selectedRun.value = null
  files.value = []
  void loadRuns()
})

watch(() => props.refreshSignal, () => {
  void loadRuns()
})

function reloadRuns(): void {
  expandedRunId.value = ''
  selectedRun.value = null
  files.value = []
  void loadRuns()
}

async function loadRuns(): Promise<void> {
  if (!props.automationId) return
  loading.value = true
  try {
    const payload = await fetchAutomationRuns({
      automationId: props.automationId,
      dateFrom: dateFrom.value || undefined,
      dateTo: dateTo.value || undefined,
      page: 1,
      pageSize: props.pageSize,
    })
    runs.value = payload.runs.sort((a, b) => {
      const aTime = new Date(a.finishedAt || a.startedAt || a.createdAt || 0).getTime()
      const bTime = new Date(b.finishedAt || b.startedAt || b.createdAt || 0).getTime()
      return bTime - aTime
    })
  } finally {
    loading.value = false
  }
}

function openDrawer(): void {
  drawerOpen.value = true
  void loadRuns()
}

function closeDrawer(): void {
  resetOverlayState()
}

function resetOverlayState(): void {
  drawerOpen.value = false
  filesModalOpen.value = false
  files.value = []
  expandedRunId.value = ''
  selectedRun.value = null
}

function handleCloseFilesModal(): void {
  filesModalOpen.value = false
  closeDrawer()
}

async function toggleRun(run: AutomationRunRecord): Promise<void> {
  if (expandedRunId.value === run.runId) {
    expandedRunId.value = ''
    selectedRun.value = null
    files.value = []
    filesModalOpen.value = false
    return
  }
  expandedRunId.value = run.runId
  selectedRun.value = run
  files.value = []
  if (!filesModalOpen.value) {
    filesModalOpen.value = true
  }
  detailLoading.value = true
  try {
    const detail = await fetchAutomationRunDetail(run.runId)
    selectedRun.value = detail.run
    files.value = detail.files
  } finally {
    detailLoading.value = false
  }
}

function retryFailedRows(): void {
  const run = selectedRun.value
  const file = failedRowsFile.value
  if (!props.enableFailedRowsRetry || !run || !file) return
  emit('retryFailed', { run, file })
  resetOverlayState()
}

async function deleteRun(run: AutomationRunRecord): Promise<void> {
  if (deletingRunId.value) return
  const confirmed = await confirmDeleteRun()
  if (!confirmed) return
  deletingRunId.value = run.runId
  try {
    await deleteAutomationRunRecord(run.runId)
    runs.value = runs.value.filter((item) => item.runId !== run.runId)
    if (expandedRunId.value === run.runId) {
      expandedRunId.value = ''
      selectedRun.value = null
      files.value = []
    }
    void showAppAlert(text('执行记录已删除。'), {
      tone: 'success',
      compact: true,
      autoCloseMs: 1000,
    })
  } catch (error) {
    void showAppAlert(text(readErrorMessage(error, '删除执行记录失败。')), { tone: 'warning' })
  } finally {
    deletingRunId.value = ''
    void loadRuns()
  }
}

async function confirmDeleteRun(): Promise<boolean> {
  try {
    await ElMessageBox.confirm(
      text('确认删除这条执行记录？'),
      text('删除执行记录'),
      {
        confirmButtonText: text('确认删除'),
        cancelButtonText: text('取消'),
        type: 'warning',
        closeOnClickModal: false,
        distinguishCancelAndClose: true,
      },
    )
    return true
  } catch {
    return false
  }
}

function openAllRuns(): void {
  closeDrawer()
  void router.push({ path: '/automation-runs', query: { automationId: props.automationId } })
}

function statusLabel(status: string): string {
  const labels: Record<string, string> = {
    running: '执行中',
    started: '执行中',
    pending: '执行中',
    processing: '执行中',
    success: '成功',
    partial: '部分成功',
    failed: '失败',
    canceled: '已取消',
  }
  return labels[statusKey(status)] ? text(labels[statusKey(status)]) : status || '-'
}

function statusKey(status: string): string {
  const normalized = String(status || '').trim().toLowerCase()
  if (['started', 'pending', 'processing'].includes(normalized)) return 'running'
  if (['partial', 'interrupted'].includes(normalized)) return 'partial'
  return normalized || 'running'
}

function formatDate(value?: string): string {
  if (!value) return '-'
  const date = new Date(normalizeBackendDate(value))
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(isEnglish.value ? 'en-US' : 'zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' })
}

function formatRunDate(run: AutomationRunRecord): string {
  return run.finishedAtBeijing || run.startedAtBeijing || run.createdAtBeijing || formatDate(run.finishedAt || run.startedAt || run.createdAt)
}

function normalizeBackendDate(value: string): string {
  const trimmed = String(value || '').trim()
  if (!trimmed) return trimmed
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(trimmed)) return trimmed
  return `${trimmed}Z`
}

function readErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}

</script>

<style scoped>
.run-history-row small {
  color: var(--history-muted);
  font-size: 11px;
}
.run-history-list {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 8px 12px;
}
.run-history-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--history-radius);
  background: #fff;
  text-align: left;
}
.run-history-row:hover,
.run-history-row--active {
  background: color-mix(in srgb, var(--history-soft) 42%, #fff);
  border-color: color-mix(in srgb, var(--history-accent) 34%, #fff);
}
.run-history-row__body {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  min-width: 0;
  min-height: 46px;
  padding: 10px 4px 10px 10px;
  border: 0;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
}
.run-history-row__delete {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  margin-right: 5px;
  border: 0;
  border-radius: calc(var(--history-radius) - 3px);
  background: transparent;
  color: var(--history-danger);
  cursor: pointer;
}
.run-history-row__delete:hover:not(:disabled) {
  background: #fef2f2;
}
.run-history-row__delete:disabled {
  opacity: .5;
  cursor: wait;
}
.run-history-row__status {
  width: 8px;
  height: 8px;
  border-radius: 99px;
  background: #94a3b8;
}
.run-history-row__status--success { background: var(--history-success); }
.run-history-row__status--partial { background: #d97706; }
.run-history-row__status--failed { background: var(--history-danger); }
.run-history-row__status--running { background: var(--history-accent); animation: pulse 1.4s ease-in-out infinite; }
.run-history-row__main {
  min-width: 0;
}
.run-history-row__main b,
.run-history-row__main small {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.run-history-row__main b {
  color: var(--history-ink);
  font-size: 12px;
}
.run-history-row em {
  color: var(--history-muted);
  font-size: 10px;
  font-style: normal;
  font-weight: 800;
}
.run-history-empty {
  padding: 18px;
  color: var(--history-muted);
  font-size: 12px;
  text-align: center;
}
.spin {
  animation: spin .8s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }
@keyframes pulse {
  0%, 100% { opacity: .5; transform: scale(.9); }
  50% { opacity: 1; transform: scale(1.15); }
}
</style>
