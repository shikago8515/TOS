<template>
  <ElDrawer v-model="open" direction="rtl" size="min(760px, 92vw)" append-to-body destroy-on-close class="business-follow-up-drawer">
    <template #header>
      <div class="business-drawer-header">
        <span><ElIcon><Memo /></ElIcon></span>
        <div><small>业务事项详情</small><strong>{{ businessModuleLabel(activeRun?.moduleId || '') }}</strong></div>
        <ElTag v-if="activeRun" :type="businessStatusTone(activeRun.businessStatus)" effect="light">{{ businessStatusLabel(activeRun.businessStatus) }}</ElTag>
      </div>
    </template>

    <div v-loading="loading" class="business-drawer-body">
      <ElAlert v-if="errorMessage" :title="errorMessage" type="error" :closable="false" show-icon />
      <template v-if="activeRun">
        <section class="impact-strip">
          <div><small>业务情况</small><strong>{{ businessIssueTitle(activeRun) }}</strong></div>
          <div><small>已完成</small><strong>{{ countLabel(activeRun.completedCount) }}</strong></div>
          <div class="is-missing"><small>缺少</small><strong>{{ countLabel(activeRun.missingCount) }}</strong></div>
          <div><small>总数</small><strong>{{ countLabel(activeRun.totalCount) }}</strong></div>
        </section>

        <section class="business-detail-section">
          <h3>业务信息</h3>
          <dl>
            <div><dt>情况说明</dt><dd>{{ activeRun.message || '业务任务未全部完成' }}</dd></div>
            <div><dt>发生时间</dt><dd>{{ formatBusinessTime(activeRun.finishedAt || activeRun.lastEventAt) }}</dd></div>
            <div><dt>运行编号</dt><dd>{{ activeRun.runId || '-' }}</dd></div>
            <div><dt>当前状态</dt><dd>{{ businessStatusLabel(activeRun.businessStatus) }}</dd></div>
          </dl>
        </section>

        <section class="business-detail-section">
          <header><h3>相关文件</h3><ElButton link type="primary" @click="openDownloadCenter"><ElIcon><Download /></ElIcon>打开下载中心</ElButton></header>
          <div v-if="artifacts.length" class="business-file-list">
            <article v-for="artifact in artifacts" :key="artifact.fileId || `${artifact.role}:${artifact.name}`">
              <ElIcon><Document /></ElIcon><div><strong>{{ artifact.name }}</strong><small>{{ fileRole(artifact.role) }} · {{ formatSize(artifact.size) }}</small></div>
            </article>
          </div>
          <ElEmpty v-else description="暂无相关文件" :image-size="56" />
        </section>

        <section class="business-detail-section">
          <h3>处理记录</h3>
          <ElTimeline v-if="followUpEvents.length">
            <ElTimelineItem v-for="event in followUpEvents" :key="event.eventId" :timestamp="formatBusinessTime(event.createdAt)" type="primary" placement="top">
              <strong>{{ businessStatusLabel(event.toStatus) }}</strong>
              <p>{{ event.actorName || '管理端' }}<template v-if="event.note">：{{ event.note }}</template></p>
            </ElTimelineItem>
          </ElTimeline>
          <p v-else class="no-history">尚未处理</p>
        </section>

        <section class="business-action-section">
          <ElInput v-model="note" type="textarea" :rows="3" maxlength="2000" show-word-limit placeholder="处理备注（可选）" />
          <ElButton type="primary" :loading="actionLoading" @click="submitStatus">{{ actionLabel }}</ElButton>
        </section>
      </template>
    </div>
  </ElDrawer>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ElAlert, ElButton, ElDrawer, ElEmpty, ElIcon, ElInput, ElTag, ElTimeline, ElTimelineItem } from 'element-plus'
import { Document, Download, Memo } from '@element-plus/icons-vue'

import { businessIssueTitle, businessModuleLabel, businessStatusLabel, businessStatusTone, formatBusinessTime } from '../businessFollowUpPresentation'
import { collectRunArtifacts } from '../runMonitorModel'
import type { RunBusinessStatus, RunObserverDetailResponse, RunObserverRun } from '../runMonitorTypes'

const props = defineProps<{ run: RunObserverRun | null; detail: RunObserverDetailResponse | null; loading: boolean; errorMessage: string; actionLoading: boolean }>()
const emit = defineEmits<{ 'update-status': [status: Exclude<RunBusinessStatus, 'not_applicable'>, note: string] }>()
const open = defineModel<boolean>({ required: true })
const router = useRouter()
const note = ref('')
const activeRun = computed(() => props.detail?.run || props.run)
const artifacts = computed(() => collectRunArtifacts(props.detail))
const followUpEvents = computed(() => props.detail?.businessFollowUpEvents || [])
const nextStatus = computed<Exclude<RunBusinessStatus, 'not_applicable'>>(() => {
  if (activeRun.value?.businessStatus === 'pending') return 'acknowledged'
  if (activeRun.value?.businessStatus === 'acknowledged') return 'resolved'
  return 'pending'
})
const actionLabel = computed(() => nextStatus.value === 'acknowledged' ? '我已了解' : nextStatus.value === 'resolved' ? '标记已处理' : '重新打开')

