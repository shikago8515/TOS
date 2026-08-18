import { computed, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { useI18n } from 'vue-i18n'

import {
  fetchDeepSeekBalance,
  fetchModelConfig,
  testModelConfig,
  updateModelConfig,
} from '../../../api/modelConfigApi'
import type { DeepSeekBalance, ModelConfig, ModelConfigDraft } from '../modelConfigTypes'

const emptyConfig: ModelConfig = {
  provider: 'rules', endpoint: '', model: '', timeoutSeconds: 12,
  configured: true, keyHint: '',
}

export function useModelConfig() {
  const { t } = useI18n()
  const open = ref(false)
  const loading = ref(false)
  const loaded = ref(false)
  const saving = ref(false)
  const testing = ref(false)
  const clearing = ref(false)
  const errorMessage = ref('')
  const testMessage = ref('')
  const testSucceeded = ref(false)
  const balanceLoading = ref(false)
  const deepSeekBalance = ref<DeepSeekBalance | null>(null)
  const balanceError = ref('')
  const config = ref<ModelConfig>({ ...emptyConfig })

  const draft = computed<ModelConfigDraft>(() => ({
    provider: config.value.provider,
    endpoint: config.value.endpoint,
    model: config.value.model,
    apiKey: '',
    timeoutSeconds: config.value.timeoutSeconds,
  }))

  async function show(): Promise<void> {
    open.value = true
    testMessage.value = ''
    deepSeekBalance.value = null
    balanceError.value = ''
    await load()
  }

  async function load(): Promise<void> {
    let loadBalance = false
    loading.value = true
    loaded.value = false
    errorMessage.value = ''
    try {
      config.value = await fetchModelConfig()
      loaded.value = true
      loadBalance = isDeepSeekEndpoint(config.value.endpoint) && config.value.configured
    } catch (error) {
      errorMessage.value = readError(error, t('runMonitor.modelConfigUnavailable'))
    } finally {
      loading.value = false
    }
    if (loadBalance) void refreshDeepSeekBalance(draft.value)
  }

  async function save(next: ModelConfigDraft): Promise<void> {
    if (!loaded.value) return
    saving.value = true
    errorMessage.value = ''
    try {
      config.value = await updateModelConfig(next)
      testMessage.value = ''
      ElMessage.success(t('runMonitor.modelConfigSaved'))
    } catch (error) {
      errorMessage.value = readError(error, t('runMonitor.modelConfigSaveFailed'))
    } finally {
      saving.value = false
    }
  }

  async function test(next: ModelConfigDraft): Promise<void> {
    if (!loaded.value) return
    testing.value = true
    errorMessage.value = ''
    testMessage.value = ''
    try {
      const result = await testModelConfig(next)
      testSucceeded.value = result.ok
      testMessage.value = result.ok
        ? t('runMonitor.modelConfigTestSuccess')
        : t('runMonitor.modelConfigTestFailed')
      if (result.latencyMs !== null) {
        testMessage.value += ` · ${formatLatency(result.latencyMs, t)}`
      }
      if (result.ok && isDeepSeekEndpoint(next.endpoint)) {
        await refreshDeepSeekBalance(next)
      }
    } catch (error) {
      testSucceeded.value = false
      errorMessage.value = readError(error, t('runMonitor.modelConfigTestFailed'))
    } finally {
      testing.value = false
    }
  }

  async function clearKey(next: ModelConfigDraft): Promise<void> {
    if (!loaded.value) return
    clearing.value = true
    errorMessage.value = ''
    try {
      config.value = await updateModelConfig({ ...next, apiKey: '', clearApiKey: true })
      deepSeekBalance.value = null
      balanceError.value = ''
      ElMessage.success(t('runMonitor.modelConfigKeyCleared'))
    } catch (error) {
      errorMessage.value = readError(error, t('runMonitor.modelConfigClearFailed'))
    } finally {
      clearing.value = false
    }
  }

  async function refreshDeepSeekBalance(next: ModelConfigDraft): Promise<void> {
    if (!loaded.value || !isDeepSeekEndpoint(next.endpoint)) return
    balanceLoading.value = true
    balanceError.value = ''
    try {
      deepSeekBalance.value = await fetchDeepSeekBalance(next)
    } catch (error) {
      deepSeekBalance.value = null
      balanceError.value = readError(error, t('runMonitor.deepSeekBalanceFailed'))
    } finally {
      balanceLoading.value = false
    }
  }

  return {
    open, loading, loaded, saving, testing, clearing, errorMessage, testMessage,
    testSucceeded, balanceLoading, deepSeekBalance, balanceError, config, draft,
    show, load, save, test, clearKey, refreshDeepSeekBalance,
  }
}

function isDeepSeekEndpoint(endpoint: string): boolean {
  try {
    return new URL(endpoint).hostname.toLowerCase() === 'api.deepseek.com'
  } catch {
    return false
  }
}

function formatLatency(milliseconds: number, translate: (key: string, params?: Record<string, unknown>) => string): string {
  const statusKey = milliseconds <= 2_000
    ? 'runMonitor.modelLatencyNormal'
    : milliseconds <= 5_000
      ? 'runMonitor.modelLatencyModerate'
      : 'runMonitor.modelLatencySlow'
  const status = translate(statusKey)
  if (milliseconds < 1_000) {
    return translate('runMonitor.modelLatencyMilliseconds', { value: Math.round(milliseconds), status })
  }
  const seconds = (milliseconds / 1_000).toFixed(milliseconds < 10_000 ? 2 : 1).replace(/\.0+$/, '')
  return translate('runMonitor.modelLatencySeconds', { value: seconds, status })
}

function readError(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message
  return fallback
}
