import type {
  AutomationAppInfo,
  DiagnosticEvent,
  ElectronActionResult,
} from '../../types/electronApi'
import {
  buildBackendDownloadUrl,
  getBackendBaseUrl,
  openUrlAsBrowserDownload,
  postFormData,
  readResponseMessage,
  requestBackendJson,
  type BackendTarget,
} from '../../shared/api/backendClient'
import {
  collectExecutorActiveRuns,
  safeParseExecutorJson,
  toLocalExecutorRun,
  type JsonRecord,
  type LocalExecutorRun,
} from './automationExecutorResponse'
import { attachAutomationBrowserContext } from './automationBrowserContext'
import {
  recordRunFinishedFailOpen,
  recordRunStartedFailOpen,
} from '../../shared/observability/runObserverBridge'

const moduleName = 'web-automation'
const launcherBaseUrl = 'http://127.0.0.1:3210'
const launcherProtocolUrl = 'tos://automation/launcher/start'
const launcherModuleSyncProtocolUrl = 'tos://automation/modules/sync-all'
const defaultAutomationHelperDownloadPath = '/api/system/config/automation-helper/download'
const automationModuleManifestPath = '/api/system/config/automation-modules'
const localHealthProbeTimeoutMs = 2500
const localLauncherProbeTimeoutMs = 1200
const localLauncherRequestTimeoutMs = 15000
const localLauncherModuleSyncTimeoutMs = 300000
const localLauncherStartTimeoutMs = 90000
// Template management is served by the desktop/local backend. In hybrid Vite
// mode a remote target sends the browser directly to 56130, where localhost
// has neither the server session nor an allowed CORS origin. The local target
// is 127.0.0.1 in development and the same-origin desktop-api route in TOS.
const automationTemplateBackendTarget = 'local'
export const minimumAutomationHelperVersion = '1.0.0-beta.3.4'

export interface AutomationWorkbookPreflightResult {
  ok: boolean
  preflightOnly?: boolean
  message?: string
  validation?: {
    automationId?: string
    errorCount?: number
    invoiceCount?: number
    rowCount?: number
    requiredFields?: string[]
  }
}

export interface AutomationWorkbookPreflightInput {
  automationId: string
  executorUrl: string
  fileBase64: string
  fileName: string
  token: string
}

export interface InfornexusAutoAddManualSessionSummary {
  manualSessionId: string
  startedAt?: string
  autoAddSearchUrl?: string
  finalUrl?: string
  title?: string
}

export interface InforNexusDesktopBridgeHostRegistration {
  browser?: string
  scope?: string
  key?: string
  registered?: boolean
}

export interface InforNexusDesktopBridgeHealth {
  extensionId?: string
  extensionPath?: string
  extensionInstalledForAutomation?: boolean
  nativeHostName?: string
  nativeHostRegistered?: boolean
  nativeHosts?: InforNexusDesktopBridgeHostRegistration[]
  browser?: string
  channel?: string
}

export interface LocalExecutorHealth {
  ok: boolean
  starting?: boolean
  code?: string
  message?: string
  appId?: string
  requestedAppId?: string
  runningAppId?: string
  port?: number
  url?: string
  version?: string
  helperVersion?: string
  busy?: boolean
  activeRun?: LocalExecutorRun | unknown
  activeRuns?: Array<LocalExecutorRun | unknown>
  activeRunCount?: number
  lastRun?: LocalExecutorRun | unknown
  recentRuns?: Array<LocalExecutorRun | unknown>
  runQueue?: {
    active?: unknown[]
    activeCount?: number
    queued?: unknown[]
    queuedCount?: number
    keys?: string[]
  }
  manualSession?: InfornexusAutoAddManualSessionSummary | null
  manualSessions?: InfornexusAutoAddManualSessionSummary[]
  manualSessionCount?: number
  dataDir?: string
  runtimeConfigPath?: string
  runtimeSecretPath?: string
  desktopBridge?: InforNexusDesktopBridgeHealth
  capabilities?: Record<string, unknown>
  config?: Record<string, unknown>
}

export function isLocalExecutorBusy(health: LocalExecutorHealth | null | undefined): boolean {
  const activeRunCount = Number(health?.activeRunCount || 0)
  const queueActiveCount = Number(health?.runQueue?.activeCount || 0)
  const queueQueuedCount = Number(health?.runQueue?.queuedCount || 0)
  return Boolean(
    health?.busy
      || health?.activeRun
      || (Array.isArray(health?.activeRuns) && health.activeRuns.length > 0)
      || (Number.isFinite(activeRunCount) && activeRunCount > 0)
      || (Array.isArray(health?.runQueue?.active) && health.runQueue.active.length > 0)
      || (Array.isArray(health?.runQueue?.queued) && health.runQueue.queued.length > 0)
      || (Number.isFinite(queueActiveCount) && queueActiveCount > 0)
      || (Number.isFinite(queueQueuedCount) && queueQueuedCount > 0)
  )
}

export function getInforNexusDesktopBridgeWarning(health: LocalExecutorHealth | null | undefined): string {
  const bridge = health?.desktopBridge
  if (!health?.ok || !bridge) return ''

  if (bridge.extensionInstalledForAutomation === false) {
    return 'Infor Nexus Print-Scan-Ship 浏览器扩展未加载，请更新 TOS 自动化助手后重启执行器。'
  }

  if (bridge.nativeHostRegistered === false) {
    return 'Infor Nexus Desktop Utility 未安装或未注册。请登录 Infor Nexus，在 Home > Resources 下载并安装 Desktop Utility，启动后重启 TOS 自动化助手，或在 Print-Scan-Ship 左下角点击 Reconnect to Desktop。'
  }

  return ''
}

export function collectLocalExecutorActiveRuns(health: LocalExecutorHealth | null | undefined): LocalExecutorRun[] {
  const runs = collectExecutorActiveRuns(health)
  if (Array.isArray(health?.runQueue?.active)) {
    for (const item of health.runQueue.active) {
      const run = toLocalExecutorRun(item)
      if (run) runs.push(run)
    }
  }
  if (Array.isArray(health?.runQueue?.queued)) {
    for (const item of health.runQueue.queued) {
      const run = toLocalExecutorRun(item)
      if (run) runs.push(run)
    }
  }
  return runs
}

export function findLocalExecutorActiveRun(
  health: LocalExecutorHealth | null | undefined,
  matcher: (run: LocalExecutorRun) => boolean,
): LocalExecutorRun | null {
  return collectLocalExecutorActiveRuns(health).find(matcher) || null
}

export interface LocalAutomationLauncherHealth {
  ok: boolean
  version?: string
  helperVersion?: string
  host?: string
  port?: number
  pid?: number
}

