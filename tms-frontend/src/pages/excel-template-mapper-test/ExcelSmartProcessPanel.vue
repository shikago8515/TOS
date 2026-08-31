<template>
  <ExcelProcessPageShell
    title="通用 Excel 处理"
    subtitle="上传业务 Excel，识别对应功能和文件角色，确认后生成结果。"
    :stats="pageStats"
    :toolbar-status="toolbarStatus"
    :actions="toolbarActions"
  >
    <ExcelResultNotice
      :visible="Boolean(noticeMessage)"
      :tone="noticeTone"
      :message="noticeMessage"
    />

    <div class="jane-grid">
      <div class="jane-main">
        <ExcelUploadSection
          :fields="uploadFields"
          :processing="busy"
          :progress="progress"
          :progress-label="detecting ? '上传并识别' : '业务处理中'"
          badge="最多 30 个 Excel"
          @update:files="updateUploadFiles"
        >
          <template #after-fields>
            <section class="smart-panel">
              <div class="smart-panel__header smart-panel__header--compact">
                <div>
                  <span class="smart-panel__eyebrow">识别范围</span>
                  <h3>业务模块</h3>
                </div>
              </div>
              <label class="smart-field smart-field--module">
                <span>匹配范围</span>
                <select v-model="preferredModuleId" :disabled="busy || Boolean(detection)">
                  <option value="">自动识别所有已支持模块</option>
                  <option
                    v-for="module in smartBusinessModules"
                    :key="module.moduleId"
                    :value="module.moduleId"
                  >
                    {{ module.moduleName }}
                  </option>
                </select>
              </label>
            </section>

            <section v-if="detection && selectedCandidate" class="smart-panel">
              <div class="smart-panel__header">
                <div>
                  <span class="smart-panel__eyebrow">识别结果</span>
                  <h3>{{ selectedCandidate.module_name }}</h3>
                </div>
                <span class="confidence-badge" :class="`confidence-badge--${selectedCandidate.confidence_level}`">
                  {{ selectedCandidate.confidence }}% {{ confidenceLabel }}
                </span>
              </div>

              <label class="smart-field smart-field--module">
                <span>确认业务功能</span>
                <select
                  :value="selectedModuleId"
                  :disabled="busy || detectionCompleted"
                  @change="selectCandidate(($event.target as HTMLSelectElement).value)"
                >
                  <option
                    v-for="candidate in detection.candidates"
                    :key="candidate.module_id"
                    :value="candidate.module_id"
                  >
                    {{ candidate.module_name }} · {{ candidate.confidence }}%
                  </option>
                </select>
              </label>

              <div v-if="selectedCandidate.reasons.length > 0" class="detection-reasons">
                <span v-for="reason in selectedCandidate.reasons" :key="reason">{{ reason }}</span>
              </div>

              <div v-if="fileWarnings.length > 0" class="smart-warning-list" role="status">
                <strong>文件警告</strong>
                <p v-for="warning in fileWarnings" :key="warning">{{ warning }}</p>
              </div>
            </section>

            <section v-if="detection && selectedCandidate" class="smart-panel">
              <div class="smart-panel__header smart-panel__header--compact">
                <div>
                  <span class="smart-panel__eyebrow">人工确认</span>
                  <h3>文件角色</h3>
                </div>
                <span class="role-state" :class="{ 'role-state--ready': dispatchIssues.length === 0 }">
                  {{ dispatchIssues.length === 0 ? '角色完整' : `${dispatchIssues.length} 项待处理` }}
                </span>
              </div>

              <div class="smart-table-wrap">
                <table class="smart-table">
                  <thead>
                    <tr>
                      <th>文件名</th>
                      <th>识别角色</th>
                      <th>状态</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="file in detection.files" :key="file.file_id">
                      <td>
                        <strong>{{ file.filename }}</strong>
                        <small>{{ formatFileSize(file.size) }}</small>
                      </td>
                      <td>
                        <select
                          :value="fileRoleSelections[file.file_id]"
                          :disabled="busy || detectionCompleted || file.status === 'invalid'"
                          :aria-label="`${file.filename} 文件角色`"
                          @change="assignFileRole(file.file_id, ($event.target as HTMLSelectElement).value)"
                        >
                          <option value="" disabled>待确认</option>
                          <option :value="unusedSmartFileRole">不使用</option>
                          <option
                            v-for="role in selectedCandidate.roles"
                            :key="role.role_id"
                            :value="role.role_id"
                          >
                            {{ role.label }}{{ role.required ? '（必需）' : '' }}
                          </option>
                        </select>
                      </td>
                      <td>
                        <span class="file-state" :class="`file-state--${fileStateTone(file)}`">
                          {{ fileStateLabel(file) }}
                        </span>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </section>

            <section
              v-if="selectedCandidate && selectedCandidate.parameter_schema.length > 0"
              class="smart-panel"
            >
              <div class="smart-panel__header smart-panel__header--compact">
                <div>
                  <span class="smart-panel__eyebrow">处理参数</span>
                  <h3>业务条件</h3>
                </div>
              </div>
              <div class="smart-parameters">
                <label
                  v-for="parameter in selectedCandidate.parameter_schema"
                  :key="parameter.id"
                  class="smart-field"
                >
                  <span>{{ parameter.label }}{{ parameter.required ? '（必填）' : '' }}</span>
                  <select
                    v-if="parameter.type === 'select'"
                    v-model="parameterValues[parameter.id]"
                    :disabled="busy || detectionCompleted"
                  >
                    <option
                      v-for="option in parameter.options"
                      :key="option.value"
                      :value="option.value"
                    >
                      {{ option.label }}
                    </option>
                  </select>
                  <input
                    v-else
                    v-model="parameterValues[parameter.id]"
                    :type="parameter.type === 'date' ? 'date' : 'text'"
                    :disabled="busy || detectionCompleted"
                  >
                </label>
              </div>
            </section>

            <ResultSummary
              v-if="summaryItems.length > 0"
              :items="summaryItems"
              :status="success ? 'success' : 'error'"
              :warnings="historyWarnings"
            />
            <div v-if="canRetryArchive" class="smart-archive-actions">
              <button
                type="button"
                class="smart-archive-retry"
                :disabled="retryingArchive"
                @click="retryArchive"
              >
                {{ retryingArchive ? '正在重试...' : '重试归档' }}
              </button>
            </div>
          </template>
        </ExcelUploadSection>
      </div>

      <div class="jane-side">
        <FilePrecheckPanel :groups="precheckGroups" />
        <ProcessHistoryPanel :records="historyRecords" @clear="clearHistory" />
      </div>
    </div>
  </ExcelProcessPageShell>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

