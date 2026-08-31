<template>
  <section class="diagnostic-workspace" :class="{ 'is-inspector-open': inspectedTrace }" aria-label="管理员 AI 诊断会话">
    <header class="diagnostic-header">
      <div class="diagnostic-subject">
        <span class="diagnostic-subject__avatar">{{ subjectInitial }}</span>
        <div class="diagnostic-subject__info">
          <strong>{{ subjectTitle }}</strong>
          <small v-if="subjectUser">{{ subjectUser.username }}<template v-if="subjectUser.email"> · {{ subjectUser.email }}</template></small>
          <small v-else>全租户自动化运行与异常监控</small>
        </div>
      </div>
      <div class="conversation-controls">
        <label class="sr-only" for="conversation-select-box">管理员诊断会话</label>
        <ElSelect
          id="conversation-select-box"
          v-model="selectedConversationId"
          size="small"
          class="conversation-select"
          placeholder="选择诊断会话"
          :disabled="sessionsLoading || asking"
          @change="openSelectedConversation"
        >
          <ElOption v-if="!conversations.length" label="尚未创建诊断会话" value="" />
          <ElOption
            v-for="session in conversations"
            :key="session.conversationId"
            :label="`${session.title} (${session.turnCount} 条)`"
            :value="session.conversationId"
          />
        </ElSelect>
        <button type="button" class="btn-create-session" aria-label="新建管理员诊断会话" :disabled="creatingSession || asking" @click="createSession">
          <ElIcon><Plus /></ElIcon><span>新会话</span>
        </button>
        <button
          v-if="activeConversation"
          type="button"
          class="quiet-button"
          :disabled="sessionsLoading || asking"
          aria-label="归档当前管理员诊断会话"
          @click="archiveSession"
        >
          <ElIcon><Delete /></ElIcon>
        </button>
      </div>
    </header>

    <div class="scope-strip" aria-label="当前监控范围">
      <span class="scope-chip"><ElIcon><Calendar /></ElIcon>{{ scope.dateFrom }} 至 {{ scope.dateTo }}</span>
      <span v-if="scope.workspaceId" class="scope-chip">工作区 {{ scope.workspaceId }}</span>
      <span v-if="scope.deviceId" class="scope-chip">设备 {{ scope.deviceId }}</span>
      <span v-if="!scope.workspaceId && !scope.deviceId" class="scope-chip">全部工作区与设备</span>
    </div>

    <div ref="conversationViewport" class="diagnostic-conversation" aria-live="polite">
      <div v-if="turnsLoading" class="conversation-state"><ElIcon class="is-loading"><Loading /></ElIcon>正在读取诊断会话…</div>
      <div v-else-if="conversationError" class="conversation-state is-error" role="alert">
        <ElIcon><Warning /></ElIcon>{{ conversationError }}
      </div>
      <div v-else-if="!turns.length" class="conversation-empty">
        <div class="conversation-empty__icon-wrap">
          <span class="conversation-empty__icon">AI</span>
        </div>
        <h2>{{ subjectUser ? `分析 ${subjectUser.displayName || subjectUser.username} 的运行情况` : '从全局运行概览开始诊断' }}</h2>
        <p>智能研判自动化运行指标、定位异常根因与高频错误模块。</p>
        <div class="prompt-chips">
          <button type="button" class="prompt-chip" @click="useExample(primaryExample)">
            {{ primaryExample }}
          </button>
          <button v-if="subjectUser" type="button" class="prompt-chip" @click="useExample('最近一次异常发生在哪个模块？')">
            最近一次异常发生在哪个模块？
          </button>
        </div>
      </div>

      <article v-for="turn in turns" :key="turn.turnId" class="diagnostic-turn" :data-role="turn.role">
        <template v-if="turn.role === 'user'">
          <div class="diagnostic-turn__user">
            <p>{{ turn.content }}</p><span>你</span>
          </div>
        </template>
        <template v-else>
          <div class="diagnostic-turn__assistant">
            <span class="assistant-avatar">AI</span>
            <div class="assistant-body">
              <header><strong>运行监控助手</strong><time>{{ formatMonitorTime(turn.createdAt) }}</time></header>
              <p class="assistant-message">{{ turn.content || answerFor(turn)?.text || '没有取得可展示的运行结果。' }}</p>

              <section v-if="answerFor(turn)?.summary" class="turn-summary">
                <article><small>总运行</small><strong>{{ answerFor(turn)?.summary?.totalRuns || 0 }}</strong></article>
                <article data-tone="danger"><small>异常错误</small><strong>{{ answerFor(turn)?.summary?.failureRuns || 0 }}</strong></article>
                <article data-tone="success"><small>正常运行</small><strong>{{ successCount(turn) }}</strong></article>
              </section>

              <section v-if="answerFor(turn)?.topUsers?.length" class="top-users">
                <header><strong>错误较多的用户</strong><small>按错误数排序</small></header>
                <ol>
                  <li v-for="(user, index) in answerFor(turn)?.topUsers" :key="user.userId">
                    <b>{{ index + 1 }}</b>
                    <span><strong>{{ user.ownerName || user.userId }}</strong><small>{{ user.userId }}</small></span>
                    <em>{{ user.failureRuns }} / {{ user.totalRuns }} 次</em>
                  </li>
                </ol>
              </section>

              <section v-if="answerFor(turn)?.runs.length" class="turn-runs">
                <header><strong>运行时间线</strong><small>{{ answerFor(turn)?.runs.length }} 条记录</small></header>
                <article v-for="run in answerFor(turn)?.runs" :key="run.canonicalRunKey || `${run.sourceSystem}:${run.runId}`">
                  <i :data-status="run.status" aria-hidden="true" />
                  <div>
                    <header>
                      <strong>{{ globalRunTitle(run) }}</strong>
                      <span :data-status="run.status">{{ globalRunStatusLabel(run.status) }}</span>
                    </header>
                    <p>{{ run.message || run.completionReason || '本次运行没有补充说明。' }}</p>
                    <small>
                      账号 {{ run.ownerName || subjectUser?.displayName || run.ownerUserId || '未知' }}
                      <template v-if="subjectUser">（{{ subjectUser.username }}<template v-if="subjectUser.email"> · {{ subjectUser.email }}</template>）</template>
                      <template v-if="run.workspaceId"> · 工作区 {{ run.workspaceId }}</template>
                      <template v-if="run.deviceId"> · 设备 {{ run.deviceId }}</template>
                      · {{ formatMonitorTime(run.finishedAt || run.lastEventAt || run.startedAt) }}
                    </small>
                  </div>
                  <button
                    v-if="canRequestEvidenceForRun(run)"
                    type="button"
                    class="evidence-button"
                    @click="openEvidence(run)"
                  >
                    <ElIcon><Document /></ElIcon>申请本机日志
                  </button>
                </article>
              </section>

              <section v-if="answerFor(turn)?.logFiles?.length" class="log-file-attachments" aria-label="本机日志附件">
                <header>
                  <div><strong>本机日志附件</strong><small>已脱敏 · 最多 20 MiB/份 · 24 小时内下载</small></div>
                  <span>{{ answerFor(turn)?.logFiles?.length }} 份</span>
                </header>
                <ul>
                  <li
                    v-for="file in answerFor(turn)?.logFiles"
                    :key="file.requestId || file.sourceId"
                    :data-status="file.status"
                  >
                    <span class="log-file-attachments__icon"><ElIcon><Document /></ElIcon></span>
                    <div class="log-file-attachments__content">
                      <strong>{{ monitorLogFileSourceLabel(file) }}</strong>
                      <small>
                        <template v-if="file.status === 'fulfilled'">{{ formatMonitorLogFileSize(file.sizeBytes) }} · {{ file.lineCount }} 行</template>
                        <template v-else>{{ file.status === 'pending' ? '正在接收日志附件' : '尚未生成附件' }}</template>
                      </small>
                      <em>{{ monitorLogFileStatusLabel(file) }}</em>
                      <p v-if="logFileDownloadErrors[file.requestId || file.sourceId]" role="alert">
                        {{ logFileDownloadErrors[file.requestId || file.sourceId] }}
                      </p>
                    </div>
                    <button
                      v-if="canDownloadLogFile(file)"
                      type="button"
                      :disabled="logFileDownloadingRequestId === file.requestId"
                      :aria-label="`下载${monitorLogFileSourceLabel(file)}`"
                      @click="downloadLogFile(file)"
                    >
                      <ElIcon><Download /></ElIcon>
                      {{ logFileDownloadingRequestId === file.requestId ? '下载中' : '下载' }}
                    </button>
                  </li>
                </ul>
              </section>

              <AgentExecutionTrace
                v-if="answerFor(turn)?.toolTrace.length || modelExecutionFor(turn)"
                :traces="answerFor(turn)?.toolTrace || []"
                :model="modelExecutionFor(turn)"
                @inspect="openTraceInspector($event, answerFor(turn))"
              />
            </div>
          </div>
        </template>
      </article>

      <article v-if="asking && pendingQuestion" class="diagnostic-turn diagnostic-turn--pending" data-role="user">
        <div class="diagnostic-turn__user">
          <p>{{ pendingQuestion }}</p><span>你</span>
        </div>
      </article>
      <div v-if="asking" class="assistant-thinking" role="status" aria-label="诊断请求正在执行">
        <span class="assistant-avatar">AI</span>
        <div class="assistant-body">
          <header><strong>运行监控助手</strong><small>{{ streamStatusLabel }}</small></header>
          <p v-if="streamAssistantContent" class="assistant-message">{{ streamAssistantContent }}</p>
          <AgentExecutionTrace
            :traces="pendingToolTraces"
            :model="streamModelExecution"
            running
            @inspect="openTraceInspector($event, null)"
          />
          <small v-if="streamNotice" class="stream-notice">{{ streamNotice }}</small>
        </div>
      </div>
    </div>

    <form class="diagnostic-composer" @submit.prevent="submitQuestion()">
      <div v-if="askError" class="composer-error" role="alert"><ElIcon><Warning /></ElIcon>{{ askError }}</div>
      <div class="composer-main">
        <textarea
          v-model="question"
          rows="2"
          maxlength="2000"
          :disabled="asking"
          :placeholder="subjectUser ? `询问 ${subjectUser.displayName || subjectUser.username} 的运行情况…` : '询问全局运行情况或特定用户状态…'"
          aria-label="管理员诊断问题"
          @keydown="handleKeydown"
        />
        <button type="submit" :disabled="!canSubmit" aria-label="发送管理员诊断问题">
          <ElIcon><Loading v-if="asking" class="is-loading" /><Promotion v-else /></ElIcon>
        </button>
      </div>
      <footer>
        <span class="privacy-notice"><ElIcon><Lock /></ElIcon> 仅分析系统运行指标与日志</span>
      </footer>
    </form>

    <button
      v-if="inspectedTrace"
      type="button"
      class="trace-inspector-backdrop"
      aria-label="关闭工具详情"
      @click="closeTraceInspector"
    />
    <aside class="trace-inspector" :class="{ 'is-open': inspectedTrace }" :aria-hidden="!inspectedTrace" :inert="!inspectedTrace">
      <header>
        <div>
          <small>诊断轨迹</small>
          <strong>{{ inspectedTrace?.label || '工具详情' }}</strong>
        </div>
        <button type="button" aria-label="关闭工具详情" @click="closeTraceInspector"><ElIcon><Close /></ElIcon></button>
      </header>
      <div v-if="inspectedTrace" class="trace-inspector__body">
        <section class="trace-inspector__status" :data-state="inspectedTrace.state">
          <span aria-hidden="true" />
          <div><strong>{{ inspectedTrace.stateLabel }}</strong><small>{{ inspectedTrace.summary }}</small></div>
        </section>

        <section>
          <h3>执行信息</h3>
          <dl v-if="inspectedTrace.details.length">
            <template v-for="detail in inspectedTrace.details" :key="detail.key">
              <dt>{{ detail.label }}</dt>
              <dd :class="{ 'is-monospace': detail.monospace }">{{ detail.value }}</dd>
            </template>
          </dl>
          <p v-else class="trace-inspector__empty">当前步骤没有额外审计元数据。</p>
        </section>

        <section v-if="inspectedAnswer">
          <h3>本轮证据</h3>
          <dl>
            <dt>数据来源</dt><dd>{{ inspectedSourceLabel }}</dd>
            <template v-if="inspectedAnswer.evidenceRequest?.requestId">
              <dt>证据请求</dt><dd class="is-monospace">{{ inspectedAnswer.evidenceRequest.requestId }}</dd>
              <dt>返回状态</dt><dd>{{ inspectedAnswer.evidenceRequest.status || '未知' }}</dd>
              <dt v-if="inspectedAnswer.evidenceRequest.returnedBytes !== null">返回大小</dt>
              <dd v-if="inspectedAnswer.evidenceRequest.returnedBytes !== null">{{ inspectedAnswer.evidenceRequest.returnedBytes }} bytes</dd>
            </template>
          </dl>
          <button
            v-if="canDownloadInspectedErrorLog"
            type="button"
            class="evidence-download-button"
            :disabled="evidenceDownloading"
            @click="downloadInspectedErrorLog"
          >
            <ElIcon><Download /></ElIcon>{{ evidenceDownloading ? '正在生成…' : inspectedErrorLogDownloadLabel }}
          </button>
          <p v-if="evidenceDownloadError" class="trace-inspector__download-error" role="alert">{{ evidenceDownloadError }}</p>
          <details v-if="inspectedAnswer.evidenceReferences?.length" class="trace-evidence-references">
            <summary>证据引用 · {{ inspectedAnswer.evidenceReferences.length }} 条</summary>
            <ol><li v-for="reference in inspectedAnswer.evidenceReferences" :key="reference">{{ reference }}</li></ol>
          </details>
        </section>

        <p class="trace-inspector__privacy"><ElIcon><Lock /></ElIcon>聊天历史只保存审计引用；下载文件仅包含小助手已脱敏的当前绑定错误证据页。</p>
      </div>
    </aside>

    <div v-if="evidenceTarget" class="evidence-dialog" role="dialog" aria-modal="true" aria-labelledby="user-evidence-title">
      <form class="evidence-card" @submit.prevent="submitEvidence">
        <header>
          <div><strong id="user-evidence-title">申请本机日志证据</strong><small>{{ globalRunTitle(evidenceTarget) }}</small></div>
          <button type="button" aria-label="关闭日志证据申请" @click="closeEvidence"><ElIcon><Close /></ElIcon></button>
        </header>
        <p>小助手只作为经授权的日志桥梁，不会直接查询用户数据库。申请人、账号、设备、运行、用途和结果都会进入审计。</p>
        <label><span>日志组件 <b>必填</b></span><input v-model.trim="evidenceForm.component" required maxlength="128" placeholder="例如 shipping-download"></label>
        <label><span>取证用途 <b>必填</b></span><textarea v-model.trim="evidenceForm.purpose" required rows="3" maxlength="256" placeholder="说明为什么需要查看这段日志" /></label>
        <label><span>日志关键字 <em>可选</em></span><input v-model.trim="evidenceForm.query" maxlength="512" placeholder="例如 timeout、invoice"></label>
        <div v-if="evidenceMessage" class="evidence-result" role="status">{{ evidenceMessage }}</div>
        <div v-if="evidenceError" class="evidence-error" role="alert">{{ evidenceError }}</div>
        <footer><button type="button" @click="closeEvidence">取消</button><button type="submit" class="is-primary" :disabled="!canSubmitEvidence">{{ evidenceSubmitting ? '正在排队…' : '确认申请' }}</button></footer>
      </form>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { Calendar, Close, Delete, Document, Download, Loading, Lock, Plus, Promotion, Warning } from '@element-plus/icons-vue'
