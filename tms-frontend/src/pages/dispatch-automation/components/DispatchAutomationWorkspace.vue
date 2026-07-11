<template>
  <div class="pad">
    <transition name="pad-alert">
      <div v-if="message" class="pad-alert" :class="`pad-alert--${messageTone}`">
        <AppIcon :name="messageIconName" />
        <span>{{ text(message) }}</span>
        <button class="pad-alert__close" type="button" @click="message = ''">
          <AppIcon name="stop-circle" />
        </button>
      </div>
    </transition>

    <div v-if="!entry" class="pad-empty">
      <AppIcon name="alert-circle" class="pad-empty__icon" />
      <strong>{{ text('入口不存在') }}</strong>
      <button class="pad-btn" type="button" @click="goBack">
        <AppIcon name="arrow-left" />{{ text('返回') }}
      </button>
    </div>

    <template v-else>
      <header class="pad-head">
        <div class="pad-head__left">
          <button class="pad-back" type="button" @click="goBack">
            <AppIcon name="arrow-left" />
          </button>
          <div class="pad-head__icon">
            <AppIcon name="send" />
          </div>
          <div class="pad-head__text">
            <h1>{{ text(entry.title) }}</h1>
            <p>{{ text(entry.subtitle) }}</p>
          </div>
        </div>
        <div class="pad-head__right">
          <span class="pad-pill" :class="executorHealth?.ok ? 'pad-pill--ok' : 'pad-pill--off'">
            <span class="pad-pill__dot" />
            {{ executorHealth?.ok ? text('执行器就绪') : text('执行器未连接') }}
          </span>
          <span class="pad-tag"><AppIcon name="zap" /> Infor Nexus</span>
        </div>
      </header>

      <transition name="pad-alert">
        <section v-if="showLocalHelperPrompt" class="pad-helper">
          <div class="pad-helper__icon"><AppIcon name="monitor-code" /></div>
          <div class="pad-helper__body">
            <strong>{{ text('未检测到本机自动化助手') }}</strong>
            <p>{{ text('请先启动 TOS 自动化助手，然后重新检测。') }}</p>
          </div>
          <div class="pad-helper__actions">
            <button class="pad-btn pad-btn--primary" type="button" @click="downloadAutomationHelper">
              <AppIcon name="download" />{{ text('下载助手') }}
            </button>
            <button class="pad-btn" type="button" @click="bootLocalHelper">
              <AppIcon name="play-circle" />{{ text('启动') }}
            </button>
            <button class="pad-btn" type="button" :disabled="refreshing" @click="refreshExecutorState(false)">
              <AppIcon name="refresh-cw" :class="{ 'pad-spin': refreshing }" />{{ text('重新检测') }}
            </button>
          </div>
        </section>
      </transition>

      <AutomationStartupProgress
        v-if="showStartupProgress"
        :title="startupProgressTitle"
        :detail="startupProgressDetail"
        :percent="startupProgressPercent"
        :elapsed-seconds="startupElapsedSeconds"
        :current-step-label="startupCurrentStepLabel"
        :active-step-key="startupActiveStepKey"
        :completed-step-keys="startupCompletedStepKeys"
        :steps="startupProgressSteps"
      />

      <div class="pad-body">
        <main class="pad-main">
          <section class="pad-card pad-card--main">
            <div class="pad-card__head">
              <div class="pad-card__icon"><AppIcon name="send" /></div>
              <div>
                <strong>{{ text('Dispatch 自动化') }}</strong>
                <small>{{ text('上传 Excel 后先登录 Infor Nexus 并进入主页，后续 Dispatch 业务逻辑待补充。') }}</small>
              </div>
              <span class="pad-chip" :class="executorHealth?.ok ? 'pad-chip--ok' : 'pad-chip--warn'">
                {{ executorHealth?.ok ? text('就绪') : text('等待执行器') }}
              </span>
            </div>

            <div class="pad-card__body">
              <AutomationAccountProfileManager
                ref="credentialProfileRef"
                v-model:selected-key="selectedCredentialKey"
                v-model:username="shippingUsername"
                v-model:password="shippingPassword"
                :automation-id="entry.id"
                :default-username="DEFAULT_INFOR_NEXUS_USERNAME"
                @state="handleCredentialState"
                @notice="handleCredentialNotice"
              />
            </div>

            <div class="pad-card__body">
              <div class="pad-field">
                <span class="pad-field-head">
                  <span>{{ text('Excel 文件') }}</span>
                  <button class="pad-btn pad-btn--template" type="button" :disabled="templateDownloading" @click.stop="downloadTemplate">
                    <AppIcon :name="templateDownloading ? 'loader' : 'download'" :class="{ 'pad-spin': templateDownloading }" />
                    {{ text('下载模板') }}
                  </button>
                </span>
                <div
                  class="pad-drop"
                  :class="{ 'pad-drop--on': selectedFile, 'pad-drop--over': isDragging }"
                  role="button"
                  tabindex="0"
                  @click="openFilePicker"
                  @keydown.enter.prevent="openFilePicker"
                  @keydown.space.prevent="openFilePicker"
                  @dragenter.prevent="handleDragEnter"
                  @dragover.prevent="handleDragOver"
                  @dragleave.prevent="handleDragLeave"
                  @drop.prevent="handleDrop"
                >
                  <input ref="fileInput" type="file" accept=".xlsx,.xls" @click.stop @change="handleFileSelect" />
                  <template v-if="selectedFile">
                    <div class="pad-drop__icon pad-drop__icon--ok"><AppIcon name="check-circle" /></div>
                    <div class="pad-drop__text">
                      <strong>{{ selectedFile.name }}</strong>
                      <small>{{ formatSize(selectedFile.size) }}</small>
                    </div>
                    <button class="pad-drop__clear" type="button" @click.stop="clearFile">
                      <AppIcon name="stop-circle" />
                    </button>
                  </template>
                  <template v-else>
                    <div class="pad-drop__icon"><AppIcon name="upload" /></div>
                    <div class="pad-drop__text">
                      <strong>{{ text('点击或拖入 Excel 文件') }}</strong>
                      <small>{{ text('Dispatch 后续业务字段待确认，当前仅用于触发登录到主页。') }}</small>
                    </div>
                  </template>
                  <div v-if="isDragging" class="pad-drop__overlay">{{ text('释放以上传文件') }}</div>
                </div>
              </div>
            </div>

            <div class="pad-card__body">
              <label class="pad-field">
                <span>{{ text('下载保存目录') }}</span>
                <div class="pad-path">
                  <div class="pad-input-wrap pad-input-wrap--path">
                    <AppIcon name="folder" />
                    <input
                      v-model.trim="saveDirectory"
                      class="pad-input"
                      type="text"
                      :placeholder="text('例如：D:\\Downloads\\InforNexus\\Dispatch')"
                      @change="persistDownloadConfig"
                    />
                  </div>
                  <button class="pad-btn" type="button" :disabled="directorySelecting" @click="selectSaveDirectory">
                    <AppIcon :name="directorySelecting ? 'loader' : 'folder'" :class="{ 'pad-spin': directorySelecting }" />
                    {{ directorySelecting ? text('打开中...') : canSelectDirectory ? text('选择目录') : text('手动填写') }}
                  </button>
                </div>
              </label>
            </div>

            <div class="pad-card__footer">
              <button class="pad-btn pad-btn--run" type="button" :disabled="!canRunDispatch" @click="runDispatchAutomation">
                <AppIcon :name="sending ? 'loader' : 'play-circle'" :class="{ 'pad-spin': sending }" />
                {{ sending ? text('执行中...') : text('上传 Excel 并启动 Dispatch 自动化') }}
              </button>
            </div>

            <transition name="pad-alert">
              <div v-if="statusText || sending" class="pad-status" :class="inlineStatusClass">
                <AppIcon :name="statusIconName" :class="{ 'pad-spin': sending }" />
                <span>{{ text(statusLabel) }} · {{ statusText || text('等待上传 Excel 并填写保存目录。') }}</span>
              </div>
            </transition>
          </section>
        </main>

        <aside class="pad-dock">
          <section class="pad-dock-card">
            <div class="pad-dock-card__head">
              <AppIcon name="server" />
              <span>{{ text('执行器控制') }}</span>
              <span class="pad-dock-dot" :class="{ 'pad-dock-dot--ok': executorHealth?.ok }" />
            </div>
            <div class="pad-dock-card__body">
              <BrowserVisibilitySwitch v-model="showBrowserView" />
              <div class="sa-btn-grid">
                <button class="sa-btn sa-btn--pri" type="button" :disabled="!canLaunchActiveApp" @click="startActiveApp(false)">
                  <AppIcon name="play-circle" />{{ launching ? text('启动中...') : text('启动') }}
                </button>
                <button class="sa-btn sa-btn--danger-soft" type="button" :disabled="!canStopActiveApp" @click="stopActiveApp">
                  <AppIcon name="stop-circle" />{{ text('停止') }}
                </button>
              </div>
              <div class="sa-btn-grid">
                <button class="sa-btn sa-btn--soft" type="button" :disabled="refreshing" @click="refreshExecutorState(false)">
                  <AppIcon name="refresh-cw" :class="{ 'pad-spin': refreshing }" />{{ text('刷新') }}
                </button>
                <button class="sa-btn sa-btn--soft" type="button" @click="isHealthLogOpen = true">
                  <AppIcon name="terminal" />{{ text('日志') }}
                </button>
              </div>
            </div>
          </section>

          <AutomationRunHistoryPanel :automation-id="entry.id" :refresh-signal="historyRefreshSignal" />

          <section class="pad-dock-card pad-dock-card--grow">
            <div class="pad-dock-card__head">
              <AppIcon name="workflow" />
              <span>{{ text('操作流程') }}</span>
            </div>
            <div class="pad-steps">
              <div v-for="(step, index) in steps" :key="step.title" class="pad-step">
                <b>{{ index + 1 }}</b>
                <div>
                  <strong>{{ text(step.title) }}</strong>
                  <small>{{ text(step.desc) }}</small>
                </div>
              </div>
            </div>
          </section>

          <details v-if="lastRawResponse" class="pad-dock-card">
            <summary class="pad-dock-card__head pad-dock-card__head--summary">
              <AppIcon name="code" />
              <span>{{ text('原始响应') }}</span>
              <AppIcon name="chevron-down" class="pad-chev" />
            </summary>
            <pre class="pad-dock-pre">{{ lastRawResponse }}</pre>
          </details>
        </aside>
      </div>
    </template>

    <transition name="sa-drawer-fade">
      <div v-if="isHealthLogOpen" class="sa-drawer-overlay" @click="isHealthLogOpen = false" />
    </transition>
    <transition name="sa-drawer-slide">
      <div v-if="isHealthLogOpen" class="sa-drawer">
        <header class="sa-drawer__hd">
          <div class="sa-drawer__title">
            <AppIcon name="terminal" />
            <div>
              <h3>{{ text('执行器健康日志') }}</h3>
              <p>{{ text('运行状态与连通性控制台') }}</p>
            </div>
          </div>
          <button class="sa-drawer__close-btn" type="button" @click="isHealthLogOpen = false">
            <AppIcon name="stop-circle" />
          </button>
        </header>
        <div class="sa-drawer__bd">
          <pre class="sa-drawer__pre">{{ healthRaw }}</pre>
        </div>
      </div>
    </transition>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import type { AutomationAppInfo } from '../../../types/electronApi'
