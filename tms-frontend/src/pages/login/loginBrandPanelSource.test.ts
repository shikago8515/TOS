import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

const pageSource = readFileSync(new URL('./LoginPage.vue', import.meta.url), 'utf8')
const identitySource = readFileSync(new URL('./components/LoginBrandIdentity.vue', import.meta.url), 'utf8')
const panelSource = readFileSync(new URL('./components/LoginBrandPanel.vue', import.meta.url), 'utf8')
const illustrationSource = readFileSync(
  new URL('./components/TosOperationsIllustration.vue', import.meta.url),
  'utf8',
)

describe('Login brand source boundary', () => {
  it('uses the TOS logo and a code-native operations illustration', () => {
    expect(pageSource).toContain('LoginBrandIdentity')
    expect(identitySource).toContain('TosBrandLogo')
    expect(panelSource).toContain('TosOperationsIllustration')
    expect(illustrationSource).toContain('<svg')
    expect(`${pageSource}${identitySource}${panelSource}${illustrationSource}`).not.toMatch(
      /<img|\.png|\.jpe?g|\.webp|background-image/i,
    )
  })
})
