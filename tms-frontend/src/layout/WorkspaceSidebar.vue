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

        <section v-if="sections.generalTools" class="workspace-sidebar__section">
          <h2 class="workspace-sidebar__section-title">{{ text('通用工具') }}</h2>
          <WorkspaceSidebarGroup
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
        </section>
      </nav>
    </div>

    <div
      v-if="authStore.canUsePortal || authStore.canManageUsers"
      class="workspace-sidebar__footer"
    >
      <nav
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
  border-right: 1px solid #e2e8f0;
  background: #f8fafc;
  color: #1e293b;
  box-shadow: 1px 0 3px 0 rgba(0, 0, 0, 0.02), 4px 0 16px -4px rgba(15, 23, 42, 0.03);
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
  border-bottom: 1px solid #e2e8f0;
  background: #f8fafc;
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
  font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif;
}

.workspace-sidebar__brand-copy strong,
.workspace-sidebar__brand-copy small {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.workspace-sidebar__brand-copy strong {
  color: #0f172a;
  font-size: 20px;
  font-weight: 750;
  line-height: 1.1;
  letter-spacing: 0.02em;
}

.workspace-sidebar__brand-copy small {
  margin-top: 4px;
  color: #64748b;
  font-size: 8.5px;
  font-weight: 700;
  line-height: 1;
  letter-spacing: 0.12em;
}

.workspace-sidebar__primary {
  display: grid;
  gap: 8px;
  padding: 12px 10px 8px;
}

.workspace-sidebar__home {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 38px;
  padding: 0 12px;
  border-radius: 8px;
  border: 1px solid transparent;
  color: #475569;
  font-size: 13px;
  font-weight: 550;
  text-decoration: none;
  transition: all 0.15s cubic-bezier(0.2, 0, 0, 1);
}

.workspace-sidebar__home::before {
  position: absolute;
  top: 8px;
  bottom: 8px;
  left: 0;
  width: 3.5px;
  border-radius: 0 4px 4px 0;
  background: #0d9488;
  content: '';
  opacity: 0;
  transition: opacity 0.15s ease;
}

.workspace-sidebar__home:hover {
  background: #ffffff;
  border-color: #e2e8f0;
  color: #0f766e;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
}

.workspace-sidebar__home.is-active {
  background: #ffffff;
  border-color: #e2e8f0;
  color: #0d9488;
  font-weight: 650;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.08), 0 1px 2px rgba(15, 23, 42, 0.04);
}

.workspace-sidebar__home.is-active::before {
  opacity: 1;
}

.workspace-sidebar__home .app-icon {
  font-size: 16px;
  color: #64748b;
  transition: color 0.15s ease;
}

.workspace-sidebar__home:hover .app-icon,
.workspace-sidebar__home.is-active .app-icon {
  color: #0d9488;
}

.workspace-sidebar__scroll {
  min-height: 0;
  flex: 1;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: #cbd5e1 transparent;
}

.workspace-sidebar__scroll::-webkit-scrollbar {
  width: 4px;
}

.workspace-sidebar__scroll::-webkit-scrollbar-thumb {
  border-radius: 99px;
  background: #cbd5e1;
}

.workspace-sidebar__nav {
  padding: 4px 8px 14px;
}

.workspace-sidebar__section {
  padding: 8px 0;
  border-top: 1px solid #edf2f7;
}

.workspace-sidebar__section:first-child {
  border-top: 0;
}

.workspace-sidebar__section-title {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  padding: 6px 8px 6px;
  color: #64748b;
  font-size: 11px;
  font-weight: 700;
  line-height: 1.25;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.workspace-sidebar__current-user {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 44px;
  padding: 6px 10px;
  border-radius: 8px;
  background: #ffffff;
  border: 1px solid #e2e8f0;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
}

.workspace-sidebar__current-avatar {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  flex: 0 0 32px;
  border-radius: 50%;
  background: #0d9488;
  color: #fff;
  font-size: 12px;
  font-weight: 700;
  box-shadow: 0 2px 4px rgba(13, 148, 136, 0.2);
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
  color: #0f172a;
}

.workspace-sidebar__current-copy small {
  max-width: 158px;
  margin-top: 2px;
  color: #64748b;
  font-size: 10px;
}

.workspace-sidebar__access-list {
  display: grid;
  gap: 2px;
  margin: 4px 0 2px 14px;
  padding-left: 10px;
  border-left: 1.5px solid #e2e8f0;
}

.workspace-sidebar__access-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 30px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: #475569;
  cursor: pointer;
  font: 500 12px/1.2 -apple-system, BlinkMacSystemFont, 'Segoe UI Variable Text', 'Segoe UI', 'Microsoft YaHei UI', sans-serif;
  text-align: left;
  text-decoration: none;
  transition: all 0.15s cubic-bezier(0.2, 0, 0, 1);
}

