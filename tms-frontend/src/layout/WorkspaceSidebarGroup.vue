<template>
  <section
    class="workspace-group"
    :class="{
      'workspace-group--current': current,
      'workspace-group--compact': compact,
      'is-expanded': expanded,
    }"
  >
    <button
      class="workspace-group__trigger"
      type="button"
      :aria-expanded="expanded"
      @click="emit('toggle-group', group.id)"
    >
      <UserAvatar
        v-if="current && group.identity"
        class="workspace-group__avatar"
        :user-id="authStore.user?.id || ''"
        :display-name="authStore.displayName"
        :username="authStore.user?.username || ''"
        :size="34"
        show-status
      />
      <span
        v-else-if="group.identity"
        class="workspace-group__avatar"
        :style="{ '--workspace-accent': group.identity.accent }"
        aria-hidden="true"
      >
        {{ group.identity.initials }}
        <span v-if="current" class="workspace-group__online" />
      </span>
      <span v-else class="workspace-group__functional-icon" aria-hidden="true">
        <AppIcon :name="groupIcon" />
      </span>

      <span class="workspace-group__heading">
        <strong>{{ group.displayLabel }}</strong>
        <small v-if="current">{{ text('我的功能') }}</small>
      </span>
      <AppIcon
        :name="expanded ? 'chevron-down' : 'chevron-right'"
        class="workspace-group__chevron"
      />
    </button>

    <transition name="workspace-tree">
      <div v-show="expanded" class="workspace-group__tree">
        <template v-for="category in group.categories" :key="category.id">
          <button
            v-if="!group.hasSingleCategory"
            class="workspace-group__category"
            type="button"
            :aria-expanded="expandedCategories.has(category.id)"
            @click="emit('toggle-category', category.id)"
          >
            <span>{{ getCategoryLabel(category.cat) }}</span>
            <AppIcon
              :name="expandedCategories.has(category.id) ? 'chevron-down' : 'chevron-right'"
            />
          </button>

          <template v-if="group.hasSingleCategory || expandedCategories.has(category.id)">
            <div
              v-for="parent in category.parents"
              :key="parent.id"
              class="workspace-group__parent"
            >
              <button
                class="workspace-group__parent-trigger"
                type="button"
                :aria-expanded="isParentExpanded(parent.parent.id)"
                @click="emit('toggle-parent', parent.parent.id)"
              >
                <span>{{ getParentLabel(parent.parent) }}</span>
                <AppIcon
                  :name="isParentExpanded(parent.parent.id) ? 'chevron-down' : 'chevron-right'"
                />
              </button>
              <template v-if="isParentExpanded(parent.parent.id)">
                <RouterLink
                  v-for="module in parent.modules"
                  :key="module.id"
                  class="workspace-group__module workspace-group__module--nested"
                  :class="{ 'is-active': activeRouteName === module.routeName }"
                  :to="module.path"
                >
                  <AppIcon :name="getModuleIcon(module)" />
                  <span>{{ getModuleLabel(module) }}</span>
                </RouterLink>
              </template>
            </div>

            <RouterLink
              v-for="module in category.modules"
              :key="module.id"
              class="workspace-group__module"
              :class="{
                'workspace-group__module--nested': !group.hasSingleCategory,
                'is-active': activeRouteName === module.routeName,
              }"
              :to="module.path"
            >
              <AppIcon :name="getModuleIcon(module)" />
              <span>{{ getModuleLabel(module) }}</span>
            </RouterLink>
          </template>
        </template>
      </div>
    </transition>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink } from 'vue-router'

import { useAuthStore } from '../app/stores/authStore'
import type {
  TosModuleCategory,
  TosModuleDefinition,
  TosModuleGroup,
  TosNavParentDefinition,
} from '../domain/moduleCatalog'
import { tosModuleCategoryLabels } from '../domain/moduleCatalog'
import UserAvatar from '../features/avatar/UserAvatar.vue'
import { useAppLanguage } from '../shared/i18n/appLanguage'
import AppIcon from '../shared/ui/AppIcon.vue'
import type { SidebarGroup } from './workspaceNavigation'

