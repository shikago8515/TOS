<template>
  <section class="analysis-canvas">
    <header class="analysis-canvas__header">
      <div class="analysis-canvas__identity">
        <strong :title="activeTitle">{{ activeTitle }}</strong>
      </div>
      <div v-if="hasSelection" class="analysis-canvas__meta">
        <span class="meta-tag meta-tag--module">{{ activeModule }}</span>
        <i />
        <span class="meta-tag meta-tag--state">{{ activeState }}</span>
        <i />
        <time class="meta-time">{{ activeTime }}</time>
      </div>
    </header>

    <div class="analysis-canvas__scroll">
      <!-- 空状态时展示：AI 监控实时看板 -->
      <div v-if="!hasSelection" class="analysis-dashboard">
        <div class="dashboard-hero">
          <div class="dashboard-hero__badge">
            <span class="pulse-dot" />
            <span>AI 智能监控运行中</span>
          </div>
          <h2>智能监控与故障研判中心</h2>
          <p>实时捕获系统运行异常，由 AI Agent 自动推断根本原因并生成处置建议</p>
        </div>

        <div class="dashboard-cards">
          <div class="dash-card">
            <div class="dash-card__icon dash-card__icon--blue">
              <ElIcon><Monitor /></ElIcon>
            </div>
            <div class="dash-card__body">
              <strong>全链路异常感知</strong>
              <p>实时监听业务流与自动化脚本执行，毫秒级捕获中断与错误事件。</p>
            </div>
          </div>

          <div class="dash-card">
            <div class="dash-card__icon dash-card__icon--teal">
              <ElIcon><MagicStick /></ElIcon>
            </div>
            <div class="dash-card__body">
              <strong>AI 深度根因研判</strong>
              <p>智能区分业务数据填报问题与底层源码缺陷，提供精准排查指引。</p>
            </div>
          </div>

          <div class="dash-card">
            <div class="dash-card__icon dash-card__icon--amber">
              <ElIcon><Lock /></ElIcon>
            </div>
            <div class="dash-card__body">
              <strong>安全审批与审计</strong>
              <p>任何自动化修复均需人工审批，所有排查操作均留存完整可审计轨迹。</p>
            </div>
          </div>
        </div>

        <div class="dashboard-pipeline">
          <span class="pipeline-title">Agent 自动化诊断流水线</span>
          <div class="pipeline-steps">
            <div class="step-item">
              <span class="step-num">01</span>
              <span>异常捕获</span>
            </div>
            <ElIcon class="step-arrow"><ArrowRight /></ElIcon>
            <div class="step-item">
              <span class="step-num">02</span>
              <span>证据链提取</span>
            </div>
            <ElIcon class="step-arrow"><ArrowRight /></ElIcon>
            <div class="step-item">
              <span class="step-num">03</span>
              <span>AI 根因分析</span>
            </div>
            <ElIcon class="step-arrow"><ArrowRight /></ElIcon>
            <div class="step-item">
              <span class="step-num">04</span>
              <span>人机协同决策</span>
            </div>
          </div>
        </div>

        <div class="dashboard-empty-hint">
          <ElIcon><CircleCheck /></ElIcon>
          <span>当前没有需要研判的问题</span>
        </div>
      </div>

      <!-- 选中具体问题时展示：AI 研判工作流 -->
      <div v-else class="analysis-thread">
        <div v-if="errorMessage" class="analysis-thread__error" role="alert">
          <ElIcon><Warning /></ElIcon>
          <span>{{ errorMessage }}</span>
        </div>

        <!-- 研判结论卡片 -->
        <article class="verdict" :data-lane="lane">
          <span class="verdict__mark">
            <ElIcon><CircleCheck v-if="lane === 'business'" /><DocumentChecked v-else /></ElIcon>
          </span>
          <div class="verdict__content">
            <small>AI 研判判定</small>
            <strong>{{ lane === 'business' ? '无需修改源码' : '需要检查源码' }}</strong>
          </div>
          <button
            v-if="lane === 'business' && businessRun"
            type="button"
            class="verdict__action-btn"
            :disabled="actionLoading"
            @click="emit('update-business', nextBusinessStatus, '')"
          >
            {{ businessActionLabel }}
          </button>
        </article>

        <!-- AI 诊断分析结论卡片 -->
        <article class="assistant-entry">
          <span class="assistant-entry__avatar">AI</span>
          <div class="assistant-entry__content">
            <header>
              <strong>诊断分析结论</strong>
              <time>{{ activeTime }}</time>
            </header>
            <div v-if="loading" class="assistant-thinking" aria-live="polite">
              <span class="thinking-dot" />
              正在读取问题证据并进行综合研判…
            </div>
            <template v-else>
              <p class="assistant-entry__text">{{ analysisSummary }}</p>
              <details v-if="guidance.length" class="guidance-disclosure" open>
                <summary>推荐处理步骤 <b>{{ guidance.length }}</b></summary>
                <ol class="guidance-list">
                  <li v-for="item in guidance" :key="item">{{ item }}</li>
                </ol>
              </details>
            </template>
          </div>
        </article>

        <!-- Agent 执行流与思维链（必须包含 class="tool-chain"） -->
        <AgentExecutionFlow class="analysis-agent-flow tool-chain" v-bind="mainAgentFlow" />

        <!-- 证据与相关文件 -->
        <details v-if="relatedFiles.length" class="evidence-disclosure">
          <summary>关联证据与文件 <b>{{ relatedFiles.length }}</b></summary>
          <div class="evidence-grid">
            <article v-for="file in relatedFiles" :key="file.key" class="evidence-file-card">
              <div class="evidence-file-card__icon">
                <ElIcon><Document /></ElIcon>
              </div>
              <div class="evidence-file-card__info">
                <strong :title="file.name">{{ file.name }}</strong>
                <small>{{ file.meta }}</small>
              </div>
            </article>
          </div>
        </details>

        <!-- 源码复核结果 -->
        <article v-if="sourceResult" class="assistant-entry assistant-entry--result">
          <span class="assistant-entry__avatar assistant-entry__avatar--lt">LT</span>
          <div class="assistant-entry__content">
            <header>
              <strong>LuenThai Agent 复核结论</strong>
              <span class="result-badge">{{ sourceResult.executionStatus === 'changed' ? '修改结果' : '只读结果' }}</span>
            </header>
            <p class="assistant-entry__text">{{ sourceResult.changeSummary || sourceResult.summary }}</p>
            <blockquote v-if="sourceResult.proposal.summary">{{ sourceResult.proposal.summary }}</blockquote>
            <details v-if="sourceResult.sourceRefs.length" class="source-refs" open>
              <summary>涉及源码位置 <b>{{ sourceResult.sourceRefs.length }} 处</b></summary>
              <code v-for="reference in sourceResult.sourceRefs" :key="`${reference.repoAlias}:${reference.relativePath}:${reference.startLine}`">
                {{ reference.repoAlias }} · {{ reference.relativePath }}:{{ reference.startLine }}
              </code>
            </details>
          </div>
        </article>

        <!-- 问答消息历史 -->
        <template v-for="message in currentMessages" :key="message.id">
          <article v-if="message.role === 'user'" class="chat-message chat-message--user">
            <div class="user-bubble">
              <small>你</small>
              <p>{{ message.content }}</p>
            </div>
          </article>
          <article v-else class="assistant-entry assistant-entry--follow-up" :data-error="message.error || undefined">
            <span class="assistant-entry__avatar">AI</span>
            <div class="assistant-entry__content">
              <header><strong>{{ message.error ? '提问未完成' : 'AI 研判回答' }}</strong></header>
              <AgentExecutionFlow class="follow-up-agent-flow tool-chain" v-bind="messageFlow(message)" />
              <p class="assistant-entry__text">{{ message.content }}</p>
              <details v-if="message.evidence.length" class="source-refs">
                <summary>引用证据 <b>{{ message.evidence.length }} 条</b></summary>
                <code v-for="evidence in message.evidence" :key="evidence">{{ evidence }}</code>
              </details>
            </div>
          </article>
        </template>

        <!-- 正在发送中动效 -->
        <article v-if="isSending" class="assistant-entry assistant-entry--pending" aria-live="polite">
          <span class="assistant-entry__avatar">AI</span>
          <div class="assistant-entry__content">
            <AgentExecutionFlow class="follow-up-agent-flow tool-chain" v-bind="liveQuestionFlow" />
          </div>
        </article>
      </div>
    </div>

    <!-- 底部操作与对话提问区 -->
    <footer v-if="hasSelection" class="analysis-canvas__composer">
      <div v-if="sourceJob?.reviewStatus === 'pending'" class="approval-card">
        <span class="approval-card__icon"><ElIcon><Lock /></ElIcon></span>
        <div class="approval-card__body">
          <strong>等待审批确认</strong>
          <p>仅允许修改复核列出的代码与文件范围。</p>
        </div>
        <div class="approval-card__actions">
          <button type="button" :disabled="actionLoading" @click="emit('review-source', 'dismiss')">无需修改</button>
          <button class="is-primary" type="button" :disabled="actionLoading" @click="emit('review-source', 'approve_change')">批准修改</button>
        </div>
      </div>

      <div v-else-if="sourceJob?.status === 'failed'" class="approval-card approval-card--error">
        <span class="approval-card__icon"><ElIcon><CircleClose /></ElIcon></span>
        <div class="approval-card__body">
          <strong>本次处理没有完成</strong>
          <p>{{ sourceJob.error || '可以保留现有证据并重新排队。' }}</p>
        </div>
        <button class="is-primary" type="button" :disabled="actionLoading" @click="emit('retry-source')">重新排队</button>
      </div>

      <div v-else class="question-composer">
        <textarea
          v-model="question"
          rows="1"
          :disabled="!currentRunRef || isSending"
          :placeholder="currentRunRef ? '向 AI 监控助手继续提问关于此次运行的具体情况… (Enter 发送, Shift+Enter 换行)' : '当前记录暂不支持继续提问'"
          @keydown="handleQuestionKeydown"
        />
        <button type="button" :disabled="!canSend" aria-label="发送问题" @click="sendQuestion">
          <ElIcon><Promotion /></ElIcon>
        </button>
      </div>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  ArrowRight,
  CircleCheck,
  CircleClose,
  Document,
  DocumentChecked,
  Lock,
  MagicStick,
  Monitor,
  Promotion,
  Warning,
} from '@element-plus/icons-vue'
import { ElIcon } from 'element-plus'

