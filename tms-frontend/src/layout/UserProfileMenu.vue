<template>
  <div ref="menuRef" class="topbar-profile-wrap">
    <button
      class="topbar-profile"
      :class="{ 'is-open': menuOpen }"
      type="button"
      aria-label="个人账号菜单"
      :aria-expanded="menuOpen"
      aria-haspopup="menu"
      @click="menuOpen = !menuOpen"
    >
      <UserAvatar
        class="topbar-profile__avatar"
        :user-id="authStore.user?.id || ''"
        :display-name="authStore.displayName"
        :username="authStore.user?.username || ''"
        :size="38"
      />
      <span class="topbar-profile__identity">
        <strong class="topbar-profile__name">{{ authStore.displayName }}</strong>
        <small>{{ authStore.tenantName || i18nT('auth.tenantFallback') }}</small>
      </span>
      <AppIcon name="chevron-down" class="topbar-profile__chevron" />
    </button>

    <transition name="profile-menu-fade">
      <div v-if="menuOpen" class="profile-menu" role="menu">
        <button
          class="profile-menu-item"
          :class="{ 'is-active': route.name === 'personal-profile' && route.query.panel !== 'password' }"
          type="button"
          role="menuitem"
          @click="openPersonalProfile"
        >
          <span class="profile-menu-icon"><AppIcon name="user" /></span>
          <strong>{{ text('个人主页') }}</strong>
        </button>
        <button
          class="profile-menu-item"
          :class="{ 'is-active': route.name === 'personal-profile' && route.query.panel === 'password' }"
          type="button"
          role="menuitem"
          @click="openAccountSecurity"
        >
          <span class="profile-menu-icon"><AppIcon name="shield-check" /></span>
          <strong>{{ text('账号与安全') }}</strong>
        </button>
        <button
          v-if="authStore.canUsePortal"
          class="profile-menu-item"
          :class="{ 'is-active': route.name === 'settings' }"
          type="button"
          role="menuitem"
          @click="navigateTo('/settings')"
        >
          <span class="profile-menu-icon"><AppIcon name="settings" /></span>
          <strong>{{ text('系统设置') }}</strong>
        </button>
        <div class="profile-menu-divider" aria-hidden="true" />
        <button
          class="profile-menu-item profile-menu-item--danger"
          type="button"
          role="menuitem"
          @click="logout"
        >
          <span class="profile-menu-icon"><AppIcon name="stop-circle" /></span>
          <strong>{{ i18nT('auth.logout') }}</strong>
        </button>
      </div>
    </transition>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'

import { useAuthStore } from '../app/stores/authStore'
import UserAvatar from '../features/avatar/UserAvatar.vue'
import { requestProfilePasswordForm } from '../pages/profile/profileNavigationIntent'
import { useAppLanguage } from '../shared/i18n/appLanguage'
import AppIcon from '../shared/ui/AppIcon.vue'
import { PERSONAL_PROFILE_ROUTE_NAME } from './workspaceNavigation'

const authStore = useAuthStore()
const route = useRoute()
const router = useRouter()
const { t: i18nT } = useI18n()
const { text } = useAppLanguage()
const menuRef = ref<HTMLElement | null>(null)
const menuOpen = ref(false)

function closeMenu(): void {
  menuOpen.value = false
}

function navigateTo(path: string): void {
  closeMenu()
  void router.push(path)
}

function openPersonalProfile(): void {
  closeMenu()
  if (router.hasRoute(PERSONAL_PROFILE_ROUTE_NAME)) {
    void router.push({ name: PERSONAL_PROFILE_ROUTE_NAME })
    return
  }
  ElMessage.info(text('个人主页路由尚未接入。'))
}

function openAccountSecurity(): void {
  closeMenu()
  if (router.hasRoute(PERSONAL_PROFILE_ROUTE_NAME)) {
    requestProfilePasswordForm()
    void router.push({ name: PERSONAL_PROFILE_ROUTE_NAME })
    return
  }
  ElMessage.info(text('个人主页路由尚未接入。'))
}

async function logout(): Promise<void> {
  closeMenu()
  await authStore.logout()
  await router.replace('/login')
}

function handleDocumentClick(event: MouseEvent): void {
  if (!menuOpen.value) return
  const target = event.target
  if (target instanceof Node && menuRef.value?.contains(target)) return
  closeMenu()
}

function handleDocumentKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') closeMenu()
}

watch(() => route.fullPath, closeMenu)

