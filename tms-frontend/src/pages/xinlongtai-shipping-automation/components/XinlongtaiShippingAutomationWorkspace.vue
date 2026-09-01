<template>
  <div class="sa">
    <!-- === ALERT === -->
    <transition name="sa-alert-anim">
      <div v-if="message" class="sa-alert" :class="`sa-alert--${messageTone}`">
        <AppIcon :name="messageIconName" />
        <span>{{ text(message) }}</span>
        <button class="sa-alert__close" @click="message = ''"><AppIcon name="stop-circle" /></button>
      </div>
    </transition>

    <!-- === EMPTY === -->
    <div v-if="!entry" class="sa-empty">
      <AppIcon name="alert-circle" class="sa-empty__icon" />
      <strong>{{ text('入口不存在') }}</strong>
      <button class="sa-back" @click="goBack"><AppIcon name="arrow-left" />{{ text('返回') }}</button>
    </div>

    <template v-else>
      <!-- ═══ HERO HEADER ═══ -->
      <header class="sa-hd">
        <div class="sa-hd__left">
          <div class="sa-hd__icon"><AppIcon name="package" /></div>
          <div class="sa-hd__text">
            <h1>{{ text(entry.title) }}</h1>
            <p>{{ text(entry.subtitle) }}</p>
          </div>
        </div>
        <div class="sa-hd__right">
          <div class="sa-pill" :class="executorHealth?.ok ? 'sa-pill--on' : 'sa-pill--off'">
            <span class="sa-pill__dot" :class="executorHealth?.ok ? 'sa-pill__dot--on' : ''" />
            {{ executorHealth?.ok ? text('执行器就绪') : text('执行器未连接') }}
          </div>
          <span class="sa-tag"><AppIcon name="zap" /> InforNexus</span>
          <LocalAutomationScheduleButton
            :automation-id="XINLONGTAI_SHIPPING_ENTRY_ID"
            :automation-title="entry?.title || 'YUEN TAI+XO'"
            :route-path="entry?.routePath || '/web-automation/scenarios/xinlongtai-shipping-automation'"
            :file="selectedFile"
            :account-key="selectedCredentialKey"
            :configuration="localScheduleConfiguration"
            :boolean-configuration-fields="shippingScheduleBooleanFields"
            :executor-app-id="entry?.appId || ''"
            executor-path="/api/run-xinlongtai-shipping-file"
            :executor-token="entry?.localExecutorToken || ''"
            :resolve-credentials="resolveRunCredentialsPayload"
            :prepare-scheduled-execution="prepareXinlongtaiScheduledExecution"
          />
        </div>
      </header>

      <!-- ═══ HELPER BANNER ═══ -->
      <transition name="sa-alert-anim">
        <div v-if="showLocalHelperPrompt" class="sa-helper">
          <div class="sa-helper__icon"><AppIcon name="monitor-code" /></div>
          <div class="sa-helper__body">
            <strong>{{ text('未检测到本机自动化助手') }}</strong>
            <p>{{ text('请先启动 TOS 自动化助手，然后重新检测。') }}</p>
          </div>
          <div class="sa-helper__btns">
            <button class="sa-btn sa-btn--pri" @click="downloadAutomationHelper"><AppIcon name="download" />{{ text('下载助手') }}</button>
            <button class="sa-btn" @click="bootLocalHelper"><AppIcon name="play-circle" />{{ text('启动') }}</button>
            <button class="sa-btn" :disabled="refreshing" @click="refreshExecutorState(false)"><AppIcon name="refresh-cw" />{{ text('重新检测') }}</button>
          </div>
        </div>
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

      <!-- ═══ BODY: LEFT + RIGHT DOCK ═══ -->
      <div class="sa-body">
        <!-- LEFT COLUMN -->
        <div class="sa-left">
          <!-- Main Workflow Card -->
          <section class="sa-card sa-card--primary">
            <div class="sa-card__hd">
              <div class="sa-card__hd-ico"><AppIcon name="play-circle" /></div>
              <div class="sa-card__hd-info">
                <strong>{{ text('登录并打开 Shipment Scan') }}</strong>
                <small>{{ text('上传 PO No Excel 执行批量录入') }}</small>
              </div>
              <div class="sa-card__hd-right">
                <div
                  class="sa-hd-toggle"
                  :class="{ 'sa-hd-toggle--on': autoFillOriginDeclaration }"
                  role="group"
                  :aria-label="text('原产地')"
                  @click="autoFillOriginDeclaration = !autoFillOriginDeclaration"
                >
                  <span class="sa-hd-toggle__copy">
                    <strong>{{ text('原产地') }}</strong>
                    <small>{{ autoFillOriginDeclaration ? text('自动填写') : text('不填写') }}</small>
                  </span>
                  <el-switch
                    v-model="autoFillOriginDeclaration"
                    class="sa-hd-toggle__switch"
                    inline-prompt
                    :active-text="text('开')"
                    :inactive-text="text('关')"
                    style="--el-switch-on-color: #10b981; --el-switch-off-color: #cbd5e1"
                    @click.stop
                  />
                </div>
                <span v-if="executorHealth?.ok" class="sa-chip sa-chip--ok">{{ text('就绪') }}</span>
                <span v-else class="sa-chip sa-chip--warn">{{ text('等待执行器') }}</span>
              </div>
            </div>

            <!-- Credentials -->
            <div class="sa-card__bd">
              <AutomationAccountProfileManager
                ref="credentialProfileRef"
                v-model:selected-key="selectedCredentialKey"
                v-model:username="shippingUsername"
                v-model:password="shippingPassword"
                :automation-id="entry.id"
                :extra-action-label="templateButtonLabel"
                extra-action-icon="download"
                :extra-action-disabled="templateLoading"
                :extra-action-loading="templateLoading"
                @state="handleCredentialState"
                @notice="handleCredentialNotice"
                @extra-action="downloadPrimaryTemplate"
              />
            </div>

            <!-- Preview PDF save directory -->
            <div class="sa-card__bd">
              <label class="sa-field">
                <span>{{ text('Preview PDF 保存目录') }}</span>
                <div class="sa-path">
                  <div class="sa-input-wrap sa-input-wrap--path">
                    <AppIcon name="folder" />
                    <input
                      v-model.trim="previewPdfSaveDirectory"
                      class="sa-input"
                      type="text"
                      :placeholder="text('例如：D:\\Downloads\\InforNexus\\Xinlongtai')"
                      @change="persistPreviewPdfDirectory"
                    />
                  </div>
                  <button class="sa-btn" type="button" :disabled="directorySelecting" @click="selectPreviewPdfDirectory">
                    <AppIcon :name="directorySelecting ? 'loader' : 'folder'" :class="{ 'sa-spin': directorySelecting }" />
                    {{ directorySelecting ? text('打开中...') : canSelectPreviewPdfDirectory ? text('选择目录') : text('手动填写') }}
                  </button>
                </div>
              </label>
            </div>

            <!-- File Dropzone -->
            <div class="sa-card__bd">
              <label class="sa-field"><span>{{ text('Excel 文件') }}</span></label>
              <div class="sa-drop" :class="{ 'sa-drop--on': selectedFile, 'sa-drop--over': isDragging }"
                @click="openFilePicker" @dragenter.prevent="handleDragEnter" @dragover.prevent="handleDragOver" @dragleave.prevent="handleDragLeave" @drop.prevent="handleDrop">
                <input ref="fileInput" type="file" accept=".xls,.xlsx,.xlsm" @click.stop @change="handleFileSelect" />
                <template v-if="selectedFile">
                  <div class="sa-drop__ico sa-drop__ico--ok"><AppIcon name="check-circle" /></div>
                  <div class="sa-drop__info">
                    <b>{{ selectedFile.name }}</b>
                    <small>{{ formatSize(selectedFile.size) }}</small>
                  </div>
                  <button class="sa-drop__x" @click.stop="clearFile"><AppIcon name="stop-circle" /></button>
                </template>
                <template v-else>
                  <div class="sa-drop__ico sa-drop__ico--float"><AppIcon name="upload" /></div>
                  <div class="sa-drop__info">
                    <b>{{ text('点击或拖入 Excel 文件') }}</b>
                    <small>{{ text('请包含 PO No 列') }}</small>
                  </div>
                </template>
                <div v-if="isDragging" class="sa-drop__overlay">{{ text('释放以上传文件') }}</div>
              </div>
            </div>

            <!-- Execute -->
            <div class="sa-card__ft">
              <button class="sa-btn sa-btn--execute" :disabled="!canRunShippingAutomation" @click="runShipping">
                <AppIcon :name="sending ? 'loader' : 'play-circle'" :class="{ 'sa-spin': sending }" />
                {{ sending ? text('执行中...') : text('上传 Excel 并执行 Shipping') }}
              </button>
            </div>

            <!-- Inline Status -->
            <transition name="sa-alert-anim">
              <div v-if="lastResult || sending" class="sa-status" :class="inlineStatusClass">
                <AppIcon :name="statusIconName" />{{ text(statusText) }}
              </div>
            </transition>

            <!-- Artifact Downloads -->
            <div class="sa-card__ft sa-artifacts">
              <button v-if="shippingArtifactLinks?.resultExcelUrl" class="sa-btn sa-btn--pri" @click="downloadShippingArtifact(shippingArtifactLinks.resultExcelUrl, shippingArtifactLinks.resultExcelFileName)">
                <AppIcon name="download" />{{ text('结果 Excel') }}
              </button>
              <ShippingPdfReconciliationPanel
                ref="pdfReconciliationRef"
                :source-module-id="XINLONGTAI_SHIPPING_ENTRY_ID"
              />
            </div>
            <div v-if="previewPdfResults.length || previewPdfResultMessage" class="sa-card__ft sa-pdf-results">
              <div class="sa-pdf-results__head" :class="{ 'sa-pdf-results__head--warn': previewPdfResultSummary.failed > 0 }">
                <AppIcon :name="previewPdfResultSummary.failed > 0 ? 'alert-circle' : 'check-circle'" />
                <span>
                  {{ text('Preview PDF 下载结果') }}
                  · {{ text('成功') }} {{ previewPdfResultSummary.success }}
                  / {{ text('失败') }} {{ previewPdfResultSummary.failed }}
                  / {{ text('未执行') }} {{ previewPdfResultSummary.skipped }}
                </span>
              </div>
              <div v-if="previewPdfResultMessage" class="sa-pdf-result sa-pdf-result--skipped">
                <AppIcon name="info" />
                <div class="sa-pdf-result__body">
                  <strong>{{ text('PDF 下载状态') }}</strong>
                  <span>{{ text(previewPdfResultMessage) }}</span>
                </div>
              </div>
              <div
                v-for="item in previewPdfResults"
                :key="item.key"
                class="sa-pdf-result"
                :class="`sa-pdf-result--${item.status}`"
              >
                <AppIcon :name="previewPdfResultIconName(item.status)" />
                <div class="sa-pdf-result__body">
                  <strong>{{ item.label }}</strong>
                  <span>{{ item.statusText }}<template v-if="item.fileName"> · {{ item.fileName }}</template></span>
                  <small v-if="item.filePath">{{ item.filePath }}</small>
                  <small v-else-if="item.message">{{ item.message }}</small>
                </div>
              </div>
            </div>
          </section>

        </div>

        <!-- ═══ RIGHT DOCK ═══ -->
        <aside class="sa-dock">
          <!-- Executor Control -->
          <div class="sa-dock-card">
            <div class="sa-dock__hd">
              <AppIcon name="server" class="sa-dock__hd-icon" />
              <span>{{ text('执行器控制') }}</span>
              <span class="sa-dock__dot" :class="executorHealth?.ok ? 'sa-dock__dot--on' : ''" />
            </div>
            <div class="sa-dock__bd">
              <BrowserVisibilitySwitch v-model="showBrowserView" />
              <div class="sa-btn-grid">
                <button class="sa-btn sa-btn--pri" :disabled="!canLaunchActiveApp" @click="startActiveApp(false)">
                  <AppIcon name="play-circle" />{{ launching ? text('启动中...') : text('启动') }}
                </button>
                <button class="sa-btn sa-btn--danger-soft" :disabled="!canStopActiveApp" @click="stopActiveApp">
                  <AppIcon name="stop-circle" />{{ text('停止') }}
                </button>
              </div>
              <div class="sa-btn-grid">
                <button class="sa-btn sa-btn--soft" :disabled="refreshing" @click="refreshExecutorState(false)">
                  <AppIcon name="refresh-cw" :class="{ 'sa-spin': refreshing }" />{{ text('刷新') }}
                </button>
                <button class="sa-btn sa-btn--soft" type="button" @click="isHealthLogOpen = true">
                  <AppIcon name="terminal" />{{ text('日志') }}
                </button>
              </div>
            </div>
          </div>

          <PackingListBatchResumeCard
            automation-id="xinlongtai-shipping-automation"
            :batch="latestBatch"
            :batches="batchHistory"
            :sending="sending"
            :refreshing="batchRefreshing"
            :history-loading="batchHistoryLoading"
            :executor-active="Boolean(activeShippingRun)"
            completed-label="已完成"
            item-status-label="PO / 设备组状态"
            item-status-hint="失败项优先显示，可单独重试上一批失败项"
            archive-hint="源 Excel 和每次执行结果会归档到当前批次。"
            history-hint="选择上一批任务查看状态或单独重试失败项。"
            empty-history-hint="执行一次 Shipping 后，这里会显示批次和失败项。"
            @refresh="refreshCurrentBatch"
            @refresh-history="refreshBatchHistory"
            @select-batch="selectHistoryBatch"
            @continue="continueShippingBatch"
            @retry-failed="retryFailedShippingBatch"
            @notice="handleBatchNotice"
          />

          <DownloadCenterModuleHistoryPanel :automation-id="entry.id" :refresh-signal="lastRawResponse" />

          <!-- Raw Response -->
          <details v-if="lastRawResponse" class="sa-dock-card">
            <summary class="sa-dock__hd sa-dock__hd--summary">
              <AppIcon name="code" class="sa-dock__hd-icon" />
              <span>{{ text('原始响应') }}</span>
              <AppIcon name="chevron-down" class="sa-chev" />
            </summary>
            <pre class="sa-log__pre">{{ lastRawResponse }}</pre>
          </details>
        </aside>
      </div>
    </template>

    <!-- Health Log Drawer Overlay -->
    <transition name="sa-drawer-fade">
      <div v-if="isHealthLogOpen" class="sa-drawer-overlay" @click="isHealthLogOpen = false" />
    </transition>

    <!-- Health Log Drawer -->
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
          <button class="sa-drawer__close-btn" @click="isHealthLogOpen = false">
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
import AppIcon from '../../../shared/ui/AppIcon.vue'
import BrowserVisibilitySwitch from '../../../shared/ui/BrowserVisibilitySwitch.vue'
import { showAppAlert } from '../../../shared/ui/appAlert'
import { useAppLanguage } from '../../../shared/i18n/appLanguage'
import AutomationStartupProgress from '../../web-automation/components/AutomationStartupProgress.vue'
import AutomationAccountProfileManager from '../../web-automation/components/AutomationAccountProfileManager.vue'
import LocalAutomationScheduleButton from '../../web-automation/components/LocalAutomationScheduleButton.vue'
import DownloadCenterModuleHistoryPanel from '../../download-center/components/DownloadCenterModuleHistoryPanel.vue'
import PackingListBatchResumeCard from '../../packing-list-auto-download/components/PackingListBatchResumeCard.vue'
import ShippingPdfReconciliationPanel from '../../../features/shipping-pdf-reconciliation/ShippingPdfReconciliationPanel.vue'
import type {
  ShippingPdfReconciliationOutcome,
  ShippingPdfReconciliationPanelExpose,
} from '../../../features/shipping-pdf-reconciliation/shippingPdfReconciliationTypes'
import { buildShippingPdfReconciliationCompletionMessage } from '../../../features/shipping-pdf-reconciliation/shippingPdfReconciliationSummary'
import { shouldRunAutomaticShippingPdfReconciliation } from '../../../features/shipping-pdf-reconciliation/shippingPdfReconciliationTrigger'
import type { AutomationAppInfo } from '../../../types/electronApi'
import type { AutomationRunFileInput, AutomationRunRecord, AutomationScheduledRunRegistration, AutomationTemplate, LocalExecutorHealth, PackingListBatchRecord } from '../../web-automation/webAutomationApi'
import { useAutomationCheckpointBatch, type AutomationCheckpointResumeMode } from '../../web-automation/useAutomationCheckpointBatch'
import { attachAutomationRunFileContents } from '../../web-automation/automationRunFileContent'
import {
  createUploadFileFromBase64,
  downloadAutomationRunFiles,
  mergeAutomationRunFileContents,
} from '../../web-automation/automationRunFileContent'
import {
  createAutomationRunRecord, createAutomationScheduledRunRegistration, downloadAutomationTemplate,
  fetchAutomationApps, fetchAutomationTemplates, finishAutomationRunRecord,
  findLocalExecutorActiveRun,
  getAutomationExecutorStatusMessage,
  getAutomationHelperUpdateMessage,
  hasElectronAutomationSupport, isLocalExecutorBusy, launchAutomationConsole, openAutomationHelperDownload,
  preflightAutomationWorkbook,
  primeLocalAutomationLauncherBoot, probeLocalAutomationLauncherHealthPayload, probeLocalExecutorHealth,
  recordWebAutomationEvent, stopAutomationConsole,
} from '../../web-automation/webAutomationApi'
import {
  extractExecutorRunProgress,
  getExecutorArtifactDownloadUrls,
  isJsonRecord,
  readExecutorResponseText,
  safeParseExecutorJson,
  type ExecutorProgress,
  type JsonRecord,
  type ExecutorResponsePayload,
  type LocalExecutorRun,
} from '../../web-automation/automationExecutorResponse'
import { attachAutomationBrowserContext } from '../../web-automation/automationBrowserContext'
import { formatAutomationExecutorMessage, shouldShowAutomationErrorDialog, showAutomationErrorDialog } from '../../web-automation/webAutomationErrors'
import { getAutomationAppStatusLabel, getWebAutomationEntry, type WebAutomationEntry, type WebAutomationNoticeTone } from '../../web-automation/webAutomationModel'

