export type DocumentType = 'invoice' | 'reference' | 'packing_list' | 'tc_invoice' | 'unknown'

export type TaskRunStatus =
  | 'collecting'
  | 'analyzing'
  | 'needs_input'
  | 'awaiting_confirmation'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'interrupted'
  | 'cancelled'

export type ToolCallStatus = 'pending' | 'succeeded' | 'failed'
export type ToolSideEffect = 'read_only' | 'execution'
export type AgentMessageRole = 'user' | 'assistant' | 'system' | 'tool'
export type AgentToolName =
  | 'classify_business_files'
  | 'inspect_excel_structure'
  | 'inspect_pdf_document_type'
  | 'preview_jessca_requirements'
  | 'execute_jessca_invoice_check'

export const agentEventTypes = [
  'thread_created',
  'attachment_added',
  'attachment_classified',
  'message_appended',
  'run_created',
  'analysis_started',
  'analysis_resumed',
  'needs_input',
  'plan_saved',
  'confirmation_challenge_issued',
  'plan_confirmed',
  'run_started',
  'run_succeeded',
  'run_failed',
  'run_cancelled',
  'run_interrupted',
  'tool_call_appended',
  'tool_call_finished',
  'artifact_added',
] as const

export type AgentEventType = typeof agentEventTypes[number]
export type JsonPrimitive = string | number | boolean | null
export type JsonValue = JsonPrimitive | JsonObject | readonly JsonValue[]
export interface JsonObject {
  readonly [key: string]: JsonValue
}

export interface AgentAttachment {
  readonly attachmentId: string
  readonly name: string
  readonly sizeBytes: number
  readonly sha256: string
  readonly documentType: DocumentType
  readonly confidence: number | null
  readonly evidence: readonly string[]
  readonly warnings: readonly string[]
  readonly createdAt: string
}

export interface AgentPlan {
  readonly planVersion: number
  readonly toolName: AgentToolName
  readonly attachmentIds: readonly string[]
  readonly normalizedArguments: JsonObject
  readonly steps: readonly string[]
  readonly expectedArtifacts: readonly string[]
  readonly warnings: readonly string[]
}

export interface AgentToolCall {
  readonly toolCallId: string
  readonly toolName: AgentToolName
  readonly sideEffect: ToolSideEffect
  readonly normalizedArguments: JsonObject
  readonly status: ToolCallStatus
  readonly observation: JsonObject | null
  readonly createdAt: string
  readonly finishedAt: string | null
}

export interface AgentArtifact {
  readonly artifactId: string
  readonly name: string
  readonly sizeBytes: number
  readonly sha256: string
  readonly createdAt: string
}

export interface AgentTaskRun {
  readonly runId: string
  readonly threadId: string
  readonly messageId: string
  readonly goal: string
  readonly attachmentIds: readonly string[]
  readonly status: TaskRunStatus
  readonly planVersion: number
  readonly plan: AgentPlan | null
  readonly toolCalls: readonly AgentToolCall[]
  readonly artifacts: readonly AgentArtifact[]
  readonly createdAt: string
  readonly updatedAt: string
}

export interface AgentMessage {
  readonly messageId: string
  readonly threadId: string
  readonly role: AgentMessageRole
  readonly content: string
  readonly attachmentIds: readonly string[]
  readonly createdAt: string
}

export interface AgentEvent {
  readonly eventId: number
  readonly threadId: string
  readonly runId: string | null
  readonly eventType: AgentEventType
  readonly payload: JsonObject
  readonly createdAt: string
}

export interface AgentThread {
  readonly threadId: string
  readonly title: string
  readonly messages: readonly AgentMessage[]
  readonly attachments: readonly AgentAttachment[]
  readonly runs: readonly AgentTaskRun[]
  readonly createdAt: string
  readonly updatedAt: string
}

export interface AgentThreadSummary {
  readonly threadId: string
  readonly title: string
  readonly updatedAt: string
  readonly latestRunStatus: TaskRunStatus | null
}

export interface AcceptedAgentRun {
  readonly messageId: string
  readonly runId: string
  readonly status: TaskRunStatus
}

