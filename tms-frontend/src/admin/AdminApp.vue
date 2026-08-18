<template>
  <div
    class="admin-shell"
    :class="{
      'admin-shell--collapsed': sidebarCollapsed,
      'admin-shell--mobile-open': mobileMenuOpen,
    }"
  >
    <button
      v-if="mobileMenuOpen"
      class="admin-shell__backdrop"
      type="button"
      :aria-label="t('adminConsole.closeNavigation')"
      @click="closeMobileMenu"
    />

    <AdminSidebar @close-mobile="closeMobileMenu" />

    <section class="admin-shell__workspace">
      <AdminHeader
        :sidebar-collapsed="sidebarCollapsed"
        :sidebar-toggle-label="sidebarToggleLabel"
        @logout="logout"
        @toggle-sidebar="toggleSidebar"
      />
      <RouteTabs @refresh-current="refreshRouteView" />

      <main class="admin-shell__content">
        <RouterView v-slot="{ Component, route: renderedRoute }">
          <Transition name="admin-page" mode="out-in" appear>
            <component
              :is="Component"
              v-if="isRouterShow"
              :key="renderedRoute.fullPath"
            />
          </Transition>
        </RouterView>
      </main>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterView, useRoute, useRouter } from 'vue-router'

import { useAuthStore } from '../app/stores/authStore'
import RouteTabs from '../layout/RouteTabs.vue'
import AdminHeader from './layout/AdminHeader.vue'
import AdminSidebar from './layout/AdminSidebar.vue'

defineOptions({ name: 'AdminApp' })

const authStore = useAuthStore()
const route = useRoute()
const router = useRouter()
const { t } = useI18n()
const sidebarCollapsed = ref(false)
const mobileMenuOpen = ref(false)
const isRouterShow = ref(true)

const sidebarToggleLabel = computed(() => (
  sidebarCollapsed.value ? t('adminConsole.expandNavigation') : t('adminConsole.collapseNavigation')
))

function isMobileViewport(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(max-width: 820px)').matches
}

function toggleSidebar(): void {
  if (isMobileViewport()) {
    mobileMenuOpen.value = !mobileMenuOpen.value
    return
  }
  sidebarCollapsed.value = !sidebarCollapsed.value
}

function closeMobileMenu(): void {
  mobileMenuOpen.value = false
}

async function refreshRouteView(): Promise<void> {
  isRouterShow.value = false
  await nextTick()
  isRouterShow.value = true
  window.dispatchEvent(new Event('resize'))
}

async function logout(): Promise<void> {
  await authStore.logout()
  await router.replace('/login')
}

watch(() => route.fullPath, closeMobileMenu)
</script>

<style scoped>
.admin-shell {
  --admin-primary: #0a8c87;
  --admin-primary-soft: #e7f6f4;
  --admin-navy: #17243b;
  --admin-border: #e5eaf0;
  --admin-sidebar-width: 220px;
  /* 内容区语义 token：与业务端 shell 的 teal/slate 体系对齐 */
  --color-primary: #0f766e;
  --color-primary-strong: #0d9488;
  --color-primary-soft: #f0fdfa;
  --color-bg: #f8fafc;
  --color-surface: #ffffff;
  --color-surface-muted: #f1f5f9;
  --color-text: #1e293b;
  --color-muted: #64748b;
  --color-border: #e2e8f0;
  --color-danger: #dc2626;
  --color-danger-soft: #fef2f2;
  --color-warning: #b45309;
  --color-warning-soft: #fffbeb;
  --color-success: #16a34a;
  --color-success-soft: #f0fdf4;
  /* 间距与圆角刻度 */
  --space-1: 4px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --space-5: 20px;
  --space-6: 24px;
  --space-8: 32px;
  --radius-sm: 8px;
  --radius-md: 10px;
  --radius-lg: 12px;
  --shadow-sm: 0 1px 2px rgba(15, 23, 42, 0.06);
  --shadow-md: 0 4px 12px rgba(15, 23, 42, 0.08);
  height: 100vh;
  height: 100dvh;
  min-height: 100vh;
  display: grid;
  grid-template-columns: var(--admin-sidebar-width) minmax(0, 1fr);
  overflow: hidden;
  background: #f7f9fb;
  color: #24324a;
  font-family: Inter, "PingFang SC", "Microsoft YaHei", sans-serif;
  transition: grid-template-columns 0.22s ease;
}

.admin-shell--collapsed {
  --admin-sidebar-width: 64px;
}

.admin-shell__workspace {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.admin-shell__content {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex: 1;
  overflow: hidden;
  background: #f7f9fc;
}

.admin-shell__content > :deep(*) {
  min-width: 0;
  min-height: 0;
  flex: 1;
}

.admin-shell__backdrop {
  display: none;
}

.admin-page-enter-active,
.admin-page-leave-active {
  transition: opacity 0.2s ease, transform 0.22s ease;
}

.admin-page-enter-from {
  opacity: 0;
  transform: translateY(6px);
}

.admin-page-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}

:global(html.dark .admin-shell) {
  --admin-border: #30363d;
  --admin-navy: #e6edf7;
  --admin-primary-soft: rgba(10, 140, 135, 0.16);
  --color-primary: #5eead4;
  --color-primary-strong: #2dd4bf;
  --color-primary-soft: rgba(15, 118, 110, 0.24);
  --color-bg: #0d1117;
  --color-surface: #171c23;
  --color-surface-muted: #14191f;
  --color-text: #dce5ef;
  --color-muted: #9aa8b8;
  --color-border: #303842;
  --color-danger: #f87171;
  --color-danger-soft: rgba(239, 68, 68, 0.14);
  --color-warning: #fbbf24;
  --color-warning-soft: rgba(245, 158, 11, 0.14);
  --color-success: #4ade80;
  --color-success-soft: rgba(34, 197, 94, 0.14);
  --shadow-sm: none;
  --shadow-md: none;
  background: #0d1117;
  color: #c7d0dd;
}

:global(html.dark .admin-shell__content) {
  background: #0d1117;
}

@media (max-width: 820px) {
  .admin-shell,
  .admin-shell--collapsed {
    grid-template-columns: minmax(0, 1fr);
  }

  .admin-shell :deep(.admin-sidebar) {
    position: fixed;
    inset: 0 auto 0 0;
    z-index: 30;
    width: min(286px, 84vw);
    transform: translateX(-102%);
    transition: transform 0.22s ease;
  }

  .admin-shell--mobile-open :deep(.admin-sidebar) {
    transform: translateX(0);
  }

  .admin-shell__backdrop {
    position: fixed;
    z-index: 25;
    inset: 0;
    display: block;
    border: 0;
    background: rgba(15, 23, 42, 0.42);
    backdrop-filter: blur(2px);
  }
}

@media (prefers-reduced-motion: reduce) {
  .admin-shell,
  .admin-shell :deep(.admin-sidebar),
  .admin-page-enter-active,
  .admin-page-leave-active {
    transition: none;
  }
}
</style>
