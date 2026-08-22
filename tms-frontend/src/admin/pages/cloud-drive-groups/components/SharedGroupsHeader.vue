<template>
  <header class="groups-header">
    <div class="groups-header__identity">
      <span class="groups-header__icon" aria-hidden="true">
        <ElIcon><Share /></ElIcon>
      </span>
      <div class="groups-header__text-block">
        <h2>{{ t('sharedGroup.title') }}</h2>
        <div class="groups-header__signals" aria-live="polite">
          <span class="signal-chip signal-chip--enabled">
            <i aria-hidden="true" />
            {{ enabledCount }} {{ t('sharedGroup.enabled') }}
          </span>
          <span class="signal-chip signal-chip--total">
            {{ t('sharedGroup.total', { count: groups.length }) }}
          </span>
        </div>
      </div>
    </div>

    <div class="groups-header__actions">
      <ElTooltip :content="t('sharedGroup.refresh')" placement="bottom">
        <ElButton
          circle
          class="icon-command"
          :loading="loading"
          :aria-label="t('sharedGroup.refresh')"
          @click="emit('refresh')"
        >
          <ElIcon><RefreshRight /></ElIcon>
        </ElButton>
      </ElTooltip>
      <ElButton type="primary" class="primary-command" @click="emit('create')">
        <ElIcon><Plus /></ElIcon>
        {{ t('sharedGroup.create') }}
      </ElButton>
    </div>
  </header>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElButton, ElIcon, ElTooltip } from 'element-plus'
import { Plus, RefreshRight, Share } from '@element-plus/icons-vue'

import type { IdentityCloudDriveGroup } from '../../../api/identityAdminApi'

const props = defineProps<{
  groups: IdentityCloudDriveGroup[]
  loading: boolean
}>()

const emit = defineEmits<{
  refresh: []
  create: []
}>()

const { t } = useI18n()
const enabledCount = computed(() => props.groups.filter((group) => group.enabled).length)
</script>

<style scoped>
.groups-header {
  min-width: 0;
  min-height: 56px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 16px;
  border: 1px solid var(--sg-border, #e2e8f0);
  border-radius: 12px;
  background: var(--sg-surface, #ffffff);
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.04);
  animation: groups-header-enter 0.35s cubic-bezier(0.16, 1, 0.3, 1) both;
}

.groups-header__identity,
.groups-header__actions,
.groups-header__signals {
  display: flex;
  align-items: center;
}

.groups-header__identity {
  min-width: 0;
  gap: 12px;
}

.groups-header__icon {
  width: 38px;
  height: 38px;
  flex: 0 0 auto;
  display: grid;
  place-items: center;
  border-radius: 10px;
  background: linear-gradient(135deg, var(--sg-accent-strong, #0d9488), var(--sg-accent, #0f766e));
  color: #ffffff;
  font-size: 17px;
  box-shadow: 0 3px 8px rgba(15, 118, 110, 0.2);
}

.groups-header__text-block {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.groups-header h2 {
  margin: 0;
  color: var(--sg-ink, #0f172a);
  font-size: 16px;
  font-weight: 750;
  line-height: 1.2;
  letter-spacing: -0.01em;
}

.groups-header__signals {
  gap: 8px;
  margin-top: 1px;
}

.signal-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
}

.signal-chip--enabled {
  background: #f0fdf4;
  border: 1px solid #bbf7d0;
  color: #16a34a;
}

.signal-chip--enabled i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #16a34a;
  box-shadow: 0 0 0 2px rgba(22, 163, 74, 0.2);
}

.signal-chip--total {
  background: var(--sg-surface-subtle, #f8fafc);
  border: 1px solid var(--sg-border, #e2e8f0);
  color: var(--sg-muted, #64748b);
}

.groups-header__actions { gap: 8px; }

.icon-command,
.primary-command {
  margin-left: 0;
  font-weight: 600;
  transition: all 0.18s ease;
}

.icon-command {
  width: 32px;
  height: 32px;
  border: 1px solid var(--sg-border, #cbd5e1);
  background: var(--sg-surface, #ffffff);
  color: var(--sg-muted, #64748b);
}

.icon-command:hover {
  border-color: var(--sg-accent-strong, #0d9488);
  background: var(--sg-accent-soft, #f0fdfa);
  color: var(--sg-accent-strong, #0d9488);
  transform: translateY(-1px);
}

.primary-command {
  min-height: 32px;
  padding: 0 14px;
  border-color: var(--sg-accent-strong, #0d9488);
  border-radius: 8px;
  background: var(--sg-accent-strong, #0d9488);
  box-shadow: 0 2px 6px rgba(13, 148, 136, 0.2);
  font-size: 12px;
}

.primary-command:hover {
  background: var(--sg-accent, #0f766e);
  border-color: var(--sg-accent, #0f766e);
  box-shadow: 0 4px 10px rgba(15, 118, 110, 0.3);
  transform: translateY(-1px);
}

.icon-command:focus-visible,
.primary-command:focus-visible {
  outline: 2px solid var(--sg-accent-strong, #0d9488);
  outline-offset: 2px;
}

@keyframes groups-header-enter {
  from { opacity: 0; transform: translateY(6px); }
  to { opacity: 1; transform: translateY(0); }
}

@media (max-width: 620px) {
  .groups-header { min-height: 0; align-items: flex-end; padding: 10px 12px; }
}

@media (prefers-reduced-motion: reduce) {
  .groups-header { animation: none; }
  .icon-command,
  .primary-command { transition: none; }
}
</style>
