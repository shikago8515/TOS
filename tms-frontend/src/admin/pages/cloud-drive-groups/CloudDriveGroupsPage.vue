<template>
  <div class="shared-groups-page">
    <Transition name="alert-slide">
      <ElAlert
        v-if="errorMessage"
        class="shared-groups-alert"
        :title="errorMessage"
        type="error"
        :closable="false"
        show-icon
      />
    </Transition>

    <SharedGroupsHeader
      :groups="groups"
      :loading="loading"
      @refresh="loadGroups"
      @create="openCreate"
    />

    <section v-if="!loading && groups.length === 0" class="shared-groups-onboarding">
      <span class="onboarding-icon" aria-hidden="true">
        <ElIcon><FolderOpened /></ElIcon>
      </span>
      <h3>{{ t('sharedGroup.empty') }}</h3>
      <ElButton type="primary" class="create-command" @click="openCreate">
        <ElIcon><Plus /></ElIcon>
        {{ t('sharedGroup.create') }}
      </ElButton>
    </section>

    <section v-else class="shared-groups-workspace" v-loading="loading">
      <SharedGroupRail
        :groups="groups"
        :selected-group-id="selectedGroupId"
        @select="selectGroup"
      />

      <main class="shared-group-detail">
        <Transition name="detail-switch" mode="out-in">
          <article v-if="selectedGroup" :key="selectedGroup.id" class="shared-group-detail__content">
            <SharedGroupOverview :group="selectedGroup" @edit="openEdit(selectedGroup)" />
            <SharedGroupMembersTable :group="selectedGroup" />
          </article>

          <div v-else key="detail-empty" class="shared-group-detail__empty">
            <span class="empty-icon" aria-hidden="true">
              <ElIcon><FolderOpened /></ElIcon>
            </span>
            <strong>{{ t('sharedGroup.selectHint') }}</strong>
          </div>
        </Transition>
      </main>
    </section>

    <SharedGroupEditorDrawer
      ref="editorRef"
      @saved="handleGroupSaved"
      @error="handleEditorError"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElAlert, ElButton, ElIcon } from 'element-plus'
import { FolderOpened, Plus } from '@element-plus/icons-vue'

import { ControlPlaneHttpError } from '../../../shared/api/controlPlaneClient'
import { fetchCloudDriveGroups, type IdentityCloudDriveGroup } from '../../api/identityAdminApi'
import SharedGroupEditorDrawer from './components/SharedGroupEditorDrawer.vue'
import SharedGroupMembersTable from './components/SharedGroupMembersTable.vue'
import SharedGroupOverview from './components/SharedGroupOverview.vue'
import SharedGroupRail from './components/SharedGroupRail.vue'
import SharedGroupsHeader from './components/SharedGroupsHeader.vue'

defineOptions({ name: 'AdminCloudDriveGroupsPage' })

const { t } = useI18n()
const groups = ref<IdentityCloudDriveGroup[]>([])
const selectedGroupId = ref('')
const loading = ref(false)
const errorMessage = ref('')
const editorRef = ref<InstanceType<typeof SharedGroupEditorDrawer> | null>(null)

const selectedGroup = computed(() => (
  groups.value.find((group) => group.id === selectedGroupId.value) ?? null
))

async function loadGroups(): Promise<void> {
  loading.value = true
  errorMessage.value = ''
  try {
    const result = await fetchCloudDriveGroups()
    groups.value = result
    if (!result.some((group) => group.id === selectedGroupId.value)) {
      selectGroup(result[0]?.id ?? '')
    }
  } catch (error) {
    errorMessage.value = readError(error)
  } finally {
    loading.value = false
  }
}

function selectGroup(groupId: string): void {
  selectedGroupId.value = groupId
}

function openCreate(): void {
  errorMessage.value = ''
  void editorRef.value?.openCreate()
}

function openEdit(group: IdentityCloudDriveGroup): void {
  errorMessage.value = ''
  void editorRef.value?.openEdit(group)
}

async function handleGroupSaved(groupId: string): Promise<void> {
  selectedGroupId.value = groupId
  await loadGroups()
}

function handleEditorError(message: string): void {
  errorMessage.value = message
}

function readError(error: unknown): string {
  if (error instanceof ControlPlaneHttpError || error instanceof Error) return error.message
  return t('sharedGroup.requestFailed')
}

onMounted(() => {
  void loadGroups()
})
</script>