import { readErrorMessage } from '../../shared/api/backendClient'
import { formatFileSize, type FileGroupState } from '../../shared/files/fileGroups'
import {
  appendModuleHistory,
  clearModuleHistory,
  downloadCurrentProcessResult,
  loadModuleHistory,
  readProcessHistoryMetadata,
  readProcessOutputFilename,
  updateModuleHistoryRecord,
  type ProcessHistoryRecord,
  type ProcessSummaryItem,
} from '../../shared/process/processHistory'
import { useProcessHistoryResultPageLink } from '../../shared/process/useProcessHistoryResultPageLink'
import {
  ExcelProcessPageShell,
  ExcelResultNotice,
  ExcelUploadSection,
  type ExcelFileField,
  type ExcelNoticeTone,
  type ExcelPageStat,
  type ExcelToolbarAction,
} from '../../shared/ui/excel-process'
import FilePrecheckPanel from '../../shared/ui/FilePrecheckPanel.vue'
import ProcessHistoryPanel from '../../shared/ui/ProcessHistoryPanel.vue'
import ResultSummary from '../../shared/ui/ResultSummary.vue'
import {
  deleteExcelSmartDetection,
  detectExcelSmartBusiness,
  dispatchExcelSmartBusiness,
  getExcelSmartArchiveStatus,
  retryExcelSmartArchive,
  type ExcelSmartArchiveStatus,
  type ExcelSmartArchiveStatusResponse,
  type ExcelSmartCandidate,
  type ExcelSmartDetectionResponse,
  type ExcelSmartDispatchResponse,
  type ExcelSmartFile,
} from './excelSmartProcessApi'
import {
  buildInitialSmartFileRoleSelections,
  buildInitialSmartParameters,
  buildSmartDispatchIssues,
  buildSmartRoleAssignments,
  findSmartBusinessModule,
  getExcelSmartArchivePollDelay,
  isTerminalExcelSmartArchiveStatus,
  parsePendingExcelSmartArchiveJobs,
  removePendingExcelSmartArchiveJob,
  shouldClearPendingExcelSmartArchiveJob,
  smartBusinessModules,
  type PendingExcelSmartArchiveJob,
  upsertPendingExcelSmartArchiveJob,
  unusedSmartFileRole,
} from './excelSmartProcessModel'

type CurrentResultDownloadMetadata = ReturnType<typeof readProcessHistoryMetadata>

interface ArchivePollState {
  requestId: string
  historyModuleId: string
  startedAt: number
  generation: number
  timer: number | null
}

const pendingArchiveStorageKey = 'tos.excel-smart.pending-archive'
const archivePollingLimitMs = 30 * 60 * 1_000

