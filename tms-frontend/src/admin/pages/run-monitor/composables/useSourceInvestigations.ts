import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import { ElMessage } from 'element-plus'
import { useI18n } from 'vue-i18n'

import {
  cancelSourceInvestigation,
  fetchSourceInvestigationDetail,
  fetchSourceInvestigations,
  projectRunSourceInvestigation,
  retrySourceInvestigation,
} from '../sourceInvestigationApi'
import type {
  SourceInvestigationDetail,
  SourceInvestigationJob,
  SourceInvestigationQuery,
} from '../sourceInvestigationTypes'

export interface SourceInvestigationSubjectFilter {
  kind: 'run' | 'incident'
  sourceSystem: string
  environment: string
  module?: string
  runId?: string
  canonicalRunKey?: string
  incidentId?: string
  fingerprint?: string
}

export function useSourceInvestigations(
  open: Ref<boolean>,
  subject: Ref<SourceInvestigationSubjectFilter | null>,
) {
  const { t } = useI18n()
  const loading = ref(false)
  const actionLoading = ref(false)
  const error = ref('')
  const jobs = ref<SourceInvestigationJob[]>([])
  const selectedJobId = ref('')
  const detail = ref<SourceInvestigationDetail | null>(null)
  let timer: ReturnType<typeof setTimeout> | null = null
  let loadSequence = 0

  const selectedJob = computed(() => detail.value?.job
    || jobs.value.find((job) => job.jobId === selectedJobId.value)
    || jobs.value[0]
    || null)
  const canCancel = computed(() => ['queued', 'leased'].includes(selectedJob.value?.status || ''))
  const canRetry = computed(() => ['failed', 'cancelled'].includes(selectedJob.value?.status || ''))
  // A completed historical job must not hide the trusted backfill action: a
  // newer cloud analysis may have been committed after that job was created.
  // Active/failed/cancelled jobs keep their dedicated cancel/retry actions.
  const canProject = computed(() => subject.value?.kind === 'run'
    && (!selectedJob.value || selectedJob.value.status === 'completed'))

  async function load(): Promise<void> {
    if (!open.value || !subject.value) return
    const requestId = ++loadSequence
    loading.value = true
    error.value = ''
    try {
      const response = await fetchSourceInvestigations(query(subject.value))
      if (requestId !== loadSequence) return
      jobs.value = response.items
      if (!response.items.some((job) => job.jobId === selectedJobId.value)) {
        selectedJobId.value = response.items[0]?.jobId || ''
      }
      await loadDetail(requestId)
    } catch {
      if (requestId === loadSequence) error.value = t('runMonitor.sourceInvestigationUnavailable')
    } finally {
      if (requestId === loadSequence) loading.value = false
      schedule()
    }
  }

  async function loadDetail(parentSequence = loadSequence): Promise<void> {
    const jobId = selectedJobId.value
    if (!jobId) {
      detail.value = null
      return
    }
    try {
      const response = await fetchSourceInvestigationDetail(jobId)
      if (parentSequence === loadSequence && jobId === selectedJobId.value) detail.value = response
    } catch {
      if (parentSequence === loadSequence) error.value = t('runMonitor.sourceInvestigationDetailFailed')
    }
  }

  async function select(jobId: string): Promise<void> {
    selectedJobId.value = jobId
    detail.value = null
    loading.value = true
    try { await loadDetail() } finally { loading.value = false }
  }

  async function cancel(): Promise<void> {
    if (!selectedJobId.value || !canCancel.value) return
    actionLoading.value = true
    try {
      await cancelSourceInvestigation(selectedJobId.value)
      ElMessage.success(t('runMonitor.sourceInvestigationCancelled'))
      await load()
    } catch {
      ElMessage.error(t('runMonitor.sourceInvestigationActionFailed'))
    } finally { actionLoading.value = false }
  }

  async function retry(): Promise<void> {
    if (!selectedJobId.value || !canRetry.value) return
    actionLoading.value = true
    try {
      await retrySourceInvestigation(selectedJobId.value)
      ElMessage.success(t('runMonitor.sourceInvestigationRetried'))
      await load()
    } catch {
      ElMessage.error(t('runMonitor.sourceInvestigationActionFailed'))
    } finally { actionLoading.value = false }
  }

  async function project(): Promise<void> {
    const current = subject.value
    if (!current || !canProject.value) return
    actionLoading.value = true
    try {
      if (current.kind === 'run' && current.canonicalRunKey) {
        await projectRunSourceInvestigation(current.canonicalRunKey)
      } else {
        return
      }
      ElMessage.success(t('runMonitor.sourceInvestigationProjected'))
      await load()
    } catch {
      ElMessage.error(t('runMonitor.sourceInvestigationProjectionFailed'))
    } finally { actionLoading.value = false }
  }

  function schedule(): void {
    clearTimer()
    if (open.value && selectedJob.value && ['queued', 'leased'].includes(selectedJob.value.status)) {
      timer = setTimeout(() => { void load() }, 5_000)
    }
  }

  function clearTimer(): void {
    if (timer) clearTimeout(timer)
    timer = null
  }

  watch([open, subject], () => {
    clearTimer()
    jobs.value = []
    selectedJobId.value = ''
    detail.value = null
    error.value = ''
    if (open.value && subject.value) void load()
  }, { immediate: true })

  onBeforeUnmount(clearTimer)

  return {
    loading, actionLoading, error, jobs, selectedJobId, selectedJob, detail,
    canCancel, canRetry, canProject, load, select, cancel, retry, project,
  }
}

function query(subject: SourceInvestigationSubjectFilter): SourceInvestigationQuery {
  return {
    page: 1,
    pageSize: 50,
    sourceSystem: subject.sourceSystem,
    environment: subject.environment,
    module: subject.module,
    subjectKind: subject.kind,
    runId: subject.kind === 'run' ? subject.runId : undefined,
    canonicalRunKey: subject.kind === 'run' ? subject.canonicalRunKey : undefined,
    incidentId: subject.kind === 'incident' ? subject.incidentId : undefined,
    fingerprint: subject.kind === 'incident' ? subject.fingerprint : undefined,
  }
}
