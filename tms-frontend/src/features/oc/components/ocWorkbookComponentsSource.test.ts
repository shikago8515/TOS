import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const tabsSource = readFileSync(
  fileURLToPath(new URL('./OcWorkbookTabs.vue', import.meta.url)),
  'utf8',
)
const shellSource = readFileSync(
  fileURLToPath(new URL('./OcWorkbookShell.vue', import.meta.url)),
  'utf8',
)
const appearanceSource = readFileSync(
  fileURLToPath(new URL('./OcWorkbookAppearancePopover.vue', import.meta.url)),
  'utf8',
)

describe('OC workbook shared components', () => {
  it('makes the plus button open a usable sheet picker', () => {
    expect(tabsSource).toContain('v-model:visible="pickerVisible"')
    expect(tabsSource).toContain('aria-label="打开工作表"')
    expect(tabsSource).toContain('@click="openSheet(sheet.route)"')
    expect(tabsSource).toContain("route: '/database/factory-oc'")
    expect(tabsSource).toContain("route: '/sophia/oc-available'")
  })

  it('centralizes heading, formula search, errors, and fullscreen behavior', () => {
    expect(shellSource).toContain('useWorkbookFullscreen')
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
