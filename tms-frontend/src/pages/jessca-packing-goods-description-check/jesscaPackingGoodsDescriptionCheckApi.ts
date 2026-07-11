import {
  buildBackendDownloadUrl,
  postFormData,
} from '../../shared/api/backendClient'

export interface JesscaPackingGoodsDescriptionCheckRequest {
  packingFiles: File[]
}

export interface JesscaPackingGoodsDescriptionCheckResponse {
  success: boolean
  message: string
  error?: string
  output_file?: string
  file_count?: number
  record_count?: number
  ok_count?: number
  missing_count?: number
  unrecognized_count?: number
  issue_count?: number
  request_id?: string
  history_id?: string
  result_file_id?: number | null
  result_download_path?: string
  result_download_backend_target?: string
  result_file?: unknown
  history_warnings?: string[]
}

export async function processJesscaPackingGoodsDescriptionCheck(
  request: JesscaPackingGoodsDescriptionCheckRequest,
  onProgress: (percentage: number) => void,
): Promise<JesscaPackingGoodsDescriptionCheckResponse> {
  const formData = new FormData()

  request.packingFiles.forEach((file) => {
    formData.append('packing_file', file)
  })

  return postFormData<JesscaPackingGoodsDescriptionCheckResponse>({
    path: '/api/jessca/packing-goods-description-check/process',
    formData,
    onProgress,
    requireRuntimeVersion: true,
  })
}

export async function downloadJesscaPackingGoodsDescriptionCheckResult(
  filename: string,
): Promise<void> {
  const downloadUrl = await buildBackendDownloadUrl(
    `/api/jessca/packing-goods-description-check/download/${encodeURIComponent(filename)}`,
  )
  const anchor = document.createElement('a')

  anchor.href = downloadUrl
  anchor.download = filename || 'packing_goods_description_check.xlsx'
  anchor.rel = 'noopener'
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
}
