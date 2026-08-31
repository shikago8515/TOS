<template>
  <div class="profile-page">
    <div class="profile-page__content">
      <header class="profile-page__header">
        <h1>个人主页</h1>
      </header>

      <div v-if="profile" class="profile-page__layout">
        <div class="profile-page__main">
          <ProfileSummaryCard
            :profile="profile"
            :saving="saving"
            @avatar-selected="handleSaveAvatar"
          />

          <ProfileOverviewPanel
            :profile="profile"
            @edit="editDialogOpen = true"
          />

          <ProfileFactoryNotificationPanel
            v-if="notificationPreferences"
            :preferences="notificationPreferences"
            :saving="notificationPreferencesSaving"
            @save="handleSaveNotificationPreferences"
          />

          <ProfileSecurityPanel
            :profile="profile"
            :sessions="sessions"
            :other-session-count="otherSessionCount"
            :action-id="sessionActionId"
            :saving="saving"
            :password-form-request="passwordFormRequest"
            :change-password="changePassword"
            :request-password-code="requestPasswordCode"
            @revoke-session="handleRevokeSession"
            @revoke-others="handleRevokeOthers"
            @password-form-closed="handlePasswordFormClosed"
          />

          <ProfileTrustedDevicesPanel v-if="canManageTrustedDevices" />
        </div>

        <ProfileActivityPanel :activities="activities" />

        <ProfileDisplayNameDialog
          v-model:open="editDialogOpen"
          :initial-display-name="profile.displayName"
          :saving="saving"
          @submit="handleSaveDisplayName"
        />

      </div>

      <div v-else-if="loading" class="profile-page__loading">
        <ElSkeleton animated :rows="8" />
      </div>

      <ElEmpty v-else description="无法读取个人资料，请刷新后重试" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import {
  ElEmpty,
  ElMessage,
  ElSkeleton,
} from 'element-plus'

import ProfileActivityPanel from './components/ProfileActivityPanel.vue'
import ProfileDisplayNameDialog from './components/ProfileDisplayNameDialog.vue'
import ProfileFactoryNotificationPanel from './components/ProfileFactoryNotificationPanel.vue'
import ProfileOverviewPanel from './components/ProfileOverviewPanel.vue'
import ProfileSecurityPanel from './components/ProfileSecurityPanel.vue'
import ProfileSummaryCard from './components/ProfileSummaryCard.vue'
import ProfileTrustedDevicesPanel from './components/ProfileTrustedDevicesPanel.vue'
import { useProfilePage } from './composables/useProfilePage'
import { useAuthStore } from '../../app/stores/authStore'
import { tosPermissions } from '../../domain/accessControl'
import {
  consumeProfilePasswordFormRequest,
  useProfilePasswordFormRequest,
} from './profileNavigationIntent'

const passwordFormRequestVersion = useProfilePasswordFormRequest()
const authStore = useAuthStore()
const canManageTrustedDevices = computed(() => authStore.hasPermission(tosPermissions.deviceSelfManage))
const passwordFormRequest = ref(0)
const editDialogOpen = ref(false)

watch(
  passwordFormRequestVersion,
  (requestVersion) => {
    if (consumeProfilePasswordFormRequest(requestVersion)) {
      passwordFormRequest.value = requestVersion
    }
  },
  { immediate: true },
)

const {
  activities,
  changePassword,
  errorMessage,
  initialize,
  loading,
  notificationPreferences,
  notificationPreferencesSaving,
  otherSessionCount,
  profile,
  requestPasswordCode,
  revokeOthers,
  revokeSession,
  saveAvatar,
  saveDisplayName,
  saveNotificationPreferences,
  saving,
  sessionActionId,
  sessions,
} = useProfilePage()

watch(errorMessage, (message) => {
  if (!message) return
  ElMessage.error({
    message,
    duration: 4500,
    grouping: true,
  })
})

function handlePasswordFormClosed(): void {
  passwordFormRequest.value = 0
}

async function handleSaveDisplayName(displayName: string): Promise<void> {
  const saved = await saveDisplayName(displayName)
  if (!saved) return
  editDialogOpen.value = false
  ElMessage.success('个人资料已更新。')
}

async function handleSaveAvatar(file: File): Promise<void> {
  if (!await saveAvatar(file)) return
  ElMessage.success('头像已更新。')
}

async function handleRevokeSession(sessionId: string): Promise<void> {
  if (await revokeSession(sessionId)) {
    ElMessage.success('该设备会话已撤销。')
  }
}

async function handleRevokeOthers(): Promise<void> {
  const revokedCount = await revokeOthers()
  if (revokedCount !== null) {
    ElMessage.success(revokedCount > 0 ? `已撤销 ${revokedCount} 个其他会话。` : '没有需要撤销的其他会话。')
  }
}

async function handleSaveNotificationPreferences(
  factoryTenantIds: string[],
  emailEnabled: boolean,
): Promise<void> {
  if (await saveNotificationPreferences(factoryTenantIds, emailEnabled)) {
    ElMessage.success('工厂文件通知设置已保存。')
  }
}

onMounted(() => {
  void initialize()
})
</script>

<style scoped>
.profile-page {
  box-sizing: border-box;
  height: 100%;
  padding: 22px 34px 18px;
  overflow: hidden;
  background: var(--el-bg-color, #ffffff);
}

.profile-page__content {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
}

.profile-page__header {
  flex: 0 0 auto;
  margin-bottom: 18px;
}

.profile-page__header h1 {
  margin: 0;
  color: var(--el-text-color-primary);
  font: 760 26px/1.15 Bahnschrift, 'Segoe UI Variable Display', 'Microsoft YaHei UI', system-ui, sans-serif;
  letter-spacing: -0.025em;
}

.profile-page__layout {
  display: grid;
  grid-template-columns: minmax(560px, 1fr) minmax(300px, 36%);
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.profile-page__main {
  min-width: 0;
  min-height: 0;
  padding: 2px 46px 12px 0;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
}

.profile-page__loading {
  padding: 20px 0;
  border-top: 1px solid var(--el-border-color-lighter);
}

@media (max-width: 1080px) {
  .profile-page {
    padding-inline: 24px;
  }

  .profile-page__layout {
    grid-template-columns: minmax(500px, 1fr) minmax(280px, 34%);
  }

  .profile-page__main {
    padding-right: 30px;
  }
}

@media (max-width: 860px) {
  .profile-page {
    height: auto;
    min-height: 100%;
    padding: 22px 18px 42px;
    overflow-y: auto;
  }

  .profile-page__content {
    height: auto;
  }

  .profile-page__layout {
    display: block;
  }

  .profile-page__main {
    padding: 0;
    overflow: visible;
  }
}

@media (max-width: 560px) {
  .profile-page {
    padding-inline: 14px;
  }

  .profile-page__header {
    margin-bottom: 18px;
  }

  .profile-page__header h1 {
    font-size: 23px;
  }
}
</style>
