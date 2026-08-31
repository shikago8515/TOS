<template>
  <main class="user-monitor" :class="{ 'is-analysis-open': analysisOpen }">
    <UserAccountNavigator
      :users="users"
      :devices="devices"
      :telemetry="overviewAnalysis?.userSummaries || []"
      :overview="overviewAnalysis"
      :selected-user-id="scope.userId"
      :loading="directoryLoading"
      :error-message="directoryError"
      @select="selectUser"
      @refresh="refreshAll"
    />

    <section class="user-monitor__center">
      <form class="monitor-scope" aria-label="用户监控筛选" @submit.prevent="refreshAnalysis">
        <div class="scope-group">
          <div class="scope-field">
            <span class="scope-field__label">工作区</span>
            <ElSelect
              v-model="scope.workspaceId"
              size="small"
              class="scope-select scope-select--workspace"
              placeholder="全部工作区"
              @change="commitScopeAndRefresh()"
            >
              <ElOption label="全部工作区" value="" />
              <ElOption v-for="workspace in availableWorkspaces" :key="workspace" :label="workspace" :value="workspace" />
            </ElSelect>
          </div>
          <div class="scope-field">
            <span class="scope-field__label">设备</span>
            <ElSelect
              v-model="scope.deviceId"
              size="small"
              class="scope-select scope-select--device"
              placeholder="全部设备"
              @change="commitScopeAndRefresh()"
            >
              <ElOption label="全部设备" value="" />
              <ElOption v-for="device in availableDevices" :key="device.deviceId" :label="device.deviceLabel" :value="device.deviceId" />
            </ElSelect>
          </div>
        </div>

        <div class="scope-group">
          <div class="scope-field scope-field--date">
            <span class="scope-field__label">日期</span>
            <ElDatePicker
              v-model="dateRange"
              type="daterange"
              size="small"
              range-separator="至"
              start-placeholder="开始日期"
              end-placeholder="结束日期"
              value-format="YYYY-MM-DD"
              :clearable="false"
              class="scope-date-picker"
              @change="handleDateChange"
            />
          </div>
          <button type="submit" class="scope-btn" :disabled="analysisLoading">
            <ElIcon :class="{ 'is-loading': analysisLoading }"><Refresh /></ElIcon>
            <span>应用</span>
          </button>
        </div>

        <button type="button" class="analysis-toggle" aria-label="打开自动分析" :aria-expanded="analysisOpen" @click="analysisOpen = !analysisOpen">
          <ElIcon><DataAnalysis /></ElIcon>
          <span>自动分析</span>
        </button>
      </form>

      <UserDiagnosticWorkspace
        :key="scope.userId || 'all-users'"
        :subject-user="selectedUser"
        :scope="scope"
        :initial-conversation-id="scope.conversationId"
        :can-request-evidence="canRequestEvidence"
        :subject-devices="availableDevices"
        @answered="handleAnswer"
        @conversation-change="handleConversationChange"
      />
    </section>

    <UserAutomaticAnalysisRail
      :subject-label="selectedUser ? `${selectedUser.displayName || selectedUser.username}` : '全部用户'"
      :analysis="activeAnalysis"
      :devices="availableDevices"
      :loading="analysisLoading"
      :error-message="analysisError"
      @refresh="refreshAnalysis"
    />
    <button v-if="analysisOpen" type="button" class="analysis-backdrop" aria-label="关闭自动分析" @click="analysisOpen = false" />
  </main>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { DataAnalysis, Refresh } from '@element-plus/icons-vue'
import { ElDatePicker, ElIcon, ElOption, ElSelect } from 'element-plus'

import {
  fetchIdentityAdminDevices,
  fetchIdentityUsers,
  type IdentityAdminDevice,
} from '../../../api/identityAdminApi'
import { fetchMonitorAutomaticAnalysis } from '../../../api/runObserverApi'
import type { IdentityUser } from '../../../../features/auth/authTypes'
import { useAuthStore } from '../../../../app/stores/authStore'
import type { GlobalRunAssistantAnswer, MonitorAutomaticAnalysis } from '../runMonitorTypes'
import {
  monitorDirectoryTenantId,
  scopeFromQuery,
  scopeQuery,
  type UserMonitorScope,
  type UserMonitorHistoryMode,
  userMonitorHistoryMode,
} from '../userMonitorModel'
import UserAccountNavigator from './UserAccountNavigator.vue'
import UserAutomaticAnalysisRail from './UserAutomaticAnalysisRail.vue'
import UserDiagnosticWorkspace from './UserDiagnosticWorkspace.vue'

defineOptions({ name: 'UserMonitorWorkbench' })
defineProps<{ canRequestEvidence: boolean }>()
defineExpose({ refreshAll })

const route = useRoute()
const router = useRouter()
const authStore = useAuthStore()
const scope = reactive<UserMonitorScope>(scopeFromQuery(route.query))
const users = ref<IdentityUser[]>([])
const devices = ref<IdentityAdminDevice[]>([])
const overviewAnalysis = ref<MonitorAutomaticAnalysis | null>(null)
const selectedAnalysis = ref<MonitorAutomaticAnalysis | null>(null)
const directoryLoading = ref(false)
const directoryError = ref('')
const analysisLoading = ref(false)
const analysisError = ref('')
const analysisOpen = ref(false)
let analysisSequence = 0
let applyingRoute = false

