import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { buildBackendDownloadUrl, postFormData } from '../../shared/api/backendClient'
import { downloadJesscaTcInvTemplateResult, processJesscaTcInvTemplate } from './jesscaTcInvTemplateApi'

vi.mock('../../shared/api/backendClient', () => ({
  buildBackendDownloadUrl: vi.fn(),
  postFormData: vi.fn(),
}))

describe('jesscaTcInvTemplateApi', () => {
  beforeEach(() => {
    vi.mocked(buildBackendDownloadUrl).mockReset()
    vi.mocked(postFormData).mockReset()
    vi.stubGlobal('document', {
      body: {
        append: vi.fn(),
      },
      createElement: vi.fn(),
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('posts the TC INV PDF using the backend contract field name', async () => {
    vi.mocked(postFormData).mockResolvedValue({ success: true, message: 'ok' })
    const tcInvoiceFile = new File(['pdf'], 'TC INV FS2602006.pdf', { type: 'application/pdf' })

    await processJesscaTcInvTemplate({ tcInvoiceFile }, () => undefined)

    const request = vi.mocked(postFormData).mock.calls[0]?.[0]
    expect(request?.path).toBe('/api/jessca/tc-inv-template/process')
    expect(request?.requireRuntimeVersion).toBe(true)
    expect(request?.formData.get('tc_invoice_file')).toBe(tcInvoiceFile)
  })

  it('builds the Jessca shared download URL for generated workbooks', async () => {
    vi.mocked(buildBackendDownloadUrl).mockResolvedValue('http://127.0.0.1:8000/download/result.xlsx')
    const append = vi.spyOn(document.body, 'append').mockImplementation(() => undefined)
    const click = vi.fn()
    const remove = vi.fn()
    const createElement = vi.spyOn(document, 'createElement').mockReturnValue({
      click,
      remove,
      rel: '',
      download: '',
      href: '',
    } as unknown as HTMLAnchorElement)

    try {
      await downloadJesscaTcInvTemplateResult('result.xlsx')
    } finally {
      append.mockRestore()
      createElement.mockRestore()
    }

    expect(buildBackendDownloadUrl).toHaveBeenCalledWith('/api/jessca/download/result.xlsx')
    expect(click).toHaveBeenCalledTimes(1)
    expect(remove).toHaveBeenCalledTimes(1)
  })
})
