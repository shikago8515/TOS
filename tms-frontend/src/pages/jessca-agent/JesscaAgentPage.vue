<template>
  <ExcelProcessPageShell
    title="Jessca Agent 试点"
    subtitle="仅用于本地验证：先生成计划，再明确确认执行。"
    :stats="pageStats"
    :toolbar-status="toolbarStatus"
    :actions="toolbarActions"
  >
    <ExcelResultNotice
      :visible="Boolean(noticeMessage)"
      :tone="noticeTone"
      :message="noticeMessage"
    />
    <p v-if="pageState.errorMessage" class="agent-screen-reader-alert" role="alert">
      {{ pageState.errorMessage }}
    </p>

    <div class="jane-grid">
      <div class="jane-main">
        <section class="agent-goal jane-section">
          <div class="jane-section__head">
            <h3>目标说明</h3>
            <span class="jane-section__badge">本地验证</span>
          </div>
          <textarea
            v-model.trim="goal"
            class="agent-goal__input"
            :disabled="busy"
            aria-label="目标说明"
            maxlength="200"
            placeholder="例如：核对发票与参考表的价格差异并导出结果"
            @input="clearPlanForInputChange"
          />
        </section>

        <div class="agent-upload" :class="{ 'agent-upload--busy': busy }" :aria-disabled="busy">
          <ExcelUploadSection
            :fields="uploadFields"
            :processing="busy"
            :progress="uploadProgress"
            badge="2 组必传"
            @update:files="updateUploadFiles"
          />
        </div>

        <section v-if="run" class="agent-plan" aria-live="polite">
          <header class="agent-plan__header">
            <div>
              <h3>执行计划</h3>
              <p>{{ statusMessage }}</p>
            </div>
            <span class="agent-plan__status">{{ run.status }}</span>
          </header>

          <template v-if="run.plan">
            <dl class="agent-plan__details">
              <div>
                <dt>计划动作</dt>
                <dd>{{ run.plan.action }}</dd>
              </div>
              <div>
                <dt>计划摘要</dt>
                <dd>{{ run.plan.summary }}</dd>
              </div>
            </dl>

            <div v-if="run.plan.missingInputs.length > 0" class="agent-plan__warning">
              缺少输入：{{ run.plan.missingInputs.join('、') }}
            </div>
            <ul v-if="run.plan.warnings.length > 0" class="agent-plan__warnings">
              <li v-for="warning in run.plan.warnings" :key="warning">{{ warning }}</li>
            </ul>
          </template>

          <div v-if="run.status === 'awaiting_confirmation'" class="agent-confirmation">
            <strong>确认前请核对计划动作和下列已选文件：</strong>
            <ul>
              <li v-for="file in selectedFileNames" :key="file">{{ file }}</li>
            </ul>
          </div>

          <ResultSummary
            v-if="resultSummaryItems.length > 0"
            :items="resultSummaryItems"
            :status="run.status === 'succeeded' ? 'success' : 'error'"
            :warnings="run.result?.historyWarnings ?? []"
          />
        </section>
      </div>

      <aside class="jane-side">
        <section class="agent-health" role="status">
          <h3>本地 Agent 状态</h3>
          <p v-if="healthLoading">正在检查本地服务…</p>
          <template v-else-if="health">
            <p>服务：{{ health.reachable ? '已启用' : '未启用' }}</p>
            <p>模型：{{ health.modelName || '未配置' }}</p>
            <p>{{ health.message }}</p>
          </template>
          <p v-else>暂时无法读取本地 Agent 状态。</p>
        </section>
        <FilePrecheckPanel :groups="fileGroups" />
        <RouterLink v-if="showInvoiceFallback" class="agent-fallback" to="/jessca">
          返回原 Invoice 核对
        </RouterLink>
      </aside>
    </div>
  </ExcelProcessPageShell>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'

