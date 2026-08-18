<template>
  <header class="admin-header">
    <div class="admin-header__context">
      <button
        class="admin-header__tool admin-header__menu-toggle"
        type="button"
        :aria-label="sidebarToggleLabel"
        @click="emit('toggle-sidebar')"
      >
        <ElIcon><Expand v-if="sidebarCollapsed" /><Fold v-else /></ElIcon>
      </button>

      <span class="admin-header__page-icon" aria-hidden="true">
        <ElIcon>
          <component :is="pageIcon" />
        </ElIcon>
      </span>
      <span class="admin-header__page-copy">
        <strong>{{ pageTitle }}</strong>
        <small v-if="pageSubtitle">{{ pageSubtitle }}</small>
      </span>
    </div>

    <div ref="searchRootRef" class="admin-header__search" :class="{ 'is-open': searchOpen }">
      <div class="admin-command-input">
        <ElIcon class="admin-command-input__icon"><Search /></ElIcon>
        <input
          ref="searchInputRef"
          v-model="commandQuery"
          type="search"
          role="combobox"
          autocomplete="off"
          :aria-label="t('adminConsole.searchPlaceholder')"
          :aria-expanded="searchOpen"
          aria-autocomplete="list"
          aria-controls="admin-command-results"
          :aria-activedescendant="activeOptionId"
          :placeholder="t('adminConsole.searchPlaceholder')"
          @click="openSearch"
          @focus="openSearch"
          @keydown="handleSearchKeydown"
        />
        <button
          v-if="commandQuery"
          class="admin-command-input__clear"
          type="button"
          :aria-label="t('adminConsole.clearSearch')"
          @mousedown.prevent
          @click="clearSearch"
        >
          <ElIcon><CircleClose /></ElIcon>
        </button>
        <kbd>{{ shortcutLabel }}</kbd>
      </div>

      <Transition name="admin-command-results">
        <div
          v-if="searchOpen"
          id="admin-command-results"
          class="admin-command-results"
          role="listbox"
          :aria-label="t('adminConsole.searchResults')"
        >
          <div class="admin-command-results__head">
            <span>{{ t('adminConsole.management') }}</span>
            <small aria-live="polite">
              {{ t('adminConsole.searchResultCount', { count: filteredSearchOptions.length }) }}
            </small>
          </div>

          <div v-if="filteredSearchOptions.length === 0" class="admin-command-results__empty">
            <ElIcon><Search /></ElIcon>
            <strong>{{ t('adminConsole.searchNoMatch') }}</strong>
            <span>{{ t('adminConsole.searchNoMatchHint') }}</span>
          </div>

          <button
            v-for="(option, index) in filteredSearchOptions"
            :id="searchOptionId(option.id)"
            :key="option.id"
            class="admin-command-option"
            :class="{ 'is-active': index === activeOptionIndex }"
            type="button"
            role="option"
            :aria-selected="index === activeOptionIndex"
            @mouseenter="activeOptionIndex = index"
            @mousedown.prevent
            @click="selectSearchOption(option)"
          >
            <span class="admin-command-option__icon">
              <ElIcon><component :is="adminNavigationIcons[option.icon]" /></ElIcon>
            </span>
            <span class="admin-command-option__copy">
              <strong>
                <template v-for="(segment, segmentIndex) in titleSegments(option.title)" :key="segmentIndex">
                  <mark v-if="segment.highlighted">{{ segment.text }}</mark>
                  <span v-else>{{ segment.text }}</span>
                </template>
              </strong>
              <small>{{ option.subtitle }}</small>
            </span>
            <ElIcon class="admin-command-option__arrow"><Right /></ElIcon>
          </button>

          <div v-if="filteredSearchOptions.length > 0" class="admin-command-results__foot">
            <span><kbd>↑</kbd><kbd>↓</kbd>{{ t('adminConsole.searchMove') }}</span>
            <span><kbd>Enter</kbd>{{ t('adminConsole.searchOpen') }}</span>
            <span><kbd>Esc</kbd>{{ t('adminConsole.searchClose') }}</span>
          </div>
        </div>
      </Transition>
    </div>

    <div class="admin-header__actions">
      <ElTooltip :content="t('header.language')" placement="bottom">
        <ElDropdown trigger="click" @command="handleLanguageCommand">
          <button
            class="admin-header__tool"
            type="button"
            :aria-label="t('header.language')"
          >
            <span class="admin-header__language-mark">
              {{ globalStore.language === 'zh' ? '中' : 'EN' }}
            </span>
          </button>
          <template #dropdown>
            <ElDropdownMenu>
              <ElDropdownItem command="language-zh" :disabled="globalStore.language === 'zh'">
                {{ t('header.languageList.chinese') }}
              </ElDropdownItem>
              <ElDropdownItem command="language-en" :disabled="globalStore.language === 'en'">
                {{ t('header.languageList.english') }}
              </ElDropdownItem>
            </ElDropdownMenu>
          </template>
        </ElDropdown>
      </ElTooltip>

      <ElTooltip :content="t('adminConsole.darkMode')" placement="bottom">
        <button
          class="admin-header__tool"
          type="button"
          :aria-label="t('adminConsole.darkMode')"
          @click="toggleDarkMode"
        >
          <ElIcon><Sunny v-if="globalStore.isDark" /><Moon v-else /></ElIcon>
        </button>
      </ElTooltip>

      <ElTooltip :content="t('adminConsole.notifications')" placement="bottom">
        <button class="admin-header__tool" type="button" :aria-label="t('adminConsole.notifications')">
          <ElIcon><Bell /></ElIcon>
        </button>
      </ElTooltip>

      <ElDropdown trigger="click" @command="handleAccountCommand">
        <button
          type="button"
          class="user-menu"
          :aria-label="t('adminConsole.accountMenu')"
        >
          <UserAvatar
            class="user-menu__avatar"
            :user-id="authStore.user?.id || ''"
            :display-name="authStore.displayName"
            :username="authStore.user?.username || ''"
            :size="38"
          />
          <span class="user-menu__identity">
            <strong>{{ authStore.displayName }}</strong>
            <small>{{ authStore.tenantName || t('adminConsole.administrator') }}</small>
          </span>
          <ElIcon><ArrowDown /></ElIcon>
        </button>
        <template #dropdown>
          <ElDropdownMenu>
            <ElDropdownItem command="profile">
              <ElIcon><User /></ElIcon>{{ t('adminConsole.personalProfile') }}
            </ElDropdownItem>
            <ElDropdownItem v-if="isPlatformAdmin" command="model-config">
              <ElIcon><Setting /></ElIcon>{{ t('runMonitor.modelConfigAction') }}
            </ElDropdownItem>
            <ElDropdownItem divided command="workspace">
              <ElIcon><Monitor /></ElIcon>{{ t('adminConsole.businessWorkspace') }}
            </ElDropdownItem>
            <ElDropdownItem divided command="logout">
              <ElIcon><SwitchButton /></ElIcon>{{ t('adminConsole.signOut') }}
            </ElDropdownItem>
          </ElDropdownMenu>
        </template>
      </ElDropdown>
    </div>

    <ModelConfigControl ref="modelConfigControlRef" :show-trigger="false" />
  </header>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import {
  ElDropdown,
  ElDropdownItem,
  ElDropdownMenu,
  ElIcon,
  ElTooltip,
} from 'element-plus'
import {
  ArrowDown,
  Bell,
  CircleClose,
  Expand,
  Fold,
  Monitor,
  Moon,
  Right,
  Search,
  Setting,
  Sunny,
  SwitchButton,
  User,
} from '@element-plus/icons-vue'

