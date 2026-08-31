<template>
  <div class="pad" data-workspace="inspection-report-auto-download">
    <transition name="pad-alert">
      <ElAlert
        v-if="message"
        class="pad-alert"
        :title="text(message)"
        :type="messageTone"
        show-icon
        closable
        @close="message = ''"
      />
    </transition>

    <div v-if="!entry" class="pad-empty">
      <AppIcon name="alert-circle" class="pad-empty__icon" />
      <strong>{{ text('入口不存在') }}</strong>
      <p>{{ text('请从 Jessica 浏览器自动化菜单重新进入。') }}</p>
      <button class="pad-btn" type="button" @click="goBack">
        <AppIcon name="arrow-left" />{{ text('返回') }}
      </button>
    </div>

    <template v-else>
      <PackingListWorkspaceHeader
        :entry-title="entry.title"
        :executor-ready="Boolean(executorHealth?.ok)"
      >
        <template #actions>
          <LocalAutomationScheduleButton
            :automation-id="ENTRY_ID"
            :automation-title="entry?.title || '验货报告下载'"
            :route-path="entry?.routePath || '/web-automation/scenarios/inspection-report-auto-download'"
            :file="selectedFile"
            :file-requirement="localScheduleFileRequirement"
            :account-key="selectedCredentialKey"
            :configuration="localScheduleConfiguration"
            :executor-app-id="entry?.appId || ''"
            executor-path="/api/run-inspection-report-auto-download-file"
            :executor-token="entry?.localExecutorToken || ''"
            :validate-configuration="validateLocalScheduleConfiguration"
            :resolve-credentials="buildCredentialPayload"
          />
        </template>
      </PackingListWorkspaceHeader>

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
              <div class="pad-card__icon"><AppIcon name="download-cloud" /></div>
              <div>
                <strong>{{ text('下载验货报告 PDF') }}</strong>
                <small>{{ text('选择报告来源和保存目录后执行下载。') }}</small>
              </div>
              <span class="pad-chip" :class="executorHealth?.ok ? 'pad-chip--ok' : 'pad-chip--warn'">
                {{ executorHealth?.ok ? text('就绪') : text('等待执行器') }}
              </span>
            </div>

            <div class="pad-card__body pad-card__body--account">
              <AutomationAccountProfileManager
                ref="credentialProfileRef"
                v-model:selected-key="selectedCredentialKey"
                v-model:username="shippingUsername"
                v-model:password="shippingPassword"
                :automation-id="entry.id"
                :default-username="DEFAULT_TRADEBEYOND_USERNAME"
                :extra-action-label="'浏览器登录'"
                :extra-action-icon="'shield-check'"
                :extra-action-disabled="sessionPreparing"
                :extra-action-loading="sessionPreparing"
                @state="handleCredentialState"
                @notice="handleCredentialNotice"
                @extra-action="prepareTradeBeyondSharedSession"
              />
              <div
                class="pad-session-note"
                :class="{ 'pad-session-note--ready': sharedSession?.fresh }"
              >
                <AppIcon :name="sharedSession?.fresh ? 'check-circle' : 'shield-check'" />
                <span>
                  <strong>
                    {{ text(sharedSession?.fresh
                      ? '共享会话已就绪'
                      : executorHealth?.ok
                        ? '浏览器登录尚未建立'
                        : '连接助手后检查登录状态') }}
                  </strong>
                  <small>
                    {{ text(sharedSession?.fresh
                      ? '本机 24 小时内优先复用当前会话；下载过程仍在后台静默运行。'
                      : executorHealth?.ok
                        ? '遇到验证码或 MFA 时会打开浏览器，请完成登录；成功后窗口自动关闭。'
                        : '当前无法读取本机会话；连接助手后会自动检查，不代表登录已经失效。') }}
                  </small>
                </span>
              </div>
            </div>

            <div class="pad-card__body pad-card__body--source">
              <PackingListSourceTabs
                v-model="inputSourceMode"
                :disabled="sending"
                :options="inputSourceModeOptions"
              />

              <label v-if="inputSourceMode === 'manual-po'" class="pad-field">
                <span class="pad-field-head">
                  <span>{{ text('手动输入 PO') }}</span>
                  <ElButton
                    v-if="manualPoInput"
                    class="pad-source-clear"
                    text
                    :disabled="sending"
                    @click="manualPoInput = ''"
                  >
                    {{ text('清空') }}
                  </ElButton>
                </span>
                <div class="pad-po-editor">
                  <ElInput
                    v-model="manualPoInput"
                    class="pad-po-input"
                    type="textarea"
                    :rows="5"
                    resize="none"
                    :disabled="sending"
                    :placeholder="text('每行一个 PO，也支持逗号、空格或分号分隔，例如：0902769037')"
                  />
                  <div class="pad-po-summary" :class="{ 'pad-po-summary--ready': manualPoNumbers.length }">
                    <span>
                      <AppIcon :name="manualPoNumbers.length ? 'check-circle' : 'edit-3'" />
                      {{ manualPoNumbers.length
                        ? `${text('已识别')} ${manualPoNumbers.length} ${text('个 PO，重复项已自动去除')}`
                        : text('可直接粘贴多个 PO，无需制作 Excel')
                      }}
                    </span>
                    <div v-if="manualPoPreview.length" class="pad-po-chips">
                      <code v-for="poNumber in manualPoPreview" :key="poNumber">{{ poNumber }}</code>
                      <small v-if="manualPoNumbers.length > manualPoPreview.length">
                        +{{ manualPoNumbers.length - manualPoPreview.length }}
                      </small>
                    </div>
                  </div>
                  <span class="pad-po-counter">{{ manualPoInput.length }} / 5000</span>
                </div>
              </label>

              <PackingListExcelUpload
                v-else-if="inputSourceMode === 'excel'"
                :disabled="sending"
                :selected-file="selectedFile"
                :template-downloading="templateDownloading"
                @clear="clearFile"
                @download-template="downloadTemplate"
                @invalid="handleInvalidExcelFile"
                @select="setSelectedFile"
              />

              <PackingListDateSource
                v-else
                v-model:date-mode="dateFilterMode"
                v-model:date-from="reportDateFrom"
                v-model:date-to="reportDateTo"
                v-model:inspectors="selectedInspectors"
                v-model:factory-keys="selectedFactoryKeys"
                :disabled="sending"
                :disabled-date="isFutureReportDate"
                :today-iso-date="todayIsoDate"
                :loading="filterOptionsLoading"
                :error="filterOptionsError"
                :fetched-at="filterOptions.fetchedAt"
                :fields="filterOptions.fields"
                :factories="filterOptions.factories"
                :inspector-options="filterOptions.inspectors"
                @refresh="refreshInspectionReportFilterOptions(false)"
              />
            </div>

            <div class="pad-card__body pad-card__body--save">
              <PackingListDirectoryField
                v-model="saveDirectory"
                :can-select="canSelectDirectory"
                :loading="directorySelecting"
                @change="persistDownloadConfig"
                @select="selectSaveDirectory"
              />
            </div>

            <PackingListTaskFooter
              :can-run="canRunPackingListDownload"
              :run-button-text="runButtonText"
              :sending="sending"
              @run="runPackingListAutoDownload()"
            />

            <div v-if="sending && runProgress" class="pad-progress">
              <div class="pad-progress__head">
                <span>{{ text(progressPhase) }}</span>
                <b>{{ text('PO') }} {{ progressDisplayCompleted }}/{{ progressTotal }}</b>
              </div>
              <div class="pad-progress__track">
                <span :style="{ width: `${progressPercentage}%` }" />
              </div>
              <div class="pad-progress__meta">
                <span>{{ text('已保存 PDF') }} {{ progressPdfFileCount }}</span>
                <span>{{ text('已完成 PO') }} {{ progressDownloaded }}</span>
                <span>{{ text('失败 PO') }} {{ progressFailed }}</span>
                <span>{{ text('并发') }} {{ Number(runProgress.downloadConcurrency || downloadConcurrency) }} {{ text('路') }}</span>
                <span v-if="progressCurrent">{{ text('当前') }} {{ progressCurrent }}</span>
              </div>
            </div>

            <div v-if="downloadedPdfItems.length || resultExcelDownload" class="pad-result-paths pad-result-paths--success">
              <div class="pad-result-paths__title">
                <span class="pad-result-paths__title-icon"><AppIcon name="file-check" /></span>
                <span>{{ text('已保存 PDF') }}</span>
                <span class="pad-result-paths__count">{{ downloadedPdfItems.length }}</span>
                <button
                  v-if="resultExcelDownload"
                  type="button"
                  class="pad-result-paths__excel-download"
                  :title="resultExcelDownload.fileName"
                  @click="downloadResultExcel"
                >
                  <AppIcon name="file-spreadsheet" />
                  <span>{{ text('下载结果 Excel') }}</span>
                </button>
              </div>
              <div
                v-if="downloadedPdfCommonDirectory"
                class="pad-result-paths__directory"
                :title="downloadedPdfCommonDirectory"
              >
                <AppIcon name="folder" />
                <span>{{ downloadedPdfCommonDirectory }}</span>
              </div>
              <div class="pad-result-paths__list">
                <div
                  v-for="item in downloadedPdfItems"
                  :key="item.path"
                  class="pad-result-path"
                  :title="item.path"
                >
                  <span class="pad-result-path__icon"><AppIcon name="file-check" /></span>
                  <span class="pad-result-path__content">
                    <strong>{{ item.fileName }}</strong>
                    <small v-if="!downloadedPdfCommonDirectory">{{ item.directory }}</small>
                  </span>
                </div>
              </div>
            </div>

            <div v-if="failedPackingListBatches.length" class="pad-result-paths pad-result-paths--failed">
              <div class="pad-result-paths__title">
                <span class="pad-result-paths__title-icon pad-result-paths__title-icon--failed">
                  <AppIcon name="alert-circle" />
                </span>
                <span>{{ text('未下载成功批次') }}</span>
                <span class="pad-result-paths__count pad-result-paths__count--failed">
                  {{ failedPackingListBatches.length }}
                </span>
              </div>
              <div class="pad-result-paths__list pad-result-paths__list--failed">
                <div
                  v-for="batch in failedPackingListBatches"
                  :key="batch.no"
                  class="pad-result-path pad-result-path--failed"
                >
                  <span class="pad-result-path__icon pad-result-path__icon--failed">
                    <AppIcon name="alert-circle" />
                  </span>
                  <span class="pad-result-path__content">
                    <strong>{{ text('PO') }} {{ batch.no || '-' }}</strong>
                    <span
                      v-if="batch.poNumbers.length > 1 || batch.poNumbers[0] !== batch.no"
                      class="pad-result-path__related"
                    >
                      {{ text('PO') }}: {{ batch.poNumbers.join(', ') || '-' }}
                    </span>
                    <small v-if="batch.error" class="pad-result-path__error">{{ batch.error }}</small>
                  </span>
                </div>
              </div>
            </div>
          </section>
        </main>

        <aside class="pad-dock">
          <PackingListExecutorCard
            :can-launch="canLaunchActiveApp"
            :can-stop="canStopActiveApp"
            :executor-ready="Boolean(executorHealth?.ok)"
            :launching="launching"
            :refreshing="refreshing"
            @start="startActiveApp(false)"
            @stop="stopActiveApp"
            @refresh="refreshExecutorState(false)"
            @log="isHealthLogOpen = true"
          />

          <DownloadCenterModuleHistoryPanel :automation-id="entry.id" :refresh-signal="historyRefreshSignal" />

          <PackingListBatchResumeCard
            :batch="latestBatch"
            :batches="batchHistory"
            :live-progress="runProgress"
            :sending="sending"
            :refreshing="batchRefreshing"
            :history-loading="batchHistoryLoading"
            :executor-active="batchExecutionActive"
            @refresh="refreshLatestBatch"
            @refresh-history="refreshBatchHistory"
            @select-batch="selectHistoryBatch"
            @continue="(batch) => runPackingListAutoDownload('continue', batch)"
            @retry-failed="(batch) => runPackingListAutoDownload('retry-failed', batch)"
            @restart-all="(batch) => runPackingListAutoDownload('restart', batch)"
            @notice="handleBatchFileNotice"
          />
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
              <p>{{ text('用于排查启动或连接异常') }}</p>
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
import { ElAlert, ElButton, ElInput } from 'element-plus'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useAppLanguage } from '../../../../shared/i18n/appLanguage'
import AppIcon from '../../../../shared/ui/AppIcon.vue'
import { showAppAlert } from '../../../../shared/ui/appAlert'
import AutomationStartupProgress from '../../../web-automation/components/AutomationStartupProgress.vue'
import AutomationAccountProfileManager from '../../../web-automation/components/AutomationAccountProfileManager.vue'
import {
  INSPECTION_REPORT_EXCEL_INVALID_MESSAGE,
  isInspectionReportExcelFileName,
} from '../../inspectionReportFileFormats'
import LocalAutomationScheduleButton from '../../../web-automation/components/LocalAutomationScheduleButton.vue'
import DownloadCenterModuleHistoryPanel from '../../../download-center/components/DownloadCenterModuleHistoryPanel.vue'
import PackingListBatchResumeCard from '../PackingListBatchResumeCard.vue'
import PackingListDateSource from './PackingListDateSource.vue'
import PackingListDirectoryField from './PackingListDirectoryField.vue'
import PackingListExcelUpload from './PackingListExcelUpload.vue'
import PackingListExecutorCard from './PackingListExecutorCard.vue'
import PackingListSourceTabs from './PackingListSourceTabs.vue'
import PackingListTaskFooter from './PackingListTaskFooter.vue'
import PackingListWorkspaceHeader from './PackingListWorkspaceHeader.vue'
import {
  createInspectionReportAutoDownloadAttempt,
  createInspectionReportAutoDownloadBatch,
  downloadInspectionReportBatchSourceAsBase64,
  fetchInspectionReportAutoDownloadBatch,
  fetchInspectionReportAutoDownloadBatches,
  fetchLatestInspectionReportAutoDownloadBatch,
  getInspectionReportAutoDownloadStorageBackendBaseUrl,
  interruptInspectionReportAutoDownloadBatch,
} from '../../inspectionReportAutoDownloadApi'
import type { InspectionReportFactoryOption, InspectionReportFilterField, InspectionReportFilterOptions } from '../../inspectionReportAutoDownloadApi'
import type { AutomationAppInfo } from '../../../../types/electronApi'
import type { AutomationRunFileInput, AutomationRunFileRecord, AutomationRunRecord, LocalExecutorHealth, PackingListBatchAttempt, PackingListBatchRecord } from '../../../web-automation/webAutomationApi'
import { fetchAutomationRunsFromDownloadCenter as fetchAutomationRuns } from '../../../download-center/downloadCenterApi'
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
} from '../../../web-automation/webAutomationApi'
import { buildPersistedAutomationRunFileUrlMap } from '../../../web-automation/persistedAutomationArtifacts'
import { useAutomationStartupProgress } from '../../../web-automation/composables/useAutomationStartupProgress'
import {
  extractExecutorRunProgress,
  getExecutorArtifactDownloadUrls,
  isJsonRecord,
  readExecutorResponseText,
  safeParseExecutorJson,
  toLocalExecutorRun,
  type ExecutorProgress,
  type ExecutorResponsePayload,
  type LocalExecutorRun,
} from '../../../web-automation/automationExecutorResponse'
import { attachAutomationBrowserContext } from '../../../web-automation/automationBrowserContext'
import { appendAutomationFailureExamples, formatAutomationExecutorMessage, shouldShowAutomationErrorDialog, showAutomationErrorDialog } from '../../../web-automation/webAutomationErrors'
import { getWebAutomationEntry, type WebAutomationEntry, type WebAutomationNoticeTone } from '../../../web-automation/webAutomationModel'

