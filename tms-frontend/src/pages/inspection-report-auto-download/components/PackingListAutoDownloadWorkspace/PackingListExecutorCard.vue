<template>
  <section class="pad-dock-card">
    <div class="pad-dock-card__head">
      <AppIcon name="server" />
      <span>{{ text('执行器控制') }}</span>
      <span class="pad-dock-dot" :class="{ 'pad-dock-dot--ok': executorReady }" />
    </div>

    <div class="pad-dock-card__body">
      <div class="sa-btn-grid">
        <button class="sa-btn sa-btn--pri" type="button" :disabled="!canLaunch" @click="emit('start')">
          <AppIcon name="play-circle" />
          {{ launching ? text('启动中...') : text('启动') }}
        </button>
        <button class="sa-btn sa-btn--danger-soft" type="button" :disabled="!canStop" @click="emit('stop')">
          <AppIcon name="stop-circle" />
          {{ text('停止') }}
        </button>
      </div>

      <div class="sa-btn-grid">
        <button class="sa-btn sa-btn--soft" type="button" :disabled="refreshing" @click="emit('refresh')">
          <AppIcon name="refresh-cw" :class="{ 'pad-spin': refreshing }" />
          {{ text('刷新') }}
        </button>
        <button class="sa-btn sa-btn--soft" type="button" @click="emit('log')">
          <AppIcon name="terminal" />
          {{ text('日志') }}
        </button>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { useAppLanguage } from '../../../../shared/i18n/appLanguage'
import AppIcon from '../../../../shared/ui/AppIcon.vue'

defineProps<{
  canLaunch: boolean
  canStop: boolean
  executorReady: boolean
  launching: boolean
  refreshing: boolean
}>()

const emit = defineEmits<{
  log: []
  refresh: []
  start: []
  stop: []
}>()

const { text } = useAppLanguage()
</script>

<style scoped lang="scss">
.pad-dock-card__head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  padding: 0 14px;
  border-bottom: 1px solid #f1f5f9;
  color: var(--ink);
  font-size: 12px;
  font-weight: 800;
}

.pad-dock-card__head :deep(.app-icon) {
  width: 15px;
  height: 15px;
  color: var(--teal);
}

.pad-dock-card__body {
  padding: 12px;
}

.pad-dock-dot {
  width: 7px;
  height: 7px;
  margin-left: auto;
  border-radius: 50%;
  background: #cbd5e1;
}

.pad-dock-dot--ok {
  background: var(--teal);
  box-shadow: 0 0 0 3px rgba(13, 148, 136, .12);
}

.sa-btn-grid {
  display: flex;
  gap: 8px;
  margin-bottom: 8px;
}

.sa-btn-grid:last-child {
  margin-bottom: 0;
}

.sa-btn-grid .sa-btn {
  display: inline-flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-width: 0;
  min-height: 32px;
  height: auto;
  padding: 6px 8px;
  border: 1px solid var(--line);
  border-radius: 10px;
  color: #4b5563;
  background: #fff;
  font: inherit;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.2;
  text-align: center;
  white-space: normal;
  cursor: pointer;
  transition: all .2s cubic-bezier(.22, 1, .36, 1);
}

.sa-btn-grid .sa-btn :deep(.app-icon) {
  flex-shrink: 0;
  width: 13px;
  height: 13px;
}

.sa-btn-grid .sa-btn:hover:not(:disabled) {
  transform: translateY(-1px);
}

.sa-btn-grid .sa-btn:disabled {
  cursor: not-allowed;
  opacity: .35;
}

.sa-btn--pri {
  color: #fff !important;
  border-color: transparent !important;
  background: linear-gradient(135deg, var(--teal), var(--teal-dark)) !important;
  box-shadow: 0 2px 10px rgba(13, 148, 136, .2);
}

.sa-btn--pri:hover:not(:disabled) {
  box-shadow: 0 4px 16px rgba(13, 148, 136, .28);
  filter: brightness(1.04);
}

.sa-btn--danger-soft {
  color: #ef4444 !important;
  border-color: transparent !important;
  background: #fef2f2 !important;
}

.sa-btn--danger-soft:hover:not(:disabled) {
  background: #fee2e2 !important;
}

.sa-btn--soft {
  color: var(--teal-dark) !important;
  border-color: transparent !important;
  background: var(--teal-soft) !important;
}

.sa-btn--soft:hover:not(:disabled) {
  background: #ccfbf1 !important;
}
</style>
