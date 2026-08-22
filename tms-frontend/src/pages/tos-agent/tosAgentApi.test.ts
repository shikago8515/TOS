import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  buildBackendDownloadUrl,
  postFormData,
  requestBackendJson,
} from '../../shared/api/backendClient'
import type { AgentTaskRun, ConfirmationCredential } from './tosAgentModel'
import { rememberConfirmation } from './tosAgentModel'
import {
  buildAgentArtifactUrl,
  cancelAgentRun,
  confirmAgentRun,
  createAgentThread,
  getAgentThread,
  listAgentThreads,
  normalizeTosAgentError,
  requestAgentConfirmationChallenge,
  submitAgentMessage,
} from './tosAgentApi'

vi.mock('../../shared/api/backendClient', () => ({
  buildBackendDownloadUrl: vi.fn(),
  postFormData: vi.fn(),
  requestBackendJson: vi.fn(),
}))

const runId = 'a'.repeat(32)

function awaitingRun(): AgentTaskRun {
  return {
    runId,
    threadId: 'b'.repeat(32),
    messageId: 'c'.repeat(32),
    goal: '核对发票',
    attachmentIds: [],
    status: 'awaiting_confirmation',
    planVersion: 3,
    plan: null,
    toolCalls: [],
    artifacts: [],
    createdAt: '2026-08-14T00:00:00Z',
    updatedAt: '2026-08-14T00:00:01Z',
  }
}

