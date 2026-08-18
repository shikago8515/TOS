<template>
  <ElDialog
    :model-value="open"
    :title="title"
    width="min(440px, 92vw)"
    append-to-body
    destroy-on-close
    @update:model-value="emit('update:open', $event)"
  >
    <ElForm label-position="top" @submit.prevent>
      <ElFormItem v-if="kind === 'verify-passed'" :label="t('runMonitor.knowledgeRunReference')" required>
        <ElInput v-model="runReference" maxlength="128" :placeholder="t('runMonitor.knowledgeRunReferencePlaceholder')" />
      </ElFormItem>
      <ElFormItem v-if="kind === 'supersede'" :label="t('runMonitor.knowledgeReplacement')" required>
        <ElInput v-model="supersededByItemId" maxlength="128" :placeholder="t('runMonitor.knowledgeReplacementPlaceholder')" />
      </ElFormItem>
      <ElFormItem :label="t('runMonitor.knowledgeReason')" required>
        <ElInput
          v-model="reason"
          type="textarea"
          :rows="3"
          maxlength="1000"
          show-word-limit
          :placeholder="t('runMonitor.knowledgeReasonPlaceholder')"
        />
      </ElFormItem>
      <ElAlert v-if="errorMessage" :title="errorMessage" type="error" :closable="false" show-icon />
      <ElAlert v-if="validationError" :title="validationError" type="warning" :closable="false" show-icon />
    </ElForm>
    <template #footer>
      <ElButton :disabled="loading" @click="emit('update:open', false)">{{ t('runMonitor.knowledgeCancel') }}</ElButton>
      <ElButton :type="dangerous ? 'danger' : 'primary'" :loading="loading" @click="confirm">
        {{ actionLabel }}
      </ElButton>
    </template>
  </ElDialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElAlert, ElButton, ElDialog, ElForm, ElFormItem, ElInput } from 'element-plus'

import type { KnowledgeActionInput, KnowledgeActionKind } from '../knowledgeTypes'

const props = withDefaults(defineProps<{
  open: boolean
  kind: KnowledgeActionKind | null
  loading?: boolean
  errorMessage?: string
}>(), { loading: false, errorMessage: '' })
const emit = defineEmits<{
  'update:open': [open: boolean]
  confirm: [input: KnowledgeActionInput]
}>()
const { t } = useI18n()
const reason = ref('')
const runReference = ref('')
const supersededByItemId = ref('')
const validationError = ref('')
const dangerous = computed(() => (
  props.kind === 'reject'
  || props.kind === 'verify-failed'
  || props.kind === 'stale'
  || props.kind === 'supersede'
))
const actionLabel = computed(() => props.kind ? t(`runMonitor.knowledgeAction_${props.kind.replace('-', '_')}`) : '')
const title = computed(() => actionLabel.value)

watch(() => props.open, (open) => {
  if (!open) return
  reason.value = ''
  runReference.value = ''
  supersededByItemId.value = ''
  validationError.value = ''
})

function confirm(): void {
  if (!props.kind) return
  const normalizedReason = reason.value.trim()
  if (!normalizedReason) {
    validationError.value = t('runMonitor.knowledgeReasonRequired')
    return
  }
  if (props.kind === 'verify-passed' && !runReference.value.trim()) {
    validationError.value = t('runMonitor.knowledgeRunReferenceRequired')
    return
  }
  if (props.kind === 'supersede' && !supersededByItemId.value.trim()) {
    validationError.value = t('runMonitor.knowledgeReplacementRequired')
    return
  }
  validationError.value = ''
  emit('confirm', {
    kind: props.kind,
    reason: normalizedReason,
    runReference: runReference.value.trim(),
    supersededByItemId: supersededByItemId.value.trim(),
  })
}
</script>
