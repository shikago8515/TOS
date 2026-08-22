<template>
  <header class="group-overview">
    <div class="group-overview__heading">
      <div class="group-overview__title">
        <span class="group-overview__symbol" aria-hidden="true">
          <ElIcon><Connection /></ElIcon>
        </span>
        <div class="group-overview__info">
          <div class="group-overview__title-row">
            <h3 :title="group.name">{{ group.name }}</h3>
            <span class="status-badge" :class="group.enabled ? 'is-enabled' : 'is-disabled'">
              <ElIcon>
                <CircleCheck v-if="group.enabled" />
                <CircleClose v-else />
              </ElIcon>
              {{ group.enabled ? t('sharedGroup.enabled') : t('sharedGroup.disabled') }}
            </span>
          </div>
          <p v-if="group.description" class="group-overview__desc" :title="group.description">
            {{ group.description }}
          </p>
        </div>
      </div>
      <ElButton class="edit-command" @click="emit('edit')">
        <ElIcon><EditPen /></ElIcon>
        {{ t('sharedGroup.edit') }}
      </ElButton>
    </div>

    <div class="metrics-grid">
      <!-- 群主卡片 -->
      <div class="metric-card metric-card--owner">
        <div class="metric-card__avatar-wrap">
          <AdminUserAvatar
            v-if="owner"
            class="metric-card__avatar"
            :user-id="owner.userId"
            :display-name="owner.displayName"
            :username="owner.username"
            :avatar-updated-at="owner.avatarUpdatedAt"
            :size="38"
          />
          <span v-else class="metric-card__icon"><ElIcon><StarFilled /></ElIcon></span>
          <span class="metric-card__badge-tag" :title="t('sharedGroup.owner')">
            <ElIcon><StarFilled /></ElIcon>
          </span>
        </div>
        <div class="metric-card__content">
          <small class="metric-card__label">{{ t('sharedGroup.owner') }}</small>
          <strong class="metric-card__title">{{ owner?.displayName || '—' }}</strong>
          <span class="metric-card__sub">{{ owner?.username || '—' }}</span>
        </div>
      </div>

      <!-- 群组成员卡片 -->
      <div class="metric-card metric-card--members">
        <div class="metric-card__icon metric-card__icon--sky">
          <ElIcon><UserFilled /></ElIcon>
        </div>
        <div class="metric-card__content">
          <small class="metric-card__label">{{ t('sharedGroup.members') }}</small>
          <div class="metric-card__value-row">
            <strong class="metric-card__num">{{ group.members.length }}</strong>
            <span class="metric-card__unit">{{ t('sharedGroup.memberCount', { count: group.members.length }) }}</span>
          </div>
        </div>
      </div>

      <!-- 共享云盘就绪卡片 -->
      <div class="metric-card metric-card--drive">
        <div class="metric-card__icon metric-card__icon--teal">
          <ElIcon><FolderChecked /></ElIcon>
        </div>
        <div class="metric-card__content">
          <small class="metric-card__label">{{ t('cloudDrive.title') }}</small>
          <div class="metric-card__value-row">
            <strong class="metric-card__num">{{ readyCount }}/{{ group.members.length }}</strong>
            <span class="metric-card__status-text" :class="{ 'is-pending': pendingCount > 0 }">
              {{ pendingCount > 0 ? t('sharedGroup.cloudPending') : t('sharedGroup.cloudReady') }}
            </span>
          </div>
        </div>
        <div class="metric-card__progress">
          <span
            class="readiness-badge"
            :class="{ 'is-complete': readyRate === 100 }"
            :style="{ '--readiness': `${readyRate}%` }"
          >
            {{ readyRate }}%
          </span>
        </div>
      </div>
    </div>
  </header>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElButton, ElIcon } from 'element-plus'
import {
  CircleCheck,
  CircleClose,
  Connection,
  EditPen,
  FolderChecked,
  StarFilled,
  UserFilled,
} from '@element-plus/icons-vue'

import type { IdentityCloudDriveGroup } from '../../../api/identityAdminApi'
import AdminUserAvatar from '../../../components/AdminUserAvatar.vue'

const props = defineProps<{
  group: IdentityCloudDriveGroup
}>()

const emit = defineEmits<{
  edit: []
}>()

const { t } = useI18n()
const owner = computed(() => props.group.members.find((member) => member.role === 'OWNER') ?? null)
const readyCount = computed(() => props.group.members.filter((member) => member.cloudDriveReady).length)
const pendingCount = computed(() => Math.max(0, props.group.members.length - readyCount.value))
const readyRate = computed(() => (
  props.group.members.length > 0
    ? Math.round((readyCount.value / props.group.members.length) * 100)
    : 0
))
</script>

