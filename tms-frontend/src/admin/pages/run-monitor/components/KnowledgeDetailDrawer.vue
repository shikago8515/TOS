<template>
  <ElDrawer
    :model-value="open"
    direction="rtl"
    size="min(780px, 94vw)"
    append-to-body
    destroy-on-close
    class="knowledge-detail-drawer"
    @update:model-value="emit('update:open', $event)"
  >
    <template #header>
      <div class="knowledge-detail-header">
        <span><ElIcon><Notebook /></ElIcon></span>
        <div>
          <small>{{ t('runMonitor.knowledgeDetail') }}</small>
          <strong>{{ activeItem?.title || '-' }}</strong>
        </div>
        <ElTag v-if="activeItem" :type="statusTagType(activeItem.status)" effect="light">
          {{ statusLabel(activeItem.status) }}
        </ElTag>
      </div>
    </template>

    <div v-loading="loading" class="knowledge-detail-body">
      <ElAlert v-if="errorMessage" :title="errorMessage" type="error" :closable="false" show-icon />
      <ElTabs v-if="activeItem" v-model="activeTab">
        <ElTabPane :label="t('runMonitor.overview')" name="overview">
          <div class="knowledge-facts">
            <article>
              <small>{{ t('runMonitor.knowledgeSymptom') }}</small>
              <p>{{ activeItem.title || '-' }}</p>
            </article>
            <article class="knowledge-diagnosis">
              <small>{{ t('runMonitor.knowledgeRootCause') }}</small>
              <p>{{ activeItem.diagnosis || '-' }}</p>
            </article>
            <article>
              <small>{{ t('runMonitor.knowledgeRemediation') }}</small>
              <ol v-if="activeItem.remediation.length">
                <li v-for="(step, index) in activeItem.remediation" :key="`${index}-${step}`">{{ step }}</li>
              </ol>
              <p v-else>-</p>
            </article>
          </div>
          <ElDescriptions class="knowledge-meta" :column="3" border direction="vertical">
            <ElDescriptionsItem :label="t('runMonitor.component')">{{ activeItem.component || '-' }}</ElDescriptionsItem>
            <ElDescriptionsItem :label="t('runMonitor.incidentKind')">{{ activeItem.incidentKind || '-' }}</ElDescriptionsItem>
            <ElDescriptionsItem :label="t('runMonitor.knowledgeVersion')">{{ activeItem.sourceVersion || '-' }}</ElDescriptionsItem>
            <ElDescriptionsItem :label="t('runMonitor.knowledgeVerification')">
              {{ verificationLabel(activeItem.verificationStatus) }}
            </ElDescriptionsItem>
            <ElDescriptionsItem :label="t('runMonitor.confidence')">
              {{ activeItem.confidence === null ? '-' : `${Math.round(activeItem.confidence * 100)}%` }}
            </ElDescriptionsItem>
            <ElDescriptionsItem :label="t('runMonitor.knowledgeRevision')">r{{ activeItem.revision }}</ElDescriptionsItem>
            <ElDescriptionsItem :label="t('runMonitor.knowledgeScope')" :span="3">
              <code>{{ activeItem.sourceSystem }}/{{ activeItem.environment }}/{{ activeItem.scopeKind }}/{{ activeItem.scopeId }}</code>
            </ElDescriptionsItem>
          </ElDescriptions>
        </ElTabPane>

        <ElTabPane :label="t('runMonitor.knowledgeEvidence')" name="evidence">
          <div v-if="detail?.evidence.length" class="knowledge-evidence-list">
            <article v-for="evidence in detail.evidence" :key="evidence.evidenceId">
              <header>
                <ElTag size="small" effect="plain">{{ evidence.evidenceType }}</ElTag>
                <span>r{{ evidence.revision }}</span>
              </header>
              <p>{{ evidence.claim || '-' }}</p>
              <code>{{ evidence.referenceId }}</code>
            </article>
          </div>
          <ElEmpty v-else :description="t('runMonitor.knowledgeNoEvidence')" :image-size="64" />
        </ElTabPane>

        <ElTabPane :label="t('runMonitor.knowledgeAudit')" name="audit">
          <KnowledgeAuditTimeline :events="detail?.events || []" />
        </ElTabPane>
      </ElTabs>
    </div>

    <template v-if="activeItem && actions.length" #footer>
      <div class="knowledge-action-bar">
        <span>{{ t('runMonitor.knowledgeRevision') }} r{{ activeItem.revision }}</span>
        <div>
          <ElButton
            v-for="action in actions"
            :key="action"
            :type="actionType(action)"
            :plain="action !== 'approve' && action !== 'promote'"
            :disabled="actionLoading"
            @click="openAction(action)"
          >
            {{ t(`runMonitor.knowledgeAction_${action.replace('-', '_')}`) }}
          </ElButton>
        </div>
      </div>
    </template>
  </ElDrawer>

  <KnowledgeActionDialog
    v-model:open="actionDialogOpen"
    :kind="actionKind"
    :loading="actionLoading"
    :error-message="errorMessage"
    @confirm="confirmAction"
  />
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  ElAlert,
  ElButton,
  ElDescriptions,
  ElDescriptionsItem,
  ElDrawer,
  ElEmpty,
  ElIcon,
  ElTabPane,
  ElTabs,
  ElTag,
} from 'element-plus'
import { Notebook } from '@element-plus/icons-vue'

