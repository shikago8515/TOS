import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  buildBackendDownloadUrl,
  downloadUrlAsFile,
} from '../api/backendClient'
import { downloadCurrentProcessResult } from './processHistory'

vi.mock('../api/backendClient', () => ({
  buildBackendDownloadUrl: vi.fn(),
  downloadUrlAsFile: vi.fn(),
  requestBackendJson: vi.fn(),
}))

describe('downloadCurrentProcessResult', () => {
  beforeEach(() => {
    vi.mocked(buildBackendDownloadUrl).mockReset()
    vi.mocked(downloadUrlAsFile).mockReset()
  })

  it('uses the legacy module download for a current output even when archive metadata exists', async () => {
    vi.mocked(buildBackendDownloadUrl).mockResolvedValue(
      'http://127.0.0.1:8000/api/jane/download/local-result.xlsx',
    )

    await downloadCurrentProcessResult({
      outputFile: 'local-result.xlsx',
      resultDownloadPath: '/api/process-history/files/42/download',
      resultDownloadBackendTarget: 'remote',
      resultFile: {
        id: 42,
        filename: 'archived-result.xlsx',
        downloadPath: '/api/process-history/files/42/download',
      },
      legacyDownloadPath: (filename) => `/api/jane/download/${encodeURIComponent(filename)}`,
    })

    expect(buildBackendDownloadUrl).toHaveBeenCalledOnce()
    expect(buildBackendDownloadUrl).toHaveBeenCalledWith(
      '/api/jane/download/local-result.xlsx',
    )
    expect(downloadUrlAsFile).toHaveBeenCalledWith(
      'http://127.0.0.1:8000/api/jane/download/local-result.xlsx',
      'local-result.xlsx',
    )
  })

  it('uses the archived result filename when a backend result-file object is passed as the current output', async () => {
    vi.mocked(buildBackendDownloadUrl).mockResolvedValue(
      'http://127.0.0.1:8000/api/jessca/download/archived-result.xlsx',
    )

    const archivedResultFile = {
      id: 42,
      filename: 'archived-result.xlsx',
      downloadPath: '/api/process-history/files/42/download',
    }

    await downloadCurrentProcessResult({
      outputFile: archivedResultFile,
      resultDownloadPath: archivedResultFile.downloadPath,
      resultDownloadBackendTarget: 'remote',
      resultFile: archivedResultFile,
      legacyDownloadPath: (filename) => `/api/jessca/download/${encodeURIComponent(filename)}`,
    })

    expect(buildBackendDownloadUrl).toHaveBeenCalledOnce()
    expect(buildBackendDownloadUrl).toHaveBeenCalledWith(
      '/api/jessca/download/archived-result.xlsx',
    )
    expect(downloadUrlAsFile).toHaveBeenCalledWith(
      'http://127.0.0.1:8000/api/jessca/download/archived-result.xlsx',
      'archived-result.xlsx',
    )
  })

  it('uses the archived result when no current output file is available', async () => {
    vi.mocked(buildBackendDownloadUrl).mockResolvedValue(
      'https://ai.tomwell.net:56130/tos/desktop-api/api/process-history/files/42/download',
    )

    await downloadCurrentProcessResult({
      resultDownloadPath: '/api/process-history/files/42/download',
      resultDownloadBackendTarget: 'remote',
      resultFile: {
        id: 42,
        filename: 'archived-result.xlsx',
        downloadPath: '/api/process-history/files/42/download',
      },
      legacyDownloadPath: (filename) => `/api/jane/download/${encodeURIComponent(filename)}`,
    })

    expect(buildBackendDownloadUrl).toHaveBeenCalledWith(
      '/api/process-history/files/42/download',
      'remote',
    )
    expect(downloadUrlAsFile).toHaveBeenCalledWith(
      'https://ai.tomwell.net:56130/tos/desktop-api/api/process-history/files/42/download',
      'archived-result.xlsx',
    )
  })

  it('falls back to the archived result when the current module file no longer exists', async () => {
    vi.mocked(buildBackendDownloadUrl)
      .mockResolvedValueOnce('http://127.0.0.1:8000/api/jane/download/local-result.xlsx')
      .mockResolvedValueOnce(
        'https://ai.tomwell.net:56130/tos/desktop-api/api/process-history/files/42/download',
      )
    vi.mocked(downloadUrlAsFile)
      .mockRejectedValueOnce(new Error('文件不存在'))
      .mockResolvedValueOnce()

    await downloadCurrentProcessResult({
      outputFile: 'local-result.xlsx',
      resultDownloadPath: '/api/process-history/files/42/download',
      resultDownloadBackendTarget: 'remote',
      resultFile: {
        id: 42,
        filename: 'archived-result.xlsx',
        downloadPath: '/api/process-history/files/42/download',
      },
      legacyDownloadPath: (filename) => `/api/jane/download/${encodeURIComponent(filename)}`,
    })

    expect(buildBackendDownloadUrl).toHaveBeenNthCalledWith(
      1,
      '/api/jane/download/local-result.xlsx',
    )
    expect(buildBackendDownloadUrl).toHaveBeenNthCalledWith(
      2,
      '/api/process-history/files/42/download',
      'remote',
    )
    expect(downloadUrlAsFile).toHaveBeenNthCalledWith(
      2,
      'https://ai.tomwell.net:56130/tos/desktop-api/api/process-history/files/42/download',
      'archived-result.xlsx',
    )
  })

  it('falls back to the legacy module download when no archived result is available', async () => {
    vi.mocked(buildBackendDownloadUrl).mockResolvedValue('http://127.0.0.1:8000/api/jane/download/local%20result.xlsx')

    await downloadCurrentProcessResult({
      outputFile: 'local result.xlsx',
      legacyDownloadPath: (filename) => `/api/jane/download/${encodeURIComponent(filename)}`,
      fallbackFilename: 'jane_result.xlsx',
    })

    expect(buildBackendDownloadUrl).toHaveBeenCalledWith(
      '/api/jane/download/local%20result.xlsx',
    )
    expect(downloadUrlAsFile).toHaveBeenCalledWith(
      'http://127.0.0.1:8000/api/jane/download/local%20result.xlsx',
      'local result.xlsx',
    )
  })

  it('rejects with a readable message when neither archived nor legacy result is available', async () => {
    await expect(
      downloadCurrentProcessResult({
        outputFile: '',
        legacyDownloadPath: (filename) => `/api/jane/download/${encodeURIComponent(filename)}`,
      }),
    ).rejects.toThrow('当前结果文件未生成，无法下载。')
  })
})