export interface LocalAutomationModuleSyncItem {
  id?: string
  name?: string
  status?: string
  selectedVersion?: string
  selectedSource?: string
  remoteVersion?: string
  installedVersion?: string
  runningVersion?: string
  pendingRestart?: boolean
  runningBusy?: boolean
  requiredHelperVersion?: string
  helperVersion?: string
  code?: string
  reason?: string
  message?: string
  error?: string
}

export interface LocalAutomationModuleSyncResult {
  ok?: boolean
  enabled?: boolean
  running?: boolean
  checked?: number
  installed?: number
  upToDate?: number
  skipped?: number
  blocked?: number
  failed?: number
  pendingRestart?: number
  startedAt?: string
  finishedAt?: string
  manifestUrl?: string
  error?: string
  skippedReason?: string
  modules?: LocalAutomationModuleSyncItem[]
  pendingRestarts?: LocalAutomationModuleSyncItem[]
}

export function formatAutomationModuleSyncError(
  payload: unknown,
  statusCode?: number,
): string {
  if (payload && typeof payload === 'object') {
    const result = payload as LocalAutomationModuleSyncResult & { message?: string }
    if (typeof result.message === 'string' && result.message.trim()) {
      return result.message.trim()
    }
    if (typeof result.error === 'string' && result.error.trim()) {
      return result.error.trim()
    }

    const failures = Array.isArray(result.modules)
      ? result.modules.filter((item) => item?.status === 'failed' || item?.status === 'blocked')
      : []
    if (failures.length > 0) {
      const details = failures.slice(0, 4).map((item) => {
        const moduleName = String(item.name || item.id || '未知模块').trim()
        const reason = String(item.error || item.message || item.reason || item.code || '未返回具体原因').trim()
        const versionText = item.remoteVersion ? `（远程版本 ${item.remoteVersion}）` : ''
        return `${moduleName}${versionText}：${reason}`
      })
      const remaining = failures.length > details.length ? `；另有 ${failures.length - details.length} 个模块失败` : ''
      return `自动化模块热更新失败：${details.join('；')}${remaining}`
    }
  }

  return statusCode
    ? `本机自动化助手请求失败（HTTP ${statusCode}），请打开 http://127.0.0.1:3210/api/modules/sync-status 查看具体模块错误。`
    : '自动化模块热更新失败，未返回具体原因。'
}

export interface LaunchAutomationConsoleOptions {
  forceUpdate?: boolean
  automationModuleManifestUrl?: string
}

export function getAutomationExecutorStatusMessage(
  health: LocalExecutorHealth | null | undefined,
): string {
  if (health?.ok !== false) return ''

  const message = String(health.message || '').trim()
  if (message) return message
  return health.starting ? '执行器正在启动，请稍等。' : '执行器尚未启动。'
}

export interface ExecutorCredentials {
  ok: boolean
  hasStoredCredentials: boolean
  credentialStatus?: 'missing' | 'ready' | 'unreadable'
  passwordAvailable?: boolean
  username: string
  automationId?: string
  sourceAutomationId?: string
  accountKey?: string
  createdAt?: string
  updatedAt?: string
  createdAtBeijing?: string
  updatedAtBeijing?: string
}

export interface ExecutorCredentialOption {
  automationId?: string
  sourceAutomationId?: string
  accountKey: string
  hasStoredCredentials: boolean
  credentialStatus?: 'missing' | 'ready' | 'unreadable'
  passwordAvailable?: boolean
  username: string
  createdAt?: string
  updatedAt?: string
  createdAtBeijing?: string
  updatedAtBeijing?: string
}

export interface ResolvedAutomationCredentials {
  ok: boolean
  automationId: string
  accountKey: string
  username: string
  password: string
}

export interface AutomationTemplate {
  id: number
  moduleId: string
  templateKey: string
  displayName: string
  originalFilename: string
  contentType: string
  fileSize: number
  sha256: string
  isActive?: boolean
  downloadPath: string
  createdAt?: string
  updatedAt?: string
  createdAtBeijing?: string
  updatedAtBeijing?: string
}

export interface AutomationRunRecord {
  runId: string
  automationId: string
  moduleId: string
  runName: string
  status: string
  message: string
  result?: unknown
  startedAt?: string
  finishedAt?: string
  createdAt?: string
  updatedAt?: string
  startedAtBeijing?: string
  finishedAtBeijing?: string
  createdAtBeijing?: string
  updatedAtBeijing?: string
  durationSeconds?: number | null
}

export interface AutomationRunFileRecord {
  id: number
  runId: string
  fileRole: string
  bucket: string
  objectKey: string
  originalFilename: string
  contentType: string
  fileSize: number
  sha256: string
  createdAt: string
  createdAtBeijing?: string
  downloadPath: string
}

export interface AutomationRunFileInput {
  url: string
  fileName: string
  fileRole: string
  contentType?: string
  contentBase64?: string
}

export interface PackingListCheckpointItem {
  no: string
  itemKey?: string
  key?: string
  kind?: 'po' | 'equipment' | string
  label?: string
  poNo?: string
  rowIndex?: number
  changeEquipmentId?: string
  poNos?: string[]
  status: string
  message?: string
  result?: JsonRecord
  poNumbers?: string[]
  successfulPoNumber?: string
  downloadedFilePath?: string
  storedFiles?: Array<{
    id?: number | null
    fileRole?: string
    originalFilename?: string
    downloadPath?: string
  }>
}

export interface AutomationStoredFileDownloadRef {
  id?: number | null
  fileRole?: string
  originalFilename?: string
  downloadPath?: string
}

export interface PackingListCheckpoint {
  status?: string
  message?: string
  runId?: string
  attemptId?: string
  totalCount?: number
  completedCount?: number
  failedCount?: number
  pendingCount?: number
  items?: PackingListCheckpointItem[]
  groupResults?: JsonRecord[]
  result?: JsonRecord | null
  storedFiles?: AutomationStoredFileDownloadRef[]
}

export interface PackingListBatchRecord {
  batchId: string
  automationId: string
  moduleId: string
  runId: string
  batchName: string
  status: string
  message: string
  sourceFileName: string
  sourceFileSha256: string
  sourceFile?: {
    originalFilename?: string
    contentType?: string
    fileSize?: number
    sha256?: string
    downloadPath?: string
    sourceType?: string
    sourceMode?: string
    manualPoNumbers?: string[]
    reportDateFrom?: string
    reportDateTo?: string
    dateFilterMode?: 'after' | 'range'
    inspectors?: string[]
    factories?: Array<{ id?: string; code?: string; domainId?: string; refNo?: string; name?: string }>
    filterFields?: Record<string, { fieldId?: string; label?: string; type?: string }>
  }
  sourceMode?: string
  reportDateFrom?: string
  reportDateTo?: string
  dateFilterMode?: 'after' | 'range'
  inspectors?: string[]
  factories?: Array<{ id?: string; code?: string; domainId?: string; refNo?: string; name?: string }>
  filterFields?: Record<string, { fieldId?: string; label?: string; type?: string }>
  totalCount: number
  completedCount: number
  failedCount: number
  pendingCount: number
  checkpoint: PackingListCheckpoint
  bucket: string
  objectPrefix: string
  resumable: boolean
  createdAt?: string
  updatedAt?: string
  createdAtBeijing?: string
  updatedAtBeijing?: string
}

