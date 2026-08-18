<template>
  <section class="run-ai-panel">
    <div class="run-ai-panel__conversation">
      <RunMonitorDetailSection
        v-if="primaryAnalysis"
        :title="t('runMonitor.analysisConclusion')"
        tone="primary"
      >
        <template #icon><DataAnalysis /></template>
        <template #actions>
          <div class="run-ai-analysis-meta">
            <span v-if="primaryAnalysis.provider">{{ primaryAnalysis.provider }}</span>
            <span v-if="confidenceLabel"><b>{{ confidenceLabel }}</b> {{ t('runMonitor.confidence') }}</span>
            <ElTag
              v-if="primaryAnalysis.safeToRetry !== null"
              size="small"
              effect="plain"
              :type="primaryAnalysis.safeToRetry ? 'success' : 'warning'"
            >
              {{ primaryAnalysis.safeToRetry ? t('runMonitor.safeToRetry') : t('runMonitor.manualReview') }}
            </ElTag>
          </div>
        </template>

        <article class="run-ai-conclusion">
          <p>{{ primaryAnalysis.answer || primaryAnalysis.summary || '-' }}</p>
          <div v-if="primaryAnalysis.suggestions.length" class="run-ai-suggestions">
            <strong>{{ t('runMonitor.suggestions') }}</strong>
            <ol>
              <li v-for="(suggestion, index) in primaryAnalysis.suggestions" :key="suggestion">
                <span>{{ index + 1 }}</span>
                <p>{{ suggestion }}</p>
              </li>
            </ol>
          </div>
        </article>
      </RunMonitorDetailSection>

      <RunMonitorDetailSection
        v-if="conversationMessages.length"
        :title="t('runMonitor.conversationHistory')"
        :count="conversationMessages.length"
      >
        <template #icon><ChatDotRound /></template>
        <div class="run-ai-messages" role="log" aria-live="polite">
          <article
            v-for="message in conversationMessages"
            :key="message.id"
            class="run-ai-message"
            :class="`run-ai-message--${message.role}`"
          >
            <span class="run-ai-message__avatar">
              <ElIcon><User v-if="message.role === 'user'" /><ChatDotRound v-else /></ElIcon>
            </span>
            <div class="run-ai-message__body">
              <header>
                <strong>{{ message.role === 'user' ? t('runMonitor.you') : t('runMonitor.assistantName') }}</strong>
                <time>{{ formatDate(message.createdAt) }}</time>
              </header>
              <p>{{ message.content || '-' }}</p>
            </div>
          </article>
        </div>
      </RunMonitorDetailSection>

      <RunMonitorDetailSection
        v-if="evidenceItems.length"
        :title="t('runMonitor.assistantEvidence')"
        :count="evidenceItems.length"
        compact
      >
        <template #icon><Document /></template>
        <details class="run-ai-evidence">
          <summary>
            <span>{{ t('runMonitor.evidencePreview') }}</span>
            <ElIcon><ArrowDown /></ElIcon>
          </summary>
          <ul>
            <li v-for="evidence in evidenceItems" :key="evidence"><pre>{{ evidence }}</pre></li>
          </ul>
        </details>
      </RunMonitorDetailSection>

      <RunMonitorDetailSection
        v-if="traces.length"
        :title="t('runMonitor.traceHistory')"
        :description="t('runMonitor.traceHistoryHint')"
        :count="traces.length"
      >
        <template #icon><Connection /></template>
        <AgentTraceHistory :traces="traces" :show-header="false" />
      </RunMonitorDetailSection>

      <RunMonitorDetailSection
        v-if="!primaryAnalysis && !conversationMessages.length && !traces.length"
        :title="t('runMonitor.agentAnalysis')"
      >
        <ElEmpty :description="t('runMonitor.assistantEmpty')" :image-size="52" />
      </RunMonitorDetailSection>
    </div>

    <div class="run-ai-panel__composer-shell">
      <div class="run-ai-composer-card">
        <header>
          <div>
            <strong>{{ t('runMonitor.continueConversation') }}</strong>
            <small>{{ t('runMonitor.composerShortcut') }}</small>
          </div>
          <div class="run-ai-panel__quick">
            <button
              v-for="question in quickQuestions"
              :key="question"
              type="button"
              :disabled="sending"
              @click="questionDraft = question"
            >
              {{ question }}
            </button>
          </div>
        </header>
        <ElAlert v-if="errorMessage" :title="errorMessage" type="error" :closable="false" show-icon />
        <div class="run-ai-composer">
          <ElInput
            v-model="questionDraft"
            type="textarea"
            resize="none"
            :autosize="{ minRows: 1, maxRows: 4 }"
            :maxlength="2000"
            :placeholder="t('runMonitor.assistantPlaceholder')"
            :disabled="sending"
            @keydown.ctrl.enter.prevent="submitQuestion"
            @keydown.meta.enter.prevent="submitQuestion"
          />
          <ElButton type="primary" :loading="sending" :disabled="!questionDraft.trim()" @click="submitQuestion">
            <ElIcon v-if="!sending"><Promotion /></ElIcon>
            {{ sending ? t('runMonitor.assistantSending') : t('runMonitor.assistantSend') }}
          </ElButton>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElAlert, ElButton, ElEmpty, ElIcon, ElInput, ElTag } from 'element-plus'
