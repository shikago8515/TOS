import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const source = readFileSync(
  fileURLToPath(new URL('./useWorkbookFullscreen.ts', import.meta.url)),
  'utf8',
)

describe('useWorkbookFullscreen source', () => {
  it('uses the persistent content shell so workbook navigation does not leave fullscreen', () => {
    expect(source).toContain("closest<HTMLElement>('.content-shell')")
    expect(source).toContain("activeElement?.classList.contains('content-shell')")
    expect(source).toContain("'/database/all-styles'")
    expect(source).toContain("'/database/factory-oc'")
    expect(source).toContain("'/sophia/oc-available'")
  })

  it('keeps fallback fullscreen scoped to the workbook layout', () => {
    expect(source).toContain("'oc-workbook-fallback-fullscreen'")
    expect(source).toContain('onDeactivated(exitWorkbookFullscreen)')
  })
})
