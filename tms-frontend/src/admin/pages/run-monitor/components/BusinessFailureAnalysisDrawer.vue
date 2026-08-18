<template>
  <ElDrawer v-model="open" size="min(720px, 92vw)" destroy-on-close class="business-analysis-drawer">
    <template #header>
      <div class="drawer-heading">
        <span><ElIcon><DataAnalysis /></ElIcon></span>
        <div><small>技术分析</small><strong>{{ job?.module || '分析详情' }}</strong></div>
        <ElTag v-if="job" :type="stateTone(job)" effect="light">{{ stateLabel(job) }}</ElTag>
      </div>
    </template>

    <div v-loading="loading" class="drawer-body">
      <template v-if="job">
        <section class="read-only-banner">
          <ElIcon><Lock /></ElIcon>
          <div>
            <strong>{{ permissionTitle(job) }}</strong>
            <p>{{ permissionDescription(job) }}</p>
          </div>
        </section>

        <section class="detail-section">
          <header><strong>问题概况</strong><span>{{ formatDate(job.createdAt) }}</span></header>
          <p>{{ job.cloudAnalysis.summary || job.failureEvidence.message || '业务模块运行失败' }}</p>
          <dl>
            <div><dt>业务模块</dt><dd>{{ job.module || '-' }}</dd></div>
            <div><dt>失败步骤</dt><dd>{{ job.failureEvidence.failedStep || '-' }}</dd></div>
            <div><dt>问题类型</dt><dd>{{ job.failureEvidence.errorType || '-' }}</dd></div>
            <div><dt>处理进度</dt><dd>{{ stateLabel(job) }}</dd></div>
          </dl>
        </section>

        <section class="detail-section">
          <header><strong>分析文件</strong><span>{{ job.evidenceFiles.length }} 个</span></header>
          <div v-if="job.evidenceFiles.length" class="file-list">
            <article v-for="file in job.evidenceFiles" :key="file.fileId">
              <span><ElIcon><Document /></ElIcon></span>
              <div><strong>{{ file.fileName || file.fileId }}</strong><small>{{ fileRole(file.role) }} · {{ fileSize(file.size) }}</small></div>
              <ElTag size="small" effect="plain">只读</ElTag>
            </article>
          </div>
          <ElEmpty v-else description="本次运行没有上传或结果文件" :image-size="48" />
        </section>

        <section class="detail-section">
          <header><strong>云端初步分析</strong><span>第一阶段</span></header>
          <p>{{ job.cloudAnalysis.rootCause || job.cloudAnalysis.summary || '-' }}</p>
        </section>

        <details v-if="job.failureEvidence.diagnosticEvidence.length" class="diagnostic-details">
          <summary>查看小助手错误记录（{{ job.failureEvidence.diagnosticEvidence.length }} 条）</summary>
          <div class="diagnostic-list">
            <code v-for="(line, index) in job.failureEvidence.diagnosticEvidence" :key="`${index}:${line}`">{{ line }}</code>
          </div>
        </details>

        <section class="detail-section local-result">
          <header><strong>LuenThai Agent 只读复核</strong><span>批准前阶段</span></header>
          <template v-if="reviewResult(job)">
            <p>{{ reviewResult(job)?.summary }}</p>
            <blockquote v-if="reviewResult(job)?.proposal.summary">{{ reviewResult(job)?.proposal.summary }}</blockquote>
            <div v-if="reviewResult(job)?.sourceRefs.length" class="source-list">
              <code v-for="reference in (reviewResult(job)?.sourceRefs || [])" :key="`${reference.repoAlias}:${reference.relativePath}:${reference.startLine}`">
                {{ reference.repoAlias }}:{{ reference.relativePath }}:{{ reference.startLine }}
              </code>
            </div>
          </template>
          <ElEmpty v-else :description="waitingText(job)" :image-size="52" />
        </section>

        <section v-if="job.reviewStatus === 'approved_for_change'" class="detail-section execution-result">
          <header><strong>本机修改与验证</strong><span>你已批准</span></header>
          <template v-if="executionResult(job)">
            <p>{{ executionResult(job)?.changeSummary || executionResult(job)?.summary }}</p>
            <div class="verification-line" :data-passed="executionResult(job)?.verificationPassed">
              <ElIcon><DocumentChecked /></ElIcon>
              <span>{{ executionResult(job)?.verificationSummary || '未取得验证结果' }}</span>
            </div>
          </template>
          <p v-else>{{ job.status === 'leased' ? 'LuenThai Agent 正在受限工具环境中修改并验证。' : '等待 LuenThai Agent 领取已批准的本机修改任务。' }}</p>
        </section>

        <section v-if="job.reviewStatus === 'pending'" class="review-box">
          <div><strong>等待你的明确批准</strong><p>批准后本机 Agent 只能修改只读复核中明确列出的源码文件；确认前始终只有读取权限。</p></div>
          <div>
            <ElButton :loading="actionLoading" @click="emit('review', 'dismiss')">无需修改，归档</ElButton>
            <ElButton type="primary" :loading="actionLoading" @click="emit('review', 'approve_change')">批准本机修改与验证</ElButton>
          </div>
        </section>
        <section v-else-if="job.reviewStatus === 'approved_for_change' || job.reviewStatus === 'dismissed'" class="review-record">
          <ElIcon><DocumentChecked /></ElIcon>
          <div><strong>{{ job.reviewStatus === 'approved_for_change' ? '已批准本机修改任务' : '已归档，无需修改' }}</strong><p>{{ job.reviewedByName || '管理员' }} · {{ formatDate(job.reviewedAt) }}</p></div>
        </section>
        <div v-if="job.status === 'failed'" class="retry-row">
          <ElButton type="primary" :loading="actionLoading" @click="emit('retry')">重新排队分析</ElButton>
        </div>
      </template>
    </div>
  </ElDrawer>
