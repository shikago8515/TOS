<template>
  <section class="global-assistant" :data-has-conversation="turns.length > 0 || undefined">
    <div class="global-assistant__frame">
      <header class="global-assistant__intro">
        <span class="global-assistant__eyebrow">
          <i aria-hidden="true" /> 全局用户运行问答
        </span>
        <h2>直接询问某个用户最近的运行情况</h2>
        <p>按账号、设备、工作区和时间范围读取当前租户内的运行事实；不需要先从左侧选择一条运行。</p>
      </header>

      <div v-if="turns.length" class="global-assistant__conversation" aria-live="polite">
        <article v-for="turn in turns" :key="turn.id" class="global-turn">
          <div class="global-turn__question">
            <span>你</span>
            <p>{{ turn.question }}</p>
          </div>

          <div class="global-turn__answer">
            <span class="global-turn__avatar">AI</span>
            <div class="global-turn__answer-body">
              <header>
                <strong>运行监控助手</strong>
                <small>{{ formatGlobalRunTime(turn.submittedAt) }}</small>
              </header>
              <p class="global-turn__summary">{{ turn.answer.text || '没有取得可展示的运行结果。' }}</p>

              <section
                v-if="turn.answer.requiresDisambiguation"
                class="candidate-panel"
                aria-label="请选择用户"
              >
                <div class="section-heading">
                  <strong>请选择要查看的账号</strong>
                  <small>{{ turn.answer.candidates.length }} 个匹配结果</small>
                </div>
                <div v-if="turn.answer.candidates.length" class="candidate-list">
                  <button
                    v-for="candidate in turn.answer.candidates"
                    :key="candidate.userId"
                    type="button"
                    class="candidate-button"
                    :disabled="submitting"
                    @click="chooseCandidate(turn.question, candidate)"
                  >
                    <span class="candidate-button__initial">{{ candidateInitial(candidate) }}</span>
                    <span>
                      <strong>{{ candidate.name || candidate.userId }}</strong>
                      <small>{{ candidateDescription(candidate) }}</small>
                    </span>
                    <ElIcon><ArrowRight /></ElIcon>
                  </button>
                </div>
                <p v-else class="candidate-panel__empty">当前租户内没有找到匹配账号，请补充账号 ID 后重试。</p>
              </section>

              <section v-if="turn.answer.summary" class="summary-panel">
                <div class="summary-facts">
                  <article
                    v-for="fact in buildGlobalAssistantFacts(turn.answer.summary)"
                    :key="fact.label"
                    :data-tone="fact.tone"
                  >
                    <small>{{ fact.label }}</small>
                    <strong>{{ fact.value }}</strong>
                  </article>
                </div>
                <div v-if="turn.answer.summary.topFailureModules.length" class="failure-modules">
                  <span>主要错误模块</span>
                  <b
                    v-for="module in turn.answer.summary.topFailureModules.slice(0, 5)"
                    :key="module.moduleId"
                  >
                    {{ module.moduleId }} · {{ module.count }} 次
                  </b>
                </div>
              </section>

              <section v-if="turn.answer.runs.length" class="run-results">
                <div class="section-heading">
                  <strong>最近运行</strong>
                  <small>{{ turn.answer.runs.length }} 条</small>
                </div>
                <div class="run-list">
                  <article
                    v-for="run in turn.answer.runs"
                    :key="run.canonicalRunKey || `${run.sourceSystem}:${run.environment}:${run.runId}`"
                    class="run-card"
                  >
                    <div class="run-card__status" :data-status="run.status">
                      <ElIcon><Warning v-if="isRunFailure(run)" /><CircleCheck v-else /></ElIcon>
                    </div>
                    <div class="run-card__body">
                      <div class="run-card__headline">
                        <strong>{{ globalRunTitle(run) }}</strong>
                        <span :data-status="run.status">{{ globalRunStatusLabel(run.status) }}</span>
                      </div>
                      <p>{{ run.message || run.completionReason || '本次运行没有补充说明。' }}</p>
                      <small>
                        {{ globalRunOwner(run) }}
                        <template v-if="run.deviceId"> · 设备 {{ run.deviceId }}</template>
                        <template v-if="run.workspaceId"> · 工作区 {{ run.workspaceId }}</template>
                        · {{ formatGlobalRunTime(run.finishedAt || run.lastEventAt || run.startedAt) }}
                      </small>
                    </div>
                    <button
                      v-if="canRequestEvidence && canRequestRunEvidence(run)"
                      type="button"
                      class="evidence-trigger"
                      @click="openEvidenceRequest(run)"
                    >
                      <ElIcon><Document /></ElIcon>
                      请求日志证据
                    </button>
                  </article>
                </div>
              </section>

              <details v-if="turn.answer.toolTrace.length" class="tool-trace">
                <summary>本次回答使用的只读工具 <b>{{ turn.answer.toolTrace.length }}</b></summary>
                <ol>
                  <li v-for="trace in turn.answer.toolTrace" :key="`${trace.tool}:${trace.status}`">
                    <span><ElIcon><CircleCheck /></ElIcon> {{ globalToolLabel(trace) }}</span>
                    <small>{{ globalToolDetail(trace) }}</small>
                  </li>
                </ol>
              </details>
            </div>
          </div>
        </article>
      </div>

      <div v-else class="global-assistant__examples">
        <span>可以这样问</span>
        <button type="button" :disabled="submitting" @click="useExample('Jane 最近七天有什么错误')">
          Jane 最近七天有什么错误
          <ElIcon><ArrowRight /></ElIcon>
        </button>
        <button type="button" :disabled="submitting" @click="useExample('列出 Jane 今天失败的运行')">
          列出 Jane 今天失败的运行
          <ElIcon><ArrowRight /></ElIcon>
        </button>
      </div>

      <form class="global-assistant__composer" @submit.prevent="submitQuestion()">
        <div v-if="errorMessage" class="composer-error" role="alert">
          <ElIcon><Warning /></ElIcon>
          <span>{{ errorMessage }}</span>
        </div>
        <div class="composer-row">
          <textarea
            v-model="question"
            data-testid="global-question"
            rows="2"
            maxlength="2000"
            :disabled="submitting"
            placeholder="例如：Jane 最近七天有什么错误"
            @keydown="handleQuestionKeydown"
          />
          <button
            type="submit"
            class="composer-submit"
            data-testid="global-submit"
            :disabled="!canSubmit"
            aria-label="发送全局运行问题"
          >
            <ElIcon :class="{ 'is-loading': submitting }"><Loading v-if="submitting" /><Promotion v-else /></ElIcon>
          </button>
        </div>
        <div class="scope-bar">
          <button
            type="button"
            class="scope-toggle"
            :aria-expanded="scopeExpanded"
            @click="scopeExpanded = !scopeExpanded"
          >
            <ElIcon><Filter /></ElIcon>
            查询范围
            <span v-if="activeScopeCount">{{ activeScopeCount }}</span>
          </button>
          <small>仅查询当前租户，默认按问题中的用户和时间理解</small>
        </div>
        <div v-if="scopeExpanded" class="scope-grid">
          <label>
            <span>账号 ID</span>
            <input v-model.trim="filters.userId" maxlength="128" placeholder="可选，如 user-jane">
          </label>
          <label>
            <span>设备 ID</span>
            <input v-model.trim="filters.deviceId" maxlength="128" placeholder="可选">
          </label>
          <label>
            <span>工作区 ID</span>
            <input v-model.trim="filters.workspaceId" maxlength="128" placeholder="可选">
          </label>
          <label>
            <span>开始日期</span>
            <input v-model="filters.dateFrom" type="date">
          </label>
          <label>
            <span>结束日期</span>
            <input v-model="filters.dateTo" type="date">
          </label>
        </div>
      </form>
    </div>

    <div v-if="evidenceTarget" class="evidence-dialog" role="dialog" aria-modal="true" aria-labelledby="evidence-dialog-title">
      <form class="evidence-dialog__card" @submit.prevent="submitEvidenceRequest">
        <header>
          <span class="evidence-dialog__icon"><ElIcon><Document /></ElIcon></span>
          <div>
            <strong id="evidence-dialog-title">请求本机日志证据</strong>
            <small>{{ globalRunTitle(evidenceTarget) }} · 仅采集白名单日志片段</small>
          </div>
          <button type="button" aria-label="关闭取证请求" @click="closeEvidenceRequest">
            <ElIcon><Close /></ElIcon>
          </button>
        </header>
        <p class="evidence-dialog__notice">
          请求将记录申请人、用户、设备、运行、用途、范围与结果；小助手离线时会保留排队状态。
        </p>
        <label>
          <span>日志组件 <b>必填</b></span>
          <input v-model.trim="evidenceForm.component" data-testid="evidence-component" maxlength="128" required placeholder="例如 shipping-download">
        </label>
        <label>
          <span>取证用途 <b>必填</b></span>
          <textarea v-model.trim="evidenceForm.purpose" data-testid="evidence-purpose" rows="3" maxlength="256" required placeholder="说明为什么需要查看这段日志" />
        </label>
        <label>
          <span>日志关键字 <em>可选</em></span>
          <input v-model.trim="evidenceForm.query" maxlength="512" placeholder="例如 timeout、invoice">
        </label>
        <div v-if="evidenceMessage" class="evidence-dialog__result" role="status">
          <ElIcon><CircleCheck /></ElIcon>
          {{ evidenceMessage }}
        </div>
        <div v-if="evidenceError" class="evidence-dialog__error" role="alert">
          <ElIcon><Warning /></ElIcon>
          {{ evidenceError }}
        </div>
        <footer>
          <button type="button" @click="closeEvidenceRequest">取消</button>
          <button
            type="submit"
            class="is-primary"
            data-testid="evidence-submit"
            :disabled="!canSubmitEvidence"
          >
            {{ evidenceSubmitting ? '正在排队…' : '确认请求' }}
          </button>
        </footer>
      </form>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import {
  ArrowRight,
  CircleCheck,
  Close,
  Document,
  Filter,
  Loading,
  Promotion,
  Warning,
} from '@element-plus/icons-vue'
import { ElIcon } from 'element-plus'

