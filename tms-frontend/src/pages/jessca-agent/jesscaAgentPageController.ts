import type { AgentInputRole, JesscaAgentRun } from './jesscaAgentApi'

export interface JesscaAgentFreshFiles {
  invoices: readonly File[]
  referenceFiles: readonly File[]
  tcInvoiceFiles: readonly File[]
}

export interface JesscaAgentRequestTicket {
  epoch: number
  runId: string
}

export interface JesscaAgentUploadLimitResult {
  files: File[]
  errorMessage: string
}

const maxBatchFileCount = 20

export class JesscaAgentRequestCoordinator {
  private epoch = 0
  private disposed = false
  private pollingInFlight = false

  begin(runId: string): JesscaAgentRequestTicket {
    this.epoch += 1
    this.pollingInFlight = false
    return { epoch: this.epoch, runId }
  }

  beginPolling(runId: string): JesscaAgentRequestTicket | null {
    if (this.disposed || this.pollingInFlight) return null
    this.pollingInFlight = true
    return { epoch: this.epoch, runId }
  }

  finishPolling(ticket: JesscaAgentRequestTicket): void {
    if (ticket.epoch === this.epoch) {
      this.pollingInFlight = false
    }
  }

  invalidate(): void {
    this.epoch += 1
    this.pollingInFlight = false
  }

  dispose(): void {
    this.disposed = true
    this.invalidate()
  }

  isCurrent(ticket: JesscaAgentRequestTicket): boolean {
    return !this.disposed && ticket.epoch === this.epoch
  }
}

export function buildJesscaAgentConfirmationFileNames(
  run: JesscaAgentRun,
  freshFiles: JesscaAgentFreshFiles,
): string[] {
  const freshNames = [
    ...freshFiles.invoices,
    ...freshFiles.referenceFiles,
    ...freshFiles.tcInvoiceFiles,
  ].map((file) => file.name)

  if (freshNames.length > 0) return freshNames

  const orderedRoles: readonly AgentInputRole[] = ['invoice', 'reference', 'tc_invoice']
  return orderedRoles.flatMap((role) => run.inputs
    .filter((input) => input.role === role)
    .map((input) => input.originalName))
}

export function limitJesscaAgentUploadFiles(
  fieldId: string,
  files: readonly File[],
): JesscaAgentUploadLimitResult {
  if (fieldId === 'invoice' && files.length > maxBatchFileCount) {
    return { files: [], errorMessage: '发票文件最多选择 20 个，请减少后重试。' }
  }
  if (fieldId === 'tc-invoice' && files.length > maxBatchFileCount) {
    return { files: [], errorMessage: 'TC INV PDF 最多选择 20 个，请减少后重试。' }
  }
  return { files: [...files], errorMessage: '' }
}
