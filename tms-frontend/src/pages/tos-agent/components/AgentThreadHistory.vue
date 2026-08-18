<template>
  <section class="agent-thread-history" aria-label="历史对话">
    <button
      class="agent-thread-history__create"
      data-testid="new-thread"
      type="button"
      :disabled="creating"
      @click="emit('create')"
    >
      {{ creating ? '正在新建…' : '新建对话' }}
    </button>

    <div v-if="loading" class="agent-thread-history__state" role="status">
      正在加载历史对话…
    </div>
    <div v-else-if="error" class="agent-thread-history__state" role="alert">
      <p>暂时无法加载历史对话。</p>
      <button data-testid="retry-history" type="button" @click="emit('retry')">重试</button>
    </div>
    <div v-else-if="threads.length === 0" class="agent-thread-history__state">
      还没有历史对话，新建后会显示在这里。
    </div>
    <ol v-else class="agent-thread-history__list">
      <li v-for="thread in threads" :key="thread.threadId">
        <button
          type="button"
          :data-thread-id="thread.threadId"
          :aria-current="thread.threadId === activeThreadId ? 'true' : undefined"
          :disabled="creating || switchingThreadId === thread.threadId"
          @click="emit('select', thread.threadId)"
        >
          <span class="agent-thread-history__title">{{ thread.title }}</span>
          <span class="agent-thread-history__meta">
            <span>{{ threadStatusLabel(thread.latestRunStatus) }}</span>
            <time :datetime="thread.updatedAt">{{ formatThreadUpdatedAt(thread.updatedAt) }}</time>
          </span>
          <small v-if="switchingThreadId === thread.threadId">正在打开…</small>
        </button>
      </li>
    </ol>
  </section>
</template>

<script setup lang="ts">
import type { AgentThreadSummary } from '../tosAgentModel'
import { formatThreadUpdatedAt, threadStatusLabel } from '../tosAgentPageController'

defineProps<{
  threads: readonly AgentThreadSummary[]
  activeThreadId: string | null
  loading: boolean
  error: boolean
  creating: boolean
  switchingThreadId: string | null
}>()

const emit = defineEmits<{
  create: []
  select: [threadId: string]
  retry: []
}>()
</script>
