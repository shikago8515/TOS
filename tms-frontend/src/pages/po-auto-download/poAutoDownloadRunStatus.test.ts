import { describe, expect, it } from 'vitest'
import { resolvePoAutoDownloadRunStatus } from './poAutoDownloadRunStatus'

describe('resolvePoAutoDownloadRunStatus', () => {
  it('marks a fully downloaded batch as successful', () => {
    expect(resolvePoAutoDownloadRunStatus({ executorOk: true, downloaded: 53, failed: 0 })).toBe('success')
  })

  it('marks a mixed 50-of-53 batch as partially successful', () => {
    expect(resolvePoAutoDownloadRunStatus({ executorOk: false, downloaded: 50, failed: 3 })).toBe('partial')
  })

  it('marks a batch with no downloaded Invoice as failed', () => {
    expect(resolvePoAutoDownloadRunStatus({ executorOk: false, downloaded: 0, failed: 53 })).toBe('failed')
  })

  it('keeps an all-skipped batch successful when the executor completed normally', () => {
    expect(resolvePoAutoDownloadRunStatus({ executorOk: true, downloaded: 0, failed: 0 })).toBe('success')
  })
})
