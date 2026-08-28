import { describe, expect, it } from 'vitest'

import {
  findHomeModuleByActivityId,
  findHomePersonByModuleId,
  getHomeModuleAnalyticsId,
  homeDashboardHistoryModules,
  homeDashboardHistoryModuleIds,
  homeDashboardModuleIds,
  homePeople,
} from './homeModel'

describe('homeModel', () => {
  it('keeps people groups aligned with the left navigation owner model', () => {
    const labels = homePeople.map((entry) => entry.label)

    expect(labels).toEqual(['Jessica', 'Sophia', 'Jane', 'Eric', 'Jason', 'Lucia'])
  })

  it('resolves Jason PDF reorder to the Jason owner and canonical route', () => {
    const module = findHomeModuleByActivityId('jason-pdf-reorder')
    const person = findHomePersonByModuleId('jason-pdf-reorder')
    const resultSetModule = findHomeModuleByActivityId('jason-result-set-excel')
    const resultSetPerson = findHomePersonByModuleId('jason-result-set-excel')

    expect(module?.path).toBe('/jason/pdf-reorder')
    expect(module?.routeName).toBe('jason-pdf-reorder')
    expect(person?.label).toBe('Jason')
    expect(resultSetModule?.path).toBe('/jason/result-set-excel')
    expect(resultSetModule?.routeName).toBe('jason-result-set-excel')
    expect(resultSetPerson?.label).toBe('Jason')
  })

  it('uses the Eric Infornexus canonical owner instead of legacy Jessica routes', () => {
    const module = findHomeModuleByActivityId('eric-infornexus')
    const person = findHomePersonByModuleId('eric-infornexus')
    const legacyModule = findHomeModuleByActivityId('jessica-infornexus')

    expect(module?.path).toBe('/eric-infornexus')
    expect(module?.routeName).toBe('eric-infornexus')
    expect(person?.label).toBe('Eric')
    expect(legacyModule).toBeUndefined()
  })

  it('maps automation-only scenario ids to the person who owns their left-navigation entry', () => {
    expect(findHomePersonByModuleId('ticket-owner-statistics')?.label).toBe('Jane')
    expect(findHomePersonByModuleId('microsoft-login-n8n')?.label).toBe('Jane')
    expect(findHomePersonByModuleId('shipping-automation-2')?.label).toBe('Jane')
    expect(findHomePersonByModuleId('infornexus-auto-add')?.label).toBe('Eric')
  })

  it('resolves process history module ids to the owning home person and catalog route', () => {
    const cases = [
      ['pdf-draft-packing-compare', '/draft-packing-compare', 'Jessica'],
      ['jessca-tc-inv-template', '/jessca/tc-inv-template', 'Jessica'],
      ['jessca-packing-goods-description-check', '/jessca/packing-goods-description-check', 'Jessica'],
      ['shipping-pdf-reconciliation', '/web-automation/scenarios/shipping-automation', 'Jessica'],
      ['excel-jane-finished-goods-merge', '/jane/finished-goods-merge', 'Jane'],
      ['excel-jane-bom-compare', '/jane-bom-compare', 'Jane'],
      ['excel-sophia-tina', '/sophia-tina', 'Sophia'],
      ['excel-tms-finance-work-sales', '/tms-finance-work-sales', 'Lucia'],
      ['jason-result-set-excel', '/jason/result-set-excel', 'Jason'],
    ] as const

    for (const [historyModuleId, path, personLabel] of cases) {
      expect(findHomeModuleByActivityId(historyModuleId)?.path).toBe(path)
      expect(findHomePersonByModuleId(historyModuleId)?.label).toBe(personLabel)
    }
  })

  it('uses canonical history module ids when building the dashboard module list', () => {
    const historyModuleIds = homeDashboardHistoryModules.map((module) => module.id)

    expect(historyModuleIds).toContain('pdf-draft-packing-compare')
    expect(historyModuleIds).toContain('jessca-tc-inv-template')
    expect(historyModuleIds).toContain('jessca-packing-goods-description-check')
    expect(historyModuleIds).toContain('shipping-pdf-reconciliation')
    expect(historyModuleIds).toContain('excel-jane-finished-goods-merge')
    expect(historyModuleIds).toContain('excel-jane-bom-compare')
    expect(historyModuleIds).toContain('excel-sophia-tina')
    expect(historyModuleIds).toContain('excel-tms-finance-work-sales')
    expect(historyModuleIds).toContain('jason-result-set-excel')
    expect(historyModuleIds).not.toContain('jason-pdf-reorder')
    expect(historyModuleIds).not.toContain('draft-packing-compare')
    expect(historyModuleIds).not.toContain('jane-bom-compare')
    expect(historyModuleIds).not.toContain('sophia-tina')
    expect(historyModuleIds).not.toContain('tms-finance-work-sales')
  })

  it('queries process-history usage with canonical ids and legacy archive ids', () => {
    expect(homeDashboardHistoryModuleIds).toEqual(expect.arrayContaining([
      'excel-jessca',
      'jessca',
      'pdf-draft-packing-compare',
      'draft-packing-compare',
      'excel-jane',
      'jane',
      'excel-jane-finished-goods-merge',
      'jane-finished-goods-merge',
      'excel-jane-bom-summary',
      'jane-bom-summary',
      'excel-sophia-tina',
      'sophia-tina',
      'jason-result-set-excel',
      'excel-tms-finance-work-sales',
      'tms-finance-work-sales',
      'jessca-tc-inv-template',
      'jessca-packing-goods-description-check',
      'shipping-pdf-reconciliation',
    ]))
  })

  it('exposes a unique configured-module id list for dashboard coverage', () => {
    expect(homeDashboardModuleIds.length).toBeGreaterThan(0)
    expect(new Set(homeDashboardModuleIds).size).toBe(homeDashboardModuleIds.length)
  })

  it('normalizes process-history ids to catalog ids for coverage analytics', () => {
    const module = findHomeModuleByActivityId('pdf-draft-packing-compare')

    expect(module && getHomeModuleAnalyticsId(module)).toBe('draft-packing-compare')
  })
})
