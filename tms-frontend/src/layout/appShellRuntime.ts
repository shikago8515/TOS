export function hasDesktopDiagnosticsSupport(): boolean {
  return typeof window !== 'undefined' && Boolean(window.electronAPI?.exportDiagnosticsPackage)
}

export const SIDEBAR_DEFAULT_WIDTH = 256
export const SIDEBAR_MIN_WIDTH = 220
export const SIDEBAR_MAX_WIDTH = 360

export function clampSidebarWidth(value: number): number {
  return Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, Math.round(value)))
}

export interface SidebarResizeState {
  isMobile: boolean
  isHidden: boolean
  hiddenBeforeMobile: boolean
}

export function resolveSidebarResizeState(
  current: SidebarResizeState,
  nextIsMobile: boolean,
): SidebarResizeState {
  if (current.isMobile === nextIsMobile) {
    return current
  }
  if (nextIsMobile) {
    return {
      isMobile: true,
      isHidden: true,
      hiddenBeforeMobile: current.isHidden,
    }
  }
  return {
    isMobile: false,
    isHidden: current.hiddenBeforeMobile,
    hiddenBeforeMobile: current.hiddenBeforeMobile,
  }
}