const uploadedFiles = ref<File[]>([])
const detection = ref<ExcelSmartDetectionResponse | null>(null)
const preferredModuleId = ref('')
const selectedModuleId = ref('')
const fileRoleSelections = ref<Record<string, string>>({})
const parameterValues = ref<Record<string, string>>({})
const detecting = ref(false)
const processing = ref(false)
const detectionCompleted = ref(false)
const detectionSessionActive = ref(false)
const progress = ref(0)
const detectDurationMs = ref(0)
const message = ref('')
const noticeTone = ref<ExcelNoticeTone>('info')
const success = ref(false)
const resultFile = ref('')
const summaryItems = ref<ProcessSummaryItem[]>([])
const historyWarnings = ref<string[]>([])
const downloadError = ref('')
const currentResultDownload = ref<CurrentResultDownloadMetadata>({})
const historyRecords = ref<ProcessHistoryRecord[]>(loadSmartHistory())
const archiveJobId = ref('')
const archiveHistoryModuleId = ref('')
const archiveStatus = ref<ExcelSmartArchiveStatus | null>(null)
const archiveMessage = ref('')
const retryingArchive = ref(false)
const archivePollStates = new Map<string, ArchivePollState>()
let archivePollGeneration = 0

const busy = computed(() => detecting.value || processing.value)
const canRetryArchive = computed(() =>
  Boolean(archiveJobId.value)
  && !retryingArchive.value
  && (archiveStatus.value === 'failed' || archiveStatus.value === 'partial_failed'),
)
const selectedCandidate = computed<ExcelSmartCandidate | null>(() =>
  detection.value?.candidates.find(
    (candidate) => candidate.module_id === selectedModuleId.value,
  ) ?? null,
)
const selectedBusinessModule = computed(() =>
  findSmartBusinessModule(selectedModuleId.value),
)
const currentHistoryModuleId = computed(() =>
  selectedBusinessModule.value?.historyModuleId ?? '',
)
const dispatchIssues = computed(() => {
  if (!detection.value || !selectedCandidate.value) {
    return ['请先识别业务功能']
  }
  return buildSmartDispatchIssues(
    detection.value.files,
    selectedCandidate.value,
    fileRoleSelections.value,
    parameterValues.value,
  )
})
const canDispatch = computed(() =>
  Boolean(
    detection.value
    && selectedCandidate.value
    && dispatchIssues.value.length === 0
    && !busy.value
    && !detectionCompleted.value,
  ),
)
const confidenceLabel = computed(() => {
  if (selectedCandidate.value?.confidence_level === 'high') return '高置信度'
  if (selectedCandidate.value?.confidence_level === 'medium') return '中置信度'
  return '低置信度'
})
const fileWarnings = computed(() =>
  detection.value?.files.flatMap((file) =>
    file.warnings.map((warning) => `${file.filename}：${warning}`),
  ) ?? [],
)
const noticeMessage = computed(() => downloadError.value || message.value)

const uploadFields = computed<ExcelFileField[]>(() => [
  {
    id: 'business-files',
    label: '业务 Excel 文件',
    hint: '一次选择本次处理需要的全部文件，后台只读取 Sheet 和前 12 行进行识别',
    files: uploadedFiles.value,
    multiple: true,
    accept: '.xls,.xlsx,.xlsm',
    acceptLabel: '支持 .xls / .xlsx / .xlsm，最多 30 个',
  },
])

const precheckGroups = computed<FileGroupState[]>(() => {
  if (!detection.value || !selectedCandidate.value) {
    return [{
      label: '待识别 Excel',
      files: uploadedFiles.value,
      required: true,
      multiple: true,
    }]
  }
  const frontendFiles = frontendFilesById.value
  return selectedCandidate.value.roles.map((role) => ({
    label: role.label,
    files: Object.entries(fileRoleSelections.value)
      .filter(([, roleId]) => roleId === role.role_id)
      .flatMap(([fileId]) => frontendFiles[fileId] ? [frontendFiles[fileId]] : []),
    required: role.required,
    multiple: role.multiple,
    expectedCount: role.multiple ? undefined : 1,
  }))
})

const frontendFilesById = computed<Record<string, File>>(() =>
  Object.fromEntries(
    (detection.value?.files ?? []).flatMap((file, index) => {
      const frontendFile = uploadedFiles.value[index]
      return frontendFile ? [[file.file_id, frontendFile]] : []
    }),
  ),
)

const pageStats = computed<ExcelPageStat[]>(() => [
  {
    id: 'selected-files',
    label: '已选文件',
    value: uploadedFiles.value.length,
    icon: 'files',
    tone: 'blue',
  },
  {
    id: 'confidence',
    label: '识别置信度',
    value: selectedCandidate.value ? `${selectedCandidate.value.confidence}%` : '-',
    icon: 'shield-check',
    tone: 'green',
  },
  {
    id: 'detect-duration',
    label: '识别耗时',
    value: detectDurationMs.value > 0 ? formatDuration(detectDurationMs.value) : '-',
    icon: 'clock',
    tone: 'slate',
  },
])