import { askRunObserverAssistant, fetchRunObserverDetail } from '../../../api/runObserverApi'
import { businessIssueTitle, businessModuleLabel, businessStatusLabel, formatBusinessTime } from '../businessFollowUpPresentation'
import { collectRunArtifacts } from '../runMonitorModel'
import {
  buildAgentFlow,
  buildBusinessToolRows,
  buildSourceToolRows,
  formatMonitorTime,
  sourceStateLabel,
  type MonitorAgentFlow,
  type MonitorLane,
} from '../runMonitorWorkbenchModel'
import type {
  AgentTrace,
  RunBusinessStatus,
  RunObserverDetailResponse,
  RunObserverRun,
  RunObserverRunRef,
} from '../runMonitorTypes'
import type {
  SourceInvestigationDetail,
  SourceInvestigationJob,
} from '../sourceInvestigationTypes'
import AgentExecutionFlow from './AgentExecutionFlow.vue'

interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  evidence: string[]
  trace: AgentTrace | null
  error?: boolean
}

const props = defineProps<{
  lane: MonitorLane
  businessRun: RunObserverRun | null
  businessDetail: RunObserverDetailResponse | null
  sourceJob: SourceInvestigationJob | null
  sourceDetail: SourceInvestigationDetail | null
  loading: boolean
  errorMessage: string
  actionLoading: boolean
}>()
const emit = defineEmits<{
  'update-business': [status: Exclude<RunBusinessStatus, 'not_applicable'>, note: string]
  'review-source': [decision: 'approve_change' | 'dismiss']
  'retry-source': []
}>()