import { useAppLanguage } from '../../../shared/i18n/appLanguage'
import AppIcon from '../../../shared/ui/AppIcon.vue'
import BrowserVisibilitySwitch from '../../../shared/ui/BrowserVisibilitySwitch.vue'
import { showAppAlert } from '../../../shared/ui/appAlert'
import AutomationAccountProfileManager from '../../web-automation/components/AutomationAccountProfileManager.vue'
import AutomationRunHistoryPanel from '../../web-automation/components/AutomationRunHistoryPanel.vue'
import AutomationStartupProgress from '../../web-automation/components/AutomationStartupProgress.vue'
import { useAutomationStartupProgress } from '../../web-automation/composables/useAutomationStartupProgress'
import {
  DEFAULT_INFOR_NEXUS_USERNAME,
  normalizeInforNexusUsername,
} from '../../web-automation/webAutomationCredentials'
import {
  createAutomationRunRecord,
  downloadAutomationTemplate,
  fetchAutomationApps,
  fetchAutomationTemplates,
  findLocalExecutorActiveRun,
  finishAutomationRunRecord,
  getAutomationExecutorStatusMessage,
  getAutomationHelperUpdateMessage,
  hasElectronAutomationSupport,
  isLocalExecutorBusy,
  launchAutomationConsole,
  openAutomationHelperDownload,
  primeLocalAutomationLauncherBoot,
  probeLocalAutomationLauncherHealthPayload,
  probeLocalExecutorHealth,
  recordWebAutomationEvent,
  stopAutomationConsole,
  type AutomationRunRecord,
  type AutomationTemplate,
  type LocalExecutorHealth,
} from '../../web-automation/webAutomationApi'
import {
  readExecutorResponseText,
  safeParseExecutorJson,
  toLocalExecutorRun,
  type ExecutorResponsePayload,
  type LocalExecutorRun,
} from '../../web-automation/automationExecutorResponse'
import {
  buildAutomationProxyBaseUrl,
  getAutomationAppStatusLabel,
  getWebAutomationEntry,
  type WebAutomationNoticeTone,
} from '../../web-automation/webAutomationModel'
import {
  formatAutomationExecutorMessage,
  shouldShowAutomationErrorDialog,
  showAutomationErrorDialog,
} from '../../web-automation/webAutomationErrors'

const ENTRY_ID = 'dispatch-automation'
const DOWNLOAD_DIR_STORAGE_KEY = 'tos-dispatch-automation-directory'
const PENDING_RUN_STORAGE_KEY = 'tos-dispatch-automation-pending-run'
const DISPATCH_RUN_ACTION = 'run-dispatch-automation-file'
const DISPATCH_INPUT_MODE = 'dispatch-automation'

type CredentialProfileRef = {
  refresh: (accountKey?: string) => Promise<void>
  resolveCredentials: () => Promise<{ username: string; password: string; accountKey: string }>
}
type CredentialProfileState = { hasStoredCredentials: boolean; username: string; accountKey: string }
type CredentialNotice = { tone: WebAutomationNoticeTone; message: string }

const router = useRouter()
const { text } = useAppLanguage()
const entry = getWebAutomationEntry(ENTRY_ID)
const electronSupported = hasElectronAutomationSupport()

