<template>
  <div class="pad-card__footer">
    <button class="pad-btn pad-btn--run" type="button" :disabled="!canRun" @click="emit('run')">
      <AppIcon :name="sending ? 'loader' : 'download-cloud'" :class="{ 'pad-spin': sending }" />
      {{ sending ? text('执行中...') : text(runButtonText) }}
    </button>
  </div>
</template>

<script setup lang="ts">
import { useAppLanguage } from '../../../../shared/i18n/appLanguage'
import AppIcon from '../../../../shared/ui/AppIcon.vue'

defineProps<{
  canRun: boolean
  runButtonText: string
  sending: boolean
}>()

const emit = defineEmits<{
  run: []
}>()

const { text } = useAppLanguage()
</script>

<style scoped>
.pad-btn--run {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  gap: 7px;
  width: 100%;
  min-width: 0;
  min-height: 38px;
  padding: 0 16px;
  border: 1px solid var(--teal);
  border-radius: 10px;
  color: #fff;
  background: var(--teal);
  box-shadow: 0 3px 9px rgba(15, 118, 110, .2);
  font: inherit;
  font-size: 13px;
  font-weight: 750;
  cursor: pointer;
}

.pad-btn--run:hover:not(:disabled) {
  border-color: var(--teal-dark);
  background: var(--teal-dark);
}

.pad-btn--run:disabled {
  cursor: not-allowed;
  opacity: .7;
}

@media (max-width: 680px) {
  .pad-card__footer {
    align-items: stretch;
    flex-direction: column;
  }

}
</style>
