import { beforeEach, describe, expect, it, vi } from 'vitest'

const { requestControlPlaneJsonMock } = vi.hoisted(() => ({
  requestControlPlaneJsonMock: vi.fn(),
}))

vi.mock('../../shared/api/controlPlaneClient', () => ({
  requestControlPlaneJson: requestControlPlaneJsonMock,
}))

import {
  confirmPasswordReset,
  registerAccount,
  requestPasswordResetEmailCode,
  requestRegistrationEmailCode,
} from './onboardingApi'

beforeEach(() => {
  requestControlPlaneJsonMock.mockReset()
})

describe('onboardingApi', () => {
  it.each([
    ['registration', requestRegistrationEmailCode, '/api/v1/auth/registration/code'],
    ['password reset', requestPasswordResetEmailCode, '/api/v1/auth/password-reset/code'],
  ])('requests a %s code without triggering global unauthorized handling', async (_label, requestCode, path) => {
    requestControlPlaneJsonMock.mockResolvedValue({
      accepted: true,
      retryAfterSeconds: '30',
    })

    await expect(requestCode({ email: 'user@example.test' })).resolves.toEqual({
      accepted: true,
      retryAfterSeconds: 30,
    })
    expect(requestControlPlaneJsonMock).toHaveBeenCalledWith({
      method: 'POST',
      path,
      body: { email: 'user@example.test' },
      suppressUnauthorized: true,
    })
  })

  it('normalizes rejected email-code responses and clamps negative retry delays', async () => {
    requestControlPlaneJsonMock.mockResolvedValue({
      accepted: 'true',
      retryAfterSeconds: -20,
    })

    await expect(requestRegistrationEmailCode({ email: 'user@example.test' })).resolves.toEqual({
      accepted: false,
      retryAfterSeconds: 0,
    })
  })

  it('registers an account and normalizes the pending response', async () => {
    const request = {
      email: 'user@example.test',
      code: '123456',
      username: 'factory-user',
      displayName: 'Factory User',
      password: 'long-password-value',
    }
    requestControlPlaneJsonMock.mockResolvedValue({ id: '  account-1  ', status: 'ACTIVE' })

    await expect(registerAccount(request)).resolves.toEqual({
      id: 'account-1',
      status: 'PENDING',
    })
    expect(requestControlPlaneJsonMock).toHaveBeenCalledWith({
      method: 'POST',
      path: '/api/v1/auth/register',
      body: request,
      suppressUnauthorized: true,
    })
  })

  it('confirms a password reset through the public endpoint', async () => {
    const request = {
      email: 'user@example.test',
      code: '123456',
      newPassword: 'replacement-password',
    }
    requestControlPlaneJsonMock.mockResolvedValue(undefined)

    await expect(confirmPasswordReset(request)).resolves.toBeUndefined()
    expect(requestControlPlaneJsonMock).toHaveBeenCalledWith({
      method: 'POST',
      path: '/api/v1/auth/password-reset/confirm',
      body: request,
      suppressUnauthorized: true,
    })
  })
})
