import { describe, expect, it } from 'vitest'

import { getHomeCopy, type HomeCopyKey } from './homeCopy'

describe('homeCopy', () => {
  it.each([
    ['dashboardTitle', 'Automation Value Overview'],
    ['kpiSavedHours', 'Estimated monthly hours saved'],
    ['baselinePending', 'Baseline not configured'],
    ['moduleDetailsTitle', 'Module value and execution details'],
  ] satisfies Array<[HomeCopyKey, string]>)('provides explicit English copy for %s', (key, expected) => {
    expect(getHomeCopy(key, true)).toBe(expected)
  })

  it('interpolates real counts without changing the source dictionary', () => {
    expect(getHomeCopy('kpiRunsDetail', false, { success: 12, modules: 4 })).toBe('12 条成功 · 覆盖 4 个模块')
  })

  it('labels the reference-layout filters and imported time baselines explicitly', () => {
    expect(getHomeCopy('currentMonth', false)).toBe('本月')
    expect(getHomeCopy('allDepartments', false)).toBe('全部部门')
    expect(getHomeCopy('allModules', false)).toBe('全部模块')
    expect(getHomeCopy('baselineCell', false)).toBe('待配置')
    expect(getHomeCopy('kpiBaselineCoverageDetail', false, { configured: 20, total: 22 })).toBe('20/22 个项目已配置')
  })
})