import {
  askGlobalRunObserverAssistant,
  requestGlobalRunObserverEvidence,
} from '../../../api/runObserverApi'
import {
  buildGlobalAssistantFacts,
  canRequestRunEvidence,
  candidateDescription,
  formatGlobalRunTime,
  globalRunOwner,
  globalRunStatusLabel,
  globalRunTitle,
  globalToolDetail,
  globalToolLabel,
  localDateBoundary,
} from '../globalRunAssistantModel'
import type {
  GlobalRunAssistantAnswer,
  GlobalRunAssistantCandidate,
  GlobalRunAssistantRequest,
  RunObserverRun,
} from '../runMonitorTypes'

defineOptions({ name: 'GlobalRunAssistantPanel' })
const props = defineProps<{ canRequestEvidence: boolean }>()

interface ConversationTurn {
  id: string
  question: string
  submittedAt: string
  answer: GlobalRunAssistantAnswer
}

const question = ref('')
const submitting = ref(false)
const errorMessage = ref('')
const scopeExpanded = ref(false)
const turns = ref<ConversationTurn[]>([])
const filters = reactive({ userId: '', deviceId: '', workspaceId: '', dateFrom: '', dateTo: '' })
const evidenceTarget = ref<RunObserverRun | null>(null)
const evidenceSubmitting = ref(false)
const evidenceMessage = ref('')
const evidenceError = ref('')
const evidenceForm = reactive({ component: '', purpose: '', query: '' })
let turnSequence = 0

