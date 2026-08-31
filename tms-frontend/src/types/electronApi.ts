export interface ElectronActionResult {
  success: boolean
  error?: string
  url?: string
  command?: string
  mode?: string
  alreadyOpen?: boolean
  alreadyRunning?: boolean
  browser?: string
  expectedVersion?: string
  missingPaths?: string[]
  port?: number
  profileDir?: string
  remote?: boolean
  version?: string
  versionMismatch?: boolean
  source?: string
  moduleUpdateError?: string
}

export interface ElectronIdentityRequest {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  path: string
  body?: unknown
  bodyBase64?: string
  contentType?: string
  responseType?: 'text' | 'base64'
  timeoutMs?: number
}

export interface ElectronIdentityResponse {
  ok: boolean
  status: number
  statusText: string
  headers: Record<string, string>
  bodyText: string
  bodyBase64?: string
  errorCode?: string
  message?: string
}

export interface ElectronNotificationSignal {
  notificationId: string
  occurredAt: string
}

export interface ElectronDesktopNotificationRequest {
  title: string
  body: string
  actionPath?: string
}

export interface ElectronIpcActionResult {
  success: boolean
  errorCode?: string
  message?: string
}

export interface ElectronBackendJsonRequest {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  path: string
  body?: unknown
  timeoutMs?: number
  ifMatch?: string
}

export type ElectronBackendJsonResponse = ElectronIdentityResponse

export interface ElectronBackendMultipartFieldPart {
  kind: 'field'
  name: string
  value: string
}

export interface ElectronBackendMultipartFilePart {
  kind: 'file'
  name: string
  fileIndex: number
  filename: string
  contentType: string
  size: number
  readChunk(maximumBytes?: number): Promise<ArrayBuffer | null>
}

export type ElectronBackendMultipartPart =
  | ElectronBackendMultipartFieldPart
  | ElectronBackendMultipartFilePart

export interface ElectronBackendMultipartRequest {
  method: 'POST'
  path: string
  parts: ElectronBackendMultipartPart[]
  uploadIdleTimeoutMs?: number
  processingTimeoutMs?: number
  abortPromise?: Promise<void>
  onProgress?(percentage: number): void
}

export interface ElectronBackendBlobRequest {
  method: 'GET'
  path: string
  body?: unknown
  idleTimeoutMs?: number
  abortPromise?: Promise<void>
  onProgress?(percentage: number): void
}

export interface ElectronBackendFileDownloadRequest {
  method?: 'GET' | 'POST'
  path: string
  body?: unknown
  fallbackFilename?: string
  idleTimeoutMs?: number
  abortPromise?: Promise<void>
  onProgress?(percentage: number): void
}

export interface ElectronBackendBinaryResponse extends ElectronIdentityResponse {
  body?: ArrayBuffer
  byteLength?: number
  filename?: string
}

export interface LaunchAutomationAppOptions {
  forceUpdate?: boolean
  automationModuleManifestUrl?: string
}

export interface DirectorySelectionResult {
  success: boolean
  canceled?: boolean
  path?: string
  error?: string
}

export interface ExternalModuleInfo {
  id: string
  name: string
  description: string
  available: boolean
  path?: string
  executablePath?: string
}

export interface BrowserPluginInfo {
  id: string
  name: string
  description: string
  provider?: string
  category: string
  version?: string
  available: boolean
  browserAvailable: boolean
  previewOnly?: boolean
  targetUrl?: string
  matchPatterns: string[]
}

export interface AutomationAppInfo {
  id: string
  name: string
  description: string
  provider?: string
  category?: string
  version?: string
  requiredHelperVersion?: string
  available: boolean
  running: boolean
  port?: number
  url: string
  source?: string
  moduleSource?: string
  packageSha256?: string
  moduleUpdatedAt?: string
}

export interface DiagnosticEvent {
  module?: string
  action: string
  payload?: unknown
}

export interface RunObserverContextResult {
  success: boolean
  instanceId?: string
  helperVersion?: string
  errorCode?: string
}

export interface RunDiagnosticCollectionInput {
  runId: string
  attemptId: string
  moduleId: string
  trigger: 'failed' | 'partial' | 'interrupted' | 'manual'
  steps?: Array<Record<string, unknown>>
  artifacts?: Array<Record<string, unknown>>
  error?: Record<string, unknown>
  context?: Record<string, unknown>
}

export interface RunDiagnosticCollectionResult extends RunObserverContextResult {
  bundle?: Record<string, unknown>
  message?: string
}

export interface AppVersionInfo {
  version: string
  isPackaged: boolean
}

export interface UpdateInfo {
  version: string
  releaseName?: string
  releaseDate?: string
  releaseNotes?: unknown
}

export interface UpdateChangelog {
  version: string
  date?: string
  added: string[]
  improved: string[]
  fixed: string[]
}

export interface ManualDownloadInfo {
  type: 'windows-x64-unpacked'
  label: string
  version: string
  url: string
  sha512?: string
  size?: number
}

