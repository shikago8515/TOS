<template>
  <header class="workspace-header">
    <div class="workspace-header__context">
      <button
        class="workspace-header__menu"
        type="button"
        :title="sidebarToggleLabel"
        :aria-label="sidebarToggleLabel"
        @click="emit('toggle-sidebar')"
      >
        <AppIcon name="menu" />
      </button>

      <div class="workspace-header__breadcrumb" aria-label="Breadcrumb">
        <span>{{ text('工作台') }}</span>
        <small>/</small>
        <strong>{{ pageTitle }}</strong>
      </div>
    </div>

    <WorkspaceCommandSearch
      :items="searchItems"
      :placeholder="text('搜索人员、模块或任务')"
      :empty-text="text('没有匹配的人员、模块或任务')"
      @navigate="emit('navigate', $event)"
    />

    <div class="workspace-header__actions">
      <slot name="actions" />
    </div>
  </header>
</template>

<script setup lang="ts">
import { useAppLanguage } from '../shared/i18n/appLanguage'
import AppIcon from '../shared/ui/AppIcon.vue'
import WorkspaceCommandSearch from './WorkspaceCommandSearch.vue'
import type { WorkspaceSearchItem } from './workspaceNavigation'

defineProps<{
  pageTitle: string
  sidebarToggleLabel: string
  searchItems: readonly WorkspaceSearchItem[]
}>()

const emit = defineEmits<{
  navigate: [path: string]
  'toggle-sidebar': []
}>()

const { text } = useAppLanguage()
</script>

<style>
.workspace-header {
  position: relative;
  z-index: 520;
  display: grid;
  grid-template-columns: minmax(220px, 1fr) minmax(280px, 390px) max-content;
  align-items: center;
  gap: 22px;
  height: 72px;
  min-height: 72px;
  padding: 0 20px;
  border-bottom: 1px solid #e2e8ee;
  background: rgba(255, 255, 255, 0.96);
  backdrop-filter: blur(12px);
}

.workspace-header__context,
.workspace-header__actions {
  display: flex;
  align-items: center;
  min-width: 0;
}

.workspace-header__context {
  gap: 18px;
}

.workspace-header__actions {
  justify-content: flex-end;
  gap: 9px;
  min-width: max-content;
}

.workspace-header__menu {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 38px;
  height: 38px;
  flex: 0 0 38px;
  border: 1px solid #e0e7ed;
  border-radius: 9px;
  background: #fff;
  color: #516179;
  cursor: pointer;
  transition: border-color 0.16s ease, background 0.16s ease, color 0.16s ease;
}

.workspace-header__menu:hover {
  border-color: #9bd9d3;
  background: #eef9f7;
  color: #087f79;
}

.workspace-header__menu .app-icon {
  font-size: 17px;
}

.workspace-header__breadcrumb {
  display: flex;
  align-items: baseline;
  gap: 11px;
  min-width: 0;
  color: #53637a;
  font-size: 13px;
  white-space: nowrap;
}

.workspace-header__breadcrumb span {
  color: #364760;
  font-weight: 650;
}

.workspace-header__breadcrumb small {
  color: #a3afbd;
  font-size: 12px;
}

.workspace-header__breadcrumb strong {
  min-width: 0;
  overflow: hidden;
  color: #1f2e46;
  font-size: 13px;
  font-weight: 700;
  text-overflow: ellipsis;
}

html.dark .workspace-header {
  border-color: #343638;
  background: rgba(20, 20, 20, 0.96);
}

html.dark .workspace-header__menu {
  border-color: #3d3d3f;
  background: #1f1f1f;
  color: #cfd3dc;
}

html.dark .workspace-header__menu:hover {
  background: rgba(var(--el-color-primary-rgb), 0.16);
  color: var(--el-color-primary);
}

html.dark .workspace-header__breadcrumb,
html.dark .workspace-header__breadcrumb span {
  color: #bfc5ce;
}

html.dark .workspace-header__breadcrumb strong {
  color: #e5eaf3;
}

@media (max-width: 1500px) {
  .workspace-header {
    grid-template-columns: minmax(190px, 1fr) minmax(240px, 320px) max-content;
    gap: 14px;
    padding-inline: 16px;
  }
}

@media (max-width: 1100px) {
  .workspace-header {
    grid-template-columns: minmax(0, 1fr) max-content;
  }
}

@media (max-width: 820px) {
  .workspace-header {
    height: 60px;
    min-height: 60px;
    padding-inline: 12px;
  }
}

@media (max-width: 560px) {
  .workspace-header__breadcrumb span,
  .workspace-header__breadcrumb small {
    display: none;
  }

  .workspace-header__context {
    gap: 10px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .workspace-header__menu {
    transition: none;
  }
}
</style>
