import type { TosRoleCode } from '../../../domain/accessControl'
import type { IdentityUser } from '../../../features/auth/authTypes'

export interface AccountFilters {
  keyword: string
  tenantId: string
  roleCode: string
  enabled: '' | 'true' | 'false'
  status: '' | 'PENDING' | 'ACTIVE' | 'REJECTED'
}

export interface AccountEditorSubmission {
  username: string
  email: string
  displayName: string
  tenantId: string
  roleCodes: TosRoleCode[]
  workspaceCodes: string[]
  initialPassword: string
  version: number
}

export interface AccountApprovalSubmission {
  approved: boolean
  tenantId: string
  roleCodes: TosRoleCode[]
  workspaceCodes: string[]
  reason: string
}

export type AccountEditorMode = 'create' | 'edit'

export interface AccountEditorState {
  open: boolean
  mode: AccountEditorMode
  user: IdentityUser | null
}