export interface PackingListBatchAttempt {
  attemptId: string
  batchId: string
  runId: string
  mode: string
  status: string
  message: string
  startedAt?: string
  finishedAt?: string
  createdAt?: string
  updatedAt?: string
  startedAtBeijing?: string
  finishedAtBeijing?: string
  createdAtBeijing?: string
  updatedAtBeijing?: string
  checkpointToken?: string
  checkpointPath?: string
  checkpointTokenExpiresAt?: string
}

export interface AutomationScheduledRunRegistration {
  backendBaseUrl: string
  scheduleId: string
  startPath: string
  capabilityToken: string
  capabilityExpiresAt: string
  requireVisibleBrowser: boolean
}

export type AutomationHelperPanelOpenResult =
  | { status: 'opened'; message: string }
  | { status: 'not-running' | 'unsupported' | 'error'; message: string }

export interface InfornexusAutoAddSearchOpenRequest {
  appId?: string
  baseUrl: string
  runId?: string
  token: string
  username: string
  password: string
  headless?: boolean
}

export interface InfornexusAutoAddSearchOpenResult {
  ok: boolean
  loginSuccess: boolean
  searchOpened: boolean
  manualSessionId: string
  autoAddSearchUrl: string
  finalUrl: string
  title: string
  message: string
  generatedAt: string
}

export function hasElectronAutomationSupport(): boolean {
  return Boolean(window.electronAPI?.getAutomationApps)
}

export function primeLocalAutomationLauncherBoot(): void {
  if (window.electronAPI?.launchAutomationApp) {
    return
  }
  triggerAutomationProtocol(launcherProtocolUrl)
}

export function requestLocalAutomationModuleHotUpdateViaProtocol(): void {
  triggerAutomationProtocol(launcherModuleSyncProtocolUrl)
}

export function getAutomationHelperDownloadUrl(): string {
  const configuredUrl = import.meta.env.VITE_AUTOMATION_HELPER_DOWNLOAD_URL
  return typeof configuredUrl === 'string' && configuredUrl.trim()
    ? configuredUrl.trim()
    : defaultAutomationHelperDownloadPath
}

export async function resolveAutomationHelperDownloadUrl(): Promise<string> {
  const configuredUrl = getAutomationHelperDownloadUrl()
  return configuredUrl.startsWith('/api/')
    ? buildBackendDownloadUrl(configuredUrl, 'remote')
    : configuredUrl
}

export async function openAutomationHelperDownload(): Promise<void> {
  const downloadUrl = await resolveAutomationHelperDownloadUrl()
  openUrlAsBrowserDownload(downloadUrl, 'TOS-Automation-Helper-Setup.exe')
}

export async function resolveAutomationModuleManifestUrl(): Promise<string> {
  const configuredUrl = await buildBackendDownloadUrl(automationModuleManifestPath, 'remote')
  return normalizeAutomationModuleManifestUrl(resolveBrowserAbsoluteUrl(configuredUrl))
}

function normalizeAutomationModuleManifestUrl(value: string): string {
  try {
    const parsed = new URL(value)
    const pathname = parsed.pathname.replace(/\/+$/, '') || '/'
    const desktopProxyPath = `/tos/desktop-api${automationModuleManifestPath}`
    if (pathname !== automationModuleManifestPath && pathname !== desktopProxyPath) {
      return value
    }

    // Released helper shells intentionally accept only the canonical manifest
    // path. The browser-facing reverse proxy exposes the same endpoint under
    // /tos/desktop-api, so normalize that trusted alias before crossing the
    // local launcher security boundary.
    parsed.pathname = automationModuleManifestPath
    parsed.search = ''
    parsed.hash = ''
    return parsed.toString()
  } catch {
    return value
  }
}

function resolveBrowserAbsoluteUrl(url: string): string {
  const browserLocation = window.location
  const baseHref = browserLocation?.href
    || (browserLocation?.origin ? `${browserLocation.origin}/` : '')
    || 'http://127.0.0.1/'

  try {
    return new URL(url, baseHref).toString()
  } catch {
    return url
  }
}

export async function openAutomationHelperPanel(): Promise<AutomationHelperPanelOpenResult> {
  const status = await probeAutomationHelperUpdatePanel()
  if (status === 'available') {
    window.open(`${launcherBaseUrl}/`, '_blank', 'noopener')
    return {
      status: 'opened',
      message: '已打开本机自动化助手更新面板。',
    }
  }

  if (status === 'unsupported') {
    return {
      status: 'unsupported',
      message: '本机小助手版本过旧，暂不支持更新面板。请先下载安装最新版小助手后再打开。',
    }
  }

  return {
    status: 'not-running',
    message: '未检测到正在运行的本机自动化助手。请先安装并启动最新版小助手，再打开更新面板。',
  }
}

export async function fetchAutomationApps(): Promise<AutomationAppInfo[]> {
  if (window.electronAPI?.getAutomationApps) {
    return window.electronAPI.getAutomationApps()
  }

  const payload = await requestLauncherJson<{ apps?: AutomationAppInfo[] }>('GET', '/api/apps')
  return Array.isArray(payload.apps) ? payload.apps : []
}

export async function launchAutomationConsole(
  appId: string,
  options: LaunchAutomationConsoleOptions = {},
): Promise<ElectronActionResult> {
  const forceUpdate = options.forceUpdate === true
  const automationModuleManifestUrl = typeof options.automationModuleManifestUrl === 'string'
    && options.automationModuleManifestUrl.trim()
    ? options.automationModuleManifestUrl.trim()
    : await resolveAutomationModuleManifestUrl()
  const launcherOptions = { forceUpdate, automationModuleManifestUrl }
  await recordWebAutomationEvent('launch-start', { appId, forceUpdate, automationModuleManifestUrl })

  let result: ElectronActionResult
  if (window.electronAPI?.launchAutomationApp) {
    result = await window.electronAPI.launchAutomationApp(appId, launcherOptions)
  } else {
    await ensureLocalAutomationLauncher()
    result = await requestLauncherJson<ElectronActionResult>(
      'POST',
      `/api/apps/${encodeURIComponent(appId)}/start`,
      launcherOptions,
      localLauncherStartTimeoutMs,
    )
  }

  if (!result.success && result.error) {
    result = {
      ...result,
      error: formatAutomationLauncherErrorMessage(result.error, appId),
    }
  }

  await recordWebAutomationEvent(result.success ? 'launch-success' : 'launch-failure', {
    appId,
    forceUpdate,
    result,
  })
  return result
}

