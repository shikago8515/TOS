<template>
  <aside class="group-rail">
    <header class="group-rail__head">
      <div>
        <strong>{{ t('sharedGroup.title') }}</strong>
        <span>{{ t('sharedGroup.total', { count: filteredGroups.length }) }}</span>
      </div>
      <span class="group-rail__members" :title="t('sharedGroup.members')">
        <ElIcon><UserFilled /></ElIcon>
        {{ uniqueMemberCount }}
      </span>
    </header>

    <div class="group-rail__search-wrap">
      <ElInput
        v-model="keyword"
        clearable
        class="group-rail__search"
        :placeholder="t('sharedGroup.searchPlaceholder')"
      >
        <template #prefix><ElIcon><Search /></ElIcon></template>
      </ElInput>
    </div>

    <ElScrollbar class="group-rail__scroll">
      <div class="group-rail__list">
        <button
          v-for="(group, index) in filteredGroups"
          :key="group.id"
          type="button"
          class="group-card"
          :class="{ 'is-active': selectedGroupId === group.id }"
          :style="{ animationDelay: `${Math.min(index, 8) * 35}ms` }"
          @click="emit('select', group.id)"
        >
          <span class="group-card__mark" aria-hidden="true">
            <ElIcon><Connection /></ElIcon>
          </span>
          <span class="group-card__copy">
            <span class="group-card__name-row">
              <strong :title="group.name">{{ group.name }}</strong>
              <span
                class="group-card__status-dot"
                :class="group.enabled ? 'is-enabled' : 'is-disabled'"
                :title="group.enabled ? t('sharedGroup.enabled') : t('sharedGroup.disabled')"
              />
            </span>
            <span class="group-card__meta">
              <span class="group-card__meta-item" :title="t('sharedGroup.members')">
                <ElIcon><User /></ElIcon>{{ group.members.length }}
              </span>
              <span class="group-card__meta-item" :title="t('cloudDrive.title')">
                <ElIcon><FolderChecked /></ElIcon>{{ readyCount(group) }}
              </span>
              <span class="group-card__meta-tag" :class="group.enabled ? 'is-enabled' : 'is-disabled'">
                {{ group.enabled ? t('sharedGroup.enabled') : t('sharedGroup.disabled') }}
              </span>
            </span>
          </span>
          <ElIcon class="group-card__arrow"><ArrowRight /></ElIcon>
        </button>
      </div>

      <div v-if="filteredGroups.length === 0" class="group-rail__empty">
        <ElIcon><Search /></ElIcon>
        <strong>{{ t('sharedGroup.emptyHint') }}</strong>
      </div>
    </ElScrollbar>
  </aside>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElIcon, ElInput, ElScrollbar } from 'element-plus'
import { ArrowRight, Connection, FolderChecked, Search, User, UserFilled } from '@element-plus/icons-vue'

import type { IdentityCloudDriveGroup } from '../../../api/identityAdminApi'

const props = defineProps<{
  groups: IdentityCloudDriveGroup[]
  selectedGroupId: string
}>()

const emit = defineEmits<{
  select: [groupId: string]
}>()

const { t } = useI18n()
const keyword = ref('')

const filteredGroups = computed(() => {
  const query = keyword.value.trim().toLocaleLowerCase()
  if (!query) return props.groups
  return props.groups.filter((group) => (
    group.name.toLocaleLowerCase().includes(query)
    || group.description.toLocaleLowerCase().includes(query)
  ))
})

const uniqueMemberCount = computed(() => new Set(
  props.groups.flatMap((group) => group.members.map((member) => member.userId)),
).size)

watch(filteredGroups, (groups) => {
  if (groups.length > 0 && !groups.some((group) => group.id === props.selectedGroupId)) {
    emit('select', groups[0]?.id ?? '')
  }
})

function readyCount(group: IdentityCloudDriveGroup): number {
  return group.members.filter((member) => member.cloudDriveReady).length
}
</script>

<style scoped>
.group-rail {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--sg-border, #e2e8f0);
  border-radius: 12px;
  background: var(--sg-surface, #ffffff);
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.04);
}

.group-rail__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 14px 10px;
}

.group-rail__head strong,
.group-rail__head span { display: block; }