</template>

<script setup lang="ts">
import { ElButton, ElDrawer, ElEmpty, ElIcon, ElTag } from 'element-plus'
import { DataAnalysis, Document, DocumentChecked, Lock } from '@element-plus/icons-vue'

import type { SourceInvestigationJob, SourceInvestigationResult } from '../sourceInvestigationTypes'

withDefaults(defineProps<{ job: SourceInvestigationJob | null; loading?: boolean; actionLoading?: boolean }>(), {
  loading: false,
  actionLoading: false,
})
const emit = defineEmits<{ review: [decision: 'approve_change' | 'dismiss']; retry: [] }>()
const open = defineModel<boolean>({ required: true })

function stateLabel(job: SourceInvestigationJob): string {
  if (job.status === 'queued') return job.executionAuthorization === 'approved_change' ? '等待本机修改' : '等待 Agent'
  if (job.status === 'leased') return job.executionAuthorization === 'approved_change' ? '正在本机修改' : '正在分析'
  if (job.status === 'failed') return '分析失败'
  if (job.reviewStatus === 'pending') return '待我评审'
  if (job.reviewStatus === 'approved_for_change') return '已同意修改'
  if (job.reviewStatus === 'dismissed') return '已归档'
  return '已完成'
}
function reviewResult(job: SourceInvestigationJob): SourceInvestigationResult | null {
  if (job.reviewResult) return job.reviewResult
  return job.result?.resultMode === 'execution' ? null : job.result
}
function executionResult(job: SourceInvestigationJob): SourceInvestigationResult | null {
  return job.result?.resultMode === 'execution' ? job.result : null
}
function permissionTitle(job: SourceInvestigationJob): string {
  if (executionResult(job)) return '本机修改阶段已执行'
  if (job.reviewStatus === 'approved_for_change') return '已获得你的本机修改授权'
  return '当前只有只读分析权限'
}
function permissionDescription(job: SourceInvestigationJob): string {
  if (executionResult(job)) return '执行过程只允许写入本次批准的文件清单；Git、删除、上传和部署均未开放。'
  if (job.reviewStatus === 'approved_for_change') return 'Agent 只能修改只读复核中列出的源码文件并运行白名单验证，不能执行 Git、删除或部署。'
  return '确认批准前，LuenThai Agent 没有写文件、终端、Git 或部署能力。'
}
function stateTone(job: SourceInvestigationJob): 'success' | 'warning' | 'danger' | 'info' | 'primary' {
  if (job.status === 'failed') return 'danger'
  if (job.status === 'leased') return 'primary'
  if (job.status === 'queued' || job.reviewStatus === 'pending') return 'warning'
  if (job.reviewStatus === 'approved_for_change') return 'success'
  return 'info'
}
function fileRole(role: string): string {
  if (role === 'source_excel') return '上传文件'
  if (role === 'result_excel') return '结果文件'
  if (role === 'result_json') return '结果数据'
  if (role.includes('log')) return '运行日志'
  return '分析资料'
}
function fileSize(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}
function waitingText(job: SourceInvestigationJob): string {
  if (job.status === 'queued') return '等待 LuenThai Agent 上线领取'
  if (job.status === 'leased') return 'LuenThai Agent 正在分析'
  if (job.status === 'failed') return job.error || '本次分析失败'
  return '暂无本机分析结论'
}
function formatDate(value: string): string {
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return '-'
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(timestamp)
}
</script>