<style scoped>
.group-overview {
  flex: 0 0 auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
  border: 1px solid var(--sg-border, #e2e8f0);
  border-radius: 12px;
  background: var(--sg-surface, #ffffff);
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.04);
}

.group-overview__heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.group-overview__title {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 12px;
}

.group-overview__symbol {
  width: 40px;
  height: 40px;
  flex: 0 0 auto;
  display: grid;
  place-items: center;
  border-radius: 10px;
  background: linear-gradient(135deg, var(--sg-accent-strong, #0d9488), var(--sg-accent, #0f766e));
  color: #fff;
  font-size: 18px;
  box-shadow: 0 4px 10px rgba(15, 118, 110, 0.2);
}

.group-overview__info {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.group-overview__title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.group-overview h3 {
  margin: 0;
  color: var(--sg-ink, #0f172a);
  font-size: 17px;
  font-weight: 700;
  line-height: 1.3;
  letter-spacing: -0.01em;
}

.group-overview__desc {
  max-width: 720px;
  margin: 0;
  overflow: hidden;
  color: var(--sg-muted, #64748b);
  font-size: 12px;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.status-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
}

.status-badge.is-enabled {
  border: 1px solid #bbf7d0;
  background: #f0fdf4;
  color: #16a34a;
}

.status-badge.is-disabled {
  border: 1px solid #e2e8f0;
  background: #f8fafc;
  color: #94a3b8;
}

.edit-command {
  min-height: 32px;
  flex: 0 0 auto;
  margin-left: 0;
  padding: 0 12px;
  border: 1px solid var(--sg-border, #cbd5e1);
  border-radius: 8px;
  background: var(--sg-surface, #ffffff);
  color: var(--sg-ink, #1e293b);
  font-size: 12px;
  font-weight: 600;
  transition: all 0.18s ease;
}

.edit-command:hover {
  border-color: var(--sg-accent-strong, #0d9488);
  background: var(--sg-accent-soft, #f0fdfa);
  color: var(--sg-accent-strong, #0d9488);
  transform: translateY(-1px);
}

.metrics-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  align-items: stretch;
  gap: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--sg-border-subtle, #f1f5f9);
}

.metric-card {
  position: relative;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
  border: 1px solid var(--sg-border, #e2e8f0);
  border-radius: 10px;
  background: var(--sg-surface-subtle, #f8fafc);
  transition: border-color 0.18s ease, background 0.18s ease, transform 0.18s ease, box-shadow 0.18s ease;
}

.metric-card:hover {
  border-color: var(--sg-border-hover, #cbd5e1);
  background: var(--sg-surface, #ffffff);
  box-shadow: 0 4px 12px rgba(15, 23, 42, 0.04);
  transform: translateY(-1px);
}

.metric-card__avatar-wrap {
  position: relative;
  flex: 0 0 auto;
  display: inline-flex;
}

.metric-card__avatar {
  border: 2px solid #ffffff;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.08);
}

.metric-card__badge-tag {
  position: absolute;
  right: -3px;
  bottom: -3px;
  width: 16px;
  height: 16px;
  display: grid;
  place-items: center;
  border: 1.5px solid #ffffff;
  border-radius: 50%;
  background: #f59e0b;
  color: #ffffff;
  font-size: 9px;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.12);
}

.metric-card__icon {
  width: 38px;
  height: 38px;
  flex: 0 0 auto;
  display: grid;
  place-items: center;
  border-radius: 10px;
  font-size: 16px;
}

.metric-card__icon--sky {
  background: #eff6ff;
  color: #2563eb;
}

.metric-card__icon--teal {
  background: #f0fdfa;
  color: #0d9488;
}

.metric-card__content {
  min-width: 0;
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 1px;
}

.metric-card__label {
  overflow: hidden;
  color: var(--sg-muted, #64748b);
  font-size: 11px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.metric-card__title {
  overflow: hidden;
  color: var(--sg-ink, #0f172a);
  font-size: 14px;
  font-weight: 700;
  line-height: 1.3;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.metric-card__sub {
  overflow: hidden;
  color: var(--sg-muted, #64748b);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.metric-card__value-row {
  display: flex;
  align-items: baseline;
  gap: 6px;
}

.metric-card__num {
  color: var(--sg-ink, #0f172a);
  font-size: 18px;
  font-weight: 750;
  line-height: 1.2;
  font-variant-numeric: tabular-nums;
}

.metric-card__unit {
  overflow: hidden;
  color: var(--sg-muted, #64748b);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.metric-card__status-text {
  overflow: hidden;
  color: #16a34a;
  font-size: 11px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.metric-card__status-text.is-pending {
  color: #d97706;
}

.metric-card__progress {
  flex: 0 0 auto;
}

.readiness-badge {
  --readiness: 0%;
  position: relative;
  width: 36px;
  height: 36px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  background:
    radial-gradient(circle at center, var(--sg-surface, #ffffff) 60%, transparent 62%),
    conic-gradient(var(--sg-accent-strong, #0d9488) var(--readiness), #e2e8f0 0);
  color: var(--sg-accent-strong, #0d9488);
  font-size: 10px;
  font-weight: 800;
}

.readiness-badge.is-complete {
  background: #f0fdf4;
  border: 1.5px solid #86efac;
  color: #16a34a;
}

@media (max-width: 1120px) {
  .metrics-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 8px;
  }
}

@media (max-width: 860px) {
  .metrics-grid {
    grid-template-columns: 1fr;
    gap: 8px;
  }
}

@media (max-width: 620px) {
  .group-overview__heading {
    align-items: stretch;
    flex-direction: column;
  }
  .edit-command {
    align-self: flex-start;
  }
}

@media (prefers-reduced-motion: reduce) {
  .metric-card,
  .edit-command {
    transition: none;
  }
}
</style>
