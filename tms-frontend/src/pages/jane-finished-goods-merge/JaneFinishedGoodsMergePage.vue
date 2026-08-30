<template>
  <ExcelProcessPageShell
    title="成品表合并"
    subtitle="原成品表 + 新下单部分表 -> 更新 Summary 和款式 Sheet"
    :stats="pageStats"
    :toolbar-status="toolbarStatus"
    :actions="toolbarActions"
  >
    <ExcelResultNotice
      :visible="Boolean(noticeMessage)"
      :tone="resultNoticeTone"
      :message="noticeMessage"
    />

    <div class="jane-grid">
      <div class="jane-main">
        <ExcelUploadSection
          :fields="uploadFields"
          :processing="processing"
          :progress="progress"
          badge="2 组必传"
          @update:files="updateUploadFiles"
        >
          <template #after-fields>
            <label class="jane-finished-goods-date">
              <span class="jane-finished-goods-date__label">
                <AppIcon name="calendar" />
                {{ text('下单日期（可选）') }}
              </span>
              <input
                v-model="orderDate"
                type="date"
                :disabled="processing"
                :aria-label="text('下单日期')"
              />
              <small>{{ text('不填写时后端使用系统当天日期生成日期列') }}</small>
            </label>
          </template>

          <ResultSummary
            :items="summaryItems"
            :status="success ? 'success' : 'error'"
            :warnings="historyWarnings"
          />
        </ExcelUploadSection>
      </div>

      <div class="jane-side">
        <FilePrecheckPanel :groups="fileGroups" />
        <ProcessHistoryPanel :records="historyRecords" @clear="clearHistory" />
      </div>
    </div>
  </ExcelProcessPageShell>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'

import { readErrorMessage } from '../../shared/api/backendClient'
import {
  areRequiredFilesReady,
  serializeInputFiles,
} from '../../shared/files/fileGroups'
import {
  EXCEL_ACCEPT_ALL_FORMATS,
  EXCEL_ACCEPT_ALL_FORMATS_LABEL,
} from '../../shared/files/excelFormats'
import { useAppLanguage } from '../../shared/i18n/appLanguage'
import {
  appendModuleHistory,
  clearModuleHistory,
  downloadCurrentProcessResult,
  loadModuleHistory,
  readProcessHistoryMetadata,
  readProcessOutputFilename,
  type BackendProcessHistoryMetadata,
  type ProcessHistoryRecord,
  type ProcessHistoryStatus,
  type ProcessSummaryItem,
} from '../../shared/process/processHistory'
import { useProcessHistoryResultPageLink } from '../../shared/process/useProcessHistoryResultPageLink'
import AppIcon from '../../shared/ui/AppIcon.vue'
import FilePrecheckPanel from '../../shared/ui/FilePrecheckPanel.vue'
import ProcessHistoryPanel from '../../shared/ui/ProcessHistoryPanel.vue'
import ResultSummary from '../../shared/ui/ResultSummary.vue'
import {
  buildExcelFileGroups,
  ExcelProcessPageShell,
  ExcelResultNotice,
  ExcelUploadSection,
  type ExcelFileField,
  type ExcelNoticeTone,
  type ExcelPageStat,
  type ExcelToolbarAction,
} from '../../shared/ui/excel-process'
import { processJaneFinishedGoodsMergeFiles } from './janeFinishedGoodsMergeApi'
import {
  buildJaneFinishedGoodsMergeSummary,
  janeFinishedGoodsMergeModuleId,
  janeFinishedGoodsMergeModuleName,
} from './janeFinishedGoodsMergeModel'

type CurrentResultDownloadMetadata = ReturnType<typeof readProcessHistoryMetadata>

const originalFiles = ref<File[]>([])
const newOrderFiles = ref<File[]>([])
const orderDate = ref('')
const processing = ref(false)
const progress = ref(0)
const message = ref('')
const success = ref(false)
const resultFile = ref('')
const summaryItems = ref<ProcessSummaryItem[]>([])
const historyWarnings = ref<string[]>([])
const downloadError = ref('')
const currentResultDownload = ref<CurrentResultDownloadMetadata>({})
const historyRecords = ref<ProcessHistoryRecord[]>(
  loadModuleHistory(janeFinishedGoodsMergeModuleId),
)
const { text } = useAppLanguage()

