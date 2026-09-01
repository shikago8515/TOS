import { createApp } from 'vue'
import ElementPlus from 'element-plus'
import * as ElementPlusIconsVue from '@element-plus/icons-vue'

import App from './App.vue'
import { pinia } from './app/pinia'
import { router } from './app/router'
import { installStaleFrontendPreloadRecovery } from './app/staleFrontendRecovery'
import { useAuthStore } from './app/stores/authStore'
import { i18n } from './languages'
import { installAppAlertBridge } from './shared/ui/appAlert'
import { setControlPlaneUnauthorizedHandler } from './shared/api/controlPlaneClient'
import {
  captureSystemIncident,
  installSystemIncidentBridge,
} from './shared/observability/systemIncidentBridge'
import { installWebEvidenceRelay } from './shared/observability/webEvidenceRelay'
import 'element-plus/dist/index.css'
import 'element-plus/theme-chalk/dark/css-vars.css'
import './styles/nprogress.scss'
import './styles/base.css'

function isFileDragEvent(event: DragEvent): boolean {
  const types = event.dataTransfer?.types
  if (!types) return false
  return Array.from(types).includes('Files')
}

function guardWindowFileDrop(event: DragEvent): void {
  if (!isFileDragEvent(event)) return
  event.preventDefault()

  if (event.type === 'dragover' && event.dataTransfer) {
    event.dataTransfer.dropEffect = 'copy'
  }
}

window.addEventListener('dragenter', guardWindowFileDrop, true)
window.addEventListener('dragover', guardWindowFileDrop, true)
window.addEventListener('drop', guardWindowFileDrop, true)

installAppAlertBridge()
installStaleFrontendPreloadRecovery()
installSystemIncidentBridge()

const app = createApp(App)
app.config.errorHandler = (error, _instance, info) => {
  const message = error instanceof Error ? error.message : String(error || 'Vue component error')
  captureSystemIncident({
    kind: 'frontend.vue_error',
    component: 'vue-renderer',
    severity: 'error',
    summary: message,
    error,
    reason: String(info || '').slice(0, 500),
  })
  console.error('[TOS Vue error]', error)
}
const authStore = useAuthStore(pinia)
installWebEvidenceRelay(() => (
  authStore.isAuthenticated
  && authStore.canUsePortal
  && !authStore.user?.mustChangePassword
))

setControlPlaneUnauthorizedHandler(async () => {
  const currentRoute = router.currentRoute.value
  authStore.handleUnauthorized()
  if (currentRoute.name !== 'login') {
    await router.replace({
      name: 'login',
      query: currentRoute.fullPath ? { redirect: currentRoute.fullPath } : undefined,
    })
  }
})

for (const [iconName, iconComponent] of Object.entries(ElementPlusIconsVue)) {
  app.component(iconName, iconComponent)
}

app.use(pinia).use(i18n).use(router).use(ElementPlus).mount('#app')
