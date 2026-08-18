<template>
  <main class="tos-agent-page">
    <header class="tos-agent-page__header">
      <div>
        <h1>TOS Agent</h1>
        <p>自然语言描述目标并附加混合文件；Agent 先分析并生成计划，确认后才执行。</p>
      </div>
      <div class="tos-agent-page__status">
        <span :class="`agent-status agent-status--${workspaceView.tone}`">{{ workspaceView.label }}</span>
        <small>{{ connectionStatus }}</small>
      </div>
    </header>

    <div v-if="errorMessage" class="tos-agent-page__notice" role="alert">
      {{ errorMessage }}
      <button type="button" aria-label="关闭错误提示" @click="errorMessage = ''">×</button>
    </div>

    <div class="tos-agent-workspace">
      <section
        class="tos-agent-workspace__conversation"
        :class="{ 'tos-agent-workspace__conversation--drag-active': workspaceDragActive }"
        @dragenter="handleWorkspaceDragEnter"
        @dragover="handleWorkspaceDragOver"
        @dragleave="handleWorkspaceDragLeave"
        @drop.capture="handleWorkspaceDrop"
      >
        <div
          v-if="workspaceDragActive"
          class="tos-agent-workspace__drop-overlay"
          role="status"
          aria-live="polite"
        >
          松开即可添加文件
        </div>
        <div v-if="loading" class="tos-agent-page__loading" role="status">正在恢复 Agent 会话…</div>
        <AgentConversationPane
          v-else
          :thread-id="thread?.threadId ?? null"
          :messages="thread?.messages ?? []"
          :attachments="thread?.attachments ?? []"
          :run="currentRun"
        />
        <AgentComposer
          ref="composer"
          v-model="draft"
          :files="composerFiles"
          :disabled="composerDisabled"
          :submitting="submitting"
          :upload-progress="uploadProgress"
          @update:files="composerFiles = $event"
          @draft-change="handleDraftChange"
          @submit="submitMessage"
        />
      </section>

      <AgentWorkspaceSidebar :view="workspaceView">
        <template #details>
          <AgentExecutionPanel
            :run="currentRun"
            :attachments="thread?.attachments ?? []"
            :busy="actionBusy"
            :confirmation-ready="confirmationReady"
            @confirm="confirmRun"
            @cancel="cancelRun"
            @replan="createRecoveryPlan"
            @skip-tc-inv="skipTcInvoice"
            @replace-file="focusFileInput"
          />
        </template>
        <template #history>
          <AgentThreadHistory
            :threads="threadSummaries"
            :active-thread-id="thread?.threadId ?? null"
            :loading="historyLoading"
            :error="historyError"
            :creating="creatingThread"
            :switching-thread-id="switchingThreadId"
            @create="newConversation"
            @select="switchConversation"
            @retry="loadThreadSummaries"
          />
        </template>
      </AgentWorkspaceSidebar>
    </div>
  </main>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import {
  cancelAgentRun,
  confirmAgentRun,
  createAgentThread,
  getAgentThread,
  listAgentThreads,
  normalizeTosAgentError,
  requestAgentConfirmationChallenge,
  submitAgentMessage,
} from './tosAgentApi'
import { openAgentEventStream } from './tosAgentEventStream'
import type {
  AgentEvent,
  AgentTaskRun,
  AgentThread,
  AgentThreadSummary,
  TaskRunStatus,
  TosAgentPageState,
} from './tosAgentModel'
import {
  applyAgentEvent,
  applyAgentThreadSnapshot,
  clearConfirmation,
  createInitialTosAgentPageState,
  rememberConfirmation,
} from './tosAgentModel'
import {
  canSubmitMessage,
  createRequestCoordinator,
  deriveWorkspaceView,
  hasUnsavedComposerInput,
  isRunBusy,
  loadPersistedThreadId,
  savePersistedThreadId,
  upsertThreadSummary,
  validateComposerFiles,
} from './tosAgentPageController'
import AgentComposer from './components/AgentComposer.vue'
import AgentConversationPane from './components/AgentConversationPane.vue'
import AgentExecutionPanel from './components/AgentExecutionPanel.vue'
import AgentThreadHistory from './components/AgentThreadHistory.vue'
import AgentWorkspaceSidebar from './components/AgentWorkspaceSidebar.vue'

