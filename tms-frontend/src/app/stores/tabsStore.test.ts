import { describe, expect, it } from 'vitest'

import { normalizeStoredRouteTabs, type RouteTab } from './tabsStore'

function tab(overrides: Partial<RouteTab>): RouteTab {
  return {
    title: '页面',
    path: '/example',
    name: 'example',
    isKeepAlive: '1',
    isAffix: '0',
    ...overrides,
  }
}

describe('tabsStore legacy route migration', () => {
  it('migrates the removed automation archive tab to the unified download center', () => {
    const tabs = normalizeStoredRouteTabs([
      tab({
        title: '自动化执行档案',
        path: '/automation-runs',
        name: 'automation-runs',
      }),
    ])

    expect(tabs).toEqual([
      expect.objectContaining({
        title: '下载中心',
        path: '/download-center?view=activities',
        name: 'download-center',
        isKeepAlive: '1',
        isAffix: '0',
      }),
    ])
  })

  it('deduplicates a migrated legacy tab when the download center tab already exists', () => {
    const tabs = normalizeStoredRouteTabs([
      tab({
        title: '自动化执行档案',
        path: '/automation-runs?page=2',
        name: 'automation-runs',
      }),
      tab({
        title: '下载中心',
        path: '/download-center?view=activities',
        name: 'download-center',
      }),
    ])

    expect(tabs).toHaveLength(1)
    expect(tabs[0]?.path).toBe('/download-center?view=activities')
  })
})
