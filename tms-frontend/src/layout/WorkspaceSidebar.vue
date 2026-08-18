<template>
  <aside class="workspace-sidebar" :class="{ 'is-open': !hidden }">
    <div class="workspace-sidebar__brand" aria-label="TOS Workstation">
      <span class="workspace-sidebar__brand-mark" aria-hidden="true">
        <TosBrandLogo />
      </span>
      <span class="workspace-sidebar__brand-copy">
        <strong>TOS</strong>
        <small>WORKSTATION</small>
      </span>
    </div>

    <div class="workspace-sidebar__primary">
      <RouterLink
        v-if="authStore.canUsePortal"
        class="workspace-sidebar__home"
        :class="{ 'is-active': route.name === 'home' }"
        to="/"
      >
        <AppIcon name="radar" />
        <span>{{ text('首页') }}</span>
      </RouterLink>

      <WorkspaceCommandSearch
        :items="searchItems"
        :placeholder="text('搜索人员或功能')"
        :empty-text="text('没有匹配的人员或功能')"
        variant="sidebar"
        @navigate="emit('navigate', $event)"
      />
    </div>

    <div class="workspace-sidebar__scroll">
      <nav class="workspace-sidebar__nav" :aria-label="text('工作台导航')">
        <section class="workspace-sidebar__section">
          <h2 class="workspace-sidebar__section-title">{{ text('我的工作台') }}</h2>

          <WorkspaceSidebarGroup
            v-for="group in sections.assignedWorkspaces"
            :key="group.id"
            :group="group"
            :expanded="isGroupExpanded(group.id)"
            :expanded-categories="expandedCategories"
            :active-route-name="activeRouteName"
            :is-parent-expanded="isParentExpanded"
            :get-module-icon="getModuleIcon"
            current
            @toggle-group="emit('toggle-group', $event)"
            @toggle-category="emit('toggle-category', $event)"
            @toggle-parent="emit('toggle-parent', $event)"
          />

          <div v-if="sections.assignedWorkspaces.length === 0" class="workspace-sidebar__current-user">
            <UserAvatar
              class="workspace-sidebar__current-avatar"
              :user-id="authStore.user?.id || ''"
              :display-name="authStore.displayName"
              :username="authStore.user?.username || ''"
              :size="34"
              show-status
            />
            <span class="workspace-sidebar__current-copy">
              <strong>{{ authStore.displayName }}</strong>
              <small>{{ authStore.tenantName || i18nT('auth.tenantFallback') }}</small>
            </span>
          </div>

          <div class="workspace-sidebar__access-list">
            <button
              v-if="authStore.canOpenCloudDrive"
              class="workspace-sidebar__access-item"
              :class="{ 'is-loading': cloudDriveOpening }"
              type="button"
              :disabled="cloudDriveOpening"
              :aria-busy="cloudDriveOpening"
              @click="emit('navigate', '/cloud-drive')"
            >
              <AppIcon name="files" />
              <span>{{ i18nT('cloudDrive.title') }}</span>
              <AppIcon name="external-link" class="workspace-sidebar__access-tail" />
            </button>
          </div>
        </section>

        <section v-if="sections.operationalGroups.length > 0" class="workspace-sidebar__section">
          <h2 class="workspace-sidebar__section-title">{{ text('工作台工具') }}</h2>
          <WorkspaceSidebarGroup
            v-for="group in sections.operationalGroups"
            :key="group.id"
            :group="group"
            :expanded="isGroupExpanded(group.id)"
            :expanded-categories="expandedCategories"
            :active-route-name="activeRouteName"
            :is-parent-expanded="isParentExpanded"
            :get-module-icon="getModuleIcon"
            compact
            @toggle-group="emit('toggle-group', $event)"
            @toggle-category="emit('toggle-category', $event)"
            @toggle-parent="emit('toggle-parent', $event)"
          />
        </section>

        <section v-if="sections.teamWorkspaces.length > 0" class="workspace-sidebar__section">
          <h2 class="workspace-sidebar__section-title">{{ text('团队工作区') }}</h2>
          <WorkspaceSidebarGroup
            v-for="group in sections.teamWorkspaces"
            :key="group.id"
            :group="group"
            :expanded="isGroupExpanded(group.id)"
            :expanded-categories="expandedCategories"
            :active-route-name="activeRouteName"
            :is-parent-expanded="isParentExpanded"
            :get-module-icon="getModuleIcon"
            compact
            @toggle-group="emit('toggle-group', $event)"
            @toggle-category="emit('toggle-category', $event)"
            @toggle-parent="emit('toggle-parent', $event)"
          />
        </section>

      </nav>
    </div>

    <div
      v-if="authStore.canUsePortal || authStore.canManageUsers || sections.generalTools"
      class="workspace-sidebar__footer"
    >
      <nav
        v-if="authStore.canUsePortal || authStore.canManageUsers"
        class="workspace-sidebar__shortcuts"
        :aria-label="text('常用入口')"
      >
        <span class="workspace-sidebar__shortcuts-title">{{ text('常用入口') }}</span>
        <div class="workspace-sidebar__shortcuts-list">
          <RouterLink
            v-if="authStore.canUsePortal"
            class="workspace-sidebar__shortcut"
            :class="{ 'is-active': route.name === 'download-center' }"
            to="/download-center"
          >
            <AppIcon name="download-cloud" />
            <span>{{ text('下载中心') }}</span>
          </RouterLink>
          <RouterLink
            v-if="authStore.canManageUsers"
            class="workspace-sidebar__shortcut"
            :class="{ 'is-active': route.name === 'admin-console' }"
            to="/admin"
          >
            <AppIcon name="shield-check" />
            <span>{{ i18nT('adminConsole.title') }}</span>
          </RouterLink>
        </div>
      </nav>

      <WorkspaceSidebarGroup
        v-if="sections.generalTools"
        :group="sections.generalTools"
        :expanded="isGroupExpanded(sections.generalTools.id)"
        :expanded-categories="expandedCategories"
        :active-route-name="activeRouteName"
        :is-parent-expanded="isParentExpanded"
        :get-module-icon="getModuleIcon"
        compact
        @toggle-group="emit('toggle-group', $event)"
        @toggle-category="emit('toggle-category', $event)"
        @toggle-parent="emit('toggle-parent', $event)"
      />
    </div>

    <slot name="resize-handle" />
  </aside>
