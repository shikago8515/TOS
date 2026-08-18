import type { HomePersonGroupId } from './homeModel'

export interface HomeValueBaselineProject {
  id: string
  label: string
  labelEn: string
  personId?: HomePersonGroupId
  moduleId?: string
  path: string
  monthlyManualHours: number
  monthlyAutomatedHours: number
}

export interface HomeValueBaselineSummary {
  available: boolean
  projects: HomeValueBaselineProject[]
  configuredProjects: number
  totalProjects: number
  monthlyManualHours: number
  monthlyAutomatedHours: number
  monthlySavedHours: number
  annualSavedHours: number
  reductionRate: number | null
  coverageRate: number | null
}

export const homeValueBaselineAsOf = '2026-06'

/**
 * 第一期价值基线，来源于 Master-Plan 第一期汇总表。
 * 金额价值必须等待人员费率配置；当前只保存可审计的月度人工与自动化工时。
 */
export const homeValueBaselineProjects: readonly HomeValueBaselineProject[] = [
  baseline('TMS-20260611-024', '多数量表尺码汇总', 'Multi-size table consolidation', 'jane', 'jane-finished-goods-merge', '/jane/finished-goods-merge', 4, 0.5),
  baseline('TMS-20260611-021', 'Result Set 筛选与目标表生成', 'Result Set filtering and workbook generation', 'jason', 'jason-result-set-excel', '/jason/result-set-excel', 9.6, 0.4),
  baseline('TMS-20260611-018', 'IPLEX 导出格式标准化', 'IPLEX export formatting', 'finance-excel', undefined, '/process-history/lucia', 12, 0.6),
  baseline('TMS-20260611-017', 'Sample / Bulk 内销对账追加', 'Sample / Bulk reconciliation append', 'finance-excel', 'tms-finance-internal-reconciliation', '/tms-finance-internal-reconciliation', 16, 0.8),
  baseline('TMS-20260611-014', 'Working Number 分表拆分', 'Working Number workbook split', 'eric', 'eric', '/eric', 4.8, 0.4),
  baseline('TMS-20260611-013', 'IPLEX 与 Shas Vas Price 核对', 'IPLEX and Shas Vas Price comparison', 'eric', 'iplex-dual-table-compare', '/iplex/dual-table-compare', 6, 0.4),
  baseline('TMS-20260611-012', 'Size Breakdown 与 Check 表核对', 'Size Breakdown and Check comparison', 'eric', 'eric', '/eric', 9.6, 0.5),
  baseline('TMS-20260611-010', 'Jane 成品表生成', 'Jane finished goods workbook', 'jane', 'jane', '/jane', 8, 0.5),
  baseline('TMS-20260611-009', '产地证与 Packing List 核对', 'Certificate and Packing List comparison', 'jessica', 'draft-packing-compare', '/draft-packing-compare', 24, 1.2),
  baseline('TMS-20260611-008', 'Invoice 价格与参考表核对', 'Invoice price comparison', 'jessica', 'jessca', '/jessca', 8, 0.25),
  baseline('TMS-20260611-001', 'TMS 多源报表合并', 'TMS multi-source report merge', 'sophia', 'sophia-tina', '/sophia-tina', 8, 0.15),
  baseline('TMS-20260611-025', 'IPLEX PO 下载与发票排序', 'IPLEX PO download and invoice reorder', 'jason', 'jason-pdf-reorder', '/jason/pdf-reorder', 16, 0.8),
  baseline('TMS-20260611-023', 'Packing List 自动下载', 'Packing List download', 'jessica', 'packing-list-auto-download', '/web-automation/scenarios/packing-list-auto-download', 19.2, 1),
  baseline('TMS-20260611-020', 'Invoice 自动下载', 'Invoice download', 'jessica', 'po-auto-download', '/web-automation/scenarios/po-auto-download', 2, 0.4),
  baseline('TMS-20260611-016', 'Released Bulk 交期修改', 'Released Bulk date update', 'jane', 'jane-infornexus', '/jane-infornexus', 9.6, 0.6),
  baseline('TMS-20260611-015', 'PDF 处理', 'PDF processing', 'jason', 'jason-pdf-reorder', '/jason/pdf-reorder', 16, 0.8),
  baseline('TMS-20260611-011', 'Infor Nexus 自动搜索并添加', 'Infor Nexus automatic search and add', 'eric', 'eric-infornexus', '/eric-infornexus', 12, 0.6),
  baseline('TMS-20260611-007', 'TC INV 自动化', 'TC INV automation', 'jessica', 'tc-inv-automation', '/web-automation/scenarios/tc-inv-automation', 2.4, 0.8),
  baseline('TMS-20260611-005', 'Ticket 归属统计', 'Ticket ownership statistics', 'jane', 'ticket-owner-statistics', '/web-automation/scenarios/ticket-owner-statistics', 105, 0.5),
  baseline('TMS-20260611-002', 'Scan 板块自动化', 'Scan workflow automation', 'jessica', 'shipping-automation', '/web-automation/scenarios/shipping-automation', 2.4, 1.2),
]

export function summarizeHomeValueBaseline(filters: {
  personId?: string
  moduleId?: string
} = {}): HomeValueBaselineSummary {
  const personId = filters.personId && filters.personId !== 'all' ? filters.personId : ''
  const moduleId = filters.moduleId && filters.moduleId !== 'all' ? filters.moduleId : ''
  const projects = homeValueBaselineProjects.filter((project) => (
    (!personId || project.personId === personId)
    && (!moduleId || project.moduleId === moduleId)
  ))
  const configured = projects.filter((project) => project.monthlyManualHours > project.monthlyAutomatedHours)
  const monthlyManualHours = sum(projects.map((project) => project.monthlyManualHours))
  const monthlyAutomatedHours = sum(projects.map((project) => project.monthlyAutomatedHours))
  const monthlySavedHours = monthlyManualHours - monthlyAutomatedHours

  return {
    available: configured.length > 0 && monthlySavedHours > 0,
    projects,
    configuredProjects: configured.length,
    totalProjects: projects.length,
    monthlyManualHours,
    monthlyAutomatedHours,
    monthlySavedHours,
    annualSavedHours: monthlySavedHours * 12,
    reductionRate: monthlyManualHours > 0 ? monthlySavedHours / monthlyManualHours : null,
    coverageRate: projects.length > 0 ? configured.length / projects.length : null,
  }
}

function baseline(
  id: string,
  label: string,
  labelEn: string,
  personId: HomePersonGroupId | undefined,
  moduleId: string | undefined,
  path: string,
  monthlyManualHours: number,
  monthlyAutomatedHours: number,
): HomeValueBaselineProject {
  return { id, label, labelEn, personId, moduleId, path, monthlyManualHours, monthlyAutomatedHours }
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0)
}
