import 'vue-router'

import type { TosPermissionCode } from '../domain/accessControl'

declare module 'vue-router' {
  interface RouteMeta {
    title?: string
    keepAliveName?: string
    isAffix?: '0' | '1'
    isKeepAlive?: '0' | '1'
    isVisible?: '0' | '1'
    public?: boolean
    authenticatedOnly?: boolean
    requiredPermission?: TosPermissionCode
    hideTabs?: boolean
    appArea?: 'auth' | 'admin' | 'workspace'
    layout?: 'auth' | 'admin' | 'cloud' | 'shell' | 'monitor'
  }
}

export {}
