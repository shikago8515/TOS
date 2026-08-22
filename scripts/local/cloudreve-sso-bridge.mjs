import { createHmac, randomBytes } from 'node:crypto'

export const CLOUDREVE_SESSION_KEY = 'cloudreve_session'
export const CLOUDREVE_PUBLIC_PREFIX = '/tos/cloudreve'
export const CLOUDREVE_SSO_CALLBACK_PATH = '/tos/cloudreve-sso'
export const TOS_PORTAL_URL_KEY = 'tos_portal_url'
export const TOS_MANAGED_IDENTITY_SYNC_HEADER = 'X-TOS-Managed-Identity-Sync'
export const TOS_CLOUD_SSO_SECRET_HEADER = 'X-TOS-Cloud-Sso-Secret'
export const TOS_CLOUDREVE_BOOTSTRAP_VERSION_KEY = 'tos_cloudreve_bootstrap_version'
const TOS_CLOUDREVE_BOOTSTRAP_VERSION = '2'
const CLOUDREVE_CODE_FEATURE_NOT_ENABLED = 40019
const CLOUDREVE_CODE_EMAIL_EXISTS = 40032
const MAXIMUM_AVATAR_BYTES = 3 * 1024 * 1024
const SUPPORTED_AVATAR_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])

export class CloudreveSsoError extends Error {
  constructor(message, { status = 502, code = 'CLOUD_DRIVE_SSO_FAILED' } = {}) {
    super(message)
    this.name = 'CloudreveSsoError'
    this.status = status
    this.code = code
  }
}

export function deriveCloudrevePassword(subject, accountSecret) {
  if (!subject || typeof subject !== 'string') {
    throw configurationError()
  }
  if (!accountSecret || accountSecret.length < 32) {
    throw configurationError()
  }
  const digest = createHmac('sha256', accountSecret)
    .update('tos-cloudreve-account\0', 'utf8')
    .update(subject, 'utf8')
    .digest('base64url')
  return `Tos-${digest}!9a`
}