import { ElIcon, ElOption, ElSelect } from 'element-plus'

import {
  archiveMonitorConversation,
  buildMonitorEvidenceLogFileDownloadUrl,
  buildMonitorConversationTurnRunStreamUrl,
  buildMonitorEvidenceErrorLogDownloadUrl,
  createMonitorConversation,
  fetchMonitorConversations,
  fetchMonitorConversationTurns,
  normalizeGlobalAssistantAnswer,
  requestGlobalRunObserverEvidence,
  startMonitorConversationTurnRun,
} from '../../../api/runObserverApi'
import { downloadUrlAsFile } from '../../../../shared/api/backendClient'
import type { IdentityUser } from '../../../../features/auth/authTypes'
import {
  canRequestBoundRunEvidence,
  formatMonitorLogFileSize,
  globalRunStatusLabel,
  globalRunTitle,
  isDownloadableMonitorErrorLogEvidence,
  isDownloadableMonitorLogFile,
  localDateBoundary,
  monitorErrorLogSourceKind,
  monitorLogFileSourceLabel,
  monitorLogFileStatusLabel,
} from '../globalRunAssistantModel'
import type { IdentityAdminDevice } from '../../../api/identityAdminApi'
import type {
  GlobalRunAssistantAnswer,
  MonitorLogFileAttachment,
  MonitorConversation,
  MonitorConversationTurn,
  RunObserverRun,
} from '../runMonitorTypes'
import type { UserMonitorScope } from '../userMonitorModel'
import { formatMonitorTime } from '../userMonitorModel'
import {
  agentDataSourceLabel,
  type AgentModelExecution,
  type AgentModelExecutionState,
  type AgentToolEvent,
} from '../agentDiagnosticModel'
import {
  openMonitorConversationEventStream,
  type MonitorConversationStreamConnectionState,
  type MonitorConversationStreamController,
} from '../monitorConversationStream'
import {
  applyMonitorConversationStreamEvent,
  createMonitorConversationStreamState,
  orderedMonitorConversationStreamTools,
  type MonitorConversationStreamEvent,
  type MonitorConversationStreamState,
  type MonitorConversationStreamTool,
} from '../monitorConversationStreamModel'
import AgentExecutionTrace from './AgentExecutionTrace.vue'

