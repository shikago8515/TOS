<template>
  <span
    class="user-avatar"
    :class="[`user-avatar--${shape}`, { 'user-avatar--image': imageVisible }]"
    :style="avatarStyle"
    :aria-label="`${displayName}的头像`"
    role="img"
  >
    <span class="user-avatar__surface">
      <img
        v-if="imageVisible"
        class="user-avatar__image"
        :src="avatarStore.objectUrl"
        :alt="`${displayName}的头像`"
        @error="imageFailed = true"
      />
      <span v-else class="user-avatar__fallback" aria-hidden="true">{{ initials }}</span>
    </span>
    <span v-if="showStatus" class="user-avatar__status" title="账号在线" aria-hidden="true" />
  </span>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'

import { useAvatarStore } from './avatarStore'

interface UserAvatarProps {
  userId: string
  displayName?: string
  username?: string
  size?: number
  shape?: 'circle' | 'rounded'
  showStatus?: boolean
}

const props = withDefaults(defineProps<UserAvatarProps>(), {
  displayName: '',
  username: '',
  size: 34,
  shape: 'circle',
  showStatus: false,
})

const avatarStore = useAvatarStore()
const imageFailed = ref(false)
const displayName = computed(() => props.displayName.trim() || props.username.trim() || 'TOS 用户')
const initials = computed(() => {
  const characters = Array.from(displayName.value.replace(/\s+/g, ''))
  return characters.slice(0, Math.min(2, characters.length)).join('').toUpperCase() || 'T'
})
const imageVisible = computed(() => (
  avatarStore.userId === props.userId && Boolean(avatarStore.objectUrl) && !imageFailed.value
))
const avatarStyle = computed(() => ({ '--user-avatar-size': `${Math.max(24, props.size)}px` }))

watch(
  () => props.userId,
  (userId) => {
    imageFailed.value = false
    void avatarStore.ensureLoaded(userId)
  },
  { immediate: true },
)

watch(
  () => avatarStore.objectUrl,
  () => { imageFailed.value = false },
)
</script>

<style scoped>
.user-avatar {
  position: relative;
  display: inline-grid;
  box-sizing: border-box;
  width: var(--user-avatar-size);
  height: var(--user-avatar-size);
  flex: 0 0 var(--user-avatar-size);
  place-items: center;
  overflow: visible;
  vertical-align: middle;
  color: #ffffff;
  background:
    radial-gradient(circle at 30% 22%, rgba(255, 255, 255, 0.32), transparent 42%),
    linear-gradient(145deg, #0d9488, #08766f);
  box-shadow: 0 5px 14px color-mix(in srgb, var(--el-color-primary, #0d9488) 22%, transparent);
  font-size: calc(var(--user-avatar-size) * 0.35);
  font-weight: 800;
  line-height: 1;
  isolation: isolate;
}

.user-avatar--circle { border-radius: 50%; }
.user-avatar--rounded { border-radius: calc(var(--user-avatar-size) * 0.24); }

.user-avatar__surface {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  overflow: hidden;
  border-radius: inherit;
  background: inherit;
}

.user-avatar__image,
.user-avatar__fallback {
  display: block;
  width: 100%;
  height: 100%;
  border-radius: inherit;
}

.user-avatar__image {
  object-fit: cover;
  object-position: 50% 50%;
  background: var(--el-fill-color-light);
}

.user-avatar__fallback {
  display: grid;
  place-items: center;
  overflow: hidden;
}

.user-avatar__status {
  position: absolute;
  z-index: 2;
  right: calc(var(--user-avatar-size) * 0.025);
  bottom: calc(var(--user-avatar-size) * 0.025);
  width: clamp(9px, calc(var(--user-avatar-size) * 0.25), 28px);
  height: clamp(9px, calc(var(--user-avatar-size) * 0.25), 28px);
  box-sizing: border-box;
  border: clamp(2px, calc(var(--user-avatar-size) * 0.025), 3px) solid var(--el-bg-color, #ffffff);
  border-radius: 50%;
  background: #11a87f;
  box-shadow: 0 1px 4px rgba(15, 118, 110, 0.3);
}
</style>
