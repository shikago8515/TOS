<template>
  <ElDialog
    :model-value="open"
    :aria-label="t('runMonitor.modelConfigTitle')"
    width="min(940px, calc(100vw - 32px))"
    append-to-body
    destroy-on-close
    class="model-config-dialog"
    @update:model-value="emit('update:open', $event)"
    @opened="resetForm"
  >
    <template #header>
      <div class="model-config-heading">
        <div class="model-config-heading__main">
          <span class="model-config-heading__icon" aria-hidden="true">
            <ElIcon><MagicStick /></ElIcon>
          </span>
          <div class="model-config-heading__text">
            <div class="model-config-heading__title-row">
              <h2>{{ t('runMonitor.modelConfigTitle') }}</h2>
              <span
                v-if="loaded"
                class="model-config-heading__badge"
                :class="{ 'is-active': config.configured }"
              >
                <i class="status-dot" />
                <span>{{ config.configured ? `${t('runMonitor.modelActive')} · ${activePreset.name}` : t('runMonitor.modelNotConfigured') }}</span>
              </span>
            </div>
            <p>{{ t('runMonitor.modelConfigDescription') }}</p>
          </div>
        </div>
      </div>
    </template>

    <div v-loading="loading" class="model-config-dialog__body">
      <div v-if="errorMessage && !loaded" class="model-config-load-error" role="alert">
        <span class="model-config-load-error__icon" aria-hidden="true">
          <ElIcon><WarningFilled /></ElIcon>
        </span>
        <div>
          <strong>{{ t('runMonitor.modelLoadFailed') }}</strong>
          <p>{{ errorMessage }}</p>
        </div>
        <ElButton plain @click="emit('reload')">{{ t('runMonitor.modelReload') }}</ElButton>
      </div>
      <ElAlert v-else-if="errorMessage" :title="errorMessage" type="error" :closable="false" show-icon />

      <div v-if="loaded" class="model-config-workspace">
        <!-- Left rail: Clean single-column provider list -->
        <aside class="provider-catalog" :aria-label="t('runMonitor.modelChooseProvider')">
          <div class="provider-catalog__heading">
            <span>{{ t('runMonitor.modelChooseProvider') }}</span>
            <span class="provider-catalog__count">{{ providerPresets.length }}</span>
          </div>

          <div class="provider-catalog__list" role="listbox">
            <button
              v-for="preset in providerPresets"
              :key="preset.id"
              type="button"
              class="provider-option"
              :class="{
                'is-selected': selectedProviderId === preset.id,
                'is-current-active': config.configured && activePreset.id === preset.id,
              }"
              :style="{ '--provider-accent': preset.color, '--provider-soft': preset.soft }"
              role="option"
              :aria-selected="selectedProviderId === preset.id"
              @click="selectProvider(preset)"
            >
              <span class="provider-option__mark">{{ preset.mark }}</span>
              <span class="provider-option__name">{{ preset.name }}</span>
              <ElTag
                v-if="config.configured && activePreset.id === preset.id"
                size="small"
                type="success"
                effect="plain"
                class="provider-option__tag"
              >
                {{ t('runMonitor.modelActive') }}
              </ElTag>
              <ElIcon class="provider-option__arrow"><ArrowRight /></ElIcon>
            </button>
          </div>
        </aside>

        <!-- Right panel: Provider configuration form -->
        <section class="connection-panel">
          <div class="connection-panel__header">
            <div class="connection-panel__identity">
              <span
                class="provider-option__mark provider-option__mark--large"
                :style="{ '--provider-accent': selectedPreset.color, '--provider-soft': selectedPreset.soft }"
              >{{ selectedPreset.mark }}</span>
              <div class="connection-panel__titles">
                <div class="connection-panel__title-row">
                  <h3>{{ selectedPreset.name }}</h3>
                  <ElTag v-if="form.provider === 'openai-compatible'" type="info" effect="plain" size="small" round>
                    {{ t('runMonitor.modelCompatibleProtocol') }}
                  </ElTag>
                  <ElTag v-else type="success" effect="plain" size="small" round>
                    {{ t('runMonitor.modelLocalProtocol') }}
                  </ElTag>
                </div>
                <p class="connection-panel__desc">{{ t(selectedPreset.detailKey) }}</p>
              </div>
            </div>
          </div>

          <ElForm
            class="connection-form"
            :model="form"
            label-position="top"
            :disabled="loading"
            @submit.prevent
          >
            <template v-if="form.provider === 'openai-compatible'">
              <div class="form-grid">
                <!-- Endpoint -->
                <ElFormItem class="form-grid__full" :label="t('runMonitor.modelEndpoint')" required>
                  <ElInput
                    v-model="form.endpoint"
                    :placeholder="selectedPreset.endpoint || 'https://example.com/v1/chat/completions'"
                    clearable
                  >
                    <template #prefix><ElIcon><Link /></ElIcon></template>
                  </ElInput>
                </ElFormItem>

                <!-- API Key -->
                <ElFormItem class="form-grid__half" :label="t('runMonitor.modelApiKey')" :required="!usesStoredConnection">
                  <ElInput
                    v-model="form.apiKey"
                    type="password"
                    show-password
                    autocomplete="new-password"
                    :placeholder="usesStoredConnection ? t('runMonitor.modelApiKeyKeep') : t('runMonitor.modelApiKeyPlaceholder')"
                  >
                    <template #prefix><ElIcon><Key /></ElIcon></template>
                  </ElInput>
                </ElFormItem>

                <!-- Model Selector -->
                <ElFormItem class="form-grid__half" required>
                  <template #label>
                    <div class="field-label-row">
                      <span>{{ t('runMonitor.modelName') }}</span>
                      <a
                        v-if="selectedPreset.docsUrl"
                        :href="selectedPreset.docsUrl"
                        target="_blank"
                        rel="noopener noreferrer"
                        class="field-docs-link"
                      >
                        {{ t('runMonitor.modelOfficialDocs') }}
                        <ElIcon><TopRight /></ElIcon>
                      </a>
                    </div>
                  </template>
                  <ElSelect
                    v-model="form.model"
                    filterable
                    allow-create
                    default-first-option
                    clearable
                    :placeholder="t(selectedPreset.modelPlaceholderKey || 'runMonitor.modelNamePlaceholder')"
                  >
                    <ElOption
                      v-for="modelOption in selectedPreset.models"
                      :key="modelOption.id"
                      :label="modelOption.id"
                      :value="modelOption.id"
                    >
                      <div class="model-option-row">
                        <div class="model-option-row__copy">
                          <strong>{{ modelOption.id }}</strong>
                          <small>{{ t(modelOption.capabilityKey) }}</small>
                        </div>
                        <span class="model-status" :class="`is-${modelOption.status}`">
                          {{ t(`runMonitor.modelStatus${statusLabel(modelOption.status)}`) }}
                        </span>
                      </div>
                    </ElOption>
                  </ElSelect>
                </ElFormItem>
              </div>

              <!-- Selected model capability brief -->
              <div v-if="selectedModel" class="model-capability-banner">
                <span class="model-status" :class="`is-${selectedModel.status}`">
                  {{ t(`runMonitor.modelStatus${statusLabel(selectedModel.status)}`) }}
                </span>
                <span class="model-capability-text">{{ t(selectedModel.capabilityKey) }}</span>
              </div>

              <!-- DeepSeek Balance: Sleek Compact Widget -->
              <section v-if="selectedProviderId === 'deepseek'" class="deepseek-balance-bar">
                <div class="deepseek-balance-bar__left">
                  <span class="deepseek-balance-bar__icon"><ElIcon><Wallet /></ElIcon></span>
                  <div class="deepseek-balance-bar__info">
                    <span class="deepseek-balance-bar__label">{{ t('runMonitor.deepSeekBalanceTitle') }}</span>
                    <template v-if="visibleDeepSeekBalance && visibleDeepSeekBalance.balanceInfos?.length">
                      <div class="deepseek-balance-bar__values">
                        <span
                          v-for="item in visibleDeepSeekBalance.balanceInfos"
                          :key="item.currency"
                          class="balance-value-item"
                        >
                          <strong>{{ currencySymbol(item.currency) }} {{ item.totalBalance }}</strong>
                          <small>({{ t('runMonitor.deepSeekBalanceGranted') }} {{ item.grantedBalance }} / {{ t('runMonitor.deepSeekBalanceToppedUp') }} {{ item.toppedUpBalance }})</small>
                        </span>
                      </div>
                    </template>
                    <span v-else-if="balanceLoading" class="deepseek-balance-bar__msg">
                      {{ t('runMonitor.deepSeekBalanceRefreshing') }}
                    </span>
                    <span v-else-if="balanceError" class="deepseek-balance-bar__msg is-error">
                      {{ balanceError }}
                    </span>
                    <span v-else class="deepseek-balance-bar__msg">
                      {{ t('runMonitor.deepSeekBalanceEmpty') }}
                    </span>
                  </div>
                </div>
                <ElButton
                  size="small"
                  plain
                  :loading="balanceLoading"
                  :disabled="!canSubmit"
                  @click="emit('refresh-balance', { ...form })"
                >
                  {{ t('runMonitor.deepSeekBalanceRefresh') }}
                </ElButton>
              </section>

              <!-- Advanced Settings (Timeout) -->
              <div class="advanced-settings-row">
                <div class="advanced-settings-row__label">
                  <ElIcon><SetUp /></ElIcon>
                  <span>{{ t('runMonitor.modelAdvanced') }}</span>
                </div>
                <div class="advanced-settings-row__ctrl">
                  <span>{{ t('runMonitor.modelTimeout') }}</span>
                  <ElInputNumber v-model="form.timeoutSeconds" size="small" :min="1" :max="120" :step="5" />
                  <span class="unit-text">{{ t('runMonitor.seconds') }}</span>
                </div>
              </div>
            </template>

            <!-- Rules / Built-in Provider View -->
            <div v-else class="rules-explainer">
              <span class="rules-explainer__icon"><ElIcon><Operation /></ElIcon></span>
              <div class="rules-explainer__content">
                <strong>{{ t('runMonitor.modelRulesReadyTitle') }}</strong>
                <p>{{ t('runMonitor.modelRulesReadyDescription') }}</p>
              </div>
            </div>
          </ElForm>

          <!-- Test result banner -->
          <div
            v-if="testMessage"
            class="model-test-result"
            :class="testSucceeded ? 'is-success' : 'is-warning'"
            role="status"
          >
            <ElIcon><CircleCheckFilled v-if="testSucceeded" /><WarningFilled v-else /></ElIcon>
            <div>
              <strong>{{ testSucceeded ? t('runMonitor.modelTestPassed') : t('runMonitor.modelTestAttention') }}</strong>
              <span>{{ testMessage }}</span>
            </div>
          </div>
        </section>
      </div>
    </div>

    <template #footer>
      <div class="model-config-dialog__footer">
        <ElButton
          v-if="loaded && config.configured && config.provider === 'openai-compatible' && usesStoredConnection"
          type="danger"
          plain
          size="default"
          :loading="clearing"
          @click="confirmClearKey"
        >
          {{ t('runMonitor.modelClearKey') }}
        </ElButton>
        <div class="model-config-dialog__footer-spacer" />
        <span v-if="loaded" class="model-config-dialog__footer-hint">
          {{ t('runMonitor.modelTestBeforeSave') }}
        </span>
        <div v-if="loaded" class="model-config-dialog__actions">
          <ElButton :loading="testing" :disabled="!canSubmit" @click="emit('test', { ...form })">
            <ElIcon><Connection /></ElIcon>{{ t('runMonitor.modelTestConnection') }}
          </ElButton>
          <ElButton type="primary" :loading="saving" :disabled="!canSubmit" @click="emit('save', { ...form })">
            {{ t('runMonitor.modelSave') }}
          </ElButton>
        </div>
      </div>
    </template>
  </ElDialog>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  ElButton, ElDialog, ElForm, ElFormItem, ElIcon, ElInput, ElInputNumber,
  ElMessageBox, ElOption, ElSelect, ElTag, ElAlert,
} from 'element-plus'
import {
  ArrowRight, CircleCheckFilled, Connection, Key, Link, MagicStick,
  Document, Operation, SetUp, TopRight, WarningFilled, Wallet,
} from '@element-plus/icons-vue'

