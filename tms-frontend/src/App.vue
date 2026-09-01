<template>
  <ElConfigProvider :locale="elementPlusLocale" :size="globalStore.dimension">
    <RouterView v-if="isAuthLayout" />
    <RouterView v-else-if="isCloudLayout && authStore.isAuthenticated" />
    <RouterView v-else-if="isMonitorLayout && authStore.isAuthenticated" />
    <AdminApp v-else-if="isAdminLayout && authStore.isAuthenticated" />
    <AppShell v-else-if="authStore.isAuthenticated" />
    <div v-else class="app-session-loading" aria-live="polite">
      <ElIcon class="is-loading"><Loading /></ElIcon>
    </div>
    <AppAlertDialog />
  </ElConfigProvider>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, watch } from 'vue'
import { ElConfigProvider, ElIcon } from 'element-plus'
import { Loading } from '@element-plus/icons-vue'
import elementEn from 'element-plus/es/locale/lang/en'
import elementZhCn from 'element-plus/es/locale/lang/zh-cn'
import { RouterView, useRoute } from 'vue-router'

import { useAuthStore } from './app/stores/authStore'
import {
  shouldUseStandaloneAdminLayout,
  shouldUseStandaloneAuthLayout,
  shouldUseStandaloneCloudLayout,
  shouldUseStandaloneMonitorLayout,
} from './app/layoutMode'
import { useGlobalStore } from './app/stores/globalStore'
import { applyTheme } from './app/theme'
import AppShell from './layout/AppShell.vue'
import { setI18nLanguage } from './languages'
import { koiLanguageToAppLanguage } from './languages/language'
import { syncAppLanguageFromKoi } from './shared/i18n/appLanguage'
import AppAlertDialog from './shared/ui/AppAlertDialog.vue'
import {
  cancelAutomaticTrustedDeviceBinding,
  resumeAutomaticTrustedDeviceBinding,
} from './shared/trusted-device/automaticTrustedDeviceBinding'

const globalStore = useGlobalStore()
const authStore = useAuthStore()
const route = useRoute()
const AdminApp = defineAsyncComponent(() => import('./admin/AdminApp.vue'))
const elementPlusLocale = computed(() => (globalStore.language === 'zh' ? elementZhCn : elementEn))
const isAuthLayout = computed(() => shouldUseStandaloneAuthLayout(route))
const isAdminLayout = computed(() => shouldUseStandaloneAdminLayout(route))
const isCloudLayout = computed(() => shouldUseStandaloneCloudLayout(route, authStore.isCloudOnly))
const isMonitorLayout = computed(() => shouldUseStandaloneMonitorLayout(route))

watch(
  () => globalStore.language,
  (language) => {
    setI18nLanguage(language)
    syncAppLanguageFromKoi(language)
    document.documentElement.lang = koiLanguageToAppLanguage(language)
  },
  { immediate: true },
)

watch(
  () => globalStore.isDark,
  (isDark) => applyTheme(isDark),
  { immediate: true },
)

watch(
  () => authStore.isAuthenticated ? authStore.user?.id || '' : '',
  (userId) => {
    if (userId) {
      void resumeAutomaticTrustedDeviceBinding(userId)
    } else {
      cancelAutomaticTrustedDeviceBinding()
    }
  },
  { immediate: true },
)
</script>

<style scoped>
.app-session-loading {
  min-height: 100vh;
  display: grid;
  place-items: center;
  background: var(--el-fill-color-light, #f5f8f8);
  color: #087d79;
  font-size: 30px;
}
</style>