<style scoped>
.shared-groups-page {
  --sg-accent: #0f766e;
  --sg-accent-strong: #0d9488;
  --sg-accent-soft: #f0fdfa;
  --sg-sky: #2563eb;
  --sg-sky-soft: #eff6ff;
  --sg-amber: #b45309;
  --sg-amber-soft: #fffbeb;
  --sg-page: #f7f9fc;
  --sg-surface: #ffffff;
  --sg-surface-subtle: #f8fafc;
  --sg-border: #e2e8f0;
  --sg-border-subtle: #f1f5f9;
  --sg-border-strong: #cbd5e1;
  --sg-ink: #0f172a;
  --sg-text: #334155;
  --sg-muted: #64748b;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  box-sizing: border-box;
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 12px;
  padding: 16px 20px 20px;
  overflow: hidden;
  color: var(--sg-text);
  background: var(--sg-page);
  font-family: Inter, "PingFang SC", "Microsoft YaHei", sans-serif;
}

:global(html.dark) .shared-groups-page {
  --sg-page: #0d1117;
  --sg-surface: #161b22;
  --sg-surface-subtle: #1c2128;
  --sg-border: #30363d;
  --sg-border-subtle: #21262d;
  --sg-border-strong: #484f58;
  --sg-ink: #f0f6fc;
  --sg-text: #c9d1d9;
  --sg-muted: #8b949e;
  --sg-accent-soft: rgba(13, 148, 136, 0.15);
  --sg-sky-soft: rgba(37, 99, 235, 0.15);
  --sg-amber-soft: rgba(245, 158, 11, 0.15);
}

.shared-groups-alert {
  flex: 0 0 auto;
  border-radius: 10px;
}

.shared-groups-workspace {
  min-width: 0;
  min-height: 0;
  display: grid;
  flex: 1;
  grid-template-columns: minmax(280px, 320px) minmax(0, 1fr);
  gap: 12px;
  overflow: hidden;
  animation: workspace-enter 0.35s 0.05s cubic-bezier(0.16, 1, 0.3, 1) both;
}

.shared-group-detail,
.shared-groups-onboarding {
  border: 1px solid var(--sg-border);
  border-radius: 12px;
  background: var(--sg-surface);
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.04);
}

.shared-group-detail {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.shared-group-detail__content {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex: 1;
  flex-direction: column;
  padding: 16px;
  overflow: hidden;
}

.shared-group-detail__empty,
.shared-groups-onboarding {
  min-height: 340px;
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 32px;
  text-align: center;
}

.onboarding-icon,
.empty-icon {
  width: 58px;
  height: 58px;
  display: grid;
  place-items: center;
  border: 1px solid #bbf7d0;
  border-radius: 16px;
  background: var(--sg-accent-soft);
  color: var(--sg-accent-strong);
  font-size: 26px;
  animation: empty-breathe 3s ease-in-out infinite;
}

.shared-group-detail__empty strong,
.shared-groups-onboarding h3 {
  margin: 0;
  color: var(--sg-ink);
  font-size: 15px;
  font-weight: 700;
}

.create-command {
  min-height: 34px;
  margin-left: 0;
  border-color: var(--sg-accent-strong);
  border-radius: 8px;
  background: var(--sg-accent-strong);
  font-weight: 600;
  box-shadow: 0 2px 6px rgba(13, 148, 136, 0.2);
}

.create-command:hover {
  background: var(--sg-accent);
  border-color: var(--sg-accent);
}

.detail-switch-enter-active,
.detail-switch-leave-active {
  transition: opacity 0.2s ease, transform 0.22s cubic-bezier(0.16, 1, 0.3, 1);
}
.detail-switch-enter-from { opacity: 0; transform: translateX(6px); }
.detail-switch-leave-to { opacity: 0; transform: translateX(-4px); }

.alert-slide-enter-active,
.alert-slide-leave-active { transition: opacity 0.18s ease, transform 0.18s ease; }
.alert-slide-enter-from,
.alert-slide-leave-to { opacity: 0; transform: translateY(-4px); }

@keyframes workspace-enter {
  from { opacity: 0; transform: translateY(6px); }
  to { opacity: 1; transform: translateY(0); }
}

@keyframes empty-breathe {
  0%, 100% { transform: translateY(0); box-shadow: 0 0 0 0 rgba(13, 148, 136, 0); }
  50% { transform: translateY(-3px); box-shadow: 0 6px 16px rgba(13, 148, 136, 0.12); }
}

@media (max-width: 1120px) {
  .shared-groups-workspace { grid-template-columns: 270px minmax(0, 1fr); }
}

@media (max-width: 900px) {
  .shared-groups-workspace { grid-template-columns: 1fr; }
  .shared-group-detail { min-height: 550px; }
}

@media (max-width: 620px) {
  .shared-groups-page { gap: 10px; padding: 10px; }
  .shared-group-detail__content { padding: 12px; }
}

@media (prefers-reduced-motion: reduce) {
  .shared-groups-workspace,
  .onboarding-icon,
  .empty-icon { animation: none; }

  .detail-switch-enter-active,
  .detail-switch-leave-active,
  .alert-slide-enter-active,
  .alert-slide-leave-active { transition: none; }
}
</style>
