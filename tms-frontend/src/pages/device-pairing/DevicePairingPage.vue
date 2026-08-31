<template>
  <main class="pairing-page">
    <header class="pairing-brand">
      <span class="pairing-brand__mark">TOS</span>
      <span>可信设备连接</span>
    </header>

    <section class="pairing-card" aria-labelledby="pairing-title">
      <div class="pairing-card__icon" :data-state="finalState || 'pending'">
        <ElIcon><CircleCheck v-if="finalState === 'approved'" /><Connection v-else /></ElIcon>
      </div>
      <p class="pairing-card__eyebrow">账号与本机小助手绑定</p>
      <h1 id="pairing-title">{{ title }}</h1>
      <p class="pairing-card__intro">{{ introduction }}</p>

      <form v-if="!finalState" class="pairing-code" @submit.prevent="loadPreview">
        <label for="device-user-code">小助手配对码</label>
        <div>
          <input
            id="device-user-code"
            v-model="userCodeInput"
            inputmode="text"
            maxlength="9"
            autocomplete="one-time-code"
            placeholder="ABCD-2345"
            :disabled="loading || submitting"
          >
          <ElButton native-type="submit" :loading="loading" :disabled="!normalizedCode || submitting">
            检查设备
          </ElButton>
        </div>
      </form>

      <div v-if="preview && !finalState" class="pairing-device">
        <div class="pairing-device__heading">
          <span><ElIcon><Monitor /></ElIcon></span>
          <div>
            <strong>{{ preview.deviceLabel || 'TOS 小助手' }}</strong>
            <small>等待你确认的本机设备</small>
          </div>
        </div>
        <dl>
          <div><dt>配对码</dt><dd>{{ preview.userCode }}</dd></div>
          <div><dt>操作系统</dt><dd>{{ preview.platform || '未知平台' }}</dd></div>
          <div><dt>小助手版本</dt><dd>{{ preview.appVersion || '未上报' }}</dd></div>
          <div><dt>有效期</dt><dd>{{ expiryLabel }}</dd></div>
        </dl>
      </div>

      <div v-if="errorMessage" class="pairing-error" role="alert">
        <ElIcon><WarningFilled /></ElIcon>
        <span>{{ errorMessage }}</span>
      </div>

      <div class="pairing-security">
        <ElIcon><Lock /></ElIcon>
        <span>这里只绑定设备公钥，不会把账号密码、浏览器 Cookie 或登录令牌写进安装包和小助手。</span>
      </div>

      <div v-if="!finalState" class="pairing-actions">
        <ElButton :disabled="submitting" @click="reject">拒绝</ElButton>
        <ElButton
          type="primary"
          :loading="submitting"
          :disabled="!preview || preview.status !== 'PENDING'"
          @click="approve"
        >
          确认绑定到我的账号
        </ElButton>
      </div>
      <div v-else class="pairing-actions pairing-actions--complete">
        <ElButton type="primary" @click="leavePairing">返回个人主页</ElButton>
      </div>
    </section>
  </main>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { CircleCheck, Connection, Lock, Monitor, WarningFilled } from '@element-plus/icons-vue'
import { ElButton, ElIcon } from 'element-plus'
import { useRoute, useRouter } from 'vue-router'

import {
  decideDevicePairing,
  normalizeDeviceUserCode,
  previewDevicePairing,
  type DevicePairingPreview,
} from './devicePairingApi'

defineOptions({ name: 'DevicePairingPage' })

const route = useRoute()
const router = useRouter()
const userCodeInput = ref(queryCode(route.query.userCode))
const preview = ref<DevicePairingPreview | null>(null)
const loading = ref(false)
const submitting = ref(false)
const errorMessage = ref('')
const finalState = ref<'approved' | 'rejected' | ''>('')