.group-rail__head strong {
  color: var(--sg-ink, #0f172a);
  font-size: 14px;
  font-weight: 700;
  letter-spacing: -0.01em;
}

.group-rail__head > div > span {
  margin-top: 2px;
  color: var(--sg-muted, #64748b);
  font-size: 11px;
}

.group-rail__members {
  display: inline-flex !important;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border: 1px solid #dbeafe;
  border-radius: 999px;
  background: #eff6ff;
  color: #2563eb;
  font-size: 11px;
  font-weight: 700;
}

.group-rail__search-wrap {
  padding: 0 12px 10px;
}

.group-rail__search {
  width: 100%;
}

.group-rail__search :deep(.el-input__wrapper) {
  border-radius: 8px;
  background: var(--sg-surface-subtle, #f8fafc);
  box-shadow: 0 0 0 1px var(--sg-border, #e2e8f0) inset;
  transition: box-shadow 0.18s ease, background 0.18s ease;
}

.group-rail__search :deep(.el-input__wrapper.is-focus) {
  background: var(--sg-surface, #ffffff);
  box-shadow: 0 0 0 2px rgba(13, 148, 136, 0.3) inset;
}

.group-rail__scroll { min-height: 0; flex: 1; }
.group-rail__list { padding: 2px 10px 14px; }

.group-card {
  position: relative;
  width: 100%;
  min-width: 0;
  display: grid;
  grid-template-columns: 36px minmax(0, 1fr) 14px;
  align-items: center;
  gap: 10px;
  margin: 0 0 8px;
  padding: 10px 10px 10px 12px;
  overflow: hidden;
  border: 1px solid var(--sg-border-subtle, #f1f5f9);
  border-radius: 10px;
  background: var(--sg-surface, #ffffff);
  color: inherit;
  text-align: left;
  cursor: pointer;
  opacity: 0;
  animation: group-card-enter 0.32s cubic-bezier(0.16, 1, 0.3, 1) forwards;
  transition: all 0.18s ease;
}

.group-card::before {
  content: '';
  position: absolute;
  top: 10px;
  bottom: 10px;
  left: 0;
  width: 3.5px;
  border-radius: 0 4px 4px 0;
  background: var(--sg-accent-strong, #0d9488);
  opacity: 0;
  transform: scaleY(0.3);
  transition: opacity 0.18s ease, transform 0.2s cubic-bezier(0.16, 1, 0.3, 1);
}

.group-card:hover {
  border-color: var(--sg-border, #cbd5e1);
  background: var(--sg-surface-subtle, #f8fafc);
  transform: translateY(-1px);
}

.group-card.is-active {
  border-color: #99f6e4;
  background: #f0fdfa;
  box-shadow: 0 4px 12px rgba(13, 148, 136, 0.08);
}

.group-card.is-active::before {
  opacity: 1;
  transform: scaleY(1);
}

.group-card__mark {
  width: 36px;
  height: 36px;
  display: grid;
  place-items: center;
  border-radius: 8px;
  background: var(--sg-surface-subtle, #f1f5f9);
  color: var(--sg-muted, #64748b);
  font-size: 15px;
  transition: all 0.18s ease;
}

.group-card.is-active .group-card__mark {
  background: linear-gradient(135deg, var(--sg-accent-strong, #0d9488), var(--sg-accent, #0f766e));
  color: #ffffff;
  box-shadow: 0 2px 8px rgba(13, 148, 136, 0.25);
  transform: scale(1.02);
}

.group-card__copy { min-width: 0; }

.group-card__name-row,
.group-card__meta {
  display: flex;
  align-items: center;
}

.group-card__name-row {
  min-width: 0;
  justify-content: space-between;
  gap: 6px;
}

.group-card__name-row strong {
  display: block;
  overflow: hidden;
  color: var(--sg-ink, #0f172a);
  font-size: 13px;
  font-weight: 700;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.group-card.is-active .group-card__name-row strong {
  color: var(--sg-accent, #0f766e);
}

.group-card__status-dot {
  width: 6px;
  height: 6px;
  flex: 0 0 auto;
  border-radius: 50%;
}

.group-card__status-dot.is-enabled {
  background: #16a34a;
  box-shadow: 0 0 0 2px rgba(22, 163, 74, 0.15);
}

.group-card__status-dot.is-disabled {
  background: #94a3b8;
}

.group-card__meta {
  gap: 8px;
  margin-top: 5px;
  color: var(--sg-muted, #64748b);
  font-size: 11px;
}

.group-card__meta-item {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.group-card__meta-tag {
  display: inline-block;
  padding: 0 4px;
  border-radius: 4px;
  font-size: 10px;
  font-weight: 600;
  line-height: 16px;
}

.group-card__meta-tag.is-enabled {
  background: #f0fdf4;
  color: #16a34a;
}

.group-card__meta-tag.is-disabled {
  background: #f1f5f9;
  color: #94a3b8;
}

.group-card__arrow {
  color: #94a3b8;
  font-size: 12px;
  opacity: 0;
  transform: translateX(-4px);
  transition: opacity 0.18s ease, transform 0.18s ease;
}

.group-card:hover .group-card__arrow,
.group-card.is-active .group-card__arrow {
  opacity: 1;
  transform: translateX(0);
}

.group-card.is-active .group-card__arrow {
  color: var(--sg-accent-strong, #0d9488);
}

.group-card:focus-visible {
  outline: 2px solid var(--sg-accent-strong, #0d9488);
  outline-offset: 2px;
}

.group-rail__empty {
  min-height: 180px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 24px;
  color: var(--sg-muted, #94a3b8);
}

.group-rail__empty > .el-icon { font-size: 24px; }
.group-rail__empty strong { color: var(--sg-ink, #64748b); font-size: 12px; }

@keyframes group-card-enter {
  from { opacity: 0; transform: translateY(6px); }
  to { opacity: 1; transform: translateY(0); }
}

@media (max-width: 900px) {
  .group-rail { max-height: 300px; }
  .group-rail__list {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }
  .group-card { margin: 0; }
}

@media (max-width: 620px) {
  .group-rail__list { grid-template-columns: 1fr; }
}

@media (prefers-reduced-motion: reduce) {
  .group-card { opacity: 1; animation: none; transition: none; }
  .group-card::before,
  .group-card__mark,
  .group-card__arrow { transition: none; }
}
</style>