import type { DeepSeekBalance, ModelConfig, ModelConfigDraft } from '../modelConfigTypes'

type ProviderPresetId =
  | 'rules'
  | 'openai'
  | 'deepseek'
  | 'openrouter'
  | 'gemini'
  | 'qwen'
  | 'volcengine'
  | 'moonshot'
  | 'zhipu'
  | 'siliconflow'
  | 'groq'
  | 'custom'

interface ProviderPreset {
  id: ProviderPresetId
  name: string
  mark: string
  color: string
  soft: string
  endpoint: string
  models: ProviderModelOption[]
  descriptionKey: string
  detailKey: string
  docsUrl: string
  verifiedAt: string
  catalogNoteKey?: string
  modelPlaceholderKey?: string
}

type ModelStatus = 'production' | 'preview' | 'alias' | 'sunset'

interface ProviderModelOption {
  id: string
  status: ModelStatus
  capabilityKey: string
}

const verifiedAt = '2026-08-13'

function model(id: string, capabilityKey: string, status: ModelStatus = 'production'): ProviderModelOption {
  return { id, capabilityKey: `runMonitor.${capabilityKey}`, status }
}

const providerPresets: ProviderPreset[] = [
  {
    id: 'rules', name: 'Built-in', mark: 'IN', color: '#0f766e', soft: '#e3f4f1', endpoint: '', models: [],
    descriptionKey: 'runMonitor.modelProviderRulesDesc', detailKey: 'runMonitor.modelProviderRulesDetail',
    docsUrl: '', verifiedAt,
  },
  {
    id: 'deepseek', name: 'DeepSeek', mark: 'DS', color: '#3566d6', soft: '#eaf0ff',
    endpoint: 'https://api.deepseek.com/chat/completions',
    models: [
      model('deepseek-v4-pro', 'modelCapabilityDeepSeekPro'),
      model('deepseek-v4-flash', 'modelCapabilityDeepSeekFlash'),
    ],
    descriptionKey: 'runMonitor.modelProviderDeepSeekDesc', detailKey: 'runMonitor.modelProviderDeepSeekDetail',
    docsUrl: 'https://api-docs.deepseek.com/quick_start/pricing/', verifiedAt,
    catalogNoteKey: 'runMonitor.modelCatalogDeepSeek',
  },
  {
    id: 'openai', name: 'OpenAI', mark: 'OA', color: '#111827', soft: '#eef0f3',
    endpoint: 'https://api.openai.com/v1/chat/completions',
    models: [
      model('gpt-5.6-sol', 'modelCapabilityOpenAiSol'),
      model('gpt-5.6-terra', 'modelCapabilityOpenAiTerra'),
      model('gpt-5.6-luna', 'modelCapabilityOpenAiLuna'),
    ],
    descriptionKey: 'runMonitor.modelProviderOpenAiDesc', detailKey: 'runMonitor.modelProviderOpenAiDetail',
    docsUrl: 'https://developers.openai.com/api/docs/models', verifiedAt,
    catalogNoteKey: 'runMonitor.modelCatalogTextOnly',
  },
  {
    id: 'qwen', name: '通义千问 Qwen', mark: 'QW', color: '#615ced', soft: '#eeedff',
    endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    models: [
      model('qwen3.8-max-preview', 'modelCapabilityQwen38Max', 'preview'),
      model('qwen3.7-max', 'modelCapabilityQwen37Max'),
      model('qwen3.7-plus', 'modelCapabilityQwen37Plus'),
      model('qwen3.6-flash', 'modelCapabilityQwen36Flash'),
      model('qwen3-coder-plus', 'modelCapabilityQwenCoderPlus'),
      model('qwen3-coder-flash', 'modelCapabilityQwenCoderFlash'),
      model('qwen3-coder-next', 'modelCapabilityQwenCoderNext'),
      model('qwen-long', 'modelCapabilityQwenLong'),
    ],
    descriptionKey: 'runMonitor.modelProviderQwenDesc', detailKey: 'runMonitor.modelProviderQwenDetail',
    docsUrl: 'https://help.aliyun.com/zh/model-studio/text-generation-model/', verifiedAt,
    catalogNoteKey: 'runMonitor.modelCatalogQwen',
  },
  {
    id: 'gemini', name: 'Google Gemini', mark: 'GM', color: '#1473e6', soft: '#e8f2ff',
    endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    models: [
      model('gemini-3.6-flash', 'modelCapabilityGemini36Flash'),
      model('gemini-3.5-flash', 'modelCapabilityGemini35Flash'),
      model('gemini-3.5-flash-lite', 'modelCapabilityGemini35FlashLite'),
      model('gemini-3.1-flash-lite', 'modelCapabilityGemini31FlashLite'),
      model('gemini-3.1-pro-preview', 'modelCapabilityGemini31Pro', 'preview'),
      model('gemini-3-flash-preview', 'modelCapabilityGemini3Flash', 'preview'),
      model('gemini-2.5-pro', 'modelCapabilityGemini25Pro'),
      model('gemini-2.5-flash', 'modelCapabilityGemini25Flash'),
      model('gemini-2.5-flash-lite', 'modelCapabilityGemini25FlashLite'),
    ],
    descriptionKey: 'runMonitor.modelProviderGeminiDesc', detailKey: 'runMonitor.modelProviderGeminiDetail',
    docsUrl: 'https://ai.google.dev/gemini-api/docs/models', verifiedAt,
    catalogNoteKey: 'runMonitor.modelCatalogGemini',
  },
  {
    id: 'moonshot', name: 'Kimi (Moonshot)', mark: 'KM', color: '#171717', soft: '#f0f0f0',
    endpoint: 'https://api.moonshot.cn/v1/chat/completions',
    models: [
      model('kimi-k3', 'modelCapabilityKimiK3'),
      model('kimi-k2.7-code', 'modelCapabilityKimiK27Code'),
      model('kimi-k2.7-code-highspeed', 'modelCapabilityKimiK27CodeFast'),
      model('kimi-k2.6', 'modelCapabilityKimiK26'),
      model('kimi-k2.5', 'modelCapabilityKimiK25', 'sunset'),
    ],
    descriptionKey: 'runMonitor.modelProviderMoonshotDesc', detailKey: 'runMonitor.modelProviderMoonshotDetail',
    docsUrl: 'https://platform.kimi.com/docs/models', verifiedAt,
    catalogNoteKey: 'runMonitor.modelCatalogKimi',
  },
  {
    id: 'zhipu', name: '智谱 Zhipu AI', mark: 'GL', color: '#315efb', soft: '#eaf0ff',
    endpoint: 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
    models: [
      model('glm-5.2', 'modelCapabilityGlm52'),
      model('glm-5.1', 'modelCapabilityGlm51'),
      model('glm-5-turbo', 'modelCapabilityGlm5Turbo'),
      model('glm-5', 'modelCapabilityGlm5'),
      model('glm-4.7', 'modelCapabilityGlm47'),
      model('glm-4.6', 'modelCapabilityGlm46'),
      model('glm-4.5-air', 'modelCapabilityGlm45Air'),
      model('glm-4.5-airx', 'modelCapabilityGlm45AirX'),
      model('glm-4.5-flash', 'modelCapabilityGlm45Flash'),
      model('glm-4-flash-250414', 'modelCapabilityGlm4Flash'),
      model('glm-4-flashx-250414', 'modelCapabilityGlm4FlashX'),
    ],
    descriptionKey: 'runMonitor.modelProviderZhipuDesc', detailKey: 'runMonitor.modelProviderZhipuDetail',
    docsUrl: 'https://docs.bigmodel.cn/cn/guide/start/model-overview', verifiedAt,
    catalogNoteKey: 'runMonitor.modelCatalogTextOnly',
  },
  {
    id: 'volcengine', name: '火山引擎 (豆包)', mark: 'DB', color: '#1769e0', soft: '#e8f1ff',
    endpoint: 'https://ark.cn-beijing.volces.com/api/v3/chat/completions', models: [],
    descriptionKey: 'runMonitor.modelProviderVolcengineDesc', detailKey: 'runMonitor.modelProviderVolcengineDetail',
    docsUrl: 'https://www.volcengine.com/docs/82379/1554711', verifiedAt,
    catalogNoteKey: 'runMonitor.modelCatalogVolcengine',
    modelPlaceholderKey: 'runMonitor.modelEndpointIdPlaceholder',
  },
  {
    id: 'siliconflow', name: 'SiliconFlow 硅基流动', mark: 'SF', color: '#e34937', soft: '#fff0ed',
    endpoint: 'https://api.siliconflow.cn/v1/chat/completions',
    models: [model('Pro/zai-org/GLM-4.7', 'modelCapabilitySiliconExample')],
    descriptionKey: 'runMonitor.modelProviderSiliconFlowDesc', detailKey: 'runMonitor.modelProviderSiliconFlowDetail',
    docsUrl: 'https://docs.siliconflow.cn/cn/api-reference/models/get-model-list', verifiedAt,
    catalogNoteKey: 'runMonitor.modelCatalogSiliconFlow',
  },
  {
    id: 'openrouter', name: 'OpenRouter', mark: 'OR', color: '#6d28d9', soft: '#f0eaff',
    endpoint: 'https://openrouter.ai/api/v1/chat/completions',
    models: [
      model('~openai/gpt-latest', 'modelCapabilityOpenRouterLatest', 'alias'),
      model('openrouter/auto', 'modelCapabilityOpenRouterAuto', 'alias'),
    ],
    descriptionKey: 'runMonitor.modelProviderOpenRouterDesc', detailKey: 'runMonitor.modelProviderOpenRouterDetail',
    docsUrl: 'https://openrouter.ai/docs/guides/overview/models', verifiedAt,
    catalogNoteKey: 'runMonitor.modelCatalogOpenRouter',
  },
  {
    id: 'groq', name: 'Groq', mark: 'GQ', color: '#f05a28', soft: '#fff0e8',
    endpoint: 'https://api.groq.com/openai/v1/chat/completions',
    models: [
      model('openai/gpt-oss-120b', 'modelCapabilityGroqGpt120'),
      model('openai/gpt-oss-20b', 'modelCapabilityGroqGpt20'),
      model('groq/compound', 'modelCapabilityGroqCompound'),
      model('groq/compound-mini', 'modelCapabilityGroqCompoundMini'),
      model('qwen/qwen3.6-27b', 'modelCapabilityGroqQwen', 'preview'),
      model('llama-3.3-70b-versatile', 'modelCapabilityGroqLlama70', 'sunset'),
      model('llama-3.1-8b-instant', 'modelCapabilityGroqLlama8', 'sunset'),
    ],
    descriptionKey: 'runMonitor.modelProviderGroqDesc', detailKey: 'runMonitor.modelProviderGroqDetail',
    docsUrl: 'https://console.groq.com/docs/models', verifiedAt,
    catalogNoteKey: 'runMonitor.modelCatalogGroq',
  },
  {
    id: 'custom', name: 'Custom API 自定义', mark: '</>', color: '#64748b', soft: '#edf1f5', endpoint: '', models: [],
    descriptionKey: 'runMonitor.modelProviderCustomDesc', detailKey: 'runMonitor.modelProviderCustomDetail',
    docsUrl: '', verifiedAt,
  },
]

