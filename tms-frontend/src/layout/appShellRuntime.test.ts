import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ElectronApi } from '../types/electronApi'
import {
  clampSidebarWidth,
  hasDesktopDiagnosticsSupport,
  resolveSidebarResizeState,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
} from './appShellRuntime'

function stubWindow(electronAPI?: Partial<ElectronApi>): void {
  vi.stubGlobal('window', { electronAPI })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('appShellRuntime', () => {
  it('keeps the resizable desktop sidebar inside its supported width range', () => {
    expect(SIDEBAR_DEFAULT_WIDTH).toBe(256)
    expect(clampSidebarWidth(SIDEBAR_MIN_WIDTH - 80)).toBe(SIDEBAR_MIN_WIDTH)
    expect(clampSidebarWidth(SIDEBAR_MAX_WIDTH + 80)).toBe(SIDEBAR_MAX_WIDTH)
    expect(clampSidebarWidth(287.6)).toBe(288)
  })

  it('hides diagnostics export in browser/server mode', () => {
    stubWindow()

    expect(hasDesktopDiagnosticsSupport()).toBe(false)
  })

  it('shows diagnostics export when the Electron diagnostics bridge exists', () => {
    stubWindow({
      exportDiagnosticsPackage: vi.fn(),
    })

    expect(hasDesktopDiagnosticsSupport()).toBe(true)
  })

  it('restores the prior desktop sidebar state after leaving the mobile drawer layout', () => {
    const mobile = resolveSidebarResizeState({
      isMobile: false,
      isHidden: false,
      hiddenBeforeMobile: false,
    }, true)

    expect(mobile).toEqual({ isMobile: true, isHidden: true, hiddenBeforeMobile: false })
    expect(resolveSidebarResizeState(mobile, false)).toEqual({
      isMobile: false,
      isHidden: false,
      hiddenBeforeMobile: false,
    })
  })

  it('preserves an intentionally hidden desktop sidebar across a mobile resize', () => {
    const mobile = resolveSidebarResizeState({
      isMobile: false,
      isHidden: true,
      hiddenBeforeMobile: false,
    }, true)

    expect(resolveSidebarResizeState(mobile, false).isHidden).toBe(true)
  })
})