const props = withDefaults(
  defineProps<{
    group: SidebarGroup
    expanded: boolean
    expandedCategories: ReadonlySet<string>
    activeRouteName: string
    isParentExpanded: (parentId: string) => boolean
    getModuleIcon: (module: TosModuleDefinition) => string
    current?: boolean
    compact?: boolean
  }>(),
  {
    current: false,
    compact: false,
  },
)

const emit = defineEmits<{
  'toggle-group': [groupId: TosModuleGroup]
  'toggle-category': [categoryId: string]
  'toggle-parent': [parentId: string]
}>()

const { isEnglish, text } = useAppLanguage()
const authStore = useAuthStore()
const groupIcon = computed(() => {
  const firstModule = props.group.categories.flatMap((category) => [
    ...category.modules,
    ...category.parents.flatMap((parent) => parent.modules),
  ])[0]
  return firstModule ? props.getModuleIcon(firstModule) : 'layers'
})

function getModuleLabel(module: TosModuleDefinition): string {
  return isEnglish.value ? module.navLabelEn : module.navLabel
}

function getCategoryLabel(category: TosModuleCategory): string {
  const labels = tosModuleCategoryLabels[category]
  return isEnglish.value ? labels.labelEn : labels.label
}

function getParentLabel(parent: TosNavParentDefinition): string {
  return isEnglish.value ? parent.labelEn : parent.label
}
</script>

<style>
.workspace-group {
  min-width: 0;
  margin-bottom: 2px;
}

.workspace-group__trigger {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 38px;
  padding: 5px 10px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: #334155;
  cursor: pointer;
  text-align: left;
  transition: all 0.15s cubic-bezier(0.2, 0, 0, 1);
}

.workspace-group__trigger:hover {
  background: #ffffff;
  border-color: #e2e8f0;
  color: #0f766e;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
}

.workspace-group.is-expanded .workspace-group__trigger {
  background: #ffffff;
  border-color: #e2e8f0;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.03);
}

.workspace-group--current .workspace-group__trigger {
  min-height: 44px;
  padding: 5px 10px;
  background: #ffffff;
  border-color: #e2e8f0;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.04);
}

.workspace-group--compact .workspace-group__trigger {
  min-height: 35px;
}

.workspace-group__avatar {
  --workspace-accent: #0d9488;
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  flex: 0 0 26px;
  border: 2px solid #fff;
  border-radius: 50%;
  background: color-mix(in srgb, var(--workspace-accent) 14%, #fff);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
  color: var(--workspace-accent);
  font: 700 9px/1 Bahnschrift, 'Segoe UI', -apple-system, sans-serif;
  letter-spacing: -0.01em;
}

.workspace-group--current .workspace-group__avatar {
  width: 32px;
  height: 32px;
  flex-basis: 32px;
  background: var(--workspace-accent);
  color: #fff;
  box-shadow: 0 2px 5px rgba(13, 148, 136, 0.28);
}

.workspace-group__online {
  position: absolute;
  right: -1px;
  bottom: -1px;
  width: 8px;
  height: 8px;
  border: 1.5px solid #fff;
  border-radius: 50%;
  background: #10b981;
  box-shadow: 0 0 0 1px rgba(16, 185, 129, 0.3);
}

.workspace-group__functional-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  flex: 0 0 26px;
  border-radius: 7px;
  background: #ccfbf1;
  color: #0d9488;
  font-size: 14px;
}

.workspace-group__heading {
  min-width: 0;
  flex: 1;
}