const props = withDefaults(defineProps<{
  open: boolean
  config: ModelConfig
  draft: ModelConfigDraft
  loading?: boolean
  loaded?: boolean
  saving?: boolean
  testing?: boolean
  clearing?: boolean
  errorMessage?: string
  testMessage?: string
  testSucceeded?: boolean
  balanceLoading?: boolean
  deepSeekBalance?: DeepSeekBalance | null
  balanceError?: string
}>(), {
  loading: false, loaded: false, saving: false, testing: false, clearing: false,
  errorMessage: '', testMessage: '', testSucceeded: false, balanceLoading: false,
  deepSeekBalance: null, balanceError: '',
})

const emit = defineEmits<{
  'update:open': [open: boolean]
  save: [draft: ModelConfigDraft]
  test: [draft: ModelConfigDraft]
  'refresh-balance': [draft: ModelConfigDraft]
  'clear-key': [draft: ModelConfigDraft]
  reload: []
}>()

const { t } = useI18n()
const form = reactive<ModelConfigDraft>({
  provider: 'rules', endpoint: '', model: '', apiKey: '', timeoutSeconds: 12,
})
const selectedProviderId = ref<ProviderPresetId>('rules')
const selectedPreset = computed(() => findPreset(selectedProviderId.value))
const selectedModel = computed(() => selectedPreset.value.models.find((item) => item.id === form.model))
const activePreset = computed(() => props.config.provider === 'rules'
  ? findPreset('rules')
  : findPreset(inferProviderId(props.config.endpoint)))
