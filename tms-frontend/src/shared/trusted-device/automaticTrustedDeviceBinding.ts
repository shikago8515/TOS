import {
  completeLocalTrustedDevicePairing,
  createLocalTrustedDevicePairing,
  fetchLocalTrustedDeviceStatus,
  TrustedDeviceHelperRequestError,
  type LocalTrustedDevicePairing,
  type LocalTrustedDeviceStatus,
} from '../api/trustedDeviceHelperClient'
import {
  decideDevicePairing,
  type DevicePairingPreview,
} from '../api/trustedDevicePairingClient'

const AUTO_BINDING_INTENT_KEY = 'tos.trusted-device.auto-binding-intent.v1'
const AUTO_BINDING_INTENT_TTL_MS = 30 * 60 * 1_000
const AUTO_BINDING_RETRY_MS = 2_500

interface AutomaticBindingIntent {
  userId: string
  expiresAt: number
}

export interface AutomaticBindingDependencies {
  now: () => number
  delay: (milliseconds: number) => Promise<void>
  fetchStatus: (options?: { timeoutMs?: number }) => Promise<LocalTrustedDeviceStatus>
  createPairing: () => Promise<LocalTrustedDevicePairing>
  approvePairing: (
    decision: 'approve',
    userCode: string,
    expectedUserId: string,
  ) => Promise<DevicePairingPreview>
  completePairing: () => Promise<LocalTrustedDeviceStatus>
}

export interface AutomaticBindingOptions {
  dependencies?: Partial<AutomaticBindingDependencies>
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
}

export type AutomaticBindingResult =
  | { status: 'bound' }
  | { status: 'conflict'; message: string }
  | { status: 'cancelled' }
  | { status: 'expired' }

let activeRun: { userId: string; promise: Promise<AutomaticBindingResult> } | null = null
let runGeneration = 0

/**
 * 下载小助手代表用户同意将随后启动的本机小助手绑定到当前账号。
 * 这里只保存账号 ID 与短时有效期，不保存 Cookie、令牌或密码。
 */
export function armAutomaticTrustedDeviceBinding(
  userId: string,
  options: AutomaticBindingOptions = {},
): boolean {
  const normalizedUserId = userId.trim()
  const storage = resolveStorage(options.storage)
  if (!normalizedUserId || !storage) return false
  const now = options.dependencies?.now?.() ?? Date.now()
  try {
    storage.setItem(AUTO_BINDING_INTENT_KEY, JSON.stringify({
      userId: normalizedUserId,
      expiresAt: now + AUTO_BINDING_INTENT_TTL_MS,
    } satisfies AutomaticBindingIntent))
    return true
  } catch (_error) {
    return false
  }
}

/**
 * 在下载页保持打开、页面刷新或重新登录恢复后继续自动绑定。
 * 同一账号同一时间只运行一条链路，避免重复生成配对请求。
 */
export function resumeAutomaticTrustedDeviceBinding(
  userId: string,
  options: AutomaticBindingOptions = {},
): Promise<AutomaticBindingResult> | null {
  const normalizedUserId = userId.trim()
  const storage = resolveStorage(options.storage)
  if (!normalizedUserId || !storage) return null

  if (activeRun && activeRun.userId !== normalizedUserId) {
    cancelAutomaticTrustedDeviceBinding()
  }

  const dependencies = createDependencies(options.dependencies)
  const intent = readIntent(storage, dependencies.now())
  if (!intent || intent.userId !== normalizedUserId) return null
  if (activeRun?.userId === normalizedUserId) return activeRun.promise

  const generation = ++runGeneration
  const promise = runAutomaticBinding(
    intent,
    storage,
    dependencies,
    () => generation === runGeneration,
  )
  activeRun = { userId: normalizedUserId, promise }
  const finish = () => {
    if (activeRun?.promise === promise) activeRun = null
  }
  void promise.then(finish, finish)
  return promise
}

/** 退出登录或切换账号时停止当前页面内的轮询；持久化意图仍只属于原账号。 */
export function cancelAutomaticTrustedDeviceBinding(): void {
  runGeneration += 1
  activeRun = null
}

