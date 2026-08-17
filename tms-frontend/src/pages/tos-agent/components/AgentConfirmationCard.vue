<template>
  <section class="agent-confirmation" aria-labelledby="agent-confirmation-title">
    <div class="agent-confirmation__heading">
      <span aria-hidden="true">✓</span>
      <div>
        <h3 id="agent-confirmation-title">确认冻结计划</h3>
        <p>确认后会调用 Jessca 发票核对并生成结果。</p>
      </div>
    </div>

    <dl class="agent-confirmation__summary">
      <div>
        <dt>执行工具</dt>
        <dd>{{ run.plan?.toolName ?? '等待计划' }}</dd>
      </div>
      <div>
        <dt>计划版本</dt>
        <dd>{{ run.planVersion }}</dd>
      </div>
    </dl>

    <div v-if="fileNames.length" class="agent-confirmation__group">
      <h4>输入文件</h4>
      <ul><li v-for="name in fileNames" :key="name">{{ name }}</li></ul>
    </div>
    <div v-if="run.plan?.steps.length" class="agent-confirmation__group">
      <h4>执行步骤</h4>
      <ol><li v-for="step in run.plan.steps" :key="step">{{ step }}</li></ol>
    </div>
    <div v-if="run.plan?.expectedArtifacts.length" class="agent-confirmation__group">
      <h4>预期产物</h4>
      <ul><li v-for="artifact in run.plan.expectedArtifacts" :key="artifact">{{ artifact }}</li></ul>
    </div>
    <div v-if="run.plan?.warnings.length" class="agent-confirmation__warning">
      <strong>执行前请留意</strong>
      <ul><li v-for="warning in run.plan.warnings" :key="warning">{{ warning }}</li></ul>
    </div>

    <div class="agent-confirmation__actions">
      <button
        type="button"
        aria-label="取消当前 Agent 任务"
        :disabled="actionDisabled"
        @click="perform('cancel')"
      >取消任务</button>
      <button
        class="agent-confirmation__confirm"
        type="button"
        aria-label="确认执行冻结计划"
        :disabled="actionDisabled || !canConfirm"
        @click="perform('confirm')"
      >{{ busy ? '处理中…' : '确认执行' }}</button>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'

import type { AgentTaskRun } from '../tosAgentModel'

const props = defineProps<{
  run: AgentTaskRun
  fileNames: readonly string[]
  canConfirm: boolean
  busy: boolean
}>()

const emit = defineEmits<{
  confirm: []
  cancel: []
}>()

const actionLocked = ref(false)
const actionDisabled = computed(() => props.busy || actionLocked.value)

watch(() => props.busy, (busy, previousBusy) => {
  if (previousBusy && !busy) actionLocked.value = false
})

function perform(action: 'confirm' | 'cancel'): void {
  if (actionDisabled.value || (action === 'confirm' && !props.canConfirm)) return
  actionLocked.value = true
  if (action === 'confirm') emit('confirm')
  else emit('cancel')
}
</script>
