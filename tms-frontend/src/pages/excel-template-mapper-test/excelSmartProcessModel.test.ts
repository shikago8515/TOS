import { describe, expect, it } from 'vitest'

import type {
  ExcelSmartCandidate,
  ExcelSmartFile,
} from './excelSmartProcessApi'
import {
  buildInitialSmartFileRoleSelections,
  buildInitialSmartParameters,
  buildSmartDispatchIssues,
  buildSmartRoleAssignments,
  findSmartBusinessModule,
  getExcelSmartArchivePollDelay,
  isTerminalExcelSmartArchiveStatus,
  parsePendingExcelSmartArchiveJobs,
  removePendingExcelSmartArchiveJob,
  shouldClearPendingExcelSmartArchiveJob,
  smartBusinessModules,
  upsertPendingExcelSmartArchiveJob,
  unusedSmartFileRole,
} from './excelSmartProcessModel'

const files: ExcelSmartFile[] = [
  {
    file_id: 'file-1',
    filename: 'T1 OUTBOUND.xlsx',
    size: 1,
    extension: '.xlsx',
    status: 'valid',
    warnings: [],
  },
  {
    file_id: 'file-2',
    filename: 'Copy of TMS.xlsx',
    size: 1,
    extension: '.xlsx',
    status: 'valid',
    warnings: [],
  },
  {
    file_id: 'file-3',
    filename: 'notes.xlsx',
    size: 1,
    extension: '.xlsx',
    status: 'valid',
    warnings: [],
  },
]

const candidate: ExcelSmartCandidate = {
  module_id: 'jane-outbound-compare',
  module_name: 'Jane Outbound Compare',
  confidence: 94,
  confidence_level: 'high',
  status: 'ready',
  reasons: ['识别到 OUTBOUND 表头'],
  roles: [
    {
      role_id: 'outbound_file',
      label: 'T1 OUTBOUND',
      required: true,
      multiple: false,
      min_count: 1,
      max_count: 1,
      assigned_file_ids: ['file-1'],
      missing: false,
    },
    {
      role_id: 'tms_file',
      label: 'Copy of TMS',
      required: true,
      multiple: false,
      min_count: 1,
      max_count: 1,
      assigned_file_ids: ['file-2'],
      missing: false,
    },
  ],
  parameter_schema: [],
}