import './tos-agent.scss'

interface ComposerExpose {
  focusFileInput: () => void
  addFiles: (files: readonly File[]) => void
}

interface SubmitPayload {
  readonly content: string
  readonly files: File[]
}

const notFoundMessage = '请求的 Agent 记录或结果不存在。'
const disconnectedMessage = 'TOS Agent 事件连接暂时不可用，请稍后重试。'
const recoveryPrompt = '请根据当前材料重新生成恢复计划。'
const skipTcInvoicePrompt = '请跳过 TC INV，仅使用发票和参考表重新生成计划。'
const discardDraftMessage = '当前有未发送内容，切换后将丢失。确定继续吗？'
const runStatusMessages: Record<TaskRunStatus, string> = {
  collecting: '正在收集任务信息',
  analyzing: '请求已接受，Agent 正在分析',
  needs_input: 'Agent 等待你补充信息',
  awaiting_confirmation: '计划已生成，等待确认',
  running: '计划已确认，正在执行',
  succeeded: '任务已完成',
  failed: 'Agent 分析或执行失败',
  interrupted: '任务已中断',
  cancelled: '任务已取消',
}

const pageState = ref<TosAgentPageState>(createInitialTosAgentPageState())
const loading = ref(true)
const draft = ref('')
const composerFiles = ref<File[]>([])
const submitting = ref(false)
const confirming = ref(false)
const cancelling = ref(false)
const confirmationReady = ref(false)
const workspaceDragActive = ref(false)
const uploadProgress = ref<number | null>(null)
const errorMessage = ref('')
const connectionStatus = ref('正在连接本地 Agent')
const viewportWidth = ref(typeof window === 'undefined' ? 1280 : window.innerWidth)
const threadSummaries = ref<readonly AgentThreadSummary[]>(Object.freeze([]))
const historyLoading = ref(false)
const historyError = ref(false)
const creatingThread = ref(false)
const switchingThreadId = ref<string | null>(null)
const composer = ref<ComposerExpose | null>(null)
const snapshotCoordinator = createRequestCoordinator()
let closeEventStream: (() => void) | null = null
let disposed = false
let initialRequestId = 0
let inputRevision = 0
let mutationRequestId = 0
let challengeRequestId = 0
let historyRequestId = 0
let creationRequestId = 0
let threadSwitchRequestId = 0
let eventStreamRequestId = 0
let workspaceDragDepth = 0
let pendingChallenge: {
  readonly requestId: number
  readonly run: AgentTaskRun
  readonly key: string
  readonly promise: Promise<void>
} | null = null
let confirmationRun: AgentTaskRun | null = null
let suppressedConfirmationKey: string | null = null

const thread = computed(() => pageState.value.thread)
const currentRun = computed(() => pageState.value.currentRun)
const workspaceView = computed(() => deriveWorkspaceView(currentRun.value, viewportWidth.value))
const actionBusy = computed(() => submitting.value || confirming.value || cancelling.value)
const composerDisabled = computed(() => actionBusy.value || Boolean(
  currentRun.value && isRunBusy(currentRun.value.status),
))

watch(composerDisabled, (disabled) => {
  if (disabled) clearWorkspaceDragState()
})

onMounted(() => {
  window.addEventListener('resize', updateViewportWidth)
  window.addEventListener('blur', handleWindowDragFinished)
  window.addEventListener('drop', handleWindowDragFinished, true)
  window.addEventListener('dragend', handleWindowDragFinished, true)
  void restoreOrCreateThread()
  void loadThreadSummaries()
})

