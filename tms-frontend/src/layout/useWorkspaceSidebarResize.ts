import { onBeforeUnmount, ref } from 'vue'

import {
  clampSidebarWidth,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
} from './appShellRuntime'

const SIDEBAR_WIDTH_STORAGE_KEY = 'tos.app-shell.sidebar-width'

function readStoredSidebarWidth(): number {
  if (typeof window === 'undefined') return SIDEBAR_DEFAULT_WIDTH
  try {
    const storedValue = Number(window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY))
    return Number.isFinite(storedValue)
      ? clampSidebarWidth(storedValue)
      : SIDEBAR_DEFAULT_WIDTH
  } catch {
    return SIDEBAR_DEFAULT_WIDTH
  }
}

export function useWorkspaceSidebarResize() {
  const sidebarWidth = ref(readStoredSidebarWidth())
  const isSidebarResizing = ref(false)

  function persistSidebarWidth(): void {
    if (typeof window === 'undefined') return
    try {
      window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(sidebarWidth.value))
    } catch {
      // A private browser session may reject storage; resizing still works for the current page.
    }
  }

  function handleSidebarResizeMove(event: PointerEvent): void {
    if (!isSidebarResizing.value) return
    sidebarWidth.value = clampSidebarWidth(event.clientX)
  }

  function removeResizeListeners(): void {
    if (typeof window === 'undefined') return
    window.removeEventListener('pointermove', handleSidebarResizeMove)
    window.removeEventListener('pointerup', stopSidebarResize)
    window.removeEventListener('pointercancel', stopSidebarResize)
    window.removeEventListener('blur', stopSidebarResize)
  }

  function stopSidebarResize(): void {
    if (!isSidebarResizing.value || typeof window === 'undefined') return
    isSidebarResizing.value = false
    removeResizeListeners()
    persistSidebarWidth()
    window.dispatchEvent(new Event('resize'))
  }

  function startSidebarResize(event: PointerEvent): void {
    if (event.button !== 0 || typeof window === 'undefined') return
    event.preventDefault()
    isSidebarResizing.value = true
    window.addEventListener('pointermove', handleSidebarResizeMove)
    window.addEventListener('pointerup', stopSidebarResize)
    window.addEventListener('pointercancel', stopSidebarResize)
    window.addEventListener('blur', stopSidebarResize)
  }

  function handleSidebarResizeKeydown(event: KeyboardEvent): void {
    let nextWidth = sidebarWidth.value
    if (event.key === 'ArrowLeft') nextWidth -= 8
    else if (event.key === 'ArrowRight') nextWidth += 8
    else if (event.key === 'Home') nextWidth = SIDEBAR_MIN_WIDTH
    else if (event.key === 'End') nextWidth = SIDEBAR_MAX_WIDTH
    else return

    event.preventDefault()
    sidebarWidth.value = clampSidebarWidth(nextWidth)
    persistSidebarWidth()
    window.dispatchEvent(new Event('resize'))
  }

  function resetSidebarWidth(): void {
    sidebarWidth.value = SIDEBAR_DEFAULT_WIDTH
    persistSidebarWidth()
    window.dispatchEvent(new Event('resize'))
  }

  onBeforeUnmount(removeResizeListeners)

  return {
    handleSidebarResizeKeydown,
    isSidebarResizing,
    resetSidebarWidth,
    sidebarWidth,
    startSidebarResize,
    SIDEBAR_MAX_WIDTH,
    SIDEBAR_MIN_WIDTH,
  }
}