import { buildExcelFileGroups, ExcelProcessPageShell, ExcelResultNotice, ExcelUploadSection, type ExcelFileField, type ExcelNoticeTone, type ExcelPageStat, type ExcelToolbarAction } from '../../shared/ui/excel-process'
import FilePrecheckPanel from '../../shared/ui/FilePrecheckPanel.vue'
import ResultSummary from '../../shared/ui/ResultSummary.vue'
import type { ProcessSummaryItem } from '../../shared/process/processHistory'
import {
  buildJesscaAgentResultDownloadUrl,
  cancelJesscaAgentRun,
  confirmJesscaAgentRun,
  createJesscaAgentRun,
  getJesscaAgentHealth,
  getJesscaAgentRun,
  planJesscaAgentRun,
  type JesscaAgentHealth,
  type JesscaAgentRun,
} from './jesscaAgentApi'
import {
  applyJesscaAgentPlan,
  applyJesscaAgentRun,
  beginJesscaAgentConfirmation,
  buildAgentStatusMessage,
  canCancelRun,
  canConfirmRun,
  canGeneratePlan,
  clearJesscaAgentConfirmation,
  createInitialJesscaAgentPageState,
  loadPersistedRunId,
  normalizeJesscaAgentError,
  savePersistedRunId,
  shouldPollJesscaAgentRun,
} from './jesscaAgentModel'
import {
  JesscaAgentRequestCoordinator,
  buildJesscaAgentConfirmationFileNames,
  limitJesscaAgentUploadFiles,
  recoverJesscaAgentPlanFailure,
} from './jesscaAgentPageController'

const invoiceFiles = ref<File[]>([])
const referenceFiles = ref<File[]>([])
const tcInvoiceFiles = ref<File[]>([])
const goal = ref('核对发票与参考表的价格差异并导出结果')
const pageState = shallowRef(createInitialJesscaAgentPageState())
const health = ref<JesscaAgentHealth | null>(null)
const healthLoading = ref(true)
const uploadProgress = ref(0)
const creating = ref(false)
const planning = ref(false)
const confirming = ref(false)
const cancelling = ref(false)
const planningFailed = ref(false)
let pollTimer: ReturnType<typeof setInterval> | null = null
let pageDisposed = false
const requestCoordinator = new JesscaAgentRequestCoordinator()

const run = computed(() => pageState.value.run)
const busy = computed(() => creating.value || planning.value || confirming.value || cancelling.value)
const fileGroups = computed(() => buildExcelFileGroups(uploadFields.value))
const selectedFileNames = computed(() => run.value
  ? buildJesscaAgentConfirmationFileNames(run.value)
  : [])
const canCreateRun = computed(() => Boolean(goal.value.trim()) && invoiceFiles.value.length > 0 && referenceFiles.value.length === 1)
const canPlanExistingRun = computed(() => !planningFailed.value && canGeneratePlan(pageState.value))
const canConfirmExistingRun = computed(() => !planningFailed.value && canConfirmRun(pageState.value))
const statusMessage = computed(() => buildAgentStatusMessage(pageState.value))
const noticeMessage = computed(() => pageState.value.errorMessage || statusMessage.value)
const noticeTone = computed<ExcelNoticeTone>(() => {
  if (pageState.value.errorMessage || run.value?.status === 'failed') return 'error'
  if (run.value?.status === 'blocked' || !health.value?.reachable) return 'warning'
  if (run.value?.status === 'succeeded') return 'success'
  return 'info'
})
const showInvoiceFallback = computed(
  () => planningFailed.value || !health.value?.reachable || run.value?.status === 'failed',
)
const resultSummaryItems = computed<ProcessSummaryItem[]>(() => {
  const result = run.value?.result
  if (!result) return []
  return [
    { label: '发票数量', value: String(result.invoiceCount) },
    { label: '项目数量', value: String(result.totalItems) },
    { label: '处理结果', value: result.message },
  ]
})
const pageStats = computed<ExcelPageStat[]>(() => [
  { id: 'selected-files', label: '已选文件', value: selectedFileNames.value.length, icon: 'files', tone: 'blue' },
  { id: 'plan-version', label: '计划版本', value: run.value?.planVersion ?? 0, icon: 'clipboard', tone: 'slate' },
])
const toolbarStatus = computed(() => healthLoading.value
  ? '正在检查本地 Agent 服务'
  : `${health.value?.reachable ? '本地服务可用' : '本地服务不可用'} · ${run.value?.status ?? '等待创建任务'}`)