onBeforeUnmount(() => {
  disposed = true
  initialRequestId += 1
  mutationRequestId += 1
  historyRequestId += 1
  creationRequestId += 1
  threadSwitchRequestId += 1
  clearWorkspaceDragState()
  window.removeEventListener('resize', updateViewportWidth)
  window.removeEventListener('blur', handleWindowDragFinished)
  window.removeEventListener('drop', handleWindowDragFinished, true)
  window.removeEventListener('dragend', handleWindowDragFinished, true)
  snapshotCoordinator.dispose()
  disconnectEventStream()
  invalidateConfirmation(currentRun.value)
})

function updateViewportWidth(): void {
  viewportWidth.value = window.innerWidth
}

function isFileDrag(event: DragEvent): boolean {
  const transfer = event.dataTransfer
  return Boolean(
    transfer
    && (transfer.files.length > 0 || Array.from(transfer.types).includes('Files')),
  )
}

function clearWorkspaceDragState(): void {
  workspaceDragDepth = 0
  workspaceDragActive.value = false
}

function handleWindowDragFinished(): void {
  clearWorkspaceDragState()
}

function handleWorkspaceDragEnter(event: DragEvent): void {
  if (disposed || composerDisabled.value || !isFileDrag(event)) return
  event.preventDefault()
  workspaceDragDepth += 1
  workspaceDragActive.value = true
}

function handleWorkspaceDragOver(event: DragEvent): void {
  if (disposed || composerDisabled.value || !isFileDrag(event)) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
}

function handleWorkspaceDragLeave(event: DragEvent): void {
  if (!workspaceDragActive.value) return
  event.preventDefault()
  workspaceDragDepth = Math.max(0, workspaceDragDepth - 1)
  if (workspaceDragDepth === 0) workspaceDragActive.value = false
}

function handleWorkspaceDrop(event: DragEvent): void {
  const fileDrag = isFileDrag(event)
  clearWorkspaceDragState()
  if (!fileDrag) return

  event.preventDefault()
  event.stopPropagation()
  if (disposed || composerDisabled.value) return
  composer.value?.addFiles(Array.from(event.dataTransfer?.files ?? []))
}

async function loadThreadSummaries(): Promise<void> {
  const requestId = ++historyRequestId
  historyLoading.value = true
  historyError.value = false
  try {
    const summaries = await listAgentThreads()
    if (disposed || requestId !== historyRequestId) return
    threadSummaries.value = thread.value
      ? upsertThreadSummary(summaries, thread.value)
      : summaries
  } catch {
    if (!disposed && requestId === historyRequestId) historyError.value = true
  } finally {
    if (!disposed && requestId === historyRequestId) historyLoading.value = false
  }
}

async function restoreOrCreateThread(): Promise<void> {
  const requestId = ++initialRequestId
  const startingInputRevision = inputRevision
  const persistedThreadId = loadPersistedThreadId(window.localStorage)
  try {
    let recoveredThread: AgentThread
    if (persistedThreadId) {
      try {
        recoveredThread = await getAgentThread(persistedThreadId)
      } catch (error) {
        if (inputRevision === startingInputRevision && normalizeTosAgentError(error) !== notFoundMessage) {
          throw error
        }
        savePersistedThreadId(window.localStorage, null)
        recoveredThread = await createAgentThread()
      }
      if (inputRevision !== startingInputRevision && recoveredThread.threadId === persistedThreadId) {
        savePersistedThreadId(window.localStorage, null)
        recoveredThread = await createAgentThread()
      }
    } else {
      recoveredThread = await createAgentThread()
    }
    if (disposed || requestId !== initialRequestId) return
    applyThread(recoveredThread)
    savePersistedThreadId(window.localStorage, recoveredThread.threadId)
    await connectEventStream(recoveredThread.threadId)
    if (disposed) return
    syncConnectionStatusFromRun()
    void refreshConfirmationChallenge(pageState.value.currentRun)
  } catch (error) {
    if (disposed || requestId !== initialRequestId) return
    errorMessage.value = normalizeTosAgentError(error)
    connectionStatus.value = '本地 Agent 暂不可用'
  } finally {
    if (!disposed) loading.value = false
  }
}