import { useAuthStore } from '../../app/stores/authStore'
import { useGlobalStore } from '../../app/stores/globalStore'
import { toggleDarkModeWithTransition } from '../../app/theme'
import { tosRoleCodes } from '../../domain/accessControl'
import UserAvatar from '../../features/avatar/UserAvatar.vue'
import { normalizeKoiLanguage } from '../../languages/language'
import {
  adminNavigationItems,
  filterAdminNavigationOptions,
  highlightAdminSearchText,
  moveAdminSearchSelection,
  type AdminSearchHighlightSegment,
  type AdminSearchOption,
} from '../adminNavigation'
import { adminNavigationIcons } from '../adminNavigationIcons'
import ModelConfigControl from '../pages/run-monitor/components/ModelConfigControl.vue'

defineOptions({ name: 'AdminHeader' })

defineProps<{
  sidebarCollapsed: boolean
  sidebarToggleLabel: string
}>()

const emit = defineEmits<{ logout: []; 'toggle-sidebar': [] }>()
const authStore = useAuthStore()
const globalStore = useGlobalStore()
const route = useRoute()
const router = useRouter()
const { t } = useI18n()
const commandQuery = ref('')
const searchOpen = ref(false)
const activeOptionIndex = ref(0)
const searchRootRef = ref<HTMLElement | null>(null)
const searchInputRef = ref<HTMLInputElement | null>(null)
const shortcutLabel = ref('Ctrl K')
const modelConfigControlRef = ref<{ show: () => void } | null>(null)
const isPlatformAdmin = computed(() => (
  authStore.user?.roleCodes.includes(tosRoleCodes.platformAdmin) === true
))
const localizedSearchOptions = computed<AdminSearchOption[]>(() => adminNavigationItems.map((item) => ({
  ...item,
  title: t(item.titleKey),
  subtitle: t(item.subtitleKey),
})))
const filteredSearchOptions = computed(() => (
  filterAdminNavigationOptions(localizedSearchOptions.value, commandQuery.value)
))
const activeOptionId = computed(() => {
  const option = filteredSearchOptions.value[activeOptionIndex.value]
  return searchOpen.value && option ? searchOptionId(option.id) : undefined
})
const activeNavigationItem = computed(() => (
  adminNavigationItems.find((candidate) => candidate.routeName === route.name)
))
const pageIcon = computed(() => adminNavigationIcons[activeNavigationItem.value?.icon ?? 'identity'])
const pageTitle = computed(() => (
  activeNavigationItem.value
    ? t(activeNavigationItem.value.titleKey)
    : String(route.meta.title || '')
))
const pageSubtitle = computed(() => (
  activeNavigationItem.value ? t(activeNavigationItem.value.subtitleKey) : ''
))