const toolbarStatus = computed(() => {
  if (detecting.value) return '正在上传并识别文件'
  if (processing.value) return `正在执行 ${selectedCandidate.value?.module_name ?? '业务处理'}`
  if (detectionCompleted.value) return '处理完成，可下载结果或重新识别'
  if (selectedCandidate.value && dispatchIssues.value.length > 0) return dispatchIssues.value[0]
  if (selectedCandidate.value) return `已确认 ${selectedCandidate.value.module_name}`
  return '请上传本次业务所需的全部 Excel 文件'
})

const toolbarActions = computed<ExcelToolbarAction[]>(() => [
  {
    id: 'reset',
    label: '重置',
    icon: 'refresh-cw',
    disabled: busy.value,
    onClick: resetForm,
  },
  {
    id: 'download',
    label: '下载结果',
    icon: 'download',
    visible: success.value && Boolean(resultFile.value),
    onClick: downloadResult,
  },
  {
    id: 'download-history-result',
    label: '下载历史结果',
    icon: 'download-cloud',
    disabled: busy.value || !currentHistoryModuleId.value,
    title: historyResultToolbarTitle.value,
    onClick: openHistoryResultPage,
  },
  {
    id: 'detect',
    label: detecting.value ? '识别中...' : detection.value ? '重新识别' : '识别功能',
    icon: detecting.value ? 'loader' : 'file-search',
    primary: !detection.value,
    disabled: uploadedFiles.value.length === 0 || busy.value,
    onClick: detectBusiness,
  },
  {
    id: 'dispatch',
    label: processing.value ? '处理中...' : '开始处理',
    icon: processing.value ? 'loader' : 'play-circle',
    primary: true,
    visible: Boolean(detection.value),
    disabled: !canDispatch.value,
    onClick: dispatchBusiness,
  },
])

const {
  historyResultToolbarTitle,
  openHistoryResultPage,
} = useProcessHistoryResultPageLink({
  moduleId: currentHistoryModuleId,
  processing: busy,
})

onMounted(() => {
  const pendingJobs = loadPendingArchiveJobs()
  for (const [index, pendingJob] of pendingJobs.entries()) {
    startArchivePolling(
      pendingJob.requestId,
      pendingJob.historyModuleId,
      Date.now(),
      index === 0,
    )
  }
})

onBeforeUnmount(() => {
  stopArchivePolling()
})

function loadSmartHistory(): ProcessHistoryRecord[] {
  return smartBusinessModules
    .flatMap((module) => loadModuleHistory(module.historyModuleId))
    .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
    .slice(0, 20)
}

function updateUploadFiles(_fieldId: string, files: File[]): void {
  uploadedFiles.value = files.slice(0, 30)
  void clearDetectionSession()
  clearResultState()
  if (files.length > 30) {
    noticeTone.value = 'warning'
    message.value = '一次最多选择 30 个 Excel 文件，已保留前 30 个。'
  }
}

async function detectBusiness(): Promise<void> {
  if (uploadedFiles.value.length === 0) {
    showWarning('请先选择 Excel 文件。')
    return
  }
  await clearDetectionSession()
  clearResultState()
  detecting.value = true
  progress.value = 0
  const startedAt = Date.now()
  try {
    const response = await detectExcelSmartBusiness(
      uploadedFiles.value,
      (percentage) => {
        progress.value = percentage
      },
      { preferredModuleId: preferredModuleId.value || undefined },
    )
    detection.value = response
    detectionSessionActive.value = true
    detectionCompleted.value = false
    selectCandidate(response.selected_module_id)
    detectDurationMs.value = Date.now() - startedAt
    progress.value = 100
    const candidate = selectedCandidate.value
    noticeTone.value = candidate?.status === 'ready' ? 'success' : 'warning'
    message.value = candidate?.status === 'ready'
      ? `已识别为 ${candidate.module_name}，请确认文件角色和处理参数。`
      : '识别结果需要人工确认，请补齐角色或处理歧义文件。'
  } catch (error) {
    noticeTone.value = 'error'
    message.value = readErrorMessage(error, '文件识别失败，请检查 Excel 格式')
  } finally {
    detecting.value = false
  }
}

function selectCandidate(moduleId: string): void {
  const candidate = detection.value?.candidates.find((item) => item.module_id === moduleId)
  if (!candidate || !detection.value) return
  selectedModuleId.value = candidate.module_id
  fileRoleSelections.value = buildInitialSmartFileRoleSelections(detection.value.files, candidate)
  parameterValues.value = buildInitialSmartParameters(candidate, detection.value.files)
  clearResultState()
}

