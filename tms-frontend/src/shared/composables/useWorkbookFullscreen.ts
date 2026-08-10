import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

export function useWorkbookFullscreen() {
  const workbookRoot = ref<HTMLElement | null>(null)
  const nativeFullscreen = ref(false)
  const fallbackFullscreen = ref(false)
  const isPageFullscreen = computed(() => nativeFullscreen.value || fallbackFullscreen.value)

  function syncFullscreenState(): void {
    nativeFullscreen.value = document.fullscreenElement === workbookRoot.value
  }

  async function togglePageFullscreen(): Promise<void> {
    if (document.fullscreenElement === workbookRoot.value) {
      await document.exitFullscreen()
      return
    }
    if (fallbackFullscreen.value) {
      fallbackFullscreen.value = false
      return
    }

    const target = workbookRoot.value
    if (target?.requestFullscreen) {
      try {
        await target.requestFullscreen()
        fallbackFullscreen.value = false
        return
      } catch (_error) {
        // Electron webviews and embedded browsers may block the native Fullscreen API.
      }
    }
    fallbackFullscreen.value = true
  }

  onMounted(() => document.addEventListener('fullscreenchange', syncFullscreenState))

  onBeforeUnmount(() => {
    document.removeEventListener('fullscreenchange', syncFullscreenState)
    if (document.fullscreenElement === workbookRoot.value) void document.exitFullscreen()
  })

  return {
    workbookRoot,
    fallbackFullscreen,
    isPageFullscreen,
    togglePageFullscreen,
  }
}