const {
  historyResultToolbarTitle,
  openHistoryResultPage,
} = useProcessHistoryResultPageLink({
  moduleId: janeFinishedGoodsMergeModuleId,
  processing,
})

const uploadFields = computed<ExcelFileField[]>(() => [
  {
    id: 'original',
    label: '原成品表',
    files: originalFiles.value,
    hint: '上传 1 个原始成品表 Excel 文件',
    accept: EXCEL_ACCEPT_ALL_FORMATS,
    acceptLabel: EXCEL_ACCEPT_ALL_FORMATS_LABEL,
    expectedCount: 1,
  },
  {
    id: 'new-order',
    label: '新下单部分表',
    files: newOrderFiles.value,
    hint: '上传 1 个新下单部分 Excel 文件',
    accept: EXCEL_ACCEPT_ALL_FORMATS,
    acceptLabel: EXCEL_ACCEPT_ALL_FORMATS_LABEL,
    expectedCount: 1,
  },
])

const fileGroups = computed(() => buildExcelFileGroups(uploadFields.value))
const canProcess = computed(() => areRequiredFilesReady(fileGroups.value))
const totalFiles = computed(() => originalFiles.value.length + newOrderFiles.value.length)
const orderDateLabel = computed(() => orderDate.value.trim() || text('系统当天日期'))
const pageStats = computed<ExcelPageStat[]>(() => [
  {
    id: 'selected-files',
    label: '已选文件',
    value: totalFiles.value,
    icon: 'files',
    tone: 'blue',
  },
  {
    id: 'order-date',
    label: '下单日期',
    value: orderDateLabel.value,
    icon: 'calendar',
    tone: 'teal',
  },
  {
    id: 'history-records',
    label: '处理记录',
    value: historyRecords.value.length,
    icon: 'clock',
    tone: 'slate',
  },
])
const toolbarStatus = computed(() => {
  const readyCount = fileGroups.value.filter((group) => group.files.length > 0).length
  return `${text('已就绪')} ${readyCount}/2 ${text('组文件')}，${text('当前共')} ${totalFiles.value} ${text('个文件')}，${text('下单日期')} ${orderDateLabel.value}`
})
const toolbarActions = computed<ExcelToolbarAction[]>(() => [
  {
    id: 'reset',
    label: '重置',
    icon: 'refresh-cw',
    disabled: processing.value,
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
    disabled: processing.value,
    title: historyResultToolbarTitle.value,
    onClick: openHistoryResultPage,
  },
  {
    id: 'process',
    label: processing.value ? '处理中...' : '开始处理',
    icon: processing.value ? 'loader' : 'play-circle',
    primary: true,
    disabled: !canProcess.value || processing.value,
    onClick: startProcess,
  },
])
const noticeMessage = computed(() => downloadError.value || message.value)
const resultNoticeTone = computed<ExcelNoticeTone>(() => {
  if (downloadError.value) return 'error'
  return success.value ? 'success' : 'error'
})

function updateUploadFiles(fieldId: string, files: File[]): void {
  if (fieldId === 'original') {
    originalFiles.value = files
    return
  }

  if (fieldId === 'new-order') {
    newOrderFiles.value = files
  }
}

