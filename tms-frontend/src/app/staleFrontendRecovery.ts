import { showAppAlert } from '../shared/ui/appAlert'

const RECOVERY_ATTEMPT_STORAGE_KEY = 'tos:stale-frontend-recovery-attempt'
const RECOVERY_ATTEMPT_TTL_MS = 120_000
const staleFrontendResourceErrorPattern = [
  /Failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /Importing a module script failed/i,
  /Unable to preload CSS/i,
  /ChunkLoadError/i,
  /Loading chunk [^ ]+ failed/i,
]

export type StaleFrontendRecoverySource = 'router' | 'vite-preload'
export type StaleFrontendRecoveryOutcome = 'ignored' | 'reloading' | 'notified' | 'duplicate'

export type StaleFrontendRecoveryRuntime = {
  now: () => number
  readAttempt: () => string | null
  writeAttempt: (value: string) => void
  reload: () => void
  notify: () => void
}

type VitePreloadErrorLike = {
  payload: unknown
  preventDefault: () => void
}

function getErrorText(error: unknown): string {
  if (typeof error === 'string') return error
  if (!error || typeof error !== 'object') return String(error || '')

  const errorRecord = error as Record<string, unknown>
  return [errorRecord.name, errorRecord.message]
    .filter((value): value is string => typeof value === 'string')
    .join(': ')
}

function isStaleFrontendResourceError(error: unknown): boolean {
  const errorText = getErrorText(error)
  return staleFrontendResourceErrorPattern.some((pattern) => pattern.test(errorText))
}

function hasRecentRecoveryAttempt(serializedAttempt: string | null, now: number): boolean {
  if (!serializedAttempt) return false

  try {
    const attempt = JSON.parse(serializedAttempt) as { attemptedAt?: unknown }
    return typeof attempt.attemptedAt === 'number'
      && Math.abs(now - attempt.attemptedAt) <= RECOVERY_ATTEMPT_TTL_MS
  } catch (_error) {
    return false
  }
}

export function createStaleFrontendRecovery(runtime: StaleFrontendRecoveryRuntime) {
  let handledInCurrentDocument = false
  let notifiedInCurrentDocument = false

  function notifyOnce(): void {
    if (notifiedInCurrentDocument) return
    notifiedInCurrentDocument = true

    try {
      runtime.notify()
    } catch (_error) {
      // 提示组件异常时也不能让资源恢复逻辑继续触发刷新循环。
    }
  }

  function handle(
    error: unknown,
    source: StaleFrontendRecoverySource,
  ): StaleFrontendRecoveryOutcome {
    if (source === 'router' && !isStaleFrontendResourceError(error)) return 'ignored'
    if (handledInCurrentDocument) return 'duplicate'
    handledInCurrentDocument = true

    const now = runtime.now()
    let previousAttempt: string | null
    try {
      previousAttempt = runtime.readAttempt()
    } catch (_error) {
      notifyOnce()
      return 'notified'
    }

    if (hasRecentRecoveryAttempt(previousAttempt, now)) {
      notifyOnce()
      return 'notified'
    }

    try {
      runtime.writeAttempt(JSON.stringify({ attemptedAt: now }))
    } catch (_error) {
      notifyOnce()
      return 'notified'
    }

    try {
      runtime.reload()
      return 'reloading'
    } catch (_error) {
      notifyOnce()
      return 'notified'
    }
  }

  function handleVitePreloadError(event: VitePreloadErrorLike): StaleFrontendRecoveryOutcome {
    const outcome = handle(event.payload, 'vite-preload')
    if (outcome === 'reloading') {
      event.preventDefault()
    }
    return outcome
  }

  return {
    handle,
    handleVitePreloadError,
  }
}

const browserStaleFrontendRecovery = createStaleFrontendRecovery({
  now: () => Date.now(),
  readAttempt: () => window.sessionStorage.getItem(RECOVERY_ATTEMPT_STORAGE_KEY),
  writeAttempt: (value) => window.sessionStorage.setItem(RECOVERY_ATTEMPT_STORAGE_KEY, value),
  reload: () => window.location.reload(),
  notify: () => {
    void showAppAlert(
      '页面资源加载失败，系统已停止继续自动刷新。请按 Ctrl+F5 强制刷新后重试；如仍无法打开，请联系管理员。',
      {
        title: '页面资源加载失败',
        tone: 'error',
      },
    )
  },
})

export function recoverStaleFrontendResource(error: unknown): StaleFrontendRecoveryOutcome {
  return browserStaleFrontendRecovery.handle(error, 'router')
}

export function installStaleFrontendPreloadRecovery(): void {
  window.addEventListener('vite:preloadError', (event) => {
    browserStaleFrontendRecovery.handleVitePreloadError(event)
  })
}
