import { describe, expect, it } from 'vitest'

import {
  OC_REVISION_POLL_INTERVAL_MS,
  markOcRevision,
  shouldReloadOcData,
} from './ocRevision'

describe('OC revision decisions', () => {
  const initialResponse = {
    revision: 10,
    updated_at: '2026-08-10T10:00:00',
  }

  it('marks the loaded server revision and uses a ten-second polling interval', () => {
    expect(markOcRevision(initialResponse)).toEqual({
      revision: 10,
      updatedAt: '2026-08-10T10:00:00',
    })
    expect(OC_REVISION_POLL_INTERVAL_MS).toBe(10_000)
  })

  it('reloads changed server data when the local buffer is clean', () => {
    const marked = markOcRevision(initialResponse)

    expect(
      shouldReloadOcData(marked, { revision: 11, updated_at: '2026-08-10T10:01:00' }, false),
    ).toBe(true)
  })

  it('protects a dirty local buffer from an automatic reload', () => {
    const marked = markOcRevision(initialResponse)

    expect(
      shouldReloadOcData(marked, { revision: 11, updated_at: '2026-08-10T10:01:00' }, true),
    ).toBe(false)
  })

  it('does not reload an unchanged or not-yet-marked revision', () => {
    const marked = markOcRevision(initialResponse)

    expect(shouldReloadOcData(marked, initialResponse, false)).toBe(false)
    expect(
      shouldReloadOcData(null, { revision: 11, updated_at: '2026-08-10T10:01:00' }, false),
    ).toBe(false)
  })
})
