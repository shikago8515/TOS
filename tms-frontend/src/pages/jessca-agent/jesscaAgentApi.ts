import {
  buildBackendDownloadUrl,
  postFormData,
  requestBackendJson,
} from '../../shared/api/backendClient'

export type AgentInputRole = 'invoice' | 'reference' | 'tc_invoice'

export type AgentRunStatus =
  | 'draft'
  | 'planning'
  | 'awaiting_confirmation'
  | 'blocked'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled'

export interface JesscaAgentInput {
  inputId: string
  role: AgentInputRole
  originalName: string
  sizeBytes: number
  sha256: string
}

export interface JesscaAgentInspectionFile {
  inputId: string
  role: AgentInputRole
  originalName: string
  extension: string
  sizeBytes: number
  sha256: string
  sheetNames: string[]
  candidateHeaders: string[]
  pageCount: number | null
  warnings: string[]
}

export interface JesscaAgentInspection {
  inputSetId: string
  files: JesscaAgentInspectionFile[]
  missingInputs: AgentInputRole[]
  warnings: string[]
}

export interface JesscaAgentPlan {
  action: 'jessca_invoice_check'
  status: 'ready' | 'blocked'
  requiredInputs: AgentInputRole[]
  missingInputs: AgentInputRole[]
  summary: string
  warnings: string[]
}

export interface JesscaAgentResult {
  success: boolean
  message: string
  logs: string[]
  invoiceCount: number
  totalItems: number
  matches: Record<string, number>
  outputFile: string
  requestId: string
  historyId: string
  resultDownloadPath: string
  resultDownloadBackendTarget: 'local'
  historyWarnings: string[]
}

export interface JesscaAgentRun {
  runId: string
  status: AgentRunStatus
  goal: string
  planVersion: number
  inputs: JesscaAgentInput[]
  inspection: JesscaAgentInspection | null
  plan: JesscaAgentPlan | null
  modelName: string | null
  modelDurationMs: number | null
  repairCount: number
  result: JesscaAgentResult | null
  publicError: string | null
  createdAt: string
  updatedAt: string
}

export interface JesscaAgentHealth {
  reachable: boolean
  version: string
  modelName: string
  message: string
}

export interface JesscaAgentPlanResponse {
  run: JesscaAgentRun
  planVersion: number
  confirmationToken?: string
}

export interface JesscaAgentCreateRunRequest {
  goal: string
  invoices: readonly File[]
  referenceFile?: File
  tcInvoiceFiles?: readonly File[]
}

const agentApiPath = '/api/agent/jessca'
const localAgentRequestOptions = {
  backendTarget: 'local' as const,
  requireRuntimeVersion: true,
}

export function getJesscaAgentHealth(): Promise<JesscaAgentHealth> {
  return requestBackendJson<JesscaAgentHealth>({
    path: `${agentApiPath}/health`,
    ...localAgentRequestOptions,
  })
}

export function createJesscaAgentRun(
  request: JesscaAgentCreateRunRequest,
  onProgress?: (percentage: number) => void,
): Promise<JesscaAgentRun> {
  const formData = new FormData()
  formData.append('goal', request.goal)
  request.invoices.forEach((file) => formData.append('invoices', file))
  if (request.referenceFile) {
    formData.append('reference_file', request.referenceFile)
  }
  request.tcInvoiceFiles?.forEach((file) => formData.append('tc_invoice_files', file))

  return postFormData<JesscaAgentRun>({
    path: `${agentApiPath}/runs`,
    formData,
    onProgress,
    ...localAgentRequestOptions,
  })
}

export function planJesscaAgentRun(runId: string): Promise<JesscaAgentPlanResponse> {
  return requestBackendJson<JesscaAgentPlanResponse>({
    method: 'POST',
    path: `${agentApiPath}/runs/${encodeURIComponent(runId)}/plan`,
    timeoutMs: 30_000,
    ...localAgentRequestOptions,
  })
}

export function getJesscaAgentRun(runId: string): Promise<JesscaAgentRun> {
  return requestBackendJson<JesscaAgentRun>({
    path: `${agentApiPath}/runs/${encodeURIComponent(runId)}`,
    ...localAgentRequestOptions,
  })
}

export function confirmJesscaAgentRun(
  runId: string,
  planVersion: number,
  confirmationToken: string,
): Promise<JesscaAgentRun> {
  return requestBackendJson<JesscaAgentRun>({
    method: 'POST',
    path: `${agentApiPath}/runs/${encodeURIComponent(runId)}/confirm`,
    body: { planVersion, confirmationToken },
    ...localAgentRequestOptions,
  })
}

export function cancelJesscaAgentRun(runId: string): Promise<JesscaAgentRun> {
  return requestBackendJson<JesscaAgentRun>({
    method: 'POST',
    path: `${agentApiPath}/runs/${encodeURIComponent(runId)}/cancel`,
    ...localAgentRequestOptions,
  })
}

export function buildJesscaAgentResultDownloadUrl(runId: string): Promise<string> {
  return buildBackendDownloadUrl(
    `${agentApiPath}/runs/${encodeURIComponent(runId)}/download`,
    'local',
  )
}
