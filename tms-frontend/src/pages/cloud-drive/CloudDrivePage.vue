<template>
  <main v-if="authStore.isCloudOnly" class="factory-cloud-portal">
    <header class="factory-cloud-portal__header">
      <LoginBrandIdentity />
      <div class="factory-cloud-portal__tools">
        <AuthUtilityControls />
        <UserProfileMenu />
      </div>
    </header>

    <section class="factory-cloud-portal__stage" aria-labelledby="factory-cloud-title">
      <div class="factory-cloud-portal__intro">
        <h1 id="factory-cloud-title">{{ t('cloudDrive.portalTitle') }}</h1>
        <span>{{ t('cloudDrive.portalDescription') }}</span>
      </div>

      <CloudDriveLaunchCard
        :loading="loading"
        :opening="opening"
        :ready="Boolean(navigationUrl)"
        :opened="opened"
        :error-message="errorMessage"
        :tenant-name="authStore.tenantName"
        :display-name="authStore.displayName"
        :email="authStore.user?.email || ''"
        @launch="launch"
        @retry="loadNavigation"
      />

      <p class="factory-cloud-portal__trust">
        <AppIcon name="shield-check" />
        <span>{{ t('cloudDrive.protectedByTos') }}</span>
      </p>
    </section>

    <footer class="factory-cloud-portal__footer">
      <span>© {{ currentYear }} Luen Thai Holdings</span>
      <i aria-hidden="true" />
      <span>TOS Trade Operations System</span>
    </footer>
  </main>

  <div v-else class="cloud-drive-page">
    <CloudDriveLaunchCard
      :loading="loading"
      :opening="opening"
      :ready="Boolean(navigationUrl)"
      :opened="opened"
      :error-message="errorMessage"
      :tenant-name="authStore.tenantName"
      :display-name="authStore.displayName"
      :email="authStore.user?.email || ''"
      @launch="launch"
      @retry="loadNavigation"
    />
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'

import { useAuthStore } from '../../app/stores/authStore'
import {
  fetchCloudDriveNavigation,
  launchCloudDriveSso,
} from '../../features/cloud-drive/cloudDriveApi'
import UserProfileMenu from '../../layout/UserProfileMenu.vue'
import { ControlPlaneHttpError } from '../../shared/api/controlPlaneClient'
import AppIcon from '../../shared/ui/AppIcon.vue'
import AuthUtilityControls from '../login/components/AuthUtilityControls.vue'
import LoginBrandIdentity from '../login/components/LoginBrandIdentity.vue'
import CloudDriveLaunchCard from './components/CloudDriveLaunchCard.vue'

const { t } = useI18n()
const authStore = useAuthStore()
const currentYear = new Date().getFullYear()
const loading = ref(false)
const opening = ref(false)
const opened = ref(false)
const navigationUrl = ref('')
const errorMessage = ref('')

async function loadNavigation(): Promise<void> {
  loading.value = true
  errorMessage.value = ''
  try {
    const navigation = await fetchCloudDriveNavigation()
    navigationUrl.value = navigation.url
  } catch (error) {
    navigationUrl.value = ''
    errorMessage.value = readError(error)
  } finally {
    loading.value = false
  }
}

async function launch(): Promise<void> {
  if (!navigationUrl.value || opening.value) return
  opening.value = true
  errorMessage.value = ''
  try {
    await launchCloudDriveSso()
    opened.value = true
  } catch (error) {
    errorMessage.value = readError(error)
  } finally {
    opening.value = false
  }
}

function readError(error: unknown): string {
  if (error instanceof ControlPlaneHttpError || error instanceof Error) return error.message
  return t('cloudDrive.launchFailed')
}

onMounted(() => {
  void loadNavigation()
})
</script>

<style scoped>
.factory-cloud-portal {
  --cloud-navy: #203664;
  --cloud-blue: #315fd5;
  --cloud-teal: #0b8d87;
  position: relative;
  display: grid;
  grid-template-rows: auto 1fr auto;
  min-width: 320px;
  min-height: 100vh;
  overflow: hidden;
  background:
    linear-gradient(rgba(49, 95, 213, 0.035) 1px, transparent 1px),
    linear-gradient(90deg, rgba(49, 95, 213, 0.035) 1px, transparent 1px),
    radial-gradient(circle at 88% 10%, rgba(79, 124, 247, 0.16), transparent 31%),
    radial-gradient(circle at 9% 88%, rgba(11, 141, 135, 0.12), transparent 32%),
    #f8faff;
  background-size: 48px 48px, 48px 48px, auto, auto, auto;
  color: var(--cloud-navy);
}

