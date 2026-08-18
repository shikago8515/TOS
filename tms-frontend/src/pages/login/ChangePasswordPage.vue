<template>
  <main class="change-password-page">
    <PasswordChangeForm
      :loading="submitting"
      :error-message="authStore.errorMessage"
      @submit="changePassword"
      @logout="logout"
    />
  </main>
</template>

<script setup lang="ts">
import { ElMessage } from 'element-plus'
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'

import { useAuthStore } from '../../app/stores/authStore'
import type { ChangePasswordRequest } from '../../features/auth/authTypes'
import PasswordChangeForm from './components/PasswordChangeForm.vue'

const authStore = useAuthStore()
const router = useRouter()
const { t } = useI18n()
const submitting = ref(false)

async function changePassword(request: ChangePasswordRequest): Promise<void> {
  if (submitting.value) return
  submitting.value = true
  try {
    await authStore.changePassword(request)
    ElMessage.success(t('auth.passwordChanged'))
    await router.replace(authStore.defaultRoute)
  } catch (_error) {
    // The store exposes a sanitized error message to the form.
  } finally {
    submitting.value = false
  }
}

async function logout(): Promise<void> {
  await authStore.logout()
  await router.replace('/login')
}
</script>

<style scoped>
.change-password-page {
  position: relative;
  min-height: 100vh;
  display: grid;
  place-items: center;
  padding: 30px;
  overflow: hidden;
  background: var(--portal-bg, #fbfcfe);
  isolation: isolate;
}

/* 动态环境渐变背景（与登录页同款设计语言） */
.change-password-page::before,
.change-password-page::after {
  content: '';
  position: absolute;
  z-index: -1;
  border-radius: 50%;
  filter: blur(84px);
  opacity: 0.5;
  will-change: transform;
  animation: change-password-drift 26s ease-in-out infinite alternate;
}

.change-password-page::before {
  top: -20%;
  left: -10%;
  width: 56vmax;
  height: 56vmax;
  background: radial-gradient(circle, rgba(79, 124, 247, 0.3) 0%, transparent 65%);
}

.change-password-page::after {
  right: -14%;
  bottom: -24%;
  width: 60vmax;
  height: 60vmax;
  background: radial-gradient(circle, rgba(15, 143, 135, 0.22) 0%, transparent 65%);
  animation-delay: -11s;
}

@keyframes change-password-drift {
  from {
    transform: translate3d(-3%, -2%, 0) scale(1);
  }

  to {
    transform: translate3d(4%, 5%, 0) scale(1.12);
  }
}

:global(html.dark .change-password-page) {
  background: #0b1220;
}

:global(html.dark .change-password-page::before) {
  background: radial-gradient(circle, rgba(79, 124, 247, 0.34) 0%, transparent 65%);
}

:global(html.dark .change-password-page::after) {
  background: radial-gradient(circle, rgba(15, 143, 135, 0.3) 0%, transparent 65%);
}

@media (prefers-reduced-motion: reduce) {
  .change-password-page::before,
  .change-password-page::after {
    animation: none;
  }
}
</style>