export async function openInfornexusAutoAddSearchPage(
  request: InfornexusAutoAddSearchOpenRequest,
): Promise<InfornexusAutoAddSearchOpenResult> {
  const body = await attachAutomationBrowserContext({
    token: request.token,
    username: request.username,
    password: request.password,
    headless: Boolean(request.headless),
  }, {
    appId: request.appId,
    automationId: 'infornexus-auto-add',
    runId: request.runId,
    title: 'Infor Nexus Auto Add Search',
  })

  return requestExecutorJson<InfornexusAutoAddSearchOpenResult>(
    'POST',
    request.baseUrl,
    '/api/open-infornexus-auto-add-search',
    body,
    request.token,
    60000,
  )
}

export function formatAutomationLauncherErrorMessage(message: string, appId?: string): string {
  const rawMessage = String(message || '').trim()
  if (/Automation app proxy failed.*(ECONNRESET|socket hang up|ECONNABORTED)|read ECONNRESET|connection reset|socket hang up/i.test(rawMessage)) {
    return '执行器连接已中断：本机自动化执行器在处理请求时关闭了连接。常见原因是你点击了停止、执行器正在重启或热更新、自动化浏览器被关闭，或执行器进程异常退出。请等待右侧状态刷新；如果任务未完成，重新启动执行器后使用断点续跑继续未完成批次。'
  }

  if (/Unknown automation app:/i.test(rawMessage)) {
    const appLabel = appId === 'shipping-automation-demo' ? 'Shipping 执行器' : '对应执行器'
    return `本机自动化助手版本过旧或安装不完整，缺少 ${appLabel}。请安装最新 TOS 完整安装包或最新版小助手，重启小助手后再执行。`
  }

  return rawMessage
}

export async function stopAutomationConsole(appId: string): Promise<ElectronActionResult> {
  await recordWebAutomationEvent('stop-start', { appId })

  let result: ElectronActionResult
  if (window.electronAPI?.stopAutomationApp) {
    result = await window.electronAPI.stopAutomationApp(appId)
  } else {
    await ensureLocalAutomationLauncher()
    result = await requestLauncherJson<ElectronActionResult>('POST', `/api/apps/${encodeURIComponent(appId)}/stop`)
  }

  if (!result.success && result.error) {
    result = {
      ...result,
      error: formatAutomationLauncherErrorMessage(result.error, appId),
    }
  }

  await recordWebAutomationEvent(result.success ? 'stop-success' : 'stop-failure', {
    appId,
    result,
  })
  return result
}

export async function recordWebAutomationEvent(
  action: string,
  payload?: DiagnosticEvent['payload'],
): Promise<void> {
  try {
    await window.electronAPI?.recordDiagnosticEvent?.({
      module: moduleName,
      action,
      payload,
    })
  } catch {
    // Diagnostics must never block user actions.
  }
}