function assignFileRole(fileId: string, roleId: string): void {
  const candidate = selectedCandidate.value
  if (!candidate) return
  const role = candidate.roles.find((item) => item.role_id === roleId)
  const nextSelections = { ...fileRoleSelections.value }
  if (role && !role.multiple) {
    for (const [assignedFileId, assignedRoleId] of Object.entries(nextSelections)) {
      if (assignedFileId !== fileId && assignedRoleId === roleId) {
        nextSelections[assignedFileId] = unusedSmartFileRole
      }
    }
  }
  nextSelections[fileId] = roleId
  fileRoleSelections.value = nextSelections
  clearResultState()
}

async function dispatchBusiness(): Promise<void> {
  if (!detection.value || !selectedCandidate.value || !canDispatch.value) {
    showWarning(dispatchIssues.value[0] ?? '请先确认业务功能和文件角色。')
    return
  }
  const startedAt = Date.now()
  processing.value = true
  progress.value = 10
  clearResultState()
  try {
    const response = await dispatchExcelSmartBusiness({
      detection_id: detection.value.detection_id,
      module_id: selectedCandidate.value.module_id,
      role_assignments: buildSmartRoleAssignments(
        selectedCandidate.value,
        fileRoleSelections.value,
      ),
      parameters: { ...parameterValues.value },
    })
    progress.value = 100
    detectionCompleted.value = true
    detectionSessionActive.value = false
    success.value = response.success
    resultFile.value = readProcessOutputFilename(response)
    noticeTone.value = response.success ? 'success' : 'error'
    message.value = response.message
    archiveJobId.value = response.archive_job_id ?? ''
    archiveHistoryModuleId.value = selectedBusinessModule.value?.historyModuleId ?? ''
    archiveStatus.value = response.archive_status
    archiveMessage.value = response.archive_message
    summaryItems.value = buildResultSummary(response)
    recordHistory(response, 'success', response.duration_ms)
    if (
      response.archive_job_id
      && archiveHistoryModuleId.value
      && !isTerminalExcelSmartArchiveStatus(response.archive_status)
    ) {
      const archiveStartedAt = Date.now()
      savePendingArchiveJob(
        response.archive_job_id,
        archiveHistoryModuleId.value,
        archiveStartedAt,
      )
      startArchivePolling(
        response.archive_job_id,
        archiveHistoryModuleId.value,
        archiveStartedAt,
      )
    }
  } catch (error) {
    success.value = false
    noticeTone.value = 'error'
    message.value = readErrorMessage(error, '处理失败，请检查角色分配和业务文件')
    summaryItems.value = [{
      label: '处理状态',
      value: '失败',
      note: '检测会话已保留，可调整角色或参数后直接重试。',
    }]
    recordHistory(undefined, 'error', Date.now() - startedAt)
  } finally {
    processing.value = false
  }
}

function buildResultSummary(response: ExcelSmartDispatchResponse): ProcessSummaryItem[] {
  const timings = response.timings_ms
  const timingNote = [
    ['源文件暂存', timings.source_spool ?? timings.backup],
    ['业务处理', timings.dispatch],
    ['结果暂存', timings.result_spool ?? timings.archive],
  ]
    .filter((item): item is [string, number] => typeof item[1] === 'number')
    .map(([label, duration]) => `${label} ${formatDuration(duration)}`)
    .join('，')
  return [
    ...response.summary,
    {
      label: '总耗时',
      value: formatDuration(response.duration_ms),
      note: timingNote || undefined,
    },
    {
      label: '历史归档',
      value: archiveStatusLabel(response.archive_status),
      note: response.archive_message || undefined,
    },
  ]
}

function recordHistory(
  response: ExcelSmartDispatchResponse | undefined,
  status: 'success' | 'error',
  durationMs: number,
): void {
  const module = selectedBusinessModule.value
  if (!module) return
  const metadata = readProcessHistoryMetadata(response ?? {})
  currentResultDownload.value = metadata
  historyWarnings.value = metadata.historyWarnings ?? []
  appendModuleHistory({
    ...metadata,
    moduleId: module.historyModuleId,
    moduleName: module.moduleName,
    status,
    durationMs,
    message: message.value,
    inputFiles: serializeConfirmedFiles(),
    outputFile: response?.output_file ?? metadata.resultFile?.filename ?? '',
    summary: summaryItems.value,
  })
  historyRecords.value = loadSmartHistory()
}

