import type {
  TosModuleCategory,
  TosModuleDefinition,
  TosModuleGroup,
  TosNavGroupDefinition,
  TosNavParentDefinition,
} from '../domain/moduleCatalog'
import type { SidebarGroupIdentity } from './sidebarIdentity'

export const PERSONAL_PROFILE_ROUTE_NAME = 'personal-profile'

export interface SidebarNavParent {
  id: string
  parent: TosNavParentDefinition
  modules: TosModuleDefinition[]
}

export interface SidebarCategory {
  id: string
  cat: TosModuleCategory
  modules: TosModuleDefinition[]
  parents: SidebarNavParent[]
}

export interface SidebarGroup extends TosNavGroupDefinition {
  categories: SidebarCategory[]
  hasSingleCategory: boolean
  displayLabel: string
  identity: SidebarGroupIdentity | null
  isCollapsible: boolean
  showLabel: boolean
}

export interface WorkspaceSidebarSections {
  home: SidebarGroup | null
  assignedWorkspaces: SidebarGroup[]
  teamWorkspaces: SidebarGroup[]
  operationalGroups: SidebarGroup[]
  generalTools: SidebarGroup | null
}

export type WorkspaceSearchItemKind = 'module' | 'person' | 'access'

export interface WorkspaceSearchItem {
  id: string
  path: string
  label: string
  description: string
  icon: string
  kind: WorkspaceSearchItemKind
  keywords: string
}

export interface WorkspaceAccessSearchItem {
  id: string
  path: string
  label: string
  description: string
  icon: string
}

export interface WorkspaceSearchOptions {
  getModuleLabel: (module: TosModuleDefinition) => string
  getModuleIcon: (module: TosModuleDefinition) => string
  assignedWorkspaceLabel: string
  teamWorkspaceLabel: string
  accessItems?: WorkspaceAccessSearchItem[]
}

export function splitWorkspaceSidebarGroups(
  groups: readonly SidebarGroup[],
  workspaceCodes: readonly string[],
): WorkspaceSidebarSections {
  const assignedCodes = new Set(workspaceCodes)
  const personGroups = groups.filter((group) => group.identity !== null)

  return {
    home: groups.find((group) => group.id === 'home') ?? null,
    assignedWorkspaces: groups.filter((group) => group.identity !== null && assignedCodes.has(group.id)),
    teamWorkspaces: personGroups.filter((group) => !assignedCodes.has(group.id)),
    operationalGroups: groups.filter((group) => (
      group.identity === null
      && group.id !== 'home'
      && group.id !== 'general-tools'
    )),
    generalTools: groups.find((group) => group.id === 'general-tools') ?? null,
  }
}

export function buildWorkspaceSearchItems(
  sections: WorkspaceSidebarSections,
  options: WorkspaceSearchOptions,
): WorkspaceSearchItem[] {
  const items: WorkspaceSearchItem[] = []
  const seenPaths = new Set<string>()
  const orderedGroups = [
    ...sections.assignedWorkspaces,
    ...sections.teamWorkspaces,
    ...sections.operationalGroups,
    sections.generalTools,
  ].filter((group): group is SidebarGroup => Boolean(group))

  if (sections.home) {
    const homeModule = readGroupModules(sections.home)[0]
    if (homeModule) {
      addSearchItem(items, seenPaths, {
        id: `module:${homeModule.id}`,
        path: homeModule.path,
        label: options.getModuleLabel(homeModule),
        description: sections.home.displayLabel,
        icon: options.getModuleIcon(homeModule),
        kind: 'module',
        keywords: buildKeywords(sections.home, homeModule),
      })
    }
  }

  for (const group of orderedGroups) {
    const modules = readGroupModules(group)
    const firstModule = modules[0]
    if (group.identity && firstModule) {
      addSearchItem(items, seenPaths, {
        id: `person:${group.id}`,
        path: firstModule.path,
        label: group.displayLabel,
        description: sections.assignedWorkspaces.some((workspace) => workspace.id === group.id)
          ? options.assignedWorkspaceLabel
          : options.teamWorkspaceLabel,
        icon: 'user',
        kind: 'person',
        keywords: [group.id, group.label, group.labelEn, group.displayLabel].join(' '),
      }, false)
    }

    for (const module of modules) {
      addSearchItem(items, seenPaths, {
        id: `module:${module.id}`,
        path: module.path,
        label: options.getModuleLabel(module),
        description: group.displayLabel,
        icon: options.getModuleIcon(module),
        kind: 'module',
        keywords: buildKeywords(group, module),
      })
    }
  }

  for (const accessItem of options.accessItems ?? []) {
    addSearchItem(items, seenPaths, {
      ...accessItem,
      kind: 'access',
      keywords: `${accessItem.label} ${accessItem.description}`,
    })
  }

  return items
}

export function filterWorkspaceSearchItems(
  items: readonly WorkspaceSearchItem[],
  query: string,
  limit = 8,
): WorkspaceSearchItem[] {
  const normalizedQuery = normalizeSearchText(query)
  if (!normalizedQuery) {
    return []
  }

  return items
    .filter((item) => normalizeSearchText(`${item.label} ${item.description} ${item.keywords}`).includes(normalizedQuery))
    .slice(0, Math.max(1, limit))
}

function readGroupModules(group: SidebarGroup): TosModuleDefinition[] {
  return group.categories.flatMap((category) => [
    ...category.modules,
    ...category.parents.flatMap((parent) => parent.modules),
  ])
}

function addSearchItem(
  target: WorkspaceSearchItem[],
  seenPaths: Set<string>,
  item: WorkspaceSearchItem,
  deDuplicatePath = true,
): void {
  if (deDuplicatePath && seenPaths.has(item.path)) {
    return
  }
  if (deDuplicatePath) {
    seenPaths.add(item.path)
  }
  target.push(item)
}

function buildKeywords(group: SidebarGroup, module: TosModuleDefinition): string {
  return [
    group.id,
    group.label,
    group.labelEn,
    group.displayLabel,
    module.id,
    module.title,
    module.titleEn,
    module.navLabel,
    module.navLabelEn,
  ].join(' ')
}

function normalizeSearchText(value: string): string {
  return value.trim().toLocaleLowerCase().replace(/\s+/g, '')
}