const canSubmit = computed(() => Boolean(question.value.trim() && !submitting.value))
const activeScopeCount = computed(() => Object.values(filters).filter((value) => value.trim()).length)
const canSubmitEvidence = computed(() => Boolean(
  props.canRequestEvidence
  && evidenceTarget.value
  && evidenceForm.component.trim()
  && evidenceForm.purpose.trim()
  && !evidenceSubmitting.value
  && !evidenceMessage.value,
))

async function submitQuestion(content = question.value, selectedUserId = ''): Promise<void> {
  const normalizedQuestion = content.trim()
  if (!normalizedQuestion || submitting.value) return
  if (filters.dateFrom && filters.dateTo && filters.dateFrom > filters.dateTo) {
    errorMessage.value = '开始日期不能晚于结束日期。'
    scopeExpanded.value = true
    return
  }
  const request: GlobalRunAssistantRequest = {
    question: normalizedQuestion,
    userId: selectedUserId || filters.userId || undefined,
    deviceId: filters.deviceId || undefined,
    workspaceId: filters.workspaceId || undefined,
    dateFrom: localDateBoundary(filters.dateFrom),
    dateTo: localDateBoundary(filters.dateTo, true),
  }
  submitting.value = true
  errorMessage.value = ''
  try {
    const answer = await askGlobalRunObserverAssistant(request)
    turnSequence += 1
    turns.value = [...turns.value, {
      id: `global-turn-${Date.now()}-${turnSequence}`,
      question: normalizedQuestion,
      submittedAt: new Date().toISOString(),
      answer,
    }]
    question.value = ''
  } catch (reason) {
    errorMessage.value = reason instanceof Error ? reason.message : '全局运行问答暂时不可用，请稍后重试。'
  } finally {
    submitting.value = false
  }
}