export async function probeLocalExecutorHealth(baseUrl: string): Promise<LocalExecutorHealth> {
  const normalizedUrl = String(baseUrl || '').replace(/\/+$/, '')
  const candidates = [`${normalizedUrl}/api/health`, `${normalizedUrl}/health`]
  let lastError: unknown = null

  // Both routes use the same local-launcher connection pool. Probe the legacy
  // route only on failure so concurrent long-running automations keep capacity.
  for (const url of candidates) {
    try {
      return await fetchExecutorHealthCandidate(url)
    } catch (error) {
      lastError = error
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Local executor did not respond.')
}

async function fetchExecutorHealthCandidate(url: string): Promise<LocalExecutorHealth> {
  const response = await fetchWithTimeout(url, { method: 'GET' }, localHealthProbeTimeoutMs)
  if (!response.ok) {
    throw new Error(`Health check returned HTTP ${response.status}.`)
  }

  const payload = await response.json().catch(() => ({}))
  return {
    ok: true,
    ...(payload && typeof payload === 'object'
      ? payload as Record<string, unknown>
      : {}),
  } as LocalExecutorHealth
}

function buildCredentialAccountQuery(accountKey?: string): string {
  const key = String(accountKey || '').trim()
  return key ? `?accountKey=${encodeURIComponent(key)}` : ''
}

export async function fetchExecutorCredentialOptions(
  automationId: string,
): Promise<ExecutorCredentialOption[]> {
  const payload = await requestBackendJson<{ accounts?: ExecutorCredentialOption[] }>({
    path: `/api/automation/credentials/${encodeURIComponent(automationId)}/accounts`,
  })
  return Array.isArray(payload.accounts) ? payload.accounts : []
}

export async function fetchExecutorCredentials(
  automationId: string,
  accountKey = 'default',
): Promise<ExecutorCredentials> {
  return requestBackendJson<ExecutorCredentials>({
    path: `/api/automation/credentials/${encodeURIComponent(automationId)}${buildCredentialAccountQuery(accountKey)}`,
  })
}

export async function saveExecutorCredentials(
  automationId: string,
  username: string,
  password: string,
  accountKey = 'default',
): Promise<ExecutorCredentials> {
  return requestBackendJson<ExecutorCredentials>({
    method: 'PUT',
    path: `/api/automation/credentials/${encodeURIComponent(automationId)}`,
    body: {
      username,
      password,
      accountKey,
    },
  })
}

export async function clearExecutorCredentials(
  automationId: string,
  accountKey = 'default',
): Promise<ExecutorCredentials> {
  return requestBackendJson<ExecutorCredentials>({
    method: 'DELETE',
    path: `/api/automation/credentials/${encodeURIComponent(automationId)}${buildCredentialAccountQuery(accountKey)}`,
  })
}

export async function resolveAutomationCredentials(
  automationId: string,
  accountKey = 'default',
): Promise<ResolvedAutomationCredentials> {
  return requestBackendJson<ResolvedAutomationCredentials>({
    method: 'POST',
    path: `/api/automation/credentials/${encodeURIComponent(automationId)}/resolve${buildCredentialAccountQuery(accountKey)}`,
  })
}

export async function fetchAutomationTemplates(moduleId: string): Promise<AutomationTemplate[]> {
  const payload = await requestBackendJson<{ templates?: AutomationTemplate[] }>({
    path: `/api/automation/templates?moduleId=${encodeURIComponent(moduleId)}`,
    backendTarget: automationTemplateBackendTarget,
  })
  return Array.isArray(payload.templates) ? payload.templates : []
}

export async function fetchAllAutomationTemplates(includeInactive = false): Promise<AutomationTemplate[]> {
  const payload = await requestBackendJson<{ templates?: AutomationTemplate[] }>({
    path: `/api/automation/templates?includeInactive=${includeInactive ? 'true' : 'false'}`,
    backendTarget: automationTemplateBackendTarget,
  })
  return Array.isArray(payload.templates) ? payload.templates : []
}

export async function uploadAutomationTemplate(input: {
  moduleId: string
  templateKey: string
  displayName: string
  file: File
}): Promise<AutomationTemplate> {
  const formData = new FormData()
  formData.append('module_id', input.moduleId)
  formData.append('template_key', input.templateKey || 'default')
  formData.append('display_name', input.displayName || input.file.name)
  formData.append('file', input.file)

  const payload = await postFormData<{ template?: AutomationTemplate }>({
    path: '/api/automation/templates',
    formData,
    backendTarget: automationTemplateBackendTarget,
  })
  if (!payload.template) {
    throw new Error('模板上传完成，但后端未返回模板记录。')
  }
  return payload.template
}

export async function updateAutomationTemplate(
  templateId: number,
  input: {
    moduleId?: string
    templateKey?: string
    displayName?: string
    isActive?: boolean
  },
): Promise<AutomationTemplate> {
  const payload = await requestBackendJson<{ template?: AutomationTemplate }>({
    method: 'PATCH',
    path: `/api/automation/templates/${encodeURIComponent(String(templateId))}`,
    body: input,
    backendTarget: automationTemplateBackendTarget,
  })
  if (!payload.template) {
    throw new Error('模板更新完成，但后端未返回模板记录。')
  }
  return payload.template
}

export async function deleteAutomationTemplate(templateId: number): Promise<void> {
  await requestBackendJson({
    method: 'DELETE',
    path: `/api/automation/templates/${encodeURIComponent(String(templateId))}`,
    backendTarget: automationTemplateBackendTarget,
  })
}

export async function buildAutomationTemplateDownloadUrl(template: AutomationTemplate): Promise<string> {
  return buildBackendDownloadUrl(template.downloadPath, automationTemplateBackendTarget)
}

export async function downloadAutomationTemplate(template: AutomationTemplate | null | undefined): Promise<void> {
  if (!template) {
    throw new Error('当前模块还没有配置 Excel 模板，请联系管理员上传模板后再下载。')
  }

  const url = await buildAutomationTemplateDownloadUrl(template)
  let response: Response
  try {
    response = await fetch(url, { method: 'GET' })
  } catch (_error) {
    throw new Error('无法连接后端服务，模板下载失败。请确认本地后端或服务器后端正在运行。')
  }

  const contentType = response.headers.get('content-type') || ''
  if (!response.ok || isTemplateErrorContentType(contentType)) {
    const rawText = await response.text().catch(() => '')
    throw new Error(readTemplateDownloadErrorMessage(rawText, response.status, template.downloadPath))
  }

  const blob = await response.blob()
  if (blob.size === 0) {
    throw new Error('模板文件为空，请联系管理员重新上传模板。')
  }

  const objectUrl = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = objectUrl
  anchor.rel = 'noopener'
  anchor.download = readTemplateDownloadFilename(response, template)
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(objectUrl)
}

export async function createAutomationRunRecord(
  automationId: string,
  sourceFile: File | null,
  runName = '',
  options: { backendBaseUrl?: string } = {},
): Promise<AutomationRunRecord | null> {
  const formData = new FormData()
  formData.append('automation_id', automationId)
  formData.append('module_id', automationId)
  formData.append('run_name', runName || automationId)
  formData.append('message', 'started')
  if (sourceFile) formData.append('source_file', sourceFile)

  const payload = await postFormData<{ run?: AutomationRunRecord }>({
    path: '/api/automation/runs',
    formData,
    baseUrl: options.backendBaseUrl,
  })
  const run = payload.run || null
  if (run) void recordRunStartedFailOpen(run, { backendBaseUrl: options.backendBaseUrl })
  return run
}

export async function createPackingListAutoDownloadBatch(input: {
  runId?: string
  batchName?: string
  sourceFile: File
  backendBaseUrl?: string
}): Promise<PackingListBatchRecord> {
  return createAutomationCheckpointBatch('packing-list-auto-download', input)
}

export async function preflightAutomationWorkbook(
  input: AutomationWorkbookPreflightInput,
): Promise<AutomationWorkbookPreflightResult> {
  const executorUrl = new URL(input.executorUrl)
  const payload = await requestExecutorJson<AutomationWorkbookPreflightResult>(
    'POST',
    executorUrl.origin,
    `${executorUrl.pathname}${executorUrl.search}`,
    {
      automationId: input.automationId,
      fileBase64: input.fileBase64,
      fileName: input.fileName,
      preflightOnly: true,
      token: input.token,
    },
    input.token,
    30000,
  )
  if (payload.ok !== true) {
    throw new Error(payload.message || 'Excel 前置校验未通过。')
  }
  return payload
}

export async function createAutomationCheckpointBatch(automationId: string, input: {
  runId?: string
  batchName?: string
  sourceFile: File
  backendBaseUrl?: string
}): Promise<PackingListBatchRecord> {
  const formData = new FormData()
  formData.append('run_id', input.runId || '')
  formData.append('batch_name', input.batchName || input.sourceFile.name)
  formData.append('source_file', input.sourceFile)

  const payload = await postFormData<{ batch?: PackingListBatchRecord }>({
    path: `/api/automation/${encodeURIComponent(automationId)}/batches`,
    formData,
    baseUrl: input.backendBaseUrl,
  })
  if (!payload.batch) {
    throw new Error('断点批次已创建，但后端未返回批次记录。')
  }
  return payload.batch
}

export async function fetchLatestPackingListAutoDownloadBatch(options: { backendBaseUrl?: string } = {}): Promise<PackingListBatchRecord | null> {
  return fetchLatestAutomationCheckpointBatch('packing-list-auto-download', options)
}

export async function fetchLatestAutomationCheckpointBatch(automationId: string, options: { backendBaseUrl?: string } = {}): Promise<PackingListBatchRecord | null> {
  const payload = await requestBackendJson<{ batch?: PackingListBatchRecord | null }>({
    path: `/api/automation/${encodeURIComponent(automationId)}/batches/latest`,
    baseUrl: options.backendBaseUrl,
  })
  return payload.batch || null
}

export async function fetchPackingListAutoDownloadBatches(limit = 20, options: { backendBaseUrl?: string } = {}): Promise<PackingListBatchRecord[]> {
  return fetchAutomationCheckpointBatches('packing-list-auto-download', limit, options)
}

export async function fetchAutomationCheckpointBatches(automationId: string, limit = 20, options: { backendBaseUrl?: string } = {}): Promise<PackingListBatchRecord[]> {
  const payload = await requestBackendJson<{ batches?: PackingListBatchRecord[] }>({
    path: `/api/automation/${encodeURIComponent(automationId)}/batches?limit=${encodeURIComponent(String(limit))}`,
    baseUrl: options.backendBaseUrl,
  })
  return Array.isArray(payload.batches) ? payload.batches : []
}

export async function fetchPackingListAutoDownloadBatch(batchId: string, options: { backendBaseUrl?: string } = {}): Promise<PackingListBatchRecord | null> {
  return fetchAutomationCheckpointBatch('packing-list-auto-download', batchId, options)
}

export async function fetchAutomationCheckpointBatch(automationId: string, batchId: string, options: { backendBaseUrl?: string } = {}): Promise<PackingListBatchRecord | null> {
  const payload = await requestBackendJson<{ batch?: PackingListBatchRecord | null }>({
    path: `/api/automation/${encodeURIComponent(automationId)}/batches/${encodeURIComponent(batchId)}`,
    baseUrl: options.backendBaseUrl,
  })
  return payload.batch || null
}

export async function createPackingListAutoDownloadAttempt(
  batchId: string,
  input: { runId?: string; mode?: string; backendBaseUrl?: string },
): Promise<PackingListBatchAttempt> {
  return createAutomationCheckpointAttempt('packing-list-auto-download', batchId, input)
}

export async function createAutomationCheckpointAttempt(
  automationId: string,
  batchId: string,
  input: { runId?: string; mode?: string; backendBaseUrl?: string },
): Promise<PackingListBatchAttempt> {
  const payload = await requestBackendJson<{ attempt?: PackingListBatchAttempt }>({
    method: 'POST',
    path: `/api/automation/${encodeURIComponent(automationId)}/batches/${encodeURIComponent(batchId)}/attempts`,
    body: {
      runId: input.runId || '',
      mode: input.mode || 'continue',
    },
    baseUrl: input.backendBaseUrl,
  })
  if (!payload.attempt) {
    throw new Error('断点续跑 attempt 创建失败。')
  }
  return payload.attempt
}

export async function interruptPackingListAutoDownloadBatch(
  batchId: string,
  input: { runId?: string; attemptId?: string; message?: string; backendBaseUrl?: string } = {},
): Promise<PackingListBatchRecord | null> {
  return interruptAutomationCheckpointBatch('packing-list-auto-download', batchId, input)
}

export async function interruptAutomationCheckpointBatch(
  automationId: string,
  batchId: string,
  input: { runId?: string; attemptId?: string; message?: string; backendBaseUrl?: string } = {},
): Promise<PackingListBatchRecord | null> {
  const payload = await requestBackendJson<{ batch?: PackingListBatchRecord | null }>({
    method: 'POST',
    path: `/api/automation/${encodeURIComponent(automationId)}/batches/${encodeURIComponent(batchId)}/interrupt`,
    body: {
      runId: input.runId || '',
      attemptId: input.attemptId || '',
      message: input.message || '',
    },
    baseUrl: input.backendBaseUrl,
  })
  return payload.batch || null
}

export async function downloadPackingListBatchSourceAsBase64(batch: PackingListBatchRecord, options: { backendBaseUrl?: string } = {}): Promise<{
  fileName: string
  fileBase64: string
}> {
  return downloadAutomationCheckpointBatchSourceAsBase64(batch, options)
}

export async function downloadAutomationCheckpointBatchSourceAsBase64(batch: PackingListBatchRecord, options: { backendBaseUrl?: string } = {}): Promise<{
  fileName: string
  fileBase64: string
}> {
  const downloadPath = batch.sourceFile?.downloadPath
  if (!downloadPath) {
    throw new Error('该断点批次没有源 Excel 文件，无法继续。')
  }
  const url = await buildBackendDownloadUrl(downloadPath, 'default', options.backendBaseUrl)
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`批次源 Excel 下载失败：HTTP ${response.status}`)
  }
  const blob = await response.blob()
  const fileBase64 = await blobToBase64(blob)
  return {
    fileName: batch.sourceFile?.originalFilename || batch.sourceFileName || 'packing-list.xlsx',
    fileBase64,
  }
}