const XINLONGTAI_SHIPPING_ENTRY_ID = 'xinlongtai-shipping-automation'
const PREVIEW_PDF_DIR_STORAGE_KEY = 'tos-xinlongtai-shipping-preview-pdf-directory'

type CredentialProfileRef = {
  refresh: (accountKey?: string) => Promise<void>
  resolveCredentials: () => Promise<{ username: string; password: string; accountKey: string }>
}
type CredentialProfileState = { hasStoredCredentials: boolean; username: string; accountKey: string }
type CredentialNotice = { tone: WebAutomationNoticeTone; message: string }
type StartupStage = 'idle' | 'launcher' | 'launch' | 'health' | 'business' | 'run' | 'done'
type AutomationStartupProgressStep = { key: string; label: string }
type PreviewPdfResultStatus = 'success' | 'failed' | 'skipped'
type PreviewPdfResultItem = {
  key: string
  status: PreviewPdfResultStatus
  label: string
  statusText: string
  message: string
  fileName: string
  filePath: string
  pdfUrl: string
  size: number
}
type PreviewPdfResultSummary = { total: number; success: number; failed: number; skipped: number }

const router = useRouter(); const { text } = useAppLanguage()
const entry = getWebAutomationEntry(XINLONGTAI_SHIPPING_ENTRY_ID)
const electronSupported = hasElectronAutomationSupport()
const batchResume = useAutomationCheckpointBatch(XINLONGTAI_SHIPPING_ENTRY_ID)
const {
  batchHistory,
  batchHistoryLoading,
  batchRefreshing,
  latestBatch,
  refreshBatchHistory,
  refreshCurrentBatch,
  selectHistoryBatch,
} = batchResume

const activeApp = ref<AutomationAppInfo | null>(null)
const executorHealth = ref<LocalExecutorHealth | null>(null)
const automationTemplates = ref<AutomationTemplate[]>([])
const launcherReachable = ref(false); const launching = ref(false); const refreshing = ref(false)
const templateLoading = ref(false); const sending = ref(false); const restoredActiveRun = ref(false)
const directorySelecting = ref(false)
const message = ref(''); const messageTone = ref<WebAutomationNoticeTone>('info')
const isHealthLogOpen = ref(false)
const isDragging = ref(false); const dragDepth = ref(0); const fileInput = ref<HTMLInputElement | null>(null)
const selectedFile = ref<File | null>(null)
const pdfReconciliationRef = ref<ShippingPdfReconciliationPanelExpose | null>(null)
const shippingUsername = ref(''); const shippingPassword = ref('')
const selectedCredentialKey = ref('default')
const hasStoredCredentials = ref(false)
const credentialProfileRef = ref<CredentialProfileRef | null>(null)
const showBrowserView = ref(true)
const autoFillOriginDeclaration = ref(false)
const previewPdfSaveDirectory = ref('')
const statusText = ref(''); const statusLabel = ref('待命')
const lastResult = ref<{ ok: boolean; message?: string } | null>(null); const lastRawResponse = ref('')
const previewPdfSavedPaths = ref<string[]>([])
const previewPdfResults = ref<PreviewPdfResultItem[]>([])
const previewPdfResultMessage = ref('')
let activeRunStateTimer: number | null = null
let startupProgressTimer: number | null = null
type SAL = { resultExcelUrl: string; resultExcelFileName: string; resultJsonUrl?: string }
const shippingArtifactLinks = ref<SAL | null>(null)
const startupStage = ref<StartupStage>('idle')
const startupStartedAt = ref(0)
const startupElapsedSeconds = ref(0)

const startupProgressSteps: AutomationStartupProgressStep[] = [
  { key: 'launcher', label: '连接本机小助手' },
  { key: 'launch', label: '启动本机执行器' },
  { key: 'health', label: '等待执行器就绪' },
  { key: 'business', label: '打开 Infor Nexus' },
  { key: 'run', label: '处理 Excel 任务' },
]

const healthRaw = computed(() => executorHealth.value ? JSON.stringify(executorHealth.value, null, 2) : '{}')
const executorStatusLabel = computed(() => {
  if (activeApp.value) { const l = text(getAutomationAppStatusLabel(activeApp.value)); if (executorHealth.value?.ok) { const c = Number(executorHealth.value.activeRunCount || 0); return c > 0 ? `${l} / ${c} ${text('个任务')}` : `${l} / ${text('就绪')}` }; if (activeApp.value.running) return `${l} / ${text('未连通')}`; return l }; return executorHealth.value?.ok ? text('就绪') : text('未启动')
})
const inlineStatusClass = computed(() => { if (sending.value) return 'sa-status--info'; if (lastResult.value?.ok) return 'sa-status--ok'; if (lastResult.value && !lastResult.value.ok) return 'sa-status--err'; return '' })
const statusIconName = computed(() => { if (sending.value) return 'loader'; if (lastResult.value?.ok) return 'check-circle'; if (lastResult.value && !lastResult.value.ok) return 'alert-circle'; return 'activity' })
const canLaunchActiveApp = computed(() => Boolean(entry?.appId) && !launching.value)
const canStopActiveApp = computed(() => Boolean(activeApp.value?.running || executorHealth.value?.ok) && !launching.value)
const showLocalHelperPrompt = computed(() => !electronSupported && !launcherReachable.value)
const hasRunCredentials = computed(() => Boolean(shippingUsername.value.trim() && shippingPassword.value.trim()) || hasStoredCredentials.value)
const primaryTemplate = computed(() => automationTemplates.value[0] || null)
const templateButtonLabel = computed(() => { if (templateLoading.value) return text('模板加载中...'); return primaryTemplate.value ? text('下载 Excel 模板') : text('暂无模板') })
const shippingExecutorRunUrl = computed(() => { const b = String(entry?.executorBaseUrl || '').replace(/\/+$/, ''); return b ? `${b}/api/run-xinlongtai-shipping-file` : '' })
const previewPdfDirectorySelectUrl = computed(() => { const b = String(entry?.executorBaseUrl || '').replace(/\/+$/, ''); return b ? `${b}/api/select-xinlongtai-shipping-pdf-directory` : '' })
const canSelectPreviewPdfDirectory = computed(() => Boolean(window.electronAPI?.selectDirectory || previewPdfDirectorySelectUrl.value))
const executorSupportsPreviewPdfDirectoryPicker = computed(() => Boolean(window.electronAPI?.selectDirectory || executorHealth.value?.capabilities?.xinlongtaiShippingPreviewPdfDirectoryPicker))
const canRunShippingAutomation = computed(() => !sending.value && hasRunCredentials.value)
const shippingScheduleBooleanFields = [{
  key: 'fillOriginDeclaration',
  label: '原产地',
  description: '开启后，定时任务会自动填写原产地声明。',
  activeText: '自动填写',
  inactiveText: '不填写',
}]
const localScheduleConfiguration = computed(() => ({
  shipmentScanAction: 'assign-equipment-id',
  fillOriginDeclaration: autoFillOriginDeclaration.value,
  downloadPreviewPdf: true,
  previewPdfSaveDirectory: previewPdfSaveDirectory.value.trim(),
  previewPdfDownloadDirectory: previewPdfSaveDirectory.value.trim(),
  requireDesktopUtilityPreflight: true,
}))

