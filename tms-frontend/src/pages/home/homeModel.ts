import {
  getModulesByGroup,
  tosModules,
  tosNavGroups,
  type TosModuleDefinition,
  type TosModuleGroup,
} from '../../domain/moduleCatalog'
import {
  findProcessHistoryModuleByModuleId,
  processHistoryPeople,
  type ProcessHistoryModuleDefinition,
} from '../../shared/process/processHistoryPeople'

export type HomePersonGroupId = Extract<
  TosModuleGroup,
  'jessica' | 'sophia' | 'jane' | 'eric' | 'jason' | 'finance-excel'
>

export interface HomePersonGroup {
  id: HomePersonGroupId
  label: string
  labelEn: string
  modules: TosModuleDefinition[]
  primaryModule?: TosModuleDefinition
}

export const homePersonGroupIds = [
  'jessica',
  'sophia',
  'jane',
  'eric',
  'jason',
  'finance-excel',
] as const satisfies readonly HomePersonGroupId[]

const homeGroupLabels = new Map(
  tosNavGroups.map((group) => [group.id, { label: group.label, labelEn: group.labelEn }]),
)

const homeActivityPersonGroupAliases = new Map<string, HomePersonGroupId>([
  ['microsoft-login-n8n', 'jane'],
  ['microsoft-login-n8n-demo', 'jane'],
  ['ticket-owner-statistics', 'jane'],
  ['shipping-automation-2', 'jane'],
  ['infornexus-auto-add', 'eric'],
])

export const homePeople: HomePersonGroup[] = homePersonGroupIds.map((groupId) => {
  const group = homeGroupLabels.get(groupId)
  const modules = getModulesByGroup(groupId).filter((module) => module.stage !== 'placeholder')

  return {
    id: groupId,
    label: group?.label || groupId,
    labelEn: group?.labelEn || groupId,
    modules,
    primaryModule: modules[0],
  }
})

export const homeDashboardModules = homePeople.flatMap((person) => person.modules)
export const homeDashboardModuleIds: string[] = uniqueModuleIds(
  homeDashboardModules.map((module) => module.id),
)
const homePersonGroupIdSet = new Set<TosModuleGroup>(homePersonGroupIds)

export const homeDashboardHistoryModules: ProcessHistoryModuleDefinition[] = processHistoryPeople
  .flatMap((person) => person.modules)
  .filter((module) => homePersonGroupIdSet.has(module.group))

export const homeDashboardHistoryModuleIds: string[] = uniqueModuleIds(
  homeDashboardHistoryModules.flatMap((module) => module.historyModuleIds),
)

export function findHomeModuleByActivityId(activityId?: string): TosModuleDefinition | undefined {
  if (!activityId) return undefined
  return tosModules.find((module) => module.id === activityId || module.routeName === activityId)
    || findProcessHistoryModuleByModuleId(activityId)
}

export function findHomePersonByModuleId(moduleId?: string): HomePersonGroup | undefined {
  const aliasedGroupId = moduleId ? homeActivityPersonGroupAliases.get(moduleId) : undefined
  if (aliasedGroupId) {
    return homePeople.find((person) => person.id === aliasedGroupId)
  }

  const module = findHomeModuleByActivityId(moduleId)
  if (!module) return undefined
  return homePeople.find((person) => person.id === module.group)
}

export function getHomePersonLabel(person: HomePersonGroup, isEnglish: boolean): string {
  return isEnglish ? person.labelEn : person.label
}

export function getHomeModuleLabel(module: TosModuleDefinition, isEnglish: boolean): string {
  return isEnglish ? module.navLabelEn : module.navLabel
}

export function getHomeModuleAnalyticsId(module: TosModuleDefinition): string {
  return (module as Partial<ProcessHistoryModuleDefinition>).catalogId || module.id
}

const friendlyModuleNameMap = new Map<string, { zh: string; en: string }>([
  ['excel-jessca', { zh: 'Jessca 发票核对', en: 'Jessca Invoice Reconciliation' }],
  ['pdf-draft-packing-compare', { zh: '产地证核对', en: 'Certificate of Origin Check' }],
  ['excel-tms-finance-work-sales', { zh: 'Work Sales 销售采购核对', en: 'Work Sales Reconciliation' }],
  ['excel-tms-finance-internal-reconciliation', { zh: '内销对账', en: 'Internal Reconciliation' }],
  ['jessca-tc-inv-template', { zh: 'TC INV 模板生成', en: 'TC INV Template' }],
  ['jessca-packing-goods-description-check', { zh: 'Packing 品名检测', en: 'Packing Description Check' }],
])

export function resolveFriendlyActivityModuleLabel(
  moduleId?: string,
  rawLabel?: string,
  isEnglish = false,
): string {
  if (!moduleId && !rawLabel) return ''
  const directOverride = moduleId ? friendlyModuleNameMap.get(moduleId) : undefined
  if (directOverride) {
    return isEnglish ? directOverride.en : directOverride.zh
  }
  const rawOverride = rawLabel ? friendlyModuleNameMap.get(rawLabel) : undefined
  if (rawOverride) {
    return isEnglish ? rawOverride.en : rawOverride.zh
  }
  const matchedModule = findHomeModuleByActivityId(moduleId)
    || (rawLabel ? findHomeModuleByActivityId(rawLabel) : undefined)
  if (matchedModule) {
    return isEnglish
      ? (matchedModule.navLabelEn || matchedModule.titleEn)
      : (matchedModule.navLabel || matchedModule.title)
  }
  return rawLabel || moduleId || ''
}

function uniqueModuleIds(moduleIds: string[]): string[] {
  return Array.from(new Set(moduleIds.filter(Boolean)))
}
