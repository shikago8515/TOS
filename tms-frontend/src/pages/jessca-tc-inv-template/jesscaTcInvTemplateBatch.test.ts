import { describe, expect, it, vi } from 'vitest'

import {
  MAX_JESSCA_TC_INV_TEMPLATE_FILES,
  createJesscaTcInvTemplateBatch,
  getJesscaTcInvTemplateBatchSummary,
  limitJesscaTcInvTemplateFiles,
  runJesscaTcInvTemplateBatch,
} from './jesscaTcInvTemplateBatch'

function file(name: string): File {
  return new File(['invoice'], name, { type: 'application/pdf' })
}

describe('Jessca TC INV batch model', () => {
  it('keeps the first 20 files and reports the overflow count', () => {
    const files = Array.from({ length: 22 }, (_, index) => file(`invoice-${index}.pdf`))

    const result = limitJesscaTcInvTemplateFiles(files)

    expect(result.files).toHaveLength(MAX_JESSCA_TC_INV_TEMPLATE_FILES)
    expect(result.files.map((item) => item.name)).toEqual(
      Array.from({ length: 20 }, (_, index) => `invoice-${index}.pdf`),
    )
    expect(result.overflowCount).toBe(2)
  })

  it('creates stable ordered pending items with zero progress', () => {
    const first = [file('first.pdf'), file('second.pdf')]
    const second = [file('first.pdf'), file('second.pdf')]

    const batch = createJesscaTcInvTemplateBatch(first)
    const recreated = createJesscaTcInvTemplateBatch(second)

    expect(batch.items).toEqual([
      expect.objectContaining({ id: 'tc-inv-file-1', file: first[0], status: 'pending', progress: 0 }),
      expect.objectContaining({ id: 'tc-inv-file-2', file: first[1], status: 'pending', progress: 0 }),
    ])
    expect(batch.items.map((item) => item.id)).toEqual(recreated.items.map((item) => item.id))
    expect(batch.overflowCount).toBe(0)
  })

  it('reports idle summary before processing', () => {
    const summary = getJesscaTcInvTemplateBatchSummary(createJesscaTcInvTemplateBatch([file('one.pdf')]))

    expect(summary).toEqual({ total: 1, completed: 0, succeeded: 0, failed: 0, status: 'idle', progress: 0 })
  })

  it('processes files serially, continues after a response failure, and reports partial progress', async () => {
    const files = [file('first.pdf'), file('second.pdf'), file('third.pdf')]
    const batch = createJesscaTcInvTemplateBatch(files)
    const order: string[] = []
    const updates: Array<{ id: string; status: string; progress: number }> = []
    const processFile = vi.fn(async (current: File, onProgress: (progress: number) => void) => {
      order.push(current.name)
      onProgress(50)
      if (current.name === 'second.pdf') return { success: false, message: '校验失败' }
      return { success: true, message: '完成' }
    })

    const result = await runJesscaTcInvTemplateBatch(batch, processFile, (item) => {
      updates.push({ id: item.id, status: item.status, progress: item.progress })
    })

    expect(order).toEqual(['first.pdf', 'second.pdf', 'third.pdf'])
    expect(processFile).toHaveBeenCalledTimes(3)
    expect(result.items.map((item) => item.status)).toEqual(['success', 'error', 'success'])
    expect(result.items.map((item) => item.progress)).toEqual([100, 100, 100])
    expect(result.items[1].message).toBe('校验失败')
    expect(getJesscaTcInvTemplateBatchSummary(result)).toEqual({
      total: 3,
      completed: 3,
      succeeded: 2,
      failed: 1,
      status: 'partial',
      progress: 100,
    })
    expect(updates).toEqual(expect.arrayContaining([
      { id: 'tc-inv-file-1', status: 'processing', progress: 0 },
      { id: 'tc-inv-file-1', status: 'processing', progress: 50 },
      { id: 'tc-inv-file-1', status: 'success', progress: 100 },
      { id: 'tc-inv-file-2', status: 'error', progress: 100 },
    ]))
  })

  it('converts thrown errors to safe injected messages and still processes later files', async () => {
    const batch = createJesscaTcInvTemplateBatch([file('broken.pdf'), file('ok.pdf')])
    const result = await runJesscaTcInvTemplateBatch(
      batch,
      async (current) => {
        if (current.name === 'broken.pdf') throw new Error('private failure\n at secret stack')
        return { success: true }
      },
      undefined,
      () => '文件处理失败，请重试',
    )

    expect(result.items.map((item) => item.status)).toEqual(['error', 'success'])
    expect(result.items[0].message).toBe('文件处理失败，请重试')
    expect(result.items[0].message).not.toContain('secret stack')
  })
})
