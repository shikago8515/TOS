<template>
  <div
    class="workspace-search"
    :class="[`workspace-search--${variant}`, { 'is-open': isOpen }]"
    @focusin="isFocused = true"
    @focusout="handleFocusOut"
  >
    <ElIcon class="workspace-search__icon"><Search /></ElIcon>
    <input
      ref="inputRef"
      v-model="query"
      class="workspace-search__input"
      type="search"
      :placeholder="placeholder"
      autocomplete="off"
      :aria-label="placeholder"
      :aria-expanded="isOpen"
      :aria-controls="listboxId"
      :aria-activedescendant="activeDescendant"
      @keydown="handleKeydown"
    />
    <kbd v-if="variant === 'topbar' && !query" class="workspace-search__shortcut">/</kbd>

    <transition name="workspace-search-results">
      <div v-if="isOpen" :id="listboxId" class="workspace-search__results" role="listbox">
        <button
          v-for="(item, index) in results"
          :id="`${listboxId}-${index}`"
          :key="item.id"
          class="workspace-search__result"
          :class="{ 'is-active': index === activeIndex }"
          type="button"
          role="option"
          :aria-selected="index === activeIndex"
          @mouseenter="activeIndex = index"
          @mousedown.prevent="selectItem(item)"
        >
          <span class="workspace-search__result-icon" aria-hidden="true">
            <AppIcon :name="item.icon" />
          </span>
          <span class="workspace-search__result-copy">
            <strong>{{ item.label }}</strong>
            <small>{{ item.description }}</small>
          </span>
          <AppIcon name="arrow-right" class="workspace-search__result-arrow" />
        </button>
        <p v-if="results.length === 0" class="workspace-search__empty">
          {{ emptyText }}
        </p>
      </div>
    </transition>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'
import { ElIcon } from 'element-plus'
import { Search } from '@element-plus/icons-vue'

import AppIcon from '../shared/ui/AppIcon.vue'
import {
  filterWorkspaceSearchItems,
  type WorkspaceSearchItem,
} from './workspaceNavigation'

const props = withDefaults(
  defineProps<{
    items: readonly WorkspaceSearchItem[]
    placeholder: string
    emptyText: string
    variant?: 'topbar' | 'sidebar'
  }>(),
  {
    variant: 'topbar',
  },
)

const emit = defineEmits<{
  navigate: [path: string]
}>()