async function prepareXinlongtaiScheduledExecution(input: {
  scheduleId: string
  scheduleName: string
  sourceFile: File
}): Promise<AutomationScheduledRunRegistration> {
  const backendBaseUrl = await batchResume.resolveStorageBackendBaseUrl()
  return createAutomationScheduledRunRegistration(XINLONGTAI_SHIPPING_ENTRY_ID, {
    scheduleId: input.scheduleId,
    sourceFile: input.sourceFile,
    backendBaseUrl,
  })
}
const messageIconName = computed(() => { if (messageTone.value === 'success') return 'check-circle'; if (messageTone.value === 'error') return 'alert-circle'; if (messageTone.value === 'warning') return 'info'; return 'activity' })
const activeShippingRun = computed(() => findXinlongtaiShippingActiveRun(executorHealth.value))
const previewPdfResultSummary = computed(() => summarizePreviewPdfResults(previewPdfResults.value))
const activeRunProgress = computed(() => normalizeActiveRunProgress(activeShippingRun.value))
const showStartupProgress = computed(() => startupStage.value !== 'idle' || launching.value || sending.value || Boolean(activeRunProgress.value))
const startupProgressPercent = computed(() => {
  const progressPercent = Number(activeRunProgress.value?.percentage || 0)
  if (progressPercent > 0) return progressPercent
  return startupStagePercent(startupStage.value)
})
const startupActiveStepKey = computed(() => resolveStartupActiveStepKey(activeRunProgress.value?.phase || activeShippingRun.value?.phase || startupStage.value))
const startupCompletedStepKeys = computed(() => resolveStartupCompletedStepKeys(startupActiveStepKey.value, startupProgressPercent.value, startupStage.value))
const startupCurrentStepLabel = computed(() => {
  const active = startupProgressSteps.find((step) => step.key === startupActiveStepKey.value)
  return active?.label || '启动完成'
})
const startupProgressTitle = computed(() => {
  if (activeRunProgress.value) return '自动化正在执行'
  if (startupStage.value === 'done') return '执行器已就绪'
  return '首次启动耗时较长'
})
const startupProgressDetail = computed(() => {
  const progressMessage = String(activeRunProgress.value?.message || activeShippingRun.value?.statusMessage || '').trim()
  if (progressMessage) return progressMessage
  const details: Record<StartupStage, string> = {
    idle: '等待启动本机自动化执行器。',
    launcher: '正在连接本机自动化助手。',
    launch: '正在启动 Node / Playwright 执行器，首次启动可能会受到系统安全扫描影响。',
    health: '执行器进程已启动，正在等待健康检查返回。',
    business: '执行器已就绪，正在打开 Infor Nexus 业务页面。',
    run: '执行器正在处理 Excel 任务。',
    done: '启动完成，可以继续执行。',
  }
  return details[startupStage.value]
})

onMounted(() => { void initializeScenario() })
onBeforeUnmount(() => { stopActiveRunStatePolling(); stopStartupProgressTimer() })

function normalizeActiveRunProgress(activeRun: LocalExecutorRun | null): ExecutorProgress | null {
  return extractExecutorRunProgress(activeRun)
}

function startupStagePercent(stage: StartupStage): number {
  const values: Record<StartupStage, number> = {
    idle: 0,
    launcher: 10,
    launch: 28,
    health: 45,
    business: 58,
    run: 68,
    done: 100,
  }
  return values[stage]
}

function resolveStartupActiveStepKey(rawPhase: unknown): string {
  const phase = String(rawPhase || '').trim()
  if (phase === 'done' || phase === 'complete' || phase.endsWith('-complete')) return ''
  if (phase === 'launcher') return 'launcher'
  if (phase === 'launch') return 'launch'
  if (phase === 'health') return 'health'
  if (/open-login|login|logged-in|open-shipment-scan|shipment-scan-ready|open-event-management|event-management-ready|open-shipping2/i.test(phase)) return 'business'
  if (/shipment-scan-po|create-shipment|shipping2|run|business-empty|failed|error/i.test(phase)) return 'run'
  if (startupStage.value === 'idle') return ''
  return startupStage.value === 'done' ? '' : startupStage.value
}

function resolveStartupCompletedStepKeys(activeKey: string, percent: number, stage: StartupStage): string[] {
  if (stage === 'done' || percent >= 100) return startupProgressSteps.map((step) => step.key)
  const activeIndex = startupProgressSteps.findIndex((step) => step.key === activeKey)
  if (activeIndex <= 0) return []
  return startupProgressSteps.slice(0, activeIndex).map((step) => step.key)
}

function beginStartupProgress(stage: StartupStage): void {
  if (!startupStartedAt.value) startupStartedAt.value = Date.now()
  setStartupStage(stage)
  updateStartupElapsed()
  if (startupProgressTimer !== null) return
  startupProgressTimer = window.setInterval(updateStartupElapsed, 1000)
}

function setStartupStage(stage: StartupStage): void {
  startupStage.value = stage
  updateStartupElapsed()
}

function finishStartupProgress(): void {
  setStartupStage('done')
  window.setTimeout(() => {
    if (!launching.value && !sending.value && startupStage.value === 'done') resetStartupProgress()
  }, 1200)
}

function resetStartupProgress(): void {
  startupStage.value = 'idle'
  startupStartedAt.value = 0
  startupElapsedSeconds.value = 0
  stopStartupProgressTimer()
}

function updateStartupElapsed(): void {
  startupElapsedSeconds.value = startupStartedAt.value
    ? Math.max(0, Math.floor((Date.now() - startupStartedAt.value) / 1000))
    : 0
}

function stopStartupProgressTimer(): void {
  if (startupProgressTimer === null) return
  window.clearInterval(startupProgressTimer)
  startupProgressTimer = null
}

async function initializeScenario(): Promise<void> {
  restorePreviewPdfDirectory()
  statusLabel.value = '待命'; statusText.value = '等待上传 Excel 并执行 Shipping。'
  await refreshAutomationTemplates(); await refreshCredentialProfile(); await refreshExecutorState(true)
  await batchResume.refreshLatestBatch().catch(() => {})
  if (electronSupported && activeApp.value?.available && !isLocalExecutorBusy(executorHealth.value)) await startActiveApp(true)
}

async function refreshExecutorState(silent: boolean): Promise<void> {
  if (!entry || refreshing.value) return; refreshing.value = true; const fb = createFallback(entry)
  try {
    const launcherHealth = electronSupported ? null : await probeLocalAutomationLauncherHealthPayload()
    launcherReachable.value = electronSupported ? true : Boolean(launcherHealth)
    if (electronSupported) { try { const apps = await fetchAutomationApps(); activeApp.value = apps.find((a) => a.id === entry?.appId) ?? fb } catch { activeApp.value = fb } } else { activeApp.value = fb }
    if (!electronSupported && !launcherReachable.value) { executorHealth.value = null; activeApp.value = fb; clearRestoredActiveRunState(); if (!silent) { messageTone.value = 'warning'; message.value = text('未检测到本机自动化助手。') }; return }
    executorHealth.value = await probeLocalExecutorHealth(entry.executorBaseUrl); await refreshCredentialProfile()
    if (activeApp.value) activeApp.value = { ...activeApp.value, running: Boolean(executorHealth.value.ok) }
    syncActiveRunViewFromHealth()
    const launcherHelperVersion = String(launcherHealth?.helperVersion || launcherHealth?.version || '').trim()
    const updateMessage = getAutomationExecutorStatusMessage(executorHealth.value)
      || getAutomationHelperUpdateMessage(executorHealth.value, activeApp.value, undefined, launcherHelperVersion)
    if (updateMessage) { messageTone.value = 'warning'; message.value = text(updateMessage) }
    else if (!silent) { messageTone.value = 'success'; message.value = text('状态已刷新。') }
  } catch {
    executorHealth.value = null; activeApp.value = activeApp.value || fb; clearRestoredActiveRunState()
    if (!silent) { messageTone.value = 'warning'; message.value = launcherReachable.value ? text('本机自动化助手已连接，执行器尚未启动。') : text('执行器未就绪。') }
  } finally { refreshing.value = false }
}

async function waitForExecutorHealthReady(timeoutMs = 90000): Promise<boolean> {
  if (!entry) return false
  const startedAt = Date.now()
  let lastError = ''
  setStartupStage('health')
  while (Date.now() - startedAt < timeoutMs) {
    try {
      executorHealth.value = await probeLocalExecutorHealth(entry.executorBaseUrl)
      if (activeApp.value) activeApp.value = { ...activeApp.value, running: true }
      syncActiveRunViewFromHealth()
      if (!executorHealth.value?.ok) {
        await new Promise((resolve) => window.setTimeout(resolve, 600))
        continue
      }
      return true
    } catch (error) {
      lastError = readErrorMessage(error, 'executor health probe failed')
      await new Promise((resolve) => window.setTimeout(resolve, 600))
    }
  }
  await recordWebAutomationEvent('executor-health-wait-timeout', {
    appId: entry.appId,
    entryId: entry.id,
    executorBaseUrl: entry.executorBaseUrl,
    error: lastError,
  })
  return false
}

function syncActiveRunViewFromHealth(): void {
  const activeRun = findXinlongtaiShippingActiveRun(executorHealth.value)
  if (activeRun) {
    beginStartupProgress('run')
    restoredActiveRun.value = true
    sending.value = true
    lastResult.value = null
    statusLabel.value = '执行中'
    const inputFileName = String(activeRun.inputFileName || '').trim()
    statusText.value = inputFileName ? `执行器仍在处理 ${inputFileName}，请勿重复启动。` : text('新龙泰 Shipping 自动化仍在后台运行，请勿重复启动。')
    startActiveRunStatePolling()
    return
  }
  if (!restoredActiveRun.value) return
  clearRestoredActiveRunState()
  finishStartupProgress()
  statusText.value = text('后台执行器任务已结束，请查看执行记录或重新开始。')
}

function findXinlongtaiShippingActiveRun(health: LocalExecutorHealth | null | undefined): LocalExecutorRun | null {
  return findLocalExecutorActiveRun(health, (run) => String(run.action || '').trim() === 'run-xinlongtai-shipping-file')
}

