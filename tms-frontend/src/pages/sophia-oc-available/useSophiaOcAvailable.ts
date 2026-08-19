import {
  computed,
  onActivated,
  onBeforeUnmount,
  onDeactivated,
  onMounted,
  ref,
  type ComputedRef,
  type Ref,
} from 'vue'

import {
  exportOcMatrix,
  getOcFilters,
  getOcMatrix,
  getOcRevision,
  importReleaseOrders,
  saveStatusOverridesBatch,
} from '../../features/oc/ocApi'
import {
  defaultSeasonsForYear,
  formatFactories,
  parseQuantity,
} from '../../features/oc/ocFormatters'
import { OC_REVISION_POLL_INTERVAL_MS } from '../../features/oc/ocRevision'
import type {
  BatchSaveResponse,
  ImportResult,
  OcDetailRow,
  OcFiltersResponse,
  OcMatrixResponse,
  OcPackOption,
  OcQuery,
  OcRevisionResponse,
  OcSortBy,
  OcSortOrder,
  OcSummaryRow,
  OcWarning,
  StatusOverrideBatchCell,
  StatusOverrideBatchRequest,
} from '../../features/oc/ocTypes'
import { readErrorMessage } from '../../shared/api/backendClient'

type OcStatus = 'Y' | 'N' | null
type StatusScope = 'filtered' | 'selected' | 'cell'
type MatrixView = 'detail' | 'summary'

interface QueryRefreshResult {
  success: boolean
  token: number
}

interface SophiaOcAvailableApi {
  getFilters(year: number, seasons: string[]): Promise<OcFiltersResponse>
  getMatrix(query: OcQuery): Promise<OcMatrixResponse>
  getRevision(): Promise<OcRevisionResponse>
  saveStatusOverridesBatch(payload: StatusOverrideBatchRequest): Promise<BatchSaveResponse>
  exportMatrix(query: OcQuery, view: MatrixView): Promise<void>
  importRelease(file: File): Promise<ImportResult>
}

interface PollScheduler {
  setInterval(handler: () => void, timeout: number): number
  clearInterval(timer: number): void
}

export interface StatusChangeConfirmation {
  cellCount: number
  pack: string
  status: OcStatus
  scope: StatusScope
}

export interface UseSophiaOcAvailableOptions {
  api?: Partial<SophiaOcAvailableApi>
  confirmStatusChange?: (confirmation: StatusChangeConfirmation) => Promise<boolean>
  notifySuccess?: (message: string) => void
  notifyError?: (message: string) => void
  scheduler?: PollScheduler
  isDocumentVisible?: () => boolean
  currentYear?: number
  registerLifecycle?: boolean
}

export interface SophiaOcAvailableModel {
  year: Ref<number>
  selectedSeasons: Ref<string[]>
  selectedPacks: Ref<string[]>
  selectedFactoryCodes: Ref<string[]>
  selectedMonths: Ref<string[]>
  selectedRows: Ref<OcDetailRow[]>
  matrix: Ref<OcMatrixResponse>
  loadMatrix(): Promise<boolean>
  applyStatus(pack: string, status: OcStatus, scope: 'filtered' | 'selected'): Promise<void>
  changeSort(sortBy: OcSortBy, sortOrder: OcSortOrder): Promise<void>
}

export interface SophiaOcAvailablePageModel extends SophiaOcAvailableModel {
  filterOptions: Ref<OcFiltersResponse>
  appliedFactoryCodes: Ref<string[]>
  yearOptions: ComputedRef<number[]>
  packOptions: ComputedRef<OcPackOption[]>
  displayPacks: ComputedRef<string[]>
  selectedBulkPack: Ref<string>
  sortBy: Ref<OcSortBy>
  sortOrder: Ref<OcSortOrder>
  activeView: Ref<MatrixView>
  loading: Ref<boolean>
  filtersLoading: Ref<boolean>
  matrixReadyForCurrentQuery: Ref<boolean>
  revisionHealthy: Ref<boolean>
  canMutateStatus: ComputedRef<boolean>
  statusSaving: Ref<boolean>
  importing: Ref<boolean>
  exportingDetail: Ref<boolean>
  exportingSummary: Ref<boolean>
  errorMessage: ComputedRef<string>
  initialize(): Promise<void>
  loadFilters(): Promise<boolean>
  refreshFiltersAndMatrix(): Promise<boolean>
  handleYearChange(): Promise<void>
  handleSeasonChange(): Promise<void>
  resetFilters(): Promise<void>
  applyCellStatus(row: OcDetailRow, pack: string, status: OcStatus): Promise<void>
  exportView(view: MatrixView): Promise<void>
  importRelease(file: File): Promise<void>
  checkRevision(): Promise<void>
  activatePage(): Promise<void>
  deactivatePage(): void
  handleVisibilityChange(): Promise<void>
  dispose(): void
  formatSummaryFactories(row: OcSummaryRow): string
  availableClass(value: OcDetailRow['oc_available']): string
  warningLabel(warning: OcWarning): string
  rowKey(row: OcDetailRow): string
}