function openSearch(): void {
  searchOpen.value = true
  activeOptionIndex.value = filteredSearchOptions.value.length > 0 ? 0 : -1
}

function closeSearch(blurInput = false): void {
  searchOpen.value = false
  activeOptionIndex.value = -1
  if (blurInput) searchInputRef.value?.blur()
}

function clearSearch(): void {
  commandQuery.value = ''
  openSearch()
  void nextTick(() => searchInputRef.value?.focus())
}

async function selectSearchOption(option: AdminSearchOption): Promise<void> {
  commandQuery.value = ''
  closeSearch(true)
  await router.push(option.path)
}

function handleSearchKeydown(event: KeyboardEvent): void {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    searchOpen.value = true
    activeOptionIndex.value = moveAdminSearchSelection(
      activeOptionIndex.value,
      event.key === 'ArrowDown' ? 1 : -1,
      filteredSearchOptions.value.length,
    )
    return
  }
  if (event.key === 'Enter') {
    event.preventDefault()
    const option = filteredSearchOptions.value[activeOptionIndex.value]
    if (option) void selectSearchOption(option)
    return
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    closeSearch(true)
  }
}

function handleGlobalSearchShortcut(event: KeyboardEvent): void {
  if (event.altKey || event.shiftKey || (!event.ctrlKey && !event.metaKey)) return
  if (event.key.toLocaleLowerCase() !== 'k') return
  if (window.matchMedia('(max-width: 880px)').matches) return
  event.preventDefault()
  void nextTick(() => {
    searchInputRef.value?.focus()
    openSearch()
  })
}

function handleOutsideSearchClick(event: PointerEvent): void {
  const target = event.target
  if (target instanceof Node && !searchRootRef.value?.contains(target)) closeSearch()
}

function searchOptionId(id: string): string {
  return `admin-command-option-${id}`
}

function titleSegments(title: string): AdminSearchHighlightSegment[] {
  return highlightAdminSearchText(title, commandQuery.value)
}

async function toggleDarkMode(event: MouseEvent): Promise<void> {
  await toggleDarkModeWithTransition(event, globalStore.isDark, (value) => {
    globalStore.setGlobalState('isDark', value)
  })
}

