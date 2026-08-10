import { computed, ref } from 'vue'

export const WORKBOOK_ZOOM_MIN = 70
export const WORKBOOK_ZOOM_MAX = 150
export const WORKBOOK_ZOOM_STEP = 10

const zoomPercent = ref(100)

function clampZoom(value: number): number {
  return Math.min(WORKBOOK_ZOOM_MAX, Math.max(WORKBOOK_ZOOM_MIN, value))
}

export function useWorkbookZoom() {
  const zoomScale = computed(() => zoomPercent.value / 100)
  const zoomInverse = computed(() => 100 / zoomPercent.value)
  const canDecreaseZoom = computed(() => zoomPercent.value > WORKBOOK_ZOOM_MIN)
  const canIncreaseZoom = computed(() => zoomPercent.value < WORKBOOK_ZOOM_MAX)

  function setZoom(value: number): void {
    zoomPercent.value = clampZoom(Math.round(value / WORKBOOK_ZOOM_STEP) * WORKBOOK_ZOOM_STEP)
  }

  function decreaseZoom(): void {
    setZoom(zoomPercent.value - WORKBOOK_ZOOM_STEP)
  }

  function increaseZoom(): void {
    setZoom(zoomPercent.value + WORKBOOK_ZOOM_STEP)
  }

  function resetZoom(): void {
    zoomPercent.value = 100
  }

  return {
    zoomPercent,
    zoomScale,
    zoomInverse,
    canDecreaseZoom,
    canIncreaseZoom,
    setZoom,
    decreaseZoom,
    increaseZoom,
    resetZoom,
  }
}