import {
  ArrowDown,
  ChatDotRound,
  Connection,
  DataAnalysis,
  Document,
  Promotion,
  User,
} from '@element-plus/icons-vue'

import type { AgentTrace, RunObserverAnalysis } from '../runMonitorTypes'
import AgentTraceHistory from './AgentTraceHistory.vue'
import RunMonitorDetailSection from './RunMonitorDetailSection.vue'

interface ConversationMessage {
  id: string
  role: 'assistant' | 'user'
  content: string
  createdAt: string
  evidence: string[]
  suggestions: string[]
  kind: 'conclusion' | 'question' | 'answer'
}

const props = withDefaults(defineProps<{
  analyses: RunObserverAnalysis[]
  traces?: AgentTrace[]
  sending?: boolean
  errorMessage?: string
}>(), { traces: () => [], sending: false, errorMessage: '' })

const emit = defineEmits<{ ask: [question: string] }>()
const { t, locale } = useI18n()
const questionDraft = ref('')

const orderedAnalyses = computed(() => props.analyses.slice().sort((left, right) => (
  safeTimestamp(left.createdAt) - safeTimestamp(right.createdAt)
)))

const primaryAnalysis = computed(() => (
  orderedAnalyses.value.filter((analysis) => !analysis.question).at(-1)
  || orderedAnalyses.value.at(-1)
  || null
))

const messages = computed<ConversationMessage[]>(() => orderedAnalyses.value.flatMap((analysis) => {
  const evidence = analysis.evidenceReferences.length ? analysis.evidenceReferences : analysis.evidence
  const assistantMessage: ConversationMessage = {
    id: `${analysis.analysisId || analysis.createdAt}:assistant`,
    role: 'assistant', content: analysis.answer || analysis.summary,
    createdAt: analysis.createdAt, evidence, suggestions: analysis.suggestions,
    kind: analysis.question ? 'answer' : 'conclusion',
  }
  if (!analysis.question) return [assistantMessage]
  return [{
    id: `${analysis.analysisId || analysis.createdAt}:user`, role: 'user' as const,
    content: analysis.question, createdAt: analysis.createdAt, evidence: [], suggestions: [],
    kind: 'question' as const,
  }, assistantMessage]
}))

const conversationMessages = computed(() => messages.value.filter((message) => message.kind !== 'conclusion'))
const evidenceItems = computed(() => Array.from(new Set(messages.value.flatMap((message) => message.evidence))).slice(0, 20))
const confidenceLabel = computed(() => {
  const confidence = primaryAnalysis.value?.confidence
  if (confidence === null || confidence === undefined || !Number.isFinite(confidence)) return ''
  const percentage = confidence <= 1 ? confidence * 100 : confidence
  return `${Math.round(Math.min(100, Math.max(0, percentage)))}%`
})

const quickQuestions = computed(() => [
  t('runMonitor.quickCause'), t('runMonitor.quickAction'), t('runMonitor.quickRetry'),
])

function safeTimestamp(value: string): number {
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? timestamp : 0
}

function submitQuestion(): void {
  const question = questionDraft.value.trim()
  if (!question || props.sending) return
  questionDraft.value = ''
  emit('ask', question)
}