async function handleAccountCommand(command: string | number | object): Promise<void> {
  if (command === 'profile') {
    await router.push({ name: 'admin-personal-profile' })
  } else if (command === 'model-config') {
    modelConfigControlRef.value?.show()
  } else if (command === 'workspace') {
    await router.push('/')
  } else if (command === 'logout') {
    emit('logout')
  }
}

function handleLanguageCommand(command: string | number | object): void {
  if (command !== 'language-zh' && command !== 'language-en') return
  globalStore.setGlobalState('language', normalizeKoiLanguage(String(command).slice(-2)))
}

watch(commandQuery, () => {
  activeOptionIndex.value = filteredSearchOptions.value.length > 0 ? 0 : -1
})

watch(() => route.fullPath, () => closeSearch())

onMounted(() => {
  shortcutLabel.value = /Mac|iPhone|iPad|iPod/.test(navigator.platform) ? '⌘K' : 'Ctrl K'
  window.addEventListener('keydown', handleGlobalSearchShortcut)
  document.addEventListener('pointerdown', handleOutsideSearchClick)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleGlobalSearchShortcut)
  document.removeEventListener('pointerdown', handleOutsideSearchClick)
})
</script>

<style scoped>
.admin-header {
  position: relative;
  z-index: 520;
  height: 72px;
  flex: 0 0 72px;
  display: grid;
  grid-template-columns: minmax(280px, 1fr) minmax(320px, 520px) minmax(340px, 1fr);
  align-items: center;
  gap: 24px;
  padding: 0 20px 0 24px;
  border-bottom: 1px solid var(--admin-border);
  background: rgba(255, 255, 255, 0.98);
}

.admin-header__context,
.admin-header__actions,
.user-menu {
  display: flex;
  align-items: center;
}

.admin-header__context { min-width: 0; gap: 12px; }
.admin-header__actions { justify-content: flex-end; gap: 6px; }

.admin-header__page-icon {
  flex: 0 0 42px;
  width: 42px;
  height: 42px;
  display: grid;
  place-items: center;
  border-radius: 10px;
  background: #edf4ff;
  color: #1264d7;
  font-size: 21px;
}

