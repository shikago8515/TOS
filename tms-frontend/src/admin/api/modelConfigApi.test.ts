import { beforeEach, describe, expect, it, vi } from 'vitest'

const { requestBackendJsonMock } = vi.hoisted(() => ({ requestBackendJsonMock: vi.fn() }))
vi.mock('../../shared/api/backendClient', () => ({ requestBackendJson: requestBackendJsonMock }))

import { fetchDeepSeekBalance, fetchModelConfig, testModelConfig, updateModelConfig } from './modelConfigApi'

beforeEach(() => requestBackendJsonMock.mockReset())

describe('run observer model configuration client', () => {
  it('normalizes config without reading back an API key', async () => {
    requestBackendJsonMock.mockResolvedValue({
      config: { provider: 'openai-compatible', endpoint: 'https://model/v1', model: 'ops',
        timeoutSeconds: 45, hasApiKey: true, keyHint: '****0012', apiKey: 'secret' },
    })
    const config = await fetchModelConfig()
    expect(config).toEqual({ provider: 'openai-compatible', endpoint: 'https://model/v1',
      model: 'ops', timeoutSeconds: 45, configured: true, keyHint: '****0012' })
    expect(config).not.toHaveProperty('apiKey')
  })

  it('treats the rules provider as ready and aligns timeout with the backend contract', async () => {
    requestBackendJsonMock.mockResolvedValue({
      provider: 'rules', timeoutSeconds: 999, hasApiKey: false,
    })

    await expect(fetchModelConfig()).resolves.toMatchObject({
      provider: 'rules', configured: true, timeoutSeconds: 120,
    })
  })

  it('omits blank keys so saving preserves the stored credential', async () => {
    requestBackendJsonMock.mockResolvedValue({ provider: 'rules' })
    await updateModelConfig({
      provider: 'openai-compatible', endpoint: ' https://model/v1 ', model: ' ops ',
      apiKey: '  ', timeoutSeconds: 60,
    })
    expect(requestBackendJsonMock).toHaveBeenCalledWith({
      method: 'PUT', path: '/api/admin/run-observer/model-config',
      body: { provider: 'openai-compatible', endpoint: 'https://model/v1', model: 'ops', timeoutSeconds: 60 },
      backendTarget: 'local',
    })
  })

  it('uses the stable connection test endpoint with a bounded timeout', async () => {
    requestBackendJsonMock.mockResolvedValue({ ok: true, message: 'ok', latencyMs: 21 })
    await expect(testModelConfig({ provider: 'rules', endpoint: '', model: '', apiKey: '', timeoutSeconds: 20 }))
      .resolves.toEqual({ ok: true, message: 'ok', latencyMs: 21 })
    expect(requestBackendJsonMock).toHaveBeenCalledWith(expect.objectContaining({
      method: 'POST', path: '/api/admin/run-observer/model-config/test', timeoutMs: 25_000,
    }))
  })

  it('reads and normalizes DeepSeek balance through the backend-only route', async () => {
    requestBackendJsonMock.mockResolvedValue({
      isAvailable: true,
      keyHint: '****0012',
      balanceInfos: [{
        currency: 'CNY', totalBalance: '12.34', grantedBalance: '2.34', toppedUpBalance: '10.00',
      }],
    })
    const draft = {
      provider: 'openai-compatible' as const,
      endpoint: 'https://api.deepseek.com/chat/completions',
      model: 'deepseek-v4-flash',
      apiKey: 'temporary-key',
      timeoutSeconds: 12,
    }
    await expect(fetchDeepSeekBalance(draft)).resolves.toEqual({
      isAvailable: true,
      keyHint: '****0012',
      balanceInfos: [{
        currency: 'CNY', totalBalance: '12.34', grantedBalance: '2.34', toppedUpBalance: '10.00',
      }],
    })
    expect(requestBackendJsonMock).toHaveBeenCalledWith(expect.objectContaining({
      method: 'POST', path: '/api/admin/run-observer/model-config/deepseek-balance',
    }))
  })
})
