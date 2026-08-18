<template>
  <main class="login-portal">
    <LoginBrandIdentity class="login-portal__identity" />

    <section class="login-access" aria-labelledby="tos-login-title">
      <div class="login-access__form-wrap">
        <PasswordChangeForm
          v-if="isPasswordChangeMode"
          :loading="passwordSubmitting"
          :error-message="authStore.errorMessage"
          @logout="handleLogout"
          @submit="handlePasswordChange"
        />
        <LoginForm
          v-else
          :initial-mode="initialFormMode"
          :loading="authStore.status === 'loading'"
          :error-message="loginErrorMessage"
          :registration-enabled="authStore.capabilities.registrationEnabled"
          :password-reset-enabled="authStore.capabilities.passwordResetEnabled"
          :email-code-login-enabled="authStore.capabilities.emailCodeLoginEnabled"
          :oidc-enabled="authStore.capabilities.oidcEnabled"
          :oidc-provider-label="authStore.capabilities.oidcProviderLabel"
          @mode-change="handleFormModeChange"
          @enterprise-login="handleEnterpriseLogin"
          @submit="handleLogin"
        />
      </div>

      <footer class="login-access__copyright">
        <span>© {{ currentYear }} Luen Thai Holdings</span>
        <i aria-hidden="true" />
        <span>TOS Trade Operations System</span>
      </footer>
    </section>

    <LoginBrandPanel class="login-portal__visual" />

    <div class="login-portal__tools">
      <AuthUtilityControls />
    </div>
  </main>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'

import { getPostLoginPath } from '../../app/authGuard'
import { useAuthStore } from '../../app/stores/authStore'
import { buildEnterpriseOidcAuthorizationUrl } from '../../features/auth/authApi'
import type { AuthLoginRequest, ChangePasswordRequest } from '../../features/auth/authTypes'
import AuthUtilityControls from './components/AuthUtilityControls.vue'
import LoginBrandIdentity from './components/LoginBrandIdentity.vue'
import LoginBrandPanel from './components/LoginBrandPanel.vue'
import LoginForm from './components/LoginForm.vue'
import PasswordChangeForm from './components/PasswordChangeForm.vue'

const route = useRoute()
const router = useRouter()
const { t } = useI18n()
const authStore = useAuthStore()
const currentYear = new Date().getFullYear()
const initialFormMode = computed(() => route.query.mode === 'forgot' ? 'forgot' : 'login')
const loginErrorMessage = computed(() => (
  route.query.oidc === 'failed' ? t('auth.oidcLoginFailed') : authStore.errorMessage
))
const isPasswordChangeMode = computed(() => route.name === 'change-password')
const passwordSubmitting = ref(false)

async function handleFormModeChange(mode: 'login' | 'forgot'): Promise<void> {
  const query = { ...route.query }
  if (mode === 'forgot') {
    query.mode = 'forgot'
  } else {
    delete query.mode
  }
  await router.replace({ query })
}

async function handleLogin(request: AuthLoginRequest): Promise<void> {
  try {
    const user = await authStore.login(request)
    await router.replace(getPostLoginPath(user, route.query.redirect))
  } catch (_error) {
    // Error state is surfaced via authStore.errorMessage.
  }
}

function handleEnterpriseLogin(): void {
  if (!authStore.capabilities.oidcEnabled) return
  try {
    authStore.prepareEnterpriseOidcLogin()
    globalThis.location.assign(buildEnterpriseOidcAuthorizationUrl(
      authStore.capabilities.oidcAuthorizationPath,
    ))
  } catch (_error) {
    ElMessage.error(t('auth.oidcLoginFailed'))
  }
}

async function handlePasswordChange(request: ChangePasswordRequest): Promise<void> {
  if (passwordSubmitting.value) return
  passwordSubmitting.value = true
  try {
    await authStore.changePassword(request)
    ElMessage.success(t('auth.passwordChanged'))
    await router.replace(authStore.defaultRoute)
  } catch (_error) {
    // The store exposes a sanitized error message to the form.
  } finally {
    passwordSubmitting.value = false
  }
}