export interface ConfirmationCredential {
  readonly runId: string
  readonly planVersion: number
  readonly confirmationToken: string
}

export interface TosAgentPageState {
  readonly thread: AgentThread | null
  readonly currentRun: AgentTaskRun | null
  readonly timeline: readonly AgentEvent[]
  readonly lastEventId: number
}

const eventTypeSet: ReadonlySet<string> = new Set(agentEventTypes)
const taskRunStatusSet: ReadonlySet<string> = new Set([
  'collecting',
  'analyzing',
  'needs_input',
  'awaiting_confirmation',
  'running',
  'succeeded',
  'failed',
  'interrupted',
  'cancelled',
])
const threadSummaryKeys: ReadonlySet<string> = new Set([
  'threadId',
  'title',
  'updatedAt',
  'latestRunStatus',
])
const threadIdPattern = /^[a-f0-9]{32}$/
const confirmationCredentials = new WeakMap<AgentTaskRun, ConfirmationCredential>()
const invalidEventMessage = 'Agent 事件数据无效。'
const invalidThreadSummariesMessage = '历史对话数据无效。'
const invalidConfirmationMessage = '当前状态或确认信息已失效。'

export function createInitialTosAgentPageState(): TosAgentPageState {
  return {
    thread: null,
    currentRun: null,
    timeline: [],
    lastEventId: 0,
  }
}

export function applyAgentEvent(
  state: TosAgentPageState,
  event: AgentEvent,
): TosAgentPageState {
  if (event.eventId <= state.lastEventId) return state
  return {
    ...state,
    timeline: [...state.timeline, event],
    lastEventId: event.eventId,
  }
}

export function applyAgentThreadSnapshot(
  state: TosAgentPageState,
  thread: AgentThread,
): TosAgentPageState {
  const currentRun = thread.runs.at(-1) ?? null
  if (state.currentRun && state.currentRun !== currentRun) {
    confirmationCredentials.delete(state.currentRun)
  }
  if (currentRun && currentRun.status !== 'awaiting_confirmation') {
    confirmationCredentials.delete(currentRun)
  }
  return {
    ...state,
    thread,
    currentRun,
  }
}

export function parseAgentEvent(input: unknown): AgentEvent {
  try {
    return parseAgentEventValue(input)
  } catch {
    throw new Error(invalidEventMessage)
  }
}

export function parseAgentThreadSummaries(input: unknown): readonly AgentThreadSummary[] {
  try {
    if (!Array.isArray(input) || input.length > 50) {
      throw new Error(invalidThreadSummariesMessage)
    }
    return Object.freeze(input.map(parseAgentThreadSummary))
  } catch {
    throw new Error(invalidThreadSummariesMessage)
  }
}

function parseAgentThreadSummary(input: unknown): AgentThreadSummary {
  if (!isPlainObject(input)) throw new Error(invalidThreadSummariesMessage)
  const keys = Object.keys(input)
  if (
    keys.length !== threadSummaryKeys.size
    || keys.some((key) => !threadSummaryKeys.has(key))
  ) {
    throw new Error(invalidThreadSummariesMessage)
  }
  const { threadId, title, updatedAt, latestRunStatus } = input
  if (
    typeof threadId !== 'string'
    || !threadIdPattern.test(threadId)
    || !isNonEmptyString(title)
    || title.length > 500
    || !isNonEmptyString(updatedAt)
    || updatedAt.length > 64
    || !(
      latestRunStatus === null
      || (typeof latestRunStatus === 'string' && taskRunStatusSet.has(latestRunStatus))
    )
  ) {
    throw new Error(invalidThreadSummariesMessage)
  }
  return Object.freeze({
    threadId,
    title,
    updatedAt,
    latestRunStatus: latestRunStatus as TaskRunStatus | null,
  })
}

