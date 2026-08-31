import { describe, expect, it } from 'vitest'

import {
  agentDataSourceLabel,
  agentModelExecutionSummary,
  agentModelIdentity,
  agentModelUsageDetail,
  buildAgentToolEvents,
  overallAgentToolState,
  pendingAgentToolEvent,
} from './agentDiagnosticModel'

describe('agent diagnostic presentation model', () => {
  it('projects durable tool metadata into stable inspectable events', () => {
    const events = buildAgentToolEvents([
      {
        tool: 'request_run_evidence',
        status: 'fulfilled',
        count: null,
        failureRuns: null,
        requestId: 'evidence-1',
        component: 'helper-runtime',
        reason: '',
      },
      {
        tool: 'analyze_helper_evidence',
        status: 'succeeded',
        count: null,
        failureRuns: null,
        provider: 'rules',
      },
    ])

    expect(events[0]).toMatchObject({
      id: 'request_run_evidence:evidence-1',
      label: '请求日志证据',
      state: 'ok',
      summary: 'helper-runtime',
    })
    expect(events[0].details).toContainEqual({
      key: 'requestId', label: '请求编号', value: 'evidence-1', monospace: true,
    })
    expect(events[1]).toMatchObject({ label: '分析日志证据', state: 'ok', summary: 'rules' })
    expect(overallAgentToolState(events)).toBe('ok')
  })

  it('distinguishes blocked, warning, and running states without calling them all failures', () => {
    const events = buildAgentToolEvents([
      { tool: 'request_run_evidence', status: 'blocked', count: null, failureRuns: null, reason: 'subject_required' },
      { tool: 'list_user_runs', status: 'unavailable', count: null, failureRuns: null },
    ])

    expect(events[0]).toMatchObject({ state: 'blocked', summary: '请先选择一个用户' })
    expect(events[1].state).toBe('warning')
    expect(overallAgentToolState(events)).toBe('blocked')
    expect(pendingAgentToolEvent()).toMatchObject({ state: 'running', id: 'diagnostic-turn:pending' })
  })

  it('uses business-facing source labels', () => {
    expect(agentDataSourceLabel('helper_log_evidence')).toBe('本机日志证据')
    expect(agentDataSourceLabel('structured_run_telemetry')).toBe('结构化运行遥测')
  })

  it('shows only real model timing and usage values', () => {
    const completed = {
      provider: 'deepseek', model: 'deepseek-v4-flash', status: 'succeeded' as const,
      durationMs: 842.5, promptTokens: 31, completionTokens: 4, totalTokens: 35, reason: '',
    }
    expect(agentModelIdentity(completed)).toBe('deepseek · deepseek-v4-flash')
    expect(agentModelExecutionSummary(completed)).toBe('已完成 · 843 ms · 35 tokens')
    expect(agentModelUsageDetail(completed)).toBe('输入 31 · 输出 4 · 合计 35 tokens')

    expect(agentModelExecutionSummary({
      ...completed, status: 'running', durationMs: null,
      promptTokens: null, completionTokens: null, totalTokens: null,
    })).toBe('正在调用')
  })
})