const ENTRY_ID = 'inspection-report-auto-download'
const DEFAULT_TRADEBEYOND_USERNAME = 'WenleiHao@tmsfashion.com'
const DOWNLOAD_DIR_STORAGE_KEY = 'tos-inspection-report-auto-download-directory'
const PENDING_RUN_STORAGE_KEY = 'tos-inspection-report-auto-download-pending-run'

type CredentialProfileRef = {
  refresh: (accountKey?: string) => Promise<void>
  resolveCredentials: () => Promise<{ username: string; password: string; accountKey: string }>
}
type CredentialProfileState = { hasStoredCredentials: boolean; username: string; accountKey: string }
type CredentialNotice = { tone: WebAutomationNoticeTone; message: string }
type TradeBeyondSharedSession = {
  authenticatedAt?: string
  available?: boolean
  expiresAt?: string
  fresh?: boolean
  lastValidatedAt?: string
  method?: string
  scope?: string
  ttlHours?: number
}
type FailedPackingListBatch = { no: string; poNumbers: string[]; error: string }
type PackingListExecutorPayload = ExecutorResponsePayload
type PackingListProgress = ExecutorProgress
type InspectionReportInputSourceMode = 'manual-po' | 'excel' | 'manual-and-excel' | 'report-date'

const router = useRouter()
const { isEnglish, text } = useAppLanguage()
const entry = getWebAutomationEntry(ENTRY_ID)
const electronSupported = hasElectronAutomationSupport()

const activeApp = ref<AutomationAppInfo | null>(null)
const executorHealth = ref<LocalExecutorHealth | null>(null)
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
const selectedFile = ref<File | null>(null)
const manualPoInput = ref('')
const inputSourceMode = ref<Exclude<InspectionReportInputSourceMode, 'manual-and-excel'>>('manual-po')
const dateFilterMode = ref<'after' | 'range'>('after')
const reportDateFrom = ref('')
const reportDateTo = ref('')
const selectedInspectors = ref<string[]>([])
const selectedFactoryKeys = ref<string[]>([])
const filterOptionsLoading = ref(false)
const filterOptionsError = ref('')
const filterOptions = ref<InspectionReportFilterOptions>({
  fields: {
    reportDate: { fieldId: 'reportDate', label: 'Report Date', type: 'Date' },
    inspectors: { fieldId: 'inspectors', label: 'Inspector(s)', type: 'Text' },
    factory: { fieldId: 'factory', label: 'Factory Name', type: 'Hyperlink' },
  },
  factories: [],
  inspectors: [],
  fetchedAt: '',
})
const shippingUsername = ref(DEFAULT_TRADEBEYOND_USERNAME)
const shippingPassword = ref('')
const selectedCredentialKey = ref('default')
const hasStoredCredentials = ref(false)
const credentialProfileRef = ref<CredentialProfileRef | null>(null)
const sharedSession = ref<TradeBeyondSharedSession | null>(null)
const sessionPreparing = ref(false)
const saveDirectory = ref('')
const downloadConcurrency = ref(6)
const statusLabel = ref('待命')
const statusText = ref('')
const lastResult = ref<PackingListExecutorPayload | null>(null)
const runProgress = ref<PackingListProgress | null>(null)
const persistedResultExcelDownload = ref<{ url: string; fileName: string } | null>(null)
const historyRefreshSignal = ref(0)
const latestBatch = ref<PackingListBatchRecord | null>(null)
const batchHistory = ref<PackingListBatchRecord[]>([])
const batchRefreshing = ref(false)
const batchHistoryLoading = ref(false)
let progressTimer: number | null = null
let reconcilingRunRecord = false
let lastBatchProgressRefreshAt = 0
let pinnedStorageBackendBaseUrl = ''

const inputSourceModeOptions: Array<{
  value: Exclude<InspectionReportInputSourceMode, 'manual-and-excel'>
  icon: string
  title: string
  description: string
}> = [
  { value: 'manual-po', icon: 'edit-3', title: '手动 PO', description: '粘贴一个或多个 PO' },
  { value: 'excel', icon: 'file-spreadsheet', title: '上传 Excel', description: '读取文件中的 PO 列' },
  { value: 'report-date', icon: 'calendar', title: '筛选下载', description: '按日期、验货人和工厂' },
]

const healthRaw = computed(() => executorHealth.value ? JSON.stringify(executorHealth.value, null, 2) : '{}')
const executorRunUrl = computed(() => {
  const base = String(entry?.executorBaseUrl || '').replace(/\/+$/, '')
  return base ? `${base}/api/run-inspection-report-auto-download-file` : ''
})
const executorSessionStatusUrl = computed(() => {
  const base = String(entry?.executorBaseUrl || '').replace(/\/+$/, '')
  return base ? `${base}/api/inspection-report-auto-download/session` : ''
})
const executorSessionLoginUrl = computed(() => (
  executorSessionStatusUrl.value ? `${executorSessionStatusUrl.value}/login` : ''
))
const executorFilterOptionsUrl = computed(() => (
  executorSessionStatusUrl.value ? `${executorSessionStatusUrl.value.replace(/\/session$/, '')}/filter-options` : ''
))
const executorDirectorySelectUrl = computed(() => {
  const base = String(entry?.executorBaseUrl || '').replace(/\/+$/, '')
  return base ? `${base}/api/select-download-directory` : ''
})
const canSelectDirectory = computed(() => Boolean(window.electronAPI?.selectDirectory || executorDirectorySelectUrl.value))
const executorSupportsDirectoryPicker = computed(() => Boolean(
  window.electronAPI?.selectDirectory
    || executorHealth.value?.capabilities?.inspectionReportAutoDownloadDirectoryPicker
    || executorHealth.value?.capabilities?.packingListAutoDownloadDirectoryPicker
    || executorHealth.value?.capabilities?.poAutoDownloadDirectoryPicker,
))
const showLocalHelperPrompt = computed(() => !electronSupported && !launcherReachable.value)
const canLaunchActiveApp = computed(() => Boolean(entry?.appId) && !launching.value)
const canStopActiveApp = computed(() => Boolean(activeApp.value?.running || executorHealth.value?.ok) && !launching.value)
function factoryOptionKey(factory: InspectionReportFactoryOption): string {
  return String(factory.domainId || factory.id || factory.code || factory.refNo || factory.name).trim()
}