const question = ref('')
const messages = ref<Record<string, ChatMessage[]>>({})
const sendingKey = ref('')
const liveQuestionTrace = ref<AgentTrace | null>(null)
let messageSequence = 0
let tracePollSequence = 0

const hasSelection = computed(() => props.lane === 'business' ? Boolean(props.businessRun) : Boolean(props.sourceJob))
const activeTitle = computed(() => {
  if (props.lane === 'business') return props.businessRun ? businessIssueTitle(props.businessRun) : '业务数据问题'
  return props.sourceJob?.cloudAnalysis.summary || props.sourceJob?.failureEvidence.message || '源码问题'
})
const activeModule = computed(() => props.lane === 'business'
  ? businessModuleLabel(props.businessRun?.moduleId || '', props.businessRun?.ownerName || '')
  : businessModuleLabel(props.sourceJob?.module || '', props.sourceJob?.reviewedByName || ''))
const activeState = computed(() => props.lane === 'business'
  ? businessStatusLabel(props.businessRun?.businessStatus || 'not_applicable')
  : props.sourceJob ? sourceStateLabel(props.sourceJob) : '')
const activeTime = computed(() => props.lane === 'business'
  ? formatBusinessTime(props.businessRun?.finishedAt || props.businessRun?.lastEventAt || '')
  : formatMonitorTime(props.sourceJob?.updatedAt || props.sourceJob?.createdAt || ''))