const inputRef = ref<HTMLInputElement | null>(null)
const query = ref('')
const isFocused = ref(false)
const activeIndex = ref(0)
const listboxId = `workspace-search-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
const results = computed(() => filterWorkspaceSearchItems(props.items, query.value))
const isOpen = computed(() => isFocused.value && query.value.trim().length > 0)
const activeDescendant = computed(() => (
  isOpen.value && results.value[activeIndex.value]
    ? `${listboxId}-${activeIndex.value}`
    : undefined
))

watch(results, (nextResults) => {
  activeIndex.value = Math.min(activeIndex.value, Math.max(0, nextResults.length - 1))
})

function handleKeydown(event: KeyboardEvent): void {
  if (event.key === 'ArrowDown' && results.value.length > 0) {
    event.preventDefault()
    activeIndex.value = (activeIndex.value + 1) % results.value.length
    return
  }
  if (event.key === 'ArrowUp' && results.value.length > 0) {
    event.preventDefault()
    activeIndex.value = (activeIndex.value - 1 + results.value.length) % results.value.length
    return
  }
  if (event.key === 'Enter' && isOpen.value) {
    const item = results.value[activeIndex.value]
    if (item) {
      event.preventDefault()
      selectItem(item)
    }
    return
  }
  if (event.key === 'Escape') {
    query.value = ''
    inputRef.value?.blur()
  }
}

function handleFocusOut(event: FocusEvent): void {
  const nextTarget = event.relatedTarget
  if (nextTarget instanceof Node && event.currentTarget instanceof Node && event.currentTarget.contains(nextTarget)) {
    return
  }
  isFocused.value = false
}

function selectItem(item: WorkspaceSearchItem): void {
  emit('navigate', item.path)
  query.value = ''
  activeIndex.value = 0
  void nextTick(() => inputRef.value?.blur())
}
</script>

<style>
.workspace-search {
  position: relative;
  display: flex;
  align-items: center;
  min-width: 0;
  height: 36px;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  background: #ffffff;
  color: #64748b;
  transition: all 0.15s cubic-bezier(0.2, 0, 0, 1);
}

.workspace-search--topbar {
  width: 100%;
  max-width: 390px;
  margin: 0 auto;
}

.workspace-search--sidebar {
  width: 100%;
  height: 36px;
  border-radius: 8px;
  background: #ffffff;
  border: 1px solid #e2e8f0;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.03);
}

.workspace-search:hover {
  border-color: #cbd5e1;
}

.workspace-search:focus-within {
  border-color: #0d9488;
  background: #ffffff;
  box-shadow: 0 0 0 3px rgba(13, 148, 136, 0.12);
}

.workspace-search__icon {
  margin-left: 10px;
  flex: 0 0 auto;
  color: #94a3b8;
  font-size: 14px;
}

.workspace-search:focus-within .workspace-search__icon {
  color: #0d9488;
}

.workspace-search__input {
  width: 100%;
  min-width: 0;
  height: 100%;
  padding: 0 28px 0 8px;
  border: 0;
  outline: 0;
  background: transparent;
  color: #1e293b;
  font: 500 12.5px/1.2 -apple-system, BlinkMacSystemFont, 'Segoe UI Variable Text', 'Segoe UI', 'Microsoft YaHei UI', sans-serif;
}

.workspace-search__input::-webkit-search-cancel-button {
  display: none;
}

.workspace-search__input::placeholder {
  color: #94a3b8;
}

.workspace-search__shortcut {
  position: absolute;
  right: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border: 1px solid #e2e8f0;
  border-radius: 4px;
  background: #f1f5f9;
  color: #94a3b8;
  font: 600 10.5px/1 'Segoe UI', sans-serif;
  box-shadow: none;
}

.workspace-search__results {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  z-index: 900;
  width: max(100%, 320px);
  max-height: min(420px, 60vh);
  padding: 5px;
  overflow: auto;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  background: #ffffff;
  box-shadow: 0 12px 32px rgba(15, 23, 42, 0.12), 0 4px 8px rgba(15, 23, 42, 0.04);
}

.workspace-search--sidebar .workspace-search__results {
  width: 100%;
}

.workspace-search__result {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  min-height: 44px;
  padding: 5px 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: #334155;
  cursor: pointer;
  text-align: left;
  transition: all 0.15s cubic-bezier(0.2, 0, 0, 1);
}

.workspace-search__result:hover,
.workspace-search__result.is-active {
  background: #f0fdfa;
  color: #0d9488;
}

.workspace-search__result-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  flex: 0 0 28px;
  border-radius: 7px;
  background: #f1f5f9;
  color: #0d9488;
  font-size: 14px;
}

.workspace-search__result:hover .workspace-search__result-icon,
.workspace-search__result.is-active .workspace-search__result-icon {
  background: #ccfbf1;
}

.workspace-search__result-copy {
  min-width: 0;
  flex: 1;
}

.workspace-search__result-copy strong,
.workspace-search__result-copy small {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.workspace-search__result-copy strong {
  font-size: 12.5px;
  font-weight: 600;
}

.workspace-search__result-copy small {
  margin-top: 2px;
  color: #94a3b8;
  font-size: 10.5px;
}

.workspace-search__result-arrow {
  flex: 0 0 auto;
  color: #94a3b8;
  font-size: 12px;
}

.workspace-search__empty {
  margin: 0;
  padding: 16px 12px;
  color: #94a3b8;
  font-size: 12px;
  text-align: center;
}

.workspace-search-results-enter-active,
.workspace-search-results-leave-active {
  transition: opacity 0.14s ease, transform 0.14s ease;
}

.workspace-search-results-enter-from,
.workspace-search-results-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}

html.dark .workspace-search,
html.dark .workspace-search__results {
  border-color: #26292d;
  background: #131518;
  color: #94a3b8;
}

html.dark .workspace-search--sidebar {
  background: #1a1d21;
}

html.dark .workspace-search__input {
  color: #f1f5f9;
}

html.dark .workspace-search__shortcut,
html.dark .workspace-search__result-icon {
  border-color: #26292d;
  background: #1e2227;
  color: #2dd4bf;
}

html.dark .workspace-search__result {
  color: #cbd5e1;
}

html.dark .workspace-search__result:hover,
html.dark .workspace-search__result.is-active {
  background: rgba(13, 148, 136, 0.15);
  color: #2dd4bf;
}

@media (max-width: 1500px) {
  .workspace-search--topbar {
    max-width: 320px;
  }
}

@media (max-width: 1100px) {
  .workspace-search--topbar {
    display: none;
  }
}
</style>
