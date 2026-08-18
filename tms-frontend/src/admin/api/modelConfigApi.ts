import { requestBackendJson } from '../../shared/api/backendClient'
import type {
  DeepSeekBalance,
  DeepSeekBalanceInfo,
  ModelConfig,
  ModelConfigDraft,
  ModelConfigProvider,
  ModelConfigTestResult,
  ModelConfigUpdate,
} from '../pages/run-monitor/modelConfigTypes'

const modelConfigPath = '/api/admin/run-observer/model-config'

export async function fetchModelConfig(): Promise<ModelConfig> {
  const payload = await requestBackendJson<Record<string, unknown>>({
    path: modelConfigPath,
    backendTarget: 'local',
  })
  return normalizeModelConfig(payload.config ?? payload)
}

export async function updateModelConfig(update: ModelConfigUpdate): Promise<ModelConfig> {
  const payload = await requestBackendJson<Record<string, unknown>>({
    method: 'PUT',
    path: modelConfigPath,
    body: buildModelConfigBody(update),
    backendTarget: 'local',
  })
  return normalizeModelConfig(payload.config ?? payload)
}

export async function testModelConfig(draft: ModelConfigDraft): Promise<ModelConfigTestResult> {
  const payload = await requestBackendJson<Record<string, unknown>>({
    method: 'POST',
    path: `${modelConfigPath}/test`,
    body: buildModelConfigBody(draft),
    timeoutMs: Math.max(5_000, Math.min(300_000, draft.timeoutSeconds * 1000 + 5_000)),
    backendTarget: 'local',
  })
  return {
    ok: payload.ok !== false,
    message: readString(payload.message),
    latencyMs: readNullableNumber(payload.latencyMs),
  }
}

export async function fetchDeepSeekBalance(draft: ModelConfigDraft): Promise<DeepSeekBalance> {
  const payload = await requestBackendJson<Record<string, unknown>>({
    method: 'POST',
    path: `${modelConfigPath}/deepseek-balance`,
    body: buildModelConfigBody(draft),
    timeoutMs: Math.max(5_000, Math.min(300_000, draft.timeoutSeconds * 1000 + 5_000)),
    backendTarget: 'local',
  })
  const rawInfos = Array.isArray(payload.balanceInfos) ? payload.balanceInfos : []
  return {
    isAvailable: payload.isAvailable === true,
    balanceInfos: rawInfos.map(normalizeDeepSeekBalanceInfo),
    keyHint: readString(payload.keyHint),
  }
}

export function normalizeModelConfig(value: unknown): ModelConfig {
  const config = readObject(value)
  return {
    provider: normalizeProvider(config.provider),
    endpoint: readString(config.endpoint),
    model: readString(config.model),
    timeoutSeconds: normalizeTimeout(config.timeoutSeconds),
    configured: normalizeProvider(config.provider) === 'rules'
      || config.hasApiKey === true
      || config.configured === true,
    keyHint: readString(config.keyHint),
  }
}

function buildModelConfigBody(update: ModelConfigUpdate): Record<string, unknown> {
  const body: Record<string, unknown> = {
    provider: normalizeProvider(update.provider),
    endpoint: update.endpoint.trim(),
    model: update.model.trim(),
    timeoutSeconds: normalizeTimeout(update.timeoutSeconds),
  }
  const apiKey = update.apiKey.trim()
  if (apiKey) body.apiKey = apiKey
  if (update.clearApiKey === true) body.clearApiKey = true
  return body
}

function normalizeProvider(value: unknown): ModelConfigProvider {
  return value === 'openai-compatible' ? 'openai-compatible' : 'rules'
}

function normalizeTimeout(value: unknown): number {
  const timeout = Number(value)
  if (!Number.isFinite(timeout)) return 12
  return Math.max(1, Math.min(120, Math.round(timeout)))
}

function readObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function readNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

function normalizeDeepSeekBalanceInfo(value: unknown): DeepSeekBalanceInfo {
  const info = readObject(value)
  return {
    currency: readString(info.currency),
    totalBalance: readString(info.totalBalance),
    grantedBalance: readString(info.grantedBalance),
    toppedUpBalance: readString(info.toppedUpBalance),
  }
}