defineOptions({ name: 'UserDiagnosticWorkspace' })
const props = defineProps<{
  subjectUser: IdentityUser | null
  scope: UserMonitorScope
  initialConversationId: string
  canRequestEvidence: boolean
  subjectDevices: IdentityAdminDevice[]
}>()
const emit = defineEmits<{
  answered: [answer: GlobalRunAssistantAnswer]
  conversationChange: [conversationId: string]
}>()

const conversations = ref<MonitorConversation[]>([])
const selectedConversationId = ref('')
const turns = ref<MonitorConversationTurn[]>([])
const sessionsLoading = ref(false)
const turnsLoading = ref(false)
const creatingSession = ref(false)
const conversationError = ref('')
const question = ref('')
const pendingQuestion = ref('')
const asking = ref(false)
const askError = ref('')
const conversationViewport = ref<HTMLElement | null>(null)
const evidenceTarget = ref<RunObserverRun | null>(null)
const evidenceSubmitting = ref(false)
const evidenceMessage = ref('')
const evidenceError = ref('')
const evidenceForm = reactive({ component: '', purpose: '', query: '' })
const inspectedTrace = ref<AgentToolEvent | null>(null)
const inspectedAnswer = ref<GlobalRunAssistantAnswer | null>(null)
const streamState = ref<MonitorConversationStreamState | null>(null)
const streamConnectionState = ref<MonitorConversationStreamConnectionState>('closed')
const streamNotice = ref('')
const evidenceDownloading = ref(false)
const evidenceDownloadError = ref('')
const logFileDownloadingRequestId = ref('')
const logFileDownloadErrors = reactive<Record<string, string>>({})
let streamController: MonitorConversationStreamController | null = null
let settlingStream = false
let loadSequence = 0
let logFileRefreshTimer: ReturnType<typeof setTimeout> | null = null
let logFileRefreshAttempts = 0

const activeConversation = computed(() => conversations.value.find((item) => item.conversationId === selectedConversationId.value) || null)
const subjectTitle = computed(() => props.subjectUser
  ? props.subjectUser.displayName || props.subjectUser.username
  : '全部用户')
const subjectInitial = computed(() => props.subjectUser
  ? (props.subjectUser.displayName || props.subjectUser.username).slice(0, 1).toUpperCase()
  : '全')
const primaryExample = computed(() => props.subjectUser
  ? '最近七天有哪些失败运行？'
  : '最近七天哪些用户错误最多？')
const canSubmit = computed(() => Boolean(question.value.trim() && !asking.value && !creatingSession.value))
const canSubmitEvidence = computed(() => Boolean(
  props.canRequestEvidence && evidenceTarget.value && evidenceForm.component.trim()
  && evidenceForm.purpose.trim() && !evidenceSubmitting.value && !evidenceMessage.value,
))
const inspectedSourceLabel = computed(() => agentDataSourceLabel(inspectedAnswer.value?.dataSource || ''))
const inspectedErrorLogSourceKind = computed(() => monitorErrorLogSourceKind(
  inspectedAnswer.value?.evidenceRequest?.errorLogExport?.sourceId || '',
))
const inspectedErrorLogDownloadLabel = computed(() => inspectedErrorLogSourceKind.value === 'automation'
  ? '下载模块报错日志'
  : '下载诊断错误日志')
const streamAssistantContent = computed(() => streamState.value?.assistant.content || '')
const streamModelExecution = computed<AgentModelExecution | null>(() => {
  const model = streamState.value?.model
  if (!model || model.status === 'idle' || (!model.provider && !model.model)) return null
  return {
    provider: model.provider,
    model: model.model,
    status: model.status,
    durationMs: model.durationMs,
    promptTokens: model.promptTokens,
    completionTokens: model.completionTokens,
    totalTokens: model.totalTokens,
    reason: model.reason,
  }
})
const pendingToolTraces = computed(() => orderedMonitorConversationStreamTools(
  streamState.value || createMonitorConversationStreamState(selectedConversationId.value),
).map((tool) => ({
  tool: tool.tool,
  status: tool.status === 'completed' ? 'succeeded' : tool.status,
  count: numberDetail(tool.details.resultCount),
  failureRuns: null,
  reason: tool.error,
  requestId: stringDetail(tool.details.requestId) || tool.callId,
  component: stringDetail(tool.details.component),
  provider: stringDetail(tool.details.provider),
  details: scalarToolDetails(tool),
})))
const streamStatusLabel = computed(() => {
  const status = streamState.value?.status || 'idle'
  if (streamConnectionState.value === 'reconnecting') return '连接恢复中，执行未中断'
  if (status === 'queued') return '已排队'
  if (streamState.value?.model.status === 'running') return '大模型生成中'
  if (status === 'running') return '正在实时执行'
  return streamConnectionState.value === 'connecting' ? '正在连接实时轨迹' : '本轮执行中'
})
const canDownloadInspectedErrorLog = computed(() => Boolean(
  props.canRequestEvidence
  && props.subjectUser?.id
  && isDownloadableMonitorErrorLogEvidence(inspectedAnswer.value?.evidenceRequest)
))

watch(() => props.subjectUser?.id || '', () => {
  cancelActiveStream()
  cancelPendingLogFileRefresh()
  logFileDownloadingRequestId.value = ''
  for (const key of Object.keys(logFileDownloadErrors)) delete logFileDownloadErrors[key]
  void loadConversations(props.initialConversationId)
}, { immediate: true })
watch(() => props.initialConversationId, (conversationId) => {
  if (conversationId === selectedConversationId.value) return
  if (conversationId && conversations.value.some((item) => item.conversationId === conversationId)) {
    selectedConversationId.value = conversationId
    void loadTurns(conversationId)
  }
})
onBeforeUnmount(() => {
  cancelActiveStream()
  cancelPendingLogFileRefresh()
})

async function loadConversations(preferredId = ''): Promise<void> {
  const sequence = ++loadSequence
  sessionsLoading.value = true
  conversationError.value = ''
  turns.value = []
  try {
    const page = await fetchMonitorConversations({
      subjectUserId: props.subjectUser?.id || '',
      includeArchived: false,
      page: 1,
      pageSize: 50,
    })
    if (sequence !== loadSequence) return
    conversations.value = page.items
    selectedConversationId.value = preferredId && page.items.some((item) => item.conversationId === preferredId)
      ? preferredId
      : page.items[0]?.conversationId || ''
    emit('conversationChange', selectedConversationId.value)
    if (selectedConversationId.value) await loadTurns(selectedConversationId.value, sequence)
  } catch (reason) {
    if (sequence === loadSequence) conversationError.value = errorText(reason, '管理员诊断会话暂时不可用。')
  } finally {
    if (sequence === loadSequence) sessionsLoading.value = false
  }
}

