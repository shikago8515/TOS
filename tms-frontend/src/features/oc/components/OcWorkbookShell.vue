<template>
  <section
    ref="workbookRoot"
    :class="['all-styles-workbook', pageClass, { 'is-page-fullscreen': fallbackFullscreen }]"
  >
    <header class="workbook-titlebar">
      <div class="workbook-heading">
        <h1>{{ title }}</h1>
        <p>{{ subtitle }}</p>
      </div>
      <slot
        name="toolbar"
        :is-page-fullscreen="isPageFullscreen"
        :toggle-page-fullscreen="togglePageFullscreen"
      />
    </header>

    <div class="formula-strip">
      <div class="name-box" aria-label="当前选择区域">{{ rangeLabel }}</div>
      <div class="formula-box">
        <span class="formula-symbol">ƒx</span>
        <ElInput
          :model-value="search"
          clearable
          :placeholder="searchPlaceholder"
          @update:model-value="$emit('update:search', String($event || ''))"
          @keyup.enter="$emit('search')"
          @clear="$emit('search')"
        />
      </div>
    </div>

    <slot name="filters" />

    <ElAlert
      v-if="errorMessage"
      class="workbook-alert"
      type="error"
      :title="errorMessage"
      show-icon
      :closable="false"
    />
    <slot name="notices" />
    <slot />
  </section>
</template>

<script setup lang="ts">
import { useWorkbookFullscreen } from '../../../shared/composables/useWorkbookFullscreen'

withDefaults(defineProps<{
  title: string
  subtitle: string
  rangeLabel?: string
  search?: string
  searchPlaceholder?: string
  errorMessage?: string
  pageClass?: string
}>(), {
  rangeLabel: 'A1',
  search: '',
  searchPlaceholder: '搜索已有值，支持部分匹配且不区分大小写',
  errorMessage: '',
  pageClass: '',
})

defineEmits<{
  'update:search': [value: string]
  search: []
}>()

const {
  workbookRoot,
  fallbackFullscreen,
  isPageFullscreen,
  togglePageFullscreen,
} = useWorkbookFullscreen()
</script>