function useExample(example: string): void {
  question.value = example
  void submitQuestion(example)
}

function chooseCandidate(content: string, candidate: GlobalRunAssistantCandidate): void {
  filters.userId = candidate.userId
  void submitQuestion(content, candidate.userId)
}

function candidateInitial(candidate: GlobalRunAssistantCandidate): string {
  return (candidate.name || candidate.userId || '?').trim().slice(0, 1).toUpperCase()
}

function isRunFailure(run: RunObserverRun): boolean {
  return run.status === 'failed' || run.status === 'interrupted' || run.status === 'partial'
}

function handleQuestionKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return
  event.preventDefault()
  void submitQuestion()
}

function openEvidenceRequest(run: RunObserverRun): void {
  if (!props.canRequestEvidence || !canRequestRunEvidence(run)) return
  evidenceTarget.value = run
  evidenceForm.component = run.moduleId || 'desktop-helper'
  evidenceForm.purpose = ''
  evidenceForm.query = ''
  evidenceMessage.value = ''
  evidenceError.value = ''
}

function closeEvidenceRequest(): void {
  if (evidenceSubmitting.value) return
  evidenceTarget.value = null
  evidenceMessage.value = ''
  evidenceError.value = ''
}

async function submitEvidenceRequest(): Promise<void> {
  const run = evidenceTarget.value
  if (!props.canRequestEvidence || !run || !canSubmitEvidence.value) return
  evidenceSubmitting.value = true
  evidenceError.value = ''
  try {
    const receipt = await requestGlobalRunObserverEvidence({
      canonicalRunKey: run.canonicalRunKey || '',
      userId: run.ownerUserId || undefined,
      purpose: evidenceForm.purpose,
      component: evidenceForm.component,
      query: evidenceForm.query || undefined,
      maxLines: 500,
      maxBytes: 262_144,
    })
    if (!receipt.ok) {
      evidenceError.value = evidenceFailureMessage(receipt.reason)
      return
    }
    evidenceMessage.value = receipt.requestId
      ? `请求已排队（${receipt.requestId}）`
      : '请求已排队，等待小助手领取。'
  } catch (reason) {
    evidenceError.value = reason instanceof Error ? reason.message : '日志取证请求未能排队。'
  } finally {
    evidenceSubmitting.value = false
  }
}