async function loadTurns(conversationId: string, parentSequence = loadSequence, silent = false): Promise<void> {
  if (!conversationId) { turns.value = []; return }
  if (!silent) {
    turnsLoading.value = true
    conversationError.value = ''
  }
  try {
    const turnCount = conversations.value.find((item) => item.conversationId === conversationId)?.turnCount || 0
    const pageNumber = Math.max(1, Math.ceil(turnCount / 200))
    const page = await fetchMonitorConversationTurns(conversationId, { page: pageNumber, pageSize: 200 })
    if (parentSequence !== loadSequence || conversationId !== selectedConversationId.value) return
    turns.value = page.items
    schedulePendingLogFileRefresh(conversationId, parentSequence)
    if (!silent) await scrollToLatest()
  } catch (reason) {
    if (!silent && parentSequence === loadSequence) conversationError.value = errorText(reason, '无法读取诊断会话记录。')
    if (silent && parentSequence === loadSequence && conversationId === selectedConversationId.value) {
      schedulePendingLogFileRefresh(conversationId, parentSequence)
    }
  } finally {
    if (!silent && parentSequence === loadSequence) turnsLoading.value = false
  }
}

function hasPendingLogFileAttachments(): boolean {
  return turns.value.some((turn) => {
    const answer = turn.metadata?.answer
    if (!answer || typeof answer !== 'object') return false
    const files = (answer as { logFiles?: unknown }).logFiles
    return Array.isArray(files) && files.some((file) => (
      Boolean(file)
      && typeof file === 'object'
      && (file as { status?: unknown }).status === 'pending'
    ))
  })
}

function cancelPendingLogFileRefresh(): void {
  if (logFileRefreshTimer !== null) clearTimeout(logFileRefreshTimer)
  logFileRefreshTimer = null
  logFileRefreshAttempts = 0
}

function schedulePendingLogFileRefresh(conversationId: string, parentSequence: number): void {
  if (logFileRefreshTimer !== null) clearTimeout(logFileRefreshTimer)
  logFileRefreshTimer = null
  if (!hasPendingLogFileAttachments()) {
    logFileRefreshAttempts = 0
    return
  }
  // Slow Helper uploads remain durable after SSE completion. Refresh only the
  // content-free conversation manifest, with a capped backoff while this page
  // and conversation stay active.
  const delay = Math.min(15_000, 2_500 * (2 ** Math.min(logFileRefreshAttempts, 3)))
  logFileRefreshAttempts += 1
  logFileRefreshTimer = setTimeout(() => {
    logFileRefreshTimer = null
    if (parentSequence !== loadSequence || conversationId !== selectedConversationId.value) return
    void loadTurns(conversationId, parentSequence, true)
  }, delay)
}

function openSelectedConversation(): void {
  cancelPendingLogFileRefresh()
  emit('conversationChange', selectedConversationId.value)
  void loadTurns(selectedConversationId.value)
}

async function createSession(): Promise<MonitorConversation | null> {
  if (creatingSession.value) return null
  creatingSession.value = true
  conversationError.value = ''
  try {
    const conversation = await createMonitorConversation({
      subjectUserId: props.subjectUser?.id || null,
      title: `${subjectTitle.value} · 管理员诊断`,
    })
    conversations.value = [conversation, ...conversations.value]
    selectedConversationId.value = conversation.conversationId
    emit('conversationChange', conversation.conversationId)
    cancelPendingLogFileRefresh()
    turns.value = []
    return conversation
  } catch (reason) {
    conversationError.value = errorText(reason, '无法创建管理员诊断会话。')
    return null
  } finally {
    creatingSession.value = false
  }
}

async function archiveSession(): Promise<void> {
  const conversation = activeConversation.value
  if (!conversation || sessionsLoading.value) return
  sessionsLoading.value = true
  try {
    await archiveMonitorConversation(conversation.conversationId)
    await loadConversations()
  } catch (reason) {
    conversationError.value = errorText(reason, '无法归档当前诊断会话。')
  } finally {
    sessionsLoading.value = false
  }
}

async function submitQuestion(content = question.value): Promise<void> {
  const normalized = content.trim()
  if (!normalized || asking.value) return
  if (props.scope.dateFrom > props.scope.dateTo) {
    askError.value = '开始日期不能晚于结束日期。'
    return
  }
  let conversation = activeConversation.value
  if (!conversation) conversation = await createSession()
  if (!conversation) return
  cancelActiveStream()
  asking.value = true
  pendingQuestion.value = normalized
  question.value = ''
  askError.value = ''
  streamNotice.value = ''
  await scrollToLatest()
  try {
    const response = await startMonitorConversationTurnRun(conversation.conversationId, {
      question: normalized,
      deviceId: props.scope.deviceId || undefined,
      workspaceId: props.scope.workspaceId || undefined,
      dateFrom: localDateBoundary(props.scope.dateFrom),
      dateTo: localDateBoundary(props.scope.dateTo, true),
    })
    const turnRunId = response.turnRun.turnRunId
    if (!response.ok || !turnRunId) throw new Error('诊断服务未返回有效的实时回合编号。')
    streamState.value = createMonitorConversationStreamState(
      conversation.conversationId,
      turnRunId,
    )
    const controller = openMonitorConversationEventStream({
      url: () => buildMonitorConversationTurnRunStreamUrl(
        conversation!.conversationId,
        turnRunId,
      ),
      conversationId: conversation.conversationId,
      onStateChange: ({ state }) => { streamConnectionState.value = state },
      onReconnect: () => { streamNotice.value = '实时连接已恢复，已从上一个事件继续。' },
      onError: (error) => {
        if (!error.recoverable) askError.value = error.message
        else if (error.code === 'connection_unavailable') streamNotice.value = error.message
      },
      onEvent: (event) => {
        if (!streamState.value || streamState.value.turnId !== turnRunId) return
        streamState.value = applyMonitorConversationStreamEvent(streamState.value, event)
        if (event.type === 'turn.completed' || event.type === 'turn.failed') {
          void settleStreamTurn(event, normalized, conversation!.conversationId, turnRunId)
        }
      },
    })
    streamController = controller
    void controller.finished.then((reason) => {
      if (reason !== 'failed' || !asking.value || streamState.value?.turnId !== turnRunId) return
      askError.value = '实时轨迹连接多次恢复失败。回合仍保留在服务端，请刷新会话查看最终结果。'
      if (!question.value) question.value = normalized
      pendingQuestion.value = ''
      asking.value = false
    })
  } catch (reason) {
    askError.value = errorText(reason, '诊断问题发送失败，请稍后重试。')
    if (!question.value) question.value = normalized
    pendingQuestion.value = ''
    asking.value = false
  }
}

async function settleStreamTurn(
  event: MonitorConversationStreamEvent,
  originalQuestion: string,
  conversationId: string,
  turnRunId: string,
): Promise<void> {
  if (settlingStream || streamState.value?.turnId !== turnRunId) return
  settlingStream = true
  try {
    if (event.type === 'turn.failed') {
      askError.value = streamState.value?.error || '诊断回合执行失败。'
      if (!question.value) question.value = originalQuestion
      return
    }
    conversations.value = conversations.value.map((item) => item.conversationId === conversationId
      ? {
          ...item,
          turnCount: item.turnCount + 2,
          lastTurnAt: event.createdAt || new Date().toISOString(),
          updatedAt: event.createdAt || new Date().toISOString(),
        }
      : item)
    await loadTurns(conversationId)
    const latestAssistant = [...turns.value].reverse().find((turn) => turn.role === 'assistant')
    const answer = latestAssistant ? answerFor(latestAssistant) : null
    if (answer) emit('answered', answer)
    await scrollToLatest()
  } finally {
    pendingQuestion.value = ''
    asking.value = false
    settlingStream = false
  }
}

