<template>
  <main class="agent-authorize-page">
    <header class="agent-authorize-brand">
      <span class="agent-authorize-brand__mark">TOS</span>
      <span>Trade Operations System</span>
    </header>

    <section class="agent-authorize-card" aria-labelledby="agent-authorize-title">
      <div class="agent-authorize-card__icon" aria-hidden="true">
        <Connection />
      </div>
      <p class="agent-authorize-card__eyebrow">本机源码诊断</p>
      <h1 id="agent-authorize-title">连接 LuenThai Agent</h1>
      <p class="agent-authorize-card__intro">
        允许这台电脑读取当前 TOS 范围内的故障分析任务，并在本机只读复核源码。
      </p>

      <div v-if="requestPayload" class="agent-authorize-facts">
        <div>
          <span>连接设备</span>
          <strong>{{ requestPayload.agentId }}</strong>
        </div>
        <div>
          <span>授权范围</span>
          <strong>当前登录账号所属 TOS 环境</strong>
        </div>
        <div>
          <span>源码权限</span>
          <strong>只读分析，不允许修改文件</strong>
        </div>
        <div>
          <span>业务模块</span>
          <strong>{{ moduleSummary }}</strong>
        </div>
      </div>

      <div v-if="errorMessage" class="agent-authorize-error" role="alert">
        {{ errorMessage }}
      </div>

      <div class="agent-authorize-notice">
        <Lock />
        <span>服务器密钥不会离开 TOS；授权码 5 分钟后失效，且只能由本次 Agent 兑换。</span>
      </div>

      <div class="agent-authorize-actions">
        <ElButton :disabled="submitting" @click="reject">取消</ElButton>
        <ElButton
          type="primary"
          :loading="submitting"
          :disabled="!requestPayload"
          @click="approve"
        >
          同意并连接
        </ElButton>
      </div>
    </section>
  </main>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { Connection, Lock } from '@element-plus/icons-vue'
import { ElButton } from 'element-plus'
import { useRoute } from 'vue-router'

import { requestBackendJson } from '../../shared/api/backendClient'

interface WorkspaceRequest {
  repoAlias: string
  modules: string[]
}

interface AuthorizationRequest {
  agentId: string
  state: string
  codeChallenge: string
  redirectUri: string
  workspaces: WorkspaceRequest[]
  requestedScopeKind?: 'tenant' | 'owner' | 'instance'
  requestedScopeId?: string
}

interface AuthorizationResponse {
  authorizationCode: string
  state: string
  redirectUri: string
}

const route = useRoute()
const submitting = ref(false)
const errorMessage = ref('')

function decodeRequest(value: unknown): AuthorizationRequest | null {
  if (typeof value !== 'string' || value.length < 10 || value.length > 24_000) return null
  try {
    const normalized = value.replace(/-/g, '+').replace(/_/g, '/')
    const binary = atob(normalized + '='.repeat((4 - normalized.length % 4) % 4))
    const bytes = Uint8Array.from(binary, character => character.charCodeAt(0))
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Partial<AuthorizationRequest>
    if (
      !parsed
      || typeof parsed.agentId !== 'string'
      || typeof parsed.state !== 'string'
      || typeof parsed.codeChallenge !== 'string'
      || typeof parsed.redirectUri !== 'string'
      || !Array.isArray(parsed.workspaces)
      || parsed.workspaces.length === 0
    ) return null
    return parsed as AuthorizationRequest
  } catch (_error) {
    return null
  }
}

const requestPayload = computed(() => decodeRequest(route.query.request))
const moduleSummary = computed(() => {
  const modules = requestPayload.value?.workspaces
    .flatMap(workspace => workspace.modules)
    .filter(Boolean) ?? []
  const unique = [...new Set(modules)]
  if (!unique.length) return '未识别到可授权模块'
  if (unique.length <= 4) return unique.join('、')
  return `${unique.slice(0, 4).join('、')} 等 ${unique.length} 个模块`
})