function evidenceFailureMessage(reason: string): string {
  if (reason === 'run_not_found') return '对应运行已不存在，无法请求日志证据。'
  return reason ? `日志取证请求未被接受：${reason}` : '日志取证请求未被接受。'
}
</script>

<style scoped>
.global-assistant {
  min-height: 100%;
  padding: clamp(24px, 4vw, 52px) 24px 40px;
  color: var(--monitor-text);
}

.global-assistant__frame {
  width: min(900px, 100%);
  margin: 0 auto;
}

.global-assistant__intro { max-width: 700px; }
.global-assistant__eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  color: var(--monitor-accent);
  font-size: 11px;
  font-weight: 750;
  letter-spacing: .04em;
}
.global-assistant__eyebrow i {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--monitor-success);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--monitor-success) 15%, transparent);
}
.global-assistant__intro h2 {
  margin: 9px 0 5px;
  font-size: clamp(20px, 2.5vw, 28px);
  font-weight: 780;
  letter-spacing: -.025em;
  line-height: 1.25;
}
.global-assistant__intro p {
  margin: 0;
  color: var(--monitor-muted);
  font-size: 12px;
  line-height: 19px;
}

.global-assistant__examples {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 24px 0 12px;
}
.global-assistant__examples > span {
  width: 100%;
  color: var(--monitor-muted);
  font-size: 11px;
  font-weight: 650;
}
.global-assistant__examples button {
  display: inline-flex;
  min-height: 34px;
  align-items: center;
  gap: 8px;
  padding: 0 12px;
  border: 1px solid var(--monitor-border);
  border-radius: 8px;
  background: var(--monitor-surface);
  color: var(--monitor-text-secondary);
  cursor: pointer;
  font: inherit;
  font-size: 12px;
}
.global-assistant__examples button:hover { border-color: var(--monitor-accent); color: var(--monitor-accent); }

.global-assistant__composer {
  margin-top: 14px;
  padding: 12px;
  border: 1px solid var(--monitor-border-strong);
  border-radius: 12px;
  background: var(--monitor-surface);
  box-shadow: var(--monitor-composer-shadow);
}
.composer-row { display: grid; grid-template-columns: minmax(0, 1fr) 38px; gap: 10px; align-items: end; }
.composer-row textarea {
  width: 100%;
  min-height: 52px;
  resize: vertical;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--monitor-text);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
}
.composer-row textarea::placeholder { color: var(--monitor-muted); }
.composer-submit {
  display: grid;
  width: 38px;
  height: 38px;
  place-items: center;
  border: 0;
  border-radius: 9px;
  background: var(--monitor-accent);
  color: #fff;
  cursor: pointer;
  font-size: 17px;
}
.composer-submit:disabled { cursor: not-allowed; opacity: .45; }
.composer-error {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-bottom: 9px;
  padding: 8px 10px;
  border-radius: 7px;
  background: var(--monitor-error-soft);
  color: var(--monitor-error);
  font-size: 11px;
}
.scope-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--monitor-border);
}
.scope-toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 6px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--monitor-text-secondary);
  cursor: pointer;
  font: inherit;
  font-size: 11px;
  font-weight: 650;
}
.scope-toggle:hover { background: var(--monitor-fill); }
.scope-toggle span { min-width: 17px; padding: 1px 5px; border-radius: 999px; background: var(--monitor-accent); color: #fff; font-size: 9px; }
.scope-bar > small { color: var(--monitor-muted); font-size: 10px; }
.scope-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  margin-top: 10px;
  padding: 12px;
  border-radius: 8px;
  background: var(--monitor-fill);
}
.scope-grid label,
.evidence-dialog__card > label { display: flex; flex-direction: column; gap: 5px; }
.scope-grid label span,
.evidence-dialog__card > label span { color: var(--monitor-text-secondary); font-size: 10px; font-weight: 650; }
.scope-grid input,
.evidence-dialog__card input,
.evidence-dialog__card textarea {
  box-sizing: border-box;
  width: 100%;
  border: 1px solid var(--monitor-border);
  border-radius: 7px;
  outline: 0;
  background: var(--monitor-surface);
  color: var(--monitor-text);
  font: inherit;
  font-size: 11px;
}
.scope-grid input { height: 32px; padding: 0 9px; }
.scope-grid input:focus,
.evidence-dialog__card input:focus,
.evidence-dialog__card textarea:focus { border-color: var(--monitor-accent); }

