import { describe, expect, it, vi } from 'vitest'

import {
  createStaleFrontendRecovery,
  type StaleFrontendRecoveryRuntime,
} from './staleFrontendRecovery'

const staleChunkError = new TypeError(
  'Failed to fetch dynamically imported module: https://tos.example.test/assets/OldPage.js',
)

function createRuntimeHarness() {
  let attemptedAt: string | null = null
  let now = 1_000
  const reload = vi.fn()
  const notify = vi.fn()
  const runtime: StaleFrontendRecoveryRuntime = {
    now: () => now,
    readAttempt: () => attemptedAt,
    writeAttempt: (value) => {
      attemptedAt = value
    },
    reload,
    notify,
  }

  return {
    runtime,
    reload,
    notify,
    getAttempt: () => attemptedAt,
    advanceTime: (milliseconds: number) => {
      now += milliseconds
    },
  }
}

describe('stale frontend recovery', () => {
  it('reloads once after a stale router chunk failure', () => {
    const harness = createRuntimeHarness()
    const recovery = createStaleFrontendRecovery(harness.runtime)

    expect(recovery.handle(staleChunkError, 'router')).toBe('reloading')
    expect(harness.reload).toHaveBeenCalledTimes(1)
    expect(JSON.parse(harness.getAttempt() || '{}')).toEqual({ attemptedAt: 1_000 })
    expect(harness.notify).not.toHaveBeenCalled()
  })

  it('ignores unrelated router errors', () => {
    const harness = createRuntimeHarness()
    const recovery = createStaleFrontendRecovery(harness.runtime)

    expect(recovery.handle(new Error('Request failed with status 403'), 'router')).toBe('ignored')
    expect(harness.reload).not.toHaveBeenCalled()
    expect(harness.notify).not.toHaveBeenCalled()
  })

  it('handles a Vite preload error without depending on browser-specific wording', () => {
    const harness = createRuntimeHarness()
    const recovery = createStaleFrontendRecovery(harness.runtime)
    const event = {
      payload: new Error('A browser-specific module load failure'),
      preventDefault: vi.fn(),
    }

    expect(recovery.handleVitePreloadError(event)).toBe('reloading')
    expect(event.preventDefault).toHaveBeenCalledTimes(1)
    expect(harness.reload).toHaveBeenCalledTimes(1)
  })

  it('deduplicates Vite and router callbacks from the same failed import', () => {
    const harness = createRuntimeHarness()
    const recovery = createStaleFrontendRecovery(harness.runtime)
    const event = {
      payload: staleChunkError,
      preventDefault: vi.fn(),
    }

    expect(recovery.handleVitePreloadError(event)).toBe('reloading')
    expect(recovery.handle(staleChunkError, 'router')).toBe('duplicate')
    expect(harness.reload).toHaveBeenCalledTimes(1)
    expect(harness.notify).not.toHaveBeenCalled()
  })

  it('shows one actionable alert instead of reloading again in the next document', () => {
    const harness = createRuntimeHarness()
    const firstDocument = createStaleFrontendRecovery(harness.runtime)

    expect(firstDocument.handle(staleChunkError, 'router')).toBe('reloading')

    const secondDocument = createStaleFrontendRecovery(harness.runtime)
    const event = {
      payload: staleChunkError,
      preventDefault: vi.fn(),
    }
    expect(secondDocument.handleVitePreloadError(event)).toBe('notified')
    expect(secondDocument.handle(staleChunkError, 'router')).toBe('duplicate')
    expect(event.preventDefault).not.toHaveBeenCalled()
    expect(harness.reload).toHaveBeenCalledTimes(1)
    expect(harness.notify).toHaveBeenCalledTimes(1)
  })

  it('allows a later deployment failure to recover after the attempt expires', () => {
    const harness = createRuntimeHarness()
    const firstDocument = createStaleFrontendRecovery(harness.runtime)
    expect(firstDocument.handle(staleChunkError, 'router')).toBe('reloading')

    harness.advanceTime(120_001)
    const laterDocument = createStaleFrontendRecovery(harness.runtime)
    expect(laterDocument.handle(staleChunkError, 'router')).toBe('reloading')
    expect(harness.reload).toHaveBeenCalledTimes(2)
  })

  it('does not risk a reload loop when session storage cannot be read', () => {
    const harness = createRuntimeHarness()
    const recovery = createStaleFrontendRecovery({
      ...harness.runtime,
      readAttempt: () => {
        throw new DOMException('Storage is disabled', 'SecurityError')
      },
    })

    expect(recovery.handle(staleChunkError, 'router')).toBe('notified')
    expect(harness.reload).not.toHaveBeenCalled()
    expect(harness.notify).toHaveBeenCalledTimes(1)
  })

  it('does not reload when the recovery marker cannot be persisted', () => {
    const harness = createRuntimeHarness()
    const recovery = createStaleFrontendRecovery({
      ...harness.runtime,
      writeAttempt: () => {
        throw new DOMException('Storage quota exceeded', 'QuotaExceededError')
      },
    })

    expect(recovery.handle(staleChunkError, 'router')).toBe('notified')
    expect(harness.reload).not.toHaveBeenCalled()
    expect(harness.notify).toHaveBeenCalledTimes(1)
  })
})
