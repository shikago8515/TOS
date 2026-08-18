export interface ProfileOverview {
  id: string
  username: string
  email: string
  displayName: string
  tenantId: string
  tenantName: string
  tenantType: string
  roleCodes: string[]
  permissions: string[]
  mustChangePassword: boolean
  status: string
  enabled: boolean
  lastLoginAt: string
  createdAt: string
  version: number
  activeSessionCount: number
}

export interface ProfileSession {
  id: string
  clientType: 'BROWSER' | 'ELECTRON' | 'UNKNOWN'
  rememberMe: boolean
  sourceIp: string
  userAgent: string
  expiresAt: string
  lastSeenAt: string
  createdAt: string
  current: boolean
}

export interface ProfileActivity {
  id: string
  actionCode: string
  resourceType: string
  resourceId: string
  resultCode: string
  sourceIp: string
  userAgent: string
  createdAt: string
}

export interface ProfileUpdateRequest {
  displayName: string
  version: number
}

export interface RevokedSessionsResponse {
  revokedCount: number
}

export interface FactoryNotificationOption {
  id: string
  code: string
  name: string
  selected: boolean
}

export interface FactoryNotificationPreferences {
  factories: FactoryNotificationOption[]
  emailEnabled: boolean
}

export interface FactoryNotificationPreferencesUpdateRequest {
  factoryTenantIds: string[]
  emailEnabled: boolean
}