watch(open, (value) => { if (value) note.value = activeRun.value?.businessNote || '' })
function submitStatus(): void { emit('update-status', nextStatus.value, note.value) }
function countLabel(value: number | null): string { return value === null ? '-' : `${value} 项` }
function fileRole(value: string): string {
  if (value === 'input') return '输入文件'
  if (value === 'result' || value === 'output') return '结果文件'
  if (value === 'error') return '错误记录'
  return '相关文件'
}
function formatSize(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '大小未知'
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / 1024 / 1024).toFixed(1)} MB`
}
function openDownloadCenter(): void {
  void router.push({ name: 'admin-download-center', query: { view: 'activities', keyword: activeRun.value?.runId || '' } })
  open.value = false
}
</script>

<style scoped>
.business-drawer-header { display: grid; grid-template-columns: 38px minmax(0, 1fr) auto; align-items: center; gap: 10px; width: 100%; }
.business-drawer-header > span { display: grid; width: 38px; height: 38px; place-items: center; border-radius: 10px; background: #e7f6f3; color: #087f79; }
.business-drawer-header small, .business-drawer-header strong { display: block; }
.business-drawer-header small { color: #8794a5; font-size: 10px; }
.business-drawer-header strong { margin-top: 2px; overflow: hidden; color: #26364d; font-size: 14px; text-overflow: ellipsis; white-space: nowrap; }
.business-drawer-body { display: flex; flex-direction: column; gap: 12px; min-height: 100%; padding: 0 4px 18px; }
.impact-strip { display: grid; grid-template-columns: minmax(180px, 1.5fr) repeat(3, minmax(90px, .65fr)); border: 1px solid #dce6ea; border-radius: 10px; background: #f8fafb; overflow: hidden; }
.impact-strip > div { min-width: 0; padding: 12px 14px; border-right: 1px solid #e2e9ed; }
.impact-strip > div:last-child { border-right: 0; }
.impact-strip small, .impact-strip strong { display: block; }
.impact-strip small { color: #8492a3; font-size: 10px; }
.impact-strip strong { margin-top: 4px; overflow: hidden; color: #304057; font-size: 14px; text-overflow: ellipsis; white-space: nowrap; }
.impact-strip .is-missing strong { color: #d4712f; }
.business-detail-section { padding: 14px; border: 1px solid #e0e7eb; border-radius: 10px; background: #fff; }
.business-detail-section > header { display: flex; align-items: center; justify-content: space-between; }
.business-detail-section h3 { margin: 0 0 12px; color: #33435a; font-size: 12px; }
.business-detail-section > header h3 { margin: 0; }
.business-detail-section dl { display: grid; grid-template-columns: 1fr 1fr; gap: 12px 20px; margin: 0; }
.business-detail-section dl div:first-child { grid-column: 1 / -1; }
.business-detail-section dt { color: #8996a7; font-size: 10px; }
.business-detail-section dd { margin: 4px 0 0; color: #425269; font-size: 11px; line-height: 1.6; word-break: break-word; }
.business-file-list { display: grid; gap: 8px; margin-top: 12px; }
.business-file-list article { display: grid; grid-template-columns: 32px minmax(0, 1fr); align-items: center; gap: 9px; padding: 9px 11px; border-radius: 8px; background: #f6f8fa; color: #718095; }
.business-file-list strong, .business-file-list small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.business-file-list strong { color: #3b4b61; font-size: 11px; }
.business-file-list small { margin-top: 2px; color: #8a97a7; font-size: 9px; }
.business-detail-section :deep(.el-timeline) { padding-left: 5px; }
.business-detail-section :deep(.el-timeline-item__content) strong { color: #35465d; font-size: 11px; }
.business-detail-section :deep(.el-timeline-item__content) p, .no-history { margin: 3px 0 0; color: #7b899b; font-size: 10px; }
.business-action-section { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: end; gap: 10px; padding: 14px; border: 1px solid #cfe3df; border-radius: 10px; background: #f2faf8; }
:global(html.dark) .business-drawer-header strong, :global(html.dark) .impact-strip strong, :global(html.dark) .business-detail-section h3, :global(html.dark) .business-file-list strong { color: #dce5ef; }
:global(html.dark) .impact-strip, :global(html.dark) .business-detail-section, :global(html.dark) .business-action-section { border-color: #323b47; background: #171c23; }
:global(html.dark) .business-file-list article { background: #1d242d; }
@media (max-width: 640px) { .impact-strip { grid-template-columns: 1fr 1fr; } .impact-strip > div:nth-child(2) { border-right: 0; } .business-detail-section dl { grid-template-columns: 1fr; } .business-detail-section dl div:first-child { grid-column: auto; } .business-action-section { grid-template-columns: 1fr; } }
</style>
