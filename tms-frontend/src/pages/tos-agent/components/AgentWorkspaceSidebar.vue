<template>
  <section class="agent-workspace-sidebar" :class="`agent-workspace-sidebar--${view.executionPanelMode}`">
    <button
      v-if="narrow"
      class="agent-execution-trigger"
      type="button"
      aria-controls="tos-agent-workspace-sidebar"
      :aria-expanded="drawerOpen"
      @click="drawerOpen = !drawerOpen"
    >
      <span :class="`agent-status agent-status--${view.tone}`">{{ view.label }}</span>
      <strong>Agent 工作台</strong>
    </button>

    <button
      v-if="narrow && drawerOpen"
      class="agent-workspace-sidebar__overlay"
      type="button"
      aria-label="关闭 Agent 侧栏遮罩"
      @click="drawerOpen = false"
    />

    <aside
      id="tos-agent-workspace-sidebar"
      class="agent-execution-panel"
      aria-label="Agent 工作台"
      :hidden="narrow && !drawerOpen"
      @keydown.esc="drawerOpen = false"
    >
      <header class="agent-execution-panel__header">
        <div>
          <span :class="`agent-status agent-status--${view.tone}`">{{ view.label }}</span>
          <h2>Agent 工作台</h2>
        </div>
        <button
          v-if="narrow"
          type="button"
          aria-label="关闭 Agent 侧栏"
          @click="drawerOpen = false"
        >×</button>
      </header>

      <div class="agent-workspace-sidebar__tabs" role="tablist" aria-label="Agent 工作台视图">
        <button
          id="tos-agent-details-tab"
          ref="detailsTab"
          role="tab"
          data-tab="details"
          type="button"
          aria-controls="tos-agent-details-panel"
          :aria-selected="activeTab === 'details'"
          :tabindex="activeTab === 'details' ? 0 : -1"
          @click="selectTab('details')"
          @keydown="handleTabKeydown"
        >任务详情</button>
        <button
          id="tos-agent-history-tab"
          ref="historyTab"
          role="tab"
          data-tab="history"
          type="button"
          aria-controls="tos-agent-history-panel"
          :aria-selected="activeTab === 'history'"
          :tabindex="activeTab === 'history' ? 0 : -1"
          @click="selectTab('history')"
          @keydown="handleTabKeydown"
        >对话记录</button>
      </div>

      <div
        v-show="activeTab === 'details'"
        id="tos-agent-details-panel"
        class="agent-workspace-sidebar__tabpanel"
        role="tabpanel"
        aria-labelledby="tos-agent-details-tab"
      ><slot name="details" /></div>
      <div
        v-show="activeTab === 'history'"
        id="tos-agent-history-panel"
        class="agent-workspace-sidebar__tabpanel"
        role="tabpanel"
        aria-labelledby="tos-agent-history-tab"
      ><slot name="history" /></div>
    </aside>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'

import type { WorkspaceView } from '../tosAgentPageController'

type SidebarTab = 'details' | 'history'

const props = defineProps<{ view: WorkspaceView }>()
const activeTab = ref<SidebarTab>('details')
const drawerOpen = ref(props.view.executionPanelMode !== 'drawer-closed')
const detailsTab = ref<HTMLButtonElement | null>(null)
const historyTab = ref<HTMLButtonElement | null>(null)
const narrow = computed(() => props.view.executionPanelMode !== 'sidebar')

watch(
  () => props.view.executionPanelMode,
  (mode, previousMode) => {
    if (mode === previousMode) return
    drawerOpen.value = mode !== 'drawer-closed'
  },
)

function selectTab(tab: SidebarTab): void {
  activeTab.value = tab
}

async function moveTab(tab: SidebarTab): Promise<void> {
  activeTab.value = tab
  await nextTick()
  if (tab === 'details') detailsTab.value?.focus()
  else historyTab.value?.focus()
}

function handleTabKeydown(event: KeyboardEvent): void {
  let nextTab: SidebarTab | null = null
  if (event.key === 'Home') nextTab = 'details'
  else if (event.key === 'End') nextTab = 'history'
  else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    nextTab = activeTab.value === 'details' ? 'history' : 'details'
  }
  if (!nextTab) return
  event.preventDefault()
  void moveTab(nextTab)
}
</script>