function applyThread(nextThread: AgentThread): void {
  pageState.value = applyAgentThreadSnapshot(pageState.value, nextThread)
  threadSummaries.value = upsertThreadSummary(threadSummaries.value, nextThread)
  syncConnectionStatusFromRun()
  const nextRun = pageState.value.currentRun
  if (confirmationRun !== nextRun) {
    confirmationRun = null
    confirmationReady.value = false
  }
  if (
    suppressedConfirmationKey
    && (!nextRun || nextRun.status !== 'awaiting_confirmation' || confirmationKey(nextRun) !== suppressedConfirmationKey)
  ) {
    suppressedConfirmationKey = null
  }
}

function syncConnectionStatusFromRun(): void {
  const status = currentRun.value?.status
  connectionStatus.value = status ? runStatusMessages[status] : '本地事件已连接'
}

async function connectEventStream(threadId: string): Promise<void> {
  const requestId = ++eventStreamRequestId
  let observedInitialOpen = false
  const close = await openAgentEventStream(threadId, pageState.value.lastEventId, {
    onEvent: (event) => {
      if (!acceptEventStreamCallback(requestId, threadId)) return
      handleAgentEvent(event)
    },
    onReconnect: () => {
      if (!acceptEventStreamCallback(requestId, threadId)) return
      syncConnectionStatusFromRun()
      if (!observedInitialOpen) {
        observedInitialOpen = true
        return
      }
      void refreshThread(threadId)
    },
    onError: () => {
      if (!acceptEventStreamCallback(requestId, threadId)) return
      connectionStatus.value = disconnectedMessage
    },
  })
  if (!acceptEventStreamCallback(requestId, threadId)) {
    close()
    return
  }
  closeEventStream?.()
  closeEventStream = close
}

function acceptEventStreamCallback(requestId: number, threadId: string): boolean {
  return !disposed
    && requestId === eventStreamRequestId
    && pageState.value.thread?.threadId === threadId
}

function disconnectEventStream(): void {
  eventStreamRequestId += 1
  closeEventStream?.()
  closeEventStream = null
}

function handleAgentEvent(event: AgentEvent): void {
  if (disposed || event.threadId !== thread.value?.threadId) return
  pageState.value = applyAgentEvent(pageState.value, event)
  if (event.eventType === 'confirmation_challenge_issued') return
  void refreshThread(event.threadId)
}

async function refreshThread(threadId: string): Promise<boolean> {
  const epoch = snapshotCoordinator.beginRefresh()
  try {
    const refreshedThread = await getAgentThread(threadId)
    if (
      disposed
      || !snapshotCoordinator.accept(epoch)
      || refreshedThread.threadId !== threadId
      || thread.value?.threadId !== threadId
    ) return false
    applyThread(refreshedThread)
    errorMessage.value = ''
    void refreshConfirmationChallenge(pageState.value.currentRun)
    return true
  } catch (error) {
    if (!disposed && snapshotCoordinator.accept(epoch) && thread.value?.threadId === threadId) {
      errorMessage.value = normalizeTosAgentError(error)
    }
    return false
  }
}

function confirmDiscardComposerInput(): boolean {
  if (!hasUnsavedComposerInput(draft.value, composerFiles.value)) return true
  return window.confirm(discardDraftMessage)
}

async function activateThreadSnapshot(snapshot: AgentThread): Promise<void> {
  initialRequestId += 1
  mutationRequestId += 1
  snapshotCoordinator.invalidateForUserInput()
  invalidateConfirmation(currentRun.value)
  disconnectEventStream()
  clearWorkspaceDragState()
  submitting.value = false
  confirming.value = false
  cancelling.value = false
  uploadProgress.value = null
  draft.value = ''
  composerFiles.value = []
  errorMessage.value = ''
  pageState.value = createInitialTosAgentPageState()
  applyThread(snapshot)
  savePersistedThreadId(window.localStorage, snapshot.threadId)
  loading.value = false
  await connectEventStream(snapshot.threadId)
  if (disposed || thread.value?.threadId !== snapshot.threadId) return
  syncConnectionStatusFromRun()
  void refreshConfirmationChallenge(currentRun.value)
}

