import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  clearControlPlaneSession,
  ControlPlaneHttpError,
  normalizeIdentityApiBase,
  resolveIdentityApiBase,
  requestControlPlaneBlob,
  requestControlPlaneJson,
  setControlPlaneUnauthorizedHandler,
  uploadControlPlaneBlob,
} from './controlPlaneClient'

const fetchMock = vi.fn()

function jsonResponse(
  payload: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  const normalizedHeaders = Object.fromEntries(
    Object.entries({ 'content-type': 'application/json', ...headers })
      .map(([name, value]) => [name.toLowerCase(), value]),
  )
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) => normalizedHeaders[name.toLowerCase()] ?? null,
    },
    text: vi.fn().mockResolvedValue(payload === undefined ? '' : JSON.stringify(payload)),
  } as unknown as Response
}

function requestHeaders(callIndex: number): Record<string, string> {
  const options = fetchMock.mock.calls[callIndex]?.[1] as RequestInit | undefined
  return (options?.headers ?? {}) as Record<string, string>
}

function electronResponse(
  payload: unknown,
  status = 200,
  headers: Record<string, string> = { 'content-type': 'application/json' },
) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status >= 200 && status < 300 ? 'OK' : 'Error',
    headers,
    bodyText: payload === undefined ? '' : JSON.stringify(payload),
  }
}

