export type ModelConfigProvider = 'rules' | 'openai-compatible'

export interface ModelConfig {
  provider: ModelConfigProvider
  endpoint: string
  model: string
  timeoutSeconds: number
  configured: boolean
  keyHint: string
}

export interface ModelConfigDraft {
  provider: ModelConfigProvider
  endpoint: string
  model: string
  apiKey: string
  timeoutSeconds: number
}

export interface ModelConfigTestResult {
  ok: boolean
  message: string
  latencyMs: number | null
}

export interface DeepSeekBalanceInfo {
  currency: string
  totalBalance: string
  grantedBalance: string
  toppedUpBalance: string
}

export interface DeepSeekBalance {
  isAvailable: boolean
  balanceInfos: DeepSeekBalanceInfo[]
  keyHint: string
}

export interface ModelConfigUpdate extends ModelConfigDraft {
  clearApiKey?: boolean
}