function parseAgentEventValue(input: unknown): AgentEvent {
  let value = input
  if (typeof input === 'string') {
    value = JSON.parse(input) as unknown
  }

  if (!isPlainObject(value)) throw new Error(invalidEventMessage)
  const eventId = value.eventId
  const threadId = value.threadId
  const runId = value.runId
  const eventType = value.eventType
  const payload = snapshotJsonObject(value.payload)
  const createdAt = value.createdAt
  if (
    !Number.isSafeInteger(eventId)
    || typeof eventId !== 'number'
    || eventId <= 0
    || !isNonEmptyString(threadId)
    || !(runId === null || isNonEmptyString(runId))
    || typeof eventType !== 'string'
    || !eventTypeSet.has(eventType)
    || !isNonEmptyString(createdAt)
  ) {
    throw new Error(invalidEventMessage)
  }

  return Object.freeze({
    eventId,
    threadId,
    runId,
    eventType: eventType as AgentEventType,
    payload,
    createdAt,
  })
}

export function parseConfirmationCredential(input: unknown): ConfirmationCredential {
  if (!isPlainObject(input)) throw new Error(invalidConfirmationMessage)
  const runId = input.runId
  const planVersion = input.planVersion
  const confirmationToken = input.confirmationToken
  if (
    !isNonEmptyString(runId)
    || typeof planVersion !== 'number'
    || !Number.isSafeInteger(planVersion)
    || planVersion <= 0
    || !isNonEmptyString(confirmationToken)
    || confirmationToken.length > 500
  ) {
    throw new Error(invalidConfirmationMessage)
  }
  return Object.freeze({ runId, planVersion, confirmationToken })
}

export function rememberConfirmation(
  run: AgentTaskRun,
  credential: ConfirmationCredential,
): AgentTaskRun {
  confirmationCredentials.delete(run)
  const safeCredential = parseConfirmationCredential(credential)
  if (
    run.status !== 'awaiting_confirmation'
    || run.runId !== safeCredential.runId
    || run.planVersion !== safeCredential.planVersion
  ) {
    throw new Error(invalidConfirmationMessage)
  }
  confirmationCredentials.set(run, safeCredential)
  return run
}

export function consumeConfirmation(
  run: AgentTaskRun,
  expected?: ConfirmationCredential,
): ConfirmationCredential | null {
  const credential = confirmationCredentials.get(run)
  confirmationCredentials.delete(run)
  if (
    !credential
    || run.status !== 'awaiting_confirmation'
    || run.runId !== credential.runId
    || run.planVersion !== credential.planVersion
  ) {
    return null
  }
  if (expected && !sameCredential(credential, expected)) return null
  return credential
}

export function clearConfirmation(run: AgentTaskRun): void {
  confirmationCredentials.delete(run)
}

function sameCredential(
  stored: ConfirmationCredential,
  expected: ConfirmationCredential,
): boolean {
  return stored.runId === expected.runId
    && stored.planVersion === expected.planVersion
    && stored.confirmationToken === expected.confirmationToken
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function snapshotJsonObject(value: unknown): JsonObject {
  if (!isPlainObject(value)) throw new Error(invalidEventMessage)
  return snapshotJsonValue(value, new Set<object>()) as JsonObject
}

function snapshotJsonValue(value: unknown, ancestors: Set<object>): JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(invalidEventMessage)
    return value
  }
  if (Array.isArray(value)) {
    if (ancestors.has(value)) throw new Error(invalidEventMessage)
    ancestors.add(value)
    const snapshot = value.map((item) => snapshotJsonValue(item, ancestors))
    ancestors.delete(value)
    return Object.freeze(snapshot)
  }
  if (!isPlainObject(value) || ancestors.has(value)) throw new Error(invalidEventMessage)
  ancestors.add(value)
  const snapshot = Object.create(null) as Record<string, JsonValue>
  for (const [key, item] of Object.entries(value)) {
    if (isConfirmationTokenKey(key)) throw new Error(invalidEventMessage)
    Object.defineProperty(snapshot, key, {
      value: snapshotJsonValue(item, ancestors),
      enumerable: true,
      writable: false,
      configurable: false,
    })
  }
  ancestors.delete(value)
  return Object.freeze(snapshot)
}

function isConfirmationTokenKey(key: string): boolean {
  return key.replace(/[_-]/g, '').toLowerCase() === 'confirmationtoken'
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && Boolean(value.trim())
}