const activeApp = ref<AutomationAppInfo | null>(null)
const executorHealth = ref<LocalExecutorHealth | null>(null)
const automationTemplates = ref<AutomationTemplate[]>([])
const launcherReachable = ref(false)
const launching = ref(false)
const refreshing = ref(false)
const sending = ref(false)
const restoredActiveRun = ref(false)
const templateDownloading = ref(false)
const directorySelecting = ref(false)
const message = ref('')
const messageTone = ref<WebAutomationNoticeTone>('info')
const isHealthLogOpen = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)
const selectedFile = ref<File | null>(null)
const isDragging = ref(false)
const dragDepth = ref(0)
const shippingUsername = ref(DEFAULT_INFOR_NEXUS_USERNAME)
const shippingPassword = ref('')
const selectedCredentialKey = ref('default')
const hasStoredCredentials = ref(false)
const credentialProfileRef = ref<CredentialProfileRef | null>(null)
const showBrowserView = ref(true)
const saveDirectory = ref('')
const statusLabel = ref('待命')
const statusText = ref('')
const lastResult = ref<ExecutorResponsePayload | null>(null)
const lastRawResponse = ref('')
const historyRefreshSignal = ref(0)
let activeRunStateTimer: number | null = null

const steps = [
  { title: '上传 Excel 文件', desc: '当前先保留与 Packing List 一致的 Excel 入口，后续 Dispatch 字段再补。' },
  { title: '选择保存目录', desc: '目录会随请求传给本机执行器，后续业务下载会复用。' },
  { title: '登录 Infor Nexus', desc: '本机执行器使用所选账号登录并进入主页。' },
  { title: '等待后续流程', desc: '主页之后的 Dispatch 业务步骤先占位，后续再接入。' },
]

const healthRaw = computed(() => executorHealth.value ? JSON.stringify(executorHealth.value, null, 2) : '{}')
const executorRunUrl = computed(() => {
  const base = String(entry?.executorBaseUrl || '').replace(/\/+$/, '')
  return base ? `${base}/api/run-dispatch-automation-file` : ''
})
const executorDirectorySelectUrl = computed(() => {
  const base = String(entry?.executorBaseUrl || '').replace(/\/+$/, '')
  return base ? `${base}/api/select-download-directory` : ''
})
const canSelectDirectory = computed(() => Boolean(window.electronAPI?.selectDirectory || executorDirectorySelectUrl.value))
const showLocalHelperPrompt = computed(() => !electronSupported && !launcherReachable.value)
const canLaunchActiveApp = computed(() => Boolean(entry?.appId) && !launching.value)
const canStopActiveApp = computed(() => Boolean(activeApp.value?.running || executorHealth.value?.ok) && !launching.value)
const canRunDispatch = computed(() => !sending.value && Boolean(selectedFile.value))
const inlineStatusClass = computed(() => {
  if (sending.value) return 'pad-status--info'
  if (lastResult.value?.ok) return 'pad-status--ok'
  if (lastResult.value && !lastResult.value.ok) return 'pad-status--error'
  return 'pad-status--info'
})
const messageIconName = computed(() => {
  if (messageTone.value === 'success') return 'check-circle'
  if (messageTone.value === 'error') return 'alert-circle'
  if (messageTone.value === 'warning') return 'info'
  return 'activity'
})
const statusIconName = computed(() => {
  if (sending.value) return 'loader'
  if (lastResult.value?.ok) return 'check-circle'
  if (lastResult.value && !lastResult.value.ok) return 'alert-circle'
  return 'activity'
})
const startupActiveRun = computed(() => findDispatchActiveRun(executorHealth.value))
const {
  showStartupProgress,
  startupProgressTitle,
  startupProgressDetail,
  startupProgressPercent,
  startupElapsedSeconds,
  startupCurrentStepLabel,
  startupActiveStepKey,
  startupCompletedStepKeys,
  startupProgressSteps,
} = useAutomationStartupProgress({
  launching,
  running: sending,
  statusText,
  activeRun: startupActiveRun,
})

onMounted(() => {
  restoreDownloadConfig()
  void initializeScenario()
})

onBeforeUnmount(() => {
  stopActiveRunStatePolling()
})

async function initializeScenario(): Promise<void> {
  statusLabel.value = '待命'
  statusText.value = text('等待上传 Excel 并填写保存目录。')
  await refreshAutomationTemplates()
  await refreshCredentialProfile()
  await refreshExecutorState(true)
  if (electronSupported && activeApp.value?.available && !isLocalExecutorBusy(executorHealth.value)) {
    await startActiveApp(true)
  }
}

function restoreDownloadConfig(): void {
  saveDirectory.value = window.localStorage.getItem(DOWNLOAD_DIR_STORAGE_KEY) || ''
}

function persistDownloadConfig(): void {
  window.localStorage.setItem(DOWNLOAD_DIR_STORAGE_KEY, saveDirectory.value.trim())
}

async function refreshAutomationTemplates(): Promise<void> {
  if (!entry) return
  try {
    automationTemplates.value = await fetchAutomationTemplates(entry.id)
  } catch (error) {
    await recordWebAutomationEvent('dispatch-automation-template-refresh-failure', {
      error: readErrorMessage(error, 'refresh templates failed'),
    })
  }
}

async function refreshCredentialProfile(): Promise<void> {
  await credentialProfileRef.value?.refresh(selectedCredentialKey.value)
}

function handleCredentialState(state: CredentialProfileState): void {
  hasStoredCredentials.value = state.hasStoredCredentials
  selectedCredentialKey.value = state.accountKey
  if (state.username) shippingUsername.value = state.username
}

function handleCredentialNotice(notice: CredentialNotice): void {
  messageTone.value = notice.tone
  message.value = notice.message
}

async function refreshExecutorState(silent: boolean): Promise<void> {
  if (!entry || refreshing.value) return
  refreshing.value = true
  const fallback = createFallback(entry)

  try {
    const launcherHealth = electronSupported ? null : await probeLocalAutomationLauncherHealthPayload()
    launcherReachable.value = electronSupported ? true : Boolean(launcherHealth)
    if (electronSupported) {
      try {
        const apps = await fetchAutomationApps()
        activeApp.value = apps.find((app) => app.id === entry.appId) ?? fallback
      } catch {
        activeApp.value = fallback
      }
    } else {
      activeApp.value = fallback
    }

    if (!electronSupported && !launcherReachable.value) {
      executorHealth.value = null
      clearRestoredActiveRunState()
      if (!silent) {
        messageTone.value = 'warning'
        message.value = text('未检测到本机自动化助手。')
      }
      return
    }

    executorHealth.value = await probeLocalExecutorHealth(entry.executorBaseUrl)
    if (activeApp.value) activeApp.value = { ...activeApp.value, running: Boolean(executorHealth.value.ok) }
    syncActiveRunViewFromHealth()

    const launcherHelperVersion = String(launcherHealth?.helperVersion || launcherHealth?.version || '').trim()
    const updateMessage = getAutomationExecutorStatusMessage(executorHealth.value)
      || getAutomationHelperUpdateMessage(executorHealth.value, activeApp.value, undefined, launcherHelperVersion)
    if (updateMessage) {
      messageTone.value = 'warning'
      message.value = text(updateMessage)
    } else if (!silent) {
      messageTone.value = 'success'
      message.value = text('状态已刷新。')
    }
  } catch {
    executorHealth.value = null
    activeApp.value = activeApp.value || fallback
    clearRestoredActiveRunState()
    if (!silent) {
      messageTone.value = 'warning'
      message.value = launcherReachable.value ? text('本机自动化助手已连接，执行器尚未启动。') : text('执行器未就绪。')
    }
  } finally {
    refreshing.value = false
  }
}

