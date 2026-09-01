import { afterEach, describe, expect, it, vi } from 'vitest'

import { preflightAutomationWorkbook } from './webAutomationApi'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('preflightAutomationWorkbook', () => {
  it('posts the workbook to the executor without creating a business run', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => new Response(JSON.stringify({
      ok: true,
      preflightOnly: true,
      message: 'Excel 前置校验通过，共 12 行业务数据。',
      validation: { automationId: 'shipping-automation', rowCount: 12, errorCount: 0 },
    }), { status: 200 }))
    vi.stubGlobal('window', {
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      fetch: fetchMock,
      setTimeout: globalThis.setTimeout.bind(globalThis),
    })

    const result = await preflightAutomationWorkbook({
      automationId: 'shipping-automation',
      executorUrl: 'http://127.0.0.1:3003/api/run-shipping-file',
      fileBase64: 'ZmFrZQ==',
      fileName: 'shipping.xlsx',
      token: 'executor-token',
    })

    expect(result.validation?.rowCount).toBe(12)
    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('http://127.0.0.1:3003/api/run-shipping-file')
    expect(init.headers).toEqual(expect.objectContaining({ 'X-Executor-Token': 'executor-token' }))
    expect(JSON.parse(String(init.body))).toEqual(expect.objectContaining({
      automationId: 'shipping-automation',
      preflightOnly: true,
      fileName: 'shipping.xlsx',
    }))
  })

  it('surfaces the executor validation message', async () => {
    vi.stubGlobal('window', {
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      fetch: vi.fn(async () => new Response(JSON.stringify({
        ok: false,
        message: '第 3 行 inv number 不能为空。任务尚未启动。',
      }), { status: 400 })),
      setTimeout: globalThis.setTimeout.bind(globalThis),
    })

    await expect(preflightAutomationWorkbook({
      automationId: 'shipping-automation',
      executorUrl: 'http://127.0.0.1:3003/api/run-shipping-file',
      fileBase64: 'ZmFrZQ==',
      fileName: 'shipping.xls',
      token: 'executor-token',
    })).rejects.toThrow('第 3 行 inv number 不能为空。任务尚未启动。')
  })
})