const toolbarActions = computed<ExcelToolbarAction[]>(() => [
  {
    id: 'cancel',
    label: cancelling.value ? '取消中…' : '取消任务',
    icon: 'x-circle',
    visible: Boolean(run.value && canCancelRun(run.value)),
    disabled: busy.value,
    onClick: cancelRun,
  },
  {
    id: 'download',
    label: '下载结果',
    icon: 'download',
    visible: run.value?.status === 'succeeded' && Boolean(run.value.result),
    disabled: busy.value,
    onClick: downloadResult,
  },
  {
    id: 'plan',
    label: planning.value || creating.value ? '生成计划中…' : run.value?.status === 'awaiting_confirmation' ? '重新生成计划' : '生成计划',
    icon: planning.value || creating.value ? 'loader' : 'clipboard',
    primary: true,
    visible: !run.value || canPlanExistingRun.value,
    disabled: busy.value || (run.value ? !canPlanExistingRun.value : !canCreateRun.value),
    onClick: generatePlan,
  },
  {
    id: 'confirm',
    label: confirming.value ? '执行中…' : '确认执行',
    icon: confirming.value ? 'loader' : 'play-circle',
    primary: true,
    visible: run.value?.status === 'awaiting_confirmation',
    disabled: busy.value || !canConfirmExistingRun.value,
    onClick: confirmRun,
  },
])
const uploadFields = computed<ExcelFileField[]>(() => [
  { id: 'invoice', label: '发票文件（可多选，最多20个）', files: invoiceFiles.value, multiple: true, accept: '.xls,.xlsx,.xlsm', acceptLabel: '支持 .xls / .xlsx / .xlsm' },
  { id: 'reference', label: '参考表文件', files: referenceFiles.value, expectedCount: 1, accept: '.xls,.xlsx,.xlsm', acceptLabel: '支持 .xls / .xlsx / .xlsm' },
  { id: 'tc-invoice', label: 'TC INV PDF（可多选，最多20个）', files: tcInvoiceFiles.value, multiple: true, required: false, accept: '.pdf', acceptLabel: '支持 .pdf' },
])

onMounted(() => {
  void loadHealth()
  void restorePersistedRun()
})

onBeforeUnmount(() => {
  pageDisposed = true
  stopPolling()
  requestCoordinator.dispose()
})

watch([run, busy], () => {
  if (shouldPollJesscaAgentRun(run.value) && !busy.value) {
    startPolling()
  } else {
    stopPolling()
  }
}, { immediate: true })

function updateUploadFiles(fieldId: string, files: File[]): void {
  if (busy.value) return
  clearPlanForInputChange()
  const limitedFiles = limitJesscaAgentUploadFiles(fieldId, files)
  if (limitedFiles.errorMessage) {
    pageState.value = { ...pageState.value, errorMessage: limitedFiles.errorMessage }
    return
  }
  if (fieldId === 'invoice') invoiceFiles.value = limitedFiles.files
  if (fieldId === 'reference') referenceFiles.value = limitedFiles.files
  if (fieldId === 'tc-invoice') tcInvoiceFiles.value = limitedFiles.files
}

function clearPlanForInputChange(): void {
  if (busy.value) return
  requestCoordinator.invalidate()
  savePersistedRunId(window.localStorage, null)
  planningFailed.value = false
  if (run.value) {
    pageState.value = createInitialJesscaAgentPageState()
  }
}

async function loadHealth(): Promise<void> {
  healthLoading.value = true
  try {
    const nextHealth = await getJesscaAgentHealth()
    if (pageDisposed) return
    health.value = nextHealth
  } catch (error) {
    if (pageDisposed) return
    pageState.value = { ...pageState.value, errorMessage: normalizeJesscaAgentError(error) }
  } finally {
    if (!pageDisposed) healthLoading.value = false
  }
}

async function restorePersistedRun(): Promise<void> {
  const runId = loadPersistedRunId(window.localStorage)
  if (!runId) return
  const ticket = requestCoordinator.begin(runId)
  try {
    const recoveredRun = await getJesscaAgentRun(runId)
    if (!requestCoordinator.isCurrent(ticket) || recoveredRun.runId !== runId) return
    pageState.value = applyJesscaAgentRun(pageState.value, recoveredRun)
  } catch (error) {
    if (!requestCoordinator.isCurrent(ticket)) return
    savePersistedRunId(window.localStorage, null)
    pageState.value = { ...pageState.value, errorMessage: normalizeJesscaAgentError(error) }
  }
}

