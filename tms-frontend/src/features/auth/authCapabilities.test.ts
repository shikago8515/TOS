import { describe, expect, it } from 'vitest'

import {
  normalizeAuthCapabilities,
  normalizeLoginResponse,
  safeDefaultAuthCapabilities,
} from './authTypes'

describe('auth capabilities', () => {
  it('uses a safe default that hides registration while keeping password recovery', () => {
    expect(safeDefaultAuthCapabilities).toEqual({
      registrationEnabled: false,
      passwordResetEnabled: true,
      emailCodeLoginEnabled: false,
      oidcEnabled: false,
      oidcProviderLabel: '',
      oidcAuthorizationPath: '',
    })
  })

  it('normalizes the server capability response without accepting truthy strings', () => {
    expect(normalizeAuthCapabilities({
      registrationEnabled: true,
      passwordResetEnabled: false,
      emailCodeLoginEnabled: true,
      oidcEnabled: true,
      oidcProviderLabel: 'Microsoft Entra ID',
      oidcAuthorizationPath: '/oauth2/authorization/tos-enterprise',
    })).toEqual({
      registrationEnabled: true,
      passwordResetEnabled: false,
      emailCodeLoginEnabled: true,
      oidcEnabled: true,
      oidcProviderLabel: 'Microsoft Entra ID',
      oidcAuthorizationPath: '/oauth2/authorization/tos-enterprise',
    })
    expect(normalizeAuthCapabilities({ registrationEnabled: 'true' })).toEqual({
      registrationEnabled: false,
      passwordResetEnabled: true,
      emailCodeLoginEnabled: false,
      oidcEnabled: false,
      oidcProviderLabel: '',
      oidcAuthorizationPath: '',
    })
  })

  it('fails closed when the OIDC capability contains an external redirect URL', () => {
    expect(normalizeAuthCapabilities({
      oidcEnabled: true,
      oidcProviderLabel: 'Enterprise ID',
      oidcAuthorizationPath: 'https://attacker.example/login',
    })).toEqual(expect.objectContaining({
      oidcEnabled: false,
      oidcProviderLabel: '',
      oidcAuthorizationPath: '',
    }))
  })

  it('drops bearer fields before an auth response reaches renderer state', () => {
    const response = normalizeLoginResponse({
      accessToken: 'renderer-must-not-retain-this-token',
      tokenType: 'Bearer',
      expiresAt: '2026-08-10T12:00:00Z',
      user: { id: 'user-1', username: 'factory.user' },
    })

    expect(response).toEqual(expect.objectContaining({
      expiresAt: '2026-08-10T12:00:00Z',
      user: expect.objectContaining({ id: 'user-1', username: 'factory.user' }),
    }))
    expect(response).not.toHaveProperty('accessToken')
    expect(response).not.toHaveProperty('tokenType')
  })
})