function cancelActiveStream(): void {
  streamController?.cancel()
  streamController = null
  streamState.value = null
  streamConnectionState.value = 'closed'
  streamNotice.value = ''
  pendingQuestion.value = ''
  asking.value = false
  settlingStream = false
}

function useExample(value: string): void { question.value = value; void submitQuestion(value) }
function handleKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return
  event.preventDefault()
  void submitQuestion()
}
function answerFor(turn: MonitorConversationTurn): GlobalRunAssistantAnswer | null {
  const rawAnswer = turn.metadata.answer
  if (!rawAnswer || typeof rawAnswer !== 'object') return null
  return normalizeGlobalAssistantAnswer({ answer: rawAnswer })
}
function modelExecutionFor(turn: MonitorConversationTurn): AgentModelExecution | null {
  const analysis = answerFor(turn)?.analysis
  const status = normalizeModelExecutionState(analysis?.status || '')
  if (!analysis || !status || (!analysis.provider && !analysis.model)) return null
  return {
    provider: analysis.provider,
    model: analysis.model,
    status,
    durationMs: analysis.durationMs,
    promptTokens: analysis.usage.promptTokens,
    completionTokens: analysis.usage.completionTokens,
    totalTokens: analysis.usage.totalTokens,
    reason: '',
  }
}
function normalizeModelExecutionState(value: string): AgentModelExecutionState | null {
  const status = value.trim().toLowerCase()
  if (['succeeded', 'success', 'completed', 'ok'].includes(status)) return 'succeeded'
  if (status === 'running') return 'running'
  if (status === 'failed') return 'failed'
  if (status === 'unavailable') return 'unavailable'
  return null
}
function openTraceInspector(event: AgentToolEvent, answer: GlobalRunAssistantAnswer | null): void {
  inspectedTrace.value = event
  inspectedAnswer.value = answer
}
function closeTraceInspector(): void {
  inspectedTrace.value = null
  inspectedAnswer.value = null
  evidenceDownloadError.value = ''
}

async function downloadInspectedErrorLog(): Promise<void> {
  const requestId = inspectedAnswer.value?.evidenceRequest?.requestId || ''
  const subjectUserId = props.subjectUser?.id || ''
  if (!requestId || !subjectUserId || evidenceDownloading.value) return
  evidenceDownloading.value = true
  evidenceDownloadError.value = ''
  try {
    const url = await buildMonitorEvidenceErrorLogDownloadUrl(subjectUserId, requestId)
    await downloadUrlAsFile(url, `tos-error-evidence-${requestId.slice(0, 8)}.log`)
  } catch (reason) {
    evidenceDownloadError.value = errorText(reason, '错误日志文件下载失败。')
  } finally {
    evidenceDownloading.value = false
  }
}
function canDownloadLogFile(file: MonitorLogFileAttachment): boolean {
  return Boolean(
    props.canRequestEvidence
    && props.subjectUser?.id
    && isDownloadableMonitorLogFile(file),
  )
}
async function downloadLogFile(file: MonitorLogFileAttachment): Promise<void> {
  const subjectUserId = props.subjectUser?.id || ''
  const key = file.requestId || file.sourceId
  if (!subjectUserId || !file.requestId || !canDownloadLogFile(file) || logFileDownloadingRequestId.value) return
  logFileDownloadingRequestId.value = file.requestId
  delete logFileDownloadErrors[key]
  try {
    const url = await buildMonitorEvidenceLogFileDownloadUrl(subjectUserId, file.requestId)
    await downloadUrlAsFile(url, file.filename)
  } catch (reason) {
    logFileDownloadErrors[key] = errorText(reason, '本机日志文件下载失败。')
  } finally {
    logFileDownloadingRequestId.value = ''
  }
}
function successCount(turn: MonitorConversationTurn): number {
  const summary = answerFor(turn)?.summary
  return summary ? Math.max(0, summary.totalRuns - summary.failureRuns) : 0
}
async function scrollToLatest(): Promise<void> {
  await nextTick()
  const viewport = conversationViewport.value
  if (viewport) viewport.scrollTop = viewport.scrollHeight
}

function canRequestEvidenceForRun(run: RunObserverRun): boolean {
  return props.canRequestEvidence && canRequestBoundRunEvidence(
    run,
    props.subjectDevices,
    props.subjectUser?.id || '',
  )
}
function openEvidence(run: RunObserverRun): void {
  if (!canRequestEvidenceForRun(run)) return
  evidenceTarget.value = run
  evidenceForm.component = run.moduleId || 'desktop-helper'
  evidenceForm.purpose = ''
  evidenceForm.query = ''
  evidenceMessage.value = ''
  evidenceError.value = ''
}
function closeEvidence(): void {
  if (evidenceSubmitting.value) return
  evidenceTarget.value = null
  evidenceMessage.value = ''
  evidenceError.value = ''
}
async function submitEvidence(): Promise<void> {
  const run = evidenceTarget.value
  if (!run || !canSubmitEvidence.value) return
  evidenceSubmitting.value = true
  evidenceError.value = ''
  try {
    const receipt = await requestGlobalRunObserverEvidence({
      canonicalRunKey: run.canonicalRunKey || '',
      userId: run.ownerUserId || props.subjectUser?.id || undefined,
      purpose: evidenceForm.purpose,
      component: evidenceForm.component,
      query: evidenceForm.query || undefined,
      maxLines: 500,
      maxBytes: 262_144,
    })
    if (!receipt.ok) { evidenceError.value = receipt.reason || '日志证据申请未被接受。'; return }
    evidenceMessage.value = receipt.requestId ? `申请已排队（${receipt.requestId}）` : '申请已排队，等待小助手领取。'
  } catch (reason) {
    evidenceError.value = errorText(reason, '日志证据申请未能排队。')
  } finally {
    evidenceSubmitting.value = false
  }
}
function errorText(reason: unknown, fallback: string): string { return reason instanceof Error ? reason.message : fallback }
function stringDetail(value: unknown): string { return typeof value === 'string' ? value : '' }
function numberDetail(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}
function scalarToolDetails(tool: MonitorConversationStreamTool): Record<string, string | number | boolean | null> {
  const details: Record<string, string | number | boolean | null> = { callId: tool.callId }
  for (const key of ['requestId', 'component', 'logScope', 'provider', 'returnedBytes', 'hasMore']) {
    const value = tool.details[key]
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || value === null) {
      details[key] = value
    }
  }
  return details
}
</script>

