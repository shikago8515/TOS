<template>
  <div class="agent-execution-detail" aria-label="Agent 执行详情">
    <div v-if="!run" class="agent-execution-panel__empty">
      发送目标后，文件识别、工具调用与执行计划会显示在这里。
    </div>

    <template v-else>
        <section class="agent-execution-section">
          <h3>当前任务</h3>
          <p>{{ run.goal }}</p>
        </section>

        <section v-if="runAttachments.length" class="agent-execution-section">
          <h3>文件分类</h3>
          <article v-for="attachment in runAttachments" :key="attachment.attachmentId" class="agent-file-classification">
            <div>
              <strong>{{ fileBasename(attachment.name) }}</strong>
              <span>{{ documentTypeLabel(attachment.documentType) }}</span>
            </div>
            <small>置信度 {{ confidenceLabel(attachment.confidence) }}</small>
            <span v-if="requiresDecision(attachment)" class="agent-decision-badge">需要决策</span>
            <div v-if="requiresDecision(attachment)" class="agent-decision-actions">
              <button type="button" :disabled="busy" @click="emitMutation('skip-tc-inv')">跳过 TC INV</button>
              <button type="button" :disabled="busy" @click="emitMutation('replace-file')">替换文件</button>
              <button type="button" @click="toggleEvidence(attachment.attachmentId)">查看识别依据</button>
            </div>
            <div v-if="evidenceAttachmentId === attachment.attachmentId" class="agent-evidence">
              <p v-for="evidence in attachment.evidence" :key="evidence">{{ evidence }}</p>
              <p v-for="warning in attachment.warnings" :key="warning">{{ warning }}</p>
            </div>
          </article>
        </section>

        <section v-if="run.toolCalls.length" class="agent-execution-section">
          <h3>工具调用</h3>
          <article v-for="toolCall in run.toolCalls" :key="toolCall.toolCallId" class="agent-tool-call">
            <div><strong>{{ toolCall.toolName }}</strong><span>{{ sideEffectLabel(toolCall.sideEffect) }}</span></div>
            <small>{{ toolStatusLabel(toolCall.status) }}</small>
            <p v-if="observationSummary(toolCall.observation)">{{ observationSummary(toolCall.observation) }}</p>
          </article>
        </section>

        <section v-if="run.plan" class="agent-execution-section">
          <div class="agent-execution-section__heading">
            <h3>冻结计划</h3>
            <span>计划版本 {{ run.plan.planVersion }}</span>
          </div>
          <ol><li v-for="step in run.plan.steps" :key="step">{{ step }}</li></ol>
          <div v-if="planInputNames.length" class="agent-plan-inputs">
            <strong>输入文件</strong>
            <span v-for="name in planInputNames" :key="name">{{ name }}</span>
          </div>
          <div v-if="run.plan.expectedArtifacts.length" class="agent-plan-outputs">
            <strong>预期产物</strong>
            <span v-for="artifact in run.plan.expectedArtifacts" :key="artifact">{{ artifact }}</span>
          </div>
          <p v-for="warning in run.plan.warnings" :key="warning" class="agent-plan-warning">{{ warning }}</p>
        </section>

        <AgentConfirmationCard
          v-if="run.status === 'awaiting_confirmation'"
          :run="run"
          :file-names="planInputNames"
          :can-confirm="Boolean(run.plan) && confirmationReady"
          :busy="busy"
          @confirm="emit('confirm')"
          @cancel="emit('cancel')"
        />

        <section v-if="run.status === 'running'" class="agent-terminal agent-terminal--info" role="status">
          Jessca 发票核对正在执行，请勿重复提交。
          <button type="button" :disabled="busy" @click="emit('cancel')">取消任务</button>
        </section>
        <section v-if="run.status === 'failed'" class="agent-terminal agent-terminal--danger">
          执行未完成。请重新说明目标或补充文件后生成新计划。
        </section>
        <section v-if="run.status === 'interrupted'" class="agent-terminal agent-terminal--warning">
          原执行已中断，必须基于当前材料创建新计划。
          <button type="button" :disabled="busy" @click="emit('replan')">生成恢复计划</button>
        </section>

        <section v-if="run.artifacts.length" class="agent-execution-section">
          <h3>结果产物</h3>
          <article v-for="artifact in run.artifacts" :key="artifact.artifactId" class="agent-artifact">
            <div><strong>{{ fileBasename(artifact.name) }}</strong><small>{{ formatFileSize(artifact.sizeBytes) }}</small></div>
            <a v-if="artifactLinks[artifact.artifactId]" :href="artifactLinks[artifact.artifactId]" :download="fileBasename(artifact.name)">下载结果</a>
            <span v-else-if="artifactLinkErrors.has(artifact.artifactId)">暂时无法生成下载链接。</span>
            <span v-else>正在准备下载…</span>
          </article>
        </section>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'

