import { beforeEach, describe, expect, it, vi } from 'vitest'

import { postFormData } from '../../shared/api/backendClient'
import { processJaneFinishedGoodsMergeFiles } from './janeFinishedGoodsMergeApi'

vi.mock('../../shared/api/backendClient', () => ({
  postFormData: vi.fn(),
}))

describe('janeFinishedGoodsMergeApi', () => {
  beforeEach(() => {
    vi.mocked(postFormData).mockReset()
  })

  it('posts original workbook, new order workbook, and optional order date', async () => {
    vi.mocked(postFormData).mockResolvedValue({
      success: true,
      message: 'ok',
    })
    const originalFile = new File(['original'], 'original.xlsx')
    const newOrderFile = new File(['new'], 'new-order.xlsx')
    const onProgress = vi.fn()

    await processJaneFinishedGoodsMergeFiles(
      {
        originalFile,
        newOrderFile,
        orderDate: '2026-06-29',
      },
      onProgress,
    )

    const request = vi.mocked(postFormData).mock.calls[0]?.[0]
    expect(request?.path).toBe('/api/jane-finished-goods-merge/process')
    expect(request?.onProgress).toBe(onProgress)
    expect(request?.formData.get('original_file')).toBe(originalFile)
    expect(request?.formData.get('new_order_file')).toBe(newOrderFile)
    expect(request?.formData.get('order_date')).toBe('2026-06-29')
  })

  it('omits order_date when user leaves it blank', async () => {
    vi.mocked(postFormData).mockResolvedValue({
      success: true,
      message: 'ok',
    })
    const originalFile = new File(['original'], 'original.xlsx')
    const newOrderFile = new File(['new'], 'new-order.xlsx')

    await processJaneFinishedGoodsMergeFiles(
      {
        originalFile,
        newOrderFile,
        orderDate: '   ',
      },
      vi.fn(),
    )

    const request = vi.mocked(postFormData).mock.calls[0]?.[0]
    expect(request?.formData.has('order_date')).toBe(false)
  })
})
