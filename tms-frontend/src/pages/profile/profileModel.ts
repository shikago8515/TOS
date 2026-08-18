import type {
  ProfileActivity,
  FactoryNotificationPreferences,
  ProfileOverview,
  ProfileSession,
  RevokedSessionsResponse,
} from './profileTypes'

const activityLabels: Record<string, string> = {
  LOGIN_SUCCEEDED: '登录成功',
  AUTH_LOGIN_SUCCESS: '登录成功',
  LOGIN_FAILED: '登录失败',
  AUTH_LOGIN_FAILED: '登录失败',
  LOGIN_BLOCKED: '登录被安全策略阻止',
  PASSWORD_CHANGED: '修改了登录密码',
  PASSWORD_RECOVERED: '通过邮箱找回密码',
  REGISTRATION_SUBMITTED: '提交了账号注册申请',
  PROFILE_DISPLAY_NAME_UPDATED: '更新了显示名称',
  PROFILE_AVATAR_UPDATED: '更新了个人头像',
  PROFILE_AVATAR_REMOVED: '删除了个人头像',
  PROFILE_SESSION_REVOKED: '撤销了一台设备的会话',
  PROFILE_OTHER_SESSIONS_REVOKED: '撤销了其他设备会话',
  FACTORY_NOTIFICATION_PREFERENCES_UPDATED: '更新了工厂文件通知设置',
  BOOTSTRAP_ADMIN_CREATED: '初始化了平台管理员',
  TENANT_CREATED: '创建了组织',
  USER_CREATED: '创建了账号',
  USER_UPDATED: '更新了账号',
  USER_ENABLED: '启用了账号',
  USER_DISABLED: '停用了账号',
  USER_PASSWORD_RESET: '重置了账号密码',
  USER_APPROVED: '审批通过了账号',
  USER_REJECTED: '拒绝了账号申请',
}

const roleLabels: Record<string, string> = {
  PLATFORM_ADMIN: '平台管理员',
  TOS_BUSINESS: 'TOS 业务人员',
  FACTORY_CLOUD: '工厂云盘账号',
}

const permissionLabels: Record<string, string> = {
  'tos.portal.use': '使用 TOS 业务门户',
  'cloud.drive.open': '访问共享云盘',
  'iam.user.manage': '管理账号与权限',
}

const activityResourceLabels: Record<string, string> = {
  USER: '账号',
  SESSION: '会话',
  TENANT: '组织',
  VERIFICATION: '验证码',
  AVATAR: '个人头像',
  NOTIFICATION_PREFERENCE: '通知设置',
}

export function normalizeProfileOverview(value: unknown): ProfileOverview {
  const item = asRecord(value)
  return {
    id: readString(item.id),
    username: readString(item.username),
    email: readString(item.email),
    displayName: readString(item.displayName) || readString(item.username),
    tenantId: readString(item.tenantId),
    tenantName: readString(item.tenantName),
    tenantType: readString(item.tenantType),
    roleCodes: readStrings(item.roleCodes),
    permissions: readStrings(item.permissions),
    mustChangePassword: item.mustChangePassword === true,
    status: readString(item.status) || 'ACTIVE',
    enabled: item.enabled !== false,
    lastLoginAt: readString(item.lastLoginAt),
    createdAt: readString(item.createdAt),
    version: readNumber(item.version),
    activeSessionCount: Math.max(0, readNumber(item.activeSessionCount)),
  }
}

export function normalizeProfileSessions(value: unknown): ProfileSession[] {
  if (!Array.isArray(value)) return []
  return value.map((entry) => {
    const item = asRecord(entry)
    const rawClientType = readString(item.clientType).toUpperCase()
    const clientType: ProfileSession['clientType'] = rawClientType === 'BROWSER' || rawClientType === 'ELECTRON'
      ? rawClientType
      : 'UNKNOWN'
    return {
      id: readString(item.id),
      clientType,
      rememberMe: item.rememberMe === true,
      sourceIp: readString(item.sourceIp),
      userAgent: readString(item.userAgent),
      expiresAt: readString(item.expiresAt),
      lastSeenAt: readString(item.lastSeenAt),
      createdAt: readString(item.createdAt),
      current: item.current === true,
    }
  }).filter((session) => Boolean(session.id))
}

export function normalizeProfileActivities(value: unknown): ProfileActivity[] {
  if (!Array.isArray(value)) return []
  return value.map((entry) => {
    const item = asRecord(entry)
    return {
      id: readString(item.id),
      actionCode: readString(item.actionCode),
      resourceType: readString(item.resourceType),
      resourceId: readString(item.resourceId),
      resultCode: readString(item.resultCode),
      sourceIp: readString(item.sourceIp),
      userAgent: readString(item.userAgent),
      createdAt: readString(item.createdAt),
    }
  }).filter((activity) => Boolean(activity.id))
}

export function normalizeRevokedSessions(value: unknown): RevokedSessionsResponse {
  return { revokedCount: Math.max(0, readNumber(asRecord(value).revokedCount)) }
}

export function normalizeFactoryNotificationPreferences(value: unknown): FactoryNotificationPreferences {
  const record = asRecord(value)
  const factories = Array.isArray(record.factories)
    ? record.factories.map((entry) => {
      const factory = asRecord(entry)
      return {
        id: readString(factory.id),
        code: readString(factory.code),
        name: readString(factory.name),
        selected: factory.selected === true,
      }
    }).filter((factory) => Boolean(factory.id && factory.name))
    : []
  return {
    factories,
    emailEnabled: record.emailEnabled === true,
  }
}

export function profileInitials(displayName: string, username: string): string {
  const source = displayName.trim() || username.trim() || 'TOS'
  const characters = Array.from(source.replace(/\s+/g, ''))
  return characters.slice(0, Math.min(2, characters.length)).join('').toUpperCase()
}

export function profileAccountStatus(
  profile: Pick<ProfileOverview, 'enabled' | 'status'>,
): { label: string; type: 'success' | 'warning' | 'danger' } {
  if (!profile.enabled) return { label: '已停用', type: 'danger' }
  if (profile.status === 'PENDING') return { label: '待审批', type: 'warning' }
  if (profile.status === 'REJECTED') return { label: '已拒绝', type: 'danger' }
  return { label: '账号正常', type: 'success' }
}

export function roleLabel(code: string): string {
  return roleLabels[code] ?? code
}

export function permissionLabel(code: string): string {
  return permissionLabels[code] ?? code
}

export function activityLabel(code: string): string {
  return activityLabels[code] ?? code.replaceAll('_', ' ').toLowerCase()
}

export function activityResourceLabel(code: string): string {
  return activityResourceLabels[code] ?? code
}

export function sessionDeviceLabel(session: Pick<ProfileSession, 'clientType' | 'userAgent'>): string {
  if (session.clientType === 'ELECTRON') return 'TOS 桌面端'
  const agent = session.userAgent.toLowerCase()
  if (agent.includes('edg/')) return 'Microsoft Edge'
  if (agent.includes('chrome/')) return 'Google Chrome'
  if (agent.includes('firefox/')) return 'Mozilla Firefox'
  if (agent.includes('safari/')) return 'Safari'
  return session.clientType === 'BROWSER' ? '网页浏览器' : '未知客户端'
}

export function formatProfileDate(value: string): string {
  if (!value) return '--'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '--'
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date)
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {}
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function readStrings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string').map((entry) => entry.trim()).filter(Boolean)
    : []
}

function readNumber(value: unknown): number {
  const numberValue = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(numberValue) ? numberValue : 0
}
