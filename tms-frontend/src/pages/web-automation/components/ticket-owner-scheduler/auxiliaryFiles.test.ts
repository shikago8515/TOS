import { describe, expect, it } from 'vitest'
import {
  emptyScheduleAuxiliaryFiles,
  normalizeScheduleAuxiliaryFiles,
  scheduleAuxiliaryFileCount,
} from './auxiliaryFiles'

describe('ticket owner schedule auxiliary files', () => {
  it('normalizes missing and unsafe response values to optional empty lists', () => {
    expect(normalizeScheduleAuxiliaryFiles(undefined)).toEqual(emptyScheduleAuxiliaryFiles())
    expect(normalizeScheduleAuxiliaryFiles({ release: 'not-a-list' })).toEqual(emptyScheduleAuxiliaryFiles())
  })

  it('keeps only public file metadata and counts both workbook types', () => {
    const files = normalizeScheduleAuxiliaryFiles({
      release: [{
        fileName: 'release.xlsx',
        fileSize: '120',
        sha256: 'release-sha',
        uploadedAt: '2026-08-10T10:00:00+08:00',
        objectKey: 'must-not-enter-ui-type',
      }],
      factoryPrice: [{
        fileName: 'factory-price.xlsx',
        fileSize: 240,
        sha256: 'factory-sha',
        uploadedAt: '2026-08-10T10:01:00+08:00',
      }],
    })

    expect(scheduleAuxiliaryFileCount(files)).toBe(2)
    expect(files.release[0]).toEqual({
      fileName: 'release.xlsx',
      fileSize: 120,
      sha256: 'release-sha',
      uploadedAt: '2026-08-10T10:00:00+08:00',
    })
    expect(files.release[0]).not.toHaveProperty('objectKey')
  })
})