const usesStoredConnection = computed(() => props.config.provider === 'openai-compatible'
  && props.config.configured
  && normalizeEndpoint(props.config.endpoint) === normalizeEndpoint(form.endpoint))
const canSubmit = computed(() => {
  if (form.provider === 'rules') return true
  const hasKey = Boolean(form.apiKey.trim()) || usesStoredConnection.value
  return Boolean(form.endpoint.trim() && form.model.trim() && hasKey)
})
const visibleDeepSeekBalance = computed(() => {
  const balance = props.deepSeekBalance
  if (!balance) return null
  const enteredKey = form.apiKey.trim()
  if (!enteredKey) return balance
  return balance.keyHint === `****${enteredKey.slice(-4)}` ? balance : null
})

watch(() => props.draft, resetForm, { deep: true })

function resetForm(): void {
  Object.assign(form, props.draft, { apiKey: '' })
  selectedProviderId.value = props.draft.provider === 'rules'
    ? 'rules'
    : inferProviderId(props.draft.endpoint)
}

function selectProvider(preset: ProviderPreset): void {
  if (selectedProviderId.value === preset.id) return
  selectedProviderId.value = preset.id
  if (preset.id === 'rules') {
    Object.assign(form, { provider: 'rules', endpoint: '', model: '', apiKey: '' })
    return
  }
  const isSavedPreset = props.config.provider === 'openai-compatible'
    && inferProviderId(props.config.endpoint) === preset.id
  Object.assign(form, {
    provider: 'openai-compatible',
    endpoint: isSavedPreset ? props.config.endpoint : preset.endpoint,
    model: isSavedPreset ? props.config.model : (preset.models[0]?.id ?? ''),
    apiKey: '',
  })
}

