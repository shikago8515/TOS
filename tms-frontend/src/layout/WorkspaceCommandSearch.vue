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
  height: 38px;
  border: 1px solid #dfe7ee;
  border-radius: 10px;
  background: #fff;
  color: #718096;
  transition: border-color 0.16s ease, box-shadow 0.16s ease, background 0.16s ease;
}

.workspace-search--topbar {
  width: 100%;
  max-width: 390px;
  margin: 0 auto;
}

.workspace-search--sidebar {
  width: 100%;
  height: 39px;
  border-radius: 9px;
  background: #fbfcfd;
}

.workspace-search:focus-within {
  border-color: #58bdb4;
  background: #fff;
  box-shadow: 0 0 0 3px rgba(15, 139, 132, 0.1);
}

.workspace-search__icon {
  margin-left: 12px;
  flex: 0 0 auto;
  color: #61728a;
  font-size: 16px;
}

.workspace-search__input {
  width: 100%;
  min-width: 0;
  height: 100%;
  padding: 0 34px 0 9px;
  border: 0;
  outline: 0;
  background: transparent;
  color: #24324a;
  font: 500 13px/1.2 'Segoe UI Variable Text', 'Microsoft YaHei UI', sans-serif;
}

.workspace-search__input::-webkit-search-cancel-button {
  display: none;
}

.workspace-search__input::placeholder {
  color: #8b98aa;
}

.workspace-search__shortcut {
  position: absolute;
  right: 9px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border: 1px solid #e2e8f0;
  border-radius: 5px;
  background: #f8fafc;
  color: #94a3b8;
  font: 600 11px/1 'Segoe UI', sans-serif;
  box-shadow: none;
}

.workspace-search__results {
  position: absolute;
  top: calc(100% + 8px);
  left: 0;
  z-index: 900;
  width: max(100%, 330px);
  max-height: min(430px, 60vh);
  padding: 6px;
  overflow: auto;
  border: 1px solid #dfe7ee;
  border-radius: 12px;
  background: #fff;
  box-shadow: 0 18px 44px rgba(30, 48, 76, 0.16), 0 4px 12px rgba(30, 48, 76, 0.08);
}

.workspace-search--sidebar .workspace-search__results {
  width: 100%;
}

.workspace-search__result {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 48px;
  padding: 6px 8px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: #334155;
  cursor: pointer;
  text-align: left;
}

.workspace-search__result:hover,
.workspace-search__result.is-active {
  background: #eef9f7;
  color: #0b7f79;
}

.workspace-search__result-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  flex: 0 0 30px;
  border-radius: 8px;
  background: #f0f5f7;
  color: #168c85;
  font-size: 15px;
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
  font-weight: 650;
}

.workspace-search__result-copy small {
  margin-top: 3px;
  color: #8491a3;
  font-size: 10.5px;
}

.workspace-search__result-arrow {
  flex: 0 0 auto;
  color: #9aa7b8;
  font-size: 13px;
}

.workspace-search__empty {
  margin: 0;
  padding: 18px 12px;
  color: #8491a3;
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
  border-color: #3d3d3f;
  background: #1b1b1c;
  color: #a3a6ad;
}

html.dark .workspace-search__input {
  color: #e5eaf3;
}

html.dark .workspace-search__shortcut,
html.dark .workspace-search__result-icon {
  border-color: #3d3d3f;
  background: #252526;
}

html.dark .workspace-search__result {
  color: #cfd3dc;
}

html.dark .workspace-search__result:hover,
html.dark .workspace-search__result.is-active {
  background: rgba(var(--el-color-primary-rgb), 0.16);
  color: var(--el-color-primary);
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
