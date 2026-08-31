import { afterEach, describe, expect, it, vi } from 'vitest'

import { installWebEvidenceRelay } from './webEvidenceRelay'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('installWebEvidenceRelay', () => {
  it('does not let a pure Web session impersonate a trusted local helper', async () => {
    const fetchMock = vi.fn()
    const timeoutMock = vi.fn()
    const isActive = vi.fn(() => true)
    vi.stubGlobal('window', {
      electronAPI: undefined,
      setTimeout: timeoutMock,
      clearTimeout: vi.fn(),
    })
    vi.stubGlobal('fetch', fetchMock)

    const uninstall = installWebEvidenceRelay(isActive)
    await Promise.resolve()
    uninstall()

    expect(isActive).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(timeoutMock).not.toHaveBeenCalled()
  })
})
