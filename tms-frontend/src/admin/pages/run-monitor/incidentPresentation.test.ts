import { describe, expect, it } from 'vitest'

import zh from '../../../languages/modules/zh'
import { buildIncidentPresentation, businessFriendlyText, isTechnicalIncidentText } from './incidentPresentation'

const messages = zh.runMonitor as Record<string, string>
const translate = (key: string, params: Record<string, string | number> = {}): string => {
  const message = messages[key.replace('runMonitor.', '')] || key
  return Object.entries(params).reduce(
    (result, [name, value]) => result.replaceAll(`{${name}}`, String(value)),
    message,
  )
}

describe('incident business presentation', () => {
  it('turns an unreachable API route into a management-friendly issue', () => {
    const result = buildIncidentPresentation({
      kind: 'frontend.backend_unreachable',
      summary: 'GET /api/admin/run-observer/daily/2026-08-13 could not reach the backend',
      component: 'frontend-api-client',
    }, translate)

    expect(result.area).toBe('运行监控')
    expect(result.typeLabel).toBe('系统连接问题')
    expect(result.title).toBe('运行监控数据暂时无法获取')
    expect([result.area, result.typeLabel, result.title, result.description, result.impact, result.action].join(' '))
      .not.toMatch(/\/api\/|backend|frontend/i)
  })

  it('turns backend runtime text into a plain service issue', () => {
    const result = buildIncidentPresentation({
      kind: 'backend.unhandled_exception',
      summary: 'Caught handled exception, but response already started.',
      component: 'tms-backend',
    }, translate)

    expect(result.typeLabel).toBe('系统服务异常')
    expect(result.title).toBe('相关业务处理出现异常')
    expect(result.action).toContain('系统管理员')
  })

  it('never promotes an unknown technical message into business copy', () => {
    const result = buildIncidentPresentation({
      kind: 'vendor.runtime_fault',
      summary: 'GET /api/private/items failed with JSON parser exception',
      component: 'worker-v2',
    }, translate)

    expect(result.title).toBe('相关业务出现运行问题')
    expect(JSON.stringify(result)).not.toContain('vendor.runtime_fault')
    expect(isTechnicalIncidentText('GET /api/private/items failed')).toBe(true)
  })

  it('falls back when a historic conclusion is English or technical', () => {
    expect(businessFriendlyText('Backend connection refused', '系统连接暂时不可用', 'zh-CN'))
      .toBe('系统连接暂时不可用')
    expect(businessFriendlyText('系统暂时无法获取数据', '兜底说明', 'zh-CN'))
      .toBe('系统暂时无法获取数据')
  })
})