async function startProcess(): Promise<void> {
  const originalFile = originalFiles.value[0]
  const newOrderFile = newOrderFiles.value[0]
  if (!canProcess.value || !originalFile || !newOrderFile) {
    message.value = '请先按预检查提示补齐文件'
    success.value = false
    downloadError.value = ''
    currentResultDownload.value = {}
    historyWarnings.value = []
    return
  }

  const startedAt = Date.now()
  const inputFiles = serializeInputFiles(fileGroups.value)

  processing.value = true
  progress.value = 0
  message.value = ''
  downloadError.value = ''
  success.value = false
  resultFile.value = ''
  currentResultDownload.value = {}
  summaryItems.value = []
  historyWarnings.value = []

  try {
    const response = await processJaneFinishedGoodsMergeFiles(
      {
        originalFile,
        newOrderFile,
        orderDate: orderDate.value,
      },
      (nextProgress) => {
        progress.value = nextProgress
      },
    )

    success.value = response.success
    resultFile.value = readProcessOutputFilename(response)
    message.value = response.error
      ? `${response.message} - ${response.error}`
      : response.message
    summaryItems.value = buildJaneFinishedGoodsMergeSummary(response, {
      originalFileCount: originalFiles.value.length,
      newOrderFileCount: newOrderFiles.value.length,
      orderDate: orderDate.value,
    })
    recordHistory(response.success ? 'success' : 'error', startedAt, inputFiles, response)
  } catch (error) {
    success.value = false
    message.value = readErrorMessage(error, '处理失败，请重试')
    summaryItems.value = [
      {
        label: '处理状态',
        value: '失败',
        note: '可导出诊断包发给开发排查',
      },
    ]
    recordHistory('error', startedAt, inputFiles)
  } finally {
    processing.value = false
  }
}

async function downloadResult(): Promise<void> {
  downloadError.value = ''

  try {
    await downloadCurrentProcessResult({
      outputFile: resultFile.value,
      resultDownloadPath: currentResultDownload.value.resultDownloadPath,
      resultDownloadBackendTarget: currentResultDownload.value.resultDownloadBackendTarget,
      resultFile: currentResultDownload.value.resultFile,
      legacyDownloadPath: (filename) => `/api/jane-finished-goods-merge/download/${encodeURIComponent(filename)}`,
      fallbackFilename: 'jane_finished_goods_merge.xlsx',
    })
  } catch (error) {
    downloadError.value = readErrorMessage(error, '下载结果失败，请稍后重试')
  }
}

function resetForm(): void {
  originalFiles.value = []
  newOrderFiles.value = []
  orderDate.value = ''
  processing.value = false
  progress.value = 0
  message.value = ''
  downloadError.value = ''
  success.value = false
  resultFile.value = ''
  currentResultDownload.value = {}
  summaryItems.value = []
  historyWarnings.value = []
}

function recordHistory(
  status: ProcessHistoryStatus,
  startedAt: number,
  inputFiles: string[],
  metadata: BackendProcessHistoryMetadata = {},
): void {
  const historyMetadata = readProcessHistoryMetadata(metadata)
  currentResultDownload.value = historyMetadata
  historyWarnings.value = historyMetadata.historyWarnings ?? []
  historyRecords.value = appendModuleHistory({
    ...historyMetadata,
    moduleId: janeFinishedGoodsMergeModuleId,
    moduleName: janeFinishedGoodsMergeModuleName,
    status,
    durationMs: Date.now() - startedAt,
    message: message.value || (status === 'success' ? '处理完成' : '处理失败'),
    inputFiles,
    outputFile: resultFile.value,
    summary: summaryItems.value,
  })
}

function clearHistory(): void {
  clearModuleHistory(janeFinishedGoodsMergeModuleId)
  historyRecords.value = []
}
</script>

<style lang="scss">
@use '../../shared/styles/jane-page.scss';

.jane-finished-goods-date {
  display: grid;
  gap: 8px;
  max-width: 360px;
  margin-top: 16px;
}

.jane-finished-goods-date__label {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: #475569;
  font-size: 13px;
  font-weight: 700;
}

.jane-finished-goods-date__label .app-icon {
  width: 16px;
  height: 16px;
  color: #0d9488;
}

.jane-finished-goods-date input {
  width: 100%;
  min-height: 42px;
  padding: 0 14px;
  color: #0f172a;
  background: #ffffff;
  border: 1px solid #d8e2ec;
  border-radius: 10px;
  font-size: 14px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.jane-finished-goods-date input:focus {
  outline: none;
  border-color: #14b8a6;
  box-shadow: 0 0 0 3px rgba(20, 184, 166, 0.14);
}

.jane-finished-goods-date small {
  color: #64748b;
  font-size: 12px;
  line-height: 1.5;
}

@media (max-width: 760px) {
  .jane-finished-goods-date {
    max-width: none;
  }
}
</style>