.factory-cloud-portal::before {
  position: absolute;
  top: 16%;
  right: -11vw;
  width: 38vw;
  height: 38vw;
  border: 1px solid rgba(49, 95, 213, 0.1);
  border-radius: 50%;
  box-shadow: 0 0 0 72px rgba(49, 95, 213, 0.025);
  content: '';
  pointer-events: none;
}

.factory-cloud-portal__header {
  position: relative;
  z-index: 3;
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 82px;
  padding: 0 clamp(22px, 3vw, 44px);
  border-bottom: 1px solid rgba(49, 95, 213, 0.11);
  background: rgba(255, 255, 255, 0.84);
  backdrop-filter: blur(18px);
}

.factory-cloud-portal__tools {
  display: flex;
  align-items: center;
  gap: 10px;
}

.factory-cloud-portal__stage {
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  width: 100%;
  padding: clamp(42px, 6vh, 76px) 24px 44px;
}

.factory-cloud-portal__intro {
  width: min(920px, 100%);
  margin-bottom: 26px;
}

.factory-cloud-portal__intro h1 {
  margin: 0;
  color: var(--cloud-navy);
  font-family: "Segoe UI Variable Display", "Microsoft YaHei UI", sans-serif;
  font-size: clamp(27px, 3vw, 39px);
  font-weight: 760;
  letter-spacing: -0.045em;
  line-height: 1.15;
}

.factory-cloud-portal__intro span {
  display: block;
  margin-top: 9px;
  color: #75839b;
  font-size: 12px;
  line-height: 1.6;
}

.factory-cloud-portal__trust {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  margin: 22px 0 0;
  color: #8390a4;
  font-size: 10px;
}

.factory-cloud-portal__trust .app-icon {
  width: 14px;
  height: 14px;
  color: var(--cloud-teal);
}

.factory-cloud-portal__footer {
  position: relative;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  min-height: 48px;
  padding: 8px 20px;
  color: #a0aabd;
  font-size: 9px;
}

.factory-cloud-portal__footer i {
  width: 1px;
  height: 10px;
  background: #d9e0eb;
}

.cloud-drive-page {
  display: grid;
  min-height: 100%;
  place-items: center;
  padding: clamp(18px, 3vw, 42px);
  background:
    radial-gradient(circle at 95% 4%, rgba(19, 148, 141, 0.1), transparent 28%),
    var(--soft-bg, #f3f7f7);
}

:global(html.dark .factory-cloud-portal) {
  background:
    linear-gradient(rgba(124, 153, 215, 0.035) 1px, transparent 1px),
    linear-gradient(90deg, rgba(124, 153, 215, 0.035) 1px, transparent 1px),
    radial-gradient(circle at 88% 10%, rgba(49, 95, 213, 0.18), transparent 31%),
    radial-gradient(circle at 9% 88%, rgba(11, 141, 135, 0.11), transparent 32%),
    #091220;
  color: #e4ecf9;
}

:global(html.dark .factory-cloud-portal__header) {
  border-color: #273751;
  background: rgba(11, 20, 34, 0.86);
}

:global(html.dark .factory-cloud-portal__intro h1) { color: #e7eefb; }

:global(html.dark .factory-cloud-portal__intro span) { color: #8493ac; }

@media (max-width: 760px) {
  .factory-cloud-portal { overflow: auto; }

  .factory-cloud-portal__header {
    min-height: 70px;
    padding-inline: 18px;
  }

  .factory-cloud-portal__stage {
    justify-content: flex-start;
    padding: 36px 18px 26px;
  }

  .factory-cloud-portal__intro { margin-bottom: 20px; }
}

@media (max-width: 520px) {
  .factory-cloud-portal__tools :deep(.auth-tool-button span) { display: none; }
  .factory-cloud-portal__tools :deep(.auth-tool-button) { width: 38px; min-height: 38px; padding: 0; }
  .factory-cloud-portal__footer { flex-wrap: wrap; }
}
</style>