const canRunPackingListDownload = computed(() => entry?.status === 'online' && !sending.value)
const localScheduleFileRequirement = computed(() => (
  inputSourceMode.value === 'excel' ? 'required' as const : 'none' as const
))
const localScheduleConfiguration = computed(() => ({
  inputSourceMode: inputSourceMode.value,
  poNumbers: inputSourceMode.value === 'manual-po' ? [...manualPoNumbers.value] : [],
  dateFilterMode: inputSourceMode.value === 'report-date' ? dateFilterMode.value : 'after',
  reportDateFrom: inputSourceMode.value === 'report-date' ? reportDateFrom.value : '',
  reportDateTo: inputSourceMode.value === 'report-date'
    ? dateFilterMode.value === 'range' ? reportDateTo.value : todayIsoDate.value
    : '',
  inspectors: inputSourceMode.value === 'report-date' ? [...selectedInspectors.value] : [],
  factories: inputSourceMode.value === 'report-date'
    ? selectedFactories.value.map((factory) => ({ ...factory }))
    : [],
  filterFields: inputSourceMode.value === 'report-date' ? { ...filterOptions.value.fields } : {},
  downloadDirectory: saveDirectory.value.trim(),
  downloadConcurrency: downloadConcurrency.value,
  downloadMode: 'headless-browser',
}))
const manualPoNumbers = computed(() => normalizeManualPoInput(manualPoInput.value))
const manualPoPreview = computed(() => manualPoNumbers.value.slice(0, 8))
const todayIsoDate = computed(() => formatLocalIsoDate(new Date()))
const selectedFactories = computed(() => {
  const selected = new Set(selectedFactoryKeys.value)
  return filterOptions.value.factories.filter((factory) => selected.has(factoryOptionKey(factory)))
})
const runButtonText = computed(() => (
  inputSourceMode.value === 'report-date'
    ? '按筛选条件下载全部验货报告'
    : '按 PO 下载验货报告 PDF'
))
const batchExecutionActive = computed(() => Boolean(
  sending.value
    || restoredActiveRun.value
    || findPackingListAutoDownloadActiveRun(executorHealth.value),
))
const progressPhase = computed(() => String(runProgress.value?.phase || '执行中'))
const progressTotal = computed(() => readProgressTotalCount(runProgress.value))
const progressCompleted = computed(() => clampProgressCount(readProgressCompletedCount(runProgress.value), progressTotal.value))
const progressDownloaded = computed(() => clampProgressCount(readProgressDownloadedCount(runProgress.value), progressTotal.value))
const progressFailed = computed(() => clampProgressCount(readProgressFailedCount(runProgress.value), progressTotal.value))
const progressPdfFileCount = computed(() => extractDownloadedPdfPaths(runProgress.value).length)
const progressIsPdfPhase = computed(() => /PDF|打印|生成原页/i.test(progressPhase.value))
const progressDisplayCompleted = computed(() => (
  progressIsPdfPhase.value
    ? Math.min(progressTotal.value, progressDownloaded.value + progressFailed.value)
    : progressCompleted.value
))
const progressPercentage = computed(() => {
  if (progressTotal.value <= 0) return sending.value ? 6 : 0
  return Math.min(100, Math.max(4, Math.round((progressDisplayCompleted.value / progressTotal.value) * 100)))
})
const progressCurrent = computed(() => {
  const values = Array.isArray(runProgress.value?.currentInspectionReportNumbers)
    && runProgress.value.currentInspectionReportNumbers.length > 0
    ? runProgress.value.currentInspectionReportNumbers
    : Array.isArray(runProgress.value?.currentPoNumbers)
      ? runProgress.value.currentPoNumbers
    : Array.isArray(runProgress.value?.currentInvoiceNumbers)
      ? runProgress.value.currentInvoiceNumbers
    : []
  return values.map((item: unknown) => String(item || '').trim()).filter(Boolean).slice(0, 3).join('、')
})
const downloadedPdfPaths = computed(() => {
  const paths = [
    ...extractDownloadedPdfPaths(lastResult.value),
    ...extractDownloadedPdfPaths(runProgress.value),
    ...(sending.value ? [] : extractDownloadedPdfPaths(toLocalExecutorRun(executorHealth.value?.lastRun))),
  ]
  return Array.from(new Set(paths))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }))
})
const downloadedPdfItems = computed(() => downloadedPdfPaths.value.map((filePath) => {
  const normalizedPath = filePath.replace(/\//g, '\\')
  const separatorIndex = normalizedPath.lastIndexOf('\\')
  return {
    path: filePath,
    fileName: separatorIndex >= 0 ? normalizedPath.slice(separatorIndex + 1) : normalizedPath,
    directory: separatorIndex >= 0 ? normalizedPath.slice(0, separatorIndex) : '',
  }
}))
const downloadedPdfCommonDirectory = computed(() => {
  const directories = new Set(
    downloadedPdfItems.value
      .map((item) => item.directory)
      .filter(Boolean),
  )
  return directories.size === 1 ? Array.from(directories)[0] : ''
})
const resultExcelDownload = computed(() => {
  if (persistedResultExcelDownload.value) return persistedResultExcelDownload.value
  const candidates: Array<PackingListExecutorPayload | LocalExecutorRun | null> = [lastResult.value]
  if (!sending.value) candidates.push(toLocalExecutorRun(executorHealth.value?.lastRun))
  for (const candidate of candidates) {
    if (!candidate) continue
    const urls = getExecutorArtifactDownloadUrls(candidate)
    const url = buildArtifactUrl(urls?.resultExcelUrl)
    if (!url) continue
    const rawPath = String(candidate?.resultExcelPath || candidate?.artifacts?.resultExcelPath || '').trim()
    const normalizedPath = rawPath.replace(/\//g, '\\')
    const separatorIndex = normalizedPath.lastIndexOf('\\')
    const storedFileName = separatorIndex >= 0
      ? normalizedPath.slice(separatorIndex + 1)
      : normalizedPath
    return {
      url,
      fileName: buildResultExcelDownloadFileName(candidate, storedFileName),
    }
  }
  return null
})
const failedPackingListBatches = computed(() => extractFailedPackingListBatches(lastResult.value).slice(0, 30))
const startupActiveRun = computed(() => findPackingListAutoDownloadActiveRun(executorHealth.value))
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
  stopProgressPolling()
})

async function initializeScenario(): Promise<void> {
  statusLabel.value = '待命'
  statusText.value = text('请选择报告来源并设置保存目录。')
  await refreshCredentialProfile()
  await refreshExecutorState(true)
  await refreshLatestBatch()
  if (electronSupported && activeApp.value?.available && !isLocalExecutorBusy(executorHealth.value)) {
    await startActiveApp(true)
  }
}

function restoreDownloadConfig(): void {
  saveDirectory.value = window.localStorage.getItem(DOWNLOAD_DIR_STORAGE_KEY) || ''
  downloadConcurrency.value = 6
}

function persistDownloadConfig(): void {
  window.localStorage.setItem(DOWNLOAD_DIR_STORAGE_KEY, saveDirectory.value.trim())
}

async function resolvePinnedStorageBackendBaseUrl(preferredBackendBaseUrl = ''): Promise<string> {
  const preferred = preferredBackendBaseUrl.trim().replace(/\/+$/, '')
  if (preferred) {
    pinnedStorageBackendBaseUrl = preferred
    return preferred
  }
  if (!pinnedStorageBackendBaseUrl) {
    pinnedStorageBackendBaseUrl = (await getInspectionReportAutoDownloadStorageBackendBaseUrl()).replace(/\/+$/, '')
  }
  return pinnedStorageBackendBaseUrl
}

async function refreshLatestBatch(): Promise<void> {
  if (batchRefreshing.value) return
  batchRefreshing.value = true
  try {
    const backendBaseUrl = await resolvePinnedStorageBackendBaseUrl()
    latestBatch.value = await fetchLatestInspectionReportAutoDownloadBatch({ backendBaseUrl })
    await refreshBatchHistory(backendBaseUrl)
  } catch (error) {
    await recordWebAutomationEvent('inspection-report-auto-download-batch-refresh-failure', {
      error: readErrorMessage(error, 'refresh batch failed'),
    })
  } finally {
    batchRefreshing.value = false
  }
}

async function refreshBatchHistory(preferredBackendBaseUrl = ''): Promise<void> {
  if (batchHistoryLoading.value) return
  batchHistoryLoading.value = true
  try {
    const backendBaseUrl = await resolvePinnedStorageBackendBaseUrl(preferredBackendBaseUrl)
    batchHistory.value = await fetchInspectionReportAutoDownloadBatches(1000, { backendBaseUrl })
  } catch (error) {
    await recordWebAutomationEvent('inspection-report-auto-download-batch-history-refresh-failure', {
      error: readErrorMessage(error, 'refresh batch history failed'),
    })
  } finally {
    batchHistoryLoading.value = false
  }
}

async function refreshCurrentBatch(): Promise<void> {
  const batchId = latestBatch.value?.batchId
  if (!batchId) {
    await refreshLatestBatch()
    return
  }
  if (batchRefreshing.value) return
  batchRefreshing.value = true
  try {
    const backendBaseUrl = await resolvePinnedStorageBackendBaseUrl()
    const batch = await fetchInspectionReportAutoDownloadBatch(batchId, { backendBaseUrl })
    if (batch) {
      latestBatch.value = batch
      batchHistory.value = batchHistory.value.map((item) => (
        item.batchId === batch.batchId ? batch : item
      ))
    }
  } catch (error) {
    await recordWebAutomationEvent('inspection-report-auto-download-current-batch-refresh-failure', {
      batchId,
      error: readErrorMessage(error, 'refresh current batch failed'),
    })
  } finally {
    batchRefreshing.value = false
  }
}

function selectHistoryBatch(batch: PackingListBatchRecord): void {
  latestBatch.value = batch
  messageTone.value = 'info'
  message.value = text('已切换断点批次，可继续未完成或查看文件。')
}

async function markLatestBatchInterrupted(reason: string): Promise<void> {
  const backendBaseUrl = await resolvePinnedStorageBackendBaseUrl()
  const batch = latestBatch.value || await fetchLatestInspectionReportAutoDownloadBatch({ backendBaseUrl }).catch(() => null)
  if (!batch?.batchId) return
  const status = String(batch.status || '').toLowerCase()
  if (['success', 'failed', 'partial', 'interrupted'].includes(status)) {
    latestBatch.value = batch
    return
  }
  try {
    const checkpoint = batch.checkpoint || {}
    const updatedBatch = await interruptInspectionReportAutoDownloadBatch(batch.batchId, {
      runId: batch.runId || String(checkpoint.runId || ''),
      attemptId: String(checkpoint.attemptId || ''),
      message: reason,
      backendBaseUrl,
    })
    latestBatch.value = updatedBatch || batch
  } catch (error) {
    await recordWebAutomationEvent('inspection-report-auto-download-batch-interrupt-failure', {
      batchId: batch.batchId,
      error: readErrorMessage(error, 'interrupt batch failed'),
    })
  }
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
        message.value = text('未检测到本机自动化助手')
      }
      return
    }

    executorHealth.value = await probeLocalExecutorHealth(entry.executorBaseUrl)
    await refreshTradeBeyondSessionStatus(true)
    if (sharedSession.value?.fresh && !filterOptions.value.fetchedAt) {
      await refreshInspectionReportFilterOptions(true)
    }
    await refreshCredentialProfile()
    if (activeApp.value) {
      activeApp.value = { ...activeApp.value, running: Boolean(executorHealth.value.ok) }
    }
    syncActiveRunViewFromHealth()
    await reconcilePendingRunRecordFromHealth(executorHealth.value)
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
    const appWasReportedStopped = Boolean(activeApp.value && !activeApp.value.running && !sending.value)
    executorHealth.value = null
    activeApp.value = activeApp.value || fallback
    clearRestoredActiveRunState()
    if (appWasReportedStopped) {
      await markLatestBatchInterrupted(text('执行器当前未运行，未完成批次已标记为中断，可从断点继续。'))
      await refreshCurrentBatch().catch(() => {})
    }
    if (!silent) {
      messageTone.value = 'warning'
      message.value = text('执行器未就绪。')
    }
  } finally {
    refreshing.value = false
  }
}

