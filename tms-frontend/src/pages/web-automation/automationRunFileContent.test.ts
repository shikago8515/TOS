import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  attachAutomationRunFileContents,
  createUploadFileFromBase64,
  downloadAutomationRunFiles,
} from './automationRunFileContent'

describe('attachAutomationRunFileContents', () => {
  const originalFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = originalFetch
    vi.restoreAllMocks()
  })

  it('embeds local executor artifact bytes and omits the duplicate executor result JSON', async () => {
    globalThis.fetch = vi.fn(async () => new Response(new Uint8Array([1, 2, 3, 4]), {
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
      contentBase64: 'AQIDBA==',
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
    globalThis.fetch = vi.fn(async () => new Response(new Uint8Array([37, 80, 68, 70]), {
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
    expect(Array.from(new Uint8Array(await files[0]!.arrayBuffer()))).toEqual([37, 80, 68, 70])
  })

  it('creates the automatic source workbook File from base64', async () => {
    const file = createUploadFileFromBase64('AQIDBA==', 'source.xlsx', 'application/vnd.ms-excel')
    expect(file.name).toBe('source.xlsx')
    expect(Array.from(new Uint8Array(await file.arrayBuffer()))).toEqual([1, 2, 3, 4])
  })
})