const normalizedCode = computed(() => normalizeDeviceUserCode(userCodeInput.value))
const expiryLabel = computed(() => formatExpiry(preview.value?.expiresAt || ''))
const title = computed(() => {
  if (finalState.value === 'approved') return '已批准设备连接'
  if (finalState.value === 'rejected') return '已拒绝本次连接'
  return '确认这台电脑的小助手'
})
const introduction = computed(() => {
  if (finalState.value === 'approved') return '小助手正在使用设备私钥完成绑定并领取短期、可撤销的专用凭证。现在可以关闭此页面。'
  if (finalState.value === 'rejected') return '该配对码已失效，小助手不会获得你的账号范围。'
  return '请核对设备名称、平台与小助手版本。确认后，这台设备才会与当前登录账号建立可信绑定。'
})

watch(userCodeInput, () => {
  if (preview.value?.userCode !== normalizedCode.value) preview.value = null
  errorMessage.value = ''
})

onMounted(() => {
  if (normalizedCode.value) void loadPreview()
})

async function loadPreview(): Promise<void> {
  if (!normalizedCode.value || loading.value || submitting.value) return
  loading.value = true
  errorMessage.value = ''
  preview.value = null
  try {
    const value = await previewDevicePairing(normalizedCode.value)
    if (!['PENDING', 'APPROVED', 'REJECTED'].includes(value.status)) {
      throw new Error('该配对码已处理或已过期，请让小助手生成新配对码。')
    }
    preview.value = value
    userCodeInput.value = value.userCode
    if (value.status === 'APPROVED') {
      finalState.value = 'approved'
      return
    }
    if (value.status === 'REJECTED') {
      finalState.value = 'rejected'
      return
    }
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '没有找到可确认的设备，请检查配对码。'
  } finally {
    loading.value = false
  }
}

async function approve(): Promise<void> {
  if (!preview.value || submitting.value) return
  submitting.value = true
  errorMessage.value = ''
  try {
    const result = await decideDevicePairing('approve', preview.value.userCode)
    if (result.status !== 'APPROVED') throw new Error('设备绑定没有完成，请重新生成配对码。')
    finalState.value = 'approved'
    preview.value = result
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '设备绑定失败，请重试。'
  } finally {
    submitting.value = false
  }
}

async function reject(): Promise<void> {
  if (!preview.value || submitting.value) {
    leavePairing()
    return
  }
  submitting.value = true
  errorMessage.value = ''
  try {
    const result = await decideDevicePairing('reject', preview.value.userCode)
    if (result.status !== 'REJECTED') throw new Error('拒绝状态没有确认，请重试。')
    finalState.value = 'rejected'
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '拒绝操作没有完成，请重试。'
  } finally {
    submitting.value = false
  }
}

function leavePairing(): void { void router.push({ name: 'personal-profile' }) }
function queryCode(value: unknown): string {
  return typeof value === 'string' ? normalizeDeviceUserCode(value) : ''
}
function formatExpiry(value: string): string {
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return '短时有效'
  return new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' }).format(timestamp)
}
</script>