async function generatePlan(): Promise<void> {
  if (busy.value) return
  const existingRun = run.value
  if (existingRun) {
    if (planningFailed.value || !canGeneratePlan(pageState.value)) return
    await replanExistingRun(existingRun)
    return
  }
  if (!canCreateRun.value || !referenceFiles.value[0]) {
    pageState.value = { ...pageState.value, errorMessage: '请填写目标说明，并上传发票文件和 1 个参考表文件。' }
    return
  }
  creating.value = true
  uploadProgress.value = 0
  const ticket = requestCoordinator.begin('creating')
  try {
    const createdRun = await createJesscaAgentRun({
      goal: goal.value.trim(),
      invoices: invoiceFiles.value,
      referenceFile: referenceFiles.value[0],
      tcInvoiceFiles: tcInvoiceFiles.value,
    }, (percentage) => { uploadProgress.value = percentage })
    if (!requestCoordinator.isCurrent(ticket)) return
    pageState.value = applyJesscaAgentRun(pageState.value, createdRun)
    planningFailed.value = false
    savePersistedRunId(window.localStorage, createdRun.runId)
    await replanExistingRun(createdRun)
  } catch (error) {
    if (!requestCoordinator.isCurrent(ticket)) return
    pageState.value = { ...pageState.value, errorMessage: normalizeJesscaAgentError(error) }
  } finally {
    creating.value = false
  }
}

async function replanExistingRun(existingRun: JesscaAgentRun): Promise<void> {
  if (planning.value || planningFailed.value || !canGeneratePlan(pageState.value) || run.value?.runId !== existingRun.runId) return
  planning.value = true
  const ticket = requestCoordinator.begin(existingRun.runId)
  try {
    const response = await planJesscaAgentRun(existingRun.runId)
    if (!requestCoordinator.isCurrent(ticket) || run.value?.runId !== existingRun.runId) return
    pageState.value = applyJesscaAgentPlan(pageState.value, response)
    planningFailed.value = false
  } catch (error) {
    if (!requestCoordinator.isCurrent(ticket)) return
    clearJesscaAgentConfirmation(pageState.value)
    planningFailed.value = true
    const failureRecovery = await recoverJesscaAgentPlanFailure({
      coordinator: requestCoordinator,
      planningTicket: ticket,
      getRun: getJesscaAgentRun,
    })
    if (failureRecovery.run && run.value?.runId === existingRun.runId) {
      pageState.value = applyJesscaAgentRun(pageState.value, failureRecovery.run)
    }
    if (failureRecovery.fallbackNeeded) {
      pageState.value = { ...pageState.value, errorMessage: normalizeJesscaAgentError(error) }
    }
  } finally {
    planning.value = false
  }
}

async function confirmRun(): Promise<void> {
  const currentRun = run.value
  if (!currentRun || busy.value || planningFailed.value || !canConfirmRun(pageState.value)) return
  const attempt = beginJesscaAgentConfirmation(pageState.value)
  if (!attempt) return
  confirming.value = true
  const ticket = requestCoordinator.begin(currentRun.runId)
  pageState.value = {
    ...attempt.state,
    status: 'running',
    run: { ...currentRun, status: 'running' },
  }
  try {
    const completedRun = await confirmJesscaAgentRun(
      currentRun.runId,
      attempt.credential.planVersion,
      attempt.credential.confirmationToken,
    )
    if (!requestCoordinator.isCurrent(ticket) || run.value?.runId !== currentRun.runId) return
    pageState.value = applyJesscaAgentRun(pageState.value, completedRun)
  } catch (error) {
    if (!requestCoordinator.isCurrent(ticket)) return
    pageState.value = {
      ...pageState.value,
      status: 'failed',
      run: pageState.value.run ? { ...pageState.value.run, status: 'failed' } : null,
      errorMessage: normalizeJesscaAgentError(error),
    }
  } finally {
    confirming.value = false
  }
}

async function cancelRun(): Promise<void> {
  const currentRun = run.value
  if (!currentRun || busy.value || !canCancelRun(currentRun)) return
  cancelling.value = true
  const ticket = requestCoordinator.begin(currentRun.runId)
  try {
    const cancelledRun = await cancelJesscaAgentRun(currentRun.runId)
    if (!requestCoordinator.isCurrent(ticket) || run.value?.runId !== currentRun.runId) return
    pageState.value = applyJesscaAgentRun(pageState.value, cancelledRun)
  } catch (error) {
    if (!requestCoordinator.isCurrent(ticket)) return
    pageState.value = { ...pageState.value, errorMessage: normalizeJesscaAgentError(error) }
  } finally {
    cancelling.value = false
  }
}