function statusLabel(status: ModelStatus): string {
  return status.charAt(0).toUpperCase() + status.slice(1)
}

function findPreset(id: ProviderPresetId): ProviderPreset {
  return providerPresets.find((preset) => preset.id === id) ?? providerPresets[providerPresets.length - 1]
}

function inferProviderId(endpoint: string): ProviderPresetId {
  const normalized = endpoint.toLowerCase()
  if (normalized.includes('api.openai.com')) return 'openai'
  if (normalized.includes('api.deepseek.com')) return 'deepseek'
  if (normalized.includes('openrouter.ai')) return 'openrouter'
  if (normalized.includes('generativelanguage.googleapis.com')) return 'gemini'
  if (normalized.includes('dashscope.aliyuncs.com')) return 'qwen'
  if (normalized.includes('volces.com')) return 'volcengine'
  if (normalized.includes('api.moonshot.cn')) return 'moonshot'
  if (normalized.includes('open.bigmodel.cn')) return 'zhipu'
  if (normalized.includes('api.siliconflow.cn')) return 'siliconflow'
  if (normalized.includes('api.groq.com')) return 'groq'
  return 'custom'
}

function normalizeEndpoint(endpoint: string): string {
  return endpoint.trim().replace(/\/+$/, '').toLowerCase()
}

