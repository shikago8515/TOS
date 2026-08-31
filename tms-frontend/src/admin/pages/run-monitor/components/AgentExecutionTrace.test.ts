// @vitest-environment jsdom

import { createApp, nextTick, type App } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'

import AgentExecutionTrace from './AgentExecutionTrace.vue'

let apps: App<Element>[] = []

function mount(props: Record<string, unknown>): HTMLElement {
  const root = document.createElement('div')
  document.body.append(root)
  const app = createApp(AgentExecutionTrace, props)
  app.mount(root)
  apps.push(app)
  return root
}

afterEach(() => {
  apps.forEach((app) => app.unmount())
  apps = []
  document.body.innerHTML = ''
})

describe('AgentExecutionTrace', () => {
  it('keeps the real tool ledger collapsed until requested and emits inspect metadata', async () => {
    const inspect = vi.fn()
    const root = mount({
      traces: [
        { tool: 'resolve_user', status: 'succeeded', count: 1, failureRuns: null },
        {
          tool: 'request_run_evidence', status: 'fulfilled', count: null, failureRuns: null,
          requestId: 'evidence-1', component: 'helper-runtime',
        },
      ],
      onInspect: inspect,
    })

    expect(root.textContent).toContain('诊断轨迹')
    expect(root.textContent).toContain('2 步')
    const eventList = root.querySelector<HTMLElement>('.agent-trace__events')
    expect(eventList?.style.display).toBe('none')

    root.querySelector<HTMLButtonElement>('.agent-trace__summary')?.click()
    await nextTick()
    expect(eventList?.style.display).not.toBe('none')
    expect(root.textContent).toContain('请求日志证据')

    root.querySelectorAll<HTMLButtonElement>('.agent-trace__events button')[1]?.click()
    expect(inspect).toHaveBeenCalledWith(expect.objectContaining({
      id: 'request_run_evidence:evidence-1', state: 'ok', summary: 'helper-runtime',
    }))
  })

  it('uses one continuous running row while the synchronous request is in flight', () => {
    const root = mount({ running: true })
    expect(root.textContent).toContain('正在等待实际工具事件')
    expect(root.textContent).toContain('正在等待服务返回实际工具轨迹')
    expect(root.querySelectorAll('.agent-trace__events li')).toHaveLength(1)
  })

  it('distinguishes module error evidence from desktop diagnostics in the tool ledger', async () => {
    const root = mount({
      traces: [
        {
          tool: 'request_error_log', status: 'fulfilled', count: null, failureRuns: null,
          component: 'automation.shipping-automation',
        },
        {
          tool: 'analyze_helper_evidence', status: 'succeeded', count: null, failureRuns: null,
          component: 'electron.diagnostics',
        },
      ],
    })

    root.querySelector<HTMLButtonElement>('.agent-trace__summary')?.click()
    await nextTick()
    expect(root.textContent).toContain('读取模块报错日志')
    expect(root.textContent).toContain('分析诊断日志')
  })

  it('keeps the real model lifecycle separate from the tool ledger', () => {
    const root = mount({
      running: true,
      model: {
        provider: 'deepseek', model: 'deepseek-v4-flash', status: 'succeeded',
        durationMs: 842, promptTokens: 31, completionTokens: 4, totalTokens: 35, reason: '',
      },
    })

    expect(root.textContent).toContain('大模型')
    expect(root.textContent).toContain('deepseek · deepseek-v4-flash')
    expect(root.textContent).toContain('已完成 · 842 ms · 35 tokens')
    expect(root.querySelector('.agent-model-row')?.getAttribute('title')).toBe('输入 31 · 输出 4 · 合计 35 tokens')
    expect(root.querySelectorAll('.agent-trace__events li')).toHaveLength(0)
    expect(root.textContent).not.toContain('正在等待服务返回实际工具轨迹')
  })

  it('labels an unavailable model explicitly without fabricating timing or tokens', () => {
    const root = mount({
      model: {
        provider: 'deepseek', model: 'deepseek-v4-flash', status: 'unavailable',
        durationMs: null, promptTokens: null, completionTokens: null, totalTokens: null,
        reason: 'model_unavailable',
      },
    })

    expect(root.textContent).toContain('暂不可用')
    expect(root.textContent).not.toContain('tokens')
    expect(root.textContent).not.toContain(' ms')
    expect(root.querySelector('.agent-model-row')?.getAttribute('data-state')).toBe('unavailable')
  })
})
