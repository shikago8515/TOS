import {
  buildControlPlaneUrl,
  ControlPlaneHttpError,
  initializeControlPlaneCsrf,
  requestControlPlaneJson,
} from '../../shared/api/controlPlaneClient'
import {
  normalizeAuthCapabilities,
  normalizeIdentityUser,
  normalizeLoginResponse,
  isEmailCodeLoginRequest,
  readNumber,
  type AuthLoginRequest,
  type AuthCapabilities,
  type ChangePasswordRequest,
  type IdentityUser,
  type LoginResponse,
} from './authTypes'

const OIDC_AUTHORIZATION_PATH_PATTERN = /^\/oauth2\/authorization\/[a-z0-9][a-z0-9-]{1,31}$/

export interface PasswordChangeCodeAcceptedResponse {
  accepted: boolean
  retryAfterSeconds: number
}

export interface EmailLoginCodeAcceptedResponse {
  accepted: boolean
  retryAfterSeconds: number
}

export async function fetchAuthCapabilities(): Promise<AuthCapabilities> {
  const response = await requestControlPlaneJson<unknown>({
    path: '/api/v1/auth/capabilities',
    suppressUnauthorized: true,
  })
  return normalizeAuthCapabilities(response)
}

/** 构造同源 OIDC 授权入口；不接受后端返回外部 URL，避免登录页变成开放重定向器。 */
export function buildEnterpriseOidcAuthorizationUrl(path: string): string {
  if (!OIDC_AUTHORIZATION_PATH_PATTERN.test(path)) {
    throw new ControlPlaneHttpError('企业统一登录入口无效，请联系管理员。', {
      code: 'OIDC_AUTHORIZATION_PATH_INVALID',
    })
  }
  return buildControlPlaneUrl(path)
}

export async function initializeIdentityCsrf(force = false): Promise<void> {
  await initializeControlPlaneCsrf(force)
}

export async function loginAccount(request: AuthLoginRequest): Promise<LoginResponse> {
  const emailCodeLogin = isEmailCodeLoginRequest(request)
  const response = await requestControlPlaneJson<unknown>({
    method: 'POST',
    path: emailCodeLogin ? '/api/v1/auth/email-login' : '/api/v1/auth/login',
    body: emailCodeLogin
      ? { email: request.email, code: request.code, rememberMe: request.rememberMe }
      : request,
    suppressUnauthorized: true,
  })
  return normalizeLoginResponse(response)
}

export async function requestEmailLoginCode(
  request: { email: string },
): Promise<EmailLoginCodeAcceptedResponse> {
  const response = await requestControlPlaneJson<unknown>({
    method: 'POST',
    path: '/api/v1/auth/email-login/code',
    body: request,
    suppressUnauthorized: true,
  })
  return normalizeCodeAcceptedResponse(response, 'EMAIL_LOGIN_CODE_NOT_ACCEPTED')
}

export async function fetchCurrentIdentity(): Promise<IdentityUser> {
  const response = await requestControlPlaneJson<unknown>({
    path: '/api/v1/auth/me',
  })
  return normalizeIdentityUser(response)
}

export async function changeIdentityPassword(request: ChangePasswordRequest): Promise<LoginResponse> {
  const response = await requestControlPlaneJson<unknown>({
    method: 'POST',
    path: '/api/v1/auth/change-password',
    body: request,
  })
  return normalizeLoginResponse(response)
}

export async function requestIdentityPasswordChangeCode(): Promise<PasswordChangeCodeAcceptedResponse> {
  const response = await requestControlPlaneJson<unknown>({
    method: 'POST',
    path: '/api/v1/auth/change-password/code',
  })
  return normalizeCodeAcceptedResponse(response, 'PASSWORD_CHANGE_CODE_NOT_ACCEPTED')
}

export async function logoutAccount(): Promise<void> {
  await requestControlPlaneJson<void>({
    method: 'POST',
    path: '/api/v1/auth/logout',
    suppressUnauthorized: true,
  })
}

function normalizeCodeAcceptedResponse(
  response: unknown,
  errorCode: string,
): EmailLoginCodeAcceptedResponse {
  const item = response && typeof response === 'object' ? response as Record<string, unknown> : {}
  if (item.accepted !== true) {
    throw new ControlPlaneHttpError('验证码发送请求未被账号服务受理，请稍后重试。', {
      code: errorCode,
    })
  }
  return {
    accepted: true,
    retryAfterSeconds: Math.max(0, readNumber(item.retryAfterSeconds)),
  }
}
