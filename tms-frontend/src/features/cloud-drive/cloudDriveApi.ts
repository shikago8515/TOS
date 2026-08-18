import { buildControlPlaneUrl, requestControlPlaneJson } from '../../shared/api/controlPlaneClient'

export interface CloudDriveNavigation {
  url: string
}

export async function fetchCloudDriveNavigation(): Promise<CloudDriveNavigation> {
  const response = await requestControlPlaneJson<unknown>({
    path: '/api/v1/navigation/cloud-drive',
  })
  return readNavigation(response)
}

export async function createCloudDriveSsoNavigation(): Promise<CloudDriveNavigation> {
  const response = await requestControlPlaneJson<unknown>({
    method: 'POST',
    path: '/api/v1/navigation/cloud-drive/sso',
  })
  return readNavigation(response)
}

export async function launchCloudDriveSso(): Promise<void> {
  if (!window.electronAPI?.openExternal) {
    openBrowserTab(buildControlPlaneUrl('/api/v1/navigation/cloud-drive/sso/launch'))
    return
  }
  const navigation = await createCloudDriveSsoNavigation()
  await openCloudDriveUrl(navigation.url)
}

export async function openCloudDriveUrl(url: string): Promise<void> {
  const parsedUrl = resolveCloudDriveUrl(url, window.location.origin)

  if (window.electronAPI?.openExternal) {
    const result = await window.electronAPI.openExternal(parsedUrl.toString())
    if (!result.success) {
      throw new Error(result.error || '无法打开共享云盘。')
    }
    return
  }

  openBrowserTab(parsedUrl.toString())
}

function openBrowserTab(url: string): void {
  // 先在点击事件的同步调用栈内创建标签页，避免异步 SSO 请求被浏览器当作弹窗拦截。
  const popup = window.open('', '_blank')
  if (!popup) {
    throw new Error('浏览器阻止了新窗口，请允许弹出窗口后重试。')
  }
  popup.opener = null
  popup.location.replace(url)
}

function readNavigation(response: unknown): CloudDriveNavigation {
  const item = response && typeof response === 'object' ? response as Record<string, unknown> : {}
  const url = typeof item.url === 'string' ? item.url.trim() : ''
  if (!url) {
    throw new Error('共享云盘地址尚未配置。')
  }
  return { url }
}

export function resolveCloudDriveUrl(url: string, currentOrigin: string): URL {
  const normalizedUrl = url.trim()
  if (!normalizedUrl) {
    throw new Error('共享云盘地址尚未配置。')
  }

  const hasAbsoluteProtocol = /^[a-z][a-z\d+.-]*:/i.test(normalizedUrl)
  const normalizedOrigin = currentOrigin.trim()
  if (!hasAbsoluteProtocol && !/^https?:\/\//i.test(normalizedOrigin)) {
    throw new Error('桌面端共享云盘入口必须配置为绝对 HTTP(S) 地址。')
  }

  let parsedUrl: URL
  try {
    parsedUrl = new URL(normalizedUrl, hasAbsoluteProtocol ? undefined : normalizedOrigin)
  } catch (error) {
    throw new Error('共享云盘地址格式无效。', { cause: error })
  }
  if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
    throw new Error('共享云盘地址协议不受支持。')
  }
  if (parsedUrl.username || parsedUrl.password) {
    throw new Error('共享云盘地址不能包含用户名或密码。')
  }
  return parsedUrl
}
