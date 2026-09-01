export const MAX_JESSCA_TC_INV_TEMPLATE_FILES = 20

export type JesscaTcInvTemplateBatchItemStatus = 'pending' | 'processing' | 'success' | 'error'
export type JesscaTcInvTemplateBatchStatus = 'idle' | 'processing' | 'success' | 'partial' | 'error'

export interface JesscaTcInvTemplateBatchResponse {
  success: boolean
  message?: string
}

export interface JesscaTcInvTemplateBatchItem<TResponse extends JesscaTcInvTemplateBatchResponse = JesscaTcInvTemplateBatchResponse> {
  id: string
  file: File
  status: JesscaTcInvTemplateBatchItemStatus
  progress: number
  message?: string
  response?: TResponse
}

export interface JesscaTcInvTemplateBatch<TResponse extends JesscaTcInvTemplateBatchResponse = JesscaTcInvTemplateBatchResponse> {
  items: JesscaTcInvTemplateBatchItem<TResponse>[]
  overflowCount: number
}

export interface JesscaTcInvTemplateBatchSummary {
  total: number
  completed: number
  succeeded: number
  failed: number
  status: JesscaTcInvTemplateBatchStatus
  progress: number
}

export type JesscaTcInvTemplateProcessFile<TResponse extends JesscaTcInvTemplateBatchResponse = JesscaTcInvTemplateBatchResponse> = (
  file: File,
  onProgress: (progress: number) => void,
) => Promise<TResponse>

export type JesscaTcInvTemplateBatchItemUpdate<TResponse extends JesscaTcInvTemplateBatchResponse = JesscaTcInvTemplateBatchResponse> = (
  item: JesscaTcInvTemplateBatchItem<TResponse>,
) => void

export type JesscaTcInvTemplateErrorMessage = (error: unknown) => string

export function limitJesscaTcInvTemplateFiles(files: File[]): { files: File[]; overflowCount: number } {
  return {
    files: files.slice(0, MAX_JESSCA_TC_INV_TEMPLATE_FILES),
    overflowCount: Math.max(0, files.length - MAX_JESSCA_TC_INV_TEMPLATE_FILES),
  }
}

export function createJesscaTcInvTemplateBatch<
  TResponse extends JesscaTcInvTemplateBatchResponse = JesscaTcInvTemplateBatchResponse,
>(files: File[]): JesscaTcInvTemplateBatch<TResponse> {
  const limited = limitJesscaTcInvTemplateFiles(files)
  return {
    overflowCount: limited.overflowCount,
    items: limited.files.map((file, index): JesscaTcInvTemplateBatchItem<TResponse> => ({
      id: `tc-inv-file-${index + 1}`,
      file,
      status: 'pending',
      progress: 0,
    })),
  }
}

function clampProgress(progress: number): number {
  if (!Number.isFinite(progress)) return 0
  return Math.min(100, Math.max(0, Math.round(progress)))
}

function safeMessage(message: string | undefined, fallback: string): string {
  const firstLine = message?.trim().split(/\r?\n/, 1)[0]?.trim()
  return firstLine ? firstLine.slice(0, 300) : fallback
}

function defaultErrorMessage(): string {
  return '文件处理失败，请重试'
}

export function getJesscaTcInvTemplateBatchSummary(
  batch: JesscaTcInvTemplateBatch,
): JesscaTcInvTemplateBatchSummary {
  const total = batch.items.length
  const succeeded = batch.items.filter((item) => item.status === 'success').length
  const failed = batch.items.filter((item) => item.status === 'error').length
  const completed = succeeded + failed
  const progress = total === 0
    ? 0
    : Math.round(batch.items.reduce((sum, item) => sum + clampProgress(item.progress), 0) / total)

  let status: JesscaTcInvTemplateBatchStatus = 'idle'
  if (completed > 0 && completed === total) {
    status = failed === 0 ? 'success' : succeeded === 0 ? 'error' : 'partial'
  } else if (completed > 0 || batch.items.some((item) => item.status === 'processing')) {
    status = 'processing'
  }

  return { total, completed, succeeded, failed, status, progress }
}

export async function runJesscaTcInvTemplateBatch<TResponse extends JesscaTcInvTemplateBatchResponse>(
  batch: JesscaTcInvTemplateBatch<TResponse>,
  processFile: JesscaTcInvTemplateProcessFile<TResponse>,
  onUpdate?: JesscaTcInvTemplateBatchItemUpdate<TResponse>,
  getErrorMessage?: JesscaTcInvTemplateErrorMessage,
): Promise<JesscaTcInvTemplateBatch<TResponse>> {
  for (const item of batch.items) {
    item.status = 'processing'
    item.message = undefined
    onUpdate?.(item)

    try {
      const response = await processFile(item.file, (progress) => {
        item.progress = clampProgress(progress)
        onUpdate?.(item)
      })
      item.response = response
      if (response.success) {
        item.status = 'success'
        item.progress = 100
        item.message = response.message
      } else {
        item.status = 'error'
        item.progress = 100
        item.message = safeMessage(response.message, '文件处理失败，请重试')
      }
    } catch (error) {
      item.status = 'error'
      item.progress = 100
      item.message = safeMessage(getErrorMessage?.(error), defaultErrorMessage())
    }
    onUpdate?.(item)
  }

  return batch
}
