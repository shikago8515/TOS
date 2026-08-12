import type { AutomationRunFileInput } from './webAutomationApi'

const DEFAULT_DOWNLOAD_ATTEMPTS = 3
const DEFAULT_RETRY_DELAY_MS = 120
const DEFAULT_MAX_CONCURRENCY = 3

export interface AutomationRunFileDownloadOptions {
  attempts?: number
  retryDelayMs?: number
  maxConcurrency?: number
  requireAll?: boolean
}

export class AutomationRunFileDownloadError extends Error {
  readonly failedFiles: AutomationRunFileInput[]

  constructor(failedFiles: AutomationRunFileInput[]) {
    const names = failedFiles.map(file => file.fileName || file.url).join('、')
    super(`自动化产物下载不完整：${names}。请保持本机执行器运行后重试。`)
    this.name = 'AutomationRunFileDownloadError'
    this.failedFiles = failedFiles
  }
}

export async function attachAutomationRunFileContents(
  files: AutomationRunFileInput[],
  options: AutomationRunFileDownloadOptions = {},
): Promise<AutomationRunFileInput[]> {
  const resultFiles = files.filter(file => file.fileRole !== 'result_json')
  const attachedFiles = await mapWithConcurrency(
    resultFiles,
    normalizePositiveInteger(options.maxConcurrency, DEFAULT_MAX_CONCURRENCY),
    file => attachAutomationRunFileContent(file, options),
  )
  const failedFiles = attachedFiles.filter(file => !file.contentBase64)
  if (options.requireAll && failedFiles.length > 0) {
    throw new AutomationRunFileDownloadError(failedFiles)
  }
  return attachedFiles
}

export async function downloadAutomationRunFiles(
  files: AutomationRunFileInput[],
  options: AutomationRunFileDownloadOptions = {},
): Promise<File[]> {
  const attachedFiles = await attachAutomationRunFileContents(files, {
    ...options,
    requireAll: options.requireAll ?? true,
  })
  return attachedFiles.flatMap((file) => {
    if (!file.contentBase64) return []
    return [createUploadFileFromBase64(
      file.contentBase64,
      file.fileName || 'automation-artifact',
      file.contentType || 'application/octet-stream',
    )]
  })
}

export function mergeAutomationRunFileContents(
  files: AutomationRunFileInput[],
  cachedFiles: AutomationRunFileInput[],
): AutomationRunFileInput[] {
  const cachedByUrl = new Map(
    cachedFiles
      .filter(file => file.contentBase64)
      .map(file => [file.url, file]),
  )
  return files.map((file) => {
    if (file.contentBase64) return file
    const cached = cachedByUrl.get(file.url)
    if (!cached?.contentBase64) return file
    return {
      ...file,
      contentType: file.contentType || cached.contentType,
      contentBase64: cached.contentBase64,
    }
  })
}

export function createUploadFileFromBase64(
  rawBase64: string,
  fileName: string,
  contentType: string,
): File {
  const normalizedBase64 = rawBase64.replace(/^data:.*;base64,/, '')
  const binary = globalThis.atob(normalizedBase64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return new File([bytes], fileName, { type: contentType })
}

async function attachAutomationRunFileContent(
  file: AutomationRunFileInput,
  options: AutomationRunFileDownloadOptions,
): Promise<AutomationRunFileInput> {
  if (file.contentBase64) return file

  const attempts = normalizePositiveInteger(options.attempts, DEFAULT_DOWNLOAD_ATTEMPTS)
  const retryDelayMs = Math.max(0, options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS)
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetch(file.url, { cache: 'no-store' })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const buffer = await response.arrayBuffer()
      if (!buffer.byteLength) throw new Error('empty artifact')
      assertExpectedFileSignature(file, buffer)
      return {
        ...file,
        contentType: file.contentType || response.headers.get('Content-Type') || 'application/octet-stream',
        contentBase64: arrayBufferToBase64(buffer),
      }
    } catch {
      if (attempt < attempts && retryDelayMs > 0) {
        await delay(retryDelayMs * attempt)
      }
    }
  }
  return file
}

function assertExpectedFileSignature(file: AutomationRunFileInput, buffer: ArrayBuffer): void {
  const isPdf = file.contentType === 'application/pdf' || /\.pdf$/i.test(file.fileName)
  if (!isPdf) return
  const prefix = new TextDecoder('latin1').decode(new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 1024)))
  if (!prefix.includes('%PDF-')) throw new Error('artifact is not a PDF')
}

async function mapWithConcurrency<T, TResult>(
  values: T[],
  concurrency: number,
  mapper: (value: T) => Promise<TResult>,
): Promise<TResult[]> {
  const results = new Array<TResult>(values.length)
  let nextIndex = 0
  const workers = Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (nextIndex < values.length) {
      const index = nextIndex
      nextIndex += 1
      results[index] = await mapper(values[index]!)
    }
  })
  await Promise.all(workers)
  return results
}

function normalizePositiveInteger(value: number | undefined, fallback: number): number {
  return Number.isInteger(value) && Number(value) > 0 ? Number(value) : fallback
}

function delay(milliseconds: number): Promise<void> {
  return new Promise(resolve => globalThis.setTimeout(resolve, milliseconds))
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  const chunkSize = 0x8000
  let binary = ''
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize))
  }
  return globalThis.btoa(binary)
}