.global-assistant__conversation { display: grid; gap: 22px; margin-top: 26px; }
.global-turn__question { display: flex; justify-content: flex-end; gap: 9px; margin-bottom: 16px; }
.global-turn__question > span {
  order: 2;
  display: grid;
  width: 28px;
  height: 28px;
  flex: 0 0 auto;
  place-items: center;
  border-radius: 8px;
  background: var(--monitor-accent);
  color: #fff;
  font-size: 10px;
  font-weight: 750;
}
.global-turn__question p {
  max-width: 72%;
  margin: 0;
  padding: 8px 12px;
  border: 1px solid color-mix(in srgb, var(--monitor-accent) 18%, var(--monitor-border));
  border-radius: 9px 3px 9px 9px;
  background: var(--monitor-user-bubble);
  color: var(--monitor-text);
  font-size: 12px;
  line-height: 18px;
}
.global-turn__answer { display: grid; grid-template-columns: 30px minmax(0, 1fr); gap: 11px; }
.global-turn__avatar {
  display: grid;
  width: 30px;
  height: 30px;
  place-items: center;
  border: 1px solid color-mix(in srgb, var(--monitor-accent) 24%, var(--monitor-border));
  border-radius: 8px;
  background: var(--monitor-surface);
  color: var(--monitor-accent);
  font-size: 10px;
  font-weight: 800;
}
.global-turn__answer-body { min-width: 0; }
.global-turn__answer-body > header { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.global-turn__answer-body > header strong { font-size: 12px; }
.global-turn__answer-body > header small { color: var(--monitor-muted); font-size: 10px; }
.global-turn__summary { margin: 7px 0 0; color: var(--monitor-text-secondary); font-size: 13px; line-height: 21px; }

.summary-panel,
.candidate-panel,
.run-results,
.tool-trace {
  margin-top: 14px;
  border: 1px solid var(--monitor-border);
  border-radius: 10px;
  background: var(--monitor-surface);
}
.summary-panel { padding: 12px; }
.summary-facts { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); }
.summary-facts article { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; padding: 2px 12px; border-right: 1px solid var(--monitor-border); }
.summary-facts article:first-child { padding-left: 0; }
.summary-facts article:last-child { padding-right: 0; border-right: 0; }
.summary-facts small { color: var(--monitor-muted); font-size: 10px; }
.summary-facts strong { font-size: 19px; font-weight: 780; }
.summary-facts article[data-tone='danger'] strong { color: var(--monitor-error); }
.summary-facts article[data-tone='success'] strong { color: var(--monitor-success); }
.failure-modules { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--monitor-border); }
.failure-modules span { margin-right: 2px; color: var(--monitor-muted); font-size: 10px; }
.failure-modules b { padding: 3px 7px; border-radius: 5px; background: var(--monitor-error-soft); color: var(--monitor-error); font-size: 10px; font-weight: 650; }

