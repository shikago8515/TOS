import { requestControlPlaneJson } from '../../shared/api/controlPlaneClient'
import { readNumber, readString } from './authTypes'

export interface EmailCodeRequest {
  email: string
}

export interface EmailCodeAcceptedResponse {
  accepted: boolean
  retryAfterSeconds: number
}

export interface RegistrationRequest {
  email: string
  code: string
  username: string
  displayName: string
  password: string
}

export interface RegistrationAcceptedResponse {
  id: string
  status: 'PENDING'
}

export interface PasswordResetConfirmRequest {
  email: string
  code: string
  newPassword: string
}

export async function requestRegistrationEmailCode(
  request: EmailCodeRequest,
): Promise<EmailCodeAcceptedResponse> {
  return requestEmailCode('/api/v1/auth/registration/code', request)
}

export async function registerAccount(
  request: RegistrationRequest,
): Promise<RegistrationAcceptedResponse> {
  const response = await requestControlPlaneJson<unknown>({
    method: 'POST',
    path: '/api/v1/auth/register',
    body: request,
    suppressUnauthorized: true,
  })
  const item = response && typeof response === 'object' ? response as Record<string, unknown> : {}
  return {
    id: readString(item.id),
    status: 'PENDING',
  }
}

export async function requestPasswordResetEmailCode(
  request: EmailCodeRequest,
): Promise<EmailCodeAcceptedResponse> {
  return requestEmailCode('/api/v1/auth/password-reset/code', request)
}

export async function confirmPasswordReset(request: PasswordResetConfirmRequest): Promise<void> {
  await requestControlPlaneJson<void>({
    method: 'POST',
    path: '/api/v1/auth/password-reset/confirm',
    body: request,
    suppressUnauthorized: true,
  })
}

async function requestEmailCode(
  path: string,
  request: EmailCodeRequest,
): Promise<EmailCodeAcceptedResponse> {
  const response = await requestControlPlaneJson<unknown>({
    method: 'POST',
    path,
    body: request,
    suppressUnauthorized: true,
  })
  const item = response && typeof response === 'object' ? response as Record<string, unknown> : {}
  return {
    accepted: item.accepted === true,
    retryAfterSeconds: Math.max(0, readNumber(item.retryAfterSeconds)),
  }
}
