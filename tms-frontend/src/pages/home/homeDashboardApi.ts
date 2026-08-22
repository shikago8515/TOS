import { requestControlPlaneJson } from '../../shared/api/controlPlaneClient'
import type { HomeDateRangeDays } from './homeAnalytics'

export interface HomeDashboardSummaryResponse {
  total: number
  success: number
  failed: number
  running: number
  pending: number
  successRate: number | null
  activePeople: number
  activeModules: number
}

export interface HomeDashboardTrendResponse {
  key: string
  bucketStart: string
  total: number
  success: number
  failed: number
  attention: number
}

export interface HomeDashboardModuleResponse {
  moduleId: string
  moduleName: string
  moduleNameEn: string
  personId: string
  personName: string
  personNameEn: string
  path: string
  total: number
  success: number
  failed: number
  running: number
  pending: number
  successRate: number | null
  averageDurationMs: number | null
  lastCreatedAt: string
  health: 'healthy' | 'attention' | 'pending' | 'idle'
}

export interface HomeDashboardPersonResponse {
  id: string
  name: string
  nameEn: string
  initial: string
  path: string
  availableModules: number
  total: number
  success: number
  failed: number
  running: number
  pending: number
  successRate: number | null
  activeDays: number
  averageDurationMs: number | null
}

export interface HomeDashboardModuleOptionResponse {
  id: string
  name: string
  nameEn: string
  personId: string
  path: string
}

export interface HomeDashboardCoverageResponse {
  configured: number
  active: number
  healthy: number
  attention: number
  inactive: number
}

export interface HomeDashboardRecommendationResponse {
  key: string
  kind: 'empty' | 'failure' | 'healthy' | 'pending' | 'coverage' | 'baseline'
  count?: number | null
  moduleName?: string | null
  moduleNameEn?: string | null
  path?: string | null
}

export interface HomeDashboardExportActivityResponse {
  id: string
  moduleId: string
  moduleName: string
  moduleNameEn: string
  personId: string
  personName: string
  personNameEn: string
  path: string
  source: 'automation' | 'local'
  status: 'success' | 'failed' | 'running' | 'pending'
  createdAt: string
  durationMs: number | null
}

export interface HomeDashboardResponse {
  generatedAt: string
  rangeStart: string
  rangeEnd: string
  summary: HomeDashboardSummaryResponse
  trendBuckets: HomeDashboardTrendResponse[]
  modules: HomeDashboardModuleResponse[]
  people: HomeDashboardPersonResponse[]
  moduleOptions: HomeDashboardModuleOptionResponse[]
  coverage: HomeDashboardCoverageResponse
  recommendations: HomeDashboardRecommendationResponse[]
  exportActivities: HomeDashboardExportActivityResponse[]
  exportTruncated: boolean
}

export interface HomeDashboardQuery {
  rangeDays: HomeDateRangeDays
  personId?: string
  moduleId?: string
}

/** 首页只调用 Java 控制面；Python 下载中心和处理历史接口不参与该页面。 */
export async function fetchHomeDashboard(query: HomeDashboardQuery): Promise<HomeDashboardResponse> {
  const parameters = new URLSearchParams({ rangeDays: String(query.rangeDays) })
  if (query.personId) parameters.set('personId', query.personId)
  if (query.moduleId) parameters.set('moduleId', query.moduleId)
  return requestControlPlaneJson<HomeDashboardResponse>({
    path: `/api/v1/insights/home?${parameters.toString()}`,
  })
}