import type {
  KnowledgeActionInput,
  KnowledgeActionKind,
  KnowledgeDetailResponse,
  KnowledgeItem,
  KnowledgeStatus,
  KnowledgeVerificationStatus,
} from '../knowledgeTypes'
import KnowledgeActionDialog from './KnowledgeActionDialog.vue'
import KnowledgeAuditTimeline from './KnowledgeAuditTimeline.vue'

const props = withDefaults(defineProps<{
  open: boolean
  item: KnowledgeItem | null
  detail: KnowledgeDetailResponse | null
  loading?: boolean
  actionLoading?: boolean
  errorMessage?: string
}>(), { loading: false, actionLoading: false, errorMessage: '' })
const emit = defineEmits<{
  'update:open': [open: boolean]
  action: [input: KnowledgeActionInput]
}>()
const { t } = useI18n()
const activeTab = ref('overview')
const actionDialogOpen = ref(false)
const actionKind = ref<KnowledgeActionKind | null>(null)
const actionRevision = ref<number | null>(null)
const activeItem = computed(() => props.detail?.item || props.item)
const actions = computed<KnowledgeActionKind[]>(() => {
  const item = activeItem.value
  if (!item) return []
  if (item.status === 'candidate') return ['approve', 'reject']
  if (item.status === 'reviewed' && item.verificationStatus === 'passed') return ['promote']
  if (item.status === 'reviewed') return ['verify-passed', 'verify-failed']
  if (item.status === 'active') return ['stale', 'supersede']
  return []
})

watch(() => props.open, (open) => {
  if (!open) return
  activeTab.value = 'overview'
  actionDialogOpen.value = false
  actionKind.value = null
  actionRevision.value = null
})

watch(() => activeItem.value?.revision, (revision) => {
  if (!actionDialogOpen.value || actionRevision.value === null || revision === undefined) return
  if (revision !== actionRevision.value) actionDialogOpen.value = false
})

function openAction(action: KnowledgeActionKind): void {
  actionKind.value = action
  actionRevision.value = activeItem.value?.revision ?? null
  actionDialogOpen.value = true
}

function confirmAction(input: KnowledgeActionInput): void {
  emit('action', input)
}

function statusLabel(status: KnowledgeStatus): string {
  return t(`runMonitor.knowledgeStatus_${status}`)
}

function verificationLabel(status?: KnowledgeVerificationStatus): string {
  const normalized = status && ['pending', 'passed', 'failed'].includes(status) ? status : 'pending'
  return t(`runMonitor.knowledgeVerification_${normalized}`)
}

function statusTagType(status: KnowledgeStatus): 'danger' | 'warning' | 'info' | 'success' {
  if (status === 'active') return 'success'
  if (status === 'candidate' || status === 'reviewed') return 'warning'
  if (status === 'rejected') return 'danger'
  return 'info'
}

