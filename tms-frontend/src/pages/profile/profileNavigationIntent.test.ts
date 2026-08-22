import { describe, expect, it } from 'vitest'

import {
  consumeProfilePasswordFormRequest,
  requestProfilePasswordForm,
} from './profileNavigationIntent'

describe('profile navigation intent', () => {
  it('delivers each password form request only once', () => {
    const requestVersion = requestProfilePasswordForm()

    expect(consumeProfilePasswordFormRequest(requestVersion)).toBe(true)
    expect(consumeProfilePasswordFormRequest(requestVersion)).toBe(false)

    const nextRequestVersion = requestProfilePasswordForm()
    expect(nextRequestVersion).toBeGreaterThan(requestVersion)
    expect(consumeProfilePasswordFormRequest(nextRequestVersion)).toBe(true)
  })
})