.workspace-sidebar__access-item:hover,
.workspace-sidebar__access-item.is-active {
  background: #ffffff;
  border-color: #e2e8f0;
  color: #0d9488;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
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
  color: #94a3b8;
  font-size: 11px !important;
}

@keyframes workspace-cloud-drive-pulse {
  from { opacity: 0.35; transform: translateX(-1px); }
  to { opacity: 1; transform: translateX(1px); }
}

.workspace-sidebar__footer {
  flex-shrink: 0;
  padding: 8px 10px 10px;
  border-top: 1px solid #e2e8f0;
  background: #f8fafc;
}

.workspace-sidebar__shortcuts {
  padding: 1px 0 6px;
}

.workspace-sidebar__shortcuts-title {
  display: block;
  padding: 2px 8px 6px;
  color: #64748b;
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.workspace-sidebar__shortcuts-list {
  display: grid;
  gap: 3px;
}

.workspace-sidebar__shortcut {
  display: flex;
  align-items: center;
  gap: 9px;
  min-height: 32px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: 7px;
  color: #475569;
  font-size: 12px;
  font-weight: 550;
  text-decoration: none;
  transition: all 0.15s cubic-bezier(0.2, 0, 0, 1);
}

.workspace-sidebar__shortcut:hover {
  background: #ffffff;
  border-color: #e2e8f0;
  color: #0f766e;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
}

.workspace-sidebar__shortcut.is-active {
  background: #ffffff;
  border-color: #e2e8f0;
  color: #0d9488;
  font-weight: 650;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.08), 0 1px 2px rgba(15, 23, 42, 0.04);
}

.workspace-sidebar__shortcut > .app-icon {
  width: 22px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 22px;
  border-radius: 6px;
  background: #e2e8f0;
  color: #0d9488;
  font-size: 13px;
  transition: background 0.15s ease;
}

.workspace-sidebar__shortcut:hover > .app-icon,
.workspace-sidebar__shortcut.is-active > .app-icon {
  background: #ccfbf1;
}

html.dark .workspace-sidebar,
html.dark .workspace-sidebar__brand,
html.dark .workspace-sidebar__footer {
  border-color: #26292d;
  background: #131518;
  color: #e2e8f0;
}

html.dark .workspace-sidebar {
  box-shadow: 1px 0 4px 0 rgba(0, 0, 0, 0.25);
}

html.dark .workspace-sidebar__section,
html.dark .workspace-sidebar__access-list {
  border-color: #26292d;
}

html.dark .workspace-sidebar__brand-copy strong,
html.dark .workspace-sidebar__current-copy strong {
  color: #f1f5f9;
}

html.dark .workspace-sidebar__brand-copy small,
html.dark .workspace-sidebar__section-title,
html.dark .workspace-sidebar__shortcuts-title,
html.dark .workspace-sidebar__current-copy small {
  color: #94a3b8;
}

html.dark .workspace-sidebar__home,
html.dark .workspace-sidebar__access-item,
html.dark .workspace-sidebar__shortcut {
  color: #94a3b8;
}

html.dark .workspace-sidebar__home:hover,
html.dark .workspace-sidebar__access-item:hover,
html.dark .workspace-sidebar__shortcut:hover {
  background: rgba(255, 255, 255, 0.05);
  border-color: #26292d;
  color: #f1f5f9;
}

html.dark .workspace-sidebar__home.is-active,
html.dark .workspace-sidebar__access-item.is-active,
html.dark .workspace-sidebar__shortcut.is-active {
  background: rgba(13, 148, 136, 0.18);
  border-color: rgba(13, 148, 136, 0.35);
  color: #2dd4bf;
}

html.dark .workspace-sidebar__shortcut > .app-icon {
  background: #1e2227;
  color: #2dd4bf;
}

html.dark .workspace-sidebar__shortcut:hover > .app-icon,
html.dark .workspace-sidebar__shortcut.is-active > .app-icon {
  background: rgba(13, 148, 136, 0.3);
}

html.dark .workspace-sidebar__current-user {
  background: #1a1d21;
  border-color: #26292d;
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