describe('excelSmartProcessModel', () => {
  it('keeps unassigned valid files unresolved until the user confirms unused', () => {
    const selections = buildInitialSmartFileRoleSelections(files, candidate)

    expect(selections).toEqual({
      'file-1': 'outbound_file',
      'file-2': 'tms_file',
      'file-3': '',
    })
    expect(buildSmartDispatchIssues(files, candidate, selections, {})).toContain(
      '请确认所有有效文件的角色或设为不使用',
    )

    selections['file-3'] = unusedSmartFileRole
    expect(buildSmartDispatchIssues(files, candidate, selections, {})).toEqual([])
  })

  it('groups confirmed file ids by backend role', () => {
    const selections = buildInitialSmartFileRoleSelections(files, candidate)
    selections['file-3'] = unusedSmartFileRole

    expect(buildSmartRoleAssignments(candidate, selections)).toEqual([
      { role_id: 'outbound_file', file_ids: ['file-1'] },
      { role_id: 'tms_file', file_ids: ['file-2'] },
    ])
  })

  it('prefills Jason dates with the existing filename rule and validates completeness', () => {
    const jasonCandidate: ExcelSmartCandidate = {
      ...candidate,
      module_id: 'jason-result-set-excel',
      roles: [
        {
          ...candidate.roles[0],
          role_id: 'result_set_file',
          assigned_file_ids: ['file-1'],
        },
      ],
      parameter_schema: [
        { id: 'date_from', label: '开始日期', type: 'date', required: true, default_value: '', options: [] },
        { id: 'date_to', label: '结束日期', type: 'date', required: true, default_value: '', options: [] },
        {
          id: 'order_type_filter',
          label: 'Order Type',
          type: 'select',
          required: true,
          default_value: 'bulk',
          options: [{ value: 'bulk', label: 'BULK' }],
        },
      ],
    }
    const datedFiles: ExcelSmartFile[] = [{ ...files[0], filename: 'Result Set 2026-06-30.xlsx' }]
    const selections = buildInitialSmartFileRoleSelections(datedFiles, jasonCandidate)
    const parameters = buildInitialSmartParameters(jasonCandidate, datedFiles)

    expect(parameters).toEqual({
      date_from: '2026-07-01',
      date_to: '2026-07-31',
      order_type_filter: 'bulk',
    })
    expect(buildSmartDispatchIssues(datedFiles, jasonCandidate, selections, parameters)).toEqual([])
    parameters.date_to = ''
    expect(buildSmartDispatchIssues(datedFiles, jasonCandidate, selections, parameters)).toContain(
      '请填写参数：结束日期',
    )
  })

  it('maps backend ids to the existing local history ids', () => {
    expect(findSmartBusinessModule('sophia-tina')?.historyModuleId).toBe('excel-sophia-tina')
    expect(findSmartBusinessModule('jason-result-set-excel')?.historyModuleId).toBe('jason-result-set-excel')
    expect(findSmartBusinessModule('jane-outbound-compare')?.historyModuleId).toBe('excel-jane-outbound-compare')
  })

  it('exposes newly registered modules for scoped smart detection', () => {
    expect(smartBusinessModules.map((module) => module.moduleId)).toEqual(
      expect.arrayContaining([
        'jane',
        'jessca',
        'jane-bom-summary',
        'jane-bom-compare',
      ]),
    )
  })

  it('uses a fast initial archive poll interval and stops on terminal states', () => {
    expect(getExcelSmartArchivePollDelay(0)).toBe(2_000)
    expect(getExcelSmartArchivePollDelay(29_999)).toBe(2_000)
    expect(getExcelSmartArchivePollDelay(30_000)).toBe(10_000)
    expect(isTerminalExcelSmartArchiveStatus('retry_wait')).toBe(false)
    expect(isTerminalExcelSmartArchiveStatus('completed')).toBe(true)
    expect(isTerminalExcelSmartArchiveStatus('partial_failed')).toBe(true)
    expect(isTerminalExcelSmartArchiveStatus('failed')).toBe(true)
    expect(shouldClearPendingExcelSmartArchiveJob('completed')).toBe(true)
    expect(shouldClearPendingExcelSmartArchiveJob('failed')).toBe(false)
    expect(shouldClearPendingExcelSmartArchiveJob('partial_failed')).toBe(false)
  })

  it('loads legacy and multi-job archive state without losing valid jobs', () => {
    const validHistoryModuleIds = smartBusinessModules.map((module) => module.historyModuleId)
    const legacy = parsePendingExcelSmartArchiveJobs(
      JSON.stringify({
        requestId: 'a'.repeat(32),
        historyModuleId: 'excel-jane-outbound-compare',
      }),
      validHistoryModuleIds,
      1234,
    )
    expect(legacy).toEqual([{
      requestId: 'a'.repeat(32),
      historyModuleId: 'excel-jane-outbound-compare',
      startedAt: 1234,
    }])

    const jobs = parsePendingExcelSmartArchiveJobs(
      JSON.stringify([
        ...legacy,
        {
          requestId: 'b'.repeat(32),
          historyModuleId: 'jason-result-set-excel',
          startedAt: 2000,
        },
        {
          requestId: '../invalid',
          historyModuleId: 'jason-result-set-excel',
          startedAt: 3000,
        },
      ]),
      validHistoryModuleIds,
      4000,
    )
    expect(jobs.map((job) => job.requestId)).toEqual([
      'b'.repeat(32),
      'a'.repeat(32),
    ])
  })

  it('upserts and removes one archive job while preserving the others', () => {
    const first = {
      requestId: 'a'.repeat(32),
      historyModuleId: 'excel-jane-outbound-compare',
      startedAt: 1000,
    }
    const second = {
      requestId: 'b'.repeat(32),
      historyModuleId: 'jason-result-set-excel',
      startedAt: 2000,
    }

    const withBoth = upsertPendingExcelSmartArchiveJob([first], second)
    expect(withBoth).toEqual([second, first])
    expect(removePendingExcelSmartArchiveJob(withBoth, second.requestId)).toEqual([first])

    const refreshedFirst = { ...first, startedAt: 3000 }
    expect(upsertPendingExcelSmartArchiveJob(withBoth, refreshedFirst)).toEqual([
      refreshedFirst,
      second,
    ])
  })
})
