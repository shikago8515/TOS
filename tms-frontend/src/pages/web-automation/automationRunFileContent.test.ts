import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AutomationRunFileDownloadError,
  attachAutomationRunFileContents,
  createUploadFileFromBase64,
  downloadAutomationRunFiles,
  mergeAutomationRunFileContents,
} from './automationRunFileContent'

describe('attachAutomationRunFileContents', () => {
  const originalFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = originalFetch
    vi.restoreAllMocks()
  })

  it('embeds local executor artifact bytes and omits the duplicate executor result JSON', async () => {
    globalThis.fetch = vi.fn(async () => new Response(new Uint8Array([37, 80, 68, 70, 45]), {
      headers: { 'Content-Type': 'application/pdf' },
      status: 200,
    })) as typeof fetch

    const files = await attachAutomationRunFileContents([{
      url: 'http://127.0.0.1:3210/artifacts/invoice.pdf',
      fileRole: 'invoice_pdf',
      fileName: 'invoice.pdf',
    }, {
      url: 'http://127.0.0.1:3210/artifacts/result.json',
      fileRole: 'result_json',
      fileName: 'result.json',
    }])

    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
    expect(files).toEqual([{
      url: 'http://127.0.0.1:3210/artifacts/invoice.pdf',
      fileRole: 'invoice_pdf',
      fileName: 'invoice.pdf',
      contentType: 'application/pdf',
      contentBase64: 'JVBERi0=',
    }])
  })

  it('keeps the original file reference when the local artifact cannot be read', async () => {
    globalThis.fetch = vi.fn(async () => { throw new Error('executor stopped') }) as typeof fetch
    const input = {
      url: 'http://127.0.0.1:3210/artifacts/result.xlsx',
      fileRole: 'result_excel',
      fileName: 'result.xlsx',
    }

    await expect(attachAutomationRunFileContents([input])).resolves.toEqual([input])
  })

  it('converts downloaded executor PDF artifacts into upload files for reconciliation', async () => {
    globalThis.fetch = vi.fn(async () => new Response(new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]), {
      headers: { 'Content-Type': 'application/pdf' },
      status: 200,
    })) as typeof fetch

    const files = await downloadAutomationRunFiles([{
      url: 'http://127.0.0.1:3210/artifacts/preview.pdf',
      fileRole: 'preview_pdf',
      fileName: 'preview.pdf',
      contentType: 'application/pdf',
    }])

    expect(files).toHaveLength(1)
    expect(files[0]?.name).toBe('preview.pdf')
    expect(files[0]?.type).toBe('application/pdf')
    expect(Array.from(new Uint8Array(await files[0]!.arrayBuffer()))).toEqual([37, 80, 68, 70, 45, 49, 46, 55])
  })

  it('retries a transient executor artifact failure before returning content', async () => {
    globalThis.fetch = vi.fn()
      .mockRejectedValueOnce(new Error('executor busy'))
      .mockResolvedValueOnce(new Response(new Uint8Array([37, 80, 68, 70, 45]), { status: 200 })) as typeof fetch

    const files = await downloadAutomationRunFiles([{
      url: 'http://127.0.0.1:3210/artifacts/preview.pdf',
      fileRole: 'preview_pdf',
      fileName: 'preview.pdf',
      contentType: 'application/pdf',
    }], { attempts: 2, retryDelayMs: 0 })

    expect(globalThis.fetch).toHaveBeenCalledTimes(2)
    expect(files).toHaveLength(1)
  })

  it('rejects incomplete business artifacts instead of silently dropping them', async () => {
    globalThis.fetch = vi.fn(async () => { throw new Error('executor stopped') }) as typeof fetch

    await expect(downloadAutomationRunFiles([{
      url: 'http://127.0.0.1:3210/artifacts/preview.pdf',
      fileRole: 'preview_pdf',
      fileName: 'preview.pdf',
      contentType: 'application/pdf',
    }], { attempts: 2, retryDelayMs: 0 })).rejects.toBeInstanceOf(AutomationRunFileDownloadError)
    expect(globalThis.fetch).toHaveBeenCalledTimes(2)
  })

  it('reuses already downloaded bytes for run archiving', () => {
    const files = mergeAutomationRunFileContents([{
      url: 'http://127.0.0.1:3210/artifacts/preview.pdf',
      fileRole: 'preview_pdf',
      fileName: 'preview.pdf',
    }], [{
      url: 'http://127.0.0.1:3210/artifacts/preview.pdf',
      fileRole: 'preview_pdf',
      fileName: 'preview.pdf',
      contentType: 'application/pdf',
      contentBase64: 'JVBERi0=',
    }])

    expect(files[0]?.contentBase64).toBe('JVBERi0=')
    expect(files[0]?.contentType).toBe('application/pdf')
  })

  it('creates the automatic source workbook File from base64', async () => {
    const file = createUploadFileFromBase64('AQIDBA==', 'source.xlsx', 'application/vnd.ms-excel')
    expect(file.name).toBe('source.xlsx')
    expect(Array.from(new Uint8Array(await file.arrayBuffer()))).toEqual([1, 2, 3, 4])
  })
})