export async function getLocalAutomationBackendBaseUrl(path = '/api/automation/runs'): Promise<string> {
  return getBackendBaseUrl('local', path)
}

export async function getPackingListAutoDownloadStorageBackendBaseUrl(): Promise<string> {
  return getAutomationCheckpointStorageBackendBaseUrl('packing-list-auto-download')
}

export async function getAutomationCheckpointStorageBackendBaseUrl(automationId: string): Promise<string> {
  const baseUrl = await getBackendBaseUrl('default', `/api/automation/${encodeURIComponent(automationId)}/batches`)
  const normalizedBaseUrl = baseUrl.replace(/\/+$/, '')
  if (/^https?:\/\//i.test(normalizedBaseUrl)) {
    return normalizedBaseUrl
  }

  const pageHref = typeof window !== 'undefined' ? String(window.location?.href || '') : ''
  if (!pageHref) {
    return normalizedBaseUrl
  }

  try {
    return new URL(normalizedBaseUrl, pageHref).toString().replace(/\/+$/, '')
  } catch {
    return normalizedBaseUrl
  }
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result || '')
      resolve(result.includes(',') ? result.split(',').pop() || '' : result)
    }
    reader.onerror = () => reject(reader.error || new Error('读取批次源 Excel 失败。'))
    reader.readAsDataURL(blob)
  })
}

export async function createAutomationScheduledRunRegistration(
  automationId: string,
  input: {
    scheduleId: string
    sourceFile: File
    backendBaseUrl?: string
  },
): Promise<AutomationScheduledRunRegistration> {
  const backendBaseUrl = input.backendBaseUrl
    || await getAutomationCheckpointStorageBackendBaseUrl(automationId)
  const sourceFileBase64 = await blobToBase64(input.sourceFile)
  const payload = await requestBackendJson<{
    scheduledRun?: {
      scheduleId?: string
      startPath?: string
      capabilityToken?: string
      capabilityExpiresAt?: string
    }
  }>({
    method: 'POST',
    path: `/api/automation/${encodeURIComponent(automationId)}/scheduled-run-capabilities`,
    body: {
      scheduleId: input.scheduleId,
      sourceFileName: input.sourceFile.name,
      sourceFileBase64,
    },
    baseUrl: backendBaseUrl,
  })
  const registration = payload.scheduledRun
  if (!registration?.startPath || !registration.capabilityToken) {
    throw new Error('北京后端没有返回定时任务执行能力。')
  }
  return {
    backendBaseUrl,
    scheduleId: String(registration.scheduleId || input.scheduleId),
    startPath: String(registration.startPath),
    capabilityToken: String(registration.capabilityToken),
    capabilityExpiresAt: String(registration.capabilityExpiresAt || ''),
    requireVisibleBrowser: true,
  }
}