</template>

<script setup lang="ts">
import { RouterLink, useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'

import { useAuthStore } from '../app/stores/authStore'
import type { TosModuleDefinition, TosModuleGroup } from '../domain/moduleCatalog'
import UserAvatar from '../features/avatar/UserAvatar.vue'
import { useAppLanguage } from '../shared/i18n/appLanguage'
import AppIcon from '../shared/ui/AppIcon.vue'
import TosBrandLogo from '../shared/ui/TosBrandLogo.vue'
import WorkspaceCommandSearch from './WorkspaceCommandSearch.vue'
import WorkspaceSidebarGroup from './WorkspaceSidebarGroup.vue'
import {
  type WorkspaceSearchItem,
  type WorkspaceSidebarSections,
} from './workspaceNavigation'

defineProps<{
  hidden: boolean
  cloudDriveOpening: boolean
  sections: WorkspaceSidebarSections
  searchItems: readonly WorkspaceSearchItem[]
  expandedCategories: ReadonlySet<string>
  activeRouteName: string
  isGroupExpanded: (groupId: TosModuleGroup) => boolean
  isParentExpanded: (parentId: string) => boolean
  getModuleIcon: (module: TosModuleDefinition) => string
}>()

const emit = defineEmits<{
  navigate: [path: string]
  'toggle-group': [groupId: TosModuleGroup]
  'toggle-category': [categoryId: string]
  'toggle-parent': [parentId: string]
}>()

const route = useRoute()
const authStore = useAuthStore()
const { t: i18nT } = useI18n()
const { text } = useAppLanguage()
</script>

<style>
.workspace-sidebar {
  position: relative;
  z-index: 430;
  display: flex;
  flex-direction: column;
  width: var(--sidebar-width, 256px);
  min-width: var(--sidebar-width, 256px);
  height: 100vh;
  overflow: visible;
  border-right: 1px solid #e0e7ec;
  background: #fff;
  color: #28364e;
  box-shadow: 5px 0 18px rgba(45, 68, 93, 0.025);
  transition: transform 0.24s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.18s ease;
}

.workspace-sidebar:not(.is-open) {
  opacity: 0;
  pointer-events: none;
  transform: translateX(-100%);
}

.workspace-sidebar__brand {
  display: flex;
  align-items: center;
  gap: 11px;
  height: 72px;
  min-height: 72px;
  padding: 0 16px;
  overflow: hidden;
  border-bottom: 1px solid #e5eaf0;
  color: inherit;
}

.workspace-sidebar__brand-mark {
  display: grid;
  place-items: center;
  width: 42px;
  height: 42px;
  flex: 0 0 42px;
  border-radius: 12px;
  background: linear-gradient(145deg, #0a8c87, #176fc6);
  box-shadow: 0 9px 20px rgba(10, 140, 135, 0.22);
  color: #ffffff;
}

.workspace-sidebar__brand-mark :deep(svg) {
  width: 28px;
  height: 28px;
}

.workspace-sidebar__brand-copy {
  min-width: 0;
  font-family: Inter, 'PingFang SC', 'Microsoft YaHei', sans-serif;
}

.workspace-sidebar__brand-copy strong,
.workspace-sidebar__brand-copy small {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.workspace-sidebar__brand-copy strong {
  color: #17243b;
  font-size: 20px;
  font-weight: 700;
  line-height: 1;
  letter-spacing: 0.04em;
}

.workspace-sidebar__brand-copy small {
  margin-top: 6px;
  color: #78879d;
  font-size: 8px;
  font-weight: 750;
  line-height: 1;
  letter-spacing: 0.12em;
}

.workspace-sidebar__primary {
  display: grid;
  gap: 11px;
  padding: 13px 12px 10px;
}

.workspace-sidebar__home {
  position: relative;
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 42px;
  padding: 0 13px;
  border-radius: 9px;
  color: #4e5e75;
  font-size: 13px;
  font-weight: 600;
  text-decoration: none;
  transition: background 0.16s ease, color 0.16s ease;
}

.workspace-sidebar__home::before {
  position: absolute;
  top: 7px;
  bottom: 7px;
  left: -12px;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: #07958d;
  content: '';
  opacity: 0;
}

.workspace-sidebar__home:hover,
.workspace-sidebar__home.is-active {
  background: #eaf7f5;
  color: #087f79;
}

.workspace-sidebar__home.is-active::before {
  opacity: 1;
}

.workspace-sidebar__home .app-icon {
  font-size: 17px;
}

.workspace-sidebar__scroll {
  min-height: 0;
  flex: 1;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: #ccd7df transparent;
}

.workspace-sidebar__scroll::-webkit-scrollbar {
  width: 6px;
}

.workspace-sidebar__scroll::-webkit-scrollbar-thumb {
  border-radius: 99px;
  background: #ccd7df;
}

.workspace-sidebar__nav {
  padding: 1px 10px 14px;
}

.workspace-sidebar__section {
  padding: 5px 0 6px;
  border-top: 1px solid #eef2f5;
}

.workspace-sidebar__section:first-child {
  border-top: 0;
}

.workspace-sidebar__section-title {
  margin: 0;
  padding: 8px 9px 5px;
  color: #7d8ba0;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.25;
}

.workspace-sidebar__current-user {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 46px;
  padding: 5px 8px;
}

.workspace-sidebar__current-avatar {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  flex: 0 0 34px;
  border-radius: 50%;
  background: #108f88;
  color: #fff;
  font-size: 12px;
  font-weight: 700;
}

.workspace-sidebar__current-copy {
  min-width: 0;
}

.workspace-sidebar__current-copy strong,
.workspace-sidebar__current-copy small {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.workspace-sidebar__current-copy strong {
  font-size: 12.5px;
  font-weight: 650;
}

.workspace-sidebar__current-copy small {
  max-width: 158px;
  margin-top: 3px;
  color: #8794a7;
  font-size: 10px;
}

.workspace-sidebar__access-list {
  display: grid;
  gap: 1px;
  margin: 2px 0 2px 17px;
  padding-left: 13px;
  border-left: 1px solid #e0e7ec;
}

.workspace-sidebar__access-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 32px;
  padding: 0 8px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: #596980;
  cursor: pointer;
  font: 500 11.5px/1.2 'Segoe UI Variable Text', 'Microsoft YaHei UI', sans-serif;
  text-align: left;
  text-decoration: none;
  transition: background 0.15s ease, color 0.15s ease;
}

.workspace-sidebar__access-item:hover,
.workspace-sidebar__access-item.is-active {
  background: #edf8f6;
  color: #087f79;
}

.workspace-sidebar__access-item:disabled {
  cursor: wait;
  opacity: 0.66;
}

.workspace-sidebar__access-item.is-loading .workspace-sidebar__access-tail {
  animation: workspace-cloud-drive-pulse 0.8s ease-in-out infinite alternate;
}

.workspace-sidebar__access-item .app-icon {
  flex: 0 0 auto;
  font-size: 13px;
}

.workspace-sidebar__access-item > span {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.workspace-sidebar__access-tail {
  color: #9aa7b7;
  font-size: 11px !important;
}

@keyframes workspace-cloud-drive-pulse {
  from { opacity: 0.35; transform: translateX(-1px); }
  to { opacity: 1; transform: translateX(1px); }
}

.workspace-sidebar__footer {
  max-height: 46vh;
  overflow-y: auto;
  padding: 8px 10px 9px;
  border-top: 1px solid #e7ecef;
  background: rgba(255, 255, 255, 0.97);
}

.workspace-sidebar__shortcuts {
  padding: 1px 0 7px;
}

.workspace-sidebar__shortcuts-title {
  display: block;
  padding: 2px 9px 6px;
  color: #7d8ba0;
  font-size: 10.5px;
  font-weight: 600;
}

.workspace-sidebar__shortcuts-list {
  display: grid;
  gap: 2px;
}

.workspace-sidebar__shortcut {
  display: flex;
  align-items: center;
  gap: 9px;
  min-height: 31px;
  padding: 0 9px;
  border-radius: 7px;
  color: #596980;
  font-size: 11.5px;
  font-weight: 520;
  text-decoration: none;
  transition: background 0.15s ease, color 0.15s ease;
}

.workspace-sidebar__shortcut:hover,
.workspace-sidebar__shortcut.is-active {
  background: #edf8f6;
  color: #087f79;
}

.workspace-sidebar__shortcut > .app-icon {
  width: 20px;
  height: 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 20px;
  border-radius: 6px;
  background: #f0f7f6;
  color: #0a8c87;
  font-size: 13px;
}

html.dark .workspace-sidebar,
html.dark .workspace-sidebar__footer {
  border-color: #343638;
  background: #141414;
  color: #e5eaf3;
}

html.dark .workspace-sidebar__brand,
html.dark .workspace-sidebar__section,
html.dark .workspace-sidebar__access-list {
  border-color: #343638;
}

html.dark .workspace-sidebar__brand-copy strong,
html.dark .workspace-sidebar__current-copy strong {
  color: #e5eaf3;
}

html.dark .workspace-sidebar__brand-copy small,
html.dark .workspace-sidebar__section-title,
html.dark .workspace-sidebar__shortcuts-title,
html.dark .workspace-sidebar__current-copy small {
  color: #9da4ad;
}

html.dark .workspace-sidebar__home,
html.dark .workspace-sidebar__access-item,
html.dark .workspace-sidebar__shortcut {
  color: #c4c9d1;
}

html.dark .workspace-sidebar__home:hover,
html.dark .workspace-sidebar__home.is-active,
html.dark .workspace-sidebar__access-item:hover,
html.dark .workspace-sidebar__access-item.is-active,
html.dark .workspace-sidebar__shortcut:hover,
html.dark .workspace-sidebar__shortcut.is-active {
  background: rgba(var(--el-color-primary-rgb), 0.16);
  color: var(--el-color-primary);
}

html.dark .workspace-sidebar__shortcut > .app-icon {
  background: #242626;
}

@media (max-width: 992px) {
  .workspace-sidebar {
    position: fixed;
    inset: 0 auto 0 0;
    z-index: 800;
    width: min(82vw, var(--sidebar-width, 256px));
    min-width: 0;
    transform: translateX(-105%);
    transition: transform 0.24s cubic-bezier(0.16, 1, 0.3, 1);
  }

  .workspace-sidebar.is-open {
    transform: translateX(0);
  }
}

@media (prefers-reduced-motion: reduce) {
  .workspace-sidebar,
  .workspace-sidebar__home,
  .workspace-sidebar__access-item,
  .workspace-sidebar__shortcut {
    transition: none;
  }

  .workspace-sidebar__access-item.is-loading .workspace-sidebar__access-tail {
    animation: none;
  }
}
</style>