function syncActiveRunViewFromHealth(): void {
  const activeRun = findDispatchActiveRun(executorHealth.value)
  if (activeRun) {
    restoredActiveRun.value = true
    sending.value = true
    lastResult.value = null
    statusLabel.value = '执行中'
    const inputFileName = String(activeRun.inputFileName || '').trim()
    statusText.value = inputFileName
      ? text(`执行器正在处理 ${inputFileName}，请勿重复启动。`)
      : text('Dispatch 自动化正在后台运行，请勿重复启动。')
    startActiveRunStatePolling()
    return
  }
  if (!restoredActiveRun.value) return
  clearRestoredActiveRunState()
  statusText.value = text('后台任务已结束，请查看执行记录或重新开始。')
}

function findDispatchActiveRun(health: LocalExecutorHealth | null | undefined): LocalExecutorRun | null {
  return findLocalExecutorActiveRun(health, (run) => {
    const action = String(run.action || '').trim()
    const inputMode = String(run.inputMode || '').trim()
    return action === DISPATCH_RUN_ACTION || inputMode === DISPATCH_INPUT_MODE
  })
}

function startActiveRunStatePolling(): void {
  if (activeRunStateTimer !== null) return
  activeRunStateTimer = window.setInterval(() => {
    void refreshExecutorState(true)
  }, 3500)
}

function stopActiveRunStatePolling(): void {
  if (activeRunStateTimer === null) return
  window.clearInterval(activeRunStateTimer)
  activeRunStateTimer = null
}

function clearRestoredActiveRunState(): void {
  if (!restoredActiveRun.value) return
  restoredActiveRun.value = false
  sending.value = false
  stopActiveRunStatePolling()
  statusLabel.value = '待命'
}

async function startActiveApp(silent: boolean): Promise<void> {
  if (!entry || launching.value) return
  launching.value = true
  try {
    const result = await launchAutomationConsole(entry.appId)
    if (!result.success) {
      throw new Error(result.error || 'Launch failed.')
    }
    if (!silent) {
      messageTone.value = 'success'
      message.value = text('执行器已启动。')
    }
  } catch (error) {
    if (!silent) {
      messageTone.value = 'error'
      message.value = readErrorMessage(error, text('启动执行器失败。'))
    }
  } finally {
    launching.value = false
    await refreshExecutorState(true).catch(() => {})
  }
}

async function stopActiveApp(): Promise<void> {
  if (!entry || launching.value) return
  launching.value = true
  try {
    const result = await stopAutomationConsole(entry.appId)
    if (!result.success) {
      throw new Error(result.error || 'Stop failed.')
    }
    executorHealth.value = null
    clearRestoredActiveRunState()
    if (activeApp.value) activeApp.value = { ...activeApp.value, running: false }
    messageTone.value = 'success'
    message.value = text('执行器已停止。')
  } catch (error) {
    messageTone.value = 'error'
    message.value = readErrorMessage(error, text('停止执行器失败。'))
  } finally {
    launching.value = false
    await refreshExecutorState(true).catch(() => {})
  }
}

async function selectSaveDirectory(): Promise<void> {
  if (directorySelecting.value) return
  directorySelecting.value = true
  if (window.electronAPI?.selectDirectory) {
    try {
      const result = await window.electronAPI.selectDirectory({
        title: text('选择 Dispatch 保存目录'),
        defaultPath: saveDirectory.value.trim() || undefined,
      })
      if (!result.success) {
        messageTone.value = 'error'
        message.value = result.error || text('选择目录失败。')
        return
      }
      if (!result.canceled && result.path) {
        saveDirectory.value = result.path
        persistDownloadConfig()
      }
    } catch (error) {
      messageTone.value = 'error'
      message.value = readErrorMessage(error, text('选择目录失败。'))
    } finally {
      directorySelecting.value = false
    }
    return
  }

  try {
    const response = await fetch(executorDirectorySelectUrl.value, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Executor-Token': entry?.localExecutorToken || '',
      },
      body: JSON.stringify({
        token: entry?.localExecutorToken || '',
        currentDirectory: saveDirectory.value.trim(),
        title: '选择 Dispatch 保存目录',
      }),
    })
    const json = await response.json().catch(() => null) as { ok?: boolean; directory?: string; message?: string } | null
    if (!response.ok || !json?.ok) {
      throw new Error(json?.message || 'Select directory failed.')
    }
    if (json.directory) {
      saveDirectory.value = json.directory
      persistDownloadConfig()
    }
  } catch (error) {
    messageTone.value = 'error'
    message.value = readErrorMessage(error, text('选择目录失败。'))
  } finally {
    directorySelecting.value = false
  }
}

async function downloadTemplate(): Promise<void> {
  templateDownloading.value = true
  try {
    await downloadAutomationTemplate(automationTemplates.value[0])
  } catch (error) {
    messageTone.value = 'warning'
    message.value = readErrorMessage(error, text('Dispatch 模板暂未配置。'))
    void showAppAlert(message.value, { tone: 'warning' })
  } finally {
    templateDownloading.value = false
  }
}

async function runDispatchAutomation(): Promise<void> {
  if (sending.value) return
  if (!validateInputs()) return
  if (!await ensureReady()) {
    setNotReady()
    void showAppAlert(statusText.value, { tone: 'warning' })
    return
  }

  const currentEntry = entry
  const file = selectedFile.value
  if (!currentEntry || !file) return
  persistDownloadConfig()
  sending.value = true
  statusLabel.value = '执行中'
  statusText.value = text('正在上传 Excel 并打开 Infor Nexus 主页...')
  lastResult.value = null
  lastRawResponse.value = ''

  const runRecord = await createBackendRunRecord(file)
  writePendingRunRecord(runRecord)

  try {
    const credentialPayload = await buildCredentialPayload()
    const payload = {
      fileName: file.name,
      fileBase64: await fileToBase64(file),
      token: currentEntry.localExecutorToken,
      headless: !showBrowserView.value,
      downloadDirectory: saveDirectory.value.trim(),
      backendRunId: runRecord?.runId || '',
      ...credentialPayload,
    }
    const response = await fetch(executorRunUrl.value, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Executor-Token': currentEntry.localExecutorToken,
      },
      body: JSON.stringify(payload),
    })
    const raw = await response.text()
    lastRawResponse.value = raw
    const json = safeParseExecutorJson(raw)
    await finishBackendRunRecord(runRecord, response.ok && Boolean(json?.ok), readExecutorResponseText(json) || raw, json)

    if (!response.ok || !json?.ok) {
      const friendlyMessage = buildExecutorResponseMessage(response, raw, json)
      if (shouldShowAutomationErrorDialog(readExecutorResponseText(json) || friendlyMessage)) {
        showAutomationErrorDialog(friendlyMessage)
      }
      statusLabel.value = '未完成'
      statusText.value = friendlyMessage
      lastResult.value = { ...(json || {}), ok: false, message: friendlyMessage }
      messageTone.value = 'error'
      message.value = friendlyMessage
      void showAppAlert(friendlyMessage, { tone: 'error' })
      return
    }

    statusLabel.value = '成功'
    statusText.value = readExecutorResponseText(json) || text('Dispatch 自动化已登录并打开 Infor Nexus 主页。')
    lastResult.value = json
    messageTone.value = 'success'
    message.value = statusText.value
    void showAppAlert(statusText.value, { tone: 'success' })
  } catch (error) {
    const friendlyMessage = formatAutomationExecutorMessage(readErrorMessage(error, text('网络错误')), text('自动化执行异常。'))
    statusLabel.value = '异常'
    statusText.value = friendlyMessage
    lastResult.value = { ok: false, message: friendlyMessage }
    messageTone.value = 'error'
    message.value = friendlyMessage
    void showAppAlert(friendlyMessage, { tone: 'error' })
    await finishBackendRunRecord(runRecord, false, friendlyMessage, { ok: false, message: friendlyMessage }).catch(() => {})
  } finally {
    sending.value = false
    clearPendingRunRecord(runRecord?.runId)
    await refreshExecutorState(true).catch(() => {})
  }
}