export interface UpdateProgress {
  percent: number
  transferred?: number
  total?: number
  bytesPerSecond?: number
}

export type UpdateStatusCode =
  | 'idle'
  | 'checking'
  | 'not-available'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'installing'
  | 'error'
  | 'unsupported'
  | 'not-configured'

export interface UpdateStatus {
  status: UpdateStatusCode
  currentVersion: string
  isPackaged: boolean
  feedUrl: string
  feedUrlSource: string
  updateAvailable: boolean
  checking: boolean
  downloading: boolean
  downloaded: boolean
  updateInfo: UpdateInfo | null
  manualDownload: ManualDownloadInfo | null
  changelog: UpdateChangelog | null
  progress: UpdateProgress | null
  error: string | null
}

export interface UpdateActionResult {
  success: boolean
  error?: string
  url?: string
  status: UpdateStatus
}

export interface ElectronApi {
  identityRequest?(request: ElectronIdentityRequest): Promise<ElectronIdentityResponse>
  clearIdentitySession?(): Promise<{ success: boolean; errorCode?: string }>
  startNotificationStream?(): Promise<ElectronIpcActionResult>
  stopNotificationStream?(): Promise<ElectronIpcActionResult>
  onNotificationSignal?(callback: (signal: ElectronNotificationSignal) => void): () => void
  showDesktopNotification?(request: ElectronDesktopNotificationRequest): Promise<ElectronIpcActionResult>
  onAppNavigate?(callback: (path: string) => void): () => void
  backendJsonRequest?(request: ElectronBackendJsonRequest): Promise<ElectronBackendJsonResponse>
  backendMultipartRequest?(request: ElectronBackendMultipartRequest): Promise<ElectronBackendBinaryResponse>
  backendBlobRequest?(request: ElectronBackendBlobRequest): Promise<ElectronBackendBinaryResponse>
  backendFileDownload?(request: ElectronBackendFileDownloadRequest): Promise<ElectronBackendBinaryResponse>
  getRemoteBackendUrl?(): Promise<string>
  getBackendUrl(): Promise<string>
  startBackendServer(): Promise<ElectronActionResult>
  getAppVersion(): Promise<AppVersionInfo>
  getUpdateStatus(): Promise<UpdateStatus>
  checkForUpdates(): Promise<UpdateActionResult>
  downloadUpdate(): Promise<UpdateActionResult>
  installUpdate(): Promise<UpdateActionResult>
  openManualDownload(): Promise<UpdateActionResult>
  onUpdateStatus(callback: (status: UpdateStatus) => void): () => void
  openExternal(url: string): Promise<ElectronActionResult>
  recordDiagnosticEvent(event: DiagnosticEvent): Promise<ElectronActionResult>
  getRunObserverContext?(): Promise<RunObserverContextResult>
  collectRunDiagnostic?(input: RunDiagnosticCollectionInput): Promise<RunDiagnosticCollectionResult>
  listPendingRunDiagnostics?(limit?: number): Promise<Array<Record<string, unknown>>>
  acknowledgeRunDiagnostic?(bundleId: string): Promise<ElectronIpcActionResult>
  exportDiagnosticsPackage(): Promise<ElectronActionResult>
  getExternalModules(): Promise<ExternalModuleInfo[]>
  launchExternalModule(moduleId: string): Promise<ElectronActionResult>
  getBrowserPlugins(): Promise<BrowserPluginInfo[]>
  launchBrowserPlugin(pluginId: string): Promise<ElectronActionResult>
  getAutomationApps(): Promise<AutomationAppInfo[]>
  launchAutomationApp(appId: string, options?: LaunchAutomationAppOptions): Promise<ElectronActionResult>
  cancelAutomationRun?(appId: string, runId: string): Promise<ElectronActionResult>
  stopAutomationApp(appId: string): Promise<ElectronActionResult>
  getAutomationBrowserMode?(): Promise<'local' | 'embedded' | 'embedded_if_available' | string>
  listAutomationBrowsers?(): Promise<unknown[]>
  createAutomationBrowser?(request?: Record<string, unknown>): Promise<{
    automationId?: string
    cdpUrl?: string
    partition?: string
    profile?: {
      mode?: string
      profileId?: string
    }
    profileId?: string
    profileMode?: string
    runId?: string
    sessionId?: string
    tabId?: string
    title?: string
    url?: string
  }>
  revealAutomationBrowser?(sessionId: string): Promise<unknown>
  closeAutomationBrowser?(sessionId: string, options?: { reason?: string }): Promise<unknown>
  closeAutomationBrowsers?(filter?: {
    excludeSessionIds?: string[]
    reason?: string
    statuses?: string[]
    terminalOnly?: boolean
  }): Promise<unknown[]>
  selectDirectory?(options?: { title?: string; defaultPath?: string }): Promise<DirectorySelectionResult>
  launchAdidasMaterialCollector(): Promise<ElectronActionResult>
}

declare global {
  interface Window {
    electronAPI?: ElectronApi
  }
}
