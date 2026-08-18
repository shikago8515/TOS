import { routeRedirects, tosModules } from '../domain/moduleCatalog'
import type { TosPermissionCode } from '../domain/accessControl'
import { getModuleRequiredPermission } from '../domain/moduleAccess'
import { getDocumentTitle as getLocalizedDocumentTitle } from '../languages/menuLanguage'

export interface TosRouteDefinition {
  path: string
  name: string
  title: string
  requiredPermission: TosPermissionCode
}

export interface TosRouteRedirect {
  from: string
  to: string
}

export const tosRouteDefinitions: readonly TosRouteDefinition[] = tosModules.map(
  (module) => ({
    path: module.path,
    name: module.routeName,
    title: module.title,
    requiredPermission: getModuleRequiredPermission(module),
  }),
)

export const tosRouteRedirects: readonly TosRouteRedirect[] = routeRedirects

export function getDocumentTitle(routeTitle?: string): string {
  return getLocalizedDocumentTitle(routeTitle)
}
