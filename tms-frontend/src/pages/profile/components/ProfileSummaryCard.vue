<template>
  <section class="profile-summary" aria-labelledby="profile-summary-name">
    <div class="profile-summary__avatar-picker">
      <input
        ref="avatarInput"
        class="profile-summary__avatar-input"
        type="file"
        :accept="avatarFileAccept"
        tabindex="-1"
        aria-hidden="true"
        @change="handleAvatarSelection"
      />
      <button
        class="profile-summary__avatar-action"
        type="button"
        aria-label="设置头像"
        title="设置头像"
        :disabled="saving"
        @click="openFilePicker"
      >
        <UserAvatar
          class="profile-summary__avatar"
          :user-id="profile.id"
          :display-name="profile.displayName"
          :username="profile.username"
          :size="112"
          show-status
        />
        <span class="profile-summary__avatar-overlay" aria-hidden="true">
          <ElIcon><Loading v-if="saving" class="is-loading" /><CameraFilled v-else /></ElIcon>
          {{ saving ? '正在上传' : '设置头像' }}
        </span>
      </button>
    </div>

    <div class="profile-summary__identity">
      <h2 id="profile-summary-name">{{ profile.displayName }}</h2>
      <p>{{ profile.email }}</p>

      <div class="profile-summary__meta">
        <span>
          <ElIcon><OfficeBuilding /></ElIcon>
          {{ profile.tenantName || '未分配组织' }}
        </span>
        <i aria-hidden="true" />
        <span class="profile-summary__role">
          <AppIcon name="shield-check" />
          {{ roleSummary }}
        </span>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { CameraFilled, Loading, OfficeBuilding } from '@element-plus/icons-vue'
import { ElIcon } from 'element-plus'

import AppIcon from '../../../shared/ui/AppIcon.vue'
import { avatarFileAccept } from '../../../features/avatar/avatarApi'
import UserAvatar from '../../../features/avatar/UserAvatar.vue'
import { roleLabel } from '../profileModel'
import type { ProfileOverview } from '../profileTypes'

const props = defineProps<{ profile: ProfileOverview; saving: boolean }>()
const emit = defineEmits<{ avatarSelected: [file: File] }>()
const avatarInput = ref<HTMLInputElement | null>(null)

const roleSummary = computed(() => (
  props.profile.roleCodes.map(roleLabel).join(' / ') || '普通用户'
))

function openFilePicker(): void {
  if (props.saving || !avatarInput.value) return
  avatarInput.value.value = ''
  avatarInput.value.click()
}

function handleAvatarSelection(event: Event): void {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (file) emit('avatarSelected', file)
}
</script>

<style scoped>
.profile-summary {
  display: flex;
  align-items: center;
  gap: 30px;
  min-height: 112px;
  margin-bottom: 24px;
}

.profile-summary__avatar-action {
  position: relative;
  display: inline-grid;
  width: 112px;
  height: 112px;
  flex: 0 0 112px;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  cursor: pointer;
  line-height: 0;
}

.profile-summary__avatar-picker {
  position: relative;
  width: 112px;
  height: 112px;
  flex: 0 0 112px;
}

.profile-summary__avatar {
  display: block;
  width: 112px;
  height: 112px;
  flex-basis: 112px;
}

.profile-summary__avatar-input {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.profile-summary__avatar-action:disabled {
  cursor: progress;
}

.profile-summary__avatar-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border-radius: 50%;
  color: #ffffff;
  background: rgba(4, 47, 46, 0.62);
  font-size: 12px;
  font-weight: 650;
  opacity: 0;
  transition: opacity 0.18s ease;
}

.profile-summary__avatar-action:hover .profile-summary__avatar-overlay,
.profile-summary__avatar-action:focus-visible .profile-summary__avatar-overlay {
  opacity: 1;
}

.profile-summary__identity {
  min-width: 0;
}

.profile-summary h2 {
  margin: 0;
  overflow: hidden;
  color: var(--el-text-color-primary);
  font: 720 21px/1.25 Bahnschrift, 'Segoe UI Variable Display', 'Microsoft YaHei UI', sans-serif;
  letter-spacing: -0.015em;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.profile-summary__identity > p {
  margin: 7px 0 18px;
  color: var(--el-text-color-secondary);
  font-size: 13px;
  line-height: 1.4;
}

.profile-summary__meta {
  display: flex;
  align-items: center;
  gap: 15px;
  color: var(--el-text-color-regular);
  font-size: 12px;
}

.profile-summary__meta span {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.profile-summary__meta .el-icon,
.profile-summary__meta .app-icon {
  width: 18px;
  height: 18px;
  flex: 0 0 18px;
  font-size: 18px;
}

.profile-summary__meta i {
  width: 1px;
  height: 16px;
  background: var(--el-border-color-lighter);
}

.profile-summary__role {
  color: var(--el-color-primary);
  font-weight: 620;
}

@media (max-width: 560px) {
  .profile-summary {
    gap: 18px;
    min-height: 112px;
    margin-bottom: 28px;
  }

  .profile-summary h2 {
    font-size: 18px;
  }

  .profile-summary__identity > p {
    margin: 5px 0 13px;
    font-size: 11.5px;
  }

  .profile-summary__meta {
    flex-wrap: wrap;
    gap: 7px 12px;
    font-size: 11px;
  }

  .profile-summary__meta i {
    display: none;
  }
}
</style>