export async function finishAutomationRunRecord(
  runId: string,
  status: string,
  message: string,
  result: unknown,
  resultFiles: AutomationRunFileInput[] = [],
  options: { backendBaseUrl?: string } = {},
): Promise<{ run?: AutomationRunRecord; files: AutomationRunFileRecord[]; warnings: string[] }> {
  const payload = await requestBackendJson<{
    run?: AutomationRunRecord
    files?: AutomationRunFileRecord[]
    analysisFiles?: AutomationRunFileRecord[]
    warnings?: string[]
  }>({
    method: 'PATCH',
    path: `/api/automation/runs/${encodeURIComponent(runId)}`,
    body: {
      status,
      message,
      result,
      resultFiles,
    },
    baseUrl: options.backendBaseUrl,
  })
  const response = {
    run: payload.run,
    files: Array.isArray(payload.files) ? payload.files : [],
    warnings: Array.isArray(payload.warnings) ? payload.warnings : [],
  }
  void recordRunFinishedFailOpen({
    run: payload.run || { runId },
    status,
    message,
    result,
    // Observer 只接受后端成功归档后返回的文件编号，不能使用本机 URL 或上传输入。
    resultFiles: Array.isArray(payload.analysisFiles) ? payload.analysisFiles : response.files,
    backendBaseUrl: options.backendBaseUrl,
  })
  return response
}

export async function downloadAutomationStoredFile(file: AutomationStoredFileDownloadRef, options: { backendBaseUrl?: string } = {}): Promise<void> {
  const downloadPath = String(file.downloadPath || '').trim()
  if (!downloadPath) {
    throw new Error('文件下载地址不存在，请刷新批次后再试。')
  }
  const url = await buildBackendDownloadUrl(downloadPath, 'default', options.backendBaseUrl)
  let response: Response
  try {
    response = await fetch(url, { method: 'GET' })
  } catch (_error) {
    throw new Error('无法连接后端服务，文件下载失败。请确认本地后端或服务器后端正在运行。')
  }

  if (!response.ok) {
    const rawText = await response.text().catch(() => '')
    throw new Error(readAutomationRunFileDownloadErrorMessage(rawText, response.status, downloadPath))
  }

  const blob = await response.blob()
  const objectUrl = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = objectUrl
  anchor.rel = 'noopener'
  anchor.download = readAutomationStoredFileDownloadFilename(response, file)
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(objectUrl)
}

export async function probeLocalAutomationLauncherHealth(): Promise<boolean> {
  return Boolean(await fetchLocalAutomationLauncherHealth())
}

export async function probeLocalAutomationLauncherHealthPayload(): Promise<LocalAutomationLauncherHealth | null> {
  return fetchLocalAutomationLauncherHealth()
}

export async function syncLocalAutomationModules(
  options: { forceUpdate?: boolean; automationModuleManifestUrl?: string } = {},
): Promise<LocalAutomationModuleSyncResult> {
  await ensureLocalAutomationLauncher()
  const automationModuleManifestUrl = typeof options.automationModuleManifestUrl === 'string'
    && options.automationModuleManifestUrl.trim()
    ? options.automationModuleManifestUrl.trim()
    : await resolveAutomationModuleManifestUrl()
  return requestLauncherJson<LocalAutomationModuleSyncResult>('POST', '/api/modules/sync-all', {
    forceUpdate: options.forceUpdate === true,
    automationModuleManifestUrl,
  }, localLauncherModuleSyncTimeoutMs)
}

export async function fetchLocalAutomationModuleSyncStatus(): Promise<LocalAutomationModuleSyncResult> {
  await ensureLocalAutomationLauncher()
  return requestLauncherJson<LocalAutomationModuleSyncResult>('GET', '/api/modules/sync-status')
}

async function ensureLocalAutomationLauncher(): Promise<void> {
  if (await isLauncherReachable()) {
    return
  }

  triggerAutomationProtocol(launcherProtocolUrl)
  const ready = await waitFor(async () => isLauncherReachable(), 12000, 500)
  if (!ready) {
    throw new Error('Local launcher is not ready. In source mode run `npm run launcher:register:dev`; in installed mode confirm TOS is installed and the tos:// protocol is registered.')
  }
}

async function isLauncherReachable(): Promise<boolean> {
  return Boolean(await fetchLocalAutomationLauncherHealth())
}

async function fetchLocalAutomationLauncherHealth(): Promise<LocalAutomationLauncherHealth | null> {
  try {
    const response = await fetchWithTimeout(`${launcherBaseUrl}/health`, { method: 'GET' }, localLauncherProbeTimeoutMs)
    if (!response.ok) {
      return null
    }
    const payload = await response.json().catch(() => ({}))
    return payload && typeof payload === 'object' && (payload as { ok?: unknown }).ok
      ? payload as LocalAutomationLauncherHealth
      : null
  } catch {
    return null
  }
}

function isTemplateErrorContentType(contentType: string): boolean {
  const normalized = contentType.toLowerCase()
  return normalized.includes('application/json')
    || normalized.includes('text/html')
    || normalized.includes('text/plain')
}

function readTemplateDownloadErrorMessage(rawText: string, status: number, path: string): string {
  const trimmed = String(rawText || '').trim()
  if (trimmed) {
    try {
      const payload = JSON.parse(trimmed) as unknown
      const apiMessage = readResponseMessage(payload, { status, path })
      if (apiMessage) {
        return apiMessage
      }
    } catch {
      // Fall through and show a short plain-text preview.
    }
  }

  if (status === 404) {
    return '当前模块的 Excel 模板未配置，或模板文件已经从 MinIO 删除，请联系管理员重新上传模板。'
  }

  if (status >= 500) {
    return '模板文件暂时无法下载，可能是 MinIO 文件缺失或后端存储连接异常，请联系管理员检查模板配置。'
  }

  const plainText = trimmed
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160)
  return plainText
    ? `模板下载失败：${plainText}`
    : `模板下载失败（HTTP ${status || '未知'}）。`
}

function readTemplateDownloadFilename(response: Response, template: AutomationTemplate): string {
  const disposition = response.headers.get('content-disposition') || ''
  const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i)
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim())
    } catch {
      return utf8Match[1].trim()
    }
  }

  const asciiMatch = disposition.match(/filename="?([^";]+)"?/i)
  if (asciiMatch?.[1]) {
    return asciiMatch[1].trim()
  }

  return template.originalFilename || `${template.templateKey || 'template'}.xlsx`
}

function readAutomationRunFileDownloadErrorMessage(rawText: string, status: number, path: string): string {
  const trimmed = String(rawText || '').trim()
  if (trimmed) {
    try {
      const payload = JSON.parse(trimmed) as unknown
      const apiMessage = readResponseMessage(payload, { status, path })
      if (apiMessage) {
        return apiMessage
      }
    } catch {
      // Fall through and show a short plain-text preview.
    }
  }

  if (status === 404) {
    return '执行文件不存在，或文件已经从 MinIO 删除，请联系管理员检查归档记录。'
  }

  if (status >= 500) {
    return '执行文件暂时无法下载，请联系管理员检查 MinIO 存储连接。'
  }

  const plainText = trimmed
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160)
  return plainText
    ? `执行文件下载失败：${plainText}`
    : `执行文件下载失败（HTTP ${status || '未知'}）。`
}