export function buildCloudreveBootstrapDocument(
  loginResponse,
  nonce = randomBytes(18).toString('base64url'),
  portalUrl = '',
) {
  validateLoginResponse(loginResponse)
  const safePortalUrl = normalizeHttpUrl(portalUrl)
  const encodedSession = Buffer.from(JSON.stringify(loginResponse), 'utf8').toString('base64')
  const script = `
    (async () => {
      let requiresLegacyPwaCleanup = true;
      try {
        requiresLegacyPwaCleanup = localStorage.getItem(${JSON.stringify(TOS_CLOUDREVE_BOOTSTRAP_VERSION_KEY)}) !== ${JSON.stringify(TOS_CLOUDREVE_BOOTSTRAP_VERSION)};
      } catch (_) {}
      if (requiresLegacyPwaCleanup && 'serviceWorker' in navigator) {
        try {
          const registrations = await navigator.serviceWorker.getRegistrations();
          await Promise.all(registrations.map(registration => registration.unregister()));
        } catch (_) {}
      }
      const bytes = Uint8Array.from(atob(${JSON.stringify(encodedSession)}), character => character.charCodeAt(0));
      const login = JSON.parse(new TextDecoder().decode(bytes));
      let state = { sessions: {}, anonymousSettings: {} };
      try {
        const cached = localStorage.getItem(${JSON.stringify(CLOUDREVE_SESSION_KEY)});
        if (cached) state = JSON.parse(cached);
      } catch (_) {}
      if (!state || typeof state !== 'object') state = {};
      if (!state.sessions || typeof state.sessions !== 'object') state.sessions = {};
      if (!state.anonymousSettings || typeof state.anonymousSettings !== 'object') state.anonymousSettings = {};
      const previous = state.sessions[login.user.id];
      state.sessions[login.user.id] = { ...login, settings: previous?.settings || {} };
      state.current = login.user.id;
      localStorage.setItem(${JSON.stringify(CLOUDREVE_SESSION_KEY)}, JSON.stringify(state));
      localStorage.setItem(${JSON.stringify(TOS_CLOUDREVE_BOOTSTRAP_VERSION_KEY)}, ${JSON.stringify(TOS_CLOUDREVE_BOOTSTRAP_VERSION)});
      ${safePortalUrl
        ? `localStorage.setItem(${JSON.stringify(TOS_PORTAL_URL_KEY)}, ${JSON.stringify(safePortalUrl)});`
        : ''}
      history.replaceState({}, '', ${JSON.stringify(CLOUDREVE_SSO_CALLBACK_PATH)});
      location.replace(${JSON.stringify(`${CLOUDREVE_PUBLIC_PREFIX}/home`)});
    })();
  `
  const body = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="referrer" content="no-referrer">
  <title>正在进入 TOS 共享云盘</title>
  <style nonce="${nonce}">
    :root{color-scheme:light;background:#f5f8fb;font-family:Inter,"Microsoft YaHei",sans-serif}
    body{min-height:100vh;margin:0;display:grid;place-items:center;color:#183153}
    main{display:flex;align-items:center;gap:14px;padding:24px 28px;border:1px solid #dce7f3;border-radius:18px;background:#fff;box-shadow:0 18px 50px rgba(35,72,121,.12)}
    i{width:24px;height:24px;border:3px solid #d5e4fa;border-top-color:#3678ed;border-radius:50%;animation:spin .8s linear infinite}
    strong{display:block;font-size:16px}.hint{margin-top:4px;color:#71839c;font-size:13px}@keyframes spin{to{transform:rotate(360deg)}}
  </style>
</head>
<body><main><i></i><div><strong>正在验证 TOS 身份</strong><div class="hint">即将进入共享云盘，无需再次登录</div></div></main><script nonce="${nonce}">${script}</script></body>
</html>`
  return { body, nonce }
}

export class CloudreveSsoBridge {
  constructor({
    identityBaseUrl,
    serviceSecret,
    accountSecret,
    cloudreveBaseUrl,
    provisionUser,
    fetchImpl = globalThis.fetch,
    timeoutMs = 10_000,
  }) {
    this.identityBaseUrl = trimTrailingSlash(identityBaseUrl)
    this.serviceSecret = serviceSecret ?? ''
    this.accountSecret = accountSecret ?? ''
    this.cloudreveBaseUrl = trimTrailingSlash(cloudreveBaseUrl)
    this.provisionUser = typeof provisionUser === 'function' ? provisionUser : null
    this.fetchImpl = fetchImpl
    this.timeoutMs = timeoutMs
  }

  async createBrowserSession(ticket) {
    this.validateConfiguration()
    if (!ticket || !/^[A-Za-z0-9_-]{43}$/.test(ticket)) {
      throw new CloudreveSsoError('登录票据无效，请从 TOS 重新进入共享云盘。', {
        status: 401,
        code: 'CLOUD_DRIVE_SSO_TICKET_INVALID',
      })
    }

    const claims = await this.exchangeTicket(ticket)
    const password = deriveCloudrevePassword(claims.subject, this.accountSecret)
    let login = await this.login(claims.email, password)
    if (!login.ok) {
      const provisionStatus = await this.provisionAccount({
        subject: claims.subject,
        email: claims.email,
        displayName: claims.displayName,
        password,
      })
      login = await this.login(claims.email, password)
      if (!login.ok && provisionStatus === 'exists') {
        throw new CloudreveSsoError('该企业邮箱已绑定其他共享云盘身份，请联系管理员核对账号绑定。', {
          status: 409,
          code: 'CLOUD_DRIVE_ACCOUNT_CONFLICT',
        })
      }
    }
    if (!login.ok) {
      throw new CloudreveSsoError('共享云盘账号自动登录失败，请稍后重试。')
    }

    await this.linkIdentity(claims.subject, login.data?.user?.id)

    const displayName = normalizeDisplayName(claims.displayName)
    if (displayName) login.data.user.nickname = displayName
    const avatarSync = await this.syncAvatar(claims.subject, login.data.token.access_token)
    if (avatarSync === 'updated' || avatarSync === 'cleared') {
      login.data.user.avatar = avatarSync === 'updated' ? 'file' : ''
      login.data.user.avatar_updated_at = new Date().toISOString()
    }
    this.scheduleManagedIdentitySync({ displayName, accessToken: login.data.token.access_token })
    return login.data
  }

  scheduleManagedIdentitySync({ displayName, accessToken }) {
    const tasks = [this.syncSharedGroups(accessToken)]
    if (displayName) tasks.push(this.syncDisplayName(displayName, accessToken))
    void Promise.allSettled(tasks)

    /*
    // 登录票据、Cloudreve 会话和身份绑定完成后即可放行浏览器。
    // 昵称、群组和头像仍会并行同步，但上游偶发超时不再阻塞文件访问。
    void Promise.allSettled(tasks)
    */
  }

  async syncDisplayName(displayName, accessToken) {
    await this.callCloudreve(
      '/api/v4/user/setting',
      { nick: displayName },
      accessToken,
      'PATCH',
      {
        [TOS_MANAGED_IDENTITY_SYNC_HEADER]: '1',
        [TOS_CLOUD_SSO_SECRET_HEADER]: this.serviceSecret,
      },
    )
  }

  async provisionAccount(account) {
    if (this.provisionUser) {
      try {
        const result = await this.provisionUser(account)
        if (result?.status === 'created' || result?.status === 'exists') {
          return result.status
        }
      } catch (_) {
        throw new CloudreveSsoError('共享云盘内部账号开通失败，请稍后重试。', {
          code: 'CLOUD_DRIVE_PROVISIONING_FAILED',
        })
      }
      throw new CloudreveSsoError('共享云盘内部账号开通返回了无效结果。', {
        code: 'CLOUD_DRIVE_PROVISIONING_FAILED',
      })
    }

    const registration = await this.callCloudreve('/api/v4/user', {
      email: account.email,
      password: account.password,
      language: 'zh-CN',
    })
    if (registration.ok) return 'created'
    if (registration.code === CLOUDREVE_CODE_EMAIL_EXISTS) return 'exists'
    if (registration.code === CLOUDREVE_CODE_FEATURE_NOT_ENABLED) {
      throw new CloudreveSsoError('共享云盘尚未配置 TOS 内部账号开通通道。', {
        status: 503,
        code: 'CLOUD_DRIVE_PROVISIONING_NOT_CONFIGURED',
      })
    }
    throw new CloudreveSsoError('共享云盘账号自动开通失败，请稍后重试。', {
      code: 'CLOUD_DRIVE_PROVISIONING_FAILED',
    })
  }

  async exchangeTicket(ticket) {
    const response = await this.fetchWithTimeout(`${this.identityBaseUrl}/api/v1/internal/cloud-drive/sso/exchange`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        [TOS_CLOUD_SSO_SECRET_HEADER]: this.serviceSecret,
      },
      body: JSON.stringify({ code: ticket }),
    })
    const payload = await readJson(response)
    if (!response.ok) {
      const expired = response.status === 401
      throw new CloudreveSsoError(
        expired ? '登录票据已失效，请从 TOS 重新进入共享云盘。' : 'TOS 身份服务暂时不可用，请稍后重试。',
        {
          status: expired ? 401 : 502,
          code: expired ? 'CLOUD_DRIVE_SSO_TICKET_INVALID' : 'IDENTITY_EXCHANGE_FAILED',
        },
      )
    }
    const claims = payload && typeof payload === 'object' ? payload : {}
    if (!isNonEmptyString(claims.subject) || !isEmail(claims.email)) {
      throw new CloudreveSsoError('TOS 身份服务返回了无效身份声明。')
    }
    return {
      subject: claims.subject.trim(),
      email: claims.email.trim().toLowerCase(),
      displayName: isNonEmptyString(claims.displayName) ? claims.displayName.trim() : '',
    }
  }

  async login(email, password) {
    return this.callCloudreve('/api/v4/session/token', { email, password })
  }

  async linkIdentity(subject, externalSubject) {
    if (!isNonEmptyString(subject) || !isNonEmptyString(externalSubject)) {
      throw new CloudreveSsoError('共享云盘返回了无效账号标识。')
    }
    const response = await this.fetchWithTimeout(
      `${this.identityBaseUrl}/api/v1/internal/cloud-drive/sso/link`,
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          [TOS_CLOUD_SSO_SECRET_HEADER]: this.serviceSecret,
        },
        body: JSON.stringify({ subject, externalSubject }),
      },
    )
    if (!response.ok) {
      throw new CloudreveSsoError(
        response.status === 409
          ? '该共享云盘账号已绑定其他 TOS 身份，请联系管理员。'
          : '共享云盘身份绑定失败，请稍后重试。',
        {
          status: response.status === 409 ? 409 : 502,
          code: response.status === 409 ? 'CLOUD_DRIVE_ACCOUNT_CONFLICT' : 'IDENTITY_LINK_FAILED',
        },
      )
    }
  }

  async syncAvatar(subject, accessToken) {
    try {
      const avatarResponse = await this.fetchWithTimeout(
        `${this.identityBaseUrl}/api/v1/internal/cloud-drive/sso/avatar/${encodeURIComponent(subject)}`,
        {
          method: 'GET',
          headers: {
            Accept: 'image/png,image/jpeg,image/webp',
            [TOS_CLOUD_SSO_SECRET_HEADER]: this.serviceSecret,
          },
        },
      )

      let contentType = ''
      let avatarBody = null
      if (avatarResponse.status !== 404) {
        if (!avatarResponse.ok) {
          reportAvatarSyncFailure('identity-read', avatarResponse.status)
          return 'failed'
        }
        contentType = String(avatarResponse.headers.get('content-type') ?? '').split(';', 1)[0].trim().toLowerCase()
        const declaredLength = Number(avatarResponse.headers.get('content-length') ?? 0)
        if (!SUPPORTED_AVATAR_TYPES.has(contentType)
            || (Number.isFinite(declaredLength) && declaredLength > MAXIMUM_AVATAR_BYTES)) {
          reportAvatarSyncFailure('identity-validation', avatarResponse.status)
          return 'failed'
        }
        avatarBody = new Uint8Array(await avatarResponse.arrayBuffer())
        if (!avatarBody.length || avatarBody.length > MAXIMUM_AVATAR_BYTES) {
          reportAvatarSyncFailure('identity-body', avatarResponse.status)
          return 'failed'
        }
      }

      const updateResponse = await this.fetchWithTimeout(`${this.cloudreveBaseUrl}/api/v4/user/setting/avatar`, {
        method: 'PUT',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': contentType || 'application/octet-stream',
          [TOS_MANAGED_IDENTITY_SYNC_HEADER]: '1',
          [TOS_CLOUD_SSO_SECRET_HEADER]: this.serviceSecret,
        },
        body: avatarBody,
      })
      const updatePayload = await readJson(updateResponse)
      if (!updateResponse.ok || updatePayload?.code !== 0) {
        reportAvatarSyncFailure('cloudreve-write', updateResponse.status, updatePayload?.code)
        return 'failed'
      }
      return avatarBody ? 'updated' : 'cleared'
    } catch (error) {
      reportAvatarSyncFailure('transport', 0, error?.name)
      /*
      // 头像同步失败不能阻断文件访问；下次 SSO 会再次尝试。
    }
      */
      return 'failed'
    }
  }

  async syncSharedGroups(accessToken) {
    try {
      await this.callCloudreve('/api/v4/tos/groups/sync', {}, accessToken)
    } catch (_) {
      /*
      // 群组文件补同步失败不应阻断登录，下次 SSO 登录会再次尝试。
      */
    }
  }

  async callCloudreve(path, body, accessToken = '', method = 'POST', extraHeaders = {}) {
    const headers = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      ...extraHeaders,
    }
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`
    const response = await this.fetchWithTimeout(`${this.cloudreveBaseUrl}${path}`, {
      method,
      headers,
      body: JSON.stringify(body),
    })
    const payload = await readJson(response)
    const ok = response.ok && payload && payload.code === 0
    return { ok, code: payload?.code, data: payload?.data }
  }

  async fetchWithTimeout(url, options) {
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      return await this.fetchImpl(url, { ...options, signal: controller.signal })
    } catch (error) {
      throw new CloudreveSsoError('共享云盘登录服务暂时不可用，请稍后重试。', {
        code: 'CLOUD_DRIVE_UPSTREAM_UNAVAILABLE',
      })
    } finally {
      clearTimeout(timeoutId)
    }
  }

  validateConfiguration() {
    if (!this.identityBaseUrl || !this.cloudreveBaseUrl
        || this.serviceSecret.length < 32 || this.accountSecret.length < 32) {
      throw configurationError()
    }
  }
}

function normalizeHttpUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return ''
  try {
    const parsed = new URL(value.trim())
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return ''
    return parsed.toString()
  } catch (_) {
    return ''
  }
}

function validateLoginResponse(value) {
  if (!value || typeof value !== 'object'
      || !isNonEmptyString(value.user?.id)
      || !isNonEmptyString(value.token?.access_token)
      || !isNonEmptyString(value.token?.refresh_token)) {
    throw new CloudreveSsoError('共享云盘返回了无效会话。')
  }
}

function configurationError() {
  return new CloudreveSsoError('共享云盘单点登录尚未完成安全配置。', {
    status: 503,
    code: 'CLOUD_DRIVE_SSO_CONFIGURATION_INVALID',
  })
}

async function readJson(response) {
  try {
    return await response.json()
  } catch (_) {
    return null
  }
}

function trimTrailingSlash(value) {
  return String(value ?? '').trim().replace(/\/+$/, '')
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0
}

function isEmail(value) {
  return isNonEmptyString(value) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()) && value.length <= 254
}

function normalizeDisplayName(value) {
  if (!isNonEmptyString(value)) return ''
  return value.trim().slice(0, 255)
}

function reportAvatarSyncFailure(stage, status = 0, code = '') {
  console.warn(`[tos-cloudreve-sso] avatar_sync_failed stage=${stage} status=${status} code=${String(code ?? '')}`)
}
