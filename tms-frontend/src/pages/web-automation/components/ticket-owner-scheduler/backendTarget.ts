export type TicketOwnerSchedulerBackendTarget = 'default' | 'remote'

/**
 * 定时统计属于服务器能力，但本地 Vite 调试不能直接跨域访问生产 desktop-api。
 * 部署页面与桌面端继续使用远程通道；普通本地浏览器使用本机 FastAPI。
 */
export function resolveTicketOwnerSchedulerBackendTarget(
  pathname: string,
  hasElectronApi: boolean,
): TicketOwnerSchedulerBackendTarget {
  if (hasElectronApi || String(pathname || '').startsWith('/tos')) return 'remote'
  return 'default'
}
