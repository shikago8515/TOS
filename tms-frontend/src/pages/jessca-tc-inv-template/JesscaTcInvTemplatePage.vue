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
          <JesscaTcInvTemplateResultList
            :items="resultItems"
            :disabled="processing"
            @download="downloadResult"
            @retry="retryResult"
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
import { areRequiredFilesReady } from '../../shared/files/fileGroups'
import { useAppLanguage } from '../../shared/i18n/appLanguage'
import {
  downloadCurrentProcessResult,
  readProcessHistoryMetadata,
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
import {
  processJesscaTcInvTemplate,
  type JesscaTcInvTemplateResponse,
} from './jesscaTcInvTemplateApi'
import {
  createJesscaTcInvTemplateBatch,
  getJesscaTcInvTemplateBatchSummary,
  runJesscaTcInvTemplateBatch,
  type JesscaTcInvTemplateBatch,
  type JesscaTcInvTemplateBatchItem,
} from './jesscaTcInvTemplateBatch'
import {
  buildJesscaTcInvTemplateSummary,
  jesscaTcInvTemplateModuleId,
  jesscaTcInvTemplateModuleName,
} from './jesscaTcInvTemplateModel'
import JesscaTcInvTemplateResultList from './JesscaTcInvTemplateResultList.vue'

const tcInvoiceFiles = ref<File[]>([])
const processing = ref(false)
const message = ref('')
const downloadError = ref('')
const messageTone = ref<ExcelNoticeTone>('info')
const batch = ref<JesscaTcInvTemplateBatch<JesscaTcInvTemplateResponse>>(
  createJesscaTcInvTemplateBatch<JesscaTcInvTemplateResponse>([]),
)
const { text } = useAppLanguage()

const {
  historyRecords,
  historyResultToolbarTitle,
  openHistoryResultPage,
  resetResultTracking,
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
    label: 'TC INV PDF（可多选）',
    files: tcInvoiceFiles.value,
    multiple: true,
    accept: '.pdf',
    acceptLabel: '支持 .pdf，最多 20 个',
  },
])

const fileGroups = computed(() => buildExcelFileGroups(uploadFields.value))
const canProcess = computed(() => areRequiredFilesReady(fileGroups.value))
const selectedFileCount = computed(() => tcInvoiceFiles.value.length)
const batchSummary = computed(() => getJesscaTcInvTemplateBatchSummary(batch.value))
const progress = computed(() => batchSummary.value.progress)
const resultItems = computed(() => batch.value.items.map((item) => {
  const response = item.response
  const historyMetadata = response ? readProcessHistoryMetadata(response) : {}
  return {
    id: item.id,
    inputFilename: item.file.name,
    status: item.status,
    invoiceNumber: response?.invoice_number ?? '',
    outputFilename: response ? readProcessOutputFilename(response) : '',
    message: item.message ?? '',
    warnings: [
      ...(response?.warnings ?? []),
      ...(historyMetadata.historyWarnings ?? []),
    ],
  }
}))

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

