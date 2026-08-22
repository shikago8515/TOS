import { describe, expect, it } from 'vitest'

import type { TosModuleDefinition, TosModuleGroup } from '../domain/moduleCatalog'
import type { SidebarGroupIdentity } from './sidebarIdentity'
import {
  buildWorkspaceSearchItems,
  filterWorkspaceSearchItems,
  splitWorkspaceSidebarGroups,
  type SidebarGroup,
} from './workspaceNavigation'

function createModule(
  id: string,
  path: string,
  group: TosModuleGroup,
  navLabel = id,
): TosModuleDefinition {
  return {
    id,
    path,
    routeName: id,
    title: navLabel,
    titleEn: navLabel,
    navLabel,
    navLabelEn: navLabel,
    group,
    category: 'excel',
    stage: 'production',
    description: navLabel,
    descriptionEn: navLabel,
    order: 1,
  }
}

function createGroup(
  id: TosModuleGroup,
  displayLabel: string,
  module: TosModuleDefinition,
  identity: SidebarGroupIdentity | null = null,
): SidebarGroup {
  return {
    id,
    label: displayLabel,
    labelEn: displayLabel,
    displayLabel,
    identity,
    isCollapsible: id !== 'home',
    showLabel: id !== 'home',
    hasSingleCategory: true,
    categories: [{
      id: `${id}:excel`,
      cat: 'excel',
      modules: [module],
      parents: [],
    }],
  }
}

const home = createGroup('home', '首页', createModule('home', '/', 'home', '首页'))
const jessica = createGroup(
  'jessica',
  'Jessica',
  createModule('packing-list', '/packing-list', 'jessica', 'Packing List 下载'),
  { initials: 'JE', accent: '#f97316' },
)
const lucia = createGroup(
  'finance-excel',
  'Lucia',
  createModule('work-sales', '/work-sales', 'finance-excel', 'Work Sales'),
  { initials: 'LU', accent: '#f3a712' },
)
const database = createGroup(
  'database',
  'Database',
  createModule('database-all', '/database', 'database', '数据库总览'),
)
const generalTools = createGroup(
  'general-tools',
  '通用工具',
  createModule('download-center', '/download-center', 'general-tools', '下载中心'),
)
const groups = [home, database, jessica, lucia, generalTools]

describe('workspaceNavigation', () => {
  it('shows exactly the person workspaces assigned by an administrator', () => {
    const sections = splitWorkspaceSidebarGroups(groups, ['jessica'])

    expect(sections.assignedWorkspaces.map((group) => group.id)).toEqual(['jessica'])
    expect(sections.teamWorkspaces.map((group) => group.id)).toEqual(['finance-excel'])
    expect(sections.operationalGroups.map((group) => group.id)).toEqual(['database'])
    expect(sections.generalTools?.id).toBe('general-tools')
  })

  it('does not infer personal workspace placement from a display name, username, or email', () => {
    const sections = splitWorkspaceSidebarGroups(groups, [])
    expect(sections.assignedWorkspaces).toEqual([])
    expect(sections.teamWorkspaces.map((group) => group.id)).toEqual(['jessica', 'finance-excel'])
  })

  it('builds searchable module, person, and permitted access entries from supplied data', () => {
    const sections = splitWorkspaceSidebarGroups(groups, ['jessica'])
    const items = buildWorkspaceSearchItems(sections, {
      getModuleLabel: (module) => module.navLabel,
      getModuleIcon: () => 'files',
      assignedWorkspaceLabel: '我的工作台',
      teamWorkspaceLabel: '团队工作区',
      accessItems: [{
        id: 'access:cloud',
        path: '/cloud-drive',
        label: '共享云盘',
        description: '独立云盘入口',
        icon: 'files',
      }],
    })

    expect(items.some((item) => item.id === 'person:jessica' && item.description === '我的工作台')).toBe(true)
    expect(items.some((item) => item.id === 'person:finance-excel' && item.description === '团队工作区')).toBe(true)
    expect(items.some((item) => item.path === '/packing-list' && item.kind === 'module')).toBe(true)
    expect(items.some((item) => item.path === '/cloud-drive' && item.kind === 'access')).toBe(true)
    expect(filterWorkspaceSearchItems(items, 'Packing List').map((item) => item.path)).toContain('/packing-list')
    expect(filterWorkspaceSearchItems(items, '云盘').map((item) => item.path)).toEqual(['/cloud-drive'])
  })
})