async function switchConversation(targetThreadId: string): Promise<void> {
  if (
    targetThreadId === thread.value?.threadId
    || switchingThreadId.value === targetThreadId
    || !confirmDiscardComposerInput()
  ) return

  const requestId = ++threadSwitchRequestId
  switchingThreadId.value = targetThreadId
  try {
    const snapshot = await getAgentThread(targetThreadId)
    if (disposed || requestId !== threadSwitchRequestId) return
    if (snapshot.threadId !== targetThreadId) throw new Error('历史对话响应不匹配。')
    await activateThreadSnapshot(snapshot)
  } catch {
    if (!disposed && requestId === threadSwitchRequestId) {
      errorMessage.value = '暂时无法切换历史对话。'
    }
  } finally {
    if (!disposed && requestId === threadSwitchRequestId) switchingThreadId.value = null
  }
}

async function newConversation(): Promise<void> {
  if (creatingThread.value || !confirmDiscardComposerInput()) return
  const currentCreationRequestId = ++creationRequestId
  const requestId = ++threadSwitchRequestId
  switchingThreadId.value = null
  creatingThread.value = true
  try {
    const snapshot = await createAgentThread()
    if (
      disposed
      || currentCreationRequestId !== creationRequestId
      || requestId !== threadSwitchRequestId
    ) return
    await activateThreadSnapshot(snapshot)
  } catch {
    if (
      !disposed
      && currentCreationRequestId === creationRequestId
      && requestId === threadSwitchRequestId
    ) {
      errorMessage.value = '暂时无法新建对话。'
    }
  } finally {
    if (!disposed && currentCreationRequestId === creationRequestId) creatingThread.value = false
  }
}

async function refreshConfirmationChallenge(run: AgentTaskRun | null): Promise<void> {
  if (!run || run.status !== 'awaiting_confirmation') return
  const key = confirmationKey(run)
  if (suppressedConfirmationKey === key) return
  if (confirmationReady.value && confirmationRun === run) return
  if (pendingChallenge?.run === run && pendingChallenge.key === key) return pendingChallenge.promise

  invalidateConfirmation(run)
  const requestId = ++challengeRequestId
  const promise = (async (): Promise<void> => {
    try {
      const credential = await requestAgentConfirmationChallenge(run.runId)
      if (
        disposed
        || requestId !== challengeRequestId
        || pendingChallenge?.requestId !== requestId
        || pageState.value.currentRun !== run
        || run.status !== 'awaiting_confirmation'
        || confirmationKey(run) !== key
        || suppressedConfirmationKey === key
      ) return
      rememberConfirmation(run, credential)
      confirmationRun = run
      confirmationReady.value = true
    } catch (error) {
      if (!disposed && requestId === challengeRequestId && pageState.value.currentRun === run) {
        errorMessage.value = normalizeTosAgentError(error)
      }
    } finally {
      if (pendingChallenge?.requestId === requestId) pendingChallenge = null
    }
  })()
  pendingChallenge = { requestId, run, key, promise }
  return promise
}

function handleDraftChange(): void {
  inputRevision += 1
  snapshotCoordinator.invalidateForUserInput()
  invalidateConfirmation(currentRun.value)
}

