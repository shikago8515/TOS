import { describe, expect, it, vi } from 'vitest'

import { fetchCompleteRunTimeline, mergeRunTimeline } from './runTimelineLoader'
import type { RunObserverListResponse, RunObserverRun } from './runMonitorTypes'

function run(id: number): RunObserverRun {
  return {
    sourceSystem: 'helper', environment: 'prod', runId: `run-${id}`, canonicalRunKey: '',
  } as RunObserverRun
}

describe('fetchCompleteRunTimeline', () => {
  it('loads the full selected day instead of stopping at the first 100 runs', async () => {
    const fetchPage = vi.fn(async ({ page = 1, pageSize = 100 }): Promise<RunObserverListResponse> => {
      const start = (page - 1) * pageSize
      const items = Array.from({ length: Math.min(pageSize, 250 - start) }, (_, index) => run(start + index))
      return { ok: true, items, total: 250, page, pageSize }
    })

    const result = await fetchCompleteRunTimeline(fetchPage, { dateFrom: 'a', dateTo: 'b' })

    expect(result).toHaveLength(250)
    expect(fetchPage).toHaveBeenCalledTimes(3)
  })

  it('deduplicates the same run identity returned on moving page boundaries', async () => {
    const fetchPage = vi.fn(async ({ page = 1, pageSize = 100 }): Promise<RunObserverListResponse> => ({
      ok: true,
      items: page === 1 ? [run(1), run(2)] : [run(2), run(3)],
      total: 101,
      page,
      pageSize,
    }))

    await expect(fetchCompleteRunTimeline(fetchPage, {})).resolves.toHaveLength(3)
  })

  it('merges a live snapshot into the full-day baseline', () => {
    const updated = { ...run(2), status: 'failed' as const }
    const merged = mergeRunTimeline([run(1), run(2)], [updated, run(3)])
    expect(merged).toHaveLength(3)
    expect(merged.find((item) => item.runId === 'run-2')?.status).toBe('failed')
  })

  it('does not collapse the same external run id from two canonical scopes', () => {
    const first = { ...run(1), runId: 'shared', canonicalRunKey: 'a'.repeat(64) }
    const second = { ...run(1), runId: 'shared', canonicalRunKey: 'b'.repeat(64) }
    expect(mergeRunTimeline([first], [second])).toHaveLength(2)
  })
})