describe('tosAgentApi', () => {
  beforeEach(() => {
    vi.mocked(buildBackendDownloadUrl).mockReset()
    vi.mocked(postFormData).mockReset()
    vi.mocked(requestBackendJson).mockReset()
  })

  it('uses the version-checked remote JSON API for thread creation and encoded recovery', async () => {
    vi.mocked(requestBackendJson).mockResolvedValue({})

    await createAgentThread('发票核对')
    await getAgentThread('thread/id with space')

    expect(vi.mocked(requestBackendJson).mock.calls.map(([request]) => request)).toEqual([
      {
        method: 'POST',
        path: '/api/agent/threads',
        body: { title: '发票核对' },
        backendTarget: 'remote',
        requireRuntimeVersion: true,
      },
      {
        path: '/api/agent/threads/thread%2Fid%20with%20space',
        backendTarget: 'remote',
        requireRuntimeVersion: true,
      },
    ])
  })

  it('lists thread summaries through the version-checked remote backend client', async () => {
    vi.mocked(requestBackendJson).mockResolvedValueOnce([{
      threadId: 'd'.repeat(32),
      title: '核对发票',
      updatedAt: '2026-08-17T10:00:00+08:00',
      latestRunStatus: 'awaiting_confirmation',
    }])

    const result = await listAgentThreads(25)

    expect(requestBackendJson).toHaveBeenCalledWith({
      path: '/api/agent/threads?limit=25',
      backendTarget: 'remote',
      requireRuntimeVersion: true,
    })
    expect(result[0]?.title).toBe('核对发票')
    expect(Object.isFrozen(result)).toBe(true)
  })

  it.each([0, 51, 1.5, Number.NaN])(
    'rejects invalid history limit %s without a request',
    async (limit) => {
      await expect(listAgentThreads(limit)).rejects.toThrow('历史对话请求无效。')
      expect(vi.mocked(requestBackendJson)).not.toHaveBeenCalled()
    },
  )

  it('submits content and repeated files to the remote runtime while retaining upload progress', async () => {
    vi.mocked(postFormData).mockResolvedValue({ messageId: 'c', runId: 'a', status: 'analyzing' })
    const firstFile = new File(['invoice'], 'invoice.xlsx')
    const secondFile = new File(['reference'], 'reference.xlsx')
    const onProgress = vi.fn()

    await submitAgentMessage('thread/id', '请核对附件', [firstFile, secondFile], onProgress)

    const request = vi.mocked(postFormData).mock.calls[0]?.[0]
    expect(request).toMatchObject({
      path: '/api/agent/threads/thread%2Fid/messages',
      onProgress,
      backendTarget: 'remote',
      requireRuntimeVersion: true,
    })
    expect(request?.formData.get('content')).toBe('请核对附件')
    expect(request?.formData.getAll('files')).toEqual([firstFile, secondFile])
  })

  it('parses a confirmation challenge and consumes its remembered token before confirming', async () => {
    const run = awaitingRun()
    vi.mocked(requestBackendJson)
      .mockResolvedValueOnce({
        runId,
        planVersion: 3,
        confirmationToken: 'one-time-token',
      })
      .mockResolvedValueOnce({ messageId: run.messageId, runId, status: 'running' })

    const credential = await requestAgentConfirmationChallenge('run/id')
    rememberConfirmation(run, credential)
    await confirmAgentRun(run)

    expect(credential).toEqual({
      runId,
      planVersion: 3,
      confirmationToken: 'one-time-token',
    })
    expect(vi.mocked(requestBackendJson).mock.calls.map(([request]) => request)).toEqual([
      {
        method: 'POST',
        path: '/api/agent/runs/run%2Fid/confirmation-challenge',
        backendTarget: 'remote',
        requireRuntimeVersion: true,
      },
      {
        method: 'POST',
        path: `/api/agent/runs/${runId}/confirm`,
        body: { planVersion: 3, confirmationToken: 'one-time-token' },
        backendTarget: 'remote',
        requireRuntimeVersion: true,
      },
    ])
    await expect(confirmAgentRun(run)).rejects.toThrow('当前状态或确认信息已失效。')
    expect(requestBackendJson).toHaveBeenCalledTimes(2)
  })

  it('rejects mismatched explicit confirmation credentials without making a request', async () => {
    const run = awaitingRun()
    const credential: ConfirmationCredential = {
      runId,
      planVersion: 3,
      confirmationToken: 'remembered-token',
    }
    rememberConfirmation(run, credential)

    await expect(confirmAgentRun(run, {
      ...credential,
      planVersion: 4,
    })).rejects.toThrow('当前状态或确认信息已失效。')
    expect(requestBackendJson).not.toHaveBeenCalled()
  })

  it('uses encoded remote endpoints for cancellation and trusted artifact downloads', async () => {
    vi.mocked(requestBackendJson).mockResolvedValue({})
    vi.mocked(buildBackendDownloadUrl).mockResolvedValue(
      'http://218.240.184.58/tos/desktop-api/result.xlsx',
    )

    await cancelAgentRun('run/id')
    await expect(buildAgentArtifactUrl('artifact/id')).resolves.toBe(
      'http://218.240.184.58/tos/desktop-api/result.xlsx',
    )

    expect(requestBackendJson).toHaveBeenCalledWith({
      method: 'POST',
      path: '/api/agent/runs/run%2Fid/cancel',
      backendTarget: 'remote',
      requireRuntimeVersion: true,
    })
    expect(buildBackendDownloadUrl).toHaveBeenCalledWith(
      '/api/agent/artifacts/artifact%2Fid/download',
      'remote',
    )
  })

  it('allows only fixed public backend errors and replaces all other values with one safe fallback', () => {
    const publicMessages = [
      '请求参数无效。',
      '请求的 Agent 记录或结果不存在。',
      '当前状态或确认信息已失效。',
      '上传文件过大。',
      'TOS Agent 当前不可用，请稍后重试。',
      'TOS Agent 服务暂时不可用，请稍后重试。',
      '事件游标无效。',
    ]
    for (const message of publicMessages) {
      expect(normalizeTosAgentError(new Error(message))).toBe(message)
    }
    for (const unsafe of [
      new Error('<html>token=secret</html>'),
      new Error('D:\\private\\model.json'),
      new Error('https://internal.example/token'),
      { detail: '请求参数无效。' },
      { message: 'Bearer secret-token' },
      null,
    ]) {
      expect(normalizeTosAgentError(unsafe)).toBe('TOS Agent 请求失败，请稍后重试。')
    }
  })

  it('falls back safely when Error.message is not a string or its getter throws sensitive text', () => {
    const objectMessage = new Error('placeholder')
    Object.defineProperty(objectMessage, 'message', {
      value: { token: 'secret-token' },
    })
    const throwingMessage = new Error('placeholder')
    Object.defineProperty(throwingMessage, 'message', {
      get: () => { throw new Error('Bearer secret-token at D:\\private\\model.json') },
    })

    expect(normalizeTosAgentError(objectMessage)).toBe('TOS Agent 请求失败，请稍后重试。')
    expect(normalizeTosAgentError(throwingMessage)).toBe('TOS Agent 请求失败，请稍后重试。')
  })
})
