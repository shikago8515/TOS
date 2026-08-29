import {
  buildBackendDownloadUrl,
  postFormData,
} from '../../shared/api/backendClient'
import type { ProcessHistoryResultFile } from '../../shared/process/processHistory'

export interface JesscaProcessRequest {
  invoiceFiles: File[]
  referenceFile: File
  supportingPdfFiles?: File[]
}

export interface JesscaProcessResponse {
  success: boolean
  message: string
  error?: string
  result_file?: ProcessHistoryResultFile | null
  output_file?: string
  invoice_count?: number
  total_items?: number
  matches?: Record<string, number>
  diagnostics?: Record<string, number>
  amount_words_count?: number
  amount_words_matched_count?: number
  amount_words_issue_count?: number
  tc_count?: number
  tc_matched_count?: number
  tc_issue_count?: number
  tc_summary_count?: number
  tc_summary_issue_count?: number
  tc_total_issue_count?: number
  packing_count?: number
  packing_matched_count?: number
  packing_issue_count?: number
}

export async function processJesscaFiles(
  request: JesscaProcessRequest,
  onProgress: (percentage: number) => void,
): Promise<JesscaProcessResponse> {
  const formData = new FormData()

  request.invoiceFiles.forEach((file) => {
    formData.append('invoices', file)
  })
  formData.append('reference_file', request.referenceFile)
  request.supportingPdfFiles?.forEach((file) => {
    formData.append('tc_invoice_file', file)
  })

  return postFormData<JesscaProcessResponse>({
    path: '/api/jessca/process',
    formData,
    onProgress,
    requireRuntimeVersion: true,
  })
}

export async function downloadJesscaResult(filename: string): Promise<void> {
  const downloadUrl = await buildBackendDownloadUrl(
    `/api/jessca/download/${encodeURIComponent(filename)}`,
  )
  const anchor = document.createElement('a')

  anchor.href = downloadUrl
  anchor.download = 'jessca_result.xlsx'
  anchor.rel = 'noopener'
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
}
