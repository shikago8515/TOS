import { afterEach, describe, expect, it, vi } from 'vitest'

import { preflightAutomationWorkbook } from './webAutomationApi'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('preflightAutomationWorkbook', () => {
  it('posts the workbook to the TOS backend without calling the executor', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => new Response(JSON.stringify({
      ok: true,
      preflightOnly: true,
      message: 'Excel 前置校验通过，共 12 行业务数据。',
      validation: { automationId: 'shipping-automation', rowCount: 12, errorCount: 0 },
    }), { status: 200 }))
    vi.stubGlobal('window', {
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      setTimeout: globalThis.setTimeout.bind(globalThis),
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await preflightAutomationWorkbook({
      automationId: 'shipping-automation',
      backendBaseUrl: 'https://tos.example.test/desktop-api',
      fileBase64: 'ZmFrZQ==',
      fileName: 'shipping.xlsx',
    })

    expect(result.validation?.rowCount).toBe(12)
    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://tos.example.test/desktop-api/api/automation/workbook-preflight')
    expect(JSON.parse(String(init.body))).toEqual(expect.objectContaining({
      automationId: 'shipping-automation',
      fileName: 'shipping.xlsx',
    }))
    expect(JSON.parse(String(init.body))).not.toHaveProperty('preflightOnly')
    expect(init.headers).not.toHaveProperty('X-Executor-Token')
  })

  it('surfaces the backend validation message', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      ok: false,
      detail: {
        message: '第 3 行 inv number 不能为空。任务尚未启动。',
        code: 'SHIPPING_WORKBOOK_VALIDATION_FAILED',
      },
    }), { status: 400 }))
    vi.stubGlobal('window', {
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      setTimeout: globalThis.setTimeout.bind(globalThis),
    })
    vi.stubGlobal('fetch', fetchMock)

    await expect(preflightAutomationWorkbook({
      automationId: 'shipping-automation',
      backendBaseUrl: 'https://tos.example.test/desktop-api',
      fileBase64: 'ZmFrZQ==',
      fileName: 'shipping.xls',
    })).rejects.toThrow('第 3 行 inv number 不能为空。任务尚未启动。')
  })

  it('keeps non-target modules on the existing local executor preflight path', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      ok: true,
      preflightOnly: true,
      message: '样品自动化 Excel 前置校验通过。',
    }), { status: 200 }))
    vi.stubGlobal('window', {
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      fetch: fetchMock,
      setTimeout: globalThis.setTimeout.bind(globalThis),
    })
    vi.stubGlobal('fetch', fetchMock)

    await preflightAutomationWorkbook({
      automationId: 'dispatch-automation',
      executorUrl: 'http://127.0.0.1:3210/api/run-dispatch-file',
      fileBase64: 'ZmFrZQ==',
      fileName: 'sample.xlsx',
      token: 'local-token',
    })

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('http://127.0.0.1:3210/api/run-dispatch-file')
    expect(JSON.parse(String(init.body))).toEqual(expect.objectContaining({
      automationId: 'dispatch-automation',
      preflightOnly: true,
    }))
    expect(init.headers).toEqual(expect.objectContaining({ 'X-Executor-Token': 'local-token' }))
  })
})
