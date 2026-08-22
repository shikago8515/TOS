import { describe, expect, it } from 'vitest'

import {
  formatRetentionRunSummary,
  formatRetentionTimestamp,
  isRetentionRunActive,
} from './retentionPresentation'

describe('download center retention presentation', () => {
  it('treats timezone-less backend timestamps as UTC and displays Beijing time', () => {
    expect(formatRetentionTimestamp('2026-08-13T03:59:24')).toBe('2026-08-13 11:59:24')
    expect(formatRetentionTimestamp('2026-08-13T03:59:24Z')).toBe('2026-08-13 11:59:24')
  })

  it('uses Chinese run and trigger labels instead of raw database values', () => {
    expect(formatRetentionRunSummary({
      status: 'success',
      trigger_type: 'schedule',
      finished_at: '2026-08-13T03:59:24',
    })).toBe('自动执行 · 执行成功 · 2026-08-13 11:59:24')
  })

  it('only treats an unfinished running record as active', () => {
    expect(isRetentionRunActive({ status: 'running' })).toBe(true)
    expect(isRetentionRunActive({ status: 'failed' })).toBe(false)
    expect(isRetentionRunActive(null)).toBe(false)
  })
})