const latestBusinessAnalysis = computed(() => props.businessDetail?.analyses.at(-1) || null)
const analysisSummary = computed(() => {
  if (props.lane === 'business') {
    return latestBusinessAnalysis.value?.summary || props.businessRun?.message || '业务任务没有全部完成。'
  }
  return props.sourceJob?.reviewResult?.summary
    || props.sourceJob?.cloudAnalysis.rootCause
    || props.sourceJob?.cloudAnalysis.summary
    || props.sourceJob?.failureEvidence.message
    || '等待分析结果。'
})
const guidance = computed(() => {
  if (props.lane === 'source') return props.sourceJob?.cloudAnalysis.recommendations || []
  if (latestBusinessAnalysis.value?.suggestions.length) return latestBusinessAnalysis.value.suggestions
  const missing = props.businessRun?.missingCount
  return [
    missing ? `补充缺少的 ${missing} 项业务资料。` : '核对上传文件中的必填资料是否完整。',
    '按当前模块提示修正数据后重新运行。',
  ]
})
const toolRows = computed(() => props.lane === 'business'
  ? buildBusinessToolRows(props.businessDetail)
  : buildSourceToolRows(props.sourceDetail))
const mainAgentFlow = computed<MonitorAgentFlow>(() => {
  const trace = props.lane === 'business' ? props.businessDetail?.agentTraces[0] || null : null
  const flow = buildAgentFlow(trace, props.loading || props.sourceJob?.status === 'leased')
  if (props.lane === 'business') return { ...flow, tools: toolRows.value }
  const lifecycle = (props.sourceDetail?.events || []).slice(-10).map((event) => {
    const title = event.details.progress?.title || event.details.reason || event.details.action || '分析状态已更新'
    return `${formatMonitorTime(event.occurredAt)} · ${title}`
  })
  return {
    ...flow,
    state: sourceFlowState(),
    summary: sourceFlowSummary(),
    details: lifecycle.length ? lifecycle : flow.details,
    tools: toolRows.value,
  }
})
const sourceResult = computed(() => props.sourceJob?.result || props.sourceJob?.reviewResult || null)
const relatedFiles = computed(() => {
  if (props.lane === 'source') {
    return (props.sourceJob?.evidenceFiles || []).map((file) => ({
      key: file.fileId,
      name: file.fileName || file.fileId,
      meta: `${fileRole(file.role)} · ${formatSize(file.size)}`,
    }))
  }
  return collectRunArtifacts(props.businessDetail).map((file) => ({
    key: file.fileId || `${file.role}:${file.name}`,
    name: file.name,
    meta: `${fileRole(file.role)} · ${formatSize(file.size)}`,
  }))
})
const nextBusinessStatus = computed<Exclude<RunBusinessStatus, 'not_applicable'>>(() => {
  if (props.businessRun?.businessStatus === 'pending') return 'acknowledged'
  if (props.businessRun?.businessStatus === 'acknowledged') return 'resolved'
  return 'pending'
})
const businessActionLabel = computed(() => nextBusinessStatus.value === 'acknowledged'
  ? '我已了解'
  : nextBusinessStatus.value === 'resolved' ? '标记已处理' : '重新打开')
const conversationKey = computed(() => props.lane === 'business'
  ? `business:${props.businessRun?.canonicalRunKey || props.businessRun?.runId || ''}`
  : `source:${props.sourceJob?.jobId || ''}`)
const currentMessages = computed(() => messages.value[conversationKey.value] || [])
const isSending = computed(() => sendingKey.value === conversationKey.value)
const liveQuestionFlow = computed<MonitorAgentFlow>(() => buildAgentFlow(liveQuestionTrace.value, true))
const currentRunRef = computed<RunObserverRunRef | null>(() => {
  if (props.lane === 'business') return props.businessRun
  const job = props.sourceJob
  if (!job?.subjectRef.runId) return null
  return {
    sourceSystem: job.sourceSystem,
    environment: job.environment,
    runId: job.subjectRef.runId,
    canonicalRunKey: job.subjectRef.canonicalRunKey,
  }
})
const canSend = computed(() => Boolean(currentRunRef.value && question.value.trim() && !isSending.value))

watch(conversationKey, () => { question.value = '' })

async function sendQuestion(): Promise<void> {
  const run = currentRunRef.value
  const content = question.value.trim()
  const key = conversationKey.value
  if (!run || !content || isSending.value) return
  appendMessage(key, { id: nextMessageId('user'), role: 'user', content, evidence: [], trace: null })
  question.value = ''
  sendingKey.value = key
  liveQuestionTrace.value = null
  const submittedAt = Date.now()
  const pollId = ++tracePollSequence
  void pollQuestionTrace(run, content, submittedAt, key, pollId)
  try {
    const answer = await askRunObserverAssistant(run, content)
    const trace = await loadQuestionTrace(run, content, submittedAt).catch(() => liveQuestionTrace.value)
    appendMessage(key, {
      id: nextMessageId('assistant'),
      role: 'assistant',
      content: answer.answer || answer.message || '没有取得补充分析结果。',
      evidence: answer.evidenceReferences,
      trace,
    })
  } catch (reason) {
    appendMessage(key, {
      id: nextMessageId('assistant-error'),
      role: 'assistant',
      content: reason instanceof Error ? reason.message : '提问没有完成，请稍后重试。',
      evidence: [],
      trace: liveQuestionTrace.value,
      error: true,
    })
  } finally {
    if (pollId === tracePollSequence) tracePollSequence += 1
    if (sendingKey.value === key) sendingKey.value = ''
    liveQuestionTrace.value = null
  }
}

