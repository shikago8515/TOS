<template>
  <section class="group-members">
    <header class="group-members__head">
      <div class="group-members__title">
        <span class="group-members__icon" aria-hidden="true">
          <ElIcon><UserFilled /></ElIcon>
        </span>
        <div class="group-members__headings">
          <strong>{{ t('sharedGroup.members') }}</strong>
          <span class="group-members__count-badge">
            {{ t('sharedGroup.memberCount', { count: group.members.length }) }}
          </span>
        </div>
      </div>

      <div class="group-members__tools">
        <span v-if="pendingCount > 0" class="pending-chip" :title="t('sharedGroup.cloudPending')">
          <ElIcon><Clock /></ElIcon>
          {{ pendingCount }} {{ t('sharedGroup.cloudPending') }}
        </span>
        <ElInput
          v-model="keyword"
          clearable
          class="member-search"
          :placeholder="t('sharedGroup.memberSearch')"
        >
          <template #prefix><ElIcon><Search /></ElIcon></template>
        </ElInput>
      </div>
    </header>

    <div class="group-members__table-wrap">
      <ElTable
        :data="filteredMembers"
        row-key="userId"
        height="100%"
        :empty-text="t('sharedGroup.noMembers')"
        table-layout="fixed"
        class="custom-members-table"
      >
        <ElTableColumn min-width="220">
          <template #header>{{ t('account.displayName') }}</template>
          <template #default="{ row }">
            <div class="member-identity">
              <AdminUserAvatar
                class="member-identity__avatar"
                :user-id="readMember(row).userId"
                :display-name="readMember(row).displayName"
                :username="readMember(row).username"
                :avatar-updated-at="readMember(row).avatarUpdatedAt"
                :size="36"
              />
              <span class="member-identity__copy">
                <strong :title="readMember(row).displayName">{{ readMember(row).displayName }}</strong>
                <small :title="readMember(row).username">{{ readMember(row).username }}</small>
              </span>
            </div>
          </template>
        </ElTableColumn>

        <ElTableColumn prop="email" :label="t('account.email')" min-width="230" show-overflow-tooltip>
          <template #default="{ row }">
            <span class="member-email" :title="readMember(row).email">{{ readMember(row).email || '—' }}</span>
          </template>
        </ElTableColumn>

        <ElTableColumn :label="t('account.role')" width="132" align="center">
          <template #default="{ row }">
            <span class="role-badge" :class="readMember(row).role === 'OWNER' ? 'is-owner' : 'is-member'">
              <ElIcon>
                <StarFilled v-if="readMember(row).role === 'OWNER'" />
                <User v-else />
              </ElIcon>
              {{ readMember(row).role === 'OWNER' ? t('sharedGroup.owner') : t('sharedGroup.member') }}
            </span>
          </template>
        </ElTableColumn>

        <ElTableColumn :label="t('cloudDrive.title')" width="190" align="center">
          <template #default="{ row }">
            <span class="drive-readiness" :class="{ 'is-ready': readMember(row).cloudDriveReady }">
              <ElIcon>
                <CircleCheck v-if="readMember(row).cloudDriveReady" />
                <Clock v-else />
              </ElIcon>
              {{ readMember(row).cloudDriveReady ? t('sharedGroup.cloudReady') : t('sharedGroup.cloudPending') }}
            </span>
          </template>
        </ElTableColumn>
      </ElTable>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElIcon, ElInput, ElTable, ElTableColumn } from 'element-plus'
import { CircleCheck, Clock, Search, StarFilled, User, UserFilled } from '@element-plus/icons-vue'

import type { IdentityCloudDriveGroup, IdentityCloudDriveGroupMember } from '../../../api/identityAdminApi'
import AdminUserAvatar from '../../../components/AdminUserAvatar.vue'

const props = defineProps<{
  group: IdentityCloudDriveGroup
}>()

const { t } = useI18n()
const keyword = ref('')

const pendingCount = computed(() => props.group.members.filter((member) => !member.cloudDriveReady).length)
const filteredMembers = computed(() => {
  const query = keyword.value.trim().toLocaleLowerCase()
  if (!query) return props.group.members
  return props.group.members.filter((member) => (
    member.displayName.toLocaleLowerCase().includes(query)
    || member.username.toLocaleLowerCase().includes(query)
    || member.email.toLocaleLowerCase().includes(query)
  ))
})

watch(() => props.group.id, () => {
  keyword.value = ''
})