.section-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 12px; border-bottom: 1px solid var(--monitor-border); }
.section-heading strong { font-size: 11px; }
.section-heading small { color: var(--monitor-muted); font-size: 10px; }
.candidate-list { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; padding: 10px; }
.candidate-button {
  display: grid;
  grid-template-columns: 30px minmax(0, 1fr) auto;
  align-items: center;
  gap: 9px;
  min-width: 0;
  padding: 8px;
  border: 1px solid var(--monitor-border);
  border-radius: 8px;
  background: var(--monitor-surface);
  color: var(--monitor-text);
  cursor: pointer;
  font: inherit;
  text-align: left;
}
.candidate-button:hover { border-color: var(--monitor-accent); }
.candidate-button__initial { display: grid; width: 30px; height: 30px; place-items: center; border-radius: 7px; background: var(--monitor-fill); color: var(--monitor-accent); font-size: 11px; font-weight: 750; }
.candidate-button > span:nth-child(2) { min-width: 0; }
.candidate-button strong,
.candidate-button small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.candidate-button strong { font-size: 11px; }
.candidate-button small { margin-top: 2px; color: var(--monitor-muted); font-size: 9px; }
.candidate-button > .el-icon { color: var(--monitor-muted); }
.candidate-panel__empty { margin: 0; padding: 14px 12px; color: var(--monitor-muted); font-size: 11px; }

.run-list { display: grid; }
.run-card { display: grid; grid-template-columns: 28px minmax(0, 1fr) auto; align-items: center; gap: 10px; padding: 10px 12px; border-bottom: 1px solid var(--monitor-border); }
.run-card:last-child { border-bottom: 0; }
.run-card__status { display: grid; width: 28px; height: 28px; place-items: center; border-radius: 7px; background: var(--monitor-success-soft); color: var(--monitor-success); }
.run-card__status[data-status='failed'],
.run-card__status[data-status='interrupted'],
.run-card__status[data-status='partial'] { background: var(--monitor-error-soft); color: var(--monitor-error); }
.run-card__body { min-width: 0; }
.run-card__headline { display: flex; min-width: 0; align-items: center; gap: 7px; }
.run-card__headline strong { overflow: hidden; font-size: 11px; text-overflow: ellipsis; white-space: nowrap; }
.run-card__headline span { flex: 0 0 auto; padding: 2px 5px; border-radius: 4px; background: var(--monitor-fill); color: var(--monitor-text-secondary); font-size: 9px; font-weight: 650; }
.run-card__headline span[data-status='failed'],
.run-card__headline span[data-status='interrupted'],
.run-card__headline span[data-status='partial'] { background: var(--monitor-error-soft); color: var(--monitor-error); }
.run-card__body p { overflow: hidden; margin: 3px 0; color: var(--monitor-text-secondary); font-size: 10px; text-overflow: ellipsis; white-space: nowrap; }
.run-card__body small { display: block; overflow: hidden; color: var(--monitor-muted); font-size: 9px; text-overflow: ellipsis; white-space: nowrap; }
.evidence-trigger { display: inline-flex; min-height: 29px; align-items: center; gap: 5px; padding: 0 9px; border: 1px solid var(--monitor-border); border-radius: 7px; background: var(--monitor-surface); color: var(--monitor-text-secondary); cursor: pointer; font: inherit; font-size: 10px; font-weight: 650; }
.evidence-trigger:hover { border-color: var(--monitor-accent); color: var(--monitor-accent); }

.tool-trace { padding: 0; }
.tool-trace summary { padding: 9px 12px; cursor: pointer; color: var(--monitor-text-secondary); font-size: 10px; font-weight: 650; list-style-position: inside; }
.tool-trace summary b { margin-left: 3px; color: var(--monitor-accent); }
.tool-trace ol { display: grid; gap: 6px; margin: 0; padding: 0 12px 10px; list-style: none; }
.tool-trace li { display: flex; align-items: center; justify-content: space-between; gap: 12px; color: var(--monitor-text-secondary); font-size: 10px; }
.tool-trace li span { display: inline-flex; align-items: center; gap: 5px; }
.tool-trace li .el-icon { color: var(--monitor-success); }
.tool-trace li small { color: var(--monitor-muted); }

