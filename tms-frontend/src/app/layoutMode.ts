import type { RouteMeta } from 'vue-router'

export interface LayoutRouteLike {
  name?: unknown
  meta: RouteMeta
}

const AUTH_ROUTE_NAMES = new Set(['login', 'register', 'forgot-password', 'change-password'])

export function shouldUseStandaloneAuthLayout(route: LayoutRouteLike): boolean {
  const routeName = typeof route.name === 'string' ? route.name : ''
  return route.meta.layout === 'auth'
    || route.meta.public === true
    || AUTH_ROUTE_NAMES.has(routeName)
}

export function shouldUseStandaloneAdminLayout(route: LayoutRouteLike): boolean {
  return route.meta.appArea === 'admin' || route.meta.layout === 'admin'
}

export function shouldUseStandaloneMonitorLayout(route: LayoutRouteLike): boolean {
  return route.meta.layout === 'monitor'
}

export function shouldUseStandaloneCloudLayout(
  route: LayoutRouteLike,
  isCloudOnly: boolean,
): boolean {
  return route.meta.layout === 'cloud' && isCloudOnly
}