<style scoped>
.drawer-heading { display: flex; width: 100%; align-items: center; gap: 10px; }
.drawer-heading > span { display: grid; width: 38px; height: 38px; place-items: center; border-radius: 10px; background: #e8f6f3; color: #087f79; font-size: 18px; }
.drawer-heading > div { flex: 1; min-width: 0; }
.drawer-heading small, .drawer-heading strong { display: block; }
.drawer-heading small { color: #8895a5; font-size: 10px; }
.drawer-heading strong { margin-top: 2px; color: #27384e; font-size: 15px; }
.drawer-body { display: grid; gap: 13px; padding: 0 2px 24px; }
.read-only-banner { display: flex; align-items: center; gap: 10px; padding: 11px 13px; border: 1px solid #bedbd6; border-radius: 10px; background: #eff9f7; color: #2f716b; }
.read-only-banner > .el-icon { font-size: 19px; }
.read-only-banner strong, .read-only-banner p { display: block; margin: 0; }
.read-only-banner strong { font-size: 12px; }
.read-only-banner p { margin-top: 2px; color: #63847f; font-size: 10px; }
.detail-section { padding: 14px; border: 1px solid #dfe7ec; border-radius: 11px; background: #fff; }
.detail-section > header { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 10px; }
.detail-section > header strong { color: #304057; font-size: 12px; }
.detail-section > header span { color: #8b97a7; font-size: 10px; }
.detail-section > p { margin: 0; color: #5b6c81; font-size: 11px; line-height: 1.75; white-space: pre-wrap; overflow-wrap: anywhere; }
.detail-section dl { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1px; margin: 12px 0 0; overflow: hidden; border: 1px solid #e5eaee; border-radius: 8px; background: #e5eaee; }
.detail-section dl > div { padding: 9px 10px; background: #f8fafb; }
.detail-section dt { color: #8b97a7; font-size: 9px; }
.detail-section dd { margin: 4px 0 0; color: #43546b; font-size: 10.5px; overflow-wrap: anywhere; }
.file-list { display: grid; gap: 7px; }
.file-list article { display: flex; align-items: center; gap: 9px; padding: 9px 10px; border: 1px solid #e3e9ed; border-radius: 8px; background: #fafcfd; }
.file-list article > span { display: grid; width: 30px; height: 30px; place-items: center; border-radius: 7px; background: #eef4fb; color: #4b76a8; }
.file-list article > div { flex: 1; min-width: 0; }
.file-list strong, .file-list small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.file-list strong { color: #405169; font-size: 10.5px; }
.file-list small { margin-top: 3px; color: #8a97a7; font-size: 9px; }
.local-result { border-color: #cfe0dc; background: #fbfefd; }
.execution-result { border-color: #c8ddd8; background: #f3faf8; }
.verification-line { display: flex; align-items: flex-start; gap: 7px; margin-top: 10px; padding: 9px 10px; border-radius: 7px; background: #fff4e8; color: #a46620; font-size: 10.5px; line-height: 1.6; }
.verification-line[data-passed="true"] { background: #eaf8f3; color: #167966; }
.local-result blockquote { margin: 10px 0 0; padding: 9px 11px; border-left: 3px solid #d2a34b; border-radius: 0 7px 7px 0; background: #fff8eb; color: #6f5a32; font-size: 10.5px; line-height: 1.7; }
.source-list { display: grid; gap: 6px; margin-top: 10px; }
.source-list code { padding: 7px 9px; border-radius: 6px; background: #edf6f4; color: #176e68; font-size: 9.5px; overflow-wrap: anywhere; }
.diagnostic-details { padding: 11px 14px; border: 1px solid #dfe7ec; border-radius: 9px; background: #fafcfd; }
.diagnostic-details summary { cursor: pointer; color: #66778c; font-size: 10.5px; font-weight: 700; }
.diagnostic-list { display: grid; max-height: 260px; gap: 2px; overflow: auto; padding: 8px; border-radius: 7px; background: #17212b; }
.diagnostic-details[open] .diagnostic-list { margin-top: 9px; }
.diagnostic-list code { color: #c8d6e3; font: 9.5px/1.65 "Cascadia Code", Consolas, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
.review-box, .review-record { display: flex; align-items: center; justify-content: space-between; gap: 14px; padding: 14px; border: 1px solid #e4c77d; border-radius: 11px; background: #fffaf0; }
.review-box strong, .review-box p, .review-record strong, .review-record p { display: block; margin: 0; }
.review-box strong, .review-record strong { color: #5f4d2b; font-size: 12px; }
.review-box p, .review-record p { margin-top: 3px; color: #8a7550; font-size: 10px; }
.review-box > div:last-child { display: flex; gap: 8px; flex: 0 0 auto; }
.review-record { justify-content: flex-start; border-color: #cae1db; background: #f1f9f7; }
.review-record > .el-icon { color: #17877e; font-size: 19px; }
.retry-row { display: flex; justify-content: flex-end; }
:global(html.dark) .drawer-heading strong { color: #dce5ef; }
:global(html.dark) .detail-section { border-color: #323b47; background: #171c23; }
:global(html.dark) .detail-section > header strong { color: #dce5ef; }
:global(html.dark) .detail-section dl { border-color: #323b47; background: #323b47; }
:global(html.dark) .detail-section dl > div, :global(html.dark) .file-list article { background: #1d242d; }
@media (max-width: 620px) { .detail-section dl { grid-template-columns: 1fr; } .review-box { align-items: stretch; flex-direction: column; } .review-box > div:last-child { flex-direction: column; } }
</style>