import { buildAgentArtifactUrl } from '../tosAgentApi'
import type {
  AgentAttachment,
  AgentTaskRun,
  DocumentType,
  JsonObject,
  ToolCallStatus,
  ToolSideEffect,
} from '../tosAgentModel'
import { fileBasename } from '../tosAgentPageController'
import AgentConfirmationCard from './AgentConfirmationCard.vue'

const props = withDefaults(defineProps<{
  run: AgentTaskRun | null
  attachments: readonly AgentAttachment[]
  busy: boolean
  confirmationReady?: boolean
}>(), {
  confirmationReady: false,
})

const emit = defineEmits<{
  confirm: []
  cancel: []
  replan: []
  'skip-tc-inv': []
  'replace-file': []
}>()

const evidenceAttachmentId = ref<string | null>(null)
const artifactLinks = reactive<Record<string, string>>({})
const artifactLinkErrors = reactive(new Set<string>())
let artifactLoadEpoch = 0

const attachmentsById = computed(() => new Map(
  props.attachments.map((attachment) => [attachment.attachmentId, attachment]),
))
const runAttachments = computed(() => (props.run?.attachmentIds ?? []).flatMap((attachmentId) => {
  const attachment = attachmentsById.value.get(attachmentId)
  return attachment ? [attachment] : []
}))
const planInputNames = computed(() => (props.run?.plan?.attachmentIds ?? []).flatMap((attachmentId) => {
  const attachment = attachmentsById.value.get(attachmentId)
  return attachment ? [fileBasename(attachment.name)] : []
}))

watch(
  () => props.run?.artifacts ?? [],
  async (artifacts) => {
    const loadEpoch = ++artifactLoadEpoch
    for (const artifact of artifacts) {
      artifactLinkErrors.delete(artifact.artifactId)
      try {
        const url = await buildAgentArtifactUrl(artifact.artifactId)
        if (loadEpoch === artifactLoadEpoch) artifactLinks[artifact.artifactId] = url
      } catch {
        if (loadEpoch === artifactLoadEpoch) artifactLinkErrors.add(artifact.artifactId)
      }
    }
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  artifactLoadEpoch += 1
  for (const artifactId of Object.keys(artifactLinks)) delete artifactLinks[artifactId]
  artifactLinkErrors.clear()
})

function requiresDecision(attachment: AgentAttachment): boolean {
  return attachment.documentType === 'packing_list' || attachment.documentType === 'unknown'
}

function toggleEvidence(attachmentId: string): void {
  evidenceAttachmentId.value = evidenceAttachmentId.value === attachmentId ? null : attachmentId
}

function emitMutation(action: 'skip-tc-inv' | 'replace-file'): void {
  if (props.busy) return
  if (action === 'skip-tc-inv') emit('skip-tc-inv')
  else emit('replace-file')
}

function documentTypeLabel(documentType: DocumentType): string {
  return {
    invoice: '发票',
    reference: '参考表',
    packing_list: 'Packing List',
    tc_invoice: 'TC INV',
    unknown: '未知类型',
  }[documentType]
}

function confidenceLabel(confidence: number | null): string {
  return confidence === null ? '待识别' : `${Math.round(confidence * 100)}%`
}

function sideEffectLabel(sideEffect: ToolSideEffect): string {
  return sideEffect === 'read_only' ? '只读' : '执行'
}

function toolStatusLabel(status: ToolCallStatus): string {
  return { pending: '等待中', succeeded: '已完成', failed: '失败' }[status]
}

function observationSummary(observation: JsonObject | null): string {
  const summary = observation?.summary
  return typeof summary === 'string' ? summary : ''
}

function formatFileSize(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}
</script>
