<template>
  <section class="agent-conversation" aria-label="Agent 对话">
    <div
      ref="scroller"
      class="agent-conversation__scroller"
      data-testid="agent-message-scroller"
      tabindex="0"
      aria-label="Agent 消息记录"
      @scroll="handleScroll"
    >
      <div v-if="publicMessages.length === 0" class="agent-conversation__empty">
        <h2>你可以这样开始</h2>
        <p>用一句话说明目标，再附加相关 Excel 或 PDF。</p>
        <ul>
          <li data-testid="agent-example">核对发票与参考表的价格差异</li>
          <li data-testid="agent-example">识别这些文件，并告诉我还缺什么</li>
          <li data-testid="agent-example">按当前材料生成可确认的执行计划</li>
        </ul>
      </div>

      <article
        v-for="message in publicMessages"
        :key="message.messageId"
        class="agent-message"
        :class="`agent-message--${message.role}`"
      >
        <div class="agent-message__role">{{ message.role === 'user' ? '你' : 'TOS Agent' }}</div>
        <div class="agent-message__content">
          <template
            v-for="(block, blockIndex) in presentAgentMessage(message.content)"
            :key="`${message.messageId}-${blockIndex}`"
          >
            <p v-if="block.kind === 'paragraph'">{{ block.items[0] }}</p>
            <ul v-else>
              <li v-for="(item, itemIndex) in block.items" :key="`${blockIndex}-${itemIndex}`">{{ item }}</li>
            </ul>
          </template>
        </div>
        <div v-if="messageAttachments(message).length" class="agent-message__attachments">
          <span v-for="attachment in messageAttachments(message)" :key="attachment.attachmentId">
            {{ fileBasename(attachment.name) }}
          </span>
        </div>
      </article>

      <div v-if="processing" class="agent-conversation__processing" role="status">
        <span aria-hidden="true" />
        Agent 正在分析公开材料，请稍候…
      </div>
    </div>

    <button
      v-if="hasUnseenContent"
      class="agent-conversation__return"
      data-testid="return-to-latest"
      type="button"
      @click="scrollToLatest('smooth')"
    >回到最新</button>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import type { AgentAttachment, AgentMessage, AgentTaskRun } from '../tosAgentModel'
import { fileBasename, isRunBusy } from '../tosAgentPageController'
import { presentAgentMessage } from '../tosAgentMessagePresentation'

const props = defineProps<{
  threadId: string | null
  messages: readonly AgentMessage[]
  attachments: readonly AgentAttachment[]
  run: AgentTaskRun | null
}>()

const BOTTOM_THRESHOLD_PX = 80
const scroller = ref<HTMLElement | null>(null)
const followingLatest = ref(true)
const hasUnseenContent = ref(false)
let mounted = true

const publicMessages = computed(() => props.messages.filter(
  (message): message is AgentMessage & { role: 'user' | 'assistant' } => (
    message.role === 'user' || message.role === 'assistant'
  ),
))
const processing = computed(() => Boolean(props.run && isRunBusy(props.run.status)))
const attachmentsById = computed(() => new Map(
  props.attachments.map((attachment) => [attachment.attachmentId, attachment]),
))

onMounted(async () => {
  await nextTick()
  if (mounted) scrollToLatest('auto')
})

watch(
  () => [props.threadId, props.messages, props.run?.status] as const,
  async ([nextThreadId], [previousThreadId]) => {
    const shouldFollow = nextThreadId !== previousThreadId || followingLatest.value
    await nextTick()
    if (!mounted) return
    if (shouldFollow) {
      scrollToLatest('auto')
      return
    }
    hasUnseenContent.value = true
  },
)

onBeforeUnmount(() => { mounted = false })

function messageAttachments(message: AgentMessage): AgentAttachment[] {
  return message.attachmentIds.flatMap((attachmentId) => {
    const attachment = attachmentsById.value.get(attachmentId)
    return attachment ? [attachment] : []
  })
}

function handleScroll(): void {
  const element = scroller.value
  if (!element) return
  followingLatest.value = isNearBottom(element)
  if (followingLatest.value) hasUnseenContent.value = false
}

function isNearBottom(element: HTMLElement): boolean {
  return element.scrollHeight - element.scrollTop - element.clientHeight <= BOTTOM_THRESHOLD_PX
}

function scrollToLatest(behavior: ScrollBehavior): void {
  const element = scroller.value
  if (!element) return
  if (typeof element.scrollTo === 'function') {
    element.scrollTo({ top: element.scrollHeight, behavior })
  } else {
    element.scrollTop = element.scrollHeight
  }
  followingLatest.value = true
  hasUnseenContent.value = false
}
</script>