const selectedUser = computed(() => users.value.find((item) => item.id === scope.userId) || null)
const availableDevices = computed(() => scope.userId
  ? devices.value.filter((device) => device.userId === scope.userId && device.status.toUpperCase() !== 'REVOKED')
  : devices.value.filter((device) => device.status.toUpperCase() !== 'REVOKED'))
const availableWorkspaces = computed(() => {
  const source = selectedUser.value ? selectedUser.value.workspaceCodes : users.value.flatMap((item) => item.workspaceCodes)
  return [...new Set(source.filter(Boolean))].sort((left, right) => left.localeCompare(right))
})
const activeAnalysis = computed(() => scope.userId ? selectedAnalysis.value : overviewAnalysis.value)
const dateRange = computed<[string, string]>({
  get(): [string, string] {
    return [scope.dateFrom, scope.dateTo]
  },
  set(val: [string, string]): void {
    if (val && val.length === 2) {
      scope.dateFrom = val[0]
      scope.dateTo = val[1]
    }
  },
})

function handleDateChange(val: [string, string] | null): void {
  if (val && val.length === 2) {
    scope.dateFrom = val[0]
    scope.dateTo = val[1]
    void commitScopeAndRefresh()
  }
}

watch(() => route.query, (query) => {
  if (applyingRoute || query.mode !== 'users') return
  const incoming = scopeFromQuery(query)
  if (JSON.stringify(incoming) === JSON.stringify({ ...scope })) return
  Object.assign(scope, incoming)
  void refreshAnalysis()
}, { deep: true })

onMounted(() => { void initialize() })

async function initialize(): Promise<void> {
  await commitScope()
  await refreshAll()
}

async function refreshAll(): Promise<void> {
  await loadDirectory()
  if (scope.userId) await Promise.all([refreshOverview(), refreshAnalysis()])
  else await refreshAnalysis()
}

async function loadDirectory(): Promise<void> {
  directoryLoading.value = true
  directoryError.value = ''
  try {
    const [userItems, deviceItems] = await Promise.all([loadAllUsers(), loadAllDevices()])
    users.value = userItems
    devices.value = deviceItems
    if (scope.userId && !userItems.some((item) => item.id === scope.userId)) {
      scope.userId = ''
      scope.workspaceId = ''
      scope.deviceId = ''
      await commitScope()
    }
  } catch (reason) {
    directoryError.value = reason instanceof Error ? reason.message : '无法读取注册用户与小助手设备。'
  } finally {
    directoryLoading.value = false
  }
}

async function loadAllUsers(): Promise<IdentityUser[]> {
  const result: IdentityUser[] = []
  for (let page = 1; page <= 20; page += 1) {
    const response = await fetchIdentityUsers({
      tenantId: monitorDirectoryTenantId(authStore.user),
      page,
      pageSize: 100,
    })
    result.push(...response.items)
    if (result.length >= response.total || response.items.length === 0) break
  }
  return result.sort((left, right) => {
    if (left.enabled !== right.enabled) return left.enabled ? -1 : 1
    return (left.displayName || left.username).localeCompare(right.displayName || right.username, 'zh-CN')
  })
}

async function loadAllDevices(): Promise<IdentityAdminDevice[]> {
  const result: IdentityAdminDevice[] = []
  for (let page = 1; page <= 20; page += 1) {
    const response = await fetchIdentityAdminDevices({
      tenantId: monitorDirectoryTenantId(authStore.user),
      page,
      pageSize: 100,
    })
    result.push(...response.items)
    if (result.length >= response.total || response.items.length === 0) break
  }
  return result
}

async function refreshOverview(): Promise<void> {
  try {
    overviewAnalysis.value = await fetchMonitorAutomaticAnalysis({
      subjectUserId: '',
      dateFrom: scope.dateFrom,
      dateTo: scope.dateTo,
    })
  } catch {
    overviewAnalysis.value = null
  }
}

async function refreshAnalysis(): Promise<void> {
  if (scope.dateFrom > scope.dateTo) {
    analysisError.value = '开始日期不能晚于结束日期。'
    return
  }
  const sequence = ++analysisSequence
  analysisLoading.value = true
  analysisError.value = ''
  try {
    const result = await fetchMonitorAutomaticAnalysis({
      subjectUserId: scope.userId,
      workspaceId: scope.workspaceId || undefined,
      deviceId: scope.deviceId || undefined,
      dateFrom: scope.dateFrom,
      dateTo: scope.dateTo,
    })
    if (sequence !== analysisSequence) return
    if (scope.userId) selectedAnalysis.value = result
    else overviewAnalysis.value = result
  } catch (reason) {
    if (sequence === analysisSequence) analysisError.value = reason instanceof Error ? reason.message : '自动分析暂时不可用。'
  } finally {
    if (sequence === analysisSequence) analysisLoading.value = false
  }
}