function validateInputs(): boolean {
  if (!entry) return showRunRequirementDialog('当前入口不存在，请从 Jessica 浏览器自动化菜单重新进入。')
  if (!selectedFile.value) return showRunRequirementDialog('请先上传 Excel 文件。')
  if (!saveDirectory.value.trim()) return showRunRequirementDialog('请先选择或填写保存目录。')
  const username = shippingUsername.value.trim()
  const password = shippingPassword.value.trim()
  if (password && !username) return showRunRequirementDialog('请先填写 User ID。')
  if (!password && !hasStoredCredentials.value) return showRunRequirementDialog('请先填写并保存 Infor Nexus 登录账号密码。')
  return true
}

function showRunRequirementDialog(rawMessage: string): false {
  const localized = text(rawMessage)
  messageTone.value = 'warning'
  message.value = localized
  statusLabel.value = '待命'
  statusText.value = localized
  void showAppAlert(localized, { tone: 'warning' })
  return false
}

async function ensureReady(): Promise<boolean> {
  await refreshExecutorState(true).catch(() => {})
  if (executorHealth.value?.ok) return true
  if (entry && !isLocalExecutorBusy(executorHealth.value)) {
    await startActiveApp(true)
  }
  await refreshExecutorState(true).catch(() => {})
  return Boolean(executorHealth.value?.ok)
}

function setNotReady(): void {
  statusLabel.value = '未就绪'
  statusText.value = text('本机执行器尚未就绪，请先启动执行器后再试。')
  lastResult.value = { ok: false, message: statusText.value }
  messageTone.value = 'warning'
  message.value = text('执行器未就绪。')
}

async function buildCredentialPayload(): Promise<{ username: string; password: string }> {
  if (shippingPassword.value.trim()) {
    const username = normalizeInforNexusUsername(shippingUsername.value)
    shippingUsername.value = username
    return { username, password: shippingPassword.value }
  }
  const resolved = await credentialProfileRef.value?.resolveCredentials()
  if (!resolved) {
    throw new Error(text('请先新增并保存 Infor Nexus 登录账号密码。'))
  }
  selectedCredentialKey.value = resolved.accountKey
  shippingUsername.value = normalizeInforNexusUsername(resolved.username)
  shippingPassword.value = resolved.password
  return { username: shippingUsername.value, password: resolved.password }
}

async function createBackendRunRecord(file: File | null): Promise<AutomationRunRecord | null> {
  if (!entry) return null
  try {
    const record = await createAutomationRunRecord(entry.id, null, entry.title)
    if (record?.runId) bumpRunHistoryRefresh()
    return record
  } catch (error) {
    await recordWebAutomationEvent('dispatch-automation-run-record-create-failure', {
      error: readErrorMessage(error, 'create run failed'),
      fileName: file?.name || '',
    })
    return null
  }
}

async function finishBackendRunRecord(
  record: AutomationRunRecord | null,
  ok: boolean,
  messageText: string,
  payload: ExecutorResponsePayload | null,
): Promise<void> {
  if (!record?.runId) return
  await finishAutomationRunRecord(
    record.runId,
    ok ? 'success' : 'failed',
    messageText || (ok ? 'Dispatch 自动化已完成。' : 'Dispatch 自动化执行失败。'),
    payload,
    [],
  )
  clearPendingRunRecord(record.runId)
  bumpRunHistoryRefresh()
}

function writePendingRunRecord(record: AutomationRunRecord | null): void {
  if (!record?.runId) return
  window.localStorage.setItem(PENDING_RUN_STORAGE_KEY, JSON.stringify({
    runId: record.runId,
    automationId: entry?.id || ENTRY_ID,
    createdAt: new Date().toISOString(),
  }))
}

function clearPendingRunRecord(runId?: string): void {
  const raw = window.localStorage.getItem(PENDING_RUN_STORAGE_KEY)
  if (!raw) return
  if (!runId) {
    window.localStorage.removeItem(PENDING_RUN_STORAGE_KEY)
    return
  }
  const parsed = safeParseJson(raw) as { runId?: string } | null
  if (!parsed?.runId || parsed.runId === runId) {
    window.localStorage.removeItem(PENDING_RUN_STORAGE_KEY)
  }
}

function bumpRunHistoryRefresh(): void {
  historyRefreshSignal.value += 1
}

function openFilePicker(): void {
  fileInput.value?.click()
}

function handleFileSelect(event: Event): void {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  if (file) selectedFile.value = file
}

function handleDragEnter(): void {
  dragDepth.value += 1
  isDragging.value = true
}

function handleDragOver(): void {
  isDragging.value = true
}

function handleDragLeave(): void {
  dragDepth.value = Math.max(0, dragDepth.value - 1)
  if (dragDepth.value === 0) isDragging.value = false
}

function handleDrop(event: DragEvent): void {
  dragDepth.value = 0
  isDragging.value = false
  const file = event.dataTransfer?.files?.[0]
  if (file) selectedFile.value = file
}

function clearFile(): void {
  selectedFile.value = null
  if (fileInput.value) fileInput.value.value = ''
}

function formatSize(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const value = String(reader.result || '')
      resolve(value.includes(',') ? value.split(',').pop() || '' : value)
    }
    reader.onerror = () => reject(reader.error || new Error('File read failed.'))
    reader.readAsDataURL(file)
  })
}

function createFallback(currentEntry: NonNullable<typeof entry>): AutomationAppInfo {
  return {
    id: currentEntry.appId,
    name: currentEntry.title,
    description: currentEntry.subtitle,
    status: 'idle',
    available: true,
    running: false,
    port: 3003,
    url: currentEntry.executorBaseUrl.replace(/\/api\/apps\/.*$/, ''),
    baseUrl: currentEntry.executorBaseUrl.replace(/\/api\/apps\/.*$/, ''),
    proxyBaseUrl: currentEntry.executorBaseUrl || buildAutomationProxyBaseUrl(currentEntry.appId),
    healthUrl: '',
    startPath: '',
    scriptPath: '',
    cwd: '',
  } as AutomationAppInfo
}