const EMPTY_MATRIX: OcMatrixResponse = {
  year: 2026,
  packs: [],
  details: [],
  summary: [],
  warnings: [],
}

const DEFAULT_API: SophiaOcAvailableApi = {
  getFilters: getOcFilters,
  getMatrix: getOcMatrix,
  getRevision: getOcRevision,
  saveStatusOverridesBatch,
  exportMatrix: exportOcMatrix,
  importRelease: importReleaseOrders,
}

function browserScheduler(): PollScheduler {
  return {
    setInterval: (handler, timeout) => window.setInterval(handler, timeout),
    clearInterval: (timer) => window.clearInterval(timer),
  }
}

function emptyFilters(year: number): OcFiltersResponse {
  return {
    year,
    factories: [],
    seasons: defaultSeasonsForYear(year),
    packs: [],
    months: [],
  }
}

function copyQuery(query: OcQuery): OcQuery {
  return {
    ...query,
    factoryCodes: [...query.factoryCodes],
    seasons: [...query.seasons],
    packs: [...query.packs],
    months: [...query.months],
  }
}

function statusLabel(status: OcStatus): string {
  return status ?? '默认状态'
}

export function useSophiaOcAvailable(
  options: UseSophiaOcAvailableOptions = {},
): SophiaOcAvailablePageModel {
  const api: SophiaOcAvailableApi = { ...DEFAULT_API, ...options.api }
  const scheduler = options.scheduler ?? browserScheduler()
  const isDocumentVisible = options.isDocumentVisible
    ?? (() => typeof document === 'undefined' || document.visibilityState === 'visible')
  const confirmStatusChange = options.confirmStatusChange ?? (async () => false)
  const notifySuccess = options.notifySuccess ?? (() => undefined)
  const notifyError = options.notifyError ?? (() => undefined)
  const currentYear = options.currentYear ?? new Date().getFullYear()

  const year = ref(currentYear)
  const selectedSeasons = ref<string[]>(defaultSeasonsForYear(currentYear))
  const selectedPacks = ref<string[]>([])
  const selectedFactoryCodes = ref<string[]>([])
  const appliedFactoryCodes = ref<string[]>([])
  const selectedMonths = ref<string[]>([])
  const selectedRows = ref<OcDetailRow[]>([])
  const selectedBulkPack = ref('')
  const sortBy = ref<OcSortBy>('factory_code')
  const sortOrder = ref<OcSortOrder>('asc')
  const filterOptions = ref<OcFiltersResponse>(emptyFilters(currentYear))
  const matrix = ref<OcMatrixResponse>({ ...EMPTY_MATRIX, year: currentYear })
  const activeView = ref<MatrixView>('detail')
  const loading = ref(false)
  const filtersLoading = ref(false)
  const matrixReadyForCurrentQuery = ref(false)
  const revisionHealthy = ref(false)
  const statusSaving = ref(false)
  const importing = ref(false)
  const exportingDetail = ref(false)
  const exportingSummary = ref(false)
  const queryErrorMessage = ref('')
  const revisionErrorMessage = ref('')
  const errorMessage = computed(
    () => queryErrorMessage.value || revisionErrorMessage.value,
  )

  let queryRefreshToken = 0
  let filterRequestEpoch = 0
  let matrixRequestEpoch = 0
  let revisionRequestEpoch = 0
  // observed 记录权威响应高水位；synced 只记录当前 matrix 已完成的刷新目标。
  const observedRevision = ref<number | null>(null)
  const syncedRevision = ref<number | null>(null)
  let revisionRequest: Promise<void> | null = null
  let pollTimer: number | null = null
  let pageActive = false
  let initialized = false
  let initializationRequest: Promise<void> | null = null
  let disposed = false

  const packOptions = computed(() => {
    const selected = new Set(selectedSeasons.value.map((season) => season.toLocaleUpperCase()))
    return filterOptions.value.packs.filter((option) => selected.has(option.season.toLocaleUpperCase()))
  })

  const displayPacks = computed(() => {
    const matrixPacks = new Set(matrix.value.packs.map((pack) => pack.toLocaleUpperCase()))
    return packOptions.value
      .map((option) => option.pack)
      .filter((pack) => matrixPacks.has(pack.toLocaleUpperCase()))
  })

  const yearOptions = computed(() => {
    const values = new Set<number>(
      Array.from({ length: 8 }, (_, index) => currentYear - 2 + index),
    )
    values.add(year.value)
    return [...values].sort((left, right) => left - right)
  })

  function revisionsAreSynchronized(): boolean {
    const observed = observedRevision.value
    const synced = syncedRevision.value
    return observed !== null && synced !== null && synced >= observed
  }

  const canMutateStatus = computed(
    () => matrixReadyForCurrentQuery.value
      && revisionsAreSynchronized()
      && revisionHealthy.value
      && !loading.value
      && !filtersLoading.value
      && !statusSaving.value
      && !disposed,
  )

  function currentQuery(): OcQuery {
    return {
      year: year.value,
      factoryCodes: [...selectedFactoryCodes.value],
      seasons: [...selectedSeasons.value],
      packs: [...selectedPacks.value],
      months: [...selectedMonths.value],
      sortBy: sortBy.value,
      sortOrder: sortOrder.value,
    }
  }

  function reconcilePackSelections(nextOptions: OcPackOption[]): void {
    const available = new Set(nextOptions.map((option) => option.pack.toLocaleUpperCase()))
    selectedPacks.value = selectedPacks.value.filter((pack) => available.has(pack.toLocaleUpperCase()))
    if (selectedBulkPack.value && !available.has(selectedBulkPack.value.toLocaleUpperCase())) {
      selectedBulkPack.value = ''
    }
  }

  function invalidateMatrixForQuery(): void {
    matrixReadyForCurrentQuery.value = false
    appliedFactoryCodes.value = []
    selectedRows.value = []
  }

  function beginQuery(): number {
    queryRefreshToken += 1
    filterRequestEpoch += 1
    matrixRequestEpoch += 1
    filtersLoading.value = false
    loading.value = false
    invalidateMatrixForQuery()
    return queryRefreshToken
  }

  function isCurrentQuery(token: number): boolean {
    return !disposed && token === queryRefreshToken
  }

  function observeRevision(value: number): number | null {
    const previous = observedRevision.value
    observedRevision.value = previous === null ? value : Math.max(previous, value)
    return previous
  }

  function advanceSyncedRevision(value: number): void {
    const previous = syncedRevision.value
    syncedRevision.value = previous === null ? value : Math.max(previous, value)
  }

  function preserveStaleRevisionDiagnostic(): void {
    if (!revisionHealthy.value && !revisionErrorMessage.value) {
      revisionErrorMessage.value = 'OC 数据版本响应早于已知版本，正在重试。'
    }
  }

  async function loadFiltersForToken(token: number): Promise<boolean> {
    if (!isCurrentQuery(token)) return false
    const epoch = ++filterRequestEpoch
    filtersLoading.value = true
    const requestedYear = year.value
    const requestedSeasons = [...selectedSeasons.value]
    try {
      const response = await api.getFilters(requestedYear, requestedSeasons)
      if (!isCurrentQuery(token) || epoch !== filterRequestEpoch) return false
      filterOptions.value = response
      reconcilePackSelections(response.packs)
      return true
    } catch (error) {
      if (!isCurrentQuery(token) || epoch !== filterRequestEpoch) return false
      queryErrorMessage.value = readErrorMessage(error, 'OC 筛选项加载失败。')
      return false
    } finally {
      if (isCurrentQuery(token) && epoch === filterRequestEpoch) filtersLoading.value = false
    }
  }

  async function loadFilters(): Promise<boolean> {
    const token = beginQuery()
    const succeeded = await loadFiltersForToken(token)
    if (succeeded && isCurrentQuery(token)) queryErrorMessage.value = ''
    return succeeded && isCurrentQuery(token)
  }

  async function loadMatrixForToken(token: number): Promise<boolean> {
    if (!isCurrentQuery(token)) return false
    const epoch = ++matrixRequestEpoch
    const requestedQuery = copyQuery(currentQuery())
    loading.value = true
    try {
      const response = await api.getMatrix(requestedQuery)
      if (!isCurrentQuery(token) || epoch !== matrixRequestEpoch) return false
      matrix.value = response
      appliedFactoryCodes.value = [...requestedQuery.factoryCodes]
      matrixReadyForCurrentQuery.value = true
      queryErrorMessage.value = ''
      return true
    } catch (error) {
      if (!isCurrentQuery(token) || epoch !== matrixRequestEpoch) return false
      queryErrorMessage.value = readErrorMessage(error, 'OC Available 计算失败。')
      return false
    } finally {
      if (isCurrentQuery(token) && epoch === matrixRequestEpoch) loading.value = false
    }
  }

  async function loadMatrix(): Promise<boolean> {
    const token = beginQuery()
    return loadMatrixForToken(token)
  }

  async function runAtomicRefresh(): Promise<QueryRefreshResult> {
    const token = beginQuery()
    const filtersSucceeded = await loadFiltersForToken(token)
    if (!filtersSucceeded || !isCurrentQuery(token)) return { success: false, token }
    const matrixSucceeded = await loadMatrixForToken(token)
    return {
      success: matrixSucceeded && isCurrentQuery(token),
      token,
    }
  }

  async function refreshToRevision(targetRevision: number): Promise<QueryRefreshResult> {
    const capturedTargetRevision = targetRevision
    const reload = await runAtomicRefresh()
    if (reload.success && isCurrentQuery(reload.token)) {
      advanceSyncedRevision(capturedTargetRevision)
    }
    return reload
  }

  async function refreshFiltersAndMatrix(): Promise<boolean> {
    const result = await runAtomicRefresh()
    return result.success
  }

  async function initialize(): Promise<void> {
    const tokenBeforeRevisionCheck = queryRefreshToken
    await checkRevision()
    if (!disposed && queryRefreshToken === tokenBeforeRevisionCheck) {
      await refreshFiltersAndMatrix()
    }
  }

  async function handleYearChange(): Promise<void> {
    selectedSeasons.value = defaultSeasonsForYear(year.value)
    selectedPacks.value = []
    selectedFactoryCodes.value = []
    selectedMonths.value = []
    selectedBulkPack.value = ''
    await refreshFiltersAndMatrix()
  }

  async function handleSeasonChange(): Promise<void> {
    selectedPacks.value = []
    selectedBulkPack.value = ''
    await refreshFiltersAndMatrix()
  }

  async function resetFilters(): Promise<void> {
    selectedSeasons.value = defaultSeasonsForYear(year.value)
    selectedPacks.value = []
    selectedFactoryCodes.value = []
    selectedMonths.value = []
    selectedBulkPack.value = ''
    sortBy.value = 'factory_code'
    sortOrder.value = 'asc'
    await refreshFiltersAndMatrix()
  }

  function rowsForScope(scope: 'filtered' | 'selected'): OcDetailRow[] {
    return scope === 'selected' ? selectedRows.value : matrix.value.details
  }

  function buildStatusCells(
    rows: readonly OcDetailRow[],
    pack: string,
    status: OcStatus,
  ): StatusOverrideBatchCell[] {
    const unique = new Map<string, StatusOverrideBatchCell>()
    rows.forEach((row) => {
      if (!row.packs[pack]) return
      const cell = {
        factory_code: row.factory_code,
        order_month: row.month,
        pack,
        status,
      }
      unique.set(`${row.factory_code}\u0000${row.month}\u0000${pack}`, cell)
    })
    return [...unique.values()]
  }

  async function submitStatusCells(
    cells: StatusOverrideBatchCell[],
    confirmation: Omit<StatusChangeConfirmation, 'cellCount'>,
  ): Promise<void> {
    if (!canMutateStatus.value) return
    if (cells.length === 0) {
      notifyError('当前范围没有可更新的状态单元格。')
      return
    }
    if (cells.length > 1000) {
      notifyError(`本次操作包含 ${cells.length} 个单元格，超过单批次 1,000 格限制。`)
      return
    }
    statusSaving.value = true
    try {
      const confirmed = await confirmStatusChange({ ...confirmation, cellCount: cells.length })
      if (!confirmed || disposed) return
      const response = await api.saveStatusOverridesBatch({ cells })
      if (disposed) return
      const previousObservedRevision = observeRevision(response.revision)
      if (previousObservedRevision !== null && response.revision < previousObservedRevision) {
        preserveStaleRevisionDiagnostic()
      } else {
        await refreshToRevision(response.revision)
      }
      notifySuccess(`已更新 ${cells.length} 个状态单元格为 ${statusLabel(confirmation.status)}。`)
    } catch (error) {
      if (!disposed) notifyError(readErrorMessage(error, '状态批量更新失败。'))
    } finally {
      statusSaving.value = false
    }
  }

  async function applyStatus(
    pack: string,
    status: OcStatus,
    scope: 'filtered' | 'selected',
  ): Promise<void> {
    if (!canMutateStatus.value || !pack.trim()) return
    const cells = buildStatusCells(rowsForScope(scope), pack, status)
    await submitStatusCells(cells, { pack, status, scope })
  }

  async function applyCellStatus(
    row: OcDetailRow,
    pack: string,
    status: OcStatus,
  ): Promise<void> {
    if (!canMutateStatus.value || !pack.trim()) return
    const cells = buildStatusCells([row], pack, status)
    await submitStatusCells(cells, { pack, status, scope: 'cell' })
  }

  async function changeSort(nextSortBy: OcSortBy, nextSortOrder: OcSortOrder): Promise<void> {
    sortBy.value = nextSortBy
    sortOrder.value = nextSortOrder
    await loadMatrix()
  }

  async function exportView(view: MatrixView): Promise<void> {
    if (view === 'summary' && selectedFactoryCodes.value.length === 0) {
      notifyError('请先选择需要汇总的工厂。')
      return
    }
    const exporting = view === 'detail' ? exportingDetail : exportingSummary
    exporting.value = true
    try {
      await api.exportMatrix(copyQuery(currentQuery()), view)
    } catch (error) {
      notifyError(readErrorMessage(error, 'OC Available 导出失败。'))
    } finally {
      exporting.value = false
    }
  }

  async function importRelease(file: File): Promise<void> {
    importing.value = true
    try {
      const result = await api.importRelease(file)
      const reload = await runAtomicRefresh()
      if (reload.success && isCurrentQuery(reload.token)) await checkRevision()
      notifySuccess(result.duplicate
        ? '该 Release 文件已导入。'
        : `Release 快照已更新，共 ${result.imported_count} 条。`)
    } catch (error) {
      notifyError(readErrorMessage(error, 'Release 导入失败。'))
    } finally {
      importing.value = false
    }
  }

  async function runRevisionCheck(): Promise<void> {
    const epoch = ++revisionRequestEpoch
    try {
      const response = await api.getRevision()
      if (disposed || epoch !== revisionRequestEpoch) return
      const previousObservedRevision = observeRevision(response.revision)
      if (previousObservedRevision !== null && response.revision < previousObservedRevision) {
        preserveStaleRevisionDiagnostic()
        return
      }
      revisionErrorMessage.value = ''
      if (
        revisionsAreSynchronized()
        && matrixReadyForCurrentQuery.value
      ) {
        revisionHealthy.value = true
        return
      }
      revisionHealthy.value = false
      const targetRevision = response.revision
      const reload = await refreshToRevision(targetRevision)
      if (
        reload.success
        && isCurrentQuery(reload.token)
        && epoch === revisionRequestEpoch
        && observedRevision.value === targetRevision
        && revisionsAreSynchronized()
        && matrixReadyForCurrentQuery.value
      ) {
        revisionErrorMessage.value = ''
        revisionHealthy.value = true
      }
    } catch (error) {
      if (!disposed && epoch === revisionRequestEpoch) {
        revisionHealthy.value = false
        revisionErrorMessage.value = readErrorMessage(error, 'OC 数据版本检查失败。')
      }
    }
  }

  async function checkRevision(): Promise<void> {
    if (disposed) return
    if (!revisionRequest) {
      revisionRequest = runRevisionCheck().finally(() => {
        revisionRequest = null
      })
    }
    await revisionRequest
  }

  function stopPolling(): void {
    if (pollTimer === null) return
    scheduler.clearInterval(pollTimer)
    pollTimer = null
  }

  function startPolling(): void {
    if (disposed || !pageActive || !isDocumentVisible() || pollTimer !== null) return
    pollTimer = scheduler.setInterval(() => {
      void checkRevision()
    }, OC_REVISION_POLL_INTERVAL_MS)
  }

  async function activatePage(): Promise<void> {
    if (disposed) return
    pageActive = true
    startPolling()
    if (!initialized) {
      initializationRequest ??= initialize().finally(() => {
        initialized = true
      })
      await initializationRequest
      return
    }
    await checkRevision()
  }

  function deactivatePage(): void {
    pageActive = false
    stopPolling()
  }

  async function handleVisibilityChange(): Promise<void> {
    if (!pageActive || disposed) {
      stopPolling()
      return
    }
    if (!isDocumentVisible()) {
      stopPolling()
      return
    }
    startPolling()
    await checkRevision()
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    pageActive = false
    queryRefreshToken += 1
    filterRequestEpoch += 1
    matrixRequestEpoch += 1
    revisionRequestEpoch += 1
    matrixReadyForCurrentQuery.value = false
    revisionHealthy.value = false
    stopPolling()
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', visibilityListener)
    }
  }

  function formatSummaryFactories(row: OcSummaryRow): string {
    return formatFactories(row.factories)
  }

  function availableClass(value: OcDetailRow['oc_available']): string {
    const parsed = parseQuantity(value)
    if (parsed === null || parsed === 0) return ''
    return parsed < 0 ? 'oc-quantity--negative' : 'oc-quantity--positive'
  }

  function warningLabel(warning: OcWarning): string {
    if (warning.code === 'missing_capacity') {
      return `${warning.factory_code || '未知工厂'} / ${warning.month || '未知月份'} 缺少 Factory OC。`
    }
    if (warning.code === 'incomplete_forecast') {
      return `${warning.count || 0} 条 All Styles 未同时填写 FC Month 与 FC Qty：${warning.examples?.join(', ') || '无示例'}`
    }
    if (warning.code === 'ambiguous_working_number') {
      return `${warning.count || 0} 个 Working Number 匹配到多个工厂或 Pack：${warning.examples?.join(', ') || '无示例'}`
    }
    if (warning.code === 'unmatched_working_number') {
      return `${warning.count || 0} 个 Release Working Number 无法映射 All Styles：${warning.examples?.join(', ') || '无示例'}`
    }
    return warning.code
  }

  function rowKey(row: OcDetailRow): string {
    return `${row.factory_code}-${row.month}`
  }

  const visibilityListener = (): void => {
    void handleVisibilityChange()
  }

  if (options.registerLifecycle !== false) {
    onMounted(() => {
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', visibilityListener)
      }
      void activatePage()
    })
    onActivated(() => {
      void activatePage()
    })
    onDeactivated(deactivatePage)
    onBeforeUnmount(dispose)
  }

  return {
    year,
    selectedSeasons,
    selectedPacks,
    selectedFactoryCodes,
    selectedMonths,
    selectedRows,
    matrix,
    filterOptions,
    appliedFactoryCodes,
    yearOptions,
    packOptions,
    displayPacks,
    selectedBulkPack,
    sortBy,
    sortOrder,
    activeView,
    loading,
    filtersLoading,
    matrixReadyForCurrentQuery,
    revisionHealthy,
    canMutateStatus,
    statusSaving,
    importing,
    exportingDetail,
    exportingSummary,
    errorMessage,
    initialize,
    loadFilters,
    loadMatrix,
    refreshFiltersAndMatrix,
    handleYearChange,
    handleSeasonChange,
    resetFilters,
    applyStatus,
    applyCellStatus,
    changeSort,
    exportView,
    importRelease,
    checkRevision,
    activatePage,
    deactivatePage,
    handleVisibilityChange,
    dispose,
    formatSummaryFactories,
    availableClass,
    warningLabel,
    rowKey,
  }
}
