import { ref, type Ref } from 'vue'

import { readErrorMessage } from '../../api/backendClient'
import {
  appendModuleHistory,
  clearModuleHistory,
  downloadCurrentProcessResult,
  loadModuleHistory,
  readProcessHistoryMetadata,
  type BackendProcessHistoryMetadata,
  type CurrentProcessResultDownloadOptions,
  type ProcessHistoryRecord,
  type ProcessHistoryStatus,
  type ProcessSummaryItem,
} from '../../process/processHistory'
import { useProcessHistoryResultPageLink } from '../../process/useProcessHistoryResultPageLink'

type CurrentResultDownloadMetadata = ReturnType<typeof readProcessHistoryMetadata>

interface ExcelProcessHistoryOptions {
  moduleId: string
  moduleName: string
  processing: Ref<boolean>
  legacyDownloadPath: CurrentProcessResultDownloadOptions['legacyDownloadPath']
  fallbackFilename: string
  downloadErrorMessage?: string
  defaultSuccessMessage?: string
  defaultErrorMessage?: string
}

interface RecordExcelProcessHistoryOptions {
  status: ProcessHistoryStatus
  startedAt: number
  inputFiles: string[]
  outputFile: string
  summary: ProcessSummaryItem[]
  message?: string
  metadata?: BackendProcessHistoryMetadata
  visibleWarnings?: string[]
}

export function useExcelProcessHistory(options: ExcelProcessHistoryOptions) {
  const downloadError = ref('')
  const historyWarnings = ref<string[]>([])
  const currentResultDownload = ref<CurrentResultDownloadMetadata>({})
  const historyRecords = ref<ProcessHistoryRecord[]>(loadModuleHistory(options.moduleId))
  const {
    historyResultToolbarTitle,
    openHistoryResultPage,
  } = useProcessHistoryResultPageLink({
    moduleId: options.moduleId,
    processing: options.processing,
  })

  function resetResultTracking(): void {
    downloadError.value = ''
    currentResultDownload.value = {}
    historyWarnings.value = []
  }

  async function downloadCurrentResult(outputFile: string): Promise<boolean> {
    downloadError.value = ''

    try {
      await downloadCurrentProcessResult({
        outputFile,
        resultDownloadPath: currentResultDownload.value.resultDownloadPath,
        resultDownloadBackendTarget: currentResultDownload.value.resultDownloadBackendTarget,
        resultFile: currentResultDownload.value.resultFile,
        // 历史归档可能因服务器或网络失败缺失；此时必须保留各模块旧下载接口，
        // 否则用户刚生成的本地结果会无法下载，旧链接兼容也会被破坏。
        legacyDownloadPath: options.legacyDownloadPath,
        fallbackFilename: options.fallbackFilename,
      })
      return true
    } catch (error) {
      downloadError.value = readErrorMessage(
        error,
        options.downloadErrorMessage ?? '下载结果失败，请稍后重试',
      )
      return false
    }
  }

  function recordHistory(record: RecordExcelProcessHistoryOptions): void {
    const historyMetadata = readProcessHistoryMetadata(record.metadata ?? {})
    const archivedWarnings = historyMetadata.historyWarnings ?? []
    currentResultDownload.value = historyMetadata
    // 后端会在“结果已生成但历史归档失败”时返回 warning；页面只提示用户，
    // 不能把归档失败当成本次 Excel 处理失败，否则会破坏现有旧下载降级能力。
    historyWarnings.value = [
      ...(record.visibleWarnings ?? []),
      ...archivedWarnings,
    ]
    historyRecords.value = appendModuleHistory({
      ...historyMetadata,
      moduleId: options.moduleId,
      moduleName: options.moduleName,
      status: record.status,
      durationMs: Date.now() - record.startedAt,
      message: record.message || (
        record.status === 'success'
          ? options.defaultSuccessMessage ?? '处理完成'
          : options.defaultErrorMessage ?? '处理失败'
      ),
      inputFiles: record.inputFiles,
      outputFile: record.outputFile,
      summary: record.summary,
    })
  }

  function clearHistory(): void {
    clearModuleHistory(options.moduleId)
    historyRecords.value = []
  }

  return {
    downloadError,
    historyWarnings,
    historyRecords,
    historyResultToolbarTitle,
    openHistoryResultPage,
    resetResultTracking,
    downloadCurrentResult,
    recordHistory,
    clearHistory,
  }
}