function archiveStatusLabel(status: ExcelSmartArchiveStatus): string {
  const labels: Record<ExcelSmartArchiveStatus, string> = {
    queued: '排队中',
    processing: '归档中',
    retry_wait: '等待重试',
    waiting_config: '等待配置',
    completed: '已完成',
    partial_failed: '部分失败',
    failed: '失败',
  }
  return labels[status]
}

function updateArchiveSummary(status: ExcelSmartArchiveStatus, statusMessage: string): void {
  if (summaryItems.value.length === 0) return
  const nextItem: ProcessSummaryItem = {
    label: '历史归档',
    value: archiveStatusLabel(status),
    note: statusMessage || undefined,
  }
  const existingIndex = summaryItems.value.findIndex((item) => item.label === '历史归档')
  if (existingIndex < 0) {
    summaryItems.value = [...summaryItems.value, nextItem]
    return
  }
  const nextItems = [...summaryItems.value]
  nextItems[existingIndex] = nextItem
  summaryItems.value = nextItems
}

function applyArchiveStatus(
  statusResponse: ExcelSmartArchiveStatusResponse,
  historyModuleId: string,
): void {
  const metadata = readProcessHistoryMetadata(statusResponse)
  updateModuleHistoryRecord(historyModuleId, statusResponse.request_id, {
    ...(metadata.resultDownloadPath
      ? { resultDownloadPath: metadata.resultDownloadPath }
      : {}),
    ...(metadata.resultDownloadBackendTarget
      ? { resultDownloadBackendTarget: metadata.resultDownloadBackendTarget }
      : {}),
    ...(metadata.resultFile ? { resultFile: metadata.resultFile } : {}),
    historyWarnings: metadata.historyWarnings ?? [],
  })
  historyRecords.value = loadSmartHistory()

  if (archiveJobId.value !== statusResponse.request_id) return
  archiveStatus.value = statusResponse.status
  archiveMessage.value = statusResponse.message
  historyWarnings.value = statusResponse.history_warnings ?? []
  updateArchiveSummary(statusResponse.status, statusResponse.message)
  if (metadata.resultDownloadPath || metadata.resultFile) {
    currentResultDownload.value = {
      ...currentResultDownload.value,
      ...metadata,
    }
  }
}

function startArchivePolling(
  requestId: string,
  historyModuleId: string,
  startedAt: number = Date.now(),
  displayAsCurrent: boolean = true,
): void {
  stopArchivePolling(requestId)
  const generation = ++archivePollGeneration
  archivePollStates.set(requestId, {
    requestId,
    historyModuleId,
    startedAt,
    generation,
    timer: null,
  })
  if (displayAsCurrent) {
    archiveJobId.value = requestId
    archiveHistoryModuleId.value = historyModuleId
  }
  void pollArchiveStatus(requestId, generation)
}

async function pollArchiveStatus(requestId: string, generation: number): Promise<void> {
  const pollState = archivePollStates.get(requestId)
  if (!pollState || pollState.generation !== generation) return
  if (Date.now() - pollState.startedAt >= archivePollingLimitMs) {
    stopArchivePolling(requestId)
    return
  }
  try {
    const statusResponse = await getExcelSmartArchiveStatus(requestId)
    if (!isArchivePollActive(requestId, generation)) return
    applyArchiveStatus(statusResponse, pollState.historyModuleId)
    if (isTerminalExcelSmartArchiveStatus(statusResponse.status)) {
      if (shouldClearPendingExcelSmartArchiveJob(statusResponse.status)) {
        clearPendingArchiveJob(requestId)
      }
      stopArchivePolling(requestId)
      return
    }
  } catch {
    // 当前业务结果已可下载，状态查询失败只影响归档状态展示，下一轮继续尝试。
  }
  if (!isArchivePollActive(requestId, generation)) return
  const elapsedMs = Date.now() - pollState.startedAt
  pollState.timer = window.setTimeout(
    () => void pollArchiveStatus(requestId, generation),
    getExcelSmartArchivePollDelay(elapsedMs),
  )
}

function isArchivePollActive(requestId: string, generation: number): boolean {
  return archivePollStates.get(requestId)?.generation === generation
}

function stopArchivePolling(requestId?: string): void {
  const requestIds = requestId ? [requestId] : Array.from(archivePollStates.keys())
  for (const currentRequestId of requestIds) {
    const pollState = archivePollStates.get(currentRequestId)
    if (pollState?.timer !== null && pollState?.timer !== undefined) {
      window.clearTimeout(pollState.timer)
    }
    archivePollStates.delete(currentRequestId)
  }
}