function selectUser(userId: string): void {
  const historyMode = userMonitorHistoryMode(scope.userId, userId)
  scope.userId = userId
  scope.conversationId = ''
  scope.workspaceId = ''
  scope.deviceId = ''
  selectedAnalysis.value = null
  void commitScopeAndRefresh(historyMode)
}
async function commitScopeAndRefresh(historyMode: UserMonitorHistoryMode = 'replace'): Promise<void> {
  await commitScope(historyMode)
  await refreshAnalysis()
}
async function commitScope(historyMode: UserMonitorHistoryMode = 'replace'): Promise<void> {
  const next = { ...route.query }
  for (const key of ['mode', 'userId', 'conversationId', 'workspace', 'device', 'workspaceId', 'deviceId', 'dateFrom', 'dateTo']) delete next[key]
  Object.assign(next, scopeQuery(scope))
  applyingRoute = true
  try {
    if (historyMode === 'push') await router.push({ query: next })
    else await router.replace({ query: next })
  } finally {
    applyingRoute = false
  }
}
function handleAnswer(_answer: GlobalRunAssistantAnswer): void { void refreshAnalysis() }
function handleConversationChange(conversationId: string): void {
  if (scope.conversationId === conversationId) return
  scope.conversationId = conversationId
  void commitScope()
}
</script>

<style scoped>
.user-monitor {
  position: relative;
  display: grid;
  min-width: 0;
  min-height: 0;
  grid-template-columns: 260px minmax(560px, 1fr) 340px;
}
.user-monitor__center {
  display: grid;
  min-width: 0;
  min-height: 0;
  grid-template-rows: 52px minmax(0, 1fr);
}
.monitor-scope {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 12px;
  overflow-x: auto;
  padding: 0 16px;
  border-bottom: 1px solid var(--monitor-border);
  background: var(--monitor-surface);
  scrollbar-width: none;
}
.scope-group {
  display: flex;
  align-items: center;
  gap: 8px;
}
.scope-field {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 6px;
}
.scope-field__label {
  color: var(--monitor-muted);
  font-size: 11.5px;
  font-weight: 500;
  white-space: nowrap;
}
.scope-select {
  width: 140px;
}
.scope-select--workspace {
  width: 130px;
}
.scope-select--device {
  width: 140px;
}
.scope-date-picker {
  width: 220px !important;
}
:deep(.el-input__wrapper),
:deep(.el-select__wrapper) {
  border-radius: 6px !important;
  box-shadow: 0 0 0 1px var(--monitor-border) inset !important;
  background: var(--monitor-fill) !important;
}
:deep(.el-input__wrapper.is-focus),
:deep(.el-select__wrapper.is-focused) {
  box-shadow: 0 0 0 1px var(--monitor-accent) inset !important;
  background: var(--monitor-surface) !important;
}
.scope-btn {
  display: inline-flex;
  height: 30px;
  flex: 0 0 auto;
  align-items: center;
  gap: 4px;
  padding: 0 12px;
  border: 1px solid var(--monitor-border);
  border-radius: 6px;
  background: var(--monitor-surface);
  color: var(--monitor-text-secondary);
  cursor: pointer;
  font: inherit;
  font-size: 11.5px;
  font-weight: 500;
  transition: all 0.15s ease;
}
.scope-btn:hover {
  border-color: var(--monitor-accent);
  color: var(--monitor-accent);
  background: var(--monitor-user-bubble);
}
.analysis-toggle {
  display: none;
  height: 30px;
  align-items: center;
  gap: 5px;
  margin-left: auto;
  padding: 0 10px;
  border: 1px solid var(--monitor-border);
  border-radius: 6px;
  background: var(--monitor-surface);
  color: var(--monitor-text);
  cursor: pointer;
  font: inherit;
  font-size: 11.5px;
}
.analysis-backdrop { display: none; }
button:focus-visible { outline: 2px solid var(--monitor-accent); outline-offset: 2px; }
.is-loading { animation: spin .8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }

@media (max-width: 1380px) {
  .user-monitor { grid-template-columns: 260px minmax(520px, 1fr); }
  .user-monitor :deep(.automatic-rail) {
    position: absolute;
    z-index: 7;
    top: 0;
    right: 0;
    bottom: 0;
    width: min(340px, calc(100% - 40px));
    transform: translateX(100%);
    transition: transform .18s ease;
  }
  .user-monitor.is-analysis-open :deep(.automatic-rail) { transform: translateX(0); }
  .analysis-toggle { display: inline-flex; }
  .analysis-backdrop {
    position: absolute;
    z-index: 6;
    inset: 0;
    display: block;
    border: 0;
    background: rgba(15, 23, 42, .28);
  }
}
@media (max-width: 1024px) {
  .user-monitor { grid-template-columns: 56px minmax(0, 1fr); }
}
@media (max-width: 768px) {
  .scope-field__label { display: none; }
  .scope-select { width: 110px; }
  .scope-date-picker { width: 180px !important; }
}
@media (prefers-reduced-motion: reduce) {
  .user-monitor :deep(.automatic-rail) { transition: none; }
  .is-loading { animation-duration: 1.8s; }
}
</style>