function readAutomationStoredFileDownloadFilename(response: Response, file: AutomationStoredFileDownloadRef): string {
  const disposition = response.headers.get('content-disposition') || ''
  const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i)
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim())
    } catch {
      return utf8Match[1].trim()
    }
  }

  const asciiMatch = disposition.match(/filename="?([^";]+)"?/i)
  if (asciiMatch?.[1]) {
    return asciiMatch[1].trim()
  }

  return file.originalFilename || file.fileRole || `automation-file-${file.id || Date.now()}`
}

async function probeAutomationHelperUpdatePanel(): Promise<'available' | 'unsupported' | 'not-running'> {
  try {
    const response = await fetchWithTimeout(`${launcherBaseUrl}/api/update/status`, { method: 'GET' }, 900)
    if (!response.ok) {
      return response.status === 404 ? 'unsupported' : 'not-running'
    }

    const payload = await response.json().catch(() => ({}))
    return payload && typeof payload === 'object' && (payload as { ok?: unknown }).ok === true
      ? 'available'
      : 'unsupported'
  } catch {
    return 'not-running'
  }
}

export function resolveLocalAutomationHelperVersion(
  health: LocalExecutorHealth | null | undefined,
  activeApp?: AutomationAppInfo | null,
  fallbackHelperVersion = '',
): string {
  const directVersion = String(health?.version || health?.helperVersion || '').trim()
  if (directVersion) return directVersion

  const configVersion = health?.config && typeof health.config === 'object'
    ? String((health.config as Record<string, unknown>).version || '').trim()
    : ''
  if (configVersion) return configVersion

  const fallbackVersion = String(fallbackHelperVersion || '').trim()
  if (fallbackVersion) return fallbackVersion

  return ''
}

export function getAutomationHelperUpdateMessage(
  health: LocalExecutorHealth | null | undefined,
  activeApp?: AutomationAppInfo | null,
  minimumRequiredVersion = minimumAutomationHelperVersion,
  fallbackHelperVersion = '',
): string {
  const requiredVersion = resolveAutomationHelperRequiredVersion(activeApp, minimumRequiredVersion)
  if (!requiredVersion) return ''

  const current = resolveLocalAutomationHelperVersion(health, activeApp, fallbackHelperVersion)
  if (!current) {
    // 3210 代理在执行器未启动时会返回 HTTP 200 + { ok: false }，此时缺少的
    // 是执行器进程而不是小助手版本；不要把它误报为“小助手版本无法识别”。
    if (health?.ok === false) return ''
    return `本机自动化助手版本无法识别，当前功能要求小助手版本不低于 ${requiredVersion}，请下载并安装最新小助手后重试。`
  }

  if (compareVersionNumbers(current, requiredVersion) < 0) {
    return `本机自动化助手版本 ${current} 低于当前功能要求 ${requiredVersion}，请下载并安装最新小助手后重试。`
  }

  return ''
}

function resolveAutomationHelperRequiredVersion(
  activeApp: AutomationAppInfo | null | undefined,
  minimumRequiredVersion: string,
): string {
  const appRequiredVersion = String(activeApp?.requiredHelperVersion || '').trim()
  if (appRequiredVersion) return appRequiredVersion
  return String(minimumRequiredVersion || '').trim()
}

export function compareVersionNumbers(left: string, right: string): number {
  const leftParts = versionParts(left)
  const rightParts = versionParts(right)
  const length = Math.max(leftParts.length, rightParts.length)
  for (let index = 0; index < length; index += 1) {
    const diff = (leftParts[index] || 0) - (rightParts[index] || 0)
    if (diff !== 0) return diff
  }
  return 0
}

function versionParts(version: string): number[] {
  return String(version || '')
    .trim()
    .replace(/^v/i, '')
    .split(/[^0-9]+/)
    .filter(Boolean)
    .map((part) => Number(part))
    .filter((part) => Number.isFinite(part))
}

function triggerAutomationProtocol(url: string): void {
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.style.display = 'none'
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
}

async function waitFor(
  predicate: () => Promise<boolean>,
  timeoutMs: number,
  intervalMs: number,
): Promise<boolean> {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeoutMs) {
    if (await predicate()) {
      return true
    }
    await new Promise((resolve) => window.setTimeout(resolve, intervalMs))
  }
  return false
}

async function requestLauncherJson<T = Record<string, unknown>>(
  method: string,
  pathname: string,
  body?: Record<string, unknown>,
  timeoutMs = localLauncherRequestTimeoutMs,
): Promise<T> {
  const requestBody = body === undefined ? undefined : JSON.stringify(body)
  const response = await fetchWithTimeout(`${launcherBaseUrl}${pathname}`, {
    method,
    headers: requestBody ? { 'Content-Type': 'application/json' } : undefined,
    body: requestBody,
  }, timeoutMs)

  const rawText = await response.text()
  const payload = safeParseExecutorJson(rawText)

  if (!response.ok) {
    const message = formatAutomationModuleSyncError(payload, response.status)
    throw new Error(formatAutomationLauncherErrorMessage(message))
  }

  return (payload || {}) as T
}

async function requestExecutorJson<T = Record<string, unknown>>(
  method: string,
  baseUrl: string,
  pathname: string,
  body?: Record<string, unknown>,
  token?: string,
  timeoutMs = 5000,
): Promise<T> {
  const normalizedUrl = String(baseUrl || '').replace(/\/+$/, '')
  const headers: Record<string, string> = {}
  let requestBody: string | undefined

  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    requestBody = JSON.stringify(body)
  }
  if (token) {
    headers['X-Executor-Token'] = token
  }

  const response = await fetchWithTimeout(`${normalizedUrl}${pathname}`, {
    method,
    headers,
    body: requestBody,
  }, timeoutMs)
  const rawText = await response.text()
  const payload = safeParseExecutorJson(rawText)

  if (!response.ok) {
    const message = payload && typeof payload.message === 'string'
      ? payload.message
      : `Executor request failed with HTTP ${response.status}.`
    throw new Error(message)
  }

  return (payload || {}) as T
}

async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController()
  const timer = window.setTimeout(() => {
    controller.abort(new DOMException(`Request timed out after ${timeoutMs}ms.`, 'TimeoutError'))
  }, timeoutMs)

  try {
    return await window.fetch(input, {
      ...init,
      signal: controller.signal,
    })
  } finally {
    window.clearTimeout(timer)
  }
}
