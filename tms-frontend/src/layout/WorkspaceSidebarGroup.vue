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
}

.workspace-group__trigger {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 42px;
  padding: 5px 9px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: #2e3c55;
  cursor: pointer;
  text-align: left;
  transition: background 0.16s ease, color 0.16s ease;
}

.workspace-group__trigger:hover {
  background: #f3f7f8;
  color: #087e78;
}

.workspace-group--current .workspace-group__trigger {
  min-height: 46px;
  padding-inline: 8px;
}

.workspace-group--compact .workspace-group__trigger {
  min-height: 40px;
}

.workspace-group__avatar {
  --workspace-accent: #0f8f88;
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 29px;
  height: 29px;
  flex: 0 0 29px;
  border: 2px solid #fff;
  border-radius: 50%;
  background: color-mix(in srgb, var(--workspace-accent) 14%, #fff);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--workspace-accent) 25%, transparent);
  color: var(--workspace-accent);
  font: 700 9.5px/1 Bahnschrift, 'Segoe UI', sans-serif;
  letter-spacing: -0.01em;
}

.workspace-group--current .workspace-group__avatar {
  width: 34px;
  height: 34px;
  flex-basis: 34px;
  background: var(--workspace-accent);
  color: #fff;
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--workspace-accent) 28%, transparent);
}

.workspace-group__online {
  position: absolute;
  right: -2px;
  bottom: -1px;
  width: 9px;
  height: 9px;
  border: 2px solid #fff;
  border-radius: 50%;
  background: #11a87f;
}

.workspace-group__functional-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 29px;
  height: 29px;
  flex: 0 0 29px;
  border-radius: 8px;
  background: #edf7f6;
  color: #118c85;
  font-size: 15px;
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
  color: inherit;
  font-size: 12.5px;
  font-weight: 650;
}

.workspace-group__heading small {
  margin-top: 2px;
  color: #8a97aa;
  font-size: 10px;
}

.workspace-group__chevron {
  flex: 0 0 auto;
  color: #93a1b3;
  font-size: 13px;
}

.workspace-group__tree {
  position: relative;
  margin: 1px 0 5px 17px;
  padding: 1px 0 2px 13px;
}

.workspace-group__tree::before {
  position: absolute;
  top: 0;
  bottom: 5px;
  left: 0;
  width: 1px;
  background: #e0e7ec;
  content: '';
}

.workspace-group__category,
.workspace-group__parent-trigger,
.workspace-group__module {
  display: flex;
  align-items: center;
  width: calc(100% - 2px);
  min-width: 0;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: #52627a;
  text-decoration: none;
  transition: background 0.15s ease, color 0.15s ease;
}

.workspace-group__category,
.workspace-group__parent-trigger {
  justify-content: space-between;
  min-height: 31px;
  padding: 0 8px;
  cursor: pointer;
  font: 600 11.5px/1.25 'Segoe UI Variable Text', 'Microsoft YaHei UI', sans-serif;
  text-align: left;
}

.workspace-group__category:hover,
.workspace-group__parent-trigger:hover,
.workspace-group__module:hover {
  background: #f1f7f7;
  color: #087e78;
}

.workspace-group__category .app-icon,
.workspace-group__parent-trigger .app-icon {
  flex: 0 0 auto;
  font-size: 11px;
}

.workspace-group__parent {
  min-width: 0;
}

.workspace-group__module {
  gap: 8px;
  min-height: 31px;
  margin: 1px 0;
  padding: 0 8px;
  font-size: 11.5px;
  font-weight: 500;
}

.workspace-group__module--nested {
  padding-left: 17px;
}

.workspace-group__module > .app-icon {
  flex: 0 0 auto;
  color: #8290a3;
  font-size: 13px;
}

.workspace-group__module > span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.workspace-group__module.is-active {
  background: #e8f7f5;
  color: #087e78;
  font-weight: 650;
}

.workspace-group__module.is-active > .app-icon {
  color: #0b958c;
}

.workspace-tree-enter-active,
.workspace-tree-leave-active {
  overflow: hidden;
  transition: opacity 0.15s ease, transform 0.15s ease;
}

.workspace-tree-enter-from,
.workspace-tree-leave-to {
  opacity: 0;
  transform: translateY(-3px);
}

html.dark .workspace-group__trigger,
html.dark .workspace-group__category,
html.dark .workspace-group__parent-trigger,
html.dark .workspace-group__module {
  color: #c4c9d1;
}

html.dark .workspace-group__trigger:hover,
html.dark .workspace-group__category:hover,
html.dark .workspace-group__parent-trigger:hover,
html.dark .workspace-group__module:hover,
html.dark .workspace-group__module.is-active {
  background: rgba(var(--el-color-primary-rgb), 0.16);
  color: var(--el-color-primary);
}

html.dark .workspace-group__tree::before {
  background: #383a3d;
}

html.dark .workspace-group__functional-icon,
html.dark .workspace-group__avatar {
  border-color: #141414;
  background: #242628;
}

html.dark .workspace-group__online {
  border-color: #141414;
}

html.dark .workspace-group__heading small {
  color: #9299a3;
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