const toolbarStatus = computed(() => {
  const selectedText = `${text('当前已选')} ${selectedFileCount.value} ${text('个 TC INV PDF')}`
  if (batchSummary.value.status === 'idle') return selectedText

  return [
    selectedText,
    `${text('已完成')} ${batchSummary.value.completed}/${batchSummary.value.total}`,
    `${text('成功')} ${batchSummary.value.succeeded}`,
    `${text('失败')} ${batchSummary.value.failed}`,
  ].join(' · ')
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
  if (fieldId !== 'tc-invoice' || processing.value) return

  const nextBatch = createJesscaTcInvTemplateBatch<JesscaTcInvTemplateResponse>(files)
  tcInvoiceFiles.value = nextBatch.items.map((item) => item.file)
  batch.value = nextBatch
  downloadError.value = ''
  resetResultTracking()

  if (nextBatch.overflowCount > 0) {
    messageTone.value = 'warning'
    message.value = `一次最多选择 20 个 TC INV PDF，已忽略其余 ${nextBatch.overflowCount} 个。`
  } else {
    messageTone.value = 'info'
    message.value = ''
  }
}

async function startProcess(): Promise<void> {
  if (!canProcess.value || tcInvoiceFiles.value.length === 0) {
    messageTone.value = 'warning'
    message.value = '请先上传至少 1 个 TC INV PDF，再开始生成。'
    resetResultTracking()
    return
  }

  const batchStartedAt = Date.now()
  const itemStartedAt = new Map<string, number>()
  const recordedItemIds = new Set<string>()
  batch.value = createJesscaTcInvTemplateBatch<JesscaTcInvTemplateResponse>(tcInvoiceFiles.value)
  processing.value = true
  message.value = ''
  downloadError.value = ''
  resetResultTracking()

  try {
    batch.value = await runJesscaTcInvTemplateBatch(
      batch.value,
      (file, onProgress) => processJesscaTcInvTemplate(
        { tcInvoiceFile: file },
        onProgress,
      ),
      (item) => {
        if (item.status === 'processing' && !itemStartedAt.has(item.id)) {
          itemStartedAt.set(item.id, Date.now())
        }
        if (
          (item.status === 'success' || item.status === 'error')
          && !recordedItemIds.has(item.id)
        ) {
          recordedItemIds.add(item.id)
          recordItemHistory(item, itemStartedAt.get(item.id) ?? batchStartedAt)
        }
      },
      (error) => readErrorMessage(error, '生成失败，请重试'),
    )
    updateBatchNotice()
  } catch (error) {
    messageTone.value = 'error'
    message.value = readErrorMessage(error, '批次生成失败，请重试')
  } finally {
    processing.value = false
  }
}

async function downloadResult(itemId: string): Promise<void> {
  const item = batch.value.items.find((candidate) => candidate.id === itemId)
  if (!item?.response || item.status !== 'success') return

  const metadata = readProcessHistoryMetadata(item.response)
  downloadError.value = ''
  try {
    await downloadCurrentProcessResult({
      outputFile: readProcessOutputFilename(item.response),
      resultDownloadPath: metadata.resultDownloadPath,
      resultDownloadBackendTarget: metadata.resultDownloadBackendTarget,
      resultFile: metadata.resultFile,
      legacyDownloadPath: (filename) => `/api/jessca/download/${encodeURIComponent(filename)}`,
      fallbackFilename: 'tms_invoice.xlsx',
    })
    updateBatchNotice()
  } catch (error) {
    downloadError.value = readErrorMessage(error, '下载结果失败，请稍后重试')
    messageTone.value = 'error'
  }
}

async function retryResult(itemId: string): Promise<void> {
  if (processing.value) return

  const itemIndex = batch.value.items.findIndex((candidate) => candidate.id === itemId)
  const currentItem = batch.value.items[itemIndex]
  if (itemIndex < 0 || !currentItem || currentItem.status !== 'error') return

  const startedAt = Date.now()
  const retryItem: JesscaTcInvTemplateBatchItem<JesscaTcInvTemplateResponse> = {
    id: currentItem.id,
    file: currentItem.file,
    status: 'pending',
    progress: 0,
  }
  batch.value.items[itemIndex] = retryItem
  processing.value = true
  downloadError.value = ''
  message.value = ''

  try {
    const retryBatch = await runJesscaTcInvTemplateBatch(
      { items: [retryItem], overflowCount: 0 },
      (file, onProgress) => processJesscaTcInvTemplate(
        { tcInvoiceFile: file },
        onProgress,
      ),
      (updatedItem) => {
        batch.value.items[itemIndex] = { ...updatedItem }
      },
      (error) => readErrorMessage(error, '生成失败，请重试'),
    )
    const completedItem = retryBatch.items[0]
    if (completedItem) {
      batch.value.items[itemIndex] = { ...completedItem }
      recordItemHistory(completedItem, startedAt)
    }
    updateBatchNotice()
  } catch (error) {
    messageTone.value = 'error'
    message.value = readErrorMessage(error, '重试失败，请稍后再试')
  } finally {
    processing.value = false
  }
}

function recordItemHistory(
  item: JesscaTcInvTemplateBatchItem<JesscaTcInvTemplateResponse>,
  startedAt: number,
): void {
  const response = item.response
  const summary: ProcessSummaryItem[] = response
    ? buildJesscaTcInvTemplateSummary(response)
    : [{ label: '处理状态', value: '失败', note: '请核对该 PDF 后重试' }]

  recordHistory({
    status: item.status === 'success' ? 'success' : 'error',
    startedAt,
    inputFiles: [`TC INV PDF: ${item.file.name}`],
    metadata: response,
    visibleWarnings: response?.warnings ?? [],
    message: item.message,
    outputFile: response ? readProcessOutputFilename(response) : '',
    summary,
  })
}

function updateBatchNotice(): void {
  const summary = getJesscaTcInvTemplateBatchSummary(batch.value)
  if (summary.status === 'success') {
    messageTone.value = 'success'
    message.value = `生成完成：成功 ${summary.succeeded} 个。`
    return
  }

  if (summary.status === 'partial') {
    messageTone.value = 'warning'
    message.value = `批次生成完成：成功 ${summary.succeeded} 个，失败 ${summary.failed} 个。`
    return
  }

  messageTone.value = 'error'
  message.value = `生成失败：${summary.failed} 个文件均未生成。`
}

function resetForm(): void {
  tcInvoiceFiles.value = []
  batch.value = createJesscaTcInvTemplateBatch<JesscaTcInvTemplateResponse>([])
  processing.value = false
  message.value = ''
  downloadError.value = ''
  messageTone.value = 'info'
  resetResultTracking()
}
</script>

<style lang="scss">
@use '../../shared/styles/jane-page.scss';
</style>
