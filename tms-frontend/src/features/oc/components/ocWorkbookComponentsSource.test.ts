// @vitest-environment jsdom

import { readFileSync } from 'node:fs'
import path from 'node:path'

import ElementPlus from 'element-plus'
import { createApp, nextTick, type App } from 'vue'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { useWorkbookZoom } from '../../../shared/composables/useWorkbookZoom'
import OcWorkbookStatusBar from './OcWorkbookStatusBar.vue'

const shellSource = readFileSync(
  path.resolve(process.cwd(), 'src/features/oc/components/OcWorkbookShell.vue'),
  'utf8',
)
const appearanceSource = readFileSync(
  path.resolve(process.cwd(), 'src/features/oc/components/OcWorkbookAppearancePopover.vue'),
  'utf8',
)

describe('OC workbook shared components', () => {
  let mountedApp: App<Element> | null = null

  beforeEach(() => {
    useWorkbookZoom().resetZoom()
  })

  afterEach(() => {
    mountedApp?.unmount()
    mountedApp = null
    useWorkbookZoom().resetZoom()
    document.body.innerHTML = ''
  })

  it('renders workbook status without cross-module navigation', async () => {
    const root = document.createElement('div')
    document.body.append(root)

    mountedApp = createApp(OcWorkbookStatusBar, {
      totalRows: 5,
      selectedRows: 2,
      unsavedCount: 1,
    })
    mountedApp.use(ElementPlus)
    mountedApp.mount(root)
    await nextTick()

    expect(root.querySelector('nav')).toBeNull()
    expect(root.querySelector('.sheet-tabs')).toBeNull()
    expect(root.querySelector('[aria-label="工作表导航"]')).toBeNull()
    expect(root.querySelector('[aria-label="打开工作表"]')).toBeNull()
    expect(root.textContent).not.toContain('Delay Report')
    expect(root.textContent).not.toContain('Factory OC')
    expect(root.textContent).not.toContain('OC Available')
    expect(root.textContent).toContain('1 处未保存')
    expect(root.textContent).toContain('共 5 行')
    expect(root.textContent).toContain('已选择 2 行')
    expect(root.querySelector('[aria-label="工作表缩放"]')).not.toBeNull()

    const zoomValue = root.querySelector<HTMLButtonElement>('[aria-label="重置工作表缩放为 100%"]')
    const increaseZoom = root.querySelector<HTMLButtonElement>('[aria-label="放大工作表"]')
    const decreaseZoom = root.querySelector<HTMLButtonElement>('[aria-label="缩小工作表"]')
    expect(zoomValue?.textContent).toContain('100%')

    increaseZoom?.click()
    await nextTick()
    expect(zoomValue?.textContent).toContain('110%')

    decreaseZoom?.click()
    decreaseZoom?.click()
    await nextTick()
    expect(zoomValue?.textContent).toContain('90%')

    zoomValue?.click()
    await nextTick()
    expect(zoomValue?.textContent).toContain('100%')
  })

  it('centralizes heading, formula search, errors, and fullscreen behavior', () => {
    expect(shellSource).toContain('useWorkbookFullscreen')
    expect(shellSource).toContain("'is-page-fullscreen': isPageFullscreen")
    expect(shellSource).toContain('useWorkbookZoom')
    expect(shellSource).toContain('--workbook-zoom-scale')
    expect(shellSource).toContain('class="formula-strip"')
    expect(shellSource).toContain('v-if="errorMessage"')
    expect(shellSource).toContain('name="toolbar"')
  })

  it('centralizes workbook font, size, and color controls', () => {
    expect(appearanceSource).toContain("update('fontFamily'")
    expect(appearanceSource).toContain("update('fontSize'")
    expect(appearanceSource).toContain("update('color'")
    expect(appearanceSource).toContain("value=\"excel\"")
  })
})