async function runAutomaticBinding(
  intent: AutomaticBindingIntent,
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
  dependencies: AutomaticBindingDependencies,
  isCurrent: () => boolean,
): Promise<AutomaticBindingResult> {
  while (dependencies.now() < intent.expiresAt) {
    if (!isCurrent()) return { status: 'cancelled' }
    try {
      const status = await dependencies.fetchStatus({ timeoutMs: 1_500 })
      if (!isCurrent()) return { status: 'cancelled' }
      if (status.bound && status.boundUserId === intent.userId) {
        clearIntent(storage)
        return { status: 'bound' }
      }

      const pairing = await dependencies.createPairing()
      if (!isCurrent()) return { status: 'cancelled' }
      const approved = await dependencies.approvePairing(
        'approve',
        pairing.userCode,
        intent.userId,
      )
      if (!isCurrent()) return { status: 'cancelled' }
      if (approved.status !== 'APPROVED') {
        await dependencies.delay(AUTO_BINDING_RETRY_MS)
        continue
      }

      for (let attempt = 0; attempt < 4; attempt += 1) {
        const completed = await dependencies.completePairing()
        if (!isCurrent()) return { status: 'cancelled' }
        if (completed.bound && completed.boundUserId === intent.userId) {
          clearIntent(storage)
          return { status: 'bound' }
        }
        await dependencies.delay(1_000)
      }
    } catch (error) {
      if (isBindingConflict(error)) {
        clearIntent(storage)
        return {
          status: 'conflict',
          message: error instanceof Error ? error.message : '本机小助手已绑定其他账号。',
        }
      }
      // 安装尚未完成、旧版本仍在退出、网络暂时不可用时均继续等待。
      // 自动绑定只是附加链路，失败不能影响下载或原有自动化运行。
    }
    await dependencies.delay(AUTO_BINDING_RETRY_MS)
  }

  clearIntent(storage)
  return { status: 'expired' }
}

function createDependencies(
  overrides: Partial<AutomaticBindingDependencies> = {},
): AutomaticBindingDependencies {
  return {
    now: overrides.now ?? (() => Date.now()),
    delay: overrides.delay ?? (milliseconds => new Promise(resolve => globalThis.setTimeout(resolve, milliseconds))),
    fetchStatus: overrides.fetchStatus ?? fetchLocalTrustedDeviceStatus,
    createPairing: overrides.createPairing ?? createLocalTrustedDevicePairing,
    approvePairing: overrides.approvePairing ?? decideDevicePairing,
    completePairing: overrides.completePairing ?? completeLocalTrustedDevicePairing,
  }
}

function readIntent(
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
  now: number,
): AutomaticBindingIntent | null {
  try {
    const parsed = JSON.parse(storage.getItem(AUTO_BINDING_INTENT_KEY) || 'null') as Partial<AutomaticBindingIntent> | null
    const userId = typeof parsed?.userId === 'string' ? parsed.userId.trim() : ''
    const expiresAt = Number(parsed?.expiresAt || 0)
    if (!userId || !Number.isFinite(expiresAt) || expiresAt <= now) {
      clearIntent(storage)
      return null
    }
    return { userId, expiresAt }
  } catch (_error) {
    clearIntent(storage)
    return null
  }
}

function resolveStorage(
  override?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null {
  if (override) return override
  try {
    return typeof globalThis.localStorage === 'undefined' ? null : globalThis.localStorage
  } catch (_error) {
    return null
  }
}

function clearIntent(storage: Pick<Storage, 'removeItem'>): void {
  try {
    storage.removeItem(AUTO_BINDING_INTENT_KEY)
  } catch (_error) {
    // 浏览器禁用存储时不影响当前页面已经启动的绑定链路。
  }
}

function isBindingConflict(error: unknown): boolean {
  return error instanceof TrustedDeviceHelperRequestError
    && error.code === 'HELPER_ALREADY_BOUND'
}
