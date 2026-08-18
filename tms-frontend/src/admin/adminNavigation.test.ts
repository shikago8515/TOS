import { describe, expect, it } from 'vitest'

import {
  adminNavigationItems,
  filterAdminNavigationOptions,
  highlightAdminSearchText,
  moveAdminSearchSelection,
  type AdminSearchOption,
} from './adminNavigation'

const options: AdminSearchOption[] = [
  {
    ...adminNavigationItems[0],
    title: '身份与访问',
    subtitle: '员工账号、角色与启用状态',
  },
  {
    ...adminNavigationItems[1],
    title: '组织管理',
    subtitle: '维护账号可选择的组织',
  },
  {
    ...adminNavigationItems[2],
    title: '共享群组',
    subtitle: '从已有账号中维护云盘共享成员',
  },
  {
    ...adminNavigationItems[3],
    title: '下载中心',
    subtitle: '管理执行记录与下载文件',
  },
  {
    ...adminNavigationItems[4],
    title: 'AI 智能监控',
    subtitle: '实时运行、系统异常与每日复盘',
  },
  {
    ...adminNavigationItems[5],
    title: '版本更新记录',
    subtitle: '查看 TOS 产品与模块的发布历史',
  },
]

describe('administrator command navigation', () => {
  it('keeps the sidebar and command search on one canonical page list', () => {
    expect(adminNavigationItems.map((item) => item.path)).toEqual([
      '/admin',
      '/admin/organizations',
      '/admin/cloud-drive-groups',
      '/admin/download-center',
      '/admin/run-monitor',
      '/admin/release-updates',
    ])
  })

  it('matches localized titles, aliases, and multiple query tokens', () => {
    expect(filterAdminNavigationOptions(options, '下载')[0]?.path).toBe('/admin/download-center')
    expect(filterAdminNavigationOptions(options, 'account')[0]?.path).toBe('/admin')
    expect(filterAdminNavigationOptions(options, '运行 异常')[0]?.path).toBe('/admin/run-monitor')
    expect(filterAdminNavigationOptions(options, '工厂')[0]?.path).toBe('/admin/organizations')
    expect(filterAdminNavigationOptions(options, '版本 发布')[0]?.path).toBe('/admin/release-updates')
    expect(filterAdminNavigationOptions(options, '不存在')).toEqual([])
  })

  it('highlights a title match without using HTML injection', () => {
    expect(highlightAdminSearchText('下载中心', '下载')).toEqual([
      { text: '下载', highlighted: true },
      { text: '中心', highlighted: false },
    ])
    expect(highlightAdminSearchText('身份与访问', 'account')).toEqual([
      { text: '身份与访问', highlighted: false },
    ])
  })

  it('wraps keyboard selection and handles an empty result list', () => {
    expect(moveAdminSearchSelection(-1, 1, 4)).toBe(0)
    expect(moveAdminSearchSelection(3, 1, 4)).toBe(0)
    expect(moveAdminSearchSelection(0, -1, 4)).toBe(3)
    expect(moveAdminSearchSelection(0, 1, 0)).toBe(-1)
  })
})