function buildExecutorResponseMessage(response: Response, raw: string, json: ExecutorResponsePayload | null): string {
  const parsedMessage = readExecutorResponseText(json)
  if (parsedMessage) return parsedMessage
  const rawText = String(raw || '').trim()
  if (rawText) return rawText.slice(0, 600)
  return response.ok ? text('已触发，结果未确认。') : `HTTP ${response.status}`
}

function readErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : String(error || fallback)
}

function safeParseJson(value: string): unknown {
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

function downloadAutomationHelper(): void {
  void openAutomationHelperDownload()
}

function bootLocalHelper(): void {
  primeLocalAutomationLauncherBoot()
  messageTone.value = 'info'
  message.value = text('已尝试启动本机自动化助手。')
  window.setTimeout(() => { void refreshExecutorState(true) }, 1200)
}

function goBack(): void {
  if (window.history.length > 1) {
    router.back()
    return
  }
  void router.push('/web-automation')
}
</script>

<style scoped lang="scss">
.pad {
  --ink: #172033;
  --muted: #72829d;
  --line: #e2e8f0;
  --teal: #0d9488;
  --teal-dark: #0f766e;
  --teal-soft: #ccfbf1;
  --blue: #0ea5e9;
  --red: #dc2626;
  --amber: #d97706;
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-height: 100%;
  padding: 0 20px 16px;
  color: var(--ink);
  font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', sans-serif;
}

.pad-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding-top: 14px;
  animation: pad-rise .35s cubic-bezier(.22,1,.36,1) both;

  &__left,
  &__right {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }

  &__left {
    flex: 1 1 auto;
  }

  &__right {
    justify-content: flex-end;
    flex-wrap: wrap;
    flex: 0 1 auto;
  }

  &__icon {
    display: grid;
    place-items: center;
    width: 42px;
    height: 42px;
    border-radius: 13px;
    color: #fff;
    background: linear-gradient(135deg, var(--teal), #14b8a6);
    box-shadow: 0 10px 24px rgba(13, 148, 136, .22);
  }

  h1 {
    margin: 0;
    font-size: 16px;
    font-weight: 800;
    overflow-wrap: anywhere;
  }

  p {
    margin: 3px 0 0;
    font-size: 12px;
    color: var(--muted);
    overflow-wrap: anywhere;
  }
}

.pad-back,
.pad-btn,
.pad-alert__close,
.pad-drop__clear,
.pad-input-btn {
  border: 0;
  font: inherit;
}

.pad-back,
.pad-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 34px;
  padding: 0 13px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: #fff;
  color: #475569;
  font-size: 12px;
  font-weight: 700;
  line-height: 1.2;
  text-align: center;
  cursor: pointer;
  transition: transform .18s ease, box-shadow .18s ease, border-color .18s ease, background .18s ease;

  &:hover:not(:disabled) {
    transform: translateY(-1px);
    border-color: #cbd5e1;
    background: #f8fafc;
    box-shadow: 0 6px 16px rgba(15, 23, 42, .06);
  }

  &:disabled {
    opacity: .45;
    cursor: not-allowed;
  }

  &--primary {
    border-color: transparent;
    color: #fff;
    background: linear-gradient(135deg, var(--blue), #0284c7);
    box-shadow: 0 8px 18px rgba(14, 165, 233, .18);
  }

  &--danger {
    color: var(--red);
    border-color: #fecaca;

    &:hover:not(:disabled) {
      background: #fef2f2;
    }
  }

  &--run {
    width: 100%;
    min-height: 44px;
    border-color: transparent;
    color: #fff;
    background: linear-gradient(135deg, var(--teal), var(--teal-dark));
    box-shadow: 0 12px 26px rgba(13, 148, 136, .24);
    font-size: 13px;

    &:hover:not(:disabled) {
      color: #fff;
      border-color: transparent;
      background: linear-gradient(135deg, var(--teal), var(--teal-dark));
      box-shadow: 0 14px 30px rgba(13, 148, 136, .3);
      filter: brightness(1.04);
    }

    &:disabled {
      opacity: .78;
      color: #fff;
      background: linear-gradient(135deg, var(--teal), var(--teal-dark));
    }
  }

  &--full {
    width: 100%;
  }

  &--template {
    min-height: 30px;
    padding: 0 10px;
    color: var(--teal-dark);
    border-color: #99f6e4;
    background: #f0fdfa;
    text-decoration: none;
  }
}

.pad-back {
  width: 34px;
  padding: 0;
}

.pad-pill,
.pad-tag,
.pad-chip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 800;
  line-height: 1.2;
  text-align: center;
}

.pad-pill {
  padding: 7px 13px;
  border: 1px solid #fecaca;
  color: #b91c1c;
  background: #fef2f2;

  &__dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: currentColor;
  }

  &--ok {
    border-color: #99f6e4;
    color: var(--teal-dark);
    background: #f0fdfa;

    .pad-pill__dot {
      animation: pad-pulse 2.2s ease infinite;
    }
  }
}

.pad-tag {
  padding: 7px 11px;
  border: 1px solid var(--line);
  color: #64748b;
  background: #fff;
}

.pad-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 270px;
  gap: 14px;
  min-height: 0;
}