async function approve(): Promise<void> {
  if (!requestPayload.value || submitting.value) return
  submitting.value = true
  errorMessage.value = ''
  try {
    const response = await requestBackendJson<AuthorizationResponse>({
      method: 'POST',
      path: '/api/run-observer/v1/source-agent-authorizations/approve',
      body: requestPayload.value,
      suppressIncidentReporting: true,
    })
    const callback = new URL(response.redirectUri)
    callback.searchParams.set('code', response.authorizationCode)
    callback.searchParams.set('state', response.state)
    window.location.assign(callback.toString())
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '授权失败，请重试。'
  } finally {
    submitting.value = false
  }
}

function reject(): void {
  window.close()
  errorMessage.value = '已取消授权，可以关闭此页面。'
}
</script>

<style scoped>
.agent-authorize-page {
  min-height: 100vh;
  display: grid;
  place-items: center;
  padding: 72px 24px 40px;
  background:
    radial-gradient(circle at 50% 0%, rgb(79 124 247 / 11%), transparent 38%),
    #f7f9fc;
  color: #1f2f52;
}

.agent-authorize-brand {
  position: absolute;
  top: 28px;
  left: 34px;
  display: flex;
  align-items: center;
  gap: 12px;
  color: #7a879f;
  font-size: 12px;
  letter-spacing: .08em;
  text-transform: uppercase;
}

.agent-authorize-brand__mark {
  color: #203664;
  font-size: 20px;
  font-weight: 800;
  letter-spacing: -.04em;
}

.agent-authorize-card {
  width: min(520px, 100%);
  padding: 38px 40px 34px;
  border: 1px solid #e4e9f2;
  border-radius: 18px;
  background: rgb(255 255 255 / 96%);
  box-shadow: 0 22px 70px rgb(32 54 100 / 10%);
}

.agent-authorize-card__icon {
  width: 48px;
  height: 48px;
  display: grid;
  place-items: center;
  border-radius: 14px;
  background: #edf3ff;
  color: #4f7cf7;
}

.agent-authorize-card__icon svg,
.agent-authorize-notice svg {
  width: 22px;
}

.agent-authorize-card__eyebrow {
  margin: 24px 0 6px;
  color: #4f7cf7;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: .08em;
}

h1 {
  margin: 0;
  font-size: 28px;
  line-height: 1.25;
  letter-spacing: -.03em;
}

.agent-authorize-card__intro {
  margin: 12px 0 24px;
  color: #7a879f;
  font-size: 14px;
  line-height: 1.75;
}

.agent-authorize-facts {
  border-top: 1px solid #edf0f5;
  border-bottom: 1px solid #edf0f5;
}

.agent-authorize-facts > div {
  display: grid;
  grid-template-columns: 92px minmax(0, 1fr);
  gap: 16px;
  padding: 13px 0;
  border-bottom: 1px solid #f1f3f7;
}

.agent-authorize-facts > div:last-child {
  border-bottom: 0;
}

.agent-authorize-facts span {
  color: #98a3b7;
  font-size: 12px;
}

.agent-authorize-facts strong {
  overflow-wrap: anywhere;
  color: #2c3b59;
  font-size: 13px;
  font-weight: 600;
}

.agent-authorize-notice {
  display: flex;
  gap: 10px;
  margin-top: 20px;
  padding: 12px 14px;
  border-radius: 10px;
  background: #f4f7fc;
  color: #76849b;
  font-size: 12px;
  line-height: 1.55;
}

.agent-authorize-notice svg {
  width: 16px;
  flex: 0 0 auto;
  color: #4f7cf7;
}

.agent-authorize-error {
  margin-top: 16px;
  color: #cf3f50;
  font-size: 13px;
}

.agent-authorize-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 24px;
}

@media (max-width: 640px) {
  .agent-authorize-page { padding: 76px 14px 24px; }
  .agent-authorize-brand { left: 20px; }
  .agent-authorize-card { padding: 30px 24px 26px; }
}
</style>
