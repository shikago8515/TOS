<template>
  <aside class="admin-sidebar">
    <RouterLink class="admin-sidebar__brand" to="/admin" @click="emit('close-mobile')">
      <span class="admin-sidebar__brand-mark"><TosBrandLogo /></span>
      <span class="admin-sidebar__brand-copy">
        <strong>TOS</strong>
        <small>ADMIN CONTROL PLANE</small>
      </span>
    </RouterLink>

    <nav class="admin-sidebar__navigation" :aria-label="t('adminConsole.navigation')">
      <section class="admin-sidebar__group">
        <span class="admin-sidebar__group-label">{{ t('adminConsole.management') }}</span>
        <RouterLink
          v-for="item in adminNavigationItems"
          :key="item.id"
          class="admin-sidebar__item"
          exact-active-class="is-active"
          :to="item.path"
          @click="emit('close-mobile')"
        >
          <span class="admin-sidebar__item-icon" aria-hidden="true">
            <ElIcon><component :is="navigationIcons[item.icon]" /></ElIcon>
          </span>
          <span class="admin-sidebar__item-copy">
            <strong>{{ sidebarTitle(item.id, item.titleKey) }}</strong>
          </span>
        </RouterLink>
      </section>

    </nav>

  </aside>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { ElIcon } from 'element-plus'

import { adminNavigationItems } from '../adminNavigation'
import { adminNavigationIcons as navigationIcons } from '../adminNavigationIcons'
import TosBrandLogo from '../../shared/ui/TosBrandLogo.vue'

defineOptions({ name: 'AdminSidebar' })

const emit = defineEmits<{ 'close-mobile': [] }>()
const { t } = useI18n()

function sidebarTitle(itemId: string, titleKey: string): string {
  if (itemId === 'identity-access') return '账号管理'
  if (itemId === 'cloud-drive-groups') return '云盘群组'
  return t(titleKey)
}
</script>

<style scoped>
.admin-sidebar {
  position: relative;
  z-index: 30;
  min-width: 0;
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--admin-border);
  background: #ffffff;
  box-shadow: 8px 0 24px rgba(23, 36, 59, 0.025);
}

.admin-sidebar__brand {
  height: 72px;
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 0 16px;
  overflow: hidden;
  border-bottom: 1px solid var(--admin-border);
  color: inherit;
  text-decoration: none;
}