async function retryArchive(): Promise<void> {
  if (!archiveJobId.value || retryingArchive.value) return
  retryingArchive.value = true
  try {
    const statusResponse = await retryExcelSmartArchive(archiveJobId.value)
    applyArchiveStatus(statusResponse, archiveHistoryModuleId.value)
    const archiveStartedAt = Date.now()
    savePendingArchiveJob(
      archiveJobId.value,
      archiveHistoryModuleId.value,
      archiveStartedAt,
    )
    startArchivePolling(
      archiveJobId.value,
      archiveHistoryModuleId.value,
      archiveStartedAt,
    )
  } catch (error) {
    historyWarnings.value = [readErrorMessage(error, '重试归档失败，请检查归档服务配置')]
  } finally {
    retryingArchive.value = false
  }
}

function savePendingArchiveJob(
  requestId: string,
  historyModuleId: string,
  startedAt: number,
): void {
  const nextJobs = upsertPendingExcelSmartArchiveJob(
    loadPendingArchiveJobs(),
    { requestId, historyModuleId, startedAt },
  )
  persistPendingArchiveJobs(nextJobs)
}

function loadPendingArchiveJobs(): PendingExcelSmartArchiveJob[] {
  return parsePendingExcelSmartArchiveJobs(
    window.localStorage.getItem(pendingArchiveStorageKey),
    smartBusinessModules.map((module) => module.historyModuleId),
  )
}

function clearPendingArchiveJob(requestId: string): void {
  persistPendingArchiveJobs(
    removePendingExcelSmartArchiveJob(loadPendingArchiveJobs(), requestId),
  )
}

function persistPendingArchiveJobs(jobs: readonly PendingExcelSmartArchiveJob[]): void {
  if (jobs.length === 0) {
    window.localStorage.removeItem(pendingArchiveStorageKey)
    return
  }
  window.localStorage.setItem(pendingArchiveStorageKey, JSON.stringify(jobs))
}

function serializeConfirmedFiles(): string[] {
  if (!detection.value || !selectedCandidate.value) return uploadedFiles.value.map((file) => file.name)
  const labels = Object.fromEntries(
    selectedCandidate.value.roles.map((role) => [role.role_id, role.label]),
  )
  return detection.value.files.map((file) => {
    const roleId = fileRoleSelections.value[file.file_id]
    const roleLabel = roleId === unusedSmartFileRole ? '不使用' : labels[roleId] || '待确认'
    return `${roleLabel}: ${file.filename}`
  })
}

async function downloadResult(): Promise<void> {
  downloadError.value = ''
  try {
    await downloadCurrentProcessResult({
      outputFile: resultFile.value,
      resultDownloadPath: currentResultDownload.value.resultDownloadPath,
      resultDownloadBackendTarget: currentResultDownload.value.resultDownloadBackendTarget,
      resultFile: currentResultDownload.value.resultFile,
      legacyDownloadPath: (filename) => `/api/excel-template-mapper/download/${encodeURIComponent(filename)}`,
      fallbackFilename: 'excel_smart_result.xlsx',
    })
  } catch (error) {
    downloadError.value = readErrorMessage(error, '下载结果失败，请稍后重试')
    noticeTone.value = 'error'
  }
}

async function resetForm(): Promise<void> {
  await clearDetectionSession()
  uploadedFiles.value = []
  detectDurationMs.value = 0
  progress.value = 0
  clearResultState()
}

async function clearDetectionSession(): Promise<void> {
  const detectionId = detection.value?.detection_id
  const shouldDeleteSession = detectionSessionActive.value
  detection.value = null
  detectionSessionActive.value = false
  selectedModuleId.value = ''
  fileRoleSelections.value = {}
  parameterValues.value = {}
  detectionCompleted.value = false
  if (!detectionId || !shouldDeleteSession) return
  try {
    await deleteExcelSmartDetection(detectionId)
  } catch {
    // 已执行成功或已过期的会话可能不存在，不阻断重置和重新识别。
  }
}

function clearResultState(): void {
  message.value = ''
  downloadError.value = ''
  success.value = false
  resultFile.value = ''
  summaryItems.value = []
  historyWarnings.value = []
  currentResultDownload.value = {}
  archiveJobId.value = ''
  archiveHistoryModuleId.value = ''
  archiveStatus.value = null
  archiveMessage.value = ''
  retryingArchive.value = false
}

function clearHistory(): void {
  for (const module of smartBusinessModules) {
    clearModuleHistory(module.historyModuleId)
  }
  historyRecords.value = []
}

function showWarning(nextMessage: string): void {
  noticeTone.value = 'warning'
  message.value = nextMessage
  downloadError.value = ''
}

function fileStateLabel(file: ExcelSmartFile): string {
  if (file.status === 'invalid') return '文件无效'
  const roleId = fileRoleSelections.value[file.file_id]
  if (!roleId) return '待确认'
  if (roleId === unusedSmartFileRole) return '不使用'
  return '已确认'
}