async function handleLogout(): Promise<void> {
  await authStore.logout()
  await router.replace('/login')
}
</script>

<style scoped>
.login-portal {
  --login-navy: #203664;
  --login-blue: #4f7cf7;
  --login-blue-deep: #315fd5;
  --login-teal: #0f8f87;
  --login-canvas: #fbfcfe;
  --login-visual: #edf3ff;
  position: relative;
  min-width: 320px;
  min-height: 100vh;
  overflow: hidden;
  background: var(--login-canvas);
  color: #1f2f52;
  isolation: isolate;
}

.login-access {
  --login-access-padding-start: clamp(48px, 10vw, 144px);
  --login-access-padding-end: clamp(34px, 4.2vw, 64px);
  --login-access-center-shift: calc(var(--login-access-padding-end) / 2 - var(--login-access-padding-start) / 2);
  position: relative;
  z-index: 2;
  display: grid;
  grid-template-rows: 1fr auto;
  width: 54%;
  min-height: 100vh;
  padding: 24px var(--login-access-padding-end) 20px var(--login-access-padding-start);
}

.login-access__form-wrap {
  display: flex;
  align-items: center;
  justify-self: center;
  width: min(390px, 100%);
  padding: 32px 0 20px;
  transform: translateX(var(--login-access-center-shift));
}

.login-access__copyright {
  display: flex;
  align-items: center;
  gap: 10px;
  color: #b0bacb;
  font-size: 11px;
  line-height: 1.4;
  white-space: nowrap;
}

.login-access__copyright i {
  width: 1px;
  height: 11px;
  background: #d9dfe9;
}

.login-portal__visual {
  position: absolute;
  z-index: 1;
  inset: 0 0 0 42%;
  clip-path: ellipse(86% 76% at 87% 50%);
}

.login-portal__identity {
  position: absolute;
  z-index: 4;
  top: 24px;
  left: 28px;
}

.login-portal__tools {
  position: absolute;
  z-index: 4;
  top: 24px;
  right: 28px;
}

:global(html.dark .login-portal) {
  --login-canvas: #0b1220;
  --login-visual: #111d35;
  background: var(--login-canvas);
  color: #dce7fb;
}

:global(html.dark .login-access__copyright) {
  color: #7788a6;
}

:global(html.dark .login-access__copyright i) {
  background: #34425a;
}

@media (max-width: 1100px) {
  .login-access {
    --login-access-padding-start: clamp(46px, 7vw, 78px);
    width: 57%;
  }

  .login-portal__visual {
    left: 47%;
  }
}

@media (max-width: 900px) {
  .login-portal {
    overflow: auto;
    background:
      radial-gradient(circle at 92% 6%, rgba(79, 124, 247, 0.12), transparent 28%),
      radial-gradient(circle at 6% 94%, rgba(15, 143, 135, 0.1), transparent 30%),
      var(--login-canvas);
  }

  .login-access {
    --login-access-padding-start: clamp(24px, 8vw, 76px);
    --login-access-padding-end: clamp(24px, 8vw, 76px);
    width: 100%;
  }

  .login-portal__visual {
    display: none;
  }
}

@media (max-width: 560px) {
  .login-access {
    --login-access-padding-start: 22px;
    --login-access-padding-end: 22px;
    min-height: 100svh;
    padding: 24px 22px 18px;
  }

  .login-access__form-wrap {
    width: 100%;
    padding: 44px 0 32px;
  }

  .login-access__copyright {
    justify-content: center;
    flex-wrap: wrap;
    gap: 6px 9px;
    text-align: center;
    white-space: normal;
  }

  .login-portal__tools {
    top: 22px;
    right: 20px;
  }

  .login-portal__identity {
    top: 22px;
    left: 20px;
  }
}

@media (max-height: 700px) and (min-width: 901px) {
  .login-access__form-wrap {
    padding-top: 20px;
  }
}

/* Login layout is intentionally isolated from the authenticated workspace shell. */
</style>