function formatDate(value: string): string {
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return '-'
  return new Intl.DateTimeFormat(locale.value === 'en' ? 'en-GB' : 'zh-CN', {
    timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).format(timestamp)
}
</script>

<style scoped>
.run-ai-panel { display: flex; min-width: 0; min-height: 480px; flex-direction: column; }
.run-ai-panel__conversation { display: grid; flex: 1; gap: 12px; }
.run-ai-analysis-meta { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 6px; }
.run-ai-analysis-meta > span { padding: 3px 7px; border-radius: 999px; background: #edf3f5; color: #66778b; font-size: 10px; }
.run-ai-analysis-meta b { color: #0f766e; font-size: 11px; }
.run-ai-conclusion > p { margin: 0; color: var(--color-text, #2f4057); font-size: 13px; font-weight: 650; line-height: 1.75; white-space: pre-wrap; overflow-wrap: anywhere; }
.run-ai-suggestions { margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--color-border, #e4eaf0); }
.run-ai-suggestions > strong { color: var(--color-text, #405169); font-size: 11px; }
.run-ai-suggestions ol { display: grid; gap: 7px; margin: 9px 0 0; padding: 0; list-style: none; }
.run-ai-suggestions li { display: grid; grid-template-columns: 22px minmax(0, 1fr); align-items: start; gap: 8px; }
.run-ai-suggestions li > span { display: grid; width: 20px; height: 20px; place-items: center; border-radius: 6px; background: #e8f4f2; color: #0f766e; font-size: 10px; font-weight: 780; }
.run-ai-suggestions li > p { margin: 1px 0 0; color: #53647a; font-size: 12px; line-height: 1.65; }
.run-ai-messages { display: grid; gap: 12px; }
.run-ai-message { display: flex; align-items: flex-start; gap: 8px; width: min(88%, 680px); }
.run-ai-message--user { flex-direction: row-reverse; justify-self: end; }
.run-ai-message__avatar { display: grid; flex: 0 0 28px; width: 28px; height: 28px; place-items: center; border-radius: 9px; background: #e8f4f2; color: #0f766e; }
.run-ai-message--user .run-ai-message__avatar { background: #edf1f5; color: #596b82; }
.run-ai-message__body { flex: 1; min-width: 0; padding: 10px 12px; border: 1px solid #dfe7ed; border-radius: 5px 11px 11px; background: #fff; }
.run-ai-message--user .run-ai-message__body { border-color: #bfe0db; border-radius: 11px 5px 11px 11px; background: #edf8f6; }
.run-ai-message__body > header { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.run-ai-message__body > header strong { color: #35455d; font-size: 11px; }
.run-ai-message__body time { color: #8b97a7; font-size: 10px; }
.run-ai-message__body p { margin: 7px 0 0; color: #35455d; font-size: 12px; line-height: 1.7; white-space: pre-wrap; overflow-wrap: anywhere; }
.run-ai-evidence { min-width: 0; }
.run-ai-evidence summary { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 12px 15px; color: #526378; cursor: pointer; font-size: 11px; font-weight: 700; list-style: none; }
.run-ai-evidence summary::-webkit-details-marker { display: none; }
.run-ai-evidence summary:focus { outline: none; }
.run-ai-evidence summary:focus-visible { border-radius: 6px; box-shadow: 0 0 0 2px rgba(15, 118, 110, .28) inset; }
.run-ai-evidence summary :deep(.el-icon) { transition: transform .18s ease; }
.run-ai-evidence[open] summary :deep(.el-icon) { transform: rotate(180deg); }
.run-ai-evidence ul { display: grid; gap: 7px; max-height: 300px; margin: 0; padding: 0 15px 14px; overflow: auto; list-style: none; }
.run-ai-evidence li { overflow: hidden; border: 1px solid #e2e8ed; border-radius: 7px; background: #f8fafb; }
.run-ai-evidence pre { margin: 0; padding: 10px 11px; color: #536278; font: 10.5px/1.6 "Cascadia Code", Consolas, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
.run-ai-panel__composer-shell { position: sticky; bottom: -20px; z-index: 3; margin: 4px 0 -20px; padding: 12px 0 20px; border-top: 1px solid #dfe6eb; background: #fff; }
.run-ai-composer-card { display: grid; gap: 9px; padding: 0; border: 0; border-radius: 0; background: transparent; box-shadow: none; }
.run-ai-composer-card > header { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.run-ai-composer-card > header > div:first-child { display: grid; flex: 0 0 auto; gap: 2px; }
.run-ai-composer-card > header strong { color: #35455b; font-size: 11px; }
.run-ai-composer-card > header small { color: #8a96a5; font-size: 9.5px; }
.run-ai-panel__quick { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 5px; }
.run-ai-panel__quick button { padding: 5px 8px; border: 1px solid #d6e0e6; border-radius: 7px; background: #f8fafb; color: #5b6c81; cursor: pointer; font: inherit; font-size: 10px; }
.run-ai-panel__quick button:hover:not(:disabled) { border-color: #77c8c1; background: #edf8f6; color: #0f766e; }
.run-ai-panel__quick button:focus-visible { outline: 2px solid #0f766e; outline-offset: 2px; }
.run-ai-panel__quick button:disabled { cursor: not-allowed; opacity: .55; }
.run-ai-composer { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: end; gap: 8px; }
.run-ai-composer :deep(.el-textarea__inner) { border-radius: 9px; box-shadow: 0 0 0 1px #dfe6ed inset; }

:global(html.dark) .run-ai-analysis-meta > span { background: #252d37; color: #aebaca; }
:global(html.dark) .run-ai-conclusion > p,
:global(html.dark) .run-ai-message__body p,
:global(html.dark) .run-ai-message__body > header strong { color: #dce5ef; }
:global(html.dark) .run-ai-message__body { border-color: #343d49; background: #171c23; }
:global(html.dark) .run-ai-message--user .run-ai-message__body { border-color: #28534f; background: #173533; }
:global(html.dark) .run-ai-evidence li { border-color: #343d49; background: #11161c; }
:global(html.dark) .run-ai-panel__composer-shell { border-color: #343d49; background: #171c23; }
:global(html.dark) .run-ai-composer-card { background: transparent; box-shadow: none; }
:global(html.dark) .run-ai-panel__quick button { border-color: #35404d; background: #222933; color: #b9c5d4; }

@media (max-width: 720px) {
  .run-ai-analysis-meta { justify-content: flex-start; }
  .run-ai-message { width: 96%; }
  .run-ai-composer-card > header { align-items: flex-start; flex-direction: column; }
  .run-ai-panel__quick { justify-content: flex-start; }
  .run-ai-composer { grid-template-columns: 1fr; }
  .run-ai-composer :deep(.el-button) { width: 100%; }
}
</style>
