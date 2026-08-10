import { afterEach, describe, expect, it } from 'vitest'

import {
  WORKBOOK_ZOOM_MAX,
  WORKBOOK_ZOOM_MIN,
  useWorkbookZoom,
} from './useWorkbookZoom'

describe('useWorkbookZoom', () => {
  afterEach(() => useWorkbookZoom().resetZoom())

  it('shares zoom state and changes it in ten-percent steps', () => {
    const first = useWorkbookZoom()
    const second = useWorkbookZoom()

    first.increaseZoom()
    expect(first.zoomPercent.value).toBe(110)
    expect(second.zoomPercent.value).toBe(110)

    second.decreaseZoom()
    expect(first.zoomPercent.value).toBe(100)
  })

  it('resets to 100 percent and clamps the supported range', () => {
    const zoom = useWorkbookZoom()

    zoom.setZoom(999)
    expect(zoom.zoomPercent.value).toBe(WORKBOOK_ZOOM_MAX)
    expect(zoom.canIncreaseZoom.value).toBe(false)

    zoom.setZoom(-1)
    expect(zoom.zoomPercent.value).toBe(WORKBOOK_ZOOM_MIN)
    expect(zoom.canDecreaseZoom.value).toBe(false)

    zoom.resetZoom()
    expect(zoom.zoomPercent.value).toBe(100)
    expect(zoom.zoomScale.value).toBe(1)
    expect(zoom.zoomInverse.value).toBe(1)
  })
})