async function pollQuestionTrace(
  run: RunObserverRunRef,
  content: string,
  submittedAt: number,
  key: string,
  pollId: number,
): Promise<void> {
  while (pollId === tracePollSequence && sendingKey.value === key) {
    try {
      const trace = await loadQuestionTrace(run, content, submittedAt)
      if (pollId === tracePollSequence && sendingKey.value === key) liveQuestionTrace.value = trace
    } catch {
      // 请求本身仍在运行时，短暂的轨迹读取失败不覆盖最终回答。
    }
    await wait(650)
  }
}

async function loadQuestionTrace(
  run: RunObserverRunRef,
  content: string,
  submittedAt: number,
): Promise<AgentTrace | null> {
  const detail = await fetchRunObserverDetail(run)
  return detail.agentTraces.find((trace) => {
    if (trace.mode !== 'assistant' || trace.question !== content) return false
    const createdAt = Date.parse(trace.createdAt)
    return !Number.isFinite(createdAt) || createdAt >= submittedAt - 5_000
  }) || null
}

function messageFlow(message: ChatMessage): MonitorAgentFlow {
  const flow = buildAgentFlow(message.trace, false)
  if (!message.error) return flow
  return {
    ...flow,
    state: 'error',
    summary: message.content,
    details: flow.details.length ? flow.details : ['本轮提问没有完成。'],
  }
}

function sourceFlowState(): MonitorAgentFlow['state'] {
  if (props.sourceJob?.status === 'failed') return 'error'
  if (props.sourceJob?.status === 'cancelled') return 'stopped'
  if (props.loading || props.sourceJob?.status === 'queued' || props.sourceJob?.status === 'leased') return 'running'
  return 'ok'
}

function sourceFlowSummary(): string {
  if (props.loading) return '正在读取本次 Agent 执行轨迹…'
  if (props.sourceJob?.status === 'queued') return '正在等待 LuenThai Agent 领取任务…'
  if (props.sourceJob?.status === 'leased') return props.sourceJob.executionAuthorization === 'approved_change'
    ? 'LuenThai Agent 正在执行你批准的修改…'
    : 'LuenThai Agent 正在只读检查源码…'
  if (props.sourceJob?.status === 'failed') return props.sourceJob.error || '本次源码分析没有完成'
  if (props.sourceJob?.status === 'cancelled') return '本次源码分析已停止'
  return '已完成源码检查并保存可审计结果'
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds))
}

