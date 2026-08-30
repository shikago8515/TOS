import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  requestBackendBlob,
  requestBackendFileDownload,
} from '../../shared/api/backendClient'
import {
  downloadAutomationCheckpointBatchSourceAsBase64,
  downloadAutomationStoredFile,
  downloadAutomationTemplate,
  type AutomationTemplate,
  type PackingListBatchRecord,
} from './webAutomationApi'

vi.mock('../../shared/api/backendClient', () => ({
  buildBackendDownloadUrl: vi.fn(),
  getBackendBaseUrl: vi.fn(),
  openUrlAsBrowserDownload: vi.fn(),
  postFormData: vi.fn(),
  requestBackendBlob: vi.fn(),
  requestBackendFileDownload: vi.fn(),
  requestBackendJson: vi.fn(),
}))

const template: AutomationTemplate = {
  id: 42,
  moduleId: 'shipping-automation-demo',
  templateKey: 'default',
  displayName: 'Shipping Template',
  originalFilename: 'shipping-template.xlsx',
  contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  fileSize: 1024,
  sha256: 'abc123',
  isActive: true,
  downloadPath: '/api/automation/templates/42/download',
}

beforeEach(() => {
  vi.stubGlobal('FileReader', class {
    result: string | null = null
    error: Error | null = null
    onload: (() => void) | null = null
    onerror: (() => void) | null = null

    readAsDataURL(): void {
      this.result = 'data:application/octet-stream;base64,c291cmNlIHdvcmtib29r'
      queueMicrotask(() => this.onload?.())
    }
  })
  vi.mocked(requestBackendBlob).mockReset()
  vi.mocked(requestBackendFileDownload).mockReset().mockResolvedValue()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('webAutomationApi binary transport', () => {
  it('sends server template and stored-file user downloads through the shared file channel', async () => {
    await downloadAutomationTemplate(template)
    await downloadAutomationStoredFile({
      id: 9,
      fileRole: 'result',
      originalFilename: 'automation-result.xlsx',
      downloadPath: '/api/automation/run-files/9/download',
    }, { backendBaseUrl: 'https://tos.example.test/tos/desktop-api' })

    expect(requestBackendFileDownload).toHaveBeenNthCalledWith(1,
      '/api/automation/templates/42/download',
      {
        backendTarget: 'local',
        fallbackFilename: 'shipping-template.xlsx',
      },
    )
    expect(requestBackendFileDownload).toHaveBeenNthCalledWith(2,
      '/api/automation/run-files/9/download',
      {
        baseUrl: 'https://tos.example.test/tos/desktop-api',
        fallbackFilename: 'automation-result.xlsx',
      },
    )
  })

  it('reads a checkpoint source workbook through the bounded Blob channel before base64 conversion', async () => {
    vi.mocked(requestBackendBlob).mockResolvedValue(new Blob(['source workbook']))
    const batch = {
      batchId: 'batch-1',
      sourceFileName: 'source.xlsx',
      sourceFile: {
        originalFilename: 'original-source.xlsx',
        downloadPath: '/api/automation/packing-list-auto-download/batches/batch-1/source/download',
      },
    } as PackingListBatchRecord

    const result = await downloadAutomationCheckpointBatchSourceAsBase64(batch, {
      backendBaseUrl: 'https://tos.example.test/tos/desktop-api',
    })

    expect(requestBackendBlob).toHaveBeenCalledWith(
      '/api/automation/packing-list-auto-download/batches/batch-1/source/download',
      'default',
      'https://tos.example.test/tos/desktop-api',
    )
    expect(result.fileName).toBe('original-source.xlsx')
    expect(result.fileBase64).toBe('c291cmNlIHdvcmtib29r')
  })
})