function currencySymbol(currency: string): string {
  if (currency === 'CNY') return '¥'
  if (currency === 'USD') return '$'
  return currency.slice(0, 1)
}

async function confirmClearKey(): Promise<void> {
  try {
    await ElMessageBox.confirm(
      t('runMonitor.modelClearKeyConfirm'),
      t('runMonitor.modelClearKey'),
      { type: 'warning', confirmButtonText: t('runMonitor.modelClearKey') },
    )
    emit('clear-key', { ...form, apiKey: '' })
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') throw error
  }
}
</script>

<style scoped>
.model-config-dialog__body {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

.model-config-load-error {
  display: grid;
  grid-template-columns: 42px minmax(0, 1fr) auto;
  align-items: center;
  gap: 14px;
  margin-top: 40px;
  padding: 18px;
  border: 1px solid #ead8d5;
  border-radius: 12px;
  background: #fff8f6;
}

.model-config-load-error__icon {
  display: grid;
  width: 42px;
  height: 42px;
  place-items: center;
  border-radius: 10px;
  background: #fbe6e2;
  color: #d95a4e;
  font-size: 20px;
}

.model-config-load-error strong { color: #4a3330; font-size: 14px; }
.model-config-load-error p { margin: 4px 0 0; color: #8a6762; font-size: 12px; line-height: 1.5; }

/* Header */
.model-config-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
}

.model-config-heading__main {
  display: flex;
  align-items: center;
  gap: 14px;
}

.model-config-heading__icon {
  display: grid;
  flex: 0 0 40px;
  width: 40px;
  height: 40px;
  place-items: center;
  border: 1px solid #c0e3dc;
  border-radius: 10px;
  background: linear-gradient(135deg, #e6f7f4, #f4fbfa);
  color: #0f766e;
  font-size: 20px;
}

.model-config-heading__text { min-width: 0; }

.model-config-heading__title-row {
  display: flex;
  align-items: center;
  gap: 12px;
}

.model-config-heading h2 {
  margin: 0;
  color: #172033;
  font-size: 18px;
  font-weight: 650;
  letter-spacing: -.01em;
}

.model-config-heading p {
  margin: 3px 0 0;
  color: #7a8798;
  font-size: 12px;
}

.model-config-heading__badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border: 1px solid #d4dde5;
  border-radius: 20px;
  background: #f4f6f8;
  color: #6a7788;
  font-size: 11px;
  font-weight: 550;
}

.model-config-heading__badge .status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #a4b0be;
}

.model-config-heading__badge.is-active {
  border-color: #bee5dc;
  background: #edf8f5;
  color: #0e756c;
}

.model-config-heading__badge.is-active .status-dot {
  background: #10b981;
  box-shadow: 0 0 0 3px rgb(16 185 129 / 20%);
}

/* Workspace layout */
.model-config-workspace {
  display: grid;
  grid-template-columns: 210px minmax(0, 1fr);
  height: 100%;
  flex: 1 1 auto;
  min-height: 480px;
  border: 1px solid #e2e8ee;
  border-radius: 12px;
  background: #fff;
  overflow: hidden;
}

/* Provider Catalog (Left Sidebar) */
.provider-catalog {
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: 12px 8px;
  border-right: 1px solid #e9eff4;
  background: #f9fafb;
}

.provider-catalog__heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 8px 10px;
  color: #64748b;
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: .04em;
}

.provider-catalog__count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 10px;
  background: #e2e8f0;
  color: #475569;
  font-size: 10px;
  font-weight: 700;
}

.provider-catalog__list {
  display: flex;
  flex-direction: column;
  gap: 3px;
  overflow-y: auto;
  padding-right: 2px;
}

.provider-option {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 7px 10px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: #334155;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: all .15s ease;
}

.provider-option:hover {
  background: #edf2f7;
  color: #0f172a;
}