async function refreshTradeBeyondSessionStatus(silent = false): Promise<void> {
  if (!entry || !executorSessionStatusUrl.value || !executorHealth.value?.ok) return
  try {
    const response = await fetch(executorSessionStatusUrl.value, {
      headers: {
        'X-Executor-Token': entry.localExecutorToken,
      },
    })
    const raw = await response.text()
    const payload = safeParseExecutorJson(raw) as { session?: TradeBeyondSharedSession; message?: string } | null
    if (!response.ok || !payload?.session) {
      throw new Error(payload?.message || `HTTP ${response.status}`)
    }
    sharedSession.value = payload.session
  } catch (error) {
    sharedSession.value = null
    if (!silent) {
      messageTone.value = 'warning'
      message.value = readErrorMessage(error, text('读取 TradeBeyond 共享会话状态失败。'))
    }
  }
}

async function refreshInspectionReportFilterOptions(silent = false): Promise<void> {
  if (!entry || !executorFilterOptionsUrl.value || !executorHealth.value?.ok) return
  filterOptionsLoading.value = true
  filterOptionsError.value = ''
  try {
    const response = await fetch(executorFilterOptionsUrl.value, {
      headers: {
        'X-Executor-Token': entry.localExecutorToken,
      },
    })
    const raw = await response.text()
    const payload = safeParseExecutorJson(raw) as (Partial<InspectionReportFilterOptions> & {
      filterOptions?: InspectionReportFilterOptions
      message?: string
      ok?: boolean
    }) | null
    const nextFilterOptions = payload?.filterOptions || (
      payload?.fields
      && Array.isArray(payload.factories)
      && Array.isArray(payload.inspectors)
        ? {
            fields: payload.fields,
            factories: payload.factories,
            inspectors: payload.inspectors,
            fetchedAt: String(payload.fetchedAt || ''),
          }
        : null
    )
    if (!response.ok || !nextFilterOptions) {
      throw new Error(payload?.message || (
        response.ok
          ? text('本机助手返回的筛选数据格式不兼容，请刷新或切换到最新版。')
          : `HTTP ${response.status}`
      ))
    }
    filterOptions.value = nextFilterOptions
  } catch (error) {
    filterOptionsError.value = readErrorMessage(error, text('读取筛选选项失败。'))
    if (!silent) {
      messageTone.value = 'warning'
      message.value = filterOptionsError.value
    }
  } finally {
    filterOptionsLoading.value = false
  }
}

async function prepareTradeBeyondSharedSession(): Promise<void> {
  if (!entry || sessionPreparing.value) return

  sessionPreparing.value = true
  try {
    messageTone.value = 'info'
    message.value = text('正在启动本机自动化助手和验货报告执行器…')
    if (!await ensureReady() || !executorSessionLoginUrl.value) {
      throw new Error(text('未能启动本机自动化助手或验货报告执行器。请确认已安装最新版 TOS 自动化助手后重试。'))
    }
    message.value = text('正在打开 TradeBeyond 登录浏览器；请完成登录，成功后窗口会自动关闭。')
    const credentials = await buildCredentialPayload()
    const response = await fetch(executorSessionLoginUrl.value, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Executor-Token': entry.localExecutorToken,
      },
      body: JSON.stringify({
        token: entry.localExecutorToken,
        interactive: true,
        ...credentials,
      }),
    })
    const raw = await response.text()
    const payload = safeParseExecutorJson(raw) as {
      message?: string
      session?: TradeBeyondSharedSession & { message?: string }
    } | null
    if (!response.ok || !payload?.session) {
      throw new Error(payload?.message || `HTTP ${response.status}`)
    }
    sharedSession.value = payload.session
    messageTone.value = 'success'
    message.value = text(payload.session.message || 'TradeBeyond 登录成功，共享会话已建立。')
  } catch (error) {
    messageTone.value = 'error'
    message.value = readErrorMessage(error, text('TradeBeyond 登录失败。'))
  } finally {
    sessionPreparing.value = false
  }
}

function syncActiveRunViewFromHealth(): void {
  const activeRun = findPackingListAutoDownloadActiveRun(executorHealth.value)
  if (activeRun) {
    restoredActiveRun.value = true
    sending.value = true
    lastResult.value = null
    persistedResultExcelDownload.value = null
    statusLabel.value = '执行中'
    const progress = extractRunProgress(activeRun)
    if (progress) {
      applyRunProgress(progress)
    } else {
      const inputFileName = String(activeRun.inputFileName || '').trim()
      statusText.value = inputFileName
        ? isEnglish.value
          ? `The executor is still downloading ${inputFileName}. Do not start it again.`
          : `执行器仍在下载 ${inputFileName}，请勿重复启动。`
        : text('执行器仍在下载验货报告 PDF，请勿重复启动。')
    }
    startProgressPolling()
    return
  }
  if (!restoredActiveRun.value) return
  clearRestoredActiveRunState()
  statusText.value = text('后台下载任务已结束，请查看执行记录或重新开始。')
}

function clearRestoredActiveRunState(): void {
  if (!restoredActiveRun.value) return
  restoredActiveRun.value = false
  sending.value = false
  stopProgressPolling()
  runProgress.value = null
  statusLabel.value = '待命'
}

function findPackingListAutoDownloadActiveRun(health: LocalExecutorHealth | null | undefined): LocalExecutorRun | null {
  return findLocalExecutorActiveRun(health, (run) => {
    const action = String(run.action || '').trim()
    const inputMode = String(run.inputMode || '').trim()
    return action === 'run-inspection-report-auto-download-file' || inputMode === 'inspection-report-auto-download'
  })
}

function startProgressPolling(): void {
  stopProgressPolling()
  void pollRunProgress()
  progressTimer = window.setInterval(() => {
    void pollRunProgress()
  }, 1000)
}

function stopProgressPolling(): void {
  if (progressTimer !== null) {
    window.clearInterval(progressTimer)
    progressTimer = null
  }
}

async function pollRunProgress(): Promise<void> {
  if (!entry || !sending.value) return
  try {
    const health = await probeLocalExecutorHealth(entry.executorBaseUrl)
    executorHealth.value = health
    if (restoredActiveRun.value && !findPackingListAutoDownloadActiveRun(health)) {
      clearRestoredActiveRunState()
      statusText.value = text('后台下载任务已结束，请查看执行记录或重新开始。')
      return
    }
    const progress = extractRunProgress(findPackingListAutoDownloadActiveRun(health))
    if (progress) {
      applyRunProgress(progress)
    }
    const now = Date.now()
    if (now - lastBatchProgressRefreshAt > 2500) {
      lastBatchProgressRefreshAt = now
      void refreshCurrentBatch()
    }
  } catch {
    // Polling is best-effort; the final POST response still decides the result.
  }
}

function extractRunProgress(
  payload: LocalExecutorRun | LocalExecutorHealth | PackingListExecutorPayload | null | undefined,
): PackingListProgress | null {
  const owner = findProgressOwner(payload)
  const progress = owner ? extractExecutorRunProgress(owner) : extractExecutorRunProgress(payload)
  return progress ? attachProgressOwner(progress, owner ?? toLocalExecutorRun(payload)) : null
}

function findProgressOwner(
  payload: LocalExecutorRun | LocalExecutorHealth | PackingListExecutorPayload | null | undefined,
): LocalExecutorRun | null {
  const directRun = toLocalExecutorRun(payload)
  if (directRun?.progress) return directRun
  const health = payload as LocalExecutorHealth | null | undefined
  const activeRun = toLocalExecutorRun(health?.activeRun)
  if (activeRun?.progress) return activeRun
  if (Array.isArray(health?.activeRuns)) {
    for (const item of health.activeRuns) {
      const run = toLocalExecutorRun(item)
      if (run?.progress) return run
    }
  }
  return null
}

function attachProgressOwner(progress: PackingListProgress, owner: LocalExecutorRun | null | undefined): PackingListProgress {
  return {
    ...progress,
    runId: progress.runId ?? owner?.runId ?? owner?.backendRunId,
    batchId: progress.batchId ?? owner?.batchId,
    attemptId: progress.attemptId ?? owner?.attemptId,
    inputFileName: progress.inputFileName ?? owner?.inputFileName,
  }
}

function applyRunProgress(progress: PackingListProgress): void {
  const normalized = mergeRunProgressSnapshot(runProgress.value, progress)
  runProgress.value = normalized
  statusText.value = formatRunProgress(normalized)
}

function mergeRunProgressSnapshot(
  previous: PackingListProgress | null | undefined,
  next: PackingListProgress,
): PackingListProgress {
  if (!previous || previous === next) return { ...next }
  if (!isSameRunProgress(previous, next)) return { ...next }
  const merged: PackingListProgress = { ...previous, ...next }
  const total = Math.max(readProgressTotalCount(previous), readProgressTotalCount(next))
  const completed = Math.max(readProgressCompletedCount(previous), readProgressCompletedCount(next))
  const downloaded = Math.max(readProgressDownloadedCount(previous), readProgressDownloadedCount(next))
  const failed = Math.max(readProgressFailedCount(previous), readProgressFailedCount(next))
  if (total > 0) {
    merged.totalGroupCount = total
    merged.totalCount = total
  }
  merged.completedCount = clampProgressCount(completed, total)
  merged.downloadedCount = clampProgressCount(downloaded, total)
  merged.failedCount = clampProgressCount(failed, total)
  const downloadedFilePaths = [
    ...extractDownloadedPdfPaths(previous),
    ...extractDownloadedPdfPaths(next),
  ]
  if (downloadedFilePaths.length) merged.downloadedFilePaths = Array.from(new Set(downloadedFilePaths))
  if (!Array.isArray(next.currentInspectionReportNumbers) && Array.isArray(previous.currentInspectionReportNumbers)) {
    merged.currentInspectionReportNumbers = previous.currentInspectionReportNumbers
  }
  if (!Array.isArray(next.currentInvoiceNumbers) && Array.isArray(previous.currentInvoiceNumbers)) {
    merged.currentInvoiceNumbers = previous.currentInvoiceNumbers
  }
  return merged
}

function isSameRunProgress(previous: PackingListProgress, next: PackingListProgress): boolean {
  const previousIdentity = readRunProgressIdentity(previous)
  const nextIdentity = readRunProgressIdentity(next)
  if (previousIdentity || nextIdentity) return previousIdentity === nextIdentity
  return true
}

function readRunProgressIdentity(progress: PackingListProgress | null | undefined): string {
  const runId = String(progress?.runId || '').trim()
  const batchId = String(progress?.batchId || '').trim()
  const attemptId = String(progress?.attemptId || '').trim()
  if (runId) return `run:${runId}`
  if (batchId || attemptId) return `batch:${batchId}:attempt:${attemptId}`
  return ''
}

