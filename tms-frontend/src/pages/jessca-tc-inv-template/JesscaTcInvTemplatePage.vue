<template>
  <ExcelProcessPageShell
    title="TC INV 生成 TMS Invoice"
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
          badge="1 个必传"
          @update:files="updateUploadFiles"
        >
          <ResultSummary
            v-if="summaryItems.length > 0"
            :items="summaryItems"
            :status="success ? 'success' : 'error'"
            :warnings="resultWarnings"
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
import { readProcessOutputFilename, type ProcessSummaryItem } from '../../shared/process/processHistory'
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
import { processJesscaTcInvTemplate } from './jesscaTcInvTemplateApi'
import {
  buildJesscaTcInvTemplateSummary,
  jesscaTcInvTemplateModuleId,
  jesscaTcInvTemplateModuleName,
} from './jesscaTcInvTemplateModel'

const tcInvoiceFiles = ref<File[]>([])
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
  historyWarnings: resultWarnings,
  historyRecords,
  historyResultToolbarTitle,
  openHistoryResultPage,
  resetResultTracking,
  downloadCurrentResult,
  recordHistory,
  clearHistory,
} = useExcelProcessHistory({
  moduleId: jesscaTcInvTemplateModuleId,
  moduleName: jesscaTcInvTemplateModuleName,
  processing,
  legacyDownloadPath: (filename) => `/api/jessca/download/${encodeURIComponent(filename)}`,
  fallbackFilename: 'tms_invoice.xlsx',
  defaultSuccessMessage: '生成完成',
  defaultErrorMessage: '生成失败',
})

const uploadFields = computed<ExcelFileField[]>(() => [
  {
    id: 'tc-invoice',
    label: 'TC INV PDF',
    files: tcInvoiceFiles.value,
    expectedCount: 1,
    accept: '.pdf',
    acceptLabel: '支持 .pdf',
  },
])

const fileGroups = computed(() => buildExcelFileGroups(uploadFields.value))
const canProcess = computed(() => areRequiredFilesReady(fileGroups.value))
const selectedFileCount = computed(() => tcInvoiceFiles.value.length)

const pageStats = computed<ExcelPageStat[]>(() => [
  {
    id: 'selected-files',
    label: '已选文件',
    value: selectedFileCount.value,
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
  () => `${text('当前已选')} ${selectedFileCount.value} ${text('个 TC INV PDF')}`,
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
    label: processing.value ? '生成中...' : '开始生成',
    icon: processing.value ? 'loader' : 'play-circle',
    primary: true,
    disabled: !canProcess.value || processing.value,
    onClick: startProcess,
  },
])

const noticeMessage = computed(() => downloadError.value || message.value)

function updateUploadFiles(fieldId: string, files: File[]): void {
  if (fieldId === 'tc-invoice') {
    tcInvoiceFiles.value = files
  }
}

async function startProcess(): Promise<void> {
  const tcInvoiceFile = tcInvoiceFiles.value[0]

  if (!canProcess.value || !tcInvoiceFile) {
    messageTone.value = 'warning'
    message.value = '请先上传 1 个 TC INV PDF，再开始生成。'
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
    const response = await processJesscaTcInvTemplate(
      { tcInvoiceFile },
      (nextProgress) => {
        progress.value = nextProgress
      },
    )

    success.value = response.success
    resultFile.value = readProcessOutputFilename(response)
    messageTone.value = response.success ? 'success' : 'error'
    message.value = response.error ? `${response.message} - ${response.error}` : response.message
    summaryItems.value = buildJesscaTcInvTemplateSummary(response)
    recordHistory({
      status: response.success ? 'success' : 'error',
      startedAt,
      inputFiles,
      metadata: response,
      visibleWarnings: response.warnings ?? [],
      message: message.value,
      outputFile: resultFile.value,
      summary: summaryItems.value,
    })
  } catch (error) {
    success.value = false
    messageTone.value = 'error'
    message.value = readErrorMessage(error, '生成失败，请重试')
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
  tcInvoiceFiles.value = []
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
