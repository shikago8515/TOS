import { computed, onBeforeUnmount, onDeactivated, onMounted, ref } from 'vue'

const nativeFullscreen = ref(false)
const fallbackFullscreen = ref(false)
const workbookRoutePaths = new Set([
  '/database/all-styles',
  '/database/factory-oc',
  '/sophia/oc-available',
])
let preserveFullscreenUntil = 0

export function preserveWorkbookFullscreenForNavigation(): void {
  if (nativeFullscreen.value || fallbackFullscreen.value) {
    preserveFullscreenUntil = Date.now() + 2_000
  }
}

function currentRoutePath(): string {
  return window.location.hash.replace(/^#/, '').split('?')[0] || window.location.pathname
}

function shouldPreserveFullscreen(): boolean {
  return preserveFullscreenUntil > Date.now() || workbookRoutePaths.has(currentRoutePath())
}

function updateFallbackFullscreenClass(): void {
  document.documentElement.classList.toggle('oc-workbook-fallback-fullscreen', fallbackFullscreen.value)
}

function exitWorkbookFullscreen(): void {
  if (shouldPreserveFullscreen()) return
  fallbackFullscreen.value = false
  updateFallbackFullscreenClass()
  if (document.fullscreenElement?.classList.contains('content-shell')) void document.exitFullscreen()
}

export function useWorkbookFullscreen() {
  const workbookRoot = ref<HTMLElement | null>(null)
  const isPageFullscreen = computed(() => nativeFullscreen.value || fallbackFullscreen.value)

  function fullscreenTarget(): HTMLElement {
    return workbookRoot.value?.closest<HTMLElement>('.content-shell') || document.documentElement
  }

  function syncFullscreenState(): void {
    const activeElement = document.fullscreenElement
    nativeFullscreen.value = activeElement === document.documentElement
      || Boolean(activeElement?.classList.contains('content-shell'))
  }

  async function togglePageFullscreen(): Promise<void> {
    if (document.fullscreenElement === fullscreenTarget()) {
      await document.exitFullscreen()
      fallbackFullscreen.value = false
      updateFallbackFullscreenClass()
      return
    }
    if (fallbackFullscreen.value) {
      fallbackFullscreen.value = false
      updateFallbackFullscreenClass()
      return
    }

    const target = fullscreenTarget()
    if (target?.requestFullscreen) {
      try {
        await target.requestFullscreen()
        fallbackFullscreen.value = false
        updateFallbackFullscreenClass()
        return
      } catch (_error) {
        // Electron webviews and embedded browsers may block the native Fullscreen API.
      }
    }
    fallbackFullscreen.value = true
    updateFallbackFullscreenClass()
  }

  onMounted(() => {
    syncFullscreenState()
    document.addEventListener('fullscreenchange', syncFullscreenState)
  })

  onDeactivated(exitWorkbookFullscreen)

  onBeforeUnmount(() => {
    document.removeEventListener('fullscreenchange', syncFullscreenState)
    exitWorkbookFullscreen()
  })

  return {
    workbookRoot,
    fallbackFullscreen,
    isPageFullscreen,
    togglePageFullscreen,
  }
}
