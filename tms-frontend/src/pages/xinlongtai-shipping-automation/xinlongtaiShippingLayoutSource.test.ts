import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const source = readFileSync(
  new URL('./components/XinlongtaiShippingAutomationWorkspace.vue', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n')

describe('YUEN TAI+XO workspace scrolling', () => {
  it('uses the shell as the only vertical scroll container', () => {
    expect(source).toMatch(/\.sa\s*\{[\s\S]*?min-height:\s*100%;\s*height:\s*auto;/)
    expect(source).toMatch(/\.sa\s*\{[\s\S]*?overflow:\s*visible;/)
    expect(source).toMatch(/\.content-shell:has\(\.sa\)\s*\{[\s\S]*?overflow-y:\s*auto\s*!important;/)
  })

  it('keeps enough bottom space for result cards and actions', () => {
    expect(source).toMatch(/padding:\s*0 20px 32px;/)
    expect(source).toMatch(/scroll-padding-bottom:\s*32px;/)
  })

  it('exposes the origin declaration choice to local scheduled runs', () => {
    expect(source).toContain(':boolean-configuration-fields="shippingScheduleBooleanFields"')
    expect(source).toMatch(/localScheduleConfiguration[\s\S]*?fillOriginDeclaration:\s*autoFillOriginDeclaration\.value/)
  })
})