function fileStateTone(file: ExcelSmartFile): 'ready' | 'warning' | 'error' | 'unused' {
  if (file.status === 'invalid') return 'error'
  const roleId = fileRoleSelections.value[file.file_id]
  if (!roleId) return 'warning'
  if (roleId === unusedSmartFileRole) return 'unused'
  return 'ready'
}

function formatDuration(durationMs: number): string {
  if (durationMs < 1000) return `${durationMs} ms`
  return `${(durationMs / 1000).toFixed(1)} 秒`
}
</script>

<style scoped>
.smart-panel {
  display: grid;
  gap: 16px;
  margin-top: 16px;
  padding: 18px;
  background: #ffffff;
  border: 1px solid #dce5ec;
  border-radius: 8px;
}

.smart-panel__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.smart-panel__header--compact {
  align-items: flex-end;
}

.smart-panel__header h3,
.smart-panel__header p {
  margin: 0;
}

.smart-panel__header h3 {
  margin-top: 3px;
  color: #172033;
  font-size: 17px;
}

.smart-panel__eyebrow {
  color: #64748b;
  font-size: 12px;
  font-weight: 700;
}

.confidence-badge,
.role-state,
.file-state {
  display: inline-flex;
  align-items: center;
  min-height: 28px;
  padding: 0 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 700;
  white-space: nowrap;
}

.confidence-badge--high,
.role-state--ready,
.file-state--ready {
  color: #047857;
  background: #ecfdf5;
  border: 1px solid #a7f3d0;
}

.confidence-badge--medium,
.role-state,
.file-state--warning {
  color: #a16207;
  background: #fffbeb;
  border: 1px solid #fde68a;
}

.confidence-badge--low,
.file-state--error {
  color: #b91c1c;
  background: #fef2f2;
  border: 1px solid #fecaca;
}

.file-state--unused {
  color: #475569;
  background: #f1f5f9;
  border: 1px solid #cbd5e1;
}

.smart-field {
  display: grid;
  gap: 7px;
  min-width: 0;
}

.smart-field > span {
  color: #475569;
  font-size: 13px;
  font-weight: 600;
}

.smart-field input,
.smart-field select,
.smart-table select {
  width: 100%;
  min-height: 38px;
  box-sizing: border-box;
  padding: 0 10px;
  color: #172033;
  background: #ffffff;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
  font-size: 14px;
}

.smart-field--module {
  max-width: 520px;
}

.detection-reasons {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.detection-reasons span {
  padding: 5px 9px;
  color: #0f766e;
  background: #f0fdfa;
  border: 1px solid #99f6e4;
  border-radius: 999px;
  font-size: 12px;
}

.smart-warning-list {
  padding: 12px 14px;
  color: #92400e;
  background: #fffbeb;
  border: 1px solid #fde68a;
  border-radius: 6px;
}

.smart-warning-list strong,
.smart-warning-list p {
  margin: 0;
  font-size: 13px;
}

.smart-warning-list p {
  margin-top: 4px;
}

.smart-table-wrap {
  max-width: 100%;
  overflow-x: auto;
}

.smart-table {
  width: 100%;
  min-width: 650px;
  border-collapse: collapse;
  table-layout: fixed;
}

.smart-table th,
.smart-table td {
  padding: 10px 8px;
  text-align: left;
  vertical-align: middle;
  border-bottom: 1px solid #e5e7eb;
}

.smart-table th {
  color: #64748b;
  font-size: 12px;
}

.smart-table th:first-child {
  width: 42%;
}

.smart-table th:nth-child(2) {
  width: 36%;
}

.smart-table td strong,
.smart-table td small {
  display: block;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.smart-table td strong {
  color: #1e293b;
  font-size: 13px;
}

.smart-table td small {
  margin-top: 3px;
  color: #94a3b8;
  font-size: 12px;
}

.smart-parameters {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}

.smart-archive-actions {
  display: flex;
  justify-content: flex-end;
}

.smart-archive-retry {
  min-height: 36px;
  padding: 0 14px;
  border: 1px solid #0f766e;
  border-radius: 6px;
  color: #0f766e;
  background: #fff;
  cursor: pointer;
  font: inherit;
}

.smart-archive-retry:disabled {
  cursor: wait;
  opacity: 0.55;
}

:deep(.jane-alert p) {
  min-width: 0;
  overflow-wrap: anywhere;
}

@media (max-width: 920px) {
  .smart-parameters {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 600px) {
  .smart-panel {
    padding: 14px;
  }

  .smart-panel__header {
    align-items: flex-start;
    flex-direction: column;
  }

  .smart-field--module {
    max-width: none;
  }
}
</style>