async function submitMessage(payload: SubmitPayload): Promise<void> {
  const activeThread = thread.value
  const fileError = validateComposerFiles(payload.files)
  if (!activeThread || fileError || !canSubmitMessage(
    payload.content,
    payload.files,
    currentRun.value,
    submitting.value,
  )) {
    if (fileError) errorMessage.value = fileError
    return
  }
  invalidateConfirmation(currentRun.value)
  snapshotCoordinator.invalidateForUserInput()
  const requestId = ++mutationRequestId
  submitting.value = true
  uploadProgress.value = 0
  errorMessage.value = ''
  try {
    await submitAgentMessage(
      activeThread.threadId,
      payload.content,
      payload.files,
      (percentage) => {
        if (acceptThreadMutation(requestId, activeThread.threadId)) uploadProgress.value = percentage
      },
    )
    if (!acceptThreadMutation(requestId, activeThread.threadId)) return
    draft.value = ''
    composerFiles.value = []
    connectionStatus.value = '请求已接受，Agent 正在分析'
    await refreshThread(activeThread.threadId)
  } catch (error) {
    if (acceptThreadMutation(requestId, activeThread.threadId)) {
      await recoverConfirmationAfterMutationFailure(
        activeThread.threadId,
        normalizeTosAgentError(error),
        requestId,
      )
    }
  } finally {
    if (!disposed && requestId === mutationRequestId) {
      submitting.value = false
      uploadProgress.value = null
    }
  }
}

async function confirmRun(): Promise<void> {
  const run = currentRun.value
  if (!run || run.status !== 'awaiting_confirmation' || actionBusy.value) return
  beginConfirmationSubmission()
  confirming.value = true
  const requestId = ++mutationRequestId
  try {
    await confirmAgentRun(run)
    if (!acceptRunMutation(requestId, run)) return
    if (currentRun.value?.status === 'awaiting_confirmation') {
      suppressedConfirmationKey = confirmationKey(run)
    }
    connectionStatus.value = '计划已确认，正在执行'
    await refreshThread(run.threadId)
  } catch (error) {
    if (acceptRunMutation(requestId, run)) {
      await recoverConfirmationAfterMutationFailure(run.threadId, normalizeTosAgentError(error), requestId)
    }
  } finally {
    if (!disposed && requestId === mutationRequestId) confirming.value = false
  }
}

async function cancelRun(): Promise<void> {
  const run = currentRun.value
  if (!run || actionBusy.value) return
  invalidateConfirmation(run)
  cancelling.value = true
  const requestId = ++mutationRequestId
  try {
    await cancelAgentRun(run.runId)
    if (!acceptRunMutation(requestId, run)) return
    await refreshThread(run.threadId)
  } catch (error) {
    if (acceptRunMutation(requestId, run)) {
      await recoverConfirmationAfterMutationFailure(run.threadId, normalizeTosAgentError(error), requestId)
    }
  } finally {
    if (!disposed && requestId === mutationRequestId) cancelling.value = false
  }
}

function createRecoveryPlan(): void {
  if (actionBusy.value) return
  void submitMessage({ content: recoveryPrompt, files: [] })
}

function skipTcInvoice(): void {
  if (actionBusy.value) return
  void submitMessage({ content: skipTcInvoicePrompt, files: [] })
}

function focusFileInput(): void {
  if (actionBusy.value) return
  composer.value?.focusFileInput()
}

function confirmationKey(run: AgentTaskRun): string {
  return `${run.runId}:${run.planVersion}`
}

function beginConfirmationSubmission(): void {
  challengeRequestId += 1
  pendingChallenge = null
  confirmationRun = null
  confirmationReady.value = false
}

function invalidateConfirmation(run: AgentTaskRun | null): void {
  beginConfirmationSubmission()
  if (run) clearConfirmation(run)
}

function acceptThreadMutation(requestId: number, threadId: string): boolean {
  return !disposed && requestId === mutationRequestId && thread.value?.threadId === threadId
}

async function recoverConfirmationAfterMutationFailure(
  threadId: string,
  publicError: string,
  requestId: number,
): Promise<void> {
  if (!acceptThreadMutation(requestId, threadId)) return
  const refreshed = await refreshThread(threadId)
  if (!refreshed || !acceptThreadMutation(requestId, threadId)) return
  errorMessage.value = publicError
}

function acceptRunMutation(requestId: number, run: AgentTaskRun): boolean {
  const activeRun = currentRun.value
  return acceptThreadMutation(requestId, run.threadId)
    && activeRun?.runId === run.runId
    && activeRun.planVersion === run.planVersion
}
</script>