<style scoped>
.pairing-page { min-height: 100vh; display: grid; place-items: center; padding: 76px 22px 38px; background: radial-gradient(circle at 50% 0%, rgb(37 99 235 / 12%), transparent 38%), #f6f8fc; color: #17233c; }
.pairing-brand { position: absolute; top: 28px; left: 34px; display: flex; align-items: center; gap: 12px; color: #75819a; font-size: 12px; letter-spacing: .08em; text-transform: uppercase; }
.pairing-brand__mark { color: #193568; font-size: 21px; font-weight: 850; letter-spacing: -.05em; }
.pairing-card { width: min(560px, 100%); padding: 38px 40px 34px; border: 1px solid #e1e7f0; border-radius: 20px; background: rgb(255 255 255 / 97%); box-shadow: 0 24px 72px rgb(24 48 89 / 11%); }
.pairing-card__icon { display: grid; width: 50px; height: 50px; place-items: center; border-radius: 15px; background: #eaf2ff; color: #2563eb; font-size: 23px; }
.pairing-card__icon[data-state='approved'] { background: #e9f9f0; color: #15915f; }
.pairing-card__eyebrow { margin: 23px 0 6px; color: #2563eb; font-size: 12px; font-weight: 750; letter-spacing: .08em; }
h1 { margin: 0; font-size: 28px; line-height: 1.3; letter-spacing: -.035em; }
.pairing-card__intro { margin: 12px 0 24px; color: #6e7c95; font-size: 14px; line-height: 1.75; }
.pairing-code label { display: block; margin-bottom: 8px; color: #65728a; font-size: 12px; font-weight: 650; }
.pairing-code > div { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 10px; }
.pairing-code input { min-width: 0; height: 40px; padding: 0 14px; border: 1px solid #d5ddeb; border-radius: 9px; outline: 0; color: #17233c; font: 700 16px/1 ui-monospace, SFMono-Regular, Consolas, monospace; letter-spacing: .09em; text-transform: uppercase; }
.pairing-code input:focus { border-color: #3b82f6; box-shadow: 0 0 0 3px rgb(59 130 246 / 12%); }
.pairing-device { margin-top: 20px; padding: 17px 18px; border: 1px solid #dfe7f3; border-radius: 13px; background: #fbfcff; }
.pairing-device__heading { display: flex; align-items: center; gap: 12px; }
.pairing-device__heading > span { display: grid; width: 36px; height: 36px; place-items: center; border-radius: 10px; background: #edf3ff; color: #2563eb; }
.pairing-device__heading div { display: flex; min-width: 0; flex-direction: column; gap: 2px; }
.pairing-device__heading strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 14px; }
.pairing-device__heading small { color: #8a96aa; font-size: 11px; }
.pairing-device dl { margin: 15px 0 0; border-top: 1px solid #edf0f5; }
.pairing-device dl > div { display: grid; grid-template-columns: 100px minmax(0, 1fr); gap: 14px; padding: 10px 0; border-bottom: 1px solid #f0f2f6; font-size: 12px; }
.pairing-device dl > div:last-child { border-bottom: 0; padding-bottom: 0; }
.pairing-device dt { color: #929caf; }.pairing-device dd { margin: 0; overflow-wrap: anywhere; color: #34425d; font-weight: 650; }
.pairing-security, .pairing-error { display: flex; gap: 10px; margin-top: 18px; padding: 12px 14px; border-radius: 10px; font-size: 12px; line-height: 1.6; }
.pairing-security { background: #f2f6fc; color: #697790; }.pairing-security .el-icon { flex: 0 0 auto; margin-top: 2px; color: #2563eb; }
.pairing-error { background: #fff1f2; color: #c7354f; }.pairing-error .el-icon { flex: 0 0 auto; margin-top: 2px; }
.pairing-actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 24px; }.pairing-actions--complete { justify-content: center; }
:global(html.dark) .pairing-page { background: radial-gradient(circle at 50% 0%, rgb(59 130 246 / 18%), transparent 40%), #0d1117; color: #edf3fa; }
:global(html.dark) .pairing-card { border-color: #2d3745; background: rgb(22 27 34 / 98%); box-shadow: 0 24px 72px rgb(0 0 0 / 40%); }
:global(html.dark) .pairing-code input { border-color: #384354; background: #0d1117; color: #edf3fa; }
:global(html.dark) .pairing-device { border-color: #303b4b; background: #111820; }
:global(html.dark) .pairing-device dd { color: #d8e0ea; }
:global(html.dark) .pairing-security { background: #1b2431; color: #a8b4c5; }
@media (max-width: 620px) { .pairing-page { padding: 76px 14px 24px; }.pairing-brand { left: 20px; }.pairing-card { padding: 30px 23px 26px; }.pairing-code > div { grid-template-columns: 1fr; } }
</style>