function actionType(action: KnowledgeActionKind): 'danger' | 'warning' | 'primary' {
  if (action === 'approve' || action === 'promote') return 'primary'
  if (action === 'verify-passed') return 'primary'
  if (action === 'reject' || action === 'verify-failed') return 'danger'
  return 'warning'
}
</script>

<style scoped>
.knowledge-detail-header { display: flex; align-items: center; gap: 10px; width: 100%; min-width: 0; }
.knowledge-detail-header > span { display: grid; width: 38px; height: 38px; flex: 0 0 38px; place-items: center; border: 1px solid #b9ded9; border-radius: 10px; background: #e8f6f4; color: #087f79; font-size: 18px; }
.knowledge-detail-header > div { min-width: 0; flex: 1; }
.knowledge-detail-header small, .knowledge-detail-header strong { display: block; }
.knowledge-detail-header small { color: #7f8c9d; font-size: 10px; }
.knowledge-detail-header strong { overflow: hidden; margin-top: 3px; color: #2d3c53; font-size: 14px; text-overflow: ellipsis; white-space: nowrap; }
.knowledge-detail-body { min-height: 380px; }
.knowledge-facts { display: grid; grid-template-columns: 1fr; gap: 9px; margin-bottom: 12px; }
.knowledge-facts article { padding: 12px 14px; border: 1px solid #e1e8ed; border-radius: 9px; background: #fff; }
.knowledge-facts article:first-child { border-left: 3px solid #0b8b84; }
.knowledge-facts small { color: #758397; font-size: 10px; font-weight: 700; }
.knowledge-facts p, .knowledge-facts ol { margin: 7px 0 0; color: #405066; font-size: 11px; line-height: 1.65; white-space: pre-wrap; }
.knowledge-facts ol { padding-left: 18px; }
.knowledge-meta code, .knowledge-evidence-list code { word-break: break-all; }
.knowledge-evidence-list { display: grid; gap: 8px; }
.knowledge-evidence-list article { padding: 11px 12px; border: 1px solid #e2e8ef; border-radius: 8px; background: #fff; }
.knowledge-evidence-list header { display: flex; align-items: center; justify-content: space-between; }
.knowledge-evidence-list header span { color: #0b817c; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 9px; }
.knowledge-evidence-list p { margin: 8px 0 5px; color: #506077; font-size: 11px; line-height: 1.55; }
.knowledge-evidence-list code { color: #7c899a; font-size: 9px; }
.knowledge-action-bar { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.knowledge-action-bar > span { color: #7d8b9e; font-size: 10px; }
.knowledge-action-bar > div { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 7px; }
:global(.knowledge-detail-drawer .el-drawer__header) { margin-bottom: 0; padding: 16px 18px 13px; border-bottom: 1px solid #e6ebf0; }
:global(.knowledge-detail-drawer .el-drawer__body) { padding: 14px 18px 18px; background: #f7f9fb; }
:global(.knowledge-detail-drawer .el-drawer__footer) { padding: 11px 18px; border-top: 1px solid #e6ebf0; }
:global(html.dark .knowledge-detail-drawer .el-drawer__header), :global(html.dark .knowledge-detail-drawer .el-drawer__footer) { border-color: #323a45; background: #171c23; }
:global(html.dark .knowledge-detail-drawer .el-drawer__body) { background: #101419; }
:global(html.dark) .knowledge-detail-header > span { border-color: #285853; background: #183b38; color: #5dccbf; }
:global(html.dark) .knowledge-detail-header strong { color: #dce5ef; }
:global(html.dark) .knowledge-facts article, :global(html.dark) .knowledge-evidence-list article { border-color: #343d49; background: #171c23; }
:global(html.dark) .knowledge-facts p, :global(html.dark) .knowledge-facts ol { color: #c4cfdb; }
@media (max-width: 640px) { .knowledge-action-bar { align-items: flex-start; flex-direction: column; } .knowledge-action-bar > div { width: 100%; justify-content: stretch; } .knowledge-action-bar :deep(.el-button) { flex: 1; } }
</style>