.workspace-group__heading strong,
.workspace-group__heading small {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.workspace-group__heading strong {
  color: #0f172a;
  font-size: 12.5px;
  font-weight: 650;
  line-height: 1.25;
}

.workspace-group__heading small {
  margin-top: 1px;
  color: #64748b;
  font-size: 10px;
  font-weight: 500;
}

.workspace-group__chevron {
  flex: 0 0 auto;
  color: #94a3b8;
  font-size: 12px;
  transition: transform 0.2s cubic-bezier(0.2, 0, 0, 1), color 0.15s ease;
}

.workspace-group__trigger:hover .workspace-group__chevron,
.workspace-group.is-expanded .workspace-group__chevron {
  color: #475569;
}

.workspace-group__tree {
  position: relative;
  margin: 3px 0 6px 16px;
  padding: 2px 0 2px 10px;
}

.workspace-group__tree::before {
  position: absolute;
  top: 2px;
  bottom: 4px;
  left: 0;
  width: 1.5px;
  background: #e2e8f0;
  content: '';
}

.workspace-group__category,
.workspace-group__parent-trigger,
.workspace-group__module {
  display: flex;
  align-items: center;
  width: 100%;
  min-width: 0;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: #475569;
  text-decoration: none;
  transition: all 0.15s cubic-bezier(0.2, 0, 0, 1);
}

.workspace-group__category,
.workspace-group__parent-trigger {
  justify-content: space-between;
  min-height: 29px;
  padding: 0 8px;
  cursor: pointer;
  font: 600 11.5px/1.25 -apple-system, BlinkMacSystemFont, 'Segoe UI Variable Text', 'Segoe UI', 'Microsoft YaHei UI', sans-serif;
  text-align: left;
}

.workspace-group__category:hover,
.workspace-group__parent-trigger:hover {
  background: #ffffff;
  border-color: #e2e8f0;
  color: #0f766e;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.03);
}

.workspace-group__category .app-icon,
.workspace-group__parent-trigger .app-icon {
  flex: 0 0 auto;
  font-size: 11px;
  color: #94a3b8;
}

.workspace-group__parent {
  min-width: 0;
}

.workspace-group__module {
  gap: 8px;
  min-height: 31px;
  margin: 2px 0;
  padding: 0 8px;
  font-size: 12px;
  font-weight: 500;
}

.workspace-group__module--nested {
  padding-left: 14px;
}

.workspace-group__module > .app-icon {
  flex: 0 0 auto;
  color: #64748b;
  font-size: 13px;
  transition: color 0.15s ease;
}

.workspace-group__module:hover {
  background: #ffffff;
  border-color: #e2e8f0;
  color: #0d9488;
  transform: translateX(2px);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
}

.workspace-group__module:hover > .app-icon {
  color: #0d9488;
}

.workspace-group__module > span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.workspace-group__module.is-active {
  background: #0d9488;
  border-color: #0d9488;
  color: #ffffff !important;
  font-weight: 600;
  box-shadow: 0 2px 6px rgba(13, 148, 136, 0.28);
}

.workspace-group__module.is-active > .app-icon {
  color: #ffffff;
}

.workspace-tree-enter-active,
.workspace-tree-leave-active {
  overflow: hidden;
  transition: opacity 0.15s ease, transform 0.15s ease;
}

.workspace-tree-enter-from,
.workspace-tree-leave-to {
  opacity: 0;
  transform: translateY(-2px);
}

html.dark .workspace-group__trigger,
html.dark .workspace-group__category,
html.dark .workspace-group__parent-trigger,
html.dark .workspace-group__module {
  color: #94a3b8;
}

html.dark .workspace-group__heading strong {
  color: #f1f5f9;
}

html.dark .workspace-group__heading small {
  color: #64748b;
}

html.dark .workspace-group__trigger:hover,
html.dark .workspace-group__category:hover,
html.dark .workspace-group__parent-trigger:hover,
html.dark .workspace-group.is-expanded .workspace-group__trigger {
  background: rgba(255, 255, 255, 0.05);
  border-color: #26292d;
  color: #f1f5f9;
}

html.dark .workspace-group--current .workspace-group__trigger {
  background: #1a1d21;
  border-color: #26292d;
}

html.dark .workspace-group__module:hover {
  background: rgba(255, 255, 255, 0.06);
  border-color: #26292d;
  color: #2dd4bf;
}

html.dark .workspace-group__module.is-active {
  background: #0d9488;
  border-color: #0d9488;
  color: #ffffff;
  box-shadow: 0 2px 6px rgba(13, 148, 136, 0.35);
}

html.dark .workspace-group__tree::before {
  background: #26292d;
}

html.dark .workspace-group__functional-icon,
html.dark .workspace-group__avatar {
  border-color: #131518;
  background: #1e2227;
}

html.dark .workspace-group__online {
  border-color: #131518;
}

@media (prefers-reduced-motion: reduce) {
  .workspace-group__trigger,
  .workspace-group__category,
  .workspace-group__parent-trigger,
  .workspace-group__module,
  .workspace-tree-enter-active,
  .workspace-tree-leave-active {
    transition: none;
  }
}
</style>