.admin-header__page-copy { min-width: 0; }
.admin-header__page-copy strong,
.admin-header__page-copy small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.admin-header__page-copy strong { color: #172033; font-size: 18px; line-height: 1.2; }
.admin-header__page-copy small { margin-top: 3px; color: #8491a4; font-size: 11px; }

.admin-header__search {
  position: relative;
  z-index: 2;
  min-width: 0;
}

.admin-command-input {
  height: 42px;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 0 8px 0 15px;
  border: 1px solid #e0e7ee;
  border-radius: 22px;
  background: #ffffff;
  box-shadow: 0 5px 14px rgba(31, 51, 80, 0.045);
  transition: border-color 0.18s ease, box-shadow 0.18s ease, border-radius 0.18s ease;
}

.admin-header__search.is-open .admin-command-input,
.admin-command-input:focus-within {
  border-color: #72c5bf;
  box-shadow: 0 0 0 3px rgba(10, 140, 135, 0.11), 0 8px 22px rgba(23, 36, 59, 0.08);
}

.admin-command-input__icon {
  flex: 0 0 auto;
  color: #8d99aa;
  font-size: 16px;
}

.admin-command-input input {
  min-width: 0;
  height: 100%;
  flex: 1;
  padding: 0;
  border: 0;
  outline: 0;
  background: transparent;
  color: #26354b;
  font: 13px/1.4 Inter, "PingFang SC", "Microsoft YaHei", sans-serif;
}

.admin-command-input input::-webkit-search-cancel-button {
  display: none;
}

.admin-command-input input::placeholder {
  color: #9aa5b4;
}

.admin-command-input__clear {
  width: 24px;
  height: 24px;
  display: grid;
  flex: 0 0 24px;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: #a4afbc;
  cursor: pointer;
}

.admin-command-input__clear:hover,
.admin-command-input__clear:focus-visible {
  background: #edf3f5;
  color: #087f79;
  outline: none;
}

.admin-command-input kbd,
.admin-command-results__foot kbd {
  display: inline-grid;
  min-width: 26px;
  height: 20px;
  place-items: center;
  padding: 0 5px;
  border: 1px solid #e2e8ee;
  border-radius: 6px;
  background: #f8fafb;
  box-shadow: 0 1px 0 #e6ebef;
  color: #8e9aab;
  font: 10px/1 Inter, sans-serif;
  text-align: center;
}

.admin-command-results {
  position: absolute;
  top: calc(100% + 10px);
  right: 0;
  left: 0;
  max-height: min(430px, calc(100vh - 132px));
  padding: 8px;
  overflow-y: auto;
  border: 1px solid #dfe7ec;
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.985);
  box-shadow: 0 24px 55px rgba(23, 36, 59, 0.18), 0 5px 14px rgba(23, 36, 59, 0.08);
  backdrop-filter: blur(14px);
}

.admin-command-results__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 8px 8px;
  color: #8995a6;
  font-size: 10px;
  font-weight: 750;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.admin-command-results__head small {
  color: #a7b0bd;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0;
  text-transform: none;
}

.admin-command-option {
  position: relative;
  width: 100%;
  min-height: 58px;
  display: grid;
  grid-template-columns: 38px minmax(0, 1fr) 20px;
  align-items: center;
  gap: 11px;
  padding: 8px 10px;
  overflow: hidden;
  border: 1px solid transparent;
  border-radius: 10px;
  background: transparent;
  color: #35445a;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.16s ease, background 0.16s ease, color 0.16s ease;
}

.admin-command-option + .admin-command-option {
  margin-top: 3px;
}

.admin-command-option::before {
  position: absolute;
  top: 13px;
  bottom: 13px;
  left: 0;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: #0a8c87;
  opacity: 0;
  content: '';
  transform: scaleY(0.45);
  transition: opacity 0.16s ease, transform 0.16s ease;
}

.admin-command-option:hover,
.admin-command-option.is-active {
  border-color: #d5ebe8;
  background: #eff8f7;
  color: #087f79;
}

.admin-command-option.is-active::before {
  opacity: 1;
  transform: scaleY(1);
}

.admin-command-option__icon {
  width: 38px;
  height: 38px;
  display: grid;
  place-items: center;
  border-radius: 9px;
  background: #eef3f6;
  color: #607087;
  font-size: 17px;
}

.admin-command-option.is-active .admin-command-option__icon {
  background: #ffffff;
  color: #0a8c87;
  box-shadow: 0 4px 12px rgba(10, 140, 135, 0.12);
}

.admin-command-option__copy {
  min-width: 0;
}

.admin-command-option__copy strong,
.admin-command-option__copy small {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.admin-command-option__copy strong {
  color: #27364b;
  font-size: 13px;
  font-weight: 720;
}

.admin-command-option__copy strong mark {
  border-radius: 3px;
  background: #cdeee9;
  color: #076c67;
}

.admin-command-option__copy small {
  margin-top: 4px;
  color: #8491a4;
  font-size: 11px;
}

.admin-command-option__arrow {
  color: #a8b2bf;
  font-size: 13px;
}

.admin-command-option.is-active .admin-command-option__arrow {
  color: #0a8c87;
}

.admin-command-results__empty {
  min-height: 152px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-direction: column;
  padding: 24px;
  color: #95a1b0;
  text-align: center;
}

.admin-command-results__empty > .el-icon {
  margin-bottom: 10px;
  color: #81aaa6;
  font-size: 26px;
}

.admin-command-results__empty strong {
  color: #536176;
  font-size: 13px;
}

.admin-command-results__empty span {
  margin-top: 5px;
  font-size: 11px;
}

.admin-command-results__foot {
  display: flex;
  align-items: center;
  gap: 15px;
  margin-top: 7px;
  padding: 9px 8px 2px;
  border-top: 1px solid #edf1f4;
  color: #929dac;
  font-size: 10px;
}

.admin-command-results__foot span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.admin-command-results__foot kbd {
  min-width: 20px;
  height: 18px;
  padding-inline: 4px;
}

.admin-command-results-enter-active,
.admin-command-results-leave-active {
  transition: opacity 0.16s ease, transform 0.18s ease;
  transform-origin: top center;
}

.admin-command-results-enter-from,
.admin-command-results-leave-to {
  opacity: 0;
  transform: translateY(-5px) scale(0.985);
}

.admin-header__tool {
  width: 36px;
  height: 36px;
  display: inline-grid;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: #5e6b7e;
  font-size: 17px;
  cursor: pointer;
  transition: background 0.18s ease, color 0.18s ease, transform 0.18s ease;
}
.admin-header__tool:hover,
.admin-header__tool:focus-visible { background: #f0f4f9; color: #1264d7; outline: none; }
.admin-header__tool:active { transform: scale(0.96); }

.admin-header__language-mark {
  font: 700 12px/1 Inter, "Microsoft YaHei UI", sans-serif;
  letter-spacing: -0.02em;
}

.user-menu {
  min-width: 160px;
  height: 48px;
  gap: 9px;
  padding: 4px 5px 4px 6px;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: #657185;
  cursor: pointer;
  transition: background 0.18s ease;
}
.user-menu:hover,
.user-menu:focus-visible { background: #f2f6fb; outline: none; }

.user-menu__avatar {
  flex: 0 0 38px;
  width: 38px;
  height: 38px;
}

.user-menu__identity { min-width: 0; flex: 1; text-align: left; }
.user-menu__identity strong,
.user-menu__identity small { display: block; max-width: 92px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.user-menu__identity strong { color: #2e3849; font-size: 12px; }
.user-menu__identity small { margin-top: 2px; color: #8b96a7; font-size: 10px; }

:global(html.dark .admin-header) { background: #14181f; }
:global(html.dark .admin-header__page-copy strong),
:global(html.dark .user-menu__identity strong) { color: #e6edf7; }
:global(html.dark .admin-header__page-icon) { background: rgba(18, 100, 215, 0.16); color: #70a8ff; }
:global(html.dark .admin-header__tool),
:global(html.dark .user-menu) { color: #c8d0dc; }
:global(html.dark .admin-header__tool:hover),
:global(html.dark .user-menu:hover) { background: #202630; }
:global(html.dark .admin-command-input) { border-color: #343c47; background: #1b2028; }
:global(html.dark .admin-command-input input) { color: #e2e8f0; }
:global(html.dark .admin-command-input kbd),
:global(html.dark .admin-command-results__foot kbd) { border-color: #3a434f; background: #242b35; box-shadow: 0 1px 0 #11161c; color: #aeb9c7; }
:global(html.dark .admin-command-results) { border-color: #343d48; background: rgba(24, 29, 37, 0.985); }
:global(html.dark .admin-command-option) { color: #cbd5e1; }
:global(html.dark .admin-command-option:hover),
:global(html.dark .admin-command-option.is-active) { border-color: rgba(60, 174, 166, 0.25); background: rgba(10, 140, 135, 0.14); }
:global(html.dark .admin-command-option__icon) { background: #252d37; color: #a9b6c5; }
:global(html.dark .admin-command-option.is-active .admin-command-option__icon) { background: #203533; color: #69d3cc; }
:global(html.dark .admin-command-option__copy strong),
:global(html.dark .admin-command-results__empty strong) { color: #e2e8f0; }
:global(html.dark .admin-command-option__copy strong mark) { background: rgba(60, 189, 179, 0.24); color: #8ce2dc; }
:global(html.dark .admin-command-results__foot) { border-color: #303842; }

@media (max-width: 1180px) {
  .admin-header { grid-template-columns: minmax(240px, 1fr) minmax(260px, 380px) auto; gap: 14px; }
  .user-menu__identity { display: none; }
  .user-menu { min-width: 50px; width: 50px; }
  .user-menu > .el-icon { display: none; }
}

@media (max-width: 880px) {
  .admin-header { grid-template-columns: minmax(0, 1fr) auto; padding-inline: 12px; }
  .admin-header__search { display: none; }
}

@media (max-width: 560px) {
  .admin-header__page-copy small,
  .admin-header__actions > :nth-child(1),
  .admin-header__actions > :nth-child(3) { display: none; }
  .admin-header__menu-toggle { flex: 0 0 36px; }
}

@media (prefers-reduced-motion: reduce) {
  .admin-command-input,
  .admin-command-option,
  .admin-command-option::before,
  .admin-command-results-enter-active,
  .admin-command-results-leave-active {
    transition: none;
  }
}
</style>