.provider-option.is-selected {
  border-color: color-mix(in srgb, var(--provider-accent) 25%, #e2e8f0);
  background: #fff;
  box-shadow: 0 2px 8px rgb(15 23 42 / 6%);
}

.provider-option__mark {
  display: grid;
  flex: 0 0 26px;
  width: 26px;
  height: 26px;
  place-items: center;
  border-radius: 6px;
  background: var(--provider-soft);
  color: var(--provider-accent);
  font-family: "SFMono-Regular", Consolas, monospace;
  font-size: 10px;
  font-weight: 750;
  letter-spacing: -.03em;
}

.provider-option__mark--large {
  width: 36px;
  height: 36px;
  border-radius: 9px;
  font-size: 12px;
}

.provider-option__name {
  flex: 1;
  font-size: 12.5px;
  font-weight: 550;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.provider-option.is-selected .provider-option__name {
  color: #0f172a;
  font-weight: 650;
}

.provider-option__tag {
  flex-shrink: 0;
  font-size: 10px;
  padding: 0 4px;
  height: 18px;
  line-height: 16px;
}

.provider-option__arrow {
  flex-shrink: 0;
  font-size: 12px;
  color: #94a3b8;
  opacity: 0;
  transition: opacity .15s ease;
}

.provider-option.is-selected .provider-option__arrow {
  color: var(--provider-accent);
  opacity: 1;
}

/* Connection Panel (Right side) */
.connection-panel {
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: 20px 24px;
  overflow-y: auto;
}

.connection-panel__header {
  margin-bottom: 20px;
}

.connection-panel__identity {
  display: flex;
  align-items: flex-start;
  gap: 14px;
}

.connection-panel__titles {
  flex: 1;
  min-width: 0;
}

.connection-panel__title-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.connection-panel__title-row h3 {
  margin: 0;
  color: #0f172a;
  font-size: 17px;
  font-weight: 650;
}

.connection-panel__desc {
  margin: 5px 0 0;
  color: #64748b;
  font-size: 12px;
  line-height: 1.5;
}

/* Form Styles */
.connection-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px 16px;
}

.form-grid__full {
  grid-column: 1 / -1;
  margin-bottom: 0 !important;
}

.form-grid__half {
  margin-bottom: 0 !important;
}

.field-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
}

.field-docs-link {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  color: #0f766e;
  font-size: 11px;
  font-weight: normal;
  text-decoration: none;
}

.field-docs-link:hover {
  text-decoration: underline;
}

/* Selected Model Capability Banner */
.model-capability-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  background: #f8fafc;
}

.model-capability-text {
  color: #475569;
  font-size: 12px;
  line-height: 1.4;
}

.model-option-row {
  display: flex;
  min-width: 320px;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 4px 0;
}

.model-option-row__copy { min-width: 0; }
.model-option-row__copy strong {
  display: block;
  color: #1e293b;
  font-family: "SFMono-Regular", Consolas, monospace;
  font-size: 12px;
}
.model-option-row__copy small {
  display: block;
  margin-top: 2px;
  color: #64748b;
  font-size: 11px;
}

.model-status {
  display: inline-flex;
  align-items: center;
  padding: 2px 6px;
  border: 1px solid #cfe2dc;
  border-radius: 999px;
  background: #edf8f4;
  color: #16745d;
  font-size: 10px;
  font-weight: 600;
  line-height: 1.2;
}