function formatRunProgress(progress: PackingListProgress): string {
  const phase = text(String(progress.phase || '执行中'))
  const total = readProgressTotalCount(progress)
  const completed = clampProgressCount(readProgressCompletedCount(progress), total)
  const downloaded = clampProgressCount(readProgressDownloadedCount(progress), total)
  const failed = clampProgressCount(readProgressFailedCount(progress), total)
  const currentValues = Array.isArray(progress.currentInspectionReportNumbers)
    && progress.currentInspectionReportNumbers.length > 0
    ? progress.currentInspectionReportNumbers
    : Array.isArray(progress.currentPoNumbers)
      ? progress.currentPoNumbers
    : Array.isArray(progress.currentInvoiceNumbers)
      ? progress.currentInvoiceNumbers
      : []
  const current = currentValues.map((item: unknown) => String(item || '').trim()).filter(Boolean).slice(0, 3).join(isEnglish.value ? ', ' : '、')
  const countText = total > 0
    ? isEnglish.value
      ? `Downloaded ${downloaded}/${total}, processed ${completed}/${total}, failed ${failed}`
      : `已下载 ${downloaded}/${total}，已处理 ${completed}/${total}，失败 ${failed}`
    : text(String(progress.message || '正在处理'))
  if (!current) return `${phase} · ${countText}`
  return isEnglish.value ? `${phase} · ${countText}, current ${current}` : `${phase} · ${countText}，当前 ${current}`
}

function readProgressTotalCount(progress: PackingListProgress | null | undefined): number {
  return toProgressCount(
    progress?.totalGroupCount
      ?? progress?.totalInspectionReportCount
      ?? progress?.totalCount
      ?? progress?.totalInvoiceCount
      ?? progress?.totalPoCount
      ?? progress?.checkpoint?.totalCount
      ?? (Array.isArray(progress?.groupResults) ? progress.groupResults.length : 0),
  )
}

function readProgressCompletedCount(progress: PackingListProgress | null | undefined): number {
  const total = readProgressTotalCount(progress)
  const completed = toProgressCount(
    progress?.completedCount
      ?? progress?.completedInspectionReportCount
      ?? progress?.processedCount
      ?? progress?.checkpoint?.completedCount,
  )
  const processed = Math.max(completed, readProgressDownloadedCount(progress) + readProgressFailedCount(progress))
  return clampProgressCount(processed, total)
}

function readProgressDownloadedCount(progress: PackingListProgress | null | undefined): number {
  const count = toProgressCount(
    progress?.downloadedCount
      ?? progress?.successCount
      ?? progress?.downloadedInspectionReportCount
      ?? progress?.downloadedInvoiceCount
      ?? progress?.downloadedPoCount
      ?? progress?.completedPoCount
      ?? progress?.checkpoint?.downloadedCount,
  )
  if (count > 0) return count
  if (Array.isArray(progress?.groupResults)) {
    return progress.groupResults.filter((item) => Boolean(item.ok)).length
  }
  return extractDownloadedPdfPaths(progress).length
}

function readProgressFailedCount(progress: PackingListProgress | null | undefined): number {
  const count = toProgressCount(
    progress?.failedCount
      ?? progress?.failedInspectionReportCount
      ?? progress?.failedInvoiceCount
      ?? progress?.failedPoCount
      ?? progress?.checkpoint?.failedCount,
  )
  if (count > 0) return count
  if (Array.isArray(progress?.groupResults)) {
    return progress.groupResults.filter((item) => item.ok === false).length
  }
  return 0
}

function toProgressCount(value: unknown): number {
  const count = Number(value ?? 0)
  return Number.isFinite(count) && count > 0 ? Math.floor(count) : 0
}

