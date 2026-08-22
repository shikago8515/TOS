import { describe, expect, it } from 'vitest'

import { businessModuleLabel } from './businessFollowUpPresentation'

describe('businessModuleLabel', () => {
  it('uses the real TOS navigation owner and module label', () => {
    expect(businessModuleLabel('shipping-automation')).toBe('Jessica · VENT')
    expect(businessModuleLabel('excel-template-mapper-test')).toBe('通用工具 · 通用 Excel 处理')
  })

  it('does not expose technical instance ids as people', () => {
    expect(businessModuleLabel('tms-backend', 'legacy-local')).toBe('系统 · TMS 后端')
    expect(businessModuleLabel('automation-launcher', 'luenthai-installed-helper-e2e')).toBe('系统 · 自动化启动器')
  })

  it('keeps a real owner for an uncatalogued business module', () => {
    expect(businessModuleLabel('custom-workflow', 'Lupen Lu')).toBe('Lupen Lu · custom-workflow')
  })
})
