<template>
  <span
    class="admin-user-avatar"
    :class="{ 'admin-user-avatar--image': imageVisible }"
    :style="{ '--admin-avatar-size': `${normalizedSize}px` }"
    role="img"
    :aria-label="`${accessibleName}的头像`"
  >
    <img
      v-if="imageVisible"
      class="admin-user-avatar__image"
      :src="objectUrl"
      alt=""
      @error="imageFailed = true"
    />
    <span v-else aria-hidden="true">{{ initials }}</span>
  </span>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'

import { fetchIdentityUserAvatar } from '../../features/avatar/avatarApi'

const props = withDefaults(defineProps<{
  userId: string
  displayName?: string
  username?: string
  avatarUpdatedAt?: string
  size?: number
}>(), {
  displayName: '',
  username: '',
  avatarUpdatedAt: '',
  size: 36,
})

const objectUrl = ref('')
const imageFailed = ref(false)
let requestGeneration = 0

const normalizedSize = computed(() => Math.max(24, props.size))
const accessibleName = computed(() => props.displayName.trim() || props.username.trim() || 'TOS 用户')
const initials = computed(() => (
  Array.from(accessibleName.value.replace(/\s+/g, '')).slice(0, 2).join('').toLocaleUpperCase() || 'T'
))
const imageVisible = computed(() => Boolean(objectUrl.value) && !imageFailed.value)

function releaseObjectUrl(): void {
  if (objectUrl.value && typeof URL?.revokeObjectURL === 'function') {
    URL.revokeObjectURL(objectUrl.value)
  }
  objectUrl.value = ''
}

async function loadAvatar(): Promise<void> {
  const generation = ++requestGeneration
  imageFailed.value = false
  releaseObjectUrl()
  if (!props.userId.trim() || !props.avatarUpdatedAt.trim()) return
  try {
    const avatar = await fetchIdentityUserAvatar(props.userId)
    if (generation !== requestGeneration || !avatar || typeof URL?.createObjectURL !== 'function') return
    objectUrl.value = URL.createObjectURL(avatar)
  } catch {
    // 单个头像读取失败时只回退到姓名首字，不影响群组主体数据。
  }
}

watch(
  () => [props.userId, props.avatarUpdatedAt],
  () => { void loadAvatar() },
  { immediate: true },
)

onBeforeUnmount(() => {
  requestGeneration += 1
  releaseObjectUrl()
})
</script>

<style scoped>
.admin-user-avatar {
  width: var(--admin-avatar-size);
  height: var(--admin-avatar-size);
  flex: 0 0 var(--admin-avatar-size);
  display: inline-grid;
  place-items: center;
  overflow: hidden;
  border: 2px solid color-mix(in srgb, var(--sg-surface, #fff) 88%, transparent);
  border-radius: 50%;
  background: var(--sg-accent-strong, #0b776f);
  color: #fff;
  box-shadow: 0 3px 8px rgba(11, 95, 89, 0.16);
  font-size: calc(var(--admin-avatar-size) * 0.32);
  font-weight: 750;
  line-height: 1;
}

.admin-user-avatar__image {
  width: 100%;
  height: 100%;
  display: block;
  object-fit: cover;
  object-position: center;
  background: var(--sg-surface-subtle, #f4f8f7);
}
</style>
