import { computed, ref } from 'vue'

import { useAuthStore } from '../../../app/stores/authStore'
import { useAvatarStore } from '../../../features/avatar/avatarStore'
import { ControlPlaneHttpError } from '../../../shared/api/controlPlaneClient'
import {
  fetchProfileActivities,
  fetchFactoryNotificationPreferences,
  fetchProfileOverview,
  fetchProfileSessions,
  revokeOtherProfileSessions,
  revokeProfileSession,
  updateProfile,
  updateFactoryNotificationPreferences,
} from '../profileApi'
import type {
  FactoryNotificationPreferences,
  ProfileActivity,
  ProfileOverview,
  ProfileSession,
} from '../profileTypes'

export function useProfilePage() {
  const authStore = useAuthStore()
  const avatarStore = useAvatarStore()
  const profile = ref<ProfileOverview | null>(null)
  const sessions = ref<ProfileSession[]>([])
  const activities = ref<ProfileActivity[]>([])
  const notificationPreferences = ref<FactoryNotificationPreferences | null>(null)
  const notificationPreferencesSaving = ref(false)
  const loading = ref(false)
  const saving = ref(false)
  const sessionActionId = ref('')
  const errorMessage = ref('')

  const currentSession = computed(() => sessions.value.find((session) => session.current) ?? null)
  const otherSessionCount = computed(() => sessions.value.filter((session) => !session.current).length)

  async function initialize(): Promise<void> {
    loading.value = true
    errorMessage.value = ''
    try {
      const [profileResponse, sessionResponse, activityResponse] = await Promise.all([
        fetchProfileOverview(),
        fetchProfileSessions(),
        fetchProfileActivities(20),
      ])
      profile.value = profileResponse
      sessions.value = sessionResponse
      activities.value = activityResponse
      notificationPreferences.value = profileResponse.roleCodes.includes('TOS_BUSINESS')
        ? await fetchFactoryNotificationPreferences()
        : null
    } catch (error) {
      errorMessage.value = readProfileError(error)
    } finally {
      loading.value = false
    }
  }

  async function saveDisplayName(displayName: string): Promise<boolean> {
    if (!profile.value) return false
    saving.value = true
    errorMessage.value = ''
    try {
      const updated = await updateProfile({ displayName, version: profile.value.version })
      profile.value = updated
      if (authStore.user) {
        authStore.applyUser({
          ...authStore.user,
          displayName: updated.displayName,
          version: updated.version,
        })
      }
      activities.value = await fetchProfileActivities(20)
      return true
    } catch (error) {
      errorMessage.value = readProfileError(error)
      return false
    } finally {
      saving.value = false
    }
  }

  async function requestPasswordCode(): Promise<number | null> {
    errorMessage.value = ''
    try {
      const response = await authStore.requestPasswordChangeCode()
      if (!response.accepted) {
        errorMessage.value = '验证码发送请求未被账号服务受理，请稍后重试。'
        return null
      }
      return response.retryAfterSeconds
    } catch (error) {
      errorMessage.value = readProfileError(error)
      return null
    }
  }

  async function changePassword(
    currentPassword: string,
    newPassword: string,
    verificationCode: string,
  ): Promise<boolean> {
    saving.value = true
    errorMessage.value = ''
    try {
      await authStore.changePassword({
        currentPassword,
        newPassword,
        verificationCode,
        rememberMe: false,
      })
      await initialize()
      return true
    } catch (error) {
      errorMessage.value = readProfileError(error)
      return false
    } finally {
      saving.value = false
    }
  }

  async function saveAvatar(file: File): Promise<boolean> {
    if (!profile.value) return false
    saving.value = true
    errorMessage.value = ''
    try {
      await avatarStore.upload(profile.value.id, file)
      activities.value = await fetchProfileActivities(20)
      return true
    } catch (error) {
      errorMessage.value = readProfileError(error)
      return false
    } finally {
      saving.value = false
    }
  }

  async function removeAvatar(): Promise<boolean> {
    if (!profile.value) return false
    saving.value = true
    errorMessage.value = ''
    try {
      await avatarStore.remove(profile.value.id)
      activities.value = await fetchProfileActivities(20)
      return true
    } catch (error) {
      errorMessage.value = readProfileError(error)
      return false
    } finally {
      saving.value = false
    }
  }

  async function revokeSession(sessionId: string): Promise<boolean> {
    sessionActionId.value = sessionId
    errorMessage.value = ''
    try {
      await revokeProfileSession(sessionId)
      sessions.value = sessions.value.filter((session) => session.id !== sessionId)
      activities.value = await fetchProfileActivities(20)
      return true
    } catch (error) {
      errorMessage.value = readProfileError(error)
      return false
    } finally {
      sessionActionId.value = ''
    }
  }

  async function revokeOthers(): Promise<number | null> {
    sessionActionId.value = 'others'
    errorMessage.value = ''
    try {
      const response = await revokeOtherProfileSessions()
      sessions.value = sessions.value.filter((session) => session.current)
      activities.value = await fetchProfileActivities(20)
      return response.revokedCount
    } catch (error) {
      errorMessage.value = readProfileError(error)
      return null
    } finally {
      sessionActionId.value = ''
    }
  }

  async function saveNotificationPreferences(
    factoryTenantIds: string[],
    emailEnabled: boolean,
  ): Promise<boolean> {
    notificationPreferencesSaving.value = true
    errorMessage.value = ''
    try {
      notificationPreferences.value = await updateFactoryNotificationPreferences({
        factoryTenantIds,
        emailEnabled,
      })
      activities.value = await fetchProfileActivities(20)
      return true
    } catch (error) {
      errorMessage.value = readProfileError(error)
      return false
    } finally {
      notificationPreferencesSaving.value = false
    }
  }

  return {
    activities,
    changePassword,
    currentSession,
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
    removeAvatar,
    saveAvatar,
    saveDisplayName,
    saveNotificationPreferences,
    saving,
    sessionActionId,
    sessions,
  }
}

function readProfileError(error: unknown): string {
  if (error instanceof ControlPlaneHttpError) {
    if (error.code === 'AVATAR_STORAGE_CONFIGURATION_INVALID') return '头像存储尚未配置完成，请联系管理员。'
    if (error.code === 'AVATAR_STORAGE_AUTH_FAILED') return '头像存储认证失败，请联系管理员检查 MinIO 配置。'
    if (error.code === 'AVATAR_STORAGE_BUCKET_MISSING') return '头像存储桶尚未初始化，请联系管理员。'
    if (error.code === 'AVATAR_STORAGE_UNAVAILABLE') return '头像存储暂时不可用，请稍后重试。'
    return error.message
  }
  return error instanceof Error ? error.message : '个人主页加载失败，请稍后重试。'
}
