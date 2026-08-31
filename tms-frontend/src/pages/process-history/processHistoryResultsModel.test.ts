import { describe, expect, it } from 'vitest'

import {
  buildDefaultHistoryRange,
  filterDownloadableProcessRecords,
  filterLocalDownloadableProcessRecords,
  filterLocalPendingProcessRecords,
  formatHistoryFileSize,
  mergeDownloadableProcessRecords,
} from './processHistoryResultsModel'
import type { ProcessHistoryRecord } from '../../shared/process/processHistory'

describe('processHistoryResultsModel', () => {
  it('builds a 30 day default range ending at the provided time', () => {
    const range = buildDefaultHistoryRange(new Date('2026-07-01T12:00:00.000Z'))

    expect(range.createdFrom).toBe('2026-06-01T12:00:00.000Z')
    expect(range.createdTo).toBe('2026-07-01T12:00:00.000Z')
  })

  it('filters local fallback records by person modules, selected module, date and downloadability', () => {
    const records = filterLocalDownloadableProcessRecords(
      [
        buildRecord('excel-jane-bom-compare', '2026-06-30T00:00:00.000Z', true),
        buildRecord('jane', '2026-06-29T00:00:00.000Z', true),
        buildRecord('excel-jane-bom-compare', '2026-05-01T00:00:00.000Z', true),
        buildRecord('eric', '2026-06-30T00:00:00.000Z', true),
        buildRecord('excel-jane-bom-compare', '2026-06-30T00:00:00.000Z', false),
      ],
      {
        personId: 'jane',
        moduleId: 'excel-jane-bom-compare',
        createdFrom: '2026-06-01T00:00:00.000Z',
        createdTo: '2026-07-01T00:00:00.000Z',
      },
    )

    expect(records.map((record) => record.id)).toEqual(['excel-jane-bom-compare-2026-06-30T00:00:00.000Z'])
  })

  it('filters remote records without archived result download paths', () => {
    const records = filterDownloadableProcessRecords([
      buildRecord('downloadable', '2026-06-30T00:00:00.000Z', true),
      buildRecord('local-only', '2026-06-30T00:00:00.000Z', false),
    ])

    expect(records.map((record) => record.id)).toEqual(['downloadable-2026-06-30T00:00:00.000Z'])
  })

  it('merges remote history with local downloadable cache on the first page', () => {
    const remoteDuplicate = buildRecord('jason-result-set-excel', '2026-06-30T00:00:00.000Z', true)
    const localDuplicate = {
      ...remoteDuplicate,
      moduleName: 'local duplicate should not replace remote',
    }
    const merged = mergeDownloadableProcessRecords(
      [
        remoteDuplicate,
        buildRecord('excel-jane', '2026-06-29T00:00:00.000Z', true),
      ],
      [
        buildRecord('jason-result-set-excel', '2026-07-01T00:00:00.000Z', true),
        localDuplicate,
        buildRecord('jason-result-set-excel', '2026-07-02T00:00:00.000Z', false),
      ],
    )

    expect(merged.map((record) => record.id)).toEqual([
      'jason-result-set-excel-2026-07-01T00:00:00.000Z',
      'jason-result-set-excel-2026-06-30T00:00:00.000Z',
      'excel-jane-2026-06-29T00:00:00.000Z',
    ])
    expect(merged[1].moduleName).toBe('jason-result-set-excel')
  })

  it('allows local fallback filters to include selected module aliases', () => {
    const records = filterLocalDownloadableProcessRecords(
      [
        buildRecord('jane', '2026-06-30T00:00:00.000Z', true),
        buildRecord('excel-jane', '2026-06-29T00:00:00.000Z', true),
        buildRecord('excel-jane-bom-compare', '2026-06-30T00:00:00.000Z', true),
      ],
      {
        personId: 'jane',
        moduleIds: ['excel-jane', 'jane'],
        createdFrom: '2026-06-01T00:00:00.000Z',
        createdTo: '2026-07-01T00:00:00.000Z',
      },
    )

    expect(records.map((record) => record.moduleId)).toEqual(['jane', 'excel-jane'])
  })

  it('keeps unarchived local results separate and removes records already persisted by request id', () => {
    const queued = {
      ...buildRecord('jane', '2026-06-30T00:00:00.000Z', false),
      archiveStatus: 'queued' as const,
    }
    const persisted = {
      ...buildRecord('jane', '2026-06-29T00:00:00.000Z', false),
      archiveStatus: 'retry_wait' as const,
    }
    const records = filterLocalPendingProcessRecords(
      [queued, persisted, buildRecord('jane', 'invalid-date', false)],
      {
        personId: 'jane',
        createdFrom: '2026-06-01T00:00:00.000Z',
        createdTo: '2026-07-01T00:00:00.000Z',
      },
      new Set([persisted.id]),
    )

    expect(records.map((record) => record.id)).toEqual([queued.id])
  })

  it('formats file sizes for table rows', () => {
    expect(formatHistoryFileSize(512)).toBe('512 B')
    expect(formatHistoryFileSize(1536)).toBe('1.5 KB')
    expect(formatHistoryFileSize(1048576)).toBe('1.0 MB')
  })
})

function buildRecord(
  moduleId: string,
  createdAt: string,
  downloadable: boolean,
): ProcessHistoryRecord {
  return {
    id: `${moduleId}-${createdAt}`,
    moduleId,
    moduleName: moduleId,
    status: 'success',
    durationMs: 100,
    message: 'completed',
    inputFiles: ['source.xlsx'],
    outputFile: 'result.xlsx',
    resultFile: downloadable
      ? {
          id: 42,
          filename: 'result.xlsx',
          fileSize: 1536,
          downloadPath: '/api/process-history/files/42/download',
        }
      : undefined,
    resultDownloadPath: downloadable ? '/api/process-history/files/42/download' : undefined,
    summary: [],
    createdAt,
  }
}
