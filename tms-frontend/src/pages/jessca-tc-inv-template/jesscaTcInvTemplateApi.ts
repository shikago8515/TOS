import {
  buildBackendDownloadUrl,
  postFormData,
} from '../../shared/api/backendClient'

export interface JesscaTcInvTemplateProcessRequest {
  tcInvoiceFile: File
}

export interface JesscaTcInvTemplateResponse {
  success: boolean
  message: string
  error?: string
  output_file?: string
  invoice_number?: string
  invoice_date?: string
  delivery_date?: string
  line_count?: number
  total_quantity?: number
  invoice_total?: number
  warnings?: string[]
  request_id?: string
  history_id?: string
  result_file_id?: number | null
  result_download_path?: string
  result_download_backend_target?: string
  result_file?: unknown
  history_warnings?: string[]
}

export async function processJesscaTcInvTemplate(
  request: JesscaTcInvTemplateProcessRequest,
  onProgress: (percentage: number) => void,
): Promise<JesscaTcInvTemplateResponse> {
  const formData = new FormData()
  formData.append('tc_invoice_file', request.tcInvoiceFile)

  return postFormData<JesscaTcInvTemplateResponse>({
    path: '/api/jessca/tc-inv-template/process',
    formData,
    onProgress,
    requireRuntimeVersion: true,
  })
}

export async function downloadJesscaTcInvTemplateResult(filename: string): Promise<void> {
  const downloadUrl = await buildBackendDownloadUrl(
    `/api/jessca/download/${encodeURIComponent(filename)}`,
  )
  const anchor = document.createElement('a')

  anchor.href = downloadUrl
  anchor.download = filename || 'tms_invoice.xlsx'
  anchor.rel = 'noopener'
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
}