onMounted(() => {
  document.addEventListener('click', handleDocumentClick)
  document.addEventListener('keydown', handleDocumentKeydown)
})

onBeforeUnmount(() => {
  document.removeEventListener('click', handleDocumentClick)
  document.removeEventListener('keydown', handleDocumentKeydown)
})
</script>

<style scoped>
.topbar-profile-wrap {
  position: relative;
  flex: 0 0 auto;
}

.topbar-profile {
  display: grid;
  grid-template-columns: 38px minmax(0, 1fr) 14px;
  align-items: center;
  box-sizing: border-box;
  width: 184px;
  min-width: 184px;
  height: 48px;
  gap: 12px;
  padding: 5px 9px 5px 6px;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: #657185;
  cursor: pointer;
  transition: background 0.18s ease, color 0.18s ease;
}

.topbar-profile:hover,
.topbar-profile:focus-visible,
.topbar-profile.is-open {
  background: #f2f6fb;
  outline: none;
}

.topbar-profile__avatar {
  width: 38px;
  height: 38px;
  flex: 0 0 38px;
  border-radius: 50%;
  background: #0968d8;
  color: #fff;
  box-shadow: 0 5px 12px rgba(9, 104, 216, 0.2);
  font-size: 13px;
  font-weight: 750;
}

.topbar-profile__identity {
  display: grid;
  align-content: center;
  gap: 2px;
  min-width: 0;
  width: 100%;
  overflow: hidden;
  text-align: left;
}

.topbar-profile__name,
.topbar-profile__identity small {
  display: block;
  width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.topbar-profile__name {
  color: #2e3849;
  font-size: 12px;
  font-weight: 700;
  line-height: 1.25;
}

.topbar-profile__identity small {
  color: #8b96a7;
  font-size: 10px;
  line-height: 1.2;
}

.topbar-profile__chevron {
  display: grid;
  width: 14px;
  height: 14px;
  place-items: center;
  color: #657185;
  font-size: 12px;
  transition: transform 0.18s ease;
}

.topbar-profile.is-open .topbar-profile__chevron { transform: rotate(180deg); }

.profile-menu {
  position: absolute;
  top: calc(100% + 8px);
  right: 0;
  z-index: 320;
  width: 272px;
  padding: 8px;
  border: 1px solid var(--color-border, #e4e9f0);
  border-radius: 10px;
  background: var(--color-surface, #fff);
  box-shadow: 0 18px 38px rgba(15, 23, 42, 0.13), 0 3px 10px rgba(15, 23, 42, 0.06);
}

.profile-menu-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 42px;
  padding: 7px 9px;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: var(--color-text, #27364d);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background 0.18s ease, color 0.18s ease;
}

.profile-menu-item:hover {
  background: var(--color-primary-soft, #eaf7f5);
  color: var(--color-primary, #087f79);
}

.profile-menu-item.is-active { background: #eaf7f5; color: #087f79; }
.profile-menu-divider { height: 1px; margin: 7px 2px; background: var(--color-border, #e4e9f0); }
.profile-menu-item--danger { color: #c24141; }
.profile-menu-item--danger:hover { background: #fff1f2; color: #b42335; }

.profile-menu-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  flex: 0 0 28px;
  border-radius: 7px;
  color: currentColor;
  font-size: 15px;
}

.profile-menu-item strong { font-size: 12.5px; font-weight: 650; line-height: 1.3; }

.profile-menu-fade-enter-active,
.profile-menu-fade-leave-active { transition: opacity 0.16s ease, transform 0.16s ease; }

.profile-menu-fade-enter-from,
.profile-menu-fade-leave-to { opacity: 0; transform: translateY(-4px); }

:global(html.dark .topbar-profile) { color: #c8d0dc; }
:global(html.dark .topbar-profile:hover),
:global(html.dark .topbar-profile:focus-visible),
:global(html.dark .topbar-profile.is-open) { background: #202630; }
:global(html.dark .topbar-profile__name) { color: #e6edf7; }
:global(html.dark .topbar-profile__identity small),
:global(html.dark .topbar-profile__chevron) { color: #9ca7b7; }

@media (max-width: 1180px) {
  .topbar-profile__identity,
  .topbar-profile__chevron { display: none; }

  .topbar-profile {
    grid-template-columns: 38px;
    justify-content: center;
    width: 50px;
    min-width: 50px;
    gap: 0;
    padding: 5px 6px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .topbar-profile,
  .topbar-profile__chevron,
  .profile-menu-fade-enter-active,
  .profile-menu-fade-leave-active { transition: none; }
}
</style>