function clampProgressCount(count: number, total: number): number {
  const normalized = toProgressCount(count)
  return total > 0 ? Math.min(normalized, total) : normalized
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

function handleBatchFileNotice(notice: { tone: 'success' | 'error'; message: string }): void {
  messageTone.value = notice.tone
  message.value = notice.message
}

async function startActiveApp(silent: boolean): Promise<void> {
  if (!entry || launching.value) return
  if (!electronSupported && !launcherReachable.value) {
    primeLocalAutomationLauncherBoot()
  }
  launching.value = true
  try {
    const result = await launchAutomationConsole(entry.appId)
    if (!result.success) {
      throw new Error(result.error || 'Launch failed.')
    }
    const executorReady = await waitForExecutorHealthReady(30_000)
    if (!executorReady) {
      throw new Error(text('执行器已启动，但健康检查暂时未连上。请点刷新，或稍后重试。'))
    }
    if (!silent) {
      messageTone.value = 'success'
      message.value = result.alreadyRunning ? text('执行器已在运行。') : text('执行器已启动。')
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

async function waitForExecutorHealthReady(timeoutMs: number): Promise<boolean> {
  if (!entry) return false
  const startedAt = Date.now()
  let lastError = ''
  while (Date.now() - startedAt < timeoutMs) {
    try {
      executorHealth.value = await probeLocalExecutorHealth(entry.executorBaseUrl)
      if (executorHealth.value?.ok) {
        launcherReachable.value = true
        if (activeApp.value) activeApp.value = { ...activeApp.value, running: true }
        return true
      }
    } catch (error) {
      lastError = readErrorMessage(error, 'executor health probe failed')
    }
    await new Promise((resolve) => window.setTimeout(resolve, 500))
  }
  await recordWebAutomationEvent('inspection-report-executor-health-wait-timeout', {
    appId: entry.appId,
    entryId: entry.id,
    executorBaseUrl: entry.executorBaseUrl,
    error: lastError,
  })
  return false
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
    await markLatestBatchInterrupted(text('用户已停止本机执行器，当前批次已中断，可从断点继续。'))
    await refreshLatestBatch().catch(() => {})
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

function downloadAutomationHelper(): void {
  void openAutomationHelperDownload()
}

function bootLocalHelper(): void {
  primeLocalAutomationLauncherBoot()
  messageTone.value = 'info'
  message.value = text('已尝试启动本机自动化助手。')
  window.setTimeout(() => { void refreshExecutorState(true) }, 1200)
}

async function selectSaveDirectory(): Promise<void> {
  if (directorySelecting.value) return
  directorySelecting.value = true
  if (window.electronAPI?.selectDirectory) {
    try {
      const result = await window.electronAPI.selectDirectory({
        title: text('选择验货报告下载保存目录'),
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
    } finally {
      directorySelecting.value = false
    }
    return
  }

  if (!executorDirectorySelectUrl.value) {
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

  if (!executorSupportsDirectoryPicker.value) {
    messageTone.value = 'warning'
    message.value = text('本机自动化助手版本落后，请下载并安装最新版后重试。')
    directorySelecting.value = false
    return
  }

  try {
    messageTone.value = 'info'
    message.value = text('正在打开本机目录选择器，请留意系统弹窗。')
    const response = await fetch(executorDirectorySelectUrl.value, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Executor-Token': entry?.localExecutorToken || '',
      },
      body: JSON.stringify({
        token: entry?.localExecutorToken,
        initialDirectory: saveDirectory.value.trim(),
      }),
    })
    const raw = await response.text()
    const result = safeParseExecutorJson(raw)
    if (response.status === 404) {
      messageTone.value = 'warning'
      message.value = text('本机自动化助手版本落后，请下载并安装最新版后重试。')
      return
    }
    if (result?.canceled) {
      messageTone.value = 'info'
      message.value = text('已取消选择目录。')
      return
    }
    if (!response.ok || !result?.ok || !result.path) {
      messageTone.value = 'error'
      message.value = readExecutorResponseText(result) || text('选择目录失败。')
      return
    }
    saveDirectory.value = String(result.path)
    persistDownloadConfig()
    messageTone.value = 'success'
    message.value = text('已选择下载保存目录。')
  } catch (error) {
    messageTone.value = 'error'
    message.value = readErrorMessage(error, text('选择目录失败。'))
  } finally {
    directorySelecting.value = false
  }
}

async function downloadTemplate(): Promise<void> {
  if (templateDownloading.value) return
  templateDownloading.value = true
  try {
    const templates = entry ? await fetchAutomationTemplates(entry.id) : []
    const template = templates[0] || null
    if (!template) {
      const errorMessage = text('自动下载验货报告模板未上传，请先在 Excel 模板中心上传。')
      messageTone.value = 'warning'
      message.value = errorMessage
      void showAppAlert(errorMessage, { tone: 'warning' })
      return
    }

    await downloadAutomationTemplate(template)
    messageTone.value = 'success'
    message.value = text('模板下载已开始。')
  } catch (error) {
    const errorMessage = readErrorMessage(error, text('模板下载失败。'))
    messageTone.value = 'error'
    message.value = errorMessage
    void showAppAlert(errorMessage, { tone: 'error' })
  } finally {
    templateDownloading.value = false
  }
}

function setSelectedFile(file: File): void {
  if (!isInspectionReportExcelFileName(file.name)) {
    messageTone.value = 'warning'
    message.value = text(INSPECTION_REPORT_EXCEL_INVALID_MESSAGE)
    return
  }
  selectedFile.value = file
  statusLabel.value = '待命'
  statusText.value = text('Excel 已选择，等待下载。')
  lastResult.value = null
  persistedResultExcelDownload.value = null
  runProgress.value = null
}

function clearFile(): void {
  selectedFile.value = null
}

function handleInvalidExcelFile(): void {
  messageTone.value = 'warning'
  message.value = text(INSPECTION_REPORT_EXCEL_INVALID_MESSAGE)
}

function normalizeManualPoInput(value: string): string[] {
  const seen = new Set<string>()
  return String(value || '')
    .split(/[\s,，;；|]+/)
    .map((item) => item.trim())
    .filter((item) => {
      if (!item || seen.has(item)) return false
      seen.add(item)
      return true
    })
}

function isFutureReportDate(value: Date): boolean {
  return formatLocalIsoDate(value) > todayIsoDate.value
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

function validatePackingListDownloadInputs(options: { requireFile?: boolean } = {}): boolean {
  const requireFile = options.requireFile !== false
  if (!entry) {
    return showRunRequirementDialog('当前入口不存在，请从 Jessica 浏览器自动化菜单重新进入。')
  }
  if (requireFile && inputSourceMode.value === 'report-date') {
    if (!reportDateFrom.value) {
      return showRunRequirementDialog('请选择 Report Date 开始日期。')
    }
    if (dateFilterMode.value === 'range' && !reportDateTo.value) {
      return showRunRequirementDialog('按日期区间筛选时，请同时选择开始日期和结束日期。')
    }
    if (dateFilterMode.value === 'range' && reportDateFrom.value >= reportDateTo.value) {
      return showRunRequirementDialog('Report Date 结束日期必须晚于开始日期。')
    }
    if (reportDateFrom.value > todayIsoDate.value) {
      return showRunRequirementDialog('Report Date 开始日期不能晚于今天。')
    }
    if (selectedFactories.value.length === 0) {
      return showRunRequirementDialog('请至少选择一个 TradeBeyond 工厂。')
    }
  } else if (requireFile && inputSourceMode.value === 'excel' && !selectedFile.value) {
    return showRunRequirementDialog('请上传包含 PO 的 Excel 文件。')
  } else if (requireFile && inputSourceMode.value === 'manual-po' && manualPoNumbers.value.length === 0) {
    return showRunRequirementDialog('请手动输入至少一个 PO。')
  }
  if (!saveDirectory.value.trim()) {
    return showRunRequirementDialog('请先选择或填写下载保存目录。')
  }

  const username = shippingUsername.value.trim()
  const password = shippingPassword.value.trim()
  if (password && !username) {
    return showRunRequirementDialog('请先填写 User ID。')
  }
  if (!password && !hasStoredCredentials.value && !sharedSession.value?.fresh) {
    return showRunRequirementDialog('首次登录请填写并保存 TradeBeyond 登录账号密码。')
  }

  return true
}

function validateLocalScheduleConfiguration(): void {
  if (!saveDirectory.value.trim()) {
    throw new Error('请先选择或填写下载保存目录。')
  }
  if (inputSourceMode.value === 'manual-po' && manualPoNumbers.value.length === 0) {
    throw new Error('请手动输入至少一个 PO。')
  }
  if (inputSourceMode.value !== 'report-date') return
  if (!reportDateFrom.value) {
    throw new Error('请选择 Report Date 开始日期。')
  }
  if (dateFilterMode.value === 'range' && !reportDateTo.value) {
    throw new Error('按日期区间筛选时，请同时选择开始日期和结束日期。')
  }
  if (dateFilterMode.value === 'range' && reportDateFrom.value >= reportDateTo.value) {
    throw new Error('Report Date 结束日期必须晚于开始日期。')
  }
  if (selectedFactories.value.length === 0) {
    throw new Error('请至少选择一个 TradeBeyond 工厂。')
  }
}

async function runPackingListAutoDownload(
  resumeMode: 'new' | 'continue' | 'retry-failed' | 'restart' = 'new',
  batchToResume: PackingListBatchRecord | null = null,
): Promise<void> {
  if (sending.value) return
  const reusesExistingBatch = ['continue', 'retry-failed', 'restart'].includes(resumeMode)
  if (!validatePackingListDownloadInputs({ requireFile: !reusesExistingBatch })) return
  if (!await ensureReady()) {
    setNotReady()
    void showAppAlert(statusText.value, { tone: 'warning' })
    return
  }
  const currentEntry = entry
  if (!currentEntry) {
    showRunRequirementDialog('当前入口不存在，请从 Jessica 浏览器自动化菜单重新进入。')
    return
  }

  const currentSourceMode: InspectionReportInputSourceMode = inputSourceMode.value
  const reportDateRun = currentSourceMode === 'report-date'
  const file = currentSourceMode === 'excel' ? selectedFile.value : null
  const currentManualPoNumbers = currentSourceMode === 'manual-po'
    ? [...manualPoNumbers.value]
    : []
  const currentDateFilterMode = reportDateRun ? dateFilterMode.value : 'after'
  const currentReportDateFrom = reportDateRun ? reportDateFrom.value : ''
  const currentReportDateTo = reportDateRun
    ? currentDateFilterMode === 'range' ? reportDateTo.value : todayIsoDate.value
    : ''
  const currentInspectors = reportDateRun ? [...selectedInspectors.value] : []
  const currentFactories = reportDateRun ? selectedFactories.value.map((factory) => ({ ...factory })) : []
  const currentFilterFields = reportDateRun ? { ...filterOptions.value.fields } : {}
  persistDownloadConfig()
  sending.value = true
  statusLabel.value = '执行中'
  statusText.value = reportDateRun
    ? text(`正在筛选 Report Date 大于 ${currentReportDateFrom} 的全部报告...`)
    : text('正在整理 PO 清单并发起验货报告请求下载...')
  lastResult.value = null
  persistedResultExcelDownload.value = null
  runProgress.value = null
  startProgressPolling()

  let runRecord: AutomationRunRecord | null = null
  let storageBackendBaseUrl = ''
  try {
    // Resolve one storage authority for this whole run. Every run/batch/
    // attempt/checkpoint/file request below is pinned to this exact base URL.
    storageBackendBaseUrl = await resolvePinnedStorageBackendBaseUrl()
    runRecord = reusesExistingBatch && batchToResume?.runId
      ? createRunRecordReference(batchToResume)
      : await createBackendRunRecord(file, storageBackendBaseUrl)
    const batchContext = await preparePackingListBatchContext({
      batchToResume,
      backendBaseUrl: storageBackendBaseUrl,
      file,
      manualPoNumbers: currentManualPoNumbers,
      sourceMode: currentSourceMode,
      dateFilterMode: currentDateFilterMode,
      reportDateFrom: currentReportDateFrom,
      reportDateTo: currentReportDateTo,
      inspectors: currentInspectors,
      factories: currentFactories,
      filterFields: currentFilterFields,
      resumeMode,
      runRecord,
    })
    const credentialPayload = await buildCredentialPayload()
    const payload: Record<string, unknown> = {
      fileName: batchContext.fileName,
      fileBase64: batchContext.fileBase64,
      poNumbers: batchContext.manualPoNumbers,
      inputSourceMode: batchContext.sourceMode,
      dateFilterMode: batchContext.dateFilterMode,
      reportDateFrom: batchContext.reportDateFrom,
      reportDateTo: batchContext.reportDateTo,
      inspectors: batchContext.inspectors,
      factories: batchContext.factories,
      filterFields: batchContext.filterFields,
      token: currentEntry.localExecutorToken,
      headless: true,
      downloadDirectory: saveDirectory.value.trim(),
      downloadConcurrency: downloadConcurrency.value,
      downloadMode: 'headless-browser',
      backendBaseUrl: batchContext.backendBaseUrl,
      backendRunId: runRecord?.runId || '',
      batchId: batchContext.batch.batchId,
      attemptId: batchContext.attempt.attemptId,
      resumeMode,
      checkpoint: {
        enabled: true,
        backendBaseUrl: batchContext.backendBaseUrl,
        checkpointPath: batchContext.attempt.checkpointPath || '',
        checkpointToken: batchContext.attempt.checkpointToken || '',
        batchId: batchContext.batch.batchId,
        attemptId: batchContext.attempt.attemptId,
        runId: runRecord?.runId || '',
        mode: resumeMode,
        snapshot: batchContext.batch.checkpoint || null,
      },
      ...credentialPayload,
    }
    const executorPayload = await attachAutomationBrowserContext(payload, {
      appId: currentEntry.appId,
      automationId: currentEntry.id,
      runId: runRecord?.runId || '',
      title: currentEntry.title,
    })

    const response = await fetch(executorRunUrl.value, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Executor-Token': currentEntry.localExecutorToken,
      },
      body: JSON.stringify(executorPayload),
    })
    const raw = await response.text()
    const json = safeParseExecutorJson(raw)
    const finalProgress = extractRunProgress(json)
    if (finalProgress) applyRunProgress(finalProgress)
    await finishBackendRunRecord(runRecord, response.ok && Boolean(json?.ok), readExecutorResponseText(json), json, storageBackendBaseUrl).catch(async (error) => {
      await recordWebAutomationEvent('inspection-report-auto-download-run-record-finish-failure', {
        error: readErrorMessage(error, 'finish run failed'),
      })
    })

    if (!response.ok) {
      const friendlyMessage = buildExecutorResponseMessage(response, raw, json)
      if (shouldShowAutomationErrorDialog(readExecutorResponseText(json) || friendlyMessage)) showAutomationErrorDialog(friendlyMessage)
      statusLabel.value = '未完成'
      statusText.value = appendFailureExamples(friendlyMessage, json)
      lastResult.value = { ...(json || {}), ok: false, message: statusText.value }
      messageTone.value = 'error'
      message.value = statusText.value
      void showAppAlert(statusText.value, { tone: 'error' })
      return
    }

    if (!json) {
      throw new Error(text('无法解析响应。'))
    }

    if (json?.ok) {
      const completed = Number(json.downloadedInspectionReportCount ?? json.downloadedInvoiceCount ?? json.downloadedPoCount ?? json.completedPoCount ?? 0)
      const total = Number(json.totalGroupCount ?? json.totalInspectionReportCount ?? json.totalInvoiceCount ?? json.totalPoCount ?? 0)
      const paths = extractDownloadedPdfPaths(json)
      const pathSuffix = paths[0] ? (isEnglish.value ? ` Saved to: ${paths[0]}` : ` 保存路径：${paths[0]}`) : ''
      statusLabel.value = '成功'
      statusText.value = total > 0
        ? isEnglish.value
          ? `Inspection Report PDF download complete. Downloaded ${completed}/${total}.${pathSuffix}`
          : `验货报告 PDF 下载完成。已下载 ${completed}/${total} 份验货报告。${pathSuffix}`
        : `${text('验货报告 PDF 下载完成。')}${pathSuffix}`
      lastResult.value = json
      messageTone.value = 'success'
      message.value = text('执行完成。')
      void showAppAlert(statusText.value, { tone: 'success' })
      return
    }

    statusLabel.value = '未完成'
    statusText.value = appendFailureExamples(readExecutorResponseText(json) || text('已触发，结果未确认。'), json)
    lastResult.value = { ...(json || {}), ok: false, message: statusText.value }
    messageTone.value = 'warning'
    message.value = text('已触发，结果未确认。')
    void showAppAlert(statusText.value, { tone: 'warning' })
  } catch (error) {
    const friendlyMessage = formatAutomationExecutorMessage(readErrorMessage(error, text('网络错误')), text('自动化执行异常。'))
    statusLabel.value = '异常'
    statusText.value = friendlyMessage
    lastResult.value = { ok: false, message: statusText.value }
    messageTone.value = 'error'
    message.value = friendlyMessage
    void showAppAlert(friendlyMessage, { tone: 'error' })
    await finishBackendRunRecord(runRecord, false, statusText.value, { ok: false, message: statusText.value }, storageBackendBaseUrl).catch(() => {})
  } finally {
    stopProgressPolling()
    sending.value = false
    await refreshCurrentBatch().catch(() => {})
    await refreshBatchHistory().catch(() => {})
    await refreshExecutorState(true).catch(() => {})
  }
}

async function buildCredentialPayload(): Promise<{ username: string; password: string }> {
  if (!entry) {
    throw new Error('Entry is missing.')
  }
  if (shippingPassword.value.trim()) {
    const username = normalizePackingListAutoDownloadUsername(shippingUsername.value)
    shippingUsername.value = username
    return {
      username,
      password: shippingPassword.value,
    }
  }
  if (sharedSession.value?.fresh && !hasStoredCredentials.value) {
    return { username: '', password: '' }
  }
  const resolved = await credentialProfileRef.value?.resolveCredentials()
  if (!resolved) {
    throw new Error(text('请先新增并保存 TradeBeyond 登录账号密码。'))
  }
  selectedCredentialKey.value = resolved.accountKey
  shippingUsername.value = normalizePackingListAutoDownloadUsername(resolved.username)
  shippingPassword.value = resolved.password
  return {
    username: shippingUsername.value,
    password: resolved.password,
  }
}

function normalizePackingListAutoDownloadUsername(value: string): string {
  return String(value || '').trim()
}

async function ensureReady(): Promise<boolean> {
  await refreshExecutorState(true).catch(() => {})
  if (executorHealth.value?.ok) {
    return true
  }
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

async function createBackendRunRecord(file: File | null, backendBaseUrl = ''): Promise<AutomationRunRecord | null> {
  if (!entry) return null
  try {
    const record = await createAutomationRunRecord(entry.id, null, entry.title, { backendBaseUrl })
    if (record?.runId) {
      writePendingRunRecord(record, backendBaseUrl)
      bumpRunHistoryRefresh()
    }
    return record
  } catch (error) {
    await recordWebAutomationEvent('inspection-report-auto-download-run-record-create-failure', {
      error: readErrorMessage(error, 'create run failed'),
    })
    return null
  }
}

function createRunRecordReference(batch: PackingListBatchRecord): AutomationRunRecord | null {
  if (!batch.runId) return null
  return {
    runId: batch.runId,
    automationId: entry?.id || ENTRY_ID,
    moduleId: entry?.id || ENTRY_ID,
    runName: batch.sourceFileName || batch.batchName || entry?.title || ENTRY_ID,
    status: batch.status || 'running',
    message: batch.message || '',
  }
}

async function preparePackingListBatchContext(input: {
  batchToResume: PackingListBatchRecord | null
  backendBaseUrl: string
  file: File | null
  manualPoNumbers: string[]
  sourceMode: InspectionReportInputSourceMode
  dateFilterMode: 'after' | 'range'
  reportDateFrom: string
  reportDateTo: string
  inspectors: string[]
  factories: InspectionReportFactoryOption[]
  filterFields: Record<string, InspectionReportFilterField>
  resumeMode: 'new' | 'continue' | 'retry-failed' | 'restart'
  runRecord: AutomationRunRecord | null
}): Promise<{
  attempt: PackingListBatchAttempt
  backendBaseUrl: string
  batch: PackingListBatchRecord
  fileBase64: string
  fileName: string
  manualPoNumbers: string[]
  sourceMode: InspectionReportInputSourceMode
  dateFilterMode: 'after' | 'range'
  reportDateFrom: string
  reportDateTo: string
  inspectors: string[]
  factories: InspectionReportFactoryOption[]
  filterFields: Record<string, InspectionReportFilterField>
}> {
  const backendBaseUrl = input.backendBaseUrl
  const reusesExistingBatch = ['continue', 'retry-failed', 'restart'].includes(input.resumeMode)
  let batch = reusesExistingBatch ? input.batchToResume : null
  let fileName = input.file?.name || batch?.sourceFileName || 'inspection-report.xlsx'
  let fileBase64 = ''
  let resolvedManualPoNumbers = [...input.manualPoNumbers]
  let resolvedSourceMode = input.sourceMode
  let resolvedDateFilterMode = input.dateFilterMode
  let resolvedReportDateFrom = input.reportDateFrom
  let resolvedReportDateTo = input.reportDateTo
  let resolvedInspectors = [...input.inspectors]
  let resolvedFactories = input.factories.map((factory) => ({ ...factory }))
  let resolvedFilterFields = { ...input.filterFields }

  if (reusesExistingBatch) {
    if (!batch) {
      throw new Error(text('没有可继续的自动下载验货报告批次。'))
    }
    const source = await downloadInspectionReportBatchSourceAsBase64(batch, { backendBaseUrl })
    fileName = source.fileName
    fileBase64 = source.fileBase64
    resolvedManualPoNumbers = source.manualPoNumbers
    resolvedSourceMode = normalizeBatchSourceMode(source.sourceMode)
    resolvedDateFilterMode = source.dateFilterMode
    resolvedReportDateFrom = source.reportDateFrom
    resolvedReportDateTo = source.reportDateTo
    resolvedInspectors = source.inspectors
    resolvedFactories = source.factories
    resolvedFilterFields = source.filterFields
  } else {
    if (
      resolvedSourceMode !== 'report-date'
      && !input.file
      && resolvedManualPoNumbers.length === 0
    ) {
      throw new Error(text('请手动输入至少一个 PO，或上传包含 PO 的 Excel 文件。'))
    }
    batch = await createInspectionReportAutoDownloadBatch({
      runId: input.runRecord?.runId || '',
      batchName: resolvedSourceMode === 'report-date'
        ? `Report Date > ${resolvedReportDateFrom}`
        : input.file?.name || `手动 PO 清单（${resolvedManualPoNumbers.length} 个）`,
      sourceFile: input.file,
      manualPoNumbers: resolvedManualPoNumbers,
      sourceMode: resolvedSourceMode,
      dateFilterMode: resolvedDateFilterMode,
      reportDateFrom: resolvedReportDateFrom,
      reportDateTo: resolvedReportDateTo,
      inspectors: resolvedInspectors,
      factories: resolvedFactories,
      filterFields: resolvedFilterFields,
      backendBaseUrl,
    })
    fileBase64 = input.file ? await fileToBase64(input.file) : ''
    fileName = resolvedSourceMode === 'report-date'
      ? 'report-date-query.json'
      : input.file?.name || 'manual-po-list.json'
  }

  const attempt = await createInspectionReportAutoDownloadAttempt(batch.batchId, {
    runId: input.runRecord?.runId || '',
    mode: input.resumeMode,
    backendBaseUrl,
  })
  if (input.resumeMode === 'restart') {
    const restartedBatch = await fetchInspectionReportAutoDownloadBatch(batch.batchId, { backendBaseUrl })
    if (!restartedBatch) {
      throw new Error(text('批次已开始重新执行，但无法读取重置后的断点状态，请刷新后重试。'))
    }
    batch = restartedBatch
  }
  latestBatch.value = batch
  return {
    attempt,
    backendBaseUrl,
    batch,
    fileBase64,
    fileName,
    manualPoNumbers: resolvedManualPoNumbers,
    sourceMode: resolvedSourceMode,
    dateFilterMode: resolvedDateFilterMode,
    reportDateFrom: resolvedReportDateFrom,
    reportDateTo: resolvedReportDateTo,
    inspectors: resolvedInspectors,
    factories: resolvedFactories,
    filterFields: resolvedFilterFields,
  }
}

function normalizeBatchSourceMode(value: string): InspectionReportInputSourceMode {
  const normalized = String(value || '').trim().toLowerCase()
  if (normalized === 'report-date') return 'report-date'
  if (normalized === 'manual-and-excel') return 'manual-and-excel'
  if (normalized === 'excel') return 'excel'
  return 'manual-po'
}

function formatLocalIsoDate(value: Date): string {
  const year = value.getFullYear()
  const month = String(value.getMonth() + 1).padStart(2, '0')
  const day = String(value.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

async function finishBackendRunRecord(
  record: AutomationRunRecord | null,
  ok: boolean,
  messageText: string,
  payload: PackingListExecutorPayload | null,
  backendBaseUrl = '',
): Promise<void> {
  if (!record?.runId) return
  const finalStatus = resolvePackingListRunStatus(ok, payload)
  const completedRun = await finishAutomationRunRecord(
    record.runId,
    finalStatus,
    messageText || defaultPackingListRunMessage(finalStatus),
    payload,
    collectResultFiles(payload),
    { backendBaseUrl },
  )
  await applyPersistedResultFileLinks(completedRun.files, backendBaseUrl)
  clearPendingRunRecord(record.runId)
  bumpRunHistoryRefresh()
}

type InspectionReportRunStatus = 'success' | 'partial' | 'failed' | 'interrupted'

function resolvePackingListRunStatus(ok: boolean, payload: PackingListExecutorPayload | null): InspectionReportRunStatus {
  const completed = readPackingListCompletedCount(payload)
  const total = readPackingListTotalCount(payload)
  const failed = readPackingListFailedCount(payload)
  const explicitStatus = String(
    payload?.status
      ?? payload?.checkpoint?.status
      ?? '',
  ).trim().toLowerCase()
  if (explicitStatus === 'interrupted') return 'interrupted'
  if (total > 0 && completed >= total && failed <= 0) return 'success'
  if (completed > 0) return 'partial'
  if (explicitStatus === 'partial') return 'partial'
  if (explicitStatus === 'failed') return 'failed'
  if (ok && total <= 0 && failed <= 0) return 'success'
  return 'failed'
}

function defaultPackingListRunMessage(status: InspectionReportRunStatus): string {
  if (status === 'success') return text('验货报告 PDF 下载完成。')
  if (status === 'partial') return text('验货报告 PDF 已部分下载，可通过断点续跑继续未完成批次。')
  if (status === 'interrupted') return text('验货报告下载已中断，可从最近断点继续。')
  return text('验货报告 PDF 下载失败。')
}

function readPackingListCompletedCount(payload: PackingListExecutorPayload | null): number {
  return Number(
    payload?.downloadedInspectionReportCount
      ?? payload?.completedInspectionReportCount
      ?? payload?.downloadedInvoiceCount
      ?? payload?.downloadedPoCount
      ?? payload?.completedPoCount
      ?? payload?.checkpoint?.completedCount
      ?? 0,
  )
}

function readPackingListTotalCount(payload: PackingListExecutorPayload | null): number {
  return Number(
    payload?.totalGroupCount
      ?? payload?.totalInspectionReportCount
      ?? payload?.totalInvoiceCount
      ?? payload?.totalPoCount
      ?? payload?.checkpoint?.totalCount
      ?? 0,
  )
}

function readPackingListFailedCount(payload: PackingListExecutorPayload | null): number {
  return Number(
    payload?.failedInspectionReportCount
      ?? payload?.failedInvoiceCount
      ?? payload?.failedPoCount
      ?? payload?.checkpoint?.failedCount
      ?? 0,
  )
}

function bumpRunHistoryRefresh(): void {
  historyRefreshSignal.value += 1
}

function writePendingRunRecord(record: AutomationRunRecord, backendBaseUrl = ''): void {
  try {
    window.localStorage.setItem(PENDING_RUN_STORAGE_KEY, JSON.stringify({
      runId: record.runId,
      automationId: entry?.id || ENTRY_ID,
      backendBaseUrl,
      startedAt: record.startedAt || record.createdAt || new Date().toISOString(),
    }))
  } catch {
    // Best-effort only; normal in-page completion still finishes the run record.
  }
}

function readPendingRunRecord(): { runId: string; automationId?: string; backendBaseUrl?: string; startedAt?: string } | null {
  try {
    const raw = window.localStorage.getItem(PENDING_RUN_STORAGE_KEY)
    const parsed = raw ? JSON.parse(raw) : null
    return parsed?.runId ? parsed : null
  } catch {
    return null
  }
}

function clearPendingRunRecord(runId?: string): void {
  const pending = readPendingRunRecord()
  if (runId && pending?.runId && pending.runId !== runId) return
  try {
    window.localStorage.removeItem(PENDING_RUN_STORAGE_KEY)
  } catch {
    // Ignore storage cleanup errors.
  }
}

async function reconcilePendingRunRecordFromHealth(health: LocalExecutorHealth | null | undefined): Promise<void> {
  if (!entry || reconcilingRunRecord) return
  if (findPackingListAutoDownloadActiveRun(health)) return
  const completedRun = getPackingListCompletedRunFromHealth(health)
  if (!completedRun) return

  reconcilingRunRecord = true
  try {
    const pending = readPendingRunRecord()
    if (pending?.runId && (!pending.automationId || pending.automationId === entry.id)) {
      await finishRunRecordFromExecutor(pending.runId, completedRun, pending.backendBaseUrl || '')
      return
    }

    const backendBaseUrl = await resolvePinnedStorageBackendBaseUrl()
    const payload = await fetchAutomationRuns({
      automationId: entry.id,
      backendBaseUrl,
      page: 1,
      pageSize: 5,
    })
    const dangling = payload.runs.find((run) => (
      isDanglingRunRecord(run)
        && completedRunIsAfterRecord(completedRun, run)
    ))
    if (dangling?.runId) {
      await finishRunRecordFromExecutor(dangling.runId, completedRun, backendBaseUrl)
    }
  } catch (error) {
    await recordWebAutomationEvent('inspection-report-auto-download-run-record-reconcile-failure', {
      error: readErrorMessage(error, 'reconcile run failed'),
    })
  } finally {
    reconcilingRunRecord = false
  }
}

async function finishRunRecordFromExecutor(runId: string, executorRun: LocalExecutorRun, backendBaseUrl = ''): Promise<void> {
  const ok = Boolean(executorRun.ok)
  const finalStatus = resolvePackingListRunStatus(ok, executorRun)
  const messageText = String(executorRun.message || defaultPackingListRunMessage(finalStatus))
  const completedRun = await finishAutomationRunRecord(
    runId,
    finalStatus,
    messageText,
    executorRun,
    collectResultFiles(executorRun),
    { backendBaseUrl },
  )
  await applyPersistedResultFileLinks(completedRun.files, backendBaseUrl)
  clearPendingRunRecord(runId)
  bumpRunHistoryRefresh()
}

async function applyPersistedResultFileLinks(
  files: readonly AutomationRunFileRecord[],
  backendBaseUrl = '',
): Promise<void> {
  const persistedFileUrls = await buildPersistedAutomationRunFileUrlMap(files, { backendBaseUrl })
  const resultExcelUrl = persistedFileUrls.result_excel
  if (!resultExcelUrl) return
  const resultExcelFile = files.find((file) => file.fileRole === 'result_excel')
  persistedResultExcelDownload.value = {
    url: resultExcelUrl,
    fileName: resultExcelFile?.originalFilename || 'inspection-report-auto-download-result.xlsx',
  }
}

function collectResultFiles(payload: PackingListExecutorPayload | LocalExecutorRun | null): AutomationRunFileInput[] {
  const urls = getExecutorArtifactDownloadUrls(payload)
  if (!urls) return []
  return [
    buildRunFileInput(urls.resultExcelUrl, 'result_excel', 'inspection-report-auto-download-result.xlsx'),
    buildRunFileInput(urls.resultJsonUrl, 'result_json', 'inspection-report-auto-download-result.json'),
    buildRunFileInput(
      urls.failedPackingListExcelUrl || urls.failedPoExcelUrl || urls.failedRowsExcelUrl,
      'failed_rows_excel',
      'inspection-report-auto-download-failed-rows.xlsx',
    ),
    buildRunFileInput(
      urls.failedPackingListJsonUrl || urls.failedPoJsonUrl || urls.failedRowsJsonUrl,
      'failed_rows_json',
      'inspection-report-auto-download-failed-rows.json',
    ),
  ].filter((item): item is AutomationRunFileInput => Boolean(item))
}

function buildRunFileInput(rawPath: unknown, fileRole: string, fileName: string): AutomationRunFileInput | null {
  const url = buildArtifactUrl(rawPath)
  return url ? { url, fileRole, fileName } : null
}

function buildArtifactUrl(rawPath: unknown): string {
  const normalizedPath = String(rawPath || '').trim()
  if (!normalizedPath) return ''
  if (/^https?:\/\//i.test(normalizedPath)) return normalizedPath
  const baseUrl = String(entry?.executorBaseUrl || '').replace(/\/+$/, '')
  return baseUrl ? `${baseUrl}${normalizedPath.startsWith('/') ? normalizedPath : `/${normalizedPath}`}` : ''
}

function buildResultExcelDownloadFileName(candidate: LocalExecutorRun, storedFileName: string): string {
  if (/^\d{4}-\d{2}-\d{2}-验货报告下载(?:-\d+)?\.xlsx$/i.test(storedFileName)) return storedFileName
  const runFolderName = String(candidate.downloadFolderName || '').trim()
  const match = runFolderName.match(/^(\d{4}-\d{2}-\d{2})-report(?:-(\d+))?$/i)
  if (!match) return storedFileName || '验货报告下载结果.xlsx'
  const suffix = match[2] ? `-${Number(match[2])}` : ''
  return `${match[1]}-验货报告下载${suffix}.xlsx`
}

async function downloadResultExcel(): Promise<void> {
  const artifact = resultExcelDownload.value
  if (!artifact) return
  try {
    const response = await fetch(artifact.url)
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const objectUrl = URL.createObjectURL(await response.blob())
    const anchor = document.createElement('a')
    anchor.href = objectUrl
    anchor.download = artifact.fileName
    anchor.rel = 'noopener'
    document.body.append(anchor)
    anchor.click()
    anchor.remove()
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)
  } catch (error) {
    messageTone.value = 'error'
    message.value = `${text('下载结果 Excel')}：${readErrorMessage(error, text('下载失败'))}`
  }
}

function getPackingListCompletedRunFromHealth(health: LocalExecutorHealth | null | undefined): LocalExecutorRun | null {
  const candidates: LocalExecutorRun[] = []
  const lastRun = toLocalExecutorRun(health?.lastRun)
  if (lastRun) candidates.push(lastRun)
  if (Array.isArray(health?.recentRuns)) {
    for (const item of health.recentRuns) {
      const run = toLocalExecutorRun(item)
      if (run) candidates.push(run)
    }
  }
  return candidates.find(isCompletedPackingListExecutorRun) || null
}

function isCompletedPackingListExecutorRun(run: LocalExecutorRun): boolean {
  if (!isPackingListExecutorRun(run)) return false
  return Boolean(run.finishedAt || run.generatedAt || typeof run.ok === 'boolean')
}

function isPackingListExecutorRun(run: LocalExecutorRun): boolean {
  const action = String(run.action || '').trim()
  const inputMode = String(run.inputMode || '').trim()
  const automationId = String(run.automationId || '').trim()
  return action === 'run-inspection-report-auto-download-file'
    || inputMode === 'inspection-report-auto-download'
    || automationId === ENTRY_ID
}

function isDanglingRunRecord(run: AutomationRunRecord): boolean {
  const status = String(run.status || '').trim().toLowerCase()
  return ['running', 'started', 'pending', 'processing', ''].includes(status)
}

function completedRunIsAfterRecord(executorRun: LocalExecutorRun, record: AutomationRunRecord): boolean {
  const completedAt = Date.parse(String(executorRun.finishedAt || executorRun.generatedAt || executorRun.startedAt || ''))
  const recordStartedAt = Date.parse(String(record.startedAt || record.createdAt || ''))
  if (!Number.isFinite(completedAt) || !Number.isFinite(recordStartedAt)) return true
  return completedAt >= recordStartedAt
}

async function fileToBase64(file: File): Promise<string> {
  const buffer = await file.arrayBuffer()
  return arrayBufferToBase64(buffer)
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  const chunkSize = 0x8000
  let binary = ''
  for (let index = 0; index < bytes.length; index += chunkSize) {
    const chunk = bytes.subarray(index, index + chunkSize)
    binary += String.fromCharCode(...chunk)
  }
  return window.btoa(binary)
}

function extractDownloadedPdfPaths(payload: PackingListExecutorPayload | PackingListProgress | LocalExecutorRun | null | undefined): string[] {
  if (!payload || typeof payload !== 'object') return []
  const values: string[] = []
  const add = (value: unknown): void => {
    const normalized = String(value || '').trim()
    if (normalized && /\.pdf$/i.test(normalized)) values.push(normalized)
  }
  const addArray = (items: unknown): void => {
    if (Array.isArray(items)) items.forEach(add)
  }
  addArray(payload.downloadedFilePaths)
  add(payload.firstDownloadedFilePath)
  add(payload.lastDownloadedFilePath)
  add(payload.filePath)
  const nestedProgress = extractExecutorRunProgress(payload)
  addArray(nestedProgress?.downloadedFilePaths)
  add(nestedProgress?.lastDownloadedFilePath)
  if (Array.isArray(payload.groupResults)) {
    for (const group of payload.groupResults) {
      add(group?.filePath)
      if (Array.isArray(group.attempts)) {
        for (const attempt of group.attempts) {
          if (isJsonRecord(attempt)) add(attempt.filePath)
        }
      }
    }
  }
  return Array.from(new Set(values))
}

function extractFailedPackingListBatches(payload: PackingListExecutorPayload | null | undefined): FailedPackingListBatch[] {
  if (!payload || typeof payload !== 'object') return []
  const source = Array.isArray(payload.failedInspectionReports)
    ? payload.failedInspectionReports
      : Array.isArray(payload.failedNoBatches)
        ? payload.failedNoBatches
        : []

  return source.map((item: unknown) => {
    const itemRecord = isJsonRecord(item) ? item : null
    const poNumbers = Array.isArray(itemRecord?.poNumbers)
      ? itemRecord.poNumbers
      : Array.isArray(itemRecord?.failedPoNumbers)
        ? itemRecord.failedPoNumbers
        : Array.isArray(itemRecord?.attemptedPoNumbers)
          ? itemRecord.attemptedPoNumbers
          : []
    return {
      no: String(itemRecord?.no || '').trim(),
      poNumbers: poNumbers.map((value: unknown) => String(value || '').trim()).filter(Boolean),
      error: String(itemRecord?.error || '').trim(),
    }
  }).filter((item) => item.no || item.poNumbers.length > 0 || item.error)
}

function buildExecutorResponseMessage(
  response: Response,
  raw: string,
  payload: { message?: unknown } | null,
  fallback = text('自动化执行失败。'),
): string {
  const rawMessage = typeof payload?.message === 'string' ? payload.message : ''
  if (response.status === 404 && /not\s*found/i.test(rawMessage || raw || '')) {
    return text('本机执行器缺少当前自动化接口，系统已同步最新自动化逻辑但接口仍不可用。请确认服务器 automation-modules 模块包已发布，或重启本机自动化执行器后再试。')
  }
  if (rawMessage) return formatAutomationExecutorMessage(rawMessage, fallback)
  if (!payload) {
    return formatAutomationExecutorMessage('JSON.parse: unexpected character at line 1 column 1 of the JSON data', fallback)
  }
  return formatAutomationExecutorMessage(`HTTP ${response.status}`, fallback)
}

function appendFailureExamples(baseMessage: string, payload: PackingListExecutorPayload | null): string {
  return appendAutomationFailureExamples(
    baseMessage,
    payload as Parameters<typeof appendAutomationFailureExamples>[1],
  )
}

function readErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message
  if (typeof error === 'string' && error) return error
  return fallback
}

function createFallback(sourceEntry: WebAutomationEntry): AutomationAppInfo {
  return {
    id: sourceEntry.appId,
    name: sourceEntry.title,
    description: sourceEntry.description,
    provider: 'Playwright',
    category: '网页自动化',
    version: '',
    available: true,
    running: false,
    port: Number(new URL(sourceEntry.executorBaseUrl).port || 0),
    url: sourceEntry.executorBaseUrl,
  }
}

function goBack(): void {
  if (window.history.length > 1) {
    router.back()
    return
  }
  void router.push('/')
}
</script>

<style scoped lang="scss" src="./workspace.scss"></style>
<style lang="scss" src="./shell-theme.scss"></style>
