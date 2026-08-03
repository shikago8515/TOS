import { afterEach, describe, expect, it, vi } from 'vitest'
import { attachAutomationRunFileContents } from './automationRunFileContent'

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
})