function appendMessage(key: string, message: ChatMessage): void {
  messages.value = { ...messages.value, [key]: [...(messages.value[key] || []), message] }
}
function nextMessageId(prefix: string): string { messageSequence += 1; return `${prefix}-${Date.now()}-${messageSequence}` }
function handleQuestionKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return
  event.preventDefault()
  void sendQuestion()
}
function fileRole(value: string): string {
  if (value === 'input') return '输入文件'
  if (value === 'result' || value === 'output') return '结果文件'
  if (value === 'error') return '错误记录'
  return '相关文件'
}
function formatSize(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '大小未知'
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / 1024 / 1024).toFixed(1)} MB`
}
</script>

<style scoped>
.analysis-canvas {
  display: flex;
  min-width: 0;
  min-height: 0;
  flex-direction: column;
  background: var(--monitor-bg);
}

.analysis-canvas__header {
  display: flex;
  min-height: 54px;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 8px 20px;
  border-bottom: 1px solid var(--monitor-border);
  background: var(--monitor-surface);
}

.analysis-canvas__identity { min-width: 0; }
.analysis-canvas__identity strong {
  display: block;
  overflow: hidden;
  max-width: min(50vw, 680px);
  color: var(--monitor-text);
  font-size: 15px;
  font-weight: 750;
  line-height: 22px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.analysis-canvas__meta {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 8px;
  font-size: 11px;
}

.analysis-canvas__meta i {
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: var(--monitor-border-strong);
}

.meta-tag {
  padding: 1px 8px;
  border-radius: 999px;
  font-weight: 600;
}

.meta-tag--module {
  background: var(--monitor-fill);
  color: var(--monitor-text-secondary);
}

.meta-tag--state {
  background: #eff6ff;
  color: var(--monitor-accent);
}

.meta-time {
  color: var(--monitor-muted);
}

.analysis-canvas__scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
}

/* AI 监控大盘（空状态） */
.analysis-dashboard {
  display: flex;
  min-height: 100%;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 28px;
  padding: 40px 24px;
  text-align: center;
}

.dashboard-hero {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  max-width: 580px;
}

.dashboard-hero__badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 10px;
  border: 1px solid rgba(21, 145, 95, 0.2);
  border-radius: 999px;
  background: var(--monitor-success-soft);
  color: var(--monitor-success);
  font-size: 11px;
  font-weight: 700;
}

.pulse-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--monitor-success);
  box-shadow: 0 0 0 0 rgba(21, 145, 95, 0.5);
  animation: pulse-ring 2s cubic-bezier(0.4, 0, 0.6, 1) infinite;
}

.dashboard-hero h2 {
  margin: 0;
  color: var(--monitor-text);
  font-size: 22px;
  font-weight: 800;
  letter-spacing: -0.02em;
}

.dashboard-hero p {
  margin: 0;
  color: var(--monitor-text-secondary);
  font-size: 13px;
  line-height: 20px;
}

.dashboard-cards {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
  max-width: 820px;
  width: 100%;
  text-align: left;
}

.dash-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px;
  border: 1px solid var(--monitor-border);
  border-radius: 12px;
  background: var(--monitor-surface);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.02);
  transition: transform 0.18s ease, border-color 0.18s ease;
}

.dash-card:hover {
  border-color: var(--monitor-border-strong);
  transform: translateY(-2px);
}

.dash-card__icon {
  width: 36px;
  height: 36px;
  display: grid;
  place-items: center;
  border-radius: 10px;
  font-size: 18px;
}

.dash-card__icon--blue { background: #eff6ff; color: #2563eb; }
.dash-card__icon--teal { background: #f0fdfa; color: #0d9488; }
.dash-card__icon--amber { background: #fffbeb; color: #d97706; }

.dash-card__body strong {
  display: block;
  color: var(--monitor-text);
  font-size: 13px;
  font-weight: 700;
  line-height: 18px;
}

.dash-card__body p {
  margin: 4px 0 0;
  color: var(--monitor-muted);
  font-size: 11px;
  line-height: 16px;
}

.dashboard-pipeline {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-width: 820px;
  width: 100%;
  padding: 16px 20px;
  border: 1px dashed var(--monitor-border-strong);
  border-radius: 12px;
  background: var(--monitor-fill);
}

.pipeline-title {
  color: var(--monitor-muted);
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.03em;
}

.pipeline-steps {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.step-item {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--monitor-text-secondary);
  font-size: 12px;
  font-weight: 600;
}

.step-num {
  padding: 2px 6px;
  border-radius: 6px;
  background: var(--monitor-surface);
  color: var(--monitor-accent);
  font-size: 10px;
  font-weight: 800;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.05);
}

.step-arrow {
  color: var(--monitor-muted);
  font-size: 14px;
}

.dashboard-empty-hint {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--monitor-muted);
  font-size: 12px;
}

.dashboard-empty-hint .el-icon {
  color: var(--monitor-success);
  font-size: 15px;
}

/* 研判工作区（选中时） */
.analysis-thread {
  width: min(820px, calc(100% - 40px));
  margin: 0 auto;
  padding: 20px 0 32px;
}

.analysis-thread__error {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 14px;
  padding: 10px 14px;
  border: 1px solid rgba(217, 45, 32, 0.2);
  border-radius: 10px;
  background: var(--monitor-error-soft);
  color: var(--monitor-error);
  font-size: 12px;
}

.verdict {
  --lane-color: var(--monitor-business);
  display: grid;
  grid-template-columns: 34px minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  margin-bottom: 16px;
  padding: 10px 14px;
  border: 1px solid var(--monitor-border);
  border-radius: 12px;
  background: var(--monitor-surface);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.04);
}

.verdict[data-lane='source'] { --lane-color: var(--monitor-source); }

.verdict__mark {
  display: grid;
  width: 34px;
  height: 34px;
  place-items: center;
  border-radius: 9px;
  background: color-mix(in srgb, var(--lane-color) 12%, transparent);
  color: var(--lane-color);
  font-size: 16px;
}

.verdict__content small {
  display: block;
  color: var(--monitor-muted);
  font-size: 10px;
}

.verdict__content strong {
  display: block;
  color: var(--monitor-text);
  font-size: 14px;
  font-weight: 750;
  line-height: 20px;
}

.verdict__action-btn,
.approval-card button {
  min-height: 32px;
  padding: 0 14px;
  border: 1px solid var(--monitor-border-strong);
  border-radius: 8px;
  background: var(--monitor-surface);
  color: var(--monitor-text-secondary);
  cursor: pointer;
  font-family: inherit;
  font-size: 12px;
  font-weight: 650;
  transition: all 0.18s ease;
}

.verdict__action-btn:hover,
.approval-card button:hover {
  border-color: var(--lane-color, var(--monitor-accent));
  color: var(--lane-color, var(--monitor-accent));
  background: var(--monitor-fill);
}

.assistant-entry {
  display: grid;
  grid-template-columns: 32px minmax(0, 1fr);
  gap: 12px;
}

.assistant-entry + .assistant-entry,
.assistant-entry + .analysis-agent-flow,
.analysis-agent-flow + .assistant-entry,
.evidence-disclosure + .assistant-entry {
  margin-top: 18px;
}

.assistant-entry__avatar {
  display: grid;
  width: 32px;
  height: 32px;
  place-items: center;
  border-radius: 9px;
  background: linear-gradient(135deg, #4176e6, #2563eb);
  color: #ffffff;
  font-family: Bahnschrift, 'Segoe UI', sans-serif;
  font-size: 11px;
  font-weight: 800;
  box-shadow: 0 2px 6px rgba(37, 99, 235, 0.2);
}

.assistant-entry__avatar--lt {
  background: linear-gradient(135deg, #0d9488, #0f766e);
  box-shadow: 0 2px 6px rgba(13, 148, 136, 0.2);
}

.assistant-entry__content {
  min-width: 0;
  padding-top: 2px;
}

.assistant-entry__content > header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 24px;
}

.assistant-entry__content > header strong {
  color: var(--monitor-text);
  font-size: 13px;
  font-weight: 750;
}

.assistant-entry__content > header time {
  color: var(--monitor-muted);
  font-size: 11px;
}

.result-badge {
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--monitor-fill);
  color: var(--monitor-text-secondary);
  font-size: 10px;
}

.assistant-entry__text {
  margin: 6px 0 0;
  color: var(--monitor-text);
  font-size: 13px;
  line-height: 22px;
  white-space: pre-wrap;
}

.assistant-entry__content blockquote {
  margin: 10px 0 0;
  padding: 8px 12px;
  border-left: 3px solid var(--monitor-source);
  background: var(--monitor-fill);
  color: var(--monitor-text-secondary);
  font-size: 12px;
  line-height: 19px;
  border-radius: 0 8px 8px 0;
}

.assistant-thinking {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
  color: var(--monitor-muted);
  font-size: 12px;
}

.thinking-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--monitor-accent);
  animation: thinking-pulse 1.4s ease-out infinite;
}

.guidance-disclosure {
  margin-top: 10px;
  border: 1px solid var(--monitor-border);
  border-radius: 10px;
  background: var(--monitor-fill);
  padding: 6px 12px;
}

.guidance-disclosure summary {
  color: var(--monitor-text);
  cursor: pointer;
  font-size: 12px;
  font-weight: 700;
  list-style: none;
}

.guidance-disclosure summary::-webkit-details-marker { display: none; }
.guidance-disclosure summary b { margin-left: 4px; color: var(--monitor-accent); }

.guidance-list {
  display: grid;
  gap: 6px;
  margin: 8px 0 4px;
  padding-left: 20px;
  color: var(--monitor-text-secondary);
  font-size: 12px;
  line-height: 20px;
}

.analysis-agent-flow { margin: 16px 0 0 44px; }
.follow-up-agent-flow { margin-top: 8px; }

.evidence-disclosure,
.source-refs {
  margin: 14px 0 0 44px;
  border: 1px solid var(--monitor-border);
  border-radius: 10px;
  background: var(--monitor-surface);
  overflow: hidden;
}

.evidence-disclosure summary,
.source-refs summary {
  padding: 8px 12px;
  color: var(--monitor-text-secondary);
  cursor: pointer;
  font-size: 12px;
  font-weight: 650;
}

.evidence-disclosure summary b,
.source-refs summary b { margin-left: 4px; color: var(--monitor-accent); }

.evidence-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  padding: 0 10px 10px;
}

.evidence-file-card {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--monitor-fill);
}

.evidence-file-card__icon {
  font-size: 16px;
  color: var(--monitor-accent);
}

.evidence-file-card__info { min-width: 0; }
.evidence-file-card__info strong,
.evidence-file-card__info small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.evidence-file-card__info strong { color: var(--monitor-text); font-size: 12px; font-weight: 650; }
.evidence-file-card__info small { color: var(--monitor-muted); font-size: 10px; }

.source-refs code {
  display: block;
  padding: 6px 12px;
  border-top: 1px solid var(--monitor-border);
  color: var(--monitor-text-secondary);
  font-family: Consolas, 'SFMono-Regular', monospace;
  font-size: 11px;
  line-height: 18px;
}

.chat-message--user {
  display: flex;
  justify-content: flex-end;
  margin-top: 18px;
}

.user-bubble {
  max-width: min(560px, 84%);
  padding: 10px 14px;
  border-radius: 14px 14px 2px 14px;
  background: var(--monitor-user-bubble);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.04);
}

.user-bubble small { display: block; color: var(--monitor-muted); font-size: 10px; }
.user-bubble p { margin: 2px 0 0; color: var(--monitor-text); font-size: 13px; line-height: 20px; white-space: pre-wrap; }

/* 底部交互区 */
.analysis-canvas__composer {
  flex: 0 0 auto;
  padding: 12px 20px 16px;
  background: linear-gradient(to bottom, transparent, var(--monitor-bg) 20%);
}

.question-composer,
.approval-card {
  width: min(820px, 100%);
  margin: 0 auto;
  border: 1px solid var(--monitor-border-strong);
  background: var(--monitor-surface);
  box-shadow: var(--monitor-composer-shadow);
}

.question-composer {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 36px;
  align-items: end;
  gap: 8px;
  padding: 8px 10px 8px 16px;
  border-radius: 20px;
}

.question-composer textarea {
  min-height: 24px;
  max-height: 140px;
  padding: 4px 0;
  border: 0;
  outline: 0;
  resize: none;
  background: transparent;
  color: var(--monitor-text);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
}

.question-composer textarea::placeholder { color: var(--monitor-muted); font-size: 12px; }

.question-composer button {
  display: grid;
  width: 36px;
  height: 36px;
  place-items: center;
  border: 0;
  border-radius: 50%;
  background: var(--monitor-accent);
  color: #fff;
  cursor: pointer;
  font-size: 16px;
  transition: all 0.18s ease;
}

.question-composer button:disabled {
  cursor: default;
  opacity: .35;
}

.approval-card {
  display: grid;
  grid-template-columns: 36px minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  border-color: color-mix(in srgb, var(--monitor-warning) 36%, var(--monitor-border));
  border-radius: 14px;
}

.approval-card__icon {
  display: grid;
  width: 36px;
  height: 36px;
  place-items: center;
  border-radius: 9px;
  background: var(--monitor-warning-soft);
  color: var(--monitor-warning);
  font-size: 16px;
}

.approval-card__body strong { display: block; color: var(--monitor-text); font-size: 13px; font-weight: 700; }
.approval-card__body p { margin: 2px 0 0; color: var(--monitor-muted); font-size: 11px; }

.approval-card__actions { display: flex; gap: 8px; }
.approval-card button.is-primary {
  border-color: var(--monitor-accent);
  background: var(--monitor-accent);
  color: #fff;
}

.approval-card--error {
  border-color: color-mix(in srgb, var(--monitor-error) 36%, var(--monitor-border));
}

.approval-card--error .approval-card__icon {
  background: var(--monitor-error-soft);
  color: var(--monitor-error);
}

@keyframes thinking-pulse { 70%, 100% { box-shadow: 0 0 0 8px transparent; } }
@keyframes pulse-ring {
  0% { transform: scale(0.95); box-shadow: 0 0 0 0 rgba(21, 145, 95, 0.7); }
  70% { transform: scale(1); box-shadow: 0 0 0 6px rgba(21, 145, 95, 0); }
  100% { transform: scale(0.95); box-shadow: 0 0 0 0 rgba(21, 145, 95, 0); }
}

@media (max-width: 720px) {
  .analysis-canvas__meta { display: none; }
  .analysis-thread { width: calc(100% - 24px); padding-top: 14px; }
  .dashboard-cards { grid-template-columns: 1fr; }
  .pipeline-steps { flex-direction: column; gap: 6px; }
  .step-arrow { transform: rotate(90deg); }
  .evidence-grid { grid-template-columns: 1fr; }
  .verdict { grid-template-columns: 34px minmax(0, 1fr); }
  .verdict button { grid-column: 2; justify-self: start; }
  .approval-card { grid-template-columns: 32px minmax(0, 1fr); }
  .approval-card__actions { grid-column: 2; }
}

@media (prefers-reduced-motion: reduce) {
  .assistant-thinking span,
  .pulse-dot { animation: none; }
}
</style>
