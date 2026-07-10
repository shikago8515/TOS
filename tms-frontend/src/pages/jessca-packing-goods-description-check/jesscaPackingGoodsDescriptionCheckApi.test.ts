import { beforeEach, describe, expect, it, vi } from 'vitest'

import { postFormData } from '../../shared/api/backendClient'
import { processJesscaPackingGoodsDescriptionCheck } from './jesscaPackingGoodsDescriptionCheckApi'

vi.mock('../../shared/api/backendClient', () => ({
  buildBackendDownloadUrl: vi.fn(),
  postFormData: vi.fn(),
}))

describe('jesscaPackingGoodsDescriptionCheckApi', () => {
  beforeEach(() => {
    vi.mocked(postFormData).mockReset()
  })

  it('posts multiple Packing List PDFs with repeated packing_file fields', async () => {
    vi.mocked(postFormData).mockResolvedValue({ success: true, message: 'ok' })
    const firstPackingFile = new File(['packing-a'], 'Packing list TS2607018(1).pdf', {
      type: 'application/pdf',
    })
    const secondPackingFile = new File(['packing-b'], 'Packing list TS2607013(1).pdf', {
      type: 'application/pdf',
    })

    await processJesscaPackingGoodsDescriptionCheck(
      {
        packingFiles: [firstPackingFile, secondPackingFile],
      },
      () => undefined,
    )

    const request = vi.mocked(postFormData).mock.calls[0]?.[0]
    expect(request?.path).toBe('/api/jessca/packing-goods-description-check/process')
    expect(request?.requireRuntimeVersion).toBe(true)
    expect(request?.formData.getAll('packing_file')).toEqual([
      firstPackingFile,
      secondPackingFile,
    ])
  })
})