async function downloadResult(): Promise<void> {
  const currentRun = run.value
  if (!currentRun || currentRun.status !== 'succeeded') return
  try {
    window.open(await buildJesscaAgentResultDownloadUrl(currentRun.runId), '_blank', 'noopener')
  } catch (error) {
    pageState.value = { ...pageState.value, errorMessage: normalizeJesscaAgentError(error) }
  }
}

function startPolling(): void {
  if (pollTimer) return
  pollTimer = setInterval(() => { void refreshRun() }, 3_000)
}

function stopPolling(): void {
  if (!pollTimer) return
  clearInterval(pollTimer)
  pollTimer = null
}

async function refreshRun(): Promise<void> {
  const currentRun = run.value
  if (!currentRun || busy.value || !shouldPollJesscaAgentRun(currentRun)) return
  const ticket = requestCoordinator.beginPolling(currentRun.runId)
  if (!ticket) return
  try {
    const refreshedRun = await getJesscaAgentRun(currentRun.runId)
    if (!requestCoordinator.isCurrent(ticket) || run.value?.runId !== currentRun.runId) return
    pageState.value = applyJesscaAgentRun(pageState.value, refreshedRun)
    if (!shouldPollJesscaAgentRun(refreshedRun)) requestCoordinator.invalidate()
  } catch (error) {
    if (!requestCoordinator.isCurrent(ticket)) return
    stopPolling()
    pageState.value = { ...pageState.value, errorMessage: normalizeJesscaAgentError(error) }
  } finally {
    requestCoordinator.finishPolling(ticket)
  }
}
</script>

<style scoped lang="scss">
@use '../../shared/styles/jane-page.scss';

.agent-goal,
.agent-plan,
.agent-health {
  padding: 20px;
  background: #ffffff;
  border: 1px solid #e8eef3;
  border-radius: 16px;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.04);
}

.agent-goal__input {
  width: 100%;
  min-height: 88px;
  padding: 12px;
  color: #1e293b;
  font: inherit;
  line-height: 1.5;
  resize: vertical;
  background: #f8fafc;
  border: 1px solid #dbe5ee;
  border-radius: 10px;
}

.agent-upload--busy {
  cursor: not-allowed;
  opacity: 0.65;
  pointer-events: none;
}

.agent-screen-reader-alert {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

.agent-plan { margin-top: 20px; }
.agent-plan__header { display: flex; justify-content: space-between; gap: 16px; }
.agent-plan__header h3, .agent-plan__header p, .agent-health h3, .agent-health p { margin: 0; }
.agent-plan__header p, .agent-health p { margin-top: 6px; color: #64748b; line-height: 1.5; }
.agent-plan__status { height: fit-content; padding: 4px 10px; color: #0f766e; font-size: 12px; font-weight: 700; background: #f0fdfa; border-radius: 999px; }
.agent-plan__details { display: grid; gap: 12px; margin: 18px 0 0; }
.agent-plan__details div { padding: 12px; background: #f8fafc; border-radius: 10px; }
.agent-plan__details dt { color: #64748b; font-size: 12px; }
.agent-plan__details dd { margin: 4px 0 0; color: #1e293b; overflow-wrap: anywhere; }
.agent-plan__warning, .agent-confirmation { margin-top: 14px; padding: 12px; color: #92400e; background: #fffbeb; border: 1px solid #fde68a; border-radius: 10px; }
.agent-plan__warnings, .agent-confirmation ul { margin: 10px 0 0; padding-left: 20px; }
.agent-plan__warnings { color: #92400e; }
.agent-health { margin-bottom: 20px; }
.agent-fallback { display: block; padding: 12px 16px; color: #0f766e; font-weight: 700; text-align: center; background: #f0fdfa; border: 1px solid #99f6e4; border-radius: 10px; }

@media (max-width: 720px) {
  .agent-plan__header { display: grid; }
  .agent-plan__status { justify-self: start; }
}
</style>
