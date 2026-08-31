<template>
  <ExcelProcessPageShell
    title="Invoice 核对"
    :stats="pageStats"
    :toolbar-status="toolbarStatus"
    :actions="toolbarActions"
  >
    <ExcelResultNotice
      :visible="Boolean(noticeMessage)"
      :tone="messageTone"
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
          <ResultSummary
            v-if="summaryItems.length > 0"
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
import { useAppLanguage } from '../../shared/i18n/appLanguage'
import {
  readProcessOutputFilename,
  type ProcessSummaryItem,
} from '../../shared/process/processHistory'
import {
  buildExcelFileGroups,
  ExcelProcessPageShell,
  ExcelResultNotice,
  ExcelUploadSection,
  useExcelProcessHistory,
  type ExcelFileField,
  type ExcelNoticeTone,
  type ExcelPageStat,
  type ExcelToolbarAction,
} from '../../shared/ui/excel-process'
import FilePrecheckPanel from '../../shared/ui/FilePrecheckPanel.vue'
import ProcessHistoryPanel from '../../shared/ui/ProcessHistoryPanel.vue'
import ResultSummary from '../../shared/ui/ResultSummary.vue'
import { processJesscaFiles } from './jesscaApi'
import { buildJesscaSummary, jesscaModuleId, jesscaModuleName } from './jesscaModel'

const invoiceFiles = ref<File[]>([])
const referenceFiles = ref<File[]>([])
const supportingPdfFiles = ref<File[]>([])
const processing = ref(false)
const progress = ref(0)
const message = ref('')
const success = ref(false)
const resultFile = ref('')
const summaryItems = ref<ProcessSummaryItem[]>([])
const messageTone = ref<ExcelNoticeTone>('info')
const { text } = useAppLanguage()

const {
  downloadError,
  historyWarnings,
  historyRecords,
  historyResultToolbarTitle,
  openHistoryResultPage,
  resetResultTracking,
  downloadCurrentResult,
  recordHistory,
  clearHistory,
} = useExcelProcessHistory({
  moduleId: jesscaModuleId,
  moduleName: jesscaModuleName,
  processing,
  legacyDownloadPath: (filename) => `/api/jessca/download/${encodeURIComponent(filename)}`,
  fallbackFilename: 'jessca_result.xlsx',
})

const uploadFields = computed<ExcelFileField[]>(() => [
  {
    id: 'invoice',
    label: '发票文件（可多选）',
    files: invoiceFiles.value,
    multiple: true,
    accept: '.xls,.xlsx,.xlsm',
    acceptLabel: '支持 .xls / .xlsx / .xlsm',
  },
  {
    id: 'reference',
    label: '参考表文件',
    files: referenceFiles.value,
    expectedCount: 1,
    accept: '.xls,.xlsx,.xlsm',
    acceptLabel: '支持 .xls / .xlsx / .xlsm',
  },
  {
    id: 'supporting-pdf',
    label: 'TC INV / Packing List PDF（可多选）',
    files: supportingPdfFiles.value,
    multiple: true,
    required: false,
    accept: '.pdf',
    acceptLabel: '支持 .pdf',
  },
])

const fileGroups = computed(() => buildExcelFileGroups(uploadFields.value))
const canProcess = computed(() => areRequiredFilesReady(fileGroups.value))
const readyGroupCount = computed(
  () => fileGroups.value.filter((group) => group.required && group.files.length > 0).length,
)
const totalSelectedCount = computed(
  () => invoiceFiles.value.length + referenceFiles.value.length + supportingPdfFiles.value.length,
)

const pageStats = computed<ExcelPageStat[]>(() => [
  {
    id: 'selected-files',
    label: '已选文件',
    value: totalSelectedCount.value,
    icon: 'files',
    tone: 'blue',
  },
  {
    id: 'history-records',
    label: '处理记录',
    value: historyRecords.value.length,
    icon: 'clock',
    tone: 'slate',
  },
])

const toolbarStatus = computed(
  () => `${text('已就绪')} ${readyGroupCount.value}/2 ${text('组文件')}，${text('当前共')} ${totalSelectedCount.value} ${text('个文件')}`,
)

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
    label: processing.value ? '核对中...' : '开始核对',
    icon: processing.value ? 'loader' : 'play-circle',
    primary: true,
    disabled: !canProcess.value || processing.value,
    onClick: startProcess,
  },
])

const noticeMessage = computed(() => downloadError.value || message.value)

function updateUploadFiles(fieldId: string, files: File[]): void {
  if (fieldId === 'invoice') {
    invoiceFiles.value = files
    return
  }

  if (fieldId === 'reference') {
    referenceFiles.value = files
    return
  }

  if (fieldId === 'supporting-pdf') {
    supportingPdfFiles.value = files
  }
}

async function startProcess(): Promise<void> {
  if (!canProcess.value || !referenceFiles.value[0]) {
    messageTone.value = 'warning'
    message.value = '请先补齐必传文件，再开始核对。'
    success.value = false
    resetResultTracking()
    return
  }

  const startedAt = Date.now()
  const inputFiles = serializeInputFiles(fileGroups.value)

  processing.value = true
  progress.value = 0
  message.value = ''
  success.value = false
  resultFile.value = ''
  summaryItems.value = []
  resetResultTracking()

  try {
    const response = await processJesscaFiles(
      {
        invoiceFiles: invoiceFiles.value,
        referenceFile: referenceFiles.value[0],
        supportingPdfFiles: supportingPdfFiles.value,
      },
      (nextProgress) => {
        progress.value = nextProgress
      },
    )

    success.value = response.success
    resultFile.value = readProcessOutputFilename(response)
    messageTone.value = response.success ? 'success' : 'error'
    message.value = response.error ? `${response.message} - ${response.error}` : response.message
    summaryItems.value = buildJesscaSummary(
      response,
      invoiceFiles.value.length,
      supportingPdfFiles.value.length,
    )
    recordHistory({
      status: response.success ? 'success' : 'error',
      startedAt,
      inputFiles,
      metadata: response,
      message: message.value,
      outputFile: resultFile.value,
      summary: summaryItems.value,
    })
  } catch (error) {
    success.value = false
    messageTone.value = 'error'
    message.value = readErrorMessage(error, '处理失败，请重试')
    summaryItems.value = [
      {
        label: '处理状态',
        value: '失败',
        note: '可导出诊断包发给开发排查',
      },
    ]
    recordHistory({
      status: 'error',
      startedAt,
      inputFiles,
      message: message.value,
      outputFile: resultFile.value,
      summary: summaryItems.value,
    })
  } finally {
    processing.value = false
  }
}

async function downloadResult(): Promise<void> {
  const downloaded = await downloadCurrentResult(resultFile.value)
  if (!downloaded) {
    messageTone.value = 'error'
  }
}

function resetForm(): void {
  invoiceFiles.value = []
  referenceFiles.value = []
  supportingPdfFiles.value = []
  processing.value = false
  progress.value = 0
  message.value = ''
  success.value = false
  resultFile.value = ''
  summaryItems.value = []
  messageTone.value = 'info'
  resetResultTracking()
}
</script>

<style lang="scss">
@use '../../shared/styles/jane-page.scss';
</style>
