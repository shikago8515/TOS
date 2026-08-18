import { beforeEach, describe, expect, it, vi } from 'vitest'

const { initializeControlPlaneCsrfMock, requestControlPlaneJsonMock } = vi.hoisted(() => ({
  initializeControlPlaneCsrfMock: vi.fn(),
  requestControlPlaneJsonMock: vi.fn(),
}))

vi.mock('../../shared/api/controlPlaneClient', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../shared/api/controlPlaneClient')>(),
  initializeControlPlaneCsrf: initializeControlPlaneCsrfMock,
  requestControlPlaneJson: requestControlPlaneJsonMock,
}))

import {
  buildEnterpriseOidcAuthorizationUrl,
  changeIdentityPassword,
  loginAccount,
  requestEmailLoginCode,
  requestIdentityPasswordChangeCode,
} from './authApi'

const identityResponse = {
  expiresAt: '2026-08-11T00:00:00Z',
  user: {
    id: 'user-1',
    username: 'factory-user',
    email: 'factory@example.test',
    displayName: 'Factory User',
    roleCodes: ['FACTORY_USER'],
    permissions: ['CLOUD_DRIVE_OPEN'],
    mustChangePassword: true,
  },
}

beforeEach(() => {
  initializeControlPlaneCsrfMock.mockReset()
  requestControlPlaneJsonMock.mockReset()
})

describe('authApi', () => {
  it('builds only the same identity-service OIDC authorization entry', () => {
    expect(buildEnterpriseOidcAuthorizationUrl(
      '/oauth2/authorization/tos-enterprise',
    )).toMatch(/\/oauth2\/authorization\/tos-enterprise$/)
    expect(() => buildEnterpriseOidcAuthorizationUrl(
      'https://attacker.example/login',
    )).toThrow('企业统一登录入口无效')
  })

  it('submits the login contract and normalizes the identity response', async () => {
    requestControlPlaneJsonMock.mockResolvedValue(identityResponse)

    await expect(loginAccount({
      username: 'factory-user',
      password: 'current-password',
      rememberMe: false,
    })).resolves.toMatchObject({
      user: {
        id: 'user-1',
        mustChangePassword: true,
      },
    })

    expect(requestControlPlaneJsonMock).toHaveBeenCalledWith({
      method: 'POST',
      path: '/api/v1/auth/login',
      body: {
        username: 'factory-user',
        password: 'current-password',
        rememberMe: false,
      },
      suppressUnauthorized: true,
    })
    expect(initializeControlPlaneCsrfMock).not.toHaveBeenCalled()
  })

  it('submits the password-change contract through the authenticated endpoint', async () => {
    requestControlPlaneJsonMock.mockResolvedValue({
      ...identityResponse,
      user: { ...identityResponse.user, mustChangePassword: false },
    })
    const request = {
      currentPassword: 'current-password',
      newPassword: 'replacement-password',
      rememberMe: false,
    }

    await expect(changeIdentityPassword(request)).resolves.toMatchObject({
      user: { mustChangePassword: false },
    })
    expect(requestControlPlaneJsonMock).toHaveBeenCalledWith({
      method: 'POST',
      path: '/api/v1/auth/change-password',
      body: request,
    })
  })

  it('requests and submits an email-code login without leaking the frontend discriminator', async () => {
    requestControlPlaneJsonMock
      .mockResolvedValueOnce({ accepted: true, retryAfterSeconds: '60' })
      .mockResolvedValueOnce(identityResponse)

    await expect(requestEmailLoginCode({ email: 'factory@example.test' })).resolves.toEqual({
      accepted: true,
      retryAfterSeconds: 60,
    })
    await expect(loginAccount({
      method: 'emailCode',
      email: 'factory@example.test',
      code: '123456',
      rememberMe: true,
    })).resolves.toMatchObject({ user: { id: 'user-1' } })

    expect(requestControlPlaneJsonMock).toHaveBeenNthCalledWith(1, {
      method: 'POST',
      path: '/api/v1/auth/email-login/code',
      body: { email: 'factory@example.test' },
      suppressUnauthorized: true,
    })
    expect(requestControlPlaneJsonMock).toHaveBeenNthCalledWith(2, {
      method: 'POST',
      path: '/api/v1/auth/email-login',
      body: { email: 'factory@example.test', code: '123456', rememberMe: true },
      suppressUnauthorized: true,
    })
  })

  it('requests a password-change code for the authenticated email', async () => {
    requestControlPlaneJsonMock.mockResolvedValue({ accepted: true, retryAfterSeconds: 60 })

    await expect(requestIdentityPasswordChangeCode()).resolves.toEqual({
      accepted: true,
      retryAfterSeconds: 60,
    })
    expect(requestControlPlaneJsonMock).toHaveBeenCalledWith({
      method: 'POST',
      path: '/api/v1/auth/change-password/code',
    })
  })

  it('rejects an unaccepted password-change code response', async () => {
    requestControlPlaneJsonMock.mockResolvedValue({ accepted: false, retryAfterSeconds: 60 })

    await expect(requestIdentityPasswordChangeCode()).rejects.toMatchObject({
      code: 'PASSWORD_CHANGE_CODE_NOT_ACCEPTED',
    })
  })
})