function readMember(value: unknown): IdentityCloudDriveGroupMember {
  return value as IdentityCloudDriveGroupMember
}
</script>

<style scoped>
.group-members {
  min-height: 0;
  display: flex;
  flex: 1;
  flex-direction: column;
  margin-top: 12px;
  overflow: hidden;
  border: 1px solid var(--sg-border, #e2e8f0);
  border-radius: 12px;
  background: var(--sg-surface, #ffffff);
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.04);
}

.group-members__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--sg-border, #e2e8f0);
  background: var(--sg-surface-subtle, #f8fafc);
}

.group-members__title,
.group-members__tools,
.member-identity {
  display: flex;
  align-items: center;
}

.group-members__title { gap: 10px; }

.group-members__icon {
  width: 32px;
  height: 32px;
  flex: 0 0 auto;
  display: grid;
  place-items: center;
  border-radius: 8px;
  background: #eff6ff;
  color: #2563eb;
  font-size: 15px;
}

.group-members__headings {
  display: flex;
  align-items: center;
  gap: 8px;
}

.group-members__headings strong {
  color: var(--sg-ink, #0f172a);
  font-size: 14px;
  font-weight: 700;
}

.group-members__count-badge {
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--sg-surface, #ffffff);
  border: 1px solid var(--sg-border, #e2e8f0);
  color: var(--sg-muted, #64748b);
  font-size: 11px;
  font-weight: 600;
}

.group-members__tools { min-width: 0; gap: 10px; }
.member-search { width: min(240px, 26vw); }

.member-search :deep(.el-input__wrapper) {
  border-radius: 8px;
  background: var(--sg-surface, #ffffff);
  box-shadow: 0 0 0 1px var(--sg-border, #e2e8f0) inset;
  transition: box-shadow 0.18s ease;
}

.member-search :deep(.el-input__wrapper.is-focus) {
  box-shadow: 0 0 0 2px rgba(13, 148, 136, 0.3) inset;
}

.pending-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border: 1px solid #fde68a;
  border-radius: 999px;
  background: #fffbeb;
  color: #d97706;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}

.group-members__table-wrap {
  min-height: 0;
  flex: 1;
  overflow: hidden;
}

.group-members :deep(.el-table) {
  --el-table-border-color: var(--sg-border, #e2e8f0);
  --el-table-header-bg-color: var(--sg-surface-subtle, #f8fafc);
  --el-table-row-hover-bg-color: #f0fdfa;
  --el-table-bg-color: var(--sg-surface, #ffffff);
  --el-table-tr-bg-color: var(--sg-surface, #ffffff);
  --el-fill-color-lighter: var(--sg-surface-subtle, #f8fafc);
  color: var(--sg-ink, #334155);
}

.group-members :deep(.el-table th.el-table__cell) {
  height: 44px;
  color: var(--sg-muted, #475569);
  font-size: 12px;
  font-weight: 700;
}

.group-members :deep(.el-table td.el-table__cell) {
  height: 58px;
  color: var(--sg-ink, #334155);
  font-size: 12px;
}

.member-identity { min-width: 0; gap: 10px; }

.member-identity__avatar {
  flex: 0 0 auto;
  border: 1.5px solid #ffffff;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.08);
}

.member-identity__copy { min-width: 0; }
.member-identity__copy strong,
.member-identity__copy small {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.member-identity__copy strong {
  color: var(--sg-ink, #0f172a);
  font-size: 13px;
  font-weight: 700;
}

.member-identity__copy small {
  margin-top: 2px;
  color: var(--sg-muted, #64748b);
  font-size: 11px;
}

.member-email {
  color: var(--sg-muted, #475569);
  font-size: 12px;
}

.role-badge,
.drive-readiness {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}

.role-badge.is-owner {
  border: 1px solid #fde68a;
  background: #fffbeb;
  color: #b45309;
}

.role-badge.is-member {
  border: 1px solid #bfdbfe;
  background: #eff6ff;
  color: #2563eb;
}

.drive-readiness {
  border: 1px solid #fde68a;
  background: #fffbeb;
  color: #d97706;
}

.drive-readiness.is-ready {
  border-color: #bbf7d0;
  background: #f0fdf4;
  color: #16a34a;
}

@media (max-width: 620px) {
  .group-members__head { align-items: stretch; flex-direction: column; }
  .group-members__tools { align-items: stretch; flex-direction: column; }
  .member-search { width: 100%; }
}
</style>