.admin-sidebar__brand-mark {
  flex: 0 0 42px;
  width: 42px;
  height: 42px;
  display: grid;
  place-items: center;
  border-radius: 12px;
  background: linear-gradient(145deg, #0a8c87, #176fc6);
  color: #ffffff;
  box-shadow: 0 9px 20px rgba(10, 140, 135, 0.22);
}

.admin-sidebar__brand-mark svg {
  width: 28px;
  height: 28px;
}

.admin-sidebar__brand-copy,
.admin-sidebar__item-copy {
  min-width: 0;
}

.admin-sidebar__brand-copy strong,
.admin-sidebar__brand-copy small,
.admin-sidebar__item-copy strong {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.admin-sidebar__brand-copy strong {
  color: var(--admin-navy);
  font-size: 20px;
  line-height: 1;
  letter-spacing: 0.04em;
}

.admin-sidebar__brand-copy small {
  margin-top: 6px;
  color: #78879d;
  font-size: 8px;
  font-weight: 750;
  letter-spacing: 0.12em;
}

.admin-sidebar__navigation {
  flex: 1;
  padding: 20px 12px 24px;
  overflow-y: auto;
}

.admin-sidebar__group + .admin-sidebar__group {
  margin-top: 24px;
}

.admin-sidebar__group-label {
  display: block;
  margin: 0 17px 18px;
  overflow: hidden;
  color: #77869a;
  font-size: 12px;
  font-weight: 750;
  letter-spacing: 0.02em;
  white-space: nowrap;
}

.admin-sidebar__item {
  position: relative;
  min-height: 52px;
  display: flex;
  align-items: center;
  gap: 13px;
  padding: 6px 18px;
  border: 0;
  border-radius: 10px;
  color: #5c6f88;
  text-decoration: none;
  transition: background 0.18s ease, color 0.18s ease;
}

.admin-sidebar__item + .admin-sidebar__item {
  margin-top: 5px;
}

.admin-sidebar__item:nth-of-type(5) {
  margin-top: 28px;
}

.admin-sidebar__item:nth-of-type(5)::before {
  position: absolute;
  top: -14px;
  right: 10px;
  left: 10px;
  height: 1px;
  background: #edf1f4;
  content: '';
}

.admin-sidebar__item:hover {
  background: #f3f8f8;
  color: #158c86;
}

.admin-sidebar__item.is-active {
  background: linear-gradient(90deg, #eefafa 0%, #edf7f7 100%);
  color: #078b84;
}

.admin-sidebar__item.is-active::after {
  position: absolute;
  top: 0;
  bottom: 0;
  left: -7px;
  width: 4px;
  border-radius: 0 2px 2px 0;
  background: #13aaa1;
  content: '';
}

.admin-sidebar__item-icon {
  flex: 0 0 24px;
  width: 24px;
  height: 28px;
  display: grid;
  place-items: center;
  color: #7d8da5;
  font-size: 21px;
}

.admin-sidebar__item-icon :deep(.el-icon) {
  width: 21px;
  height: 21px;
}

.admin-sidebar__item.is-active .admin-sidebar__item-icon {
  color: #13a79f;
}

.admin-sidebar__item-copy {
  flex: 1;
}

.admin-sidebar__item-copy strong {
  font-size: 14px;
  font-weight: 720;
}

.admin-sidebar__item-arrow {
  flex: 0 0 auto;
  font-size: 12px;
}

:global(.admin-shell--collapsed .admin-sidebar__brand) {
  padding-inline: 11px;
}

:global(.admin-shell--collapsed .admin-sidebar__brand-copy),
:global(.admin-shell--collapsed .admin-sidebar__group-label),
:global(.admin-shell--collapsed .admin-sidebar__item-copy),
:global(.admin-shell--collapsed .admin-sidebar__item-arrow) {
  display: none;
}

:global(.admin-shell--collapsed .admin-sidebar__navigation) {
  padding-inline: 10px;
}

:global(.admin-shell--collapsed .admin-sidebar__item) {
  justify-content: center;
  padding-inline: 6px;
}

:global(.admin-shell--collapsed .admin-sidebar__item.is-active::after) {
  left: -10px;
}

:global(html.dark .admin-sidebar) {
  background: #14181f;
}

:global(html.dark .admin-sidebar__item:hover) {
  background: #1b2028;
  color: #69d3cc;
}

:global(html.dark .admin-sidebar__item.is-active) {
  background: rgba(10, 140, 135, 0.15);
  color: #69d3cc;
}

:global(html.dark .admin-sidebar__item-icon) {
  color: #8f9caf;
}

:global(html.dark .admin-sidebar__item.is-active .admin-sidebar__item-icon) {
  color: #69d3cc;
}

:global(html.dark .admin-sidebar__item:nth-of-type(5)::before) {
  background: #2a313b;
}

:global(html.dark .admin-sidebar__brand-copy strong) {
  color: #e6edf7;
}

@media (max-width: 820px) {
  :global(.admin-shell--collapsed .admin-sidebar__brand-copy),
  :global(.admin-shell--collapsed .admin-sidebar__group-label),
  :global(.admin-shell--collapsed .admin-sidebar__item-copy),
  :global(.admin-shell--collapsed .admin-sidebar__item-arrow) {
    display: block;
  }

  :global(.admin-shell--collapsed .admin-sidebar__item) {
    justify-content: flex-start;
    padding-inline: 10px;
  }
}
</style>