.evidence-dialog { position: fixed; z-index: 10; inset: 0; display: grid; place-items: center; padding: 20px; background: rgba(15, 23, 42, .42); backdrop-filter: blur(2px); }
.evidence-dialog__card { width: min(460px, 100%); padding: 18px; border: 1px solid var(--monitor-border); border-radius: 12px; background: var(--monitor-surface); box-shadow: 0 18px 50px rgba(15, 23, 42, .18); }
.evidence-dialog__card > header { display: grid; grid-template-columns: 36px minmax(0, 1fr) 28px; align-items: center; gap: 10px; }
.evidence-dialog__icon { display: grid; width: 36px; height: 36px; place-items: center; border-radius: 9px; background: var(--monitor-user-bubble); color: var(--monitor-accent); }
.evidence-dialog__card header strong,
.evidence-dialog__card header small { display: block; }
.evidence-dialog__card header strong { font-size: 13px; }
.evidence-dialog__card header small { margin-top: 2px; color: var(--monitor-muted); font-size: 9px; }
.evidence-dialog__card header button { display: grid; width: 28px; height: 28px; place-items: center; border: 0; border-radius: 6px; background: transparent; color: var(--monitor-muted); cursor: pointer; }
.evidence-dialog__notice { margin: 14px 0; padding: 9px 10px; border-left: 2px solid var(--monitor-accent); background: var(--monitor-fill); color: var(--monitor-text-secondary); font-size: 10px; line-height: 16px; }
.evidence-dialog__card > label { margin-top: 10px; }
.evidence-dialog__card > label b { color: var(--monitor-error); font-size: 9px; }
.evidence-dialog__card > label em { color: var(--monitor-muted); font-size: 9px; font-style: normal; }
.evidence-dialog__card input { height: 34px; padding: 0 9px; }
.evidence-dialog__card textarea { padding: 8px 9px; resize: vertical; line-height: 17px; }
.evidence-dialog__result,
.evidence-dialog__error { display: flex; align-items: center; gap: 6px; margin-top: 10px; padding: 8px 9px; border-radius: 7px; font-size: 10px; }
.evidence-dialog__result { background: var(--monitor-success-soft); color: var(--monitor-success); }
.evidence-dialog__error { background: var(--monitor-error-soft); color: var(--monitor-error); }
.evidence-dialog__card footer { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
.evidence-dialog__card footer button { min-height: 32px; padding: 0 13px; border: 1px solid var(--monitor-border); border-radius: 7px; background: var(--monitor-surface); color: var(--monitor-text-secondary); cursor: pointer; font: inherit; font-size: 11px; font-weight: 650; }
.evidence-dialog__card footer .is-primary { border-color: var(--monitor-accent); background: var(--monitor-accent); color: #fff; }
.evidence-dialog__card footer button:disabled { cursor: not-allowed; opacity: .45; }

.is-loading { animation: global-assistant-spin .8s linear infinite; }
@keyframes global-assistant-spin { to { transform: rotate(360deg); } }

@media (max-width: 760px) {
  .global-assistant { padding: 24px 14px 30px; }
  .scope-grid { grid-template-columns: 1fr 1fr; }
  .candidate-list { grid-template-columns: 1fr; }
  .run-card { grid-template-columns: 28px minmax(0, 1fr); }
  .evidence-trigger { grid-column: 2; justify-self: start; }
}

@media (max-width: 520px) {
  .scope-bar { align-items: flex-start; flex-direction: column; }
  .scope-grid,
  .summary-facts { grid-template-columns: 1fr; }
  .summary-facts article { padding: 6px 0; border-right: 0; border-bottom: 1px solid var(--monitor-border); }
  .summary-facts article:last-child { border-bottom: 0; }
  .global-turn__question p { max-width: calc(100% - 38px); }
}
</style>
