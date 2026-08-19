import {
  buildBackendDownloadUrl,
  postFormData,
  requestBackendJson,
} from '../../shared/api/backendClient'
import type {
  AcceptedAgentRun,
  AgentTaskRun,
  AgentThread,
  AgentThreadSummary,
  ConfirmationCredential,
} from './tosAgentModel'
import {
  consumeConfirmation,
  parseConfirmationCredential,
  parseAgentThreadSummaries,
} from './tosAgentModel'
import { tosAgentBackendTarget } from './tosAgentBackend'

const agentApiPath = '/api/agent'
const safeAgentRequestFallback = 'TOS Agent 请求失败，请稍后重试。'
const invalidConfirmationMessage = '当前状态或确认信息已失效。'
const publicAgentErrors: ReadonlySet<string> = new Set([
  '请求参数无效。',
  '请求的 Agent 记录或结果不存在。',
  invalidConfirmationMessage,
  '上传文件过大。',
  'TOS Agent 当前不可用，请稍后重试。',
  'TOS Agent 服务暂时不可用，请稍后重试。',
  '事件游标无效。',
])
const agentRequestOptions = {
  backendTarget: tosAgentBackendTarget,
  requireRuntimeVersion: true,
}

export function createAgentThread(title?: string): Promise<AgentThread> {
  return requestBackendJson<AgentThread>({
    method: 'POST',
    path: `${agentApiPath}/threads`,
    body: title === undefined ? {} : { title },
    ...agentRequestOptions,
  })
}

export function getAgentThread(threadId: string): Promise<AgentThread> {
  return requestBackendJson<AgentThread>({
    path: `${agentApiPath}/threads/${encodeURIComponent(threadId)}`,
    ...agentRequestOptions,
  })
}

export async function listAgentThreads(
  limit = 50,
): Promise<readonly AgentThreadSummary[]> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    throw new Error('历史对话请求无效。')
  }
  const payload = await requestBackendJson<unknown>({
    path: `${agentApiPath}/threads?limit=${encodeURIComponent(String(limit))}`,
    ...agentRequestOptions,
  })
  return parseAgentThreadSummaries(payload)
}

export function submitAgentMessage(
  threadId: string,
  content: string,
  files: readonly File[],
  onProgress?: (percentage: number) => void,
): Promise<AcceptedAgentRun> {
  const formData = new FormData()
  formData.append('content', content)
  files.forEach((file) => formData.append('files', file))
  return postFormData<AcceptedAgentRun>({
    path: `${agentApiPath}/threads/${encodeURIComponent(threadId)}/messages`,
    formData,
    onProgress,
    ...agentRequestOptions,
  })
}

export async function requestAgentConfirmationChallenge(
  runId: string,
): Promise<ConfirmationCredential> {
  const response = await requestBackendJson<unknown>({
    method: 'POST',
    path: `${agentApiPath}/runs/${encodeURIComponent(runId)}/confirmation-challenge`,
    ...agentRequestOptions,
  })
  return parseConfirmationCredential(response)
}

export async function confirmAgentRun(
  run: AgentTaskRun,
  credential?: ConfirmationCredential,
): Promise<AcceptedAgentRun> {
  const confirmedCredential = consumeConfirmation(run, credential)
  if (!confirmedCredential) throw new Error(invalidConfirmationMessage)
  return requestBackendJson<AcceptedAgentRun>({
    method: 'POST',
    path: `${agentApiPath}/runs/${encodeURIComponent(run.runId)}/confirm`,
    body: {
      planVersion: confirmedCredential.planVersion,
      confirmationToken: confirmedCredential.confirmationToken,
    },
    ...agentRequestOptions,
  })
}

export function cancelAgentRun(runId: string): Promise<AgentTaskRun> {
  return requestBackendJson<AgentTaskRun>({
    method: 'POST',
    path: `${agentApiPath}/runs/${encodeURIComponent(runId)}/cancel`,
    ...agentRequestOptions,
  })
}

export function buildAgentArtifactUrl(artifactId: string): Promise<string> {
  return buildBackendDownloadUrl(
    `${agentApiPath}/artifacts/${encodeURIComponent(artifactId)}/download`,
    tosAgentBackendTarget,
  )
}

export function normalizeTosAgentError(error: unknown): string {
  if (!(error instanceof Error)) return safeAgentRequestFallback
  let rawMessage: unknown
  try {
    rawMessage = error.message
  } catch {
    return safeAgentRequestFallback
  }
  if (typeof rawMessage !== 'string') return safeAgentRequestFallback
  const message = rawMessage.replace(/\p{Cc}/gu, ' ').trim()
  return publicAgentErrors.has(message) ? message : safeAgentRequestFallback
}
