import { buildBackendDownloadUrl } from '../../shared/api/backendClient'
import type { AutomationRunFileRecord } from './webAutomationApi'

export async function buildPersistedAutomationRunFileUrlMap(
  files: readonly Pick<AutomationRunFileRecord, 'downloadPath' | 'fileRole'>[],
  options: { backendBaseUrl?: string } = {},
): Promise<Record<string, string>> {
  const urlsByRole: Record<string, string> = {}

  for (const file of files) {
    const fileRole = String(file.fileRole || '').trim()
    const downloadPath = String(file.downloadPath || '').trim()
    if (!fileRole || !downloadPath) continue

    try {
      urlsByRole[fileRole] = await buildBackendDownloadUrl(
        downloadPath,
        'default',
        options.backendBaseUrl,
      )
    } catch {
      // 归档地址解析失败不能覆盖仍可用的本机 executor 地址，也不能改变任务完成状态。
    }
  }

  return urlsByRole
}