beforeEach(async () => {
  fetchMock.mockReset()
  await clearControlPlaneSession().catch(() => undefined)
  setControlPlaneUnauthorizedHandler(null)
  vi.stubEnv('VITE_IDENTITY_API_URL', 'https://identity.example.test/')
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(async () => {
  await clearControlPlaneSession().catch(() => undefined)
  setControlPlaneUnauthorizedHandler(null)
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('controlPlaneClient', () => {
  it('normalizes safe identity service bases and rejects insecure or credentialed URLs', () => {
    expect(normalizeIdentityApiBase('/tos/identity-api/')).toBe('/tos/identity-api')
    expect(normalizeIdentityApiBase('https://identity.example.test/')).toBe('https://identity.example.test')
    expect(normalizeIdentityApiBase('http://127.0.0.1:8080/')).toBe('http://127.0.0.1:8080')

    for (const [value, code] of [
      ['http://identity.example.test', 'IDENTITY_API_HTTPS_REQUIRED'],
      ['https://user:secret@identity.example.test', 'IDENTITY_API_URL_CREDENTIALS'],
      ['//identity.example.test', 'IDENTITY_API_URL_INVALID'],
    ] as const) {
      try {
        normalizeIdentityApiBase(value)
        throw new Error(`Expected ${value} to be rejected`)
      } catch (error) {
        expect(error).toBeInstanceOf(ControlPlaneHttpError)
        expect(error).toMatchObject({ code })
      }
    }
  })

  it('uses the same-origin identity proxy in the local Vite browser', () => {
    vi.stubEnv('VITE_IDENTITY_API_URL', '')
    vi.stubGlobal('window', {
      location: { pathname: '/', port: '5174' },
    })

    expect(resolveIdentityApiBase()).toBe('/identity-api')
  })

  it('always uses cookie credentials for control-plane requests', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true }))

    await requestControlPlaneJson({ path: '/api/v1/ping' })

    expect(fetchMock).toHaveBeenCalledWith(
      'https://identity.example.test/api/v1/ping',
      expect.objectContaining({
        method: 'GET',
        credentials: 'include',
      }),
    )
    expect(requestHeaders(0)).not.toHaveProperty('Authorization')
  })

  it('prefers the Electron main-process identity transport without sending renderer credentials', async () => {
    const identityRequest = vi.fn().mockResolvedValue(electronResponse({ id: 'user-1' }))
    vi.stubGlobal('window', {
      electronAPI: { identityRequest },
      location: { pathname: '/' },
    })
    const localStorage = { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
    const sessionStorage = { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
    vi.stubGlobal('localStorage', localStorage)
    vi.stubGlobal('sessionStorage', sessionStorage)
    await expect(requestControlPlaneJson({
      path: '/api/v1/auth/me',
      timeoutMs: 3210,
    })).resolves.toEqual({ id: 'user-1' })

    expect(fetchMock).not.toHaveBeenCalled()
    expect(identityRequest).toHaveBeenCalledWith({
      method: 'GET',
      path: '/api/v1/auth/me',
      body: undefined,
      timeoutMs: 3210,
    })
    const serializedRequest = JSON.stringify(identityRequest.mock.calls[0]?.[0])
    expect(serializedRequest).not.toContain('renderer-token-must-not-cross-ipc')
    expect(serializedRequest.toLowerCase()).not.toContain('authorization')
    expect(serializedRequest.toLowerCase()).not.toContain('cookie')
    expect(localStorage.setItem).not.toHaveBeenCalled()
    expect(sessionStorage.setItem).not.toHaveBeenCalled()
  })

  it('reads profile avatar bytes through the bounded Electron binary response contract', async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47])
    const identityRequest = vi.fn().mockResolvedValue({
      ...electronResponse(undefined, 200, { 'content-type': 'image/png' }),
      bodyBase64: Buffer.from(bytes).toString('base64'),
    })
    vi.stubGlobal('window', {
      electronAPI: { identityRequest },
      location: { pathname: '/' },
    })

    const avatar = await requestControlPlaneBlob({ path: '/api/v1/profile/avatar' })

    expect(avatar).not.toBeNull()
    expect(avatar!.type).toBe('image/png')
    expect(Array.from(new Uint8Array(await avatar!.arrayBuffer()))).toEqual(Array.from(bytes))
    expect(identityRequest).toHaveBeenCalledWith({
      method: 'GET',
      path: '/api/v1/profile/avatar',
      bodyBase64: undefined,
      contentType: undefined,
      responseType: 'base64',
      timeoutMs: 20_000,
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('treats a 204 avatar response as an unset optional avatar', async () => {
    const identityRequest = vi.fn().mockResolvedValue(
      electronResponse(undefined, 204, { 'content-type': 'application/octet-stream' }),
    )
    vi.stubGlobal('window', {
      electronAPI: { identityRequest },
      location: { pathname: '/' },
    })

    await expect(requestControlPlaneBlob({ path: '/api/v1/profile/avatar' })).resolves.toBeNull()
  })

  it('parses API Problem Details returned through Electron transport', async () => {
    const identityRequest = vi.fn().mockResolvedValue(electronResponse({
      errorCode: 'IDENTITY_VALIDATION_FAILED',
      detail: 'Validation failed',
      fieldErrors: { username: 'Already exists' },
      traceId: 'trace-ipc-1',
    }, 400))
    vi.stubGlobal('window', {
      electronAPI: { identityRequest },
      location: { pathname: '/' },
    })

    await expect(requestControlPlaneJson({
      path: '/api/v1/admin/users',
    })).rejects.toMatchObject({
      status: 400,
      code: 'IDENTITY_VALIDATION_FAILED',
      message: 'Validation failed',
      fieldErrors: { username: 'Already exists' },
      traceId: 'trace-ipc-1',
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('preserves Electron transport configuration errors', async () => {
    const identityRequest = vi.fn().mockResolvedValue({
      ...electronResponse(undefined, 0, {}),
      errorCode: 'IDENTITY_API_NOT_CONFIGURED',
      message: 'TOS identity service is not configured.',
    })
    vi.stubGlobal('window', {
      electronAPI: { identityRequest },
      location: { pathname: '/' },
    })

    await expect(requestControlPlaneJson({
      path: '/api/v1/auth/me',
    })).rejects.toMatchObject({
      status: 0,
      code: 'IDENTITY_API_NOT_CONFIGURED',
      message: 'TOS identity service is not configured.',
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('clears Electron main-process session memory when renderer session is cleared', async () => {
    const clearIdentitySession = vi.fn().mockResolvedValue({ success: true })
    vi.stubGlobal('window', {
      electronAPI: { clearIdentitySession },
      location: { pathname: '/' },
    })

    await clearControlPlaneSession()

    expect(clearIdentitySession).toHaveBeenCalledOnce()
  })

  it('waits for Electron main-process session clearing and reports a rejected clear', async () => {
    let resolveClear!: (value: { success: boolean; errorCode?: string }) => void
    const clearIdentitySession = vi.fn().mockReturnValue(new Promise((resolve) => {
      resolveClear = resolve
    }))
    vi.stubGlobal('window', {
      electronAPI: { clearIdentitySession },
      location: { pathname: '/' },
    })

    let settled = false
    const clearPromise = clearControlPlaneSession().then(() => {
      settled = true
    })
    await Promise.resolve()
    expect(settled).toBe(false)

    resolveClear({ success: true })
    await clearPromise
    expect(settled).toBe(true)

    clearIdentitySession.mockResolvedValueOnce({
      success: false,
      errorCode: 'IDENTITY_IPC_SENDER_DENIED',
    })
    await expect(clearControlPlaneSession()).rejects.toMatchObject({
      code: 'IDENTITY_IPC_SENDER_DENIED',
    })
  })

  it('clears both renderer and Electron session state after an IPC 401', async () => {
    const identityRequest = vi.fn().mockResolvedValue(electronResponse({
      errorCode: 'SESSION_EXPIRED',
    }, 401))
    const clearIdentitySession = vi.fn().mockResolvedValue({ success: true })
    vi.stubGlobal('window', {
      electronAPI: { identityRequest, clearIdentitySession },
      location: { pathname: '/' },
    })
    const unauthorizedHandler = vi.fn()
    setControlPlaneUnauthorizedHandler(unauthorizedHandler)

    await expect(requestControlPlaneJson({
      path: '/api/v1/auth/me',
    })).rejects.toMatchObject({ status: 401, code: 'SESSION_EXPIRED' })
    await Promise.resolve()

    expect(clearIdentitySession).toHaveBeenCalledOnce()
    expect(unauthorizedHandler).toHaveBeenCalledOnce()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('never adds an Authorization header from the renderer', async () => {
    const localStorage = { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
    const sessionStorage = { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
    vi.stubGlobal('localStorage', localStorage)
    vi.stubGlobal('sessionStorage', sessionStorage)
    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true }))
    await requestControlPlaneJson({ path: '/api/v1/me' })
    expect(requestHeaders(0)).not.toHaveProperty('Authorization')
    expect(localStorage.setItem).not.toHaveBeenCalled()
    expect(sessionStorage.setItem).not.toHaveBeenCalled()
  })

  it('fetches one CSRF token and sends it on subsequent write requests', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ csrfToken: 'csrf-123' }))
      .mockResolvedValueOnce(jsonResponse({ saved: true }))
      .mockResolvedValueOnce(jsonResponse({ saved: true }))

    await requestControlPlaneJson({
      method: 'POST',
      path: '/api/v1/admin/users',
      body: { username: 'factory-user' },
    })
    await requestControlPlaneJson({
      method: 'PATCH',
      path: '/api/v1/admin/users/1/status',
      body: { enabled: true },
    })

    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://identity.example.test/api/v1/auth/csrf')
    expect(fetchMock.mock.calls[0]?.[1]).toEqual(expect.objectContaining({
      method: 'GET',
      credentials: 'include',
    }))
    expect(fetchMock.mock.calls[1]?.[1]).toEqual(expect.objectContaining({
      method: 'POST',
      credentials: 'include',
      body: JSON.stringify({ username: 'factory-user' }),
    }))
    expect(requestHeaders(1)['X-XSRF-TOKEN']).toBe('csrf-123')
    expect(requestHeaders(2)['X-XSRF-TOKEN']).toBe('csrf-123')
  })

  it('refreshes CSRF before a write when another browser tab replaced the cookie', async () => {
    const documentState = { cookie: 'XSRF-TOKEN=raw-cookie-before' }
    vi.stubGlobal('document', documentState)
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ csrfToken: 'masked-token-before' }))
      .mockResolvedValueOnce(jsonResponse({ saved: true }))
      .mockResolvedValueOnce(jsonResponse({ csrfToken: 'masked-token-after' }))
      .mockResolvedValueOnce(jsonResponse({ accepted: true, retryAfterSeconds: 60 }, 202))

    await requestControlPlaneJson({
      method: 'PATCH',
      path: '/api/v1/profile',
      body: { displayName: 'Factory User' },
    })
    documentState.cookie = 'XSRF-TOKEN=raw-cookie-after'
    await requestControlPlaneJson({
      method: 'POST',
      path: '/api/v1/auth/change-password/code',
    })

    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(fetchMock.mock.calls[2]?.[0]).toBe('https://identity.example.test/api/v1/auth/csrf')
    expect(requestHeaders(3)['X-XSRF-TOKEN']).toBe('masked-token-after')
  })

  it('does not replace the negotiated CSRF header token with the raw cookie token', async () => {
    vi.stubGlobal('document', {
      cookie: 'XSRF-TOKEN=raw-cookie-token',
    })
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ csrfToken: 'masked-request-token' }))
      .mockResolvedValueOnce(jsonResponse({ authenticated: true }))
      .mockResolvedValueOnce(jsonResponse({ changed: true }))
      .mockResolvedValueOnce(jsonResponse({ loggedOut: true }))

    await requestControlPlaneJson({
      method: 'POST',
      path: '/api/v1/auth/login',
      body: { username: 'factory-user', password: 'current-password' },
      suppressUnauthorized: true,
    })
    await requestControlPlaneJson({
      method: 'POST',
      path: '/api/v1/auth/change-password',
      body: {
        currentPassword: 'current-password',
        newPassword: 'replacement-password',
      },
    })
    await requestControlPlaneJson({
      method: 'POST',
      path: '/api/v1/auth/logout',
    })

    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(requestHeaders(1)['X-XSRF-TOKEN']).toBe('masked-request-token')
    expect(requestHeaders(2)['X-XSRF-TOKEN']).toBe('masked-request-token')
    expect(requestHeaders(3)['X-XSRF-TOKEN']).toBe('masked-request-token')
  })

  it('refreshes CSRF and retries a write once when the server reports an invalid token', async () => {
    const documentState = { cookie: 'XSRF-TOKEN=stale-cookie-token' }
    vi.stubGlobal('document', documentState)
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ csrfToken: 'masked-token-before-retry' }))
      .mockResolvedValueOnce(jsonResponse({
        errorCode: 'CSRF_TOKEN_INVALID',
        detail: 'Security validation expired.',
      }, 403, { 'content-type': 'application/problem+json' }))
      .mockResolvedValueOnce(jsonResponse({ csrfToken: 'masked-token-after-retry' }))
      .mockResolvedValueOnce(jsonResponse({ changed: true }))

    await expect(requestControlPlaneJson({
      method: 'POST',
      path: '/api/v1/auth/change-password',
      body: { currentPassword: 'old-password', newPassword: 'new-password' },
    })).resolves.toEqual({ changed: true })

    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(documentState.cookie).toContain('Max-Age=0')
    expect(requestHeaders(1)['X-XSRF-TOKEN']).toBe('masked-token-before-retry')
    expect(requestHeaders(3)['X-XSRF-TOKEN']).toBe('masked-token-after-retry')
  })

  it('refreshes CSRF and retries a protected avatar upload once', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ csrfToken: 'avatar-token-before-retry' }))
      .mockResolvedValueOnce(jsonResponse({
        errorCode: 'CSRF_TOKEN_INVALID',
        detail: 'Security validation expired.',
      }, 403, { 'content-type': 'application/problem+json' }))
      .mockResolvedValueOnce(jsonResponse({ csrfToken: 'avatar-token-after-retry' }))
      .mockResolvedValueOnce(jsonResponse(undefined, 204))

    await expect(uploadControlPlaneBlob({
      path: '/api/v1/profile/avatar',
      blob: new Blob(['avatar'], { type: 'image/png' }),
    })).resolves.toBeUndefined()

    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(requestHeaders(1)['X-XSRF-TOKEN']).toBe('avatar-token-before-retry')
    expect(requestHeaders(3)['X-XSRF-TOKEN']).toBe('avatar-token-after-retry')
  })

  it('prefers problem errorCode over code and preserves validation details', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({
      errorCode: 'IDENTITY_VALIDATION_FAILED',
      code: 'LEGACY_CODE',
      detail: 'Validation failed',
      fieldErrors: { username: 'Already exists' },
      traceId: 'trace-123',
    }, 400))

    await expect(requestControlPlaneJson({ path: '/api/v1/problem' })).rejects.toMatchObject({
      name: 'ControlPlaneHttpError',
      status: 400,
      code: 'IDENTITY_VALIDATION_FAILED',
      message: 'Validation failed',
      fieldErrors: { username: 'Already exists' },
      traceId: 'trace-123',
    })
  })

  it('falls back to the legacy problem code field', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ code: 'LEGACY_FORBIDDEN' }, 403))

    await expect(requestControlPlaneJson({ path: '/api/v1/problem' })).rejects.toMatchObject({
      status: 403,
      code: 'LEGACY_FORBIDDEN',
    })
  })

  it('preserves the server detail on forbidden responses', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({
      errorCode: 'ACCESS_DENIED',
      detail: 'The authenticated account cannot perform this operation.',
    }, 403, { 'content-type': 'application/problem+json' }))

    await expect(requestControlPlaneJson({ path: '/api/v1/problem' })).rejects.toMatchObject({
      status: 403,
      code: 'ACCESS_DENIED',
      message: 'The authenticated account cannot perform this operation.',
    })
  })

  it('clears the session and invokes the unauthorized handler after a 401', async () => {
    const unauthorizedHandler = vi.fn()
    setControlPlaneUnauthorizedHandler(unauthorizedHandler)
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ errorCode: 'SESSION_EXPIRED' }, 401))
      .mockResolvedValueOnce(jsonResponse({ ok: true }))

    await expect(requestControlPlaneJson({ path: '/api/v1/me' })).rejects.toMatchObject({
      status: 401,
      code: 'SESSION_EXPIRED',
    })
    expect(unauthorizedHandler).toHaveBeenCalledOnce()

    await requestControlPlaneJson({ path: '/api/v1/ping' })
    expect(requestHeaders(1)).not.toHaveProperty('Authorization')
  })

  it('does not invoke the unauthorized handler for suppressed 401 responses', async () => {
    const unauthorizedHandler = vi.fn()
    setControlPlaneUnauthorizedHandler(unauthorizedHandler)
    fetchMock.mockResolvedValueOnce(jsonResponse({ errorCode: 'LOGIN_REJECTED' }, 401))

    await expect(requestControlPlaneJson({
      path: '/api/v1/auth/login',
      suppressUnauthorized: true,
    })).rejects.toMatchObject({ status: 401, code: 'LOGIN_REJECTED' })
    expect(unauthorizedHandler).not.toHaveBeenCalled()
  })

  it('does not invoke the unauthorized handler or add bearer state after a 403', async () => {
    const unauthorizedHandler = vi.fn()
    setControlPlaneUnauthorizedHandler(unauthorizedHandler)
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ errorCode: 'ACCESS_DENIED' }, 403))
      .mockResolvedValueOnce(jsonResponse({ ok: true }))

    await expect(requestControlPlaneJson({ path: '/api/v1/admin/users' })).rejects.toMatchObject({
      status: 403,
      code: 'ACCESS_DENIED',
    })
    expect(unauthorizedHandler).not.toHaveBeenCalled()

    await requestControlPlaneJson({ path: '/api/v1/me' })
    expect(requestHeaders(1)).not.toHaveProperty('Authorization')
  })
})