function startActiveRunStatePolling(): void {
  if (activeRunStateTimer !== null) return
  activeRunStateTimer = window.setInterval(() => {
    void refreshExecutorState(true)
    void batchResume.refreshCurrentBatch().catch(() => {})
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
  if (!launching.value) finishStartupProgress()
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

async function refreshAutomationTemplates(): Promise<void> {
  if (!entry) return; templateLoading.value = true
  try { automationTemplates.value = await fetchAutomationTemplates(entry.id) } catch { automationTemplates.value = [] }
  finally { templateLoading.value = false }
}

async function downloadPrimaryTemplate(): Promise<void> {
  try { await downloadAutomationTemplate(primaryTemplate.value); messageTone.value = 'success'; message.value = text('模板下载已开始。') }
  catch (e) { const m = readErrorMessage(e, text('模板下载失败。')); messageTone.value = 'warning'; message.value = m; void showAppAlert(m, { tone: 'warning' }) }
}

function downloadAutomationHelper(): void { void openAutomationHelperDownload() }
function bootLocalHelper(): void { primeLocalAutomationLauncherBoot(); messageTone.value = 'info'; message.value = text('已尝试启动本机自动化助手。'); window.setTimeout(() => { void refreshExecutorState(true) }, 1200) }

function restorePreviewPdfDirectory(): void {
  previewPdfSaveDirectory.value = window.localStorage.getItem(PREVIEW_PDF_DIR_STORAGE_KEY) || ''
}

function persistPreviewPdfDirectory(): void {
  window.localStorage.setItem(PREVIEW_PDF_DIR_STORAGE_KEY, previewPdfSaveDirectory.value.trim())
}

async function selectPreviewPdfDirectory(): Promise<void> {
  if (directorySelecting.value) return
  directorySelecting.value = true
  if (window.electronAPI?.selectDirectory) {
    try {
      const result = await window.electronAPI.selectDirectory({
        title: text('选择新龙泰 Preview PDF 保存目录'),
        defaultPath: previewPdfSaveDirectory.value.trim() || undefined,
      })
      if (!result.success) {
        messageTone.value = 'error'
        message.value = result.error || text('选择目录失败。')
        return
      }
      if (!result.canceled && result.path) {
        previewPdfSaveDirectory.value = result.path
        persistPreviewPdfDirectory()
        messageTone.value = 'success'
        message.value = text('已选择 Preview PDF 保存目录。')
      }
    } finally {
      directorySelecting.value = false
    }
    return
  }

  if (!previewPdfDirectorySelectUrl.value) {
    messageTone.value = 'warning'
    message.value = text('当前浏览器环境无法打开系统目录选择器，请手动填写完整本机路径。')
    directorySelecting.value = false
    return
  }

  if (!await ensureReady()) {
    setNotReady()
    directorySelecting.value = false
    return
  }

  if (!executorSupportsPreviewPdfDirectoryPicker.value) {
    messageTone.value = 'warning'
    message.value = text('本机自动化助手版本落后，请安装最新模块后重试，或手动填写完整本机路径。')
    directorySelecting.value = false
    return
  }

  try {
    messageTone.value = 'info'
    message.value = text('正在打开新龙泰 Preview PDF 保存目录选择器，请留意系统弹窗。')
    const response = await fetch(previewPdfDirectorySelectUrl.value, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Executor-Token': entry?.localExecutorToken || '',
      },
      body: JSON.stringify({
        token: entry?.localExecutorToken,
        initialDirectory: previewPdfSaveDirectory.value.trim(),
      }),
    })
    const raw = await response.text()
    const result = safeParseExecutorJson(raw)
    if (response.status === 404) {
      messageTone.value = 'warning'
      message.value = text('本机自动化助手缺少新龙泰目录选择接口，请同步最新自动化模块后重试，或手动填写完整本机路径。')
      return
    }
    if (result?.canceled) {
      messageTone.value = 'info'
      message.value = text('已取消选择目录。')
      return
    }
    if (!response.ok || !result?.ok || !result.path) {
      messageTone.value = 'error'
      message.value = String(result?.message || text('选择目录失败。'))
      return
    }
    previewPdfSaveDirectory.value = String(result.path)
    persistPreviewPdfDirectory()
    messageTone.value = 'success'
    message.value = text('已选择 Preview PDF 保存目录。')
  } catch (error) {
    messageTone.value = 'error'
    message.value = readErrorMessage(error, text('选择目录失败。'))
  } finally {
    directorySelecting.value = false
  }
}

async function startActiveApp(silent: boolean): Promise<void> {
  if (!entry || launching.value) return
  if (!electronSupported && !launcherReachable.value) primeLocalAutomationLauncherBoot()
  launching.value = true
  beginStartupProgress('launcher')
  try {
    setStartupStage('launch')
    const r = await launchAutomationConsole(entry.appId); if (!r.success) throw new Error(r.error || '启动失败')
    if (activeApp.value) activeApp.value = { ...activeApp.value, running: true }
    const executorReady = await waitForExecutorHealthReady(90000)
    if (!executorReady) throw new Error('执行器已启动，但健康检查暂时未连上。请点刷新，或稍后重试。')
    await refreshCredentialProfile()
    if (!sending.value) finishStartupProgress()
    if (!silent) { messageTone.value = 'success'; message.value = r.alreadyRunning ? text('执行器已在运行。') : text('执行器已启动。') }
  } catch (e) {
    const m = readErrorMessage(e, text('启动失败')); await recordWebAutomationEvent('launch-exception', { appId: entry.appId, entryId: entry.id, error: m })
    if (!silent) { messageTone.value = 'error'; message.value = m }
  } finally { launching.value = false }
}

async function stopActiveApp(): Promise<void> {
  if (!entry) return
  try {
    await batchResume.markInterrupted(text('用户已停止本机执行器，当前批次已中断，可单独重试上一批失败项。')).catch(() => {})
    const r = await stopAutomationConsole(entry.appId); if (!r.success) throw new Error(r.error || '停止失败')
    executorHealth.value = null; clearRestoredActiveRunState(); if (activeApp.value) activeApp.value = { ...activeApp.value, running: false }
    await refreshExecutorState(true).catch(() => {}); messageTone.value = 'info'; message.value = text('执行器已停止。')
  } catch (e) { messageTone.value = 'error'; message.value = readErrorMessage(e, text('停止失败')) }
}

function handleBatchNotice(notice: { tone: 'success' | 'error'; message: string }): void {
  messageTone.value = notice.tone
  message.value = notice.message
}

function handleFileSelect(e: Event): void { const f = getExcelFile((e.target as HTMLInputElement).files); if (f) setSelectedFile(f) }
function handleDragEnter(e: DragEvent): void { if (!hasDraggedFiles(e) || isInternalDragMove(e)) return; dragDepth.value += 1; isDragging.value = true }
function handleDragOver(e: DragEvent): void { if (!hasDraggedFiles(e)) return; if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'; isDragging.value = true }
function handleDragLeave(e: DragEvent): void { if (isInternalDragMove(e)) return; dragDepth.value = Math.max(0, dragDepth.value - 1); if (dragDepth.value === 0) isDragging.value = false }
function handleDrop(e: DragEvent): void { resetDragging(); const f = getExcelFile(e.dataTransfer?.files); if (f) setSelectedFile(f) }
function openFilePicker(): void { fileInput.value?.click() }
function clearFile(): void { selectedFile.value = null; resetDragging(); if (fileInput.value) fileInput.value.value = '' }
function setSelectedFile(file: File): void { if (!isExcelFile(file)) { messageTone.value = 'warning'; message.value = text('请上传 .xls / .xlsx / .xlsm 文件。'); return }; selectedFile.value = file; message.value = '' }
function getExcelFile(files: FileList | null | undefined): File | null { const list = files ? Array.from(files) : []; const f = list.find(isExcelFile) || null; if (!f && list.length > 0) { messageTone.value = 'warning'; message.value = text('请上传 .xls / .xlsx / .xlsm 文件。') }; return f }
function isExcelFile(file: File): boolean { return /\.(xls|xlsx|xlsm)$/i.test(file.name) }
function hasDraggedFiles(e: DragEvent): boolean { return Array.from(e.dataTransfer?.types || []).includes('Files') }
function isInternalDragMove(e: DragEvent): boolean { const current = e.currentTarget; const related = e.relatedTarget; return current instanceof Node && related instanceof Node && current.contains(related) }
function resetDragging(): void { dragDepth.value = 0; isDragging.value = false }
function formatSize(b: number): string { if (b < 1024) return `${b} B`; if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`; return `${(b / (1024 * 1024)).toFixed(1)} MB` }

async function resolveRunCredentialsPayload(): Promise<Record<string, string>> {
  if (!entry) return {}
  if (shippingPassword.value.trim() && shippingUsername.value.trim()) {
    return { username: shippingUsername.value.trim(), password: shippingPassword.value }
  }
  const resolved = await credentialProfileRef.value?.resolveCredentials()
  if (!resolved) throw new Error('请先填写并保存 Infor Nexus 登录账号密码。')
  selectedCredentialKey.value = resolved.accountKey
  shippingUsername.value = resolved.username
  shippingPassword.value = resolved.password
  return { username: resolved.username, password: resolved.password }
}

function readErrorMessage(e: unknown, fb: string): string { return e instanceof Error && e.message ? e.message : fb }
async function createBackendRunRecord(_file: File | null, backendBaseUrl = ''): Promise<AutomationRunRecord | null> {
  if (!entry) return null
  try {
    return await createAutomationRunRecord(entry.id, null, entry.title, { backendBaseUrl })
  } catch (error) {
    console.warn('[xinlongtai-shipping] backend run record create failed', error)
    return null
  }
}
function createRunRecordReference(batch: PackingListBatchRecord): AutomationRunRecord | null {
  if (!batch.runId) return null
  return { runId: batch.runId, automationId: entry?.id || XINLONGTAI_SHIPPING_ENTRY_ID, moduleId: entry?.id || XINLONGTAI_SHIPPING_ENTRY_ID, runName: batch.sourceFileName || batch.batchName || entry?.title || XINLONGTAI_SHIPPING_ENTRY_ID, status: batch.status || 'running', message: batch.message || '' }
}
async function finishBackendRunRecord(
  r: AutomationRunRecord | null,
  ok: boolean,
  msg: string,
  p: ExecutorResponsePayload | null,
  backendBaseUrl = '',
  additionalFiles: AutomationRunFileInput[] = [],
  cachedExecutorFiles: AutomationRunFileInput[] = [],
): Promise<void> {
  if (!r?.runId) return
  try {
    const completed = Number(p?.checkpoint?.completedCount ?? p?.completedPoCount ?? 0)
    const status = ok ? 'success' : completed > 0 ? 'partial' : 'failed'
    const hasFinalResultWorkbook = additionalFiles.some((file) => file.fileRole === 'result_excel')
    const executorFiles = mergeAutomationRunFileContents(collectResultFiles(p).filter((file) => (
      !hasFinalResultWorkbook || file.fileRole !== 'result_excel'
    )), cachedExecutorFiles)
    const resultFiles = await attachAutomationRunFileContents([
      ...executorFiles,
      ...additionalFiles,
    ])
    await finishAutomationRunRecord(
      r.runId,
      status,
      msg || (status === 'partial' ? '部分完成，可单独重试上一批失败项。' : ok ? 'completed' : 'failed'),
      p,
      resultFiles,
      { backendBaseUrl },
    )
  } catch (error) {
    console.warn('[xinlongtai-shipping] backend run record finish failed', error)
  }
}
function collectResultFiles(p: ExecutorResponsePayload | null): AutomationRunFileInput[] {
  const u = getExecutorArtifactDownloadUrls(p); if (!u) return []
  return [
    bfi(u.resultExcelUrl, 'result_excel', 'shipping-last-result.xlsx'),
    bfi(u.resultJsonUrl, 'result_json', 'shipping-last-result.json'),
    ...collectPreviewPdfArchiveFiles(p),
  ].filter((x): x is AutomationRunFileInput => Boolean(x))
}
function bfi(rp: unknown, fr: string, fn: string): AutomationRunFileInput | null { const u = buildShippingArtifactUrl(rp); if (!u) return null; return { url: u, fileRole: fr, fileName: fn } }

function collectPreviewPdfArchiveFiles(p: ExecutorResponsePayload | null): AutomationRunFileInput[] {
  const files: AutomationRunFileInput[] = []
  const seen = new Set<string>()
  const add = (rawUrl: unknown, rawFileName: unknown, index: number): void => {
    const url = buildShippingArtifactUrl(rawUrl)
    if (!url || seen.has(url)) return
    seen.add(url)
    const fileName = String(rawFileName || '').trim() || `xinlongtai-preview-${index + 1}.pdf`
    files.push({ url, fileRole: 'preview_pdf', fileName, contentType: 'application/pdf' })
  }

  const payload = isJsonRecord(p) ? p : null
  const artifactFiles: unknown[] = Array.isArray(payload?.previewPdfArtifactFiles)
    ? payload.previewPdfArtifactFiles
    : []
  artifactFiles.forEach((item: unknown, index: number) => {
    const row = isJsonRecord(item) ? item : null
    if (!row) return
    add(row.url || row.artifactUrl || row.archiveUrl, row.originalFileName || row.fileName, index)
  })

  const createShipmentResults = Array.isArray(p?.createShipmentResults) ? p.createShipmentResults : []
  createShipmentResults.forEach((item: unknown, index: number) => {
    const row = isJsonRecord(item) ? item : null
    const result = isJsonRecord(row?.previewPdfDownloadResult) ? row.previewPdfDownloadResult : null
    if (!result?.ok) return
    add(result.artifactUrl || result.archiveUrl || result.downloadUrl, result.fileName || result.artifactFileName, files.length + index)
  })

  return files
}

async function runAutomaticPdfReconciliation(
  payload: ExecutorResponsePayload,
  input: {
    fileName: string
    fileBase64: string
    batchId: string
    attemptId: string
    backendBaseUrl: string
  },
): Promise<{
  outcome: ShippingPdfReconciliationOutcome
  artifact: AutomationRunFileInput | null
  archiveFiles: AutomationRunFileInput[]
}> {
  const panel = pdfReconciliationRef.value
  if (!panel) throw new Error('PDF 结果核对面板尚未就绪。')
  const declaredPdfCount = Number(payload.previewPdfDownloadedCount || 0)
  panel.beginAutomaticPreparation({
    excelName: input.fileName,
    pdfCount: declaredPdfCount,
  })
  try {
    const previewArtifacts = collectPreviewPdfArchiveFiles(payload)
    if (previewArtifacts.length === 0) throw new Error('自动化执行完成，但没有生成可核对的 Preview PDF。')
    if (declaredPdfCount > 0 && previewArtifacts.length !== declaredPdfCount) {
      throw new Error(`Preview PDF 产物清单不完整：执行器报告 ${declaredPdfCount} 份，实际可读取 ${previewArtifacts.length} 份。`)
    }
    const archiveFiles = await attachAutomationRunFileContents(previewArtifacts, {
      attempts: 4,
      retryDelayMs: 200,
      maxConcurrency: 2,
      requireAll: true,
    })
    const pdfFiles = archiveFiles.map(file => createUploadFileFromBase64(
      file.contentBase64!,
      file.fileName,
      file.contentType || 'application/pdf',
    ))
    const resultExcelUrl = getExecutorArtifactDownloadUrls(payload)?.resultExcelUrl
    const resultExcelArtifact = bfi(resultExcelUrl, 'result_excel', 'xinlongtai-shipping-自动化结果.xlsx')
    const [executorResultWorkbook] = resultExcelArtifact
      ? await downloadAutomationRunFiles([resultExcelArtifact])
      : []
    const excelFile = executorResultWorkbook || createUploadFileFromBase64(
      input.fileBase64,
      input.fileName,
      /\.xls$/i.test(input.fileName)
        ? 'application/vnd.ms-excel'
        : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    )
    const outcome = await panel.runAutomatic({
      excelFile,
      pdfFiles,
      expectedPdfCount: declaredPdfCount || previewArtifacts.length,
      sourceBatchId: input.batchId,
      sourceAttemptId: input.attemptId,
      backendBaseUrl: input.backendBaseUrl,
    })
    return {
      outcome,
      archiveFiles,
      artifact: outcome.downloadUrl
        ? {
            url: outcome.downloadUrl,
            fileRole: 'result_excel',
            fileName: outcome.output_file || 'YUEN-TAI-XO-最终结果.xlsx',
            contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          }
        : null,
    }
  } catch (error) {
    panel.failAutomaticPreparation(readErrorMessage(error, 'PDF 结果核对失败，请稍后重试。'))
    throw error
  }
}

function collectPreviewPdfSavedPaths(p: ExecutorResponsePayload | null): string[] {
  const payload = p
  const values: string[] = []
  const direct = Array.isArray(payload?.previewPdfSavedPaths) ? payload?.previewPdfSavedPaths : []
  for (const item of direct) {
    const value = String(item || '').trim()
    if (value) values.push(value)
  }
  const createShipmentResults = Array.isArray(payload?.createShipmentResults) ? payload?.createShipmentResults : []
  for (const item of createShipmentResults) {
    const row = isJsonRecord(item) ? item : null
    const previewResult = isJsonRecord(row?.previewPdfDownloadResult) ? row.previewPdfDownloadResult : null
    const value = String(previewResult?.filePath || row?.previewPdfFilePath || '').trim()
    if (value) values.push(value)
  }
  return Array.from(new Set(values))
}

function collectPreviewPdfResults(p: ExecutorResponsePayload | null): PreviewPdfResultItem[] {
  const payload = p
  const createShipmentResults = Array.isArray(payload?.createShipmentResults) ? payload.createShipmentResults : []
  const rows: PreviewPdfResultItem[] = []
  createShipmentResults.forEach((item: unknown, index: number) => {
    const row = isJsonRecord(item) ? item : null
    if (!row) return
    const result = isJsonRecord(row.previewPdfDownloadResult) ? row.previewPdfDownloadResult : null
    const changeEquipmentId = String(row.changeEquipmentId || '').trim()
    const poNos = Array.isArray(row.poNos)
      ? row.poNos.map((value: unknown) => String(value || '').trim()).filter(Boolean)
      : []
    const labelParts = [
      changeEquipmentId ? `设备 ${changeEquipmentId}` : '',
      poNos.length ? `PO ${poNos.join(', ')}` : '',
    ].filter(Boolean)
    const label = labelParts.join(' / ') || `Create Shipment ${index + 1}`
    const key = `${changeEquipmentId || 'equipment'}-${poNos.join('-') || index}`

    if (result?.ok) {
      rows.push({
        key,
        status: 'success',
        label,
        statusText: '下载成功',
        message: '',
        fileName: String(result.fileName || ''),
        filePath: String(result.filePath || ''),
        pdfUrl: String(result.pdfUrl || ''),
        size: Number(result.size || 0),
      })
      return
    }

    if (result && (result.enabled === false || result.reason === 'disabled')) {
      rows.push({
        key,
        status: 'skipped',
        label,
        statusText: '未执行',
        message: 'Preview PDF 下载未启用。',
        fileName: '',
        filePath: '',
        pdfUrl: '',
        size: 0,
      })
      return
    }

    if (result) {
      const reason = String(result.error || result.message || result.reason || 'Preview PDF 下载失败，未返回具体原因。')
      rows.push({
        key,
        status: 'failed',
        label,
        statusText: '下载失败',
        message: reason,
        fileName: String(result.fileName || ''),
        filePath: String(result.filePath || ''),
        pdfUrl: String(result.pdfUrl || ''),
        size: Number(result.size || 0),
      })
      return
    }

    if (row.ok === false) {
      rows.push({
        key,
        status: 'skipped',
        label,
        statusText: '未执行',
        message: String(row.error || row.failureReason || 'Create Shipment 未完成，所以没有执行 Preview PDF 下载。'),
        fileName: '',
        filePath: '',
        pdfUrl: '',
        size: 0,
      })
      return
    }

    rows.push({
      key,
      status: 'failed',
      label,
      statusText: '下载失败',
      message: '执行器未返回 Preview PDF 下载结果。',
      fileName: '',
      filePath: '',
      pdfUrl: '',
      size: 0,
    })
  })

  if (rows.length === 0) {
    const directPaths = Array.isArray(payload?.previewPdfSavedPaths) ? payload.previewPdfSavedPaths : []
    directPaths.forEach((filePath: unknown, index: number) => {
      const value = String(filePath || '').trim()
      if (!value) return
      rows.push({
        key: `direct-${index}-${value}`,
        status: 'success',
        label: `Preview PDF ${index + 1}`,
        statusText: '下载成功',
        message: '',
        fileName: value.split(/[\\/]/).pop() || '',
        filePath: value,
        pdfUrl: '',
        size: 0,
      })
    })
  }

  return rows
}

function summarizePreviewPdfResults(items: PreviewPdfResultItem[]): PreviewPdfResultSummary {
  return {
    total: items.length,
    success: items.filter((item) => item.status === 'success').length,
    failed: items.filter((item) => item.status === 'failed').length,
    skipped: items.filter((item) => item.status === 'skipped').length,
  }
}

function buildPreviewPdfResultMessage(payload: ExecutorResponsePayload | null, items: PreviewPdfResultItem[]): string {
  const raw = payload as JsonRecord | null
  if (items.length > 0) return ''
  if (raw?.previewPdfDownloadEnabled === false) return '本次未启用 Preview PDF 下载。'
  if (raw?.previewPdfDownloadEnabled === true) return '本次没有返回 Preview PDF 下载结果，可能未进入 Preview 页面或执行器版本未同步。'
  return ''
}

function formatPreviewPdfRunStatus(summary: PreviewPdfResultSummary): string {
  if (summary.total <= 0) return ''
  return `；Preview PDF 成功 ${summary.success} 个，失败 ${summary.failed} 个，未执行 ${summary.skipped} 个。`
}

function previewPdfResultIconName(status: PreviewPdfResultStatus): string {
  if (status === 'success') return 'check-circle'
  if (status === 'failed') return 'alert-circle'
  return 'info'
}

function showRunRequirementDialog(rawMessage: string): false {
  const localized = text(rawMessage)
  messageTone.value = 'warning'
  message.value = localized
  statusLabel.value = '待命'
  statusText.value = localized
  lastResult.value = { ok: false, message: localized }
  void showAppAlert(localized, { tone: 'warning' })
  return false
}

function validateShippingInputs(requireFile = true): boolean {
  if (!entry) return showRunRequirementDialog('当前入口不存在，请返回 Eric - Infornexus 页面重新进入。')
  if (requireFile && !selectedFile.value) return showRunRequirementDialog('请先上传 Excel 文件，文件需包含 PO No 列。')
  if (!previewPdfSaveDirectory.value.trim()) return showRunRequirementDialog('请先选择或填写 Preview PDF 保存目录。')
  const username = shippingUsername.value.trim()
  const password = shippingPassword.value.trim()
  if (password && !username) return showRunRequirementDialog('请先填写 User ID。')
  if (!password && !hasStoredCredentials.value) return showRunRequirementDialog('请先填写并保存 Infor Nexus 登录账号密码。')
  return true
}

async function runShipping(): Promise<void> {
  await executeShippingBatch('new', null)
}

async function continueShippingBatch(batch: PackingListBatchRecord): Promise<void> {
  await executeShippingBatch('continue', batch)
}

async function retryFailedShippingBatch(batch: PackingListBatchRecord): Promise<void> {
  await executeShippingBatch('retry-failed', batch)
}

async function executeShippingBatch(
  resumeMode: AutomationCheckpointResumeMode,
  batchToResume: PackingListBatchRecord | null,
): Promise<void> {
  if (sending.value) return
  const isResumeRun = resumeMode === 'continue' || resumeMode === 'retry-failed'
  if (!validateShippingInputs(!isResumeRun)) return
  if (!(await ensureReady())) { setNotReady(); void showAppAlert(statusText.value, { tone: 'warning' }); return }
  const currentEntry = entry
  if (!currentEntry) { showRunRequirementDialog('当前入口不存在，请返回 Eric - Infornexus 页面重新进入。'); return }
  persistPreviewPdfDirectory()
  const file = selectedFile.value; sending.value = true; beginStartupProgress('business'); startActiveRunStatePolling(); statusLabel.value = '执行中'; statusText.value = isResumeRun ? '正在读取上一批断点并执行失败项...' : '正在上传 Excel 并执行...'; lastResult.value = null; shippingArtifactLinks.value = null; previewPdfSavedPaths.value = []; previewPdfResults.value = []; previewPdfResultMessage.value = ''; lastRawResponse.value = ''; message.value = ''
  let rr: AutomationRunRecord | null = null
  let storageBackendBaseUrl = ''
  try {
    if (!isResumeRun && file) {
      statusLabel.value = '校验中'
      statusText.value = '正在执行 Excel 完整性前置校验，校验通过后才会创建任务。'
      try {
        const preflightFileBase64 = await fileToBase64(file)
        const preflight = await preflightAutomationWorkbook({
          automationId: currentEntry.id,
          executorUrl: shippingExecutorRunUrl.value,
          fileBase64: preflightFileBase64,
          fileName: file.name,
          token: currentEntry.localExecutorToken,
        })
        statusLabel.value = '校验通过'
        statusText.value = preflight.message || 'Excel 前置校验通过，正在创建自动化任务。'
      } catch (error) {
        const preflightMessage = readErrorMessage(error, 'Excel 前置校验未通过。')
        statusLabel.value = '校验未通过'
        statusText.value = preflightMessage
        lastResult.value = { ok: false, message: preflightMessage }
        messageTone.value = 'warning'
        message.value = preflightMessage
        void showAppAlert(preflightMessage, { tone: 'warning', title: 'Excel 前置校验未通过' })
        return
      }
    }
    storageBackendBaseUrl = await batchResume.resolveStorageBackendBaseUrl()
    rr = isResumeRun && batchToResume?.runId
      ? createRunRecordReference(batchToResume)
      : await createBackendRunRecord(file, storageBackendBaseUrl)
    const batchContext = await batchResume.prepareExecution({ backendBaseUrl: storageBackendBaseUrl, batchToResume, file, mode: resumeMode, runId: rr?.runId || '' })
    const cp = await resolveRunCredentialsPayload()
    const requestBody = await attachAutomationBrowserContext({ fileName: batchContext.fileName, fileBase64: batchContext.fileBase64, token: currentEntry.localExecutorToken, headless: !showBrowserView.value, ...cp, automationId: currentEntry.id, backendBaseUrl: batchContext.backendBaseUrl, backendRunId: rr?.runId || '', batchId: batchContext.batch.batchId, attemptId: batchContext.attempt.attemptId, resumeMode, checkpoint: { enabled: true, backendBaseUrl: batchContext.backendBaseUrl, checkpointPath: batchContext.attempt.checkpointPath || '', checkpointToken: batchContext.attempt.checkpointToken || '', batchId: batchContext.batch.batchId, attemptId: batchContext.attempt.attemptId, runId: rr?.runId || '', mode: resumeMode, snapshot: batchContext.batch.checkpoint || null }, shipmentScanAction: 'remove-change-equipment-id', fillOriginDeclaration: autoFillOriginDeclaration.value, downloadPreviewPdf: true, previewPdfDownloadDirectory: previewPdfSaveDirectory.value.trim() }, { appId: currentEntry.appId, automationId: currentEntry.id, compatibility: { requiresLocalBrowserExtension: true }, runId: rr?.runId || '', title: currentEntry.title })
    const res = await fetch(shippingExecutorRunUrl.value, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Executor-Token': currentEntry.localExecutorToken }, body: JSON.stringify(requestBody) })
const raw = await res.text(); lastRawResponse.value = raw; const j = safeParseExecutorJson(raw); const executorMessage = readExecutorResponseText(j); previewPdfSavedPaths.value = collectPreviewPdfSavedPaths(j); previewPdfResults.value = collectPreviewPdfResults(j); previewPdfResultMessage.value = buildPreviewPdfResultMessage(j, previewPdfResults.value)
    let reconciliationOutcome: ShippingPdfReconciliationOutcome | null = null
    let reconciliationFailed = false
    let reconciliationFailureMessage = ''
    const additionalResultFiles: AutomationRunFileInput[] = []
    const cachedExecutorFiles: AutomationRunFileInput[] = []
    const previewPdfArtifactCount = j ? collectPreviewPdfArchiveFiles(j).length : 0
    const shouldRunPdfReconciliation = shouldRunAutomaticShippingPdfReconciliation({
      shipmentScanOpened: Boolean(j?.shipmentScanOpened),
      previewPdfArtifactCount,
    })
    if (j && shouldRunPdfReconciliation) {
      statusLabel.value = '核对中'
      statusText.value = '自动化执行完成，正在核对结果，请稍后。'
      messageTone.value = 'info'
      message.value = text('自动化执行完成，正在核对结果，请稍后。')
      try {
        const reconciliation = await runAutomaticPdfReconciliation(j, {
          fileName: batchContext.fileName,
          fileBase64: batchContext.fileBase64,
          batchId: batchContext.batch.batchId,
          attemptId: batchContext.attempt.attemptId,
          backendBaseUrl: batchContext.backendBaseUrl,
        })
        reconciliationOutcome = reconciliation.outcome
        if (reconciliationOutcome.downloadUrl) {
          const resultJsonUrl = buildShippingArtifactUrl(getExecutorArtifactDownloadUrls(j)?.resultJsonUrl)
          shippingArtifactLinks.value = {
            resultExcelUrl: reconciliationOutcome.downloadUrl,
            resultExcelFileName: reconciliationOutcome.output_file || 'YUEN-TAI-XO-最终结果.xlsx',
            ...(resultJsonUrl ? { resultJsonUrl } : {}),
          }
        }
        if (reconciliation.artifact) additionalResultFiles.push(reconciliation.artifact)
        cachedExecutorFiles.push(...reconciliation.archiveFiles)
      } catch (error) {
        reconciliationFailed = true
        reconciliationFailureMessage = readErrorMessage(error, 'PDF 结果核对材料不完整，请稍后重试。')
      }
    }
    const fullChainCompleted = res.ok
      && Boolean(j?.ok)
      && Boolean(j?.shipmentScanOpened)
      && !reconciliationFailed
      && Boolean(reconciliationOutcome)
    await finishBackendRunRecord(
      rr,
      fullChainCompleted,
      reconciliationFailed ? reconciliationFailureMessage : executorMessage,
      j,
      storageBackendBaseUrl,
      additionalResultFiles,
      cachedExecutorFiles,
    )
    if (!res.ok) {
      await batchResume.markInterrupted(text('本机执行器未完成本批任务，可从上一批断点继续。'), storageBackendBaseUrl).catch(() => {})
      const m = buildExecutorResponseMessage(res, raw, j); if (shouldShowAutomationErrorDialog(executorMessage || m)) showAutomationErrorDialog(m); statusLabel.value = '失败'; statusText.value = m; lastResult.value = { ok: false, message: m }; messageTone.value = 'error'; message.value = m; return
    }
    if (!j) throw new Error('无法解析响应。')
    if (j?.ok && j?.shipmentScanOpened) {
      const pdfSummary = previewPdfResultSummary.value
      const pdfText = formatPreviewPdfRunStatus(pdfSummary)
      statusText.value = `已完成 ${j.completedPoCount ?? 0}/${j.totalPoCount ?? '?'} 个 PO。${pdfText}`
      if (pdfSummary.failed > 0) {
        statusLabel.value = '未完成'
        lastResult.value = { ok: false, message: statusText.value }
        messageTone.value = 'warning'
        message.value = text('Shipping 已完成，但 Preview PDF 下载有失败。')
        void showAppAlert(message.value, { tone: 'warning', title: '执行完成', confirmText: '确定' })
        return
      }
      if (reconciliationFailed) {
        statusLabel.value = '未完成'
        lastResult.value = { ok: false, message: reconciliationFailureMessage || undefined }
        messageTone.value = 'warning'
        message.value = reconciliationFailureMessage || text('Shipping 已执行完成，但 PDF 结果核对未完成，请使用下方手工入口重试。')
        void showAppAlert(message.value, { tone: 'warning', title: '执行未完整完成', confirmText: '确定' })
        return
      }
      if (reconciliationOutcome && reconciliationOutcome.summary.failed_count > 0) {
        statusLabel.value = '成功'
        lastResult.value = { ok: true, message: executorMessage || undefined }
        messageTone.value = 'warning'
        message.value = text(buildShippingPdfReconciliationCompletionMessage(reconciliationOutcome))
        void showAppAlert(message.value, { tone: 'warning', title: '执行完成', confirmText: '查看结果' })
        return
      }
      if (reconciliationOutcome) {
        statusLabel.value = '成功'
        lastResult.value = { ok: true, message: executorMessage || undefined }
        messageTone.value = 'success'
        message.value = text(buildShippingPdfReconciliationCompletionMessage(reconciliationOutcome))
        void showAppAlert(message.value, { tone: 'success', title: '执行完成', confirmText: '确定' })
        return
      }
    }
    statusLabel.value = '未完成'; statusText.value = executorMessage || '未确认完成。'; lastResult.value = { ok: false, message: executorMessage || undefined }; messageTone.value = 'warning'; message.value = text('已触发，结果未确认。')
  } catch (e) {
    const m = formatAutomationExecutorMessage(readErrorMessage(e, '网络错误'), '自动化执行异常。'); statusLabel.value = '异常'; statusText.value = m; lastResult.value = { ok: false, message: m }; messageTone.value = 'error'; message.value = m
    await batchResume.markInterrupted(text('本机执行器连接已中断，可单独重试上一批失败项。'), storageBackendBaseUrl).catch(() => {})
    await finishBackendRunRecord(rr, false, m, { ok: false, message: m }, storageBackendBaseUrl).catch(() => {})
  }
  finally {
    sending.value = false
    batchResume.clearActiveAttempt()
    await batchResume.refreshCurrentBatch(storageBackendBaseUrl).catch(() => {})
    await batchResume.refreshBatchHistory(storageBackendBaseUrl).catch(() => {})
    await refreshExecutorState(true).catch(() => {})
  }
}

function setNotReady(): void { statusLabel.value = '未就绪'; statusText.value = '本机执行器尚未就绪。'; lastResult.value = { ok: false, message: 'Executor is not ready.' }; messageTone.value = 'warning'; message.value = text('本机执行器未就绪。') }
function isExecutorStarting(health: LocalExecutorHealth | null | undefined): boolean { return Boolean(health?.starting) }
async function ensureReady(): Promise<boolean> {
  if (!entry) return false
  if (executorHealth.value?.ok) return true
  if (activeApp.value?.available && !isLocalExecutorBusy(executorHealth.value)) await startActiveApp(true)
  else if (!executorHealth.value?.ok) await startActiveApp(true)
  if (executorHealth.value?.ok) return true
  if (isExecutorStarting(executorHealth.value) && await waitForExecutorHealthReady(90000)) return true
  await refreshExecutorState(true).catch(() => {})
  if (executorHealth.value?.ok) return true
  if (isExecutorStarting(executorHealth.value) && await waitForExecutorHealthReady(90000)) return true
  return Boolean(executorHealth.value?.ok)
}
async function fileToBase64(f: File): Promise<string> { const b = await f.arrayBuffer(); return arrayBufferToBase64(b) }
function arrayBufferToBase64(b: ArrayBuffer): string { const bytes = new Uint8Array(b); const cs = 0x8000; let bin = ''; for (let i = 0; i < bytes.length; i += cs) { const chunk = bytes.subarray(i, i + cs); bin += String.fromCharCode(...chunk) }; return window.btoa(bin) }
function buildExecutorResponseMessage(res: Response, raw: string, payload: ExecutorResponsePayload | null, fallback = '自动化执行失败。'): string { const rawMessage = readExecutorResponseText(payload); if (res.status === 404 && /not\s*found/i.test(rawMessage || raw || '')) return '本机执行器缺少当前自动化接口，系统已同步最新自动化逻辑但接口仍不可用。请确认服务器 automation-modules 模块包已发布，或重启本机自动化执行器后再试。'; if (rawMessage) return formatAutomationExecutorMessage(rawMessage, fallback); if (!payload) return formatAutomationExecutorMessage('JSON.parse: unexpected character at line 1 column 1 of the JSON data', fallback); return formatAutomationExecutorMessage(`HTTP ${res.status}`, fallback) }
function buildShippingArtifactUrl(rp: unknown): string { const np = String(rp || '').trim(); if (!np) return ''; if (/^https?:\/\//i.test(np)) return np; const bu = String(entry?.executorBaseUrl || '').replace(/\/+$/, ''); return bu ? `${bu}${np.startsWith('/') ? np : `/${np}`}` : '' }
function downloadShippingArtifact(u: string | undefined, fn: string): void { if (!u) return; const a = document.createElement('a'); a.href = u; a.download = fn; a.rel = 'noopener'; document.body.append(a); a.click(); a.remove() }
function createFallback(e: WebAutomationEntry): AutomationAppInfo { return { id: e.appId, name: e.title, description: e.description, provider: 'Playwright', category: '网页自动化', version: '', available: true, running: false, port: Number(new URL(e.executorBaseUrl).port || 0), url: e.executorBaseUrl } }
function goBack(): void { if (window.history.length > 1) router.back(); else void router.push('/') }
</script>

<style scoped lang="scss">
/* ================================================================
   Shipping Automation — v4 Right-Dock Layout
   Left: Main workflow card (credentials + file + execute + artifacts) + Health log
   Right: 260px dock (executor controls + steps + raw response)
   Sky blue + Emerald. No purple. Framework icons only.
   ================================================================ */

.sa {
  --a: #0ea5e9; --a2: #e0f2fe; --ag: #0284c7;
  --em: #059669; --em2: #d1fae5;
  --red: #dc2626; --br: #e2e8f0; --mu: #7c8db5; --ink: #1e293b;
  --r: 14px; --sh: 0 2px 12px rgba(0,0,0,.04);
  display: flex; flex-direction: column; gap: 14px;
  min-height: 100%; height: auto; padding: 0 20px 32px;
  overflow: visible;
  scroll-padding-bottom: 32px;
  font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', sans-serif;
  color: var(--ink);
}

/* ═══ HERO HEADER ═══ */
.sa-hd {
  display: flex; align-items: center; justify-content: space-between; gap: 14px;
  padding: 14px 0 0; flex-shrink: 0;
  animation: sa-rise .45s cubic-bezier(.22,1,.36,1) both;
  &__left { display: flex; align-items: center; gap: 12px; }
  &__icon {
    width: 40px; height: 40px; border-radius: 13px; flex-shrink: 0;
    background: linear-gradient(135deg, #0ea5e9, #0284c7);
    display: flex; align-items: center; justify-content: center;
    color: #fff; box-shadow: 0 5px 16px rgba(14,165,233,.25);
    :deep(.app-icon) { font-size: 18px; }
  }
  &__text {
    h1 { margin: 0; font-size: 15px; font-weight: 800; letter-spacing: -.02em; }
    p { margin: 2px 0 0; font-size: 11px; color: var(--mu); }
  }
  &__right { display: flex; align-items: center; gap: 8px; }
}
.sa-back-btn {
  display: flex; align-items: center; justify-content: center;
  width: 34px; height: 34px; border-radius: 11px;
  border: 1px solid var(--br); background: #fff; color: #64748b;
  cursor: pointer; transition: all .2s cubic-bezier(.22,1,.36,1);
  box-shadow: 0 1px 3px rgba(0,0,0,.04); flex-shrink: 0;
  :deep(.app-icon) { font-size: 14px; }
  &:hover { background: #f8fafc; color: var(--ink); transform: translateX(-2px); }
}

/* ─── Status Pill ─── */
.sa-pill {
  display: flex; align-items: center; gap: 7px;
  padding: 7px 14px; border-radius: 12px;
  font-size: 11px; font-weight: 700; transition: all .3s ease;
  &--on  { background: #ecfdf5; color: #047857; border: 1.5px solid #6ee7b7; box-shadow: 0 2px 8px rgba(5,150,105,.08); }
  &--off { background: #fef2f2; color: #b91c1c; border: 1.5px solid #fecaca; }
  &__dot { width: 7px; height: 7px; border-radius: 50%; background: #cbd5e1; flex-shrink: 0;
    &--on { background: #10b981; box-shadow: 0 0 0 0 rgba(16,185,129,.35); animation: sa-pulse 2.5s ease infinite; }
  }
}
.sa-tag {
  display: inline-flex; align-items: center; gap: 5px;
  padding: 6px 11px; border-radius: 9px;
  background: #f8fafc; border: 1px solid var(--br);
  font-size: 10px; font-weight: 600; color: #94a3b8;
  :deep(.app-icon) { font-size: 10px; color: #f59e0b; }
}

/* ═══ ALERT ═══ */
.sa-alert {
  display: flex; align-items: center; gap: 8px; padding: 10px 16px;
  border-radius: 12px; font-size: 12px; border: 1px solid; font-weight: 500;
  :deep(.app-icon) { font-size: 15px; flex-shrink: 0; }
  &--info    { background: #eff6ff; color: #1d4ed8; border-color: #bfdbfe; }
  &--success { background: #f0fdf4; color: #15803d; border-color: #bbf7d0; }
  &--warning { background: #fffbeb; color: #b45309; border-color: #fde68a; }
  &--error   { background: #fef2f2; color: #b91c1c; border-color: #fecaca; }
  &__close { display: flex; align-items: center; justify-content: center; width: 24px; height: 24px; margin-left: auto; border: none; border-radius: 6px; background: rgba(0,0,0,.05); color: var(--mu); cursor: pointer; transition: all .15s;
    :deep(.app-icon) { font-size: 12px; }
    &:hover { background: rgba(0,0,0,.1); }
  }
}
.sa-alert-anim-enter-active { transition: all .25s cubic-bezier(.22,1,.36,1); }
.sa-alert-anim-leave-active { transition: all .15s ease; }
.sa-alert-anim-enter-from, .sa-alert-anim-leave-to { opacity: 0; transform: translateY(-6px); }

/* ═══ HELPER BANNER ═══ */
.sa-helper {
  display: grid; grid-template-columns: auto 1fr auto; align-items: center; gap: 12px;
  padding: 14px 18px; border-radius: var(--r);
  background: linear-gradient(135deg, #fffbeb, #fef3c7);
  border: 1px solid #fde68a; flex-shrink: 0;
  animation: sa-slideR .4s cubic-bezier(.22,1,.36,1) .08s both;
  &--desktop {
    background: linear-gradient(135deg, #fef2f2, #fee2e2);
    border-color: #fecaca;
    .sa-helper__icon {
      background: #fee2e2;
      :deep(.app-icon) { color: #dc2626; }
    }
    .sa-helper__body p { color: #991b1b; }
  }
  &__icon {
    width: 36px; height: 36px; border-radius: 10px;
    background: #fef3c7; display: flex; align-items: center; justify-content: center; flex-shrink: 0;
    :deep(.app-icon) { font-size: 18px; color: #d97706; }
  }
  &__body {
    strong { display: block; font-size: 12px; font-weight: 700; }
    p { margin: 2px 0 0; font-size: 11px; color: #92400e; }
  }
  &__btns { display: flex; gap: 6px; flex-shrink: 0; }
}

/* ═══ BODY: LEFT + RIGHT DOCK ═══ */
.sa-body {
  display: grid; grid-template-columns: 1fr 260px; gap: 14px;
  flex: 1 0 auto; min-height: auto;
}
.sa-left { display: flex; flex-direction: column; gap: 12px; min-height: 0; min-width: 0; }

/* ═══ MAIN CARD ═══ */
.sa-card {
  background: #fff; border: 1px solid var(--br); border-radius: var(--r);
  box-shadow: var(--sh); overflow: hidden;
  animation: sa-rise .5s cubic-bezier(.22,1,.36,1) both;
  &--primary { border-top: 4px solid var(--a); }
  &__hd {
    display: flex; align-items: center; gap: 10px;
    padding: 16px 20px; border-bottom: 1px solid #f1f5f9;
  }
  &__hd-right {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-left: auto;
  }
  .sa-hd-toggle {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    min-height: 42px;
    padding: 7px 10px 7px 12px;
    border: 1px solid #bae6fd;
    border-radius: 14px;
    background:
      linear-gradient(135deg, rgba(240, 249, 255, .98), rgba(255, 255, 255, .96));
    box-shadow: 0 4px 14px rgba(14, 165, 233, .08);
    color: #0f172a;
    cursor: pointer;
    flex-shrink: 0;
    user-select: none;
    transition:
      border-color .18s ease,
      background .18s ease,
      box-shadow .18s ease,
      transform .18s ease;

    &:hover {
      border-color: #7dd3fc;
      box-shadow: 0 7px 18px rgba(14, 165, 233, .14);
      transform: translateY(-1px);
    }

    &--on {
      border-color: rgba(16, 185, 129, .5);
      background:
        linear-gradient(135deg, rgba(236, 253, 245, .98), rgba(240, 253, 250, .96));
      box-shadow:
        0 8px 22px rgba(16, 185, 129, .18),
        inset 0 0 0 1px rgba(16, 185, 129, .08);

      .sa-hd-toggle__copy strong {
        color: #047857;
      }

      .sa-hd-toggle__copy small {
        color: #059669;
      }
    }

    &__copy {
      display: flex;
      flex-direction: column;
      gap: 1px;
      min-width: 54px;
      line-height: 1.1;

      strong {
        color: #0f172a;
        font-size: 12px;
        font-weight: 800;
      }

      small {
        color: #64748b;
        font-size: 10px;
        font-weight: 700;
      }
    }

    &__switch {
      flex-shrink: 0;

      :deep(.el-switch__core) {
        min-width: 46px;
        height: 24px;
        border-radius: 999px;
        box-shadow: inset 0 1px 2px rgba(15, 23, 42, .18);
      }

      :deep(.el-switch__action) {
        width: 20px;
        height: 20px;
        box-shadow: 0 2px 7px rgba(15, 23, 42, .22);
      }

      :deep(.el-switch__inner) {
        font-size: 10px;
        font-weight: 800;
      }
    }
  }
  &__hd-ico {
    width: 38px; height: 38px; border-radius: 11px; flex-shrink: 0;
    background: var(--a2); display: flex; align-items: center; justify-content: center;
    :deep(.app-icon) { font-size: 16px; color: var(--a); }
  }
  &__hd-info {
    display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1;
    strong { font-size: 13px; font-weight: 700; }
    small { font-size: 10px; color: var(--mu); }
  }
  &__bd { padding: 14px 20px; display: flex; flex-direction: column; gap: 12px; }
  &__bd--tight { padding-top: 0; padding-bottom: 12px; }
  &__ft { padding: 0 20px 16px; display: flex; flex-direction: column; gap: 8px; }
}

/* ─── Fields ─── */
.sa-field { display: flex; flex-direction: column; gap: 4px;
  > span { font-size: 11px; font-weight: 600; color: var(--ink); }
  &__hint { font-size: 10px; line-height: 1.45; color: var(--mu); }
}

.sa-path {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 8px;
  align-items: center;
}

.sa-input-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  height: 36px;
  padding: 0 11px;
  border: 1px solid #dbeafe;
  border-radius: 10px;
  background: #f8fbff;

  :deep(.app-icon) {
    flex-shrink: 0;
    font-size: 14px;
    color: var(--a);
  }
}

.sa-input {
  width: 100%;
  min-width: 0;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--ink);
  font-size: 12px;
  font-weight: 600;

  &::placeholder {
    color: #94a3b8;
    font-weight: 500;
  }
}

:global(html.dark) .sa-hd-toggle {
  border-color: rgba(56, 189, 248, .28);
  background: linear-gradient(135deg, rgba(15, 23, 42, .96), rgba(24, 24, 27, .96));
  box-shadow: 0 5px 18px rgba(0, 0, 0, .22);

  .sa-hd-toggle__copy strong {
    color: #e5e7eb;
  }

  .sa-hd-toggle__copy small {
    color: #94a3b8;
  }

  &.sa-hd-toggle--on {
    border-color: rgba(16, 185, 129, .55);
    background: linear-gradient(135deg, rgba(6, 78, 59, .64), rgba(15, 23, 42, .96));
    box-shadow:
      0 8px 22px rgba(16, 185, 129, .16),
      inset 0 0 0 1px rgba(16, 185, 129, .12);

    .sa-hd-toggle__copy strong,
    .sa-hd-toggle__copy small {
      color: #a7f3d0;
    }
  }
}

.sa-switch-row {
  display: grid; grid-template-columns: auto 1fr; gap: 10px; align-items: center;
  position: relative;
  padding: 10px 12px; border: 1px solid #dbeafe; border-radius: 12px;
  background: #f8fbff; cursor: pointer; user-select: none;
  input { position: absolute; opacity: 0; pointer-events: none; }
  &__control {
    width: 38px; height: 22px; border-radius: 999px; padding: 2px;
    background: #cbd5e1; transition: background .18s ease;
    span { display: block; width: 18px; height: 18px; border-radius: 50%; background: #fff; box-shadow: 0 1px 3px rgba(15,23,42,.18); transition: transform .18s ease; }
  }
  input:checked + &__control { background: var(--em); }
  input:checked + &__control span { transform: translateX(16px); }
  &__text {
    display: flex; flex-direction: column; gap: 1px; min-width: 0;
    strong { font-size: 12px; font-weight: 700; color: #1f2937; }
    small { font-size: 10px; color: #64748b; }
  }
}

/* ─── Dropzone ─── */
.sa-drop {
  position: relative; display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 8px; min-height: 90px; padding: 20px 14px;
  border: 2px dashed #cbd5e1; border-radius: 12px; background: #f8fafc;
  cursor: pointer; transition: all .2s ease-in-out; user-select: none;
  input { display: none; }
  &:hover { border-color: #94a3b8; background: #f1f5f9; }
  &--on { border-color: #6ee7b7; border-style: solid; background: #f0fdfa; }
  &--over { border-color: var(--a); border-style: dashed; background: rgba(14,165,233,.04); transform: scale(0.99); }
  b { font-size: 12px; color: #374151; text-align: center; font-weight: 600; }
  small { font-size: 10px; color: #94a3b8; }
  &__ico {
    width: 44px; height: 44px; border-radius: 12px;
    background: #f1f5f9; display: flex; align-items: center; justify-content: center; flex-shrink: 0;
    :deep(.app-icon) { font-size: 20px; color: #94a3b8; }
    &--ok { background: #d1fae5;
      :deep(.app-icon) { font-size: 20px; color: #059669; }
    }
    &--float { animation: sa-float 3s ease-in-out infinite; }
  }
  &__info { display: flex; flex-direction: column; align-items: center; gap: 3px; }
  &__x { position: absolute; top: 8px; right: 8px; display: flex; align-items: center; justify-content: center; width: 28px; height: 28px; border: 1px solid #fecaca; border-radius: 8px; background: #fff; color: #dc2626; cursor: pointer; flex-shrink: 0; transition: all .18s;
    :deep(.app-icon) { font-size: 12px; }
    &:hover { background: #fef2f2; border-color: #b91c1c; transform: translateY(-1px); }
  }
  &__overlay { position: absolute; inset: 4px; display: flex; align-items: center; justify-content: center; background: rgba(240,249,255,.92); border: 2px dashed var(--a); border-radius: 10px; font-size: 12px; font-weight: 700; color: var(--a); pointer-events: none; backdrop-filter: blur(4px); animation: sa-dashPulse .8s ease-in-out infinite alternate; }
}

/* ─── Status Bar ─── */
.sa-status {
  display: flex; align-items: center; gap: 7px;
  margin: 0 20px 12px; padding: 9px 13px; border-radius: 10px;
  font-size: 12px; border: 1px solid; font-weight: 500;
  :deep(.app-icon) { font-size: 14px; flex-shrink: 0; }
  &--info { background: #eff6ff; border-color: #bfdbfe; color: #1d4ed8; }
  &--ok   { background: #f0fdf4; border-color: #bbf7d0; color: #15803d; }
  &--err  { background: #fef2f2; border-color: #fecaca; color: #b91c1c; }
}

/* ─── Artifacts Row ─── */
.sa-pdf-results { gap: 7px; }

.sa-pdf-results__head,
.sa-pdf-result {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  padding: 8px 10px;
  border: 1px solid #dbeafe;
  border-radius: 10px;
  background: #f8fbff;
  color: #1e293b;
  font-size: 11px;
  font-weight: 700;

  :deep(.app-icon) {
    flex-shrink: 0;
    font-size: 13px;
    color: var(--a);
  }
}

.sa-pdf-results__head {
  justify-content: space-between;

  &--warn {
    border-color: #fecaca;
    background: #fef2f2;
    color: #b91c1c;

    :deep(.app-icon) {
      color: #dc2626;
    }
  }
}

.sa-pdf-result {
  background: #fff;
  color: #475569;
  font-weight: 600;

  &--success {
    border-color: #bbf7d0;
    background: #f0fdf4;

    :deep(.app-icon) {
      color: #16a34a;
    }
  }

  &--failed {
    border-color: #fecaca;
    background: #fff7f7;

    :deep(.app-icon) {
      color: #dc2626;
    }
  }

  &--skipped {
    border-color: #fed7aa;
    background: #fff7ed;

    :deep(.app-icon) {
      color: #ea580c;
    }
  }
}

.sa-pdf-result__body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;

  strong,
  span,
  small {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  strong {
    color: #1e293b;
    font-size: 11px;
    font-weight: 800;
  }

  span {
    color: #334155;
    font-size: 11px;
    font-weight: 700;
  }

  small {
    color: #64748b;
    font-size: 10px;
    font-weight: 600;
  }
}

.sa-artifacts { display: flex; flex-wrap: wrap; gap: 7px; padding-top: 0; }

/* ═══ HEALTH LOG ═══ */
.sa-log {
  background: #fff; border: 1px solid var(--br); border-radius: var(--r);
  box-shadow: var(--sh); overflow: hidden; flex-shrink: 0;
  &__hd {
    display: flex; align-items: center; gap: 7px;
    padding: 10px 16px; font-size: 12px; font-weight: 700; color: var(--ink);
    cursor: pointer; list-style: none; transition: color .15s;
    &::-webkit-details-marker { display: none; }
    &:hover { color: #0f172a; }
    &-icon { font-size: 13px; color: var(--a); flex-shrink: 0; }
    span { flex: 1; }
  }
  &__pre {
    margin: 0 12px 12px; max-height: 110px; overflow-y: auto;
    padding: 12px 14px; background: #0f172a; color: #38bdf8;
    font-size: 10px; font-family: 'Cascadia Code','SF Mono',Consolas,monospace;
    white-space: pre-wrap; word-break: break-word;
    border-radius: 8px; line-height: 1.5;
    border: 1px solid rgba(255,255,255,.05);
    &::-webkit-scrollbar { width: 4px; }
    &::-webkit-scrollbar-thumb { background: rgba(255,255,255,.1); border-radius: 2px; }
  }
}

/* ═══ RIGHT DOCK ═══ */
.sa-dock {
  display: flex; flex-direction: column; gap: 12px;
  min-height: 0; animation: sa-slideIn .45s cubic-bezier(.22,1,.36,1) .12s both;
}
.sa-dock-card {
  background: #fff; border: 1px solid var(--br); border-radius: var(--r);
  box-shadow: var(--sh); overflow: hidden;
  display: flex; flex-direction: column;
  transition: all .22s cubic-bezier(.22,1,.36,1);
  &:hover { box-shadow: 0 6px 20px rgba(0,0,0,.05); }
  &--flex { flex: 1; min-height: 0; }
}
.sa-dock__hd {
  display: flex; align-items: center; gap: 7px;
  padding: 12px 16px; font-size: 12px; font-weight: 700; color: var(--ink);
  border-bottom: 1px solid #f1f5f9;
  &-icon { font-size: 13px; color: var(--a); flex-shrink: 0; }
  &--summary { cursor: pointer; list-style: none; &::-webkit-details-marker { display: none; } }
}
.sa-dock__dot {
  width: 7px; height: 7px; border-radius: 50%; background: #cbd5e1; margin-left: auto;
  &--on { background: #10b981; animation: sa-pulse 2.5s ease infinite; }
}
.sa-dock__bd { padding: 12px 16px; display: flex; flex-direction: column; gap: 8px; flex: 1; }

/* ─── Steps ─── */
.sa-steps { display: flex; flex-direction: column; gap: 4px; }
.sa-step {
  display: flex; gap: 10px; padding: 10px 10px; border-radius: 8px;
  transition: background .15s;
  &:hover { background: #f8fafc; }
  &__n {
    display: flex; align-items: center; justify-content: center;
    width: 22px; height: 22px; border-radius: 7px; flex-shrink: 0;
    background: var(--a2); color: var(--a);
    font-size: 10px; font-weight: 800;
  }
  &__text {
    min-width: 0; flex: 1;
    em { display: block; font-size: 11px; font-style: normal; font-weight: 600; color: var(--ink); }
    small { display: block; font-size: 10px; color: var(--mu); line-height: 1.4; margin-top: 2px; }
  }
}

/* ═══ BUTTONS ═══ */
.sa-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 5px;
  height: 34px; padding: 0 14px; border: 1px solid var(--br); border-radius: 10px;
  background: #fff; color: #4b5563; font-size: 12px; font-weight: 600;
  cursor: pointer; transition: all .2s cubic-bezier(.22,1,.36,1); white-space: nowrap;
  :deep(.app-icon) { font-size: 13px; flex-shrink: 0; }
  &:hover:not(:disabled) { background: #f8fafc; border-color: #cbd5e1; transform: translateY(-1px); }
  &:active:not(:disabled) { transform: translateY(0); }
  &:disabled { opacity: .35; cursor: not-allowed; }
  &--pri {
    background: linear-gradient(135deg, var(--a), var(--ag));
    color: #fff; border-color: transparent;
    box-shadow: 0 2px 10px rgba(14,165,233,.2);
    &:hover:not(:disabled) { background: linear-gradient(135deg, var(--a), var(--ag)); box-shadow: 0 4px 16px rgba(14,165,233,.3); filter: brightness(1.05); }
  }
  &--danger { color: var(--red); border-color: #fecaca;
    &:hover:not(:disabled) { background: #fef2f2; }
  }
  &--full { width: 100%; }
  &--execute {
    width: 100%; height: 42px; font-size: 13px; font-weight: 700; color: #fff;
    border-color: transparent; border-radius: 12px;
    background: linear-gradient(135deg, var(--a), var(--ag));
    box-shadow: 0 3px 14px rgba(14,165,233,.25);
    :deep(.app-icon) { font-size: 14px; }
    &:hover:not(:disabled) { background: linear-gradient(135deg, var(--a), var(--ag)); filter: brightness(1.06); box-shadow: 0 5px 20px rgba(14,165,233,.35); }
  }
}

/* ═══ CHIPS ═══ */
.sa-chip {
  display: inline-flex; align-items: center; gap: 4px;
  padding: 3px 9px; border-radius: 99px;
  font-size: 9px; font-weight: 700; flex-shrink: 0;
  :deep(.app-icon) { font-size: 9px; }
  &--ok   { background: #ecfdf5; color: #059669; }
  &--warn { background: #fffbeb; color: #d97706; }
}

/* ═══ EMPTY ═══ */
.sa-empty {
  display: flex; flex-direction: column; align-items: center; gap: 10px;
  padding: 80px 20px; text-align: center;
  &__icon { font-size: 36px; color: #d1d5db; }
  strong { font-size: 16px; }
}
.sa-back {
  display: inline-flex; align-items: center; gap: 5px; height: 32px; padding: 0 12px;
  border: 1px solid var(--br); border-radius: 8px; background: #fff; color: #4b5563;
  font-size: 12px; font-weight: 600; cursor: pointer; transition: all .15s;
  :deep(.app-icon) { font-size: 14px; }
  &:hover { background: #f8fafc; }
}

.sa-chev { transition: transform .25s; details[open] & { transform: rotate(180deg); } }
.sa-spin { animation: sa-spin .8s linear infinite; }

/* ═══ ANIMATIONS ═══ */
@keyframes sa-rise { from { opacity: 0; transform: translateY(16px); } to { opacity: 1; transform: translateY(0); } }
@keyframes sa-slideR { from { opacity: 0; transform: translateX(-14px); } to { opacity: 1; transform: translateX(0); } }
@keyframes sa-slideIn { from { opacity: 0; transform: translateX(16px); } to { opacity: 1; transform: translateX(0); } }
@keyframes sa-spin { to { transform: rotate(360deg); } }
@keyframes sa-float { 0%,100% { transform: translateY(0); } 50% { transform: translateY(-5px); } }
@keyframes sa-pulse { 0% { box-shadow: 0 0 0 0 rgba(16,185,129,.35); } 70% { box-shadow: 0 0 0 4px rgba(16,185,129,0); } 100% { box-shadow: 0 0 0 0 rgba(16,185,129,0); } }
@keyframes sa-dashPulse { from { opacity: .7; } to { opacity: 1; border-color: #38bdf8; } }

/* ═══ RESPONSIVE ═══ */
@media (max-width: 1200px) { .sa-body { grid-template-columns: 1fr 220px; } }
@media (max-width: 960px) { .sa-body { grid-template-columns: 1fr; } .sa-dock { flex-direction: row; } .sa-dock-card { flex: 1; &--flex { flex: 1; } } }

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
  padding: 0 8px;
  height: 32px;
  font-size: 11px;
}

/* 按钮微调优化 */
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

<!-- Override shell padding so this page fills edge-to-edge -->
<style>
.content-shell:has(.sa) {
  padding: 0 !important;
  overflow-y: auto !important;
}
</style>
