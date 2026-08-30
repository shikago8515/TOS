import { requestBackendJson } from '../../shared/api/backendClient'

const retentionBasePath = '/api/download-center/retention'

export interface DownloadCenterRetentionSettings {
  enabled: boolean
  retentionDays: number
  scanIntervalSeconds: number
  batchSize: number
  dryRun: boolean
}

export interface DownloadCenterRetentionPreview {
  eligibleActivityCount: number
  eligibleBatchCount: number
  eligibleFileCount: number
  releasableBytes: number
}

export interface DownloadCenterRetentionRun {
  run_id?: string
  runId?: string
  trigger_type?: string
  triggered_by?: string
  status: string
  dry_run?: boolean | number
  retention_days?: number
  cutoff_at?: string
  eligible_activity_count?: number
  eligible_batch_count?: number
  deleted_activity_count?: number
  deleted_batch_count?: number
  deleted_file_count?: number
  cleanup_queued_count?: number
  releasable_bytes?: number
  error_message?: string
  started_at?: string
  finished_at?: string
}

export interface DownloadCenterRetentionStatus {
  settings: DownloadCenterRetentionSettings
  preview: DownloadCenterRetentionPreview
  lastRun?: DownloadCenterRetentionRun | null
  cleanupQueue?: {
    pending_count?: number
    failed_count?: number
    oldest_pending_at?: string | null
  }
}

export interface DownloadCenterRetentionResult {
  status: string
  runId?: string
  preview?: DownloadCenterRetentionPreview
  deletedActivityCount?: number
  deletedBatchCount?: number
  deletedFileCount?: number
  cleanupQueuedCount?: number
}

export async function fetchDownloadCenterRetentionStatus(): Promise<DownloadCenterRetentionStatus> {
  return requestBackendJson<DownloadCenterRetentionStatus>({
    path: `${retentionBasePath}/status`,
    backendTarget: 'remote',
  })
}

export async function fetchDownloadCenterRetentionPreview(): Promise<
  Pick<DownloadCenterRetentionStatus, 'settings' | 'preview'>
> {
  return requestBackendJson<Pick<DownloadCenterRetentionStatus, 'settings' | 'preview'>>({
    path: `${retentionBasePath}/preview`,
    backendTarget: 'remote',
  })
}

export async function updateDownloadCenterRetentionSettings(
  settings: DownloadCenterRetentionSettings,
): Promise<{ settings: DownloadCenterRetentionSettings }> {
  return requestBackendJson<{ settings: DownloadCenterRetentionSettings }>({
    method: 'PUT',
    path: `${retentionBasePath}/settings`,
    body: settings,
    backendTarget: 'remote',
  })
}

export async function runDownloadCenterRetentionNow(): Promise<DownloadCenterRetentionResult> {
  return requestBackendJson<DownloadCenterRetentionResult>({
    method: 'POST',
    path: `${retentionBasePath}/run`,
    backendTarget: 'remote',
  })
}