.pad-main,
.pad-dock {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.pad-card,
.pad-dock-card,
.pad-log {
  border: 1px solid var(--line);
  border-radius: 14px;
  background: rgba(255, 255, 255, .94);
  box-shadow: 0 2px 14px rgba(15, 23, 42, .04);
  overflow: hidden;
}

.pad-card {
  animation: pad-rise .4s cubic-bezier(.22,1,.36,1) both;

  &--main {
    border-top: 4px solid var(--teal);
  }

  &__head,
  &__body,
  &__footer {
    padding: 15px 20px;
  }

  &__head {
    display: flex;
    align-items: center;
    gap: 11px;
    border-bottom: 1px solid #f1f5f9;

    strong,
    small {
      display: block;
    }

    strong {
      font-size: 13px;
    }

    small {
      margin-top: 3px;
      font-size: 11px;
      color: var(--muted);
    }
  }

  &__body {
    display: flex;
    flex-direction: column;
    gap: 12px;
    border-bottom: 1px solid #f8fafc;
  }
}

.pad-card__icon {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  border-radius: 11px;
  color: var(--teal);
  background: var(--teal-soft);
}

.pad-chip {
  margin-left: auto;
  padding: 4px 9px;

  &--ok {
    color: var(--teal-dark);
    background: #ecfdf5;
  }

  &--warn {
    color: var(--amber);
    background: #fffbeb;
  }
}

.pad-path {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.pad-path {
  align-items: stretch;

  .pad-input-wrap {
    flex: 1;
    min-width: 260px;
  }
}

.pad-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;

  > span {
    font-size: 11px;
    font-weight: 800;
    color: #334155;
  }
}

.pad-field-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.pad-input-wrap {
  position: relative;
  display: flex;
  align-items: center;

  > .app-icon {
    position: absolute;
    left: 11px;
    color: #94a3b8;
    font-size: 14px;
  }

  &--path {
    min-width: 0;
  }
}

.pad-input {
  width: 100%;
  min-width: 0;
  height: 36px;
  padding: 0 12px 0 34px;
  border: 1px solid var(--line);
  border-radius: 9px;
  background: #f8fafc;
  color: var(--ink);
  font-size: 12px;
  transition: border-color .18s ease, box-shadow .18s ease, background .18s ease;

  &:focus {
    outline: none;
    border-color: #2dd4bf;
    background: #fff;
    box-shadow: 0 0 0 3px rgba(45, 212, 191, .14);
  }

  &--secret {
    padding-right: 42px;
  }

  &--plain {
    padding-left: 12px;
  }
}

.pad-input-btn {
  position: absolute;
  right: 6px;
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: transparent;
  color: #64748b;
  cursor: pointer;

  &:hover {
    color: var(--teal);
    background: #ccfbf1;
  }
}

.pad-drop {
  position: relative;
  display: grid;
  place-items: center;
  gap: 9px;
  min-height: 104px;
  padding: 18px 16px;
  border: 2px dashed #cbd5e1;
  border-radius: 13px;
  background: #f8fafc;
  cursor: pointer;
  transition: border-color .18s ease, background .18s ease, transform .18s ease;

  input {
    display: none;
  }

  &:hover,
  &--over {
    border-color: var(--teal);
    background: #f0fdfa;
  }

  &--over {
    transform: scale(.99);
  }

  &--on {
    border-style: solid;
    border-color: #5eead4;
    background: #f0fdfa;
  }
}

.pad-drop__icon {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  border-radius: 13px;
  color: var(--teal);
  background: #ccfbf1;

  &--ok {
    color: #15803d;
    background: #dcfce7;
  }
}

.pad-drop__text {
  display: grid;
  justify-items: center;
  gap: 3px;

  strong {
    font-size: 12px;
  }

  small {
    color: var(--muted);
    font-size: 11px;
  }
}

.pad-drop__clear {
  position: absolute;
  top: 8px;
  right: 8px;
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border: 1px solid #fecaca;
  border-radius: 8px;
  color: var(--red);
  background: #fff;
  cursor: pointer;
}

.pad-drop__overlay {
  position: absolute;
  inset: 5px;
  display: grid;
  place-items: center;
  border: 2px dashed var(--teal);
  border-radius: 11px;
  background: rgba(240, 253, 250, .94);
  color: var(--teal-dark);
  font-size: 12px;
  font-weight: 800;
}

.pad-status,
.pad-alert,
.pad-helper {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 9px;
}

.pad-status {
  margin: 0 20px 14px;
  padding: 10px 13px;
  border: 1px solid;
  border-radius: 11px;
  font-size: 12px;
  font-weight: 700;
  line-height: 1.35;
  overflow-wrap: anywhere;

  &--info {
    color: #1d4ed8;
    background: #eff6ff;
    border-color: #bfdbfe;
  }

  &--ok {
    color: #15803d;
    background: #f0fdf4;
    border-color: #bbf7d0;
  }

  &--error {
    color: #b91c1c;
    background: #fef2f2;
    border-color: #fecaca;
  }
}

.pad-progress {
  margin: -4px 20px 16px;
  padding: 12px 13px;
  border: 1px solid #bfdbfe;
  border-radius: 12px;
  background: linear-gradient(135deg, #eff6ff, #f8fafc);
  color: #1e3a8a;
}

.pad-progress__head,
.pad-progress__meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 11px;
  font-weight: 800;
}

.pad-progress__meta {
  justify-content: flex-start;
  flex-wrap: wrap;
  margin-top: 8px;
  color: #64748b;
}

.pad-progress__track {
  height: 7px;
  margin-top: 9px;
  overflow: hidden;
  border-radius: 999px;
  background: #dbeafe;

  span {
    display: block;
    height: 100%;
    border-radius: inherit;
    background: linear-gradient(90deg, var(--blue), var(--teal));
    transition: width .25s ease;
  }
}

.pad-result-paths {
  margin: -4px 20px 16px;
  padding: 11px 13px;
  border: 1px solid #bbf7d0;
  border-radius: 10px;
  background: #f0fdf4;
  color: #14532d;

  &--failed {
    border-color: #fecaca;
    background: #fff7ed;
    color: #7f1d1d;
  }
}

.pad-result-paths__title {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 7px;
  font-size: 12px;
  font-weight: 900;
}

.pad-result-path {
  padding: 6px 8px;
  border-radius: 7px;
  background: rgba(255, 255, 255, .72);
  font-family: Consolas, "Microsoft YaHei", monospace;
  font-size: 11px;
  line-height: 1.45;
  word-break: break-all;

  strong,
  span,
  small {
    display: block;
  }

  strong {
    margin-bottom: 3px;
    font-size: 12px;
  }

  small {
    margin-top: 3px;
    color: #991b1b;
  }

  + .pad-result-path {
    margin-top: 5px;
  }
}

.pad-alert {
  padding: 10px 14px;
  border: 1px solid;
  border-radius: 12px;
  font-size: 12px;
  font-weight: 700;

  &--info {
    color: #1d4ed8;
    background: #eff6ff;
    border-color: #bfdbfe;
  }

  &--success {
    color: #15803d;
    background: #f0fdf4;
    border-color: #bbf7d0;
  }

  &--warning {
    color: #b45309;
    background: #fffbeb;
    border-color: #fde68a;
  }

  &--error {
    color: #b91c1c;
    background: #fef2f2;
    border-color: #fecaca;
  }
}

.pad-alert__close {
  display: grid;
  place-items: center;
  margin-left: auto;
  width: 24px;
  height: 24px;
  border-radius: 7px;
  background: rgba(15, 23, 42, .06);
  color: currentColor;
  cursor: pointer;
}

.pad-helper {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  padding: 14px 16px;
  border: 1px solid #fde68a;
  border-radius: 14px;
  background: #fffbeb;

  &__icon {
    display: grid;
    place-items: center;
    width: 38px;
    height: 38px;
    border-radius: 11px;
    color: var(--amber);
    background: #fef3c7;
  }

  strong {
    font-size: 13px;
  }

  p {
    margin: 2px 0 0;
    color: #92400e;
    font-size: 12px;
  }

  &__actions {
    display: flex;
    gap: 7px;
  }
}

.pad-log {
  summary,
  pre {
    margin: 0;
  }

  summary {
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 11px 15px;
    list-style: none;
    cursor: pointer;
    font-size: 12px;
    font-weight: 800;

    &::-webkit-details-marker {
      display: none;
    }
  }

  pre {
    margin: 0 12px 12px;
    max-height: 130px;
    overflow: auto;
    padding: 12px;
    border-radius: 9px;
    background: #0f172a;
    color: #67e8f9;
    font-size: 10px;
    white-space: pre-wrap;
    word-break: break-word;
  }
}

.pad-dock {
  animation: pad-slide .4s cubic-bezier(.22,1,.36,1) .08s both;
}

.pad-dock-card {
  &--grow {
    flex: 1;
  }

  &__head {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 12px 15px;
    border-bottom: 1px solid #f1f5f9;
    font-size: 12px;
    font-weight: 800;

    &--summary {
      cursor: pointer;
      list-style: none;

      &::-webkit-details-marker {
        display: none;
      }
    }
  }

  &__body {
    display: grid;
    gap: 8px;
    padding: 12px 15px;
  }
}

.pad-dock-dot {
  margin-left: auto;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #cbd5e1;

  &--ok {
    background: #10b981;
    animation: pad-pulse 2.2s ease infinite;
  }
}

.pad-steps {
  display: grid;
  gap: 5px;
  padding: 12px 15px;
}

.pad-step {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 10px;
  padding: 9px;
  border-radius: 10px;

  &:hover {
    background: #f8fafc;
  }

  b {
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    border-radius: 7px;
    color: var(--teal-dark);
    background: #ccfbf1;
    font-size: 10px;
  }

  strong,
  small {
    display: block;
  }

  strong {
    font-size: 11px;
  }

  small {
    margin-top: 2px;
    color: var(--muted);
    font-size: 10px;
    line-height: 1.45;
  }
}

.pad-dock-pre {
  margin: 12px;
  max-height: 220px;
  overflow: auto;
  padding: 12px;
  border-radius: 9px;
  background: #0f172a;
  color: #67e8f9;
  font-size: 10px;
  white-space: pre-wrap;
  word-break: break-word;
}

.pad-empty {
  display: grid;
  place-items: center;
  gap: 10px;
  padding: 80px 20px;
  text-align: center;

  &__icon {
    color: #cbd5e1;
    font-size: 38px;
  }

  p {
    margin: 0;
    color: var(--muted);
    font-size: 13px;
  }
}

.pad-chev {
  margin-left: auto;
  transition: transform .2s ease;

  details[open] & {
    transform: rotate(180deg);
  }
}

.pad-spin {
  animation: pad-spin .85s linear infinite;
}

.pad-alert-enter-active,
.pad-alert-leave-active {
  transition: opacity .2s ease, transform .2s ease;
}

.pad-alert-enter-from,
.pad-alert-leave-to {
  opacity: 0;
  transform: translateY(-6px);
}

@keyframes pad-rise {
  from { opacity: 0; transform: translateY(12px); }
  to { opacity: 1; transform: translateY(0); }
}

@keyframes pad-slide {
  from { opacity: 0; transform: translateX(12px); }
  to { opacity: 1; transform: translateX(0); }
}

@keyframes pad-spin {
  to { transform: rotate(360deg); }
}

@keyframes pad-pulse {
  0% { box-shadow: 0 0 0 0 rgba(13, 148, 136, .35); }
  70% { box-shadow: 0 0 0 5px rgba(13, 148, 136, 0); }
  100% { box-shadow: 0 0 0 0 rgba(13, 148, 136, 0); }
}

@media (max-width: 1100px) {
  .pad-body {
    grid-template-columns: 1fr;
  }

  .pad-dock {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 760px) {
  .pad {
    padding: 0 12px 12px;
  }

  .pad-head,
  .pad-head__left,
  .pad-head__right,
  .pad-helper {
    align-items: flex-start;
  }

  .pad-head,
  .pad-helper,
  .pad-dock {
    grid-template-columns: 1fr;
  }

  .pad-head,
  .pad-head__right,
  .pad-helper__actions,
  .pad-path {
    flex-direction: column;
  }

  .pad-path .pad-input-wrap,
  .pad-btn,
  .pad-dock {
    width: 100%;
  }

}

/* 执行器控制双列格栅 */
.sa-btn-grid {
  display: flex;
  gap: 8px;
  margin-bottom: 8px;
}
.sa-btn-grid:last-child {
  margin-bottom: 0;
}
.sa-btn-grid .sa-btn {
  flex: 1;
  min-width: 0;
  padding: 6px 8px;
  min-height: 32px;
  height: auto;
  font-size: 11px;
  border: 1px solid var(--br);
  border-radius: 10px;
  background: #fff;
  color: #4b5563;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.2s cubic-bezier(0.22, 1, 0.36, 1);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  line-height: 1.2;
  text-align: center;
  white-space: normal;
  :deep(.app-icon) { font-size: 13px; flex-shrink: 0; }
  &:hover:not(:disabled) { background: #f8fafc; border-color: #cbd5e1; transform: translateY(-1px); }
  &:disabled { opacity: .35; cursor: not-allowed; }
}

/* 按钮微调优化 */
.sa-btn--pri {
  background: linear-gradient(135deg, #0ea5e9, #0284c7) !important;
  color: #fff !important;
  border-color: transparent !important;
  box-shadow: 0 2px 10px rgba(14,165,233,.2);
  &:hover:not(:disabled) {
    background: linear-gradient(135deg, #0ea5e9, #0284c7) !important;
    box-shadow: 0 4px 16px rgba(14,165,233,.3);
    filter: brightness(1.05);
  }
}
.sa-btn--danger-soft {
  background: #fef2f2 !important;
  border-color: transparent !important;
  color: #ef4444 !important;
}
.sa-btn--danger-soft:hover:not(:disabled) {
  background: #fee2e2 !important;
}
.sa-btn--soft {
  background: #f0f9ff !important;
  border-color: transparent !important;
  color: #0ea5e9 !important;
}
.sa-btn--soft:hover:not(:disabled) {
  background: #e0f2fe !important;
}

/* 侧边栏健康日志 Drawer & Overlay */
.sa-drawer-overlay {
  position: fixed;
  top: 0; left: 0; right: 0; bottom: 0;
  background: rgba(15, 23, 42, 0.4);
  backdrop-filter: blur(4px);
  z-index: 1000;
}
.sa-drawer {
  position: fixed;
  top: 0; right: 0; bottom: 0;
  width: 420px;
  background: #0f172a;
  border-left: 1px solid rgba(255, 255, 255, 0.1);
  box-shadow: -10px 0 30px rgba(0, 0, 0, 0.25);
  display: flex;
  flex-direction: column;
  z-index: 1001;
  box-sizing: border-box;
  color: #f8fafc;
}
.sa-drawer__hd {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 16px 20px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}
.sa-drawer__title {
  display: flex;
  align-items: center;
  gap: 12px;
}
.sa-drawer__title h3 {
  font-size: 14px;
  font-weight: 700;
  margin: 0;
  color: #fff;
}
.sa-drawer__title p {
  font-size: 10px;
  color: #94a3b8;
  margin: 2px 0 0;
}
.sa-drawer__close-btn {
  background: none;
  border: none;
  color: #64748b;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 16px;
  padding: 4px;
  border-radius: 4px;
  transition: all 0.2s;
}
.sa-drawer__close-btn:hover {
  background: rgba(255, 255, 255, 0.05);
  color: #f8fafc;
}
.sa-drawer__bd {
  flex: 1;
  overflow-y: auto;
  padding: 20px;
  box-sizing: border-box;
}
.sa-drawer__pre {
  margin: 0;
  font-family: 'Cascadia Code', 'SF Mono', Consolas, monospace;
  font-size: 11px;
  line-height: 1.5;
  color: #cbd5e1;
  white-space: pre-wrap;
  word-break: break-all;
}

/* 侧栏过渡动画 */
.sa-drawer-fade-enter-active,
.sa-drawer-fade-leave-active {
  transition: opacity 0.25s ease;
}
.sa-drawer-fade-enter-from,
.sa-drawer-fade-leave-to {
  opacity: 0;
}
.sa-drawer-slide-enter-active,
.sa-drawer-slide-leave-active {
  transition: transform 0.3s cubic-bezier(0.22, 1, 0.36, 1);
}
.sa-drawer-slide-enter-from,
.sa-drawer-slide-leave-to {
  transform: translateX(100%);
}
</style>

<style>
.content-shell:has(.pad) {
  padding: 0 !important;
}
</style>