.model-status.is-preview { border-color: #e9d8fd; background: #faf5ff; color: #7e22ce; }
.model-status.is-alias { border-color: #bae6fd; background: #f0f9ff; color: #0369a1; }
.model-status.is-sunset { border-color: #fed7aa; background: #fff7ed; color: #c2410c; }

/* DeepSeek Balance Bar */
.deepseek-balance-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 10px 14px;
  border: 1px solid #dbeafe;
  border-radius: 9px;
  background: linear-gradient(135deg, #f0f7ff, #f8fbff);
}

.deepseek-balance-bar__left {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.deepseek-balance-bar__icon {
  display: grid;
  flex: 0 0 30px;
  width: 30px;
  height: 30px;
  place-items: center;
  border-radius: 7px;
  background: #dbeafe;
  color: #2563eb;
  font-size: 16px;
}

.deepseek-balance-bar__info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.deepseek-balance-bar__label {
  color: #64748b;
  font-size: 11px;
  font-weight: 600;
}

.deepseek-balance-bar__values {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 14px;
}

.balance-value-item {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
}

.balance-value-item strong {
  color: #0f172a;
  font-size: 14px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.balance-value-item small {
  color: #64748b;
  font-size: 11px;
}

.deepseek-balance-bar__msg {
  color: #64748b;
  font-size: 12px;
}

.deepseek-balance-bar__msg.is-error {
  color: #dc2626;
}

/* Advanced Settings */
.advanced-settings-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-top: 10px;
  border-top: 1px solid #f1f5f9;
}

.advanced-settings-row__label {
  display: flex;
  align-items: center;
  gap: 6px;
  color: #64748b;
  font-size: 12px;
  font-weight: 550;
}

.advanced-settings-row__ctrl {
  display: flex;
  align-items: center;
  gap: 8px;
  color: #475569;
  font-size: 12px;
}

.advanced-settings-row__ctrl :deep(.el-input-number) {
  width: 108px;
}

.unit-text {
  color: #64748b;
  font-size: 12px;
}

/* Rules Built-in Explainer */
.rules-explainer {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  padding: 18px 20px;
  border: 1px solid #ccfbf1;
  border-radius: 10px;
  background: #f0fdfa;
}

.rules-explainer__icon {
  display: grid;
  flex: 0 0 36px;
  width: 36px;
  height: 36px;
  place-items: center;
  border-radius: 8px;
  background: #ccfbf1;
  color: #0f766e;
  font-size: 18px;
}

.rules-explainer__content strong {
  display: block;
  color: #134e4a;
  font-size: 13px;
}

.rules-explainer__content p {
  margin: 6px 0 0;
  color: #115e59;
  font-size: 12px;
  line-height: 1.6;
}

/* Test Result Banner */
.model-test-result {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  margin-top: 14px;
  padding: 10px 14px;
  border: 1px solid #fed7aa;
  border-radius: 8px;
  background: #fff7ed;
  color: #9a3412;
  font-size: 12px;
}

.model-test-result.is-success {
  border-color: #bbf7d0;
  background: #f0fdf4;
  color: #166534;
}

.model-test-result strong {
  display: block;
  font-size: 12.5px;
}

.model-test-result span {
  display: block;
  margin-top: 2px;
  color: #475569;
  font-size: 11.5px;
  overflow-wrap: anywhere;
}

/* Footer */
.model-config-dialog__footer {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
}

.model-config-dialog__footer-spacer {
  flex: 1;
}

.model-config-dialog__footer-hint {
  color: #94a3b8;
  font-size: 12px;
}

.model-config-dialog__actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

/* Element Plus Custom Overrides */
:global(.model-config-dialog.el-dialog) {
  display: flex;
  flex-direction: column;
  max-height: calc(100dvh - 32px);
  margin: 16px auto;
  border-radius: 14px;
  overflow: hidden;
  box-shadow: 0 20px 40px rgb(0 0 0 / 12%);
}

:global(.model-config-dialog .el-dialog__header) {
  flex: 0 0 auto;
  margin: 0;
  padding: 16px 24px;
  border-bottom: 1px solid #e9eff4;
}

:global(.model-config-dialog .el-dialog__body) {
  flex: 1 1 auto;
  min-height: 0;
  padding: 16px 24px;
  overflow: hidden;
}

:global(.model-config-dialog .el-dialog__footer) {
  flex: 0 0 auto;
  padding: 12px 24px 16px;
  border-top: 1px solid #e9eff4;
  background: #fafbfc;
}

:global(.model-config-dialog .el-form-item__label) {
  height: auto;
  padding-bottom: 6px;
  color: #334155;
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.3;
}

:global(.model-config-dialog .el-input__wrapper),
:global(.model-config-dialog .el-select__wrapper) {
  min-height: 36px;
  border-radius: 8px;
  box-shadow: 0 0 0 1px #cbd5e1 inset;
}

:global(.model-config-dialog .el-select) {
  width: 100%;
}

:global(.model-config-dialog .el-button) {
  border-radius: 8px;
}

:global(.model-config-dialog .el-button--primary) {
  --el-button-bg-color: #0f766e;
  --el-button-border-color: #0f766e;
  --el-button-hover-bg-color: #115e59;
  --el-button-hover-border-color: #115e59;
}

/* Dark Mode Support */
:global(html.dark .model-config-dialog) {
  background: #0f172a;
}

:global(html.dark .model-config-heading h2),
:global(html.dark .connection-panel__title-row h3) {
  color: #f8fafc;
}

:global(html.dark .model-config-heading__icon) {
  border-color: #134e4a;
  background: #042f2e;
}

:global(html.dark .model-config-heading__badge) {
  border-color: #334155;
  background: #1e293b;
  color: #94a3b8;
}

:global(html.dark .model-config-workspace) {
  border-color: #334155;
  background: #0f172a;
}

:global(html.dark .provider-catalog) {
  border-color: #334155;
  background: #1e293b;
}

:global(html.dark .provider-option) {
  color: #cbd5e1;
}

:global(html.dark .provider-option:hover) {
  background: #334155;
}

:global(html.dark .provider-option.is-selected) {
  background: #0f172a;
  border-color: #475569;
}

:global(html.dark .provider-option.is-selected .provider-option__name) {
  color: #f8fafc;
}

:global(html.dark .model-capability-banner) {
  border-color: #334155;
  background: #1e293b;
}

:global(html.dark .deepseek-balance-bar) {
  border-color: #1e3a8a;
  background: linear-gradient(135deg, #172554, #0f172a);
}

:global(html.dark .rules-explainer) {
  border-color: #134e4a;
  background: #042f2e;
}

:global(html.dark .rules-explainer__content strong) {
  color: #5eead4;
}

:global(html.dark .rules-explainer__content p) {
  color: #99f6e4;
}

:global(html.dark .model-config-dialog .el-dialog__header),
:global(html.dark .model-config-dialog .el-dialog__footer) {
  border-color: #334155;
}

:global(html.dark .model-config-dialog .el-dialog__footer) {
  background: #0b1120;
}

@media (max-width: 768px) {
  .model-config-workspace {
    grid-template-columns: 1fr;
    grid-template-rows: auto minmax(0, 1fr);
  }
  .provider-catalog {
    border-right: none;
    border-bottom: 1px solid #e2e8f0;
  }
  .provider-catalog__list {
    flex-direction: row;
    overflow-x: auto;
  }
  .provider-option {
    width: auto;
    white-space: nowrap;
  }
  .form-grid {
    grid-template-columns: 1fr;
  }
  .form-grid__half {
    grid-column: 1 / -1;
  }
}
</style>