<style scoped>
.diagnostic-workspace {
  position: relative;
  display: grid;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  grid-template-rows: 52px 34px minmax(0, 1fr) auto;
  background: var(--monitor-bg);
}
.diagnostic-header {
  display: flex;
  height: 52px;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 0 16px;
  border-bottom: 1px solid var(--monitor-border);
  background: var(--monitor-surface);
}
.diagnostic-subject {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 10px;
}
.diagnostic-subject__avatar {
  display: grid;
  width: 32px;
  height: 32px;
  flex: 0 0 auto;
  place-items: center;
  border-radius: 8px;
  background: var(--monitor-accent);
  color: #fff;
  font-size: 13px;
  font-weight: 700;
}
.diagnostic-subject__info {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 1px;
}
.diagnostic-subject__info strong {
  overflow: hidden;
  color: var(--monitor-text);
  font-size: 13px;
  font-weight: 700;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.diagnostic-subject__info small {
  overflow: hidden;
  color: var(--monitor-muted);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.conversation-controls {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 8px;
}
.conversation-select,
.conversation-controls :deep(.el-select),
.conversation-controls select {
  width: min(220px, 28vw);
}
.conversation-controls :deep(.el-select__wrapper) {
  border-radius: 6px !important;
  box-shadow: 0 0 0 1px var(--monitor-border) inset !important;
  background: var(--monitor-fill) !important;
}
.conversation-controls :deep(.el-select__wrapper.is-focused) {
  border-color: var(--monitor-accent);
  box-shadow: 0 0 0 1px var(--monitor-accent) inset !important;
  background: var(--monitor-surface) !important;
}
.btn-create-session {
  display: inline-flex;
  height: 30px;
  align-items: center;
  gap: 5px;
  padding: 0 10px;
  border: 1px solid var(--monitor-border);
  border-radius: 6px;
  background: var(--monitor-surface);
  color: var(--monitor-text);
  cursor: pointer;
  font: inherit;
  font-size: 11.5px;
  font-weight: 500;
  transition: all 0.15s ease;
}
.btn-create-session:hover {
  border-color: var(--monitor-accent);
  color: var(--monitor-accent);
}
.conversation-controls .quiet-button {
  display: grid;
  width: 30px;
  height: 30px;
  place-items: center;
  border: 1px solid var(--monitor-border);
  border-radius: 6px;
  background: var(--monitor-surface);
  color: var(--monitor-muted);
  cursor: pointer;
  transition: all 0.15s ease;
}
.conversation-controls .quiet-button:hover {
  border-color: var(--monitor-error);
  color: var(--monitor-error);
}
.scope-strip {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 8px;
  overflow-x: auto;
  padding: 0 16px;
  border-bottom: 1px solid var(--monitor-border);
  background: var(--monitor-surface);
  color: var(--monitor-muted);
  scrollbar-width: none;
}
.scope-chip {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 4px;
  font-size: 11px;
}
.diagnostic-conversation {
  min-height: 0;
  overflow-y: auto;
  padding: 24px clamp(16px, 4vw, 40px) 24px;
  scroll-behavior: smooth;
}
.conversation-state {
  display: flex;
  min-height: 160px;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: var(--monitor-muted);
  font-size: 12px;
}
.conversation-state.is-error { color: var(--monitor-error); }
.conversation-empty {
  display: flex;
  width: min(560px, 100%);
  min-height: 100%;
  margin: 0 auto;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
}
.conversation-empty__icon-wrap {
  display: grid;
  width: 48px;
  height: 48px;
  place-items: center;
  border-radius: 14px;
  background: linear-gradient(135deg, color-mix(in srgb, var(--monitor-accent) 15%, var(--monitor-surface)), color-mix(in srgb, var(--monitor-accent) 25%, var(--monitor-surface)));
  box-shadow: 0 4px 12px color-mix(in srgb, var(--monitor-accent) 20%, transparent);
}
.conversation-empty__icon {
  color: var(--monitor-accent);
  font-size: 16px;
  font-weight: 800;
  letter-spacing: -0.5px;
}
.conversation-empty h2 {
  margin: 14px 0 6px;
  color: var(--monitor-text);
  font-size: 16px;
  font-weight: 700;
}
.conversation-empty p {
  max-width: 420px;
  margin: 0;
  color: var(--monitor-muted);
  font-size: 12px;
  line-height: 18px;
}
.prompt-chips {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
  margin-top: 20px;
}
.prompt-chip {
  min-height: 32px;
  padding: 0 14px;
  border: 1px solid var(--monitor-border);
  border-radius: 999px;
  background: var(--monitor-surface);
  color: var(--monitor-text-secondary);
  cursor: pointer;
  font: inherit;
  font-size: 11.5px;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
  transition: all 0.15s ease;
}
.prompt-chip:hover {
  border-color: var(--monitor-accent);
  color: var(--monitor-accent);
  background: var(--monitor-user-bubble);
  transform: translateY(-1px);
}
.diagnostic-turn {
  width: min(840px, 100%);
  margin: 0 auto 20px;
}
.diagnostic-turn__user {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
.diagnostic-turn__user span {
  display: grid;
  width: 28px;
  height: 28px;
  flex: 0 0 auto;
  place-items: center;
  border-radius: 7px;
  background: var(--monitor-accent);
  color: #fff;
  font-size: 11px;
  font-weight: 700;
}
.diagnostic-turn__user p {
  max-width: min(75%, 580px);
  margin: 0;
  padding: 9px 13px;
  border-radius: 12px 2px 12px 12px;
  background: var(--monitor-accent);
  color: #ffffff;
  font-size: 12.5px;
  line-height: 20px;
  box-shadow: 0 2px 8px color-mix(in srgb, var(--monitor-accent) 25%, transparent);
}
.diagnostic-turn__assistant {
  display: grid;
  grid-template-columns: 32px minmax(0, 1fr);
  gap: 12px;
}
.assistant-avatar {
  display: grid;
  width: 32px;
  height: 32px;
  place-items: center;
  border-radius: 9px;
  background: var(--monitor-user-bubble);
  border: 1px solid color-mix(in srgb, var(--monitor-accent) 20%, var(--monitor-border));
  color: var(--monitor-accent);
  font-size: 11.5px;
  font-weight: 800;
}
.assistant-body { min-width: 0; }
.assistant-body > header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.assistant-body > header strong {
  color: var(--monitor-text);
  font-size: 12px;
  font-weight: 600;
}
.assistant-body > header time {
  color: var(--monitor-muted);
  font-size: 11px;
}
.assistant-message {
  margin: 6px 0 0;
  color: var(--monitor-text);
  font-size: 12.5px;
  line-height: 21px;
  white-space: pre-wrap;
}
.turn-summary {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  margin-top: 12px;
}
.turn-summary article {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 8px 12px;
  border: 1px solid var(--monitor-border);
  border-radius: 8px;
  background: var(--monitor-surface);
}
.turn-summary small { color: var(--monitor-muted); font-size: 11px; }
.turn-summary strong { color: var(--monitor-text); font-size: 16px; font-weight: 700; }
.turn-summary article[data-tone='danger'] strong { color: var(--monitor-error); }
.turn-summary article[data-tone='success'] strong { color: var(--monitor-success); }
.top-users {
  margin-top: 12px;
  border: 1px solid var(--monitor-border);
  border-radius: 8px;
  background: var(--monitor-surface);
  overflow: hidden;
}
.top-users > header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  border-bottom: 1px solid var(--monitor-border);
  background: var(--monitor-fill);
}
.top-users > header strong { font-size: 11.5px; font-weight: 600; }
.top-users > header small { color: var(--monitor-muted); font-size: 11px; }
.top-users ol { margin: 0; padding: 0; list-style: none; }
.top-users li {
  display: grid;
  grid-template-columns: 22px minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--monitor-border);
}
.top-users li:last-child { border-bottom: 0; }
.top-users li > b {
  display: grid;
  width: 20px;
  height: 20px;
  place-items: center;
  border-radius: 5px;
  background: var(--monitor-fill);
  color: var(--monitor-muted);
  font-size: 10.5px;
}
.top-users li > span { min-width: 0; }
.top-users li > span strong { display: block; overflow: hidden; font-size: 11.5px; text-overflow: ellipsis; white-space: nowrap; }
.top-users li > span small { display: block; overflow: hidden; color: var(--monitor-muted); font-size: 10.5px; text-overflow: ellipsis; white-space: nowrap; }
.top-users li > em { color: var(--monitor-error); font-size: 11px; font-style: normal; font-weight: 600; }
.turn-runs {
  margin-top: 12px;
  border: 1px solid var(--monitor-border);
  border-radius: 8px;
  background: var(--monitor-surface);
  overflow: hidden;
}
.turn-runs > header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  border-bottom: 1px solid var(--monitor-border);
  background: var(--monitor-fill);
}
.turn-runs > header strong { font-size: 11.5px; font-weight: 600; }
.turn-runs > header small { color: var(--monitor-muted); font-size: 11px; }
.turn-runs > article {
  display: grid;
  grid-template-columns: 7px minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  padding: 9px 12px;
  border-bottom: 1px solid var(--monitor-border);
}
.turn-runs > article:last-child { border-bottom: 0; }
.turn-runs > article > i { width: 7px; height: 7px; border-radius: 50%; background: var(--monitor-success); }
.turn-runs > article > i[data-status='failed'],
.turn-runs > article > i[data-status='interrupted'],
.turn-runs > article > i[data-status='partial'] { background: var(--monitor-error); }
.turn-runs article div { min-width: 0; }
.turn-runs article div > header { display: flex; min-width: 0; align-items: center; gap: 6px; }
.turn-runs article div > header strong { overflow: hidden; font-size: 11.5px; text-overflow: ellipsis; white-space: nowrap; }
.turn-runs article div > header span { flex: 0 0 auto; padding: 1px 5px; border-radius: 4px; background: var(--monitor-fill); color: var(--monitor-muted); font-size: 10.5px; }
.turn-runs article div > header span[data-status='failed'],
.turn-runs article div > header span[data-status='interrupted'] { background: var(--monitor-error-soft); color: var(--monitor-error); }
.turn-runs article div > p,
.turn-runs article div > small { display: block; overflow: hidden; margin: 2px 0 0; color: var(--monitor-muted); font-size: 11px; text-overflow: ellipsis; white-space: nowrap; }
.log-file-attachments {
  margin-top: 12px;
  overflow: hidden;
  border: 1px solid var(--monitor-border);
  border-radius: 9px;
  background: var(--monitor-surface);
}
.log-file-attachments > header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 9px 12px;
  border-bottom: 1px solid var(--monitor-border);
  background: var(--monitor-fill);
}
.log-file-attachments > header div { display: flex; min-width: 0; flex-direction: column; gap: 1px; }
.log-file-attachments > header strong { color: var(--monitor-text); font-size: 11.5px; font-weight: 650; }
.log-file-attachments > header small,
.log-file-attachments > header > span { color: var(--monitor-muted); font-size: 10.5px; }
.log-file-attachments ul { margin: 0; padding: 0; list-style: none; }
.log-file-attachments li {
  display: grid;
  grid-template-columns: 28px minmax(0, 1fr) auto;
  align-items: center;
  gap: 9px;
  min-height: 53px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--monitor-border);
}
.log-file-attachments li:last-child { border-bottom: 0; }
.log-file-attachments__icon {
  display: grid;
  width: 27px;
  height: 27px;
  place-items: center;
  border-radius: 7px;
  background: var(--monitor-fill);
  color: var(--monitor-muted);
}
.log-file-attachments li[data-status='fulfilled'] .log-file-attachments__icon { background: var(--monitor-success-soft); color: var(--monitor-success); }
.log-file-attachments li[data-status='pending'] .log-file-attachments__icon { background: var(--monitor-warning-soft); color: var(--monitor-warning); }
.log-file-attachments li[data-status='failed'] .log-file-attachments__icon,
.log-file-attachments li[data-status='denied'] .log-file-attachments__icon { background: var(--monitor-error-soft); color: var(--monitor-error); }
.log-file-attachments__content { display: flex; min-width: 0; flex-direction: column; gap: 1px; }
.log-file-attachments__content > strong,
.log-file-attachments__content > small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.log-file-attachments__content > strong { color: var(--monitor-text); font-size: 11.5px; font-weight: 600; }
.log-file-attachments__content > small { color: var(--monitor-muted); font-size: 10.5px; }
.log-file-attachments__content > em { color: var(--monitor-warning); font-size: 10.5px; font-style: normal; }
.log-file-attachments li[data-status='fulfilled'] .log-file-attachments__content > em { color: var(--monitor-success); }
.log-file-attachments li[data-status='failed'] .log-file-attachments__content > em,
.log-file-attachments li[data-status='denied'] .log-file-attachments__content > em { color: var(--monitor-error); }
.log-file-attachments__content > p { margin: 2px 0 0; color: var(--monitor-error); font-size: 10.5px; }
.log-file-attachments li > button {
  display: inline-flex;
  min-height: 28px;
  align-items: center;
  gap: 5px;
  padding: 0 9px;
  border: 1px solid color-mix(in srgb, var(--monitor-accent) 40%, var(--monitor-border));
  border-radius: 7px;
  background: transparent;
  color: var(--monitor-accent);
  cursor: pointer;
  font: inherit;
  font-size: 10.5px;
  font-weight: 600;
}
.log-file-attachments li > button:hover:not(:disabled) { border-color: var(--monitor-accent); background: color-mix(in srgb, var(--monitor-accent) 7%, transparent); }
.log-file-attachments li > button:disabled { cursor: wait; opacity: .58; }
.evidence-button {
  display: inline-flex;
  min-height: 26px;
  align-items: center;
  gap: 4px;
  padding: 0 8px;
  border: 1px solid var(--monitor-border);
  border-radius: 6px;
  background: var(--monitor-surface);
  color: var(--monitor-text-secondary);
  cursor: pointer;
  font: inherit;
  font-size: 11px;
  transition: all 0.15s ease;
}
.evidence-button:hover {
  border-color: var(--monitor-accent);
  color: var(--monitor-accent);
}
.assistant-thinking {
  display: grid;
  width: min(840px, 100%);
  grid-template-columns: 32px minmax(0, 1fr);
  gap: 12px;
  margin: 0 auto;
}
.assistant-thinking .assistant-body > header { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.assistant-thinking .assistant-body > header strong { color: var(--monitor-text); font-size: 12px; font-weight: 600; }
.assistant-thinking .assistant-body > header small { color: var(--monitor-muted); font-size: 10.5px; }
.stream-notice {
  display: block;
  margin-top: 7px;
  color: var(--monitor-muted);
  font-size: 10.5px;
  line-height: 16px;
}
.diagnostic-turn--pending { margin-bottom: 12px; opacity: .9; }
.diagnostic-composer {
  width: min(calc(100% - 32px), 840px);
  margin: 0 auto 16px;
  padding: 10px 12px 8px;
  border: 1px solid var(--monitor-border-strong);
  border-radius: 12px;
  background: var(--monitor-surface);
  box-shadow: 0 4px 16px rgba(15, 23, 42, 0.05);
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
.diagnostic-composer:focus-within {
  border-color: var(--monitor-accent);
  box-shadow: 0 4px 20px color-mix(in srgb, var(--monitor-accent) 15%, transparent);
}
.composer-main {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 36px;
  gap: 10px;
  align-items: end;
}
.composer-main textarea {
  width: 100%;
  min-height: 42px;
  resize: none;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--monitor-text);
  font: inherit;
  font-size: 12.5px;
  line-height: 20px;
}
.composer-main textarea::placeholder {
  color: var(--monitor-muted);
}
.composer-main > button {
  display: grid;
  width: 36px;
  height: 36px;
  place-items: center;
  border: 0;
  border-radius: 8px;
  background: var(--monitor-accent);
  color: #fff;
  cursor: pointer;
  transition: opacity 0.15s ease, transform 0.15s ease;
}
.composer-main > button:disabled { cursor: not-allowed; opacity: .4; }
.composer-main > button:not(:disabled):hover { transform: scale(1.03); }
.diagnostic-composer > footer {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  margin-top: 6px;
  border-top: 1px solid var(--monitor-border);
  padding-top: 6px;
}
.privacy-notice {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--monitor-muted);
  font-size: 11px;
}
.composer-error {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-bottom: 6px;
  color: var(--monitor-error);
  font-size: 11.5px;
}
.trace-inspector-backdrop {
  position: absolute;
  z-index: 10;
  inset: 0;
  border: 0;
  background: rgba(15, 23, 42, .18);
  cursor: default;
}
.trace-inspector {
  position: absolute;
  z-index: 11;
  top: 0;
  right: 0;
  bottom: 0;
  display: grid;
  width: min(380px, 92%);
  grid-template-rows: 58px minmax(0, 1fr);
  border-left: 1px solid var(--monitor-border);
  background: var(--monitor-surface);
  box-shadow: -12px 0 32px rgba(15, 23, 42, .09);
  opacity: 0;
  pointer-events: none;
  transform: translateX(100%);
  transition: transform .24s cubic-bezier(.4, 0, .2, 1), opacity .18s ease;
}
.trace-inspector.is-open { opacity: 1; pointer-events: auto; transform: translateX(0); }
.trace-inspector > header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 16px;
  border-bottom: 1px solid var(--monitor-border);
}
.trace-inspector > header div { display: flex; min-width: 0; flex-direction: column; gap: 1px; }
.trace-inspector > header small { color: var(--monitor-muted); font-size: 10.5px; }
.trace-inspector > header strong { overflow: hidden; color: var(--monitor-text); font-size: 13px; text-overflow: ellipsis; white-space: nowrap; }
.trace-inspector > header button {
  display: grid;
  width: 28px;
  height: 28px;
  flex: 0 0 auto;
  place-items: center;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--monitor-muted);
  cursor: pointer;
}
.trace-inspector > header button:hover { background: var(--monitor-fill); color: var(--monitor-text); }
.trace-inspector__body { min-height: 0; overflow-y: auto; padding: 16px; }
.trace-inspector__status {
  display: grid;
  grid-template-columns: 8px minmax(0, 1fr);
  align-items: center;
  gap: 9px;
  padding: 10px 11px;
  border: 1px solid var(--monitor-border);
  border-radius: 10px;
  background: var(--monitor-fill);
}
.trace-inspector__status > span { width: 8px; height: 8px; border-radius: 50%; background: var(--monitor-muted); }
.trace-inspector__status[data-state='ok'] > span { background: var(--monitor-success); }
.trace-inspector__status[data-state='running'] > span { background: var(--monitor-accent); }
.trace-inspector__status[data-state='warning'] > span,
.trace-inspector__status[data-state='blocked'] > span,
.trace-inspector__status[data-state='stopped'] > span { background: var(--monitor-warning); }
.trace-inspector__status[data-state='error'] > span { background: var(--monitor-error); }
.trace-inspector__status div { display: flex; min-width: 0; flex-direction: column; gap: 2px; }
.trace-inspector__status strong { color: var(--monitor-text); font-size: 12px; }
.trace-inspector__status small { overflow: hidden; color: var(--monitor-muted); font-size: 11px; text-overflow: ellipsis; white-space: nowrap; }
.trace-inspector__body section + section { margin-top: 18px; }
.trace-inspector__body h3 { margin: 0 0 8px; color: var(--monitor-text); font-size: 11.5px; font-weight: 650; }
.trace-inspector__body dl { display: grid; grid-template-columns: 84px minmax(0, 1fr); margin: 0; border-top: 1px solid var(--monitor-border); }
.trace-inspector__body dt,
.trace-inspector__body dd { margin: 0; padding: 7px 0; border-bottom: 1px solid var(--monitor-border); font-size: 10.5px; line-height: 17px; }
.trace-inspector__body dt { color: var(--monitor-muted); }
.trace-inspector__body dd { overflow-wrap: anywhere; color: var(--monitor-text-secondary); }
.trace-inspector__body dd.is-monospace,
.trace-evidence-references li { font-family: 'SFMono-Regular', Consolas, 'Liberation Mono', monospace; }
.trace-inspector__empty { margin: 0; color: var(--monitor-muted); font-size: 11px; }
.evidence-download-button {
  display: inline-flex;
  min-height: 31px;
  align-items: center;
  gap: 6px;
  margin-top: 10px;
  padding: 0 11px;
  border: 1px solid color-mix(in srgb, var(--monitor-accent) 45%, var(--monitor-border));
  border-radius: 7px;
  background: color-mix(in srgb, var(--monitor-accent) 8%, var(--monitor-surface));
  color: var(--monitor-accent);
  cursor: pointer;
  font: inherit;
  font-size: 11px;
  font-weight: 600;
}
.evidence-download-button:hover:not(:disabled) {
  border-color: var(--monitor-accent);
  background: color-mix(in srgb, var(--monitor-accent) 13%, var(--monitor-surface));
}
.evidence-download-button:disabled { cursor: wait; opacity: .58; }
.trace-inspector__download-error {
  margin: 7px 0 0;
  color: var(--monitor-error);
  font-size: 10.5px;
  line-height: 16px;
}
.trace-evidence-references { margin-top: 10px; }
.trace-evidence-references summary { color: var(--monitor-text-secondary); cursor: pointer; font-size: 11px; }
.trace-evidence-references ol { display: grid; gap: 6px; max-height: 220px; margin: 8px 0 0; overflow: auto; padding: 9px 9px 9px 28px; border-radius: 8px; background: var(--monitor-fill); }
.trace-evidence-references li { color: var(--monitor-muted); font-size: 10px; overflow-wrap: anywhere; }
.trace-inspector__privacy { display: flex; align-items: flex-start; gap: 6px; margin: 18px 0 0; padding: 9px; border-left: 2px solid var(--monitor-accent); background: var(--monitor-fill); color: var(--monitor-muted); font-size: 10.5px; line-height: 16px; }
.evidence-dialog {
  position: fixed;
  z-index: 20;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 20px;
  background: rgba(15, 23, 42, .46);
}
.evidence-card {
  width: min(460px, 100%);
  padding: 20px;
  border: 1px solid var(--monitor-border);
  border-radius: 12px;
  background: var(--monitor-surface);
  box-shadow: 0 20px 50px rgba(15, 23, 42, .2);
}
.evidence-card > header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.evidence-card header strong { font-size: 13.5px; font-weight: 700; }
.evidence-card header small { margin-top: 2px; color: var(--monitor-muted); font-size: 11px; }
.evidence-card header button {
  display: grid;
  width: 28px;
  height: 28px;
  place-items: center;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--monitor-muted);
  cursor: pointer;
}
.evidence-card > p {
  margin: 12px 0;
  padding: 8px 10px;
  border-left: 2px solid var(--monitor-accent);
  background: var(--monitor-fill);
  color: var(--monitor-text-secondary);
  font-size: 11px;
  line-height: 16px;
}
.evidence-card > label {
  display: flex;
  margin-top: 10px;
  flex-direction: column;
  gap: 5px;
}
.evidence-card label span { color: var(--monitor-text-secondary); font-size: 11.5px; }
.evidence-card label b { color: var(--monitor-error); }
.evidence-card label em { color: var(--monitor-muted); font-style: normal; }
.evidence-card input,
.evidence-card textarea {
  box-sizing: border-box;
  width: 100%;
  border: 1px solid var(--monitor-border);
  border-radius: 7px;
  outline: 0;
  background: var(--monitor-surface);
  color: var(--monitor-text);
  font: inherit;
  font-size: 11.5px;
}
.evidence-card input { height: 33px; padding: 0 9px; }
.evidence-card textarea { padding: 8px 9px; resize: vertical; }
.evidence-card input:focus,
.evidence-card textarea:focus { border-color: var(--monitor-accent); }
.evidence-result, .evidence-error { margin-top: 9px; padding: 8px; border-radius: 6px; font-size: 11px; }
.evidence-result { background: var(--monitor-success-soft); color: var(--monitor-success); }
.evidence-error { background: var(--monitor-error-soft); color: var(--monitor-error); }
.evidence-card > footer { display: flex; justify-content: flex-end; gap: 8px; margin-top: 14px; }
.evidence-card > footer button {
  min-height: 31px;
  padding: 0 12px;
  border: 1px solid var(--monitor-border);
  border-radius: 7px;
  background: var(--monitor-surface);
  color: var(--monitor-text-secondary);
  cursor: pointer;
  font: inherit;
  font-size: 11.5px;
}
.evidence-card > footer .is-primary { border-color: var(--monitor-accent); background: var(--monitor-accent); color: #fff; }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
button:focus-visible, select:focus-visible, textarea:focus-visible, input:focus-visible, summary:focus-visible { outline: 2px solid var(--monitor-accent); outline-offset: 2px; }
.is-loading { animation: spin .8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }

@media (max-width: 720px) {
  .diagnostic-workspace { grid-template-rows: auto 34px minmax(0, 1fr) auto; }
  .diagnostic-header { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; padding: 8px 12px; }
  .diagnostic-subject { width: 100%; }
  .conversation-controls { display: grid; width: 100%; grid-template-columns: minmax(0, 1fr) 32px 30px; gap: 6px; }
  .conversation-controls label { min-width: 0; }
  .conversation-controls select { width: 100%; min-width: 0; }
  .conversation-controls button { width: 32px; justify-content: center; padding: 0; }
  .conversation-controls .quiet-button { width: 30px; }
  .conversation-controls button span { display: none; }
  .turn-runs > article { grid-template-columns: 7px minmax(0, 1fr); }
  .evidence-button { grid-column: 2; justify-self: start; }
}
@media (prefers-reduced-motion: reduce) {
  .diagnostic-conversation { scroll-behavior: auto; }
  .trace-inspector { transition: none; }
  .is-loading { animation-duration: 1.8s; }
}
</style>
