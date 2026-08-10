import type { TosModuleGroup } from '../domain/moduleCatalog'

export interface SidebarGroupIdentity {
  initials: string
  accent: string
}

const sidebarGroupIdentityMap: Partial<Record<TosModuleGroup, SidebarGroupIdentity>> = {
  jessica: { initials: 'JE', accent: '#f97316' },
  sophia: { initials: 'SO', accent: '#3b6edb' },
  jane: { initials: 'JA', accent: '#6853e7' },
  eric: { initials: 'ER', accent: '#1698a3' },
  jason: { initials: 'JS', accent: '#6b4ce6' },
  'finance-excel': { initials: 'LU', accent: '#f3a712' },
}

export function getSidebarGroupIdentity(groupId: TosModuleGroup): SidebarGroupIdentity | null {
  return sidebarGroupIdentityMap[groupId] ?? null
}
