<template>
  <ElDialog
    :model-value="open"
    :aria-label="t('runMonitor.modelConfigTitle')"
    width="min(1120px, calc(100vw - 24px))"
    append-to-body
    destroy-on-close
    class="model-config-dialog"
    @update:model-value="emit('update:open', $event)"
    @opened="resetForm"
  >
    <template #header>
      <div class="model-config-heading">
        <span class="model-config-heading__icon" aria-hidden="true">
          <ElIcon><MagicStick /></ElIcon>
        </span>
        <div>
          <h2>{{ t('runMonitor.modelConfigTitle') }}</h2>
          <p>{{ t('runMonitor.modelConfigDescription') }}</p>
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

      <section v-if="loaded" class="model-config-status" :class="{ 'is-active': config.configured }">
        <span class="model-config-status__icon" aria-hidden="true">
          <ElIcon><CircleCheckFilled v-if="config.configured" /><Connection v-else /></ElIcon>
        </span>
        <div class="model-config-status__copy">
          <span class="model-config-status__eyebrow">{{ t('runMonitor.modelCurrentConnection') }}</span>
          <strong>{{ config.configured ? t('runMonitor.modelConfigured') : t('runMonitor.modelNotConfigured') }}</strong>
          <small v-if="config.provider === 'rules'">{{ t('runMonitor.modelProviderRulesDesc') }}</small>
          <small v-else class="model-config-status__endpoint" :title="config.endpoint">{{ config.endpoint }}</small>
        </div>
        <div class="model-config-status__meta">
          <span class="model-config-state">
            <i />{{ config.configured ? t('runMonitor.modelActive') : t('runMonitor.modelInactive') }}
          </span>
          <ElTag effect="plain" round>{{ activePreset.name }}</ElTag>
        </div>
      </section>

      <div v-if="loaded" class="model-config-workspace">
        <aside class="provider-catalog" :aria-label="t('runMonitor.modelChooseProvider')">
          <div class="provider-catalog__heading">
            <div>
              <strong>{{ t('runMonitor.modelChooseProvider') }}</strong>
              <span>{{ t('runMonitor.modelProviderCatalogHint') }}</span>
            </div>
            <span class="provider-catalog__count">{{ providerPresets.length }}</span>
          </div>

          <div class="provider-catalog__list" role="listbox">
            <button
              v-for="preset in providerPresets"
              :key="preset.id"
              type="button"
              class="provider-option"
              :class="{ 'is-selected': selectedProviderId === preset.id }"
              :style="{ '--provider-accent': preset.color, '--provider-soft': preset.soft }"
              role="option"
              :aria-selected="selectedProviderId === preset.id"
              @click="selectProvider(preset)"
            >
              <span class="provider-option__mark">{{ preset.mark }}</span>
              <span class="provider-option__copy">
                <strong>{{ preset.name }}</strong>
                <small>{{ t(preset.descriptionKey) }}</small>
              </span>
              <ElIcon class="provider-option__arrow"><ArrowRight /></ElIcon>
            </button>
          </div>
        </aside>

        <section class="connection-panel">
          <div class="connection-panel__heading">
            <div class="connection-panel__identity">
              <span
                class="provider-option__mark provider-option__mark--large"
                :style="{ '--provider-accent': selectedPreset.color, '--provider-soft': selectedPreset.soft }"
              >{{ selectedPreset.mark }}</span>
              <div>
                <span>{{ t('runMonitor.modelConnectionDetails') }}</span>
                <h3>{{ selectedPreset.name }}</h3>
              </div>
            </div>
            <ElTag v-if="form.provider === 'openai-compatible'" type="info" effect="plain" round>
              {{ t('runMonitor.modelCompatibleProtocol') }}
            </ElTag>
            <ElTag v-else type="success" effect="plain" round>
              {{ t('runMonitor.modelLocalProtocol') }}
            </ElTag>
          </div>

          <p class="connection-panel__description">{{ t(selectedPreset.detailKey) }}</p>

          <ElForm
            class="connection-form"
            :class="{ 'has-balance': selectedProviderId === 'deepseek' }"
            :model="form"
            label-position="top"
            :disabled="loading"
            @submit.prevent
          >
            <template v-if="form.provider === 'openai-compatible'">
              <ElFormItem class="model-field model-field--endpoint" :label="t('runMonitor.modelEndpoint')" required>
                <ElInput
                  v-model="form.endpoint"
                  :placeholder="selectedPreset.endpoint || 'https://example.com/v1/chat/completions'"
                  clearable
                >
                  <template #prefix><ElIcon><Link /></ElIcon></template>
                </ElInput>
                <small class="model-config-field-hint">{{ t('runMonitor.modelEndpointHint') }}</small>
              </ElFormItem>

              <ElFormItem class="model-field model-field--model" :label="t('runMonitor.modelName')" required>
                <ElSelect
                  v-model="form.model"
                  filterable
                  allow-create
                  default-first-option
                  clearable
                  :placeholder="t(selectedPreset.modelPlaceholderKey || 'runMonitor.modelNamePlaceholder')"
                >
                  <ElOption
                    v-for="model in selectedPreset.models"
                    :key="model.id"
                    :label="model.id"
                    :value="model.id"
                  >
                    <div class="model-option-row">
                      <div class="model-option-row__copy">
                        <strong>{{ model.id }}</strong>
                        <small>{{ t(model.capabilityKey) }}</small>
                      </div>
                      <span class="model-status" :class="`is-${model.status}`">
                        {{ t(`runMonitor.modelStatus${statusLabel(model.status)}`) }}
                      </span>
                    </div>
                  </ElOption>
                </ElSelect>
                <div v-if="selectedPreset.docsUrl" class="model-catalog-source">
                  <span>
                    <ElIcon><Document /></ElIcon>
                    {{ t('runMonitor.modelVerifiedAt', { date: selectedPreset.verifiedAt }) }}
                  </span>
                  <a :href="selectedPreset.docsUrl" target="_blank" rel="noopener noreferrer">
                    {{ t('runMonitor.modelOfficialDocs') }}<ElIcon><TopRight /></ElIcon>
                  </a>
                </div>
                <div v-if="selectedModel" class="model-capability-card">
                  <span class="model-status" :class="`is-${selectedModel.status}`">
                    {{ t(`runMonitor.modelStatus${statusLabel(selectedModel.status)}`) }}
                  </span>
                  <p>{{ t(selectedModel.capabilityKey) }}</p>
                </div>
                <small class="model-config-field-hint">
                  {{ t(selectedPreset.catalogNoteKey || 'runMonitor.modelNameHint') }}
                </small>
              </ElFormItem>

              <ElFormItem class="model-field model-field--key" :label="t('runMonitor.modelApiKey')" :required="!usesStoredConnection">
                <ElInput
                  v-model="form.apiKey"
                  type="password"
                  show-password
                  autocomplete="new-password"
                  :placeholder="usesStoredConnection ? t('runMonitor.modelApiKeyKeep') : t('runMonitor.modelApiKeyPlaceholder')"
                >
                  <template #prefix><ElIcon><Key /></ElIcon></template>
                </ElInput>
                <small class="model-config-field-hint">
                  {{ usesStoredConnection ? t('runMonitor.modelApiKeyNeverShown') : t('runMonitor.modelApiKeyRequired') }}
                </small>
              </ElFormItem>

              <section v-if="selectedProviderId === 'deepseek'" class="deepseek-balance-panel">
                <div class="deepseek-balance-panel__heading">
                  <div>
                    <span class="deepseek-balance-panel__eyebrow">{{ t('runMonitor.deepSeekBalanceExclusive') }}</span>
                    <strong>{{ t('runMonitor.deepSeekBalanceTitle') }}</strong>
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
                </div>

                <div v-if="balanceLoading" class="deepseek-balance-panel__state">
                  <span class="deepseek-balance-panel__pulse" />
                  {{ t('runMonitor.deepSeekBalanceRefreshing') }}
                </div>
                <div v-else-if="balanceError" class="deepseek-balance-panel__state is-error" role="alert">
                  <ElIcon><WarningFilled /></ElIcon>{{ balanceError }}
                </div>
                <template v-else-if="visibleDeepSeekBalance">
                  <div class="deepseek-balance-panel__status" :class="{ 'is-unavailable': !visibleDeepSeekBalance.isAvailable }">
                    <span><ElIcon><CircleCheckFilled /></ElIcon></span>
                    <strong>
                      {{ visibleDeepSeekBalance.isAvailable
                        ? t('runMonitor.deepSeekBalanceAvailable')
                        : t('runMonitor.deepSeekBalanceUnavailable') }}
                    </strong>
                    <small>{{ visibleDeepSeekBalance.keyHint }}</small>
                  </div>
                  <div class="deepseek-balance-grid">
                    <article v-for="item in visibleDeepSeekBalance.balanceInfos" :key="item.currency">
                      <div class="deepseek-balance-grid__currency">
                        <span>{{ currencySymbol(item.currency) }}</span>{{ item.currency }}
                      </div>
                      <small>{{ t('runMonitor.deepSeekBalanceTotal') }}</small>
                      <strong>{{ item.totalBalance }}</strong>
                      <dl>
                        <div>
                          <dt>{{ t('runMonitor.deepSeekBalanceGranted') }}</dt>
                          <dd>{{ item.grantedBalance }}</dd>
                        </div>
                        <div>
                          <dt>{{ t('runMonitor.deepSeekBalanceToppedUp') }}</dt>
                          <dd>{{ item.toppedUpBalance }}</dd>
                        </div>
                      </dl>
                    </article>
                  </div>
                  <p class="deepseek-balance-panel__source">{{ t('runMonitor.deepSeekBalanceSource') }}</p>
                </template>
                <div v-else class="deepseek-balance-panel__state">
                  {{ t('runMonitor.deepSeekBalanceEmpty') }}
                </div>
              </section>
            </template>

            <div v-else class="rules-explainer model-field--wide">
              <span><ElIcon><Operation /></ElIcon></span>
              <div>
                <strong>{{ t('runMonitor.modelRulesReadyTitle') }}</strong>
                <p>{{ t('runMonitor.modelRulesReadyDescription') }}</p>
              </div>
            </div>

            <div class="model-config-advanced model-field--wide">
              <div class="model-config-advanced__title">
                <span><ElIcon><SetUp /></ElIcon>{{ t('runMonitor.modelAdvanced') }}</span>
                <small>{{ t('runMonitor.modelAdvancedHint') }}</small>
              </div>
              <div class="model-timeout-control">
                <label>{{ t('runMonitor.modelTimeout') }}</label>
                <ElInputNumber v-model="form.timeoutSeconds" size="small" :min="1" :max="120" :step="5" />
                <span>{{ t('runMonitor.seconds') }}</span>
              </div>
            </div>
          </ElForm>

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
        <ElButton v-if="!loaded" :loading="loading" @click="emit('reload')">
          {{ t('runMonitor.modelReload') }}
        </ElButton>
        <ElButton
          v-else-if="config.configured && config.provider === 'openai-compatible' && usesStoredConnection"
          type="danger"
          plain
          :loading="clearing"
          @click="confirmClearKey"
        >
          {{ t('runMonitor.modelClearKey') }}
        </ElButton>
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
  Document, Operation, SetUp, TopRight, WarningFilled,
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
    id: 'gemini', name: 'Gemini', mark: 'GM', color: '#1473e6', soft: '#e8f2ff',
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
    id: 'qwen', name: 'Qwen', mark: 'QW', color: '#615ced', soft: '#eeedff',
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
    id: 'volcengine', name: 'Doubao', mark: 'DB', color: '#1769e0', soft: '#e8f1ff',
    endpoint: 'https://ark.cn-beijing.volces.com/api/v3/chat/completions', models: [],
    descriptionKey: 'runMonitor.modelProviderVolcengineDesc', detailKey: 'runMonitor.modelProviderVolcengineDetail',
    docsUrl: 'https://www.volcengine.com/docs/82379/1554711', verifiedAt,
    catalogNoteKey: 'runMonitor.modelCatalogVolcengine',
    modelPlaceholderKey: 'runMonitor.modelEndpointIdPlaceholder',
  },
  {
    id: 'moonshot', name: 'Kimi', mark: 'KM', color: '#171717', soft: '#f0f0f0',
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
    id: 'zhipu', name: 'Zhipu AI', mark: 'GL', color: '#315efb', soft: '#eaf0ff',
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
    id: 'siliconflow', name: 'SiliconFlow', mark: 'SF', color: '#e34937', soft: '#fff0ed',
    endpoint: 'https://api.siliconflow.cn/v1/chat/completions',
    models: [model('Pro/zai-org/GLM-4.7', 'modelCapabilitySiliconExample')],
    descriptionKey: 'runMonitor.modelProviderSiliconFlowDesc', detailKey: 'runMonitor.modelProviderSiliconFlowDetail',
    docsUrl: 'https://docs.siliconflow.cn/cn/api-reference/models/get-model-list', verifiedAt,
    catalogNoteKey: 'runMonitor.modelCatalogSiliconFlow',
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
    id: 'custom', name: 'Custom API', mark: '</>', color: '#64748b', soft: '#edf1f5', endpoint: '', models: [],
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
  gap: clamp(6px, 1.2vh, 10px);
  height: 100%;
  min-height: 0;
}
.model-config-load-error {
  display: grid;
  grid-template-columns: 42px minmax(0, 1fr) auto;
  align-items: center;
  gap: 13px;
  margin-top: 86px;
  padding: 18px;
  border: 1px solid #ead8d5;
  border-radius: 13px;
  background: #fff8f6;
  box-shadow: 0 10px 28px rgb(77 43 36 / 5%);
}
.model-config-load-error__icon {
  display: grid;
  width: 42px;
  height: 42px;
  place-items: center;
  border-radius: 12px;
  background: #fbe6e2;
  color: #d95a4e;
  font-size: 19px;
}
.model-config-load-error strong { color: #4a3330; font-size: 12px; }
.model-config-load-error p { margin: 4px 0 0; color: #8a6762; font-size: 10px; line-height: 1.55; }
.model-config-heading {
  display: flex;
  align-items: center;
  gap: 12px;
}
.model-config-heading__icon {
  position: relative;
  display: grid;
  flex: 0 0 42px;
  width: 42px;
  height: 42px;
  place-items: center;
  border: 1px solid #b8ded8;
  border-radius: 13px;
  background: linear-gradient(145deg, #e1f4f1, #f4fbfa);
  color: #0f766e;
  font-size: 20px;
  box-shadow: inset 0 0 0 4px rgb(255 255 255 / 55%);
}
.model-config-heading__icon::after {
  position: absolute;
  right: -2px;
  bottom: -2px;
  width: 9px;
  height: 9px;
  border: 2px solid #fff;
  border-radius: 50%;
  background: #22a06b;
  content: '';
}
.model-config-heading h2 {
  margin: 0;
  color: #172033;
  font-size: 20px;
  font-weight: 680;
  letter-spacing: -.02em;
}
.model-config-heading p {
  margin: 4px 0 0;
  color: #7a8798;
  font-size: 12px;
}
.model-config-status {
  display: grid;
  grid-template-columns: 38px minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  padding: clamp(6px, 1vh, 9px) 12px;
  border: 1px solid #dde5ea;
  border-radius: 12px;
  background: #f7f9fb;
}
.model-config-status.is-active {
  border-color: #c9e4df;
  background: linear-gradient(90deg, #f0faf8, #f8fbfb 62%);
}
.model-config-status__icon {
  display: grid;
  width: 32px;
  height: 32px;
  place-items: center;
  border-radius: 10px;
  background: #e8edf1;
  color: #7a8798;
  font-size: 18px;
}
.is-active .model-config-status__icon { background: #dff3ee; color: #168366; }
.model-config-status__copy { min-width: 0; }
.model-config-status__eyebrow {
  display: block;
  margin-bottom: 2px;
  color: #8090a3;
  font-size: 9px;
  font-weight: 700;
  letter-spacing: .08em;
  text-transform: uppercase;
}
.model-config-status__copy strong,
.model-config-status__copy small { display: block; }
.model-config-status__copy strong { color: #273449; font-size: 12px; }
.model-config-status__copy small { margin-top: 2px; color: #758397; font-size: 10px; }
.model-config-status__endpoint { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.model-config-status__meta { display: flex; align-items: center; gap: 10px; }
.model-config-state {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: #6b788a;
  font-size: 10px;
  font-weight: 600;
}
.model-config-state i { width: 6px; height: 6px; border-radius: 50%; background: #a2adba; }
.is-active .model-config-state i { background: #22a06b; box-shadow: 0 0 0 3px #dff3e8; }
.model-config-workspace {
  display: grid;
  grid-template-columns: clamp(280px, 30vw, 330px) minmax(0, 1fr);
  height: 100%;
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
  border: 1px solid #dfe5ea;
  border-radius: 14px;
  background: #fff;
}
.provider-catalog {
  min-width: 0;
  padding: 10px;
  border-right: 1px solid #e4e9ed;
  background: #f6f8fa;
}
.provider-catalog__heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 1px 5px 8px;
}
.provider-catalog__heading strong,
.provider-catalog__heading span { display: block; }
.provider-catalog__heading strong { color: #283548; font-size: 12px; }
.provider-catalog__heading span { margin-top: 2px; color: #8995a5; font-size: 9px; }
.provider-catalog__count {
  display: grid !important;
  min-width: 22px;
  height: 22px;
  margin: 0 !important;
  place-items: center;
  border: 1px solid #dae1e7;
  border-radius: 7px;
  background: #fff;
  color: #6f7c8d !important;
  font-weight: 700;
}
.provider-catalog__list {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-content: start;
  gap: 4px;
  padding: 0;
  overflow: hidden;
}
.provider-option {
  display: grid;
  grid-template-columns: 28px minmax(0, 1fr) 10px;
  align-items: center;
  gap: 7px;
  width: 100%;
  min-height: clamp(38px, 5.4vh, 44px);
  padding: 5px 6px;
  border: 1px solid transparent;
  border-radius: 10px;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: border-color .16s ease, background .16s ease, box-shadow .16s ease, transform .16s ease;
}
.provider-option:hover { background: #fff; }
.provider-option:focus-visible { outline: 2px solid #0f766e; outline-offset: 2px; }
.provider-option.is-selected {
  border-color: color-mix(in srgb, var(--provider-accent) 30%, #dfe5ea);
  background: #fff;
  box-shadow: 0 5px 18px rgb(30 49 66 / 7%);
  transform: translateX(2px);
}
.provider-option__mark {
  display: grid;
  width: 28px;
  height: 28px;
  place-items: center;
  border-radius: 9px;
  background: var(--provider-soft);
  color: var(--provider-accent);
  font-family: "SFMono-Regular", Consolas, monospace;
  font-size: 9px;
  font-weight: 800;
  letter-spacing: -.04em;
}
.provider-option__mark--large { width: 42px; height: 42px; border-radius: 12px; font-size: 11px; }
.provider-option__copy { min-width: 0; }
.provider-option__copy strong,
.provider-option__copy small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.provider-option__copy strong { color: #293649; font-size: 11px; font-weight: 650; }
.provider-option__copy small { margin-top: 2px; color: #8a96a5; font-size: 9px; }
.provider-option__arrow { color: #b3bbc5; font-size: 11px; opacity: 0; transition: opacity .16s ease; }
.provider-option.is-selected .provider-option__arrow { color: var(--provider-accent); opacity: 1; }
.connection-panel { min-width: 0; padding: clamp(10px, 1.8vh, 16px) 18px 10px; overflow: visible; }
.connection-panel__heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.connection-panel__identity { display: flex; align-items: center; gap: 11px; }
.connection-panel__identity span:not(.provider-option__mark) {
  display: block;
  color: #8a96a5;
  font-size: 9px;
  font-weight: 650;
  letter-spacing: .04em;
  text-transform: uppercase;
}
.connection-panel__identity h3 { margin: 2px 0 0; color: #1f2d40; font-size: 16px; font-weight: 680; }
.connection-panel__description { margin: 5px 0 8px; color: #758397; font-size: 9px; line-height: 1.45; }
.connection-form {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  column-gap: 12px;
}
.model-field--endpoint { grid-area: 1 / 1; }
.model-field--key { grid-area: 1 / 2; }
.model-field--model { grid-area: 2 / 1 / 3 / 3; }
.connection-form.has-balance .model-field--model { grid-area: 2 / 1; }
.connection-form.has-balance .deepseek-balance-panel { grid-area: 2 / 2; align-self: stretch; }
.model-field--wide,
.model-config-advanced { grid-column: 1 / -1; }
.connection-form:not(.has-balance) .deepseek-balance-panel { grid-column: 1 / -1; }
.model-config-field-hint { display: block; margin-top: 5px; color: #929eac; font-size: 9px; line-height: 1.45; }
.deepseek-balance-panel {
  margin: 0 0 6px;
  padding: 8px 10px;
  border: 1px solid #d7e2fb;
  border-radius: 12px;
  background: linear-gradient(135deg, #f7f9ff 0%, #f2f7ff 58%, #f8fbff 100%);
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 80%);
}
.deepseek-balance-panel__heading,
.deepseek-balance-panel__status { display: flex; align-items: center; }
.deepseek-balance-panel__heading { justify-content: space-between; gap: 12px; }
.deepseek-balance-panel__heading strong { display: block; margin-top: 2px; color: #263753; font-size: 12px; }
.deepseek-balance-panel__eyebrow {
  color: #4c72ca;
  font-size: 8px;
  font-weight: 750;
  letter-spacing: .08em;
  text-transform: uppercase;
}
.deepseek-balance-panel__state {
  display: flex;
  align-items: center;
  gap: 7px;
  min-height: 32px;
  margin-top: 6px;
  padding: 7px 9px;
  border: 1px dashed #cdd8ec;
  border-radius: 9px;
  color: #71819b;
  font-size: 9px;
  line-height: 1.5;
}
.deepseek-balance-panel__state.is-error { border-color: #efcbc7; background: #fff6f5; color: #bd5048; }
.deepseek-balance-panel__pulse {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #3566d6;
  box-shadow: 0 0 0 4px rgb(53 102 214 / 13%);
}
.deepseek-balance-panel__status { gap: 7px; margin-top: 6px; color: #16805f; }
.deepseek-balance-panel__status > span { display: grid; place-items: center; font-size: 13px; }
.deepseek-balance-panel__status strong { font-size: 9px; }
.deepseek-balance-panel__status small { margin-left: auto; color: #8996a9; font-family: Consolas, monospace; font-size: 8px; }
.deepseek-balance-panel__status.is-unavailable { color: #c06b35; }
.deepseek-balance-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 7px; margin-top: 6px; }
.deepseek-balance-grid article {
  min-width: 0;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 2px 8px;
  padding: 6px 9px;
  border: 1px solid #e0e7f5;
  border-radius: 10px;
  background: rgb(255 255 255 / 86%);
}
.deepseek-balance-grid__currency { display: flex; align-items: center; gap: 6px; color: #6f7f98; font-size: 8px; font-weight: 750; letter-spacing: .06em; }
.deepseek-balance-grid__currency span { display: grid; width: 20px; height: 20px; place-items: center; border-radius: 6px; background: #e8efff; color: #3566d6; font-size: 10px; }
.deepseek-balance-grid article > small { grid-column: 2; color: #8a97aa; font-size: 8px; }
.deepseek-balance-grid article > strong { grid-area: 1 / 3 / 3; overflow: hidden; color: #22314b; font-size: 15px; font-variant-numeric: tabular-nums; text-overflow: ellipsis; }
.deepseek-balance-grid dl { display: grid; grid-column: 1 / -1; grid-template-columns: 1fr 1fr; gap: 8px; margin: 4px 0 0; padding-top: 4px; border-top: 1px solid #edf0f6; }
.deepseek-balance-grid dt { color: #96a1b0; font-size: 7px; }
.deepseek-balance-grid dd { margin: 2px 0 0; color: #536178; font-size: 9px; font-variant-numeric: tabular-nums; }
.deepseek-balance-panel__source { margin: 4px 0 0; color: #8b98aa; font-size: 8px; line-height: 1.35; }
.model-option-row {
  display: flex;
  min-width: 360px;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 5px 2px;
}
.model-option-row__copy { min-width: 0; }
.model-option-row__copy strong,
.model-option-row__copy small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.model-option-row__copy strong { color: #283548; font-family: "SFMono-Regular", Consolas, monospace; font-size: 11px; }
.model-option-row__copy small { max-width: 410px; margin-top: 2px; color: #8995a5; font-size: 9px; }
.model-status {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  padding: 2px 6px;
  border: 1px solid #cfe2dc;
  border-radius: 999px;
  background: #edf8f4;
  color: #16745d;
  font-size: 8px;
  font-weight: 700;
  line-height: 1.3;
}
.model-status.is-preview { border-color: #dfd4f5; background: #f6f1ff; color: #7251ac; }
.model-status.is-alias { border-color: #cdddf3; background: #eef5ff; color: #376da8; }
.model-status.is-sunset { border-color: #efd7ae; background: #fff7e8; color: #9a6509; }
.model-catalog-source {
  display: flex;
  width: 100%;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 7px;
  color: #8895a5;
  font-size: 9px;
}
.model-catalog-source > span,
.model-catalog-source a { display: inline-flex; align-items: center; gap: 4px; }
.model-catalog-source a { color: #0f766e; font-weight: 650; text-decoration: none; }
.model-catalog-source a:hover { text-decoration: underline; }
.model-capability-card {
  display: flex;
  width: 100%;
  align-items: flex-start;
  gap: 8px;
  margin-top: 4px;
  padding: 5px 8px;
  border: 1px solid #e0e7eb;
  border-radius: 9px;
  background: #f8fafb;
}
.model-capability-card p { margin: 0; color: #667587; font-size: 9px; line-height: 1.5; }
.rules-explainer {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 16px;
  border: 1px solid #d8e9e5;
  border-radius: 12px;
  background: #f3faf8;
}
.rules-explainer > span { display: grid; width: 34px; height: 34px; place-items: center; border-radius: 9px; background: #dff3ee; color: #0f766e; }
.rules-explainer strong { color: #27453f; font-size: 11px; }
.rules-explainer p { margin: 5px 0 0; color: #68817b; font-size: 10px; line-height: 1.55; }
.model-config-advanced {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-height: 38px;
  padding: 5px 1px 1px;
  color: #536174;
  border-top: 1px solid #e7ebef;
}
.model-config-advanced__title > span,
.model-config-advanced__title > small { display: flex; align-items: center; }
.model-config-advanced__title > span { gap: 6px; font-size: 10px; font-weight: 650; }
.model-config-advanced__title > small { margin-top: 2px; color: #9aa4b0; font-size: 8px; }
.model-timeout-control { display: flex; align-items: center; gap: 8px; }
.model-timeout-control label { color: #6f7d8f; font-size: 9px; white-space: nowrap; }
.model-timeout-control :deep(.el-input-number) { width: 112px; }
.model-timeout-control > span { color: #758397; font-size: 10px; }
.model-test-result {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  margin-top: 4px;
  padding: 7px 10px;
  border: 1px solid #efdca8;
  border-radius: 10px;
  background: #fff9e9;
  color: #a16900;
}
.model-test-result.is-success { border-color: #cce6d9; background: #eff9f4; color: #16805f; }
.model-test-result div { min-width: 0; }
.model-test-result strong,
.model-test-result span { display: block; }
.model-test-result strong { font-size: 10px; }
.model-test-result span { margin-top: 2px; color: #6f7f8e; font-size: 9px; overflow-wrap: anywhere; }
.model-config-dialog__footer { display: flex; min-height: 32px; align-items: center; gap: 10px; }
.model-config-dialog__footer-hint { flex: 1; color: #909ba8; font-size: 9px; text-align: right; }
.model-config-dialog__actions { display: flex; gap: 8px; }
:global(.model-config-dialog.el-dialog) {
  display: flex;
  flex-direction: column;
  width: min(1120px, calc(100vw - 24px)) !important;
  height: min(760px, calc(100dvh - 24px));
  max-height: calc(100dvh - 24px);
  margin: 12px auto 0;
  overflow: hidden;
  border-radius: 16px;
}
:global(.model-config-dialog .el-dialog__header) { flex: 0 0 auto; margin: 0; padding: 13px 20px 10px; border-bottom: 1px solid #e7ebef; }
:global(.model-config-dialog .el-dialog__headerbtn) { top: 16px; right: 16px; width: 32px; height: 32px; border-radius: 9px; }
:global(.model-config-dialog .el-dialog__headerbtn:hover) { background: #f1f4f6; }
:global(.model-config-dialog .el-dialog__body) { flex: 1 1 auto; min-height: 0; padding: 9px 20px; overflow: hidden; }
:global(.model-config-dialog .el-dialog__footer) { flex: 0 0 auto; padding: 8px 20px 10px; border-top: 1px solid #e7ebef; background: #fafbfc; }
:global(.model-config-dialog .el-form-item) { margin-bottom: clamp(5px, 1vh, 9px); }
:global(.model-config-dialog .el-form-item__label) { height: auto; padding-bottom: 3px; color: #48566a; font-size: 10px; font-weight: 650; line-height: 1.25; }
:global(.model-config-dialog .el-input__wrapper),
:global(.model-config-dialog .el-select__wrapper) { min-height: 32px; border-radius: 9px; box-shadow: 0 0 0 1px #dce2e8 inset; }
:global(.model-config-dialog .el-select) { width: 100%; }
:global(.model-config-dialog .el-select-dropdown__item) { height: auto; min-height: 34px; line-height: normal; }
:global(.model-config-dialog .el-input__wrapper:hover),
:global(.model-config-dialog .el-select__wrapper:hover) { box-shadow: 0 0 0 1px #9bbcb7 inset; }
:global(.model-config-dialog .el-button) { border-radius: 9px; }
:global(.model-config-dialog .el-button--primary) { --el-button-bg-color: #0f766e; --el-button-border-color: #0f766e; --el-button-hover-bg-color: #12867c; --el-button-hover-border-color: #12867c; }
:global(html.dark .model-config-dialog) { background: #151a20; }
:global(html.dark .model-config-heading h2),
:global(html.dark .provider-catalog__heading strong),
:global(html.dark .provider-option__copy strong),
:global(html.dark .connection-panel__identity h3) { color: #e5eaf0; }
:global(html.dark .model-config-heading__icon) { border-color: #28534e; background: #18302e; box-shadow: none; }
:global(html.dark .model-config-heading__icon::after) { border-color: #151a20; }
:global(html.dark .model-config-status) { border-color: #313a43; background: #1b2128; }
:global(html.dark .model-config-status.is-active) { border-color: #294a45; background: linear-gradient(90deg, #172b28, #1a2227); }
:global(html.dark .model-config-load-error) { border-color: #513a37; background: #261d1c; box-shadow: none; }
:global(html.dark .model-config-load-error strong) { color: #ead9d6; }
:global(html.dark .model-config-status__copy strong) { color: #dce4ec; }
:global(html.dark .model-config-workspace) { border-color: #303941; background: #181e24; }
:global(html.dark .provider-catalog) { border-color: #303941; background: #161b21; }
:global(html.dark .provider-catalog__count),
:global(html.dark .provider-option:hover),
:global(html.dark .provider-option.is-selected) { background: #20272e; }
:global(html.dark .provider-option.is-selected) { border-color: #3a4852; box-shadow: none; }
:global(html.dark .rules-explainer) { border-color: #2b4b46; background: #192b28; }
:global(html.dark .rules-explainer strong) { color: #cde2dd; }
:global(html.dark .model-config-advanced) { border-color: #303941; }
:global(html.dark .model-capability-card) { border-color: #303941; background: #1b2229; }
:global(html.dark .deepseek-balance-panel) { border-color: #33445f; background: linear-gradient(135deg, #1b2330, #192230); box-shadow: none; }
:global(html.dark .deepseek-balance-panel__heading strong),
:global(html.dark .deepseek-balance-grid article > strong) { color: #e2e9f4; }
:global(html.dark .deepseek-balance-grid article) { border-color: #303d50; background: rgb(21 28 38 / 80%); }
:global(html.dark .deepseek-balance-grid dl) { border-color: #2d3949; }
:global(html.dark .model-option-row__copy strong) { color: #e0e7ee; }
:global(html.dark .model-config-dialog .el-dialog__header),
:global(html.dark .model-config-dialog .el-dialog__footer) { border-color: #2d353d; }
:global(html.dark .model-config-dialog .el-dialog__footer) { background: #171c22; }

@media (max-width: 980px) {
  .model-config-workspace {
    grid-template-columns: 1fr;
    grid-template-rows: auto minmax(0, 1fr);
  }
  .provider-catalog { padding: 7px 9px; border-right: 0; border-bottom: 1px solid #e4e9ed; }
  .provider-catalog__heading { padding-bottom: 5px; }
  .provider-catalog__heading > div > span { display: none; }
  .provider-catalog__list { grid-template-columns: repeat(6, minmax(0, 1fr)); }
  .provider-option { grid-template-columns: 24px minmax(0, 1fr); min-height: 34px; padding: 3px 5px; }
  .provider-option__mark { width: 24px; height: 24px; border-radius: 7px; font-size: 8px; }
  .provider-option__copy small,
  .provider-option__arrow { display: none; }
  .connection-panel { padding: 9px 14px 7px; }
}
@media (max-width: 640px) {
  .provider-catalog__list { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  .provider-option__copy strong { font-size: 9px; }
  .model-config-heading__icon { flex-basis: 34px; width: 34px; height: 34px; border-radius: 10px; font-size: 16px; }
  .model-config-heading h2 { font-size: 16px; }
  .model-config-heading p,
  .model-config-status__endpoint,
  .model-config-dialog__footer-hint { display: none; }
  .model-config-status { grid-template-columns: 32px minmax(0, 1fr) auto; gap: 8px; }
  .model-config-state { display: none; }
  .connection-panel__identity .provider-option__mark--large { width: 34px; height: 34px; }
  .connection-panel__heading > .el-tag { display: none; }
  .connection-form.has-balance .model-field--model { grid-area: 2 / 1 / 3 / 3; }
  .connection-form.has-balance .deepseek-balance-panel { grid-area: 3 / 1 / 4 / 3; }
  .model-config-dialog__footer { flex-wrap: nowrap; }
  .model-config-dialog__actions { margin-left: auto; }
  .model-config-load-error { grid-template-columns: 38px minmax(0, 1fr); margin-top: 20px; }
  .model-config-load-error :deep(.el-button) { grid-column: 2; justify-self: start; }
}
@media (max-width: 460px) {
  .provider-catalog__list { grid-template-columns: repeat(6, minmax(0, 1fr)); }
  .provider-option { display: grid; grid-template-columns: 1fr; place-items: center; padding: 3px; }
  .provider-option__copy { display: none; }
  .connection-panel { padding-inline: 9px; }
  .model-config-dialog__actions { gap: 4px; }
  .model-config-dialog__actions :deep(.el-button) { margin: 0; padding-inline: 8px; }
  .model-config-dialog__footer > .el-button--danger { padding-inline: 7px; }
  .deepseek-balance-grid { gap: 4px; }
}
@media (max-height: 760px) {
  .model-config-heading p,
  .model-config-status__endpoint,
  .connection-panel__description,
  .model-config-field-hint,
  .model-capability-card,
  .deepseek-balance-panel__source,
  .model-config-dialog__footer-hint { display: none; }
  .model-config-heading__icon { flex-basis: 34px; width: 34px; height: 34px; border-radius: 10px; font-size: 16px; }
  .model-config-heading h2 { font-size: 17px; }
  .model-config-status { padding-block: 4px; }
  .connection-panel { padding-block: 7px 5px; }
  .model-catalog-source { margin-top: 3px; }
  .deepseek-balance-panel { padding-block: 6px; }
}
@media (max-height: 640px) {
  .model-config-status,
  .provider-catalog__heading,
  .model-catalog-source,
  .deepseek-balance-panel__status,
  .deepseek-balance-grid dl { display: none; }
  .provider-catalog { padding-block: 5px; }
  .provider-option { min-height: 30px; }
  .deepseek-balance-grid article { min-height: 34px; }
  .deepseek-balance-panel__state { min-height: 28px; }
  .model-config-advanced__title > small { display: none; }
}
@media (prefers-reduced-motion: reduce) {
  .provider-option { transition: none; }
}
</style>
