<template>
  <section class="trusted-devices" aria-labelledby="trusted-devices-title">
    <header class="trusted-devices__header">
      <div>
        <h2 id="trusted-devices-title">可信小助手</h2>
        <p>与账号绑定、可随时撤销的本机设备。</p>
      </div>
      <ElTag v-if="activeDevices.length" type="success" size="small" effect="light" class="trusted-devices__status">
        已连接 {{ activeDevices.length }} 台
      </ElTag>
    </header>

    <div v-if="loading" class="trusted-devices__loading"><ElSkeleton :rows="2" animated /></div>
    <div v-else-if="errorMessage" class="trusted-devices__error" role="alert">{{ errorMessage }}</div>
    <div v-else-if="activeDevices.length" class="trusted-devices__list">
      <article v-for="device in activeDevices" :key="device.bindingId" class="trusted-device-card">
        <span class="trusted-device-card__icon"><ElIcon><Monitor /></ElIcon></span>
        <div class="trusted-device-card__identity">
          <div class="trusted-device-card__name-row">
            <strong class="device-name">{{ device.deviceLabel }}</strong>
            <ElTag size="small" effect="plain" class="device-tag">{{ device.platform || '未知平台' }}</ElTag>
          </div>
          <div class="trusted-device-card__meta">
            <span>版本 {{ device.appVersion || '未知' }}</span>
            <span class="dot-sep">·</span>
            <time>最近连接：{{ formatDate(device.lastSeenAt || device.boundAt) }}</time>
          </div>
        </div>
        <ElButton
          text
          type="danger"
          size="small"
          :loading="revokingId === device.bindingId"
          @click="confirmRevoke(device)"
        >撤销</ElButton>
      </article>
      <div class="trusted-devices__replace-note">
        <ElIcon class="note-icon"><InfoFilled /></ElIcon>
        <span>每个账号最多绑定一台小助手。如需更换电脑，请先撤销当前设备，再连接新的小助手。</span>
      </div>
    </div>
    <div v-else class="trusted-devices__onboarding" aria-labelledby="trusted-helper-onboarding-title">
      <div class="trusted-devices__onboarding-heading">
        <span class="onboarding-icon" aria-hidden="true"><ElIcon><Connection /></ElIcon></span>
        <div>
          <strong id="trusted-helper-onboarding-title">连接本机小助手</strong>
          <p>绑定是可选功能；不绑定不会影响现有任务和其他功能。</p>
        </div>
      </div>
      <ol aria-label="连接本机小助手步骤" class="onboarding-steps">
        <li class="onboarding-step">
          <span class="step-num" aria-hidden="true">01</span>
          <div class="step-body"><strong>启动小助手</strong><p>打开并保持最新版 TOS 小助手在本机运行。</p></div>
        </li>
        <li class="onboarding-step">
          <span class="step-num" aria-hidden="true">02</span>
          <div class="step-body"><strong>发起连接</strong><p>点击下方按钮，网页会自动检测小助手并打开确认页。</p></div>
        </li>
        <li class="onboarding-step">
          <span class="step-num" aria-hidden="true">03</span>
          <div class="step-body"><strong>确认设备</strong><p>核对设备名称、系统和版本；确认后可随时在这里撤销。</p></div>
        </li>
      </ol>
      <div class="trusted-devices__onboarding-action">
        <ElButton type="primary" :loading="pairingStarting" @click="openPairing">
          连接本机小助手
        </ElButton>
        <small>只绑定设备公钥，不会把账号密码写入小助手。</small>
      </div>
      <div
        v-if="pairingMessage"
        class="trusted-devices__pairing-feedback"
        role="status"
        aria-live="polite"
      >
        <span>{{ pairingMessage }}</span>
        <ElButton text type="primary" size="small" @click="openHelperDownload">下载或更新小助手</ElButton>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { Connection, InfoFilled, Monitor } from '@element-plus/icons-vue'
import { ElButton, ElIcon, ElMessage, ElMessageBox, ElSkeleton, ElTag } from 'element-plus'
import { useRouter } from 'vue-router'

import {
  fetchProfileTrustedDevices,
  revokeProfileTrustedDevice,
  type ProfileTrustedDevice,
} from '../profileDeviceApi'
import { createLocalTrustedDevicePairing } from '../../../shared/api/trustedDeviceHelperClient'

const router = useRouter()
const devices = ref<ProfileTrustedDevice[]>([])
const loading = ref(true)
const errorMessage = ref('')
const revokingId = ref('')
const pairingStarting = ref(false)
const pairingMessage = ref('')
const activeDevices = computed(() => devices.value.filter(device => device.status.toUpperCase() === 'ACTIVE'))

onMounted(() => { void load() })

async function load(): Promise<void> {
  loading.value = true
  errorMessage.value = ''
  try {
    devices.value = await fetchProfileTrustedDevices()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '可信设备读取失败。'
  } finally {
    loading.value = false
  }
}

async function confirmRevoke(device: ProfileTrustedDevice): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `撤销“${device.deviceLabel}”后，这台电脑的小助手会立即失去日志与运行上报权限。`,
      '撤销可信设备',
      { type: 'warning', confirmButtonText: '确认撤销', cancelButtonText: '取消' },
    )
  } catch { return }
  revokingId.value = device.bindingId
  try {
    await revokeProfileTrustedDevice(device.bindingId)
    devices.value = devices.value.filter(item => item.bindingId !== device.bindingId)
    ElMessage.success('可信设备已撤销。')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '设备撤销失败。')
  } finally {
    revokingId.value = ''
  }
}

async function openPairing(): Promise<void> {
  if (pairingStarting.value) return
  pairingStarting.value = true
  pairingMessage.value = ''
  try {
    const pairing = await createLocalTrustedDevicePairing()
    await router.push({
      name: 'device-pairing',
      query: { userCode: pairing.userCode },
    })
  } catch (error) {
    pairingMessage.value = error instanceof Error
      ? error.message
      : '暂时无法连接本机小助手，请确认小助手已启动。'
  } finally {
    pairingStarting.value = false
  }
}
function openHelperDownload(): void { void router.push({ name: 'settings' }) }
function formatDate(value: string): string {
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }).format(timestamp) : '--'
}
</script>

<style scoped>
.trusted-devices {
  width: 100%;
  min-width: 0;
  padding: 20px 0;
  border-top: 1px solid var(--el-border-color-lighter);
}
.trusted-devices__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 14px;
}
.trusted-devices h2 {
  margin: 0;
  color: var(--el-text-color-primary);
  font-size: 15px;
  font-weight: 680;
  line-height: 1.3;
}
.trusted-devices p {
  margin: 4px 0 0;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 1.4;
}
.trusted-devices__status {
  flex-shrink: 0;
}
.trusted-devices__list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.trusted-device-card {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 12px 14px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: var(--el-fill-color-blank);
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
.trusted-device-card:hover {
  border-color: var(--el-border-color);
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.04);
}
.trusted-device-card__icon {
  display: grid;
  width: 38px;
  height: 38px;
  flex: 0 0 auto;
  place-items: center;
  border-radius: 8px;
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
  font-size: 18px;
}
.trusted-device-card__identity {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 3px;
}
.trusted-device-card__name-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.device-name {
  overflow: hidden;
  color: var(--el-text-color-primary);
  font-size: 13.5px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.device-tag {
  height: 20px;
  padding: 0 6px;
  font-size: 11px;
}
.trusted-device-card__meta {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--el-text-color-secondary);
  font-size: 11.5px;
}
.dot-sep {
  color: var(--el-text-color-placeholder);
}
.trusted-devices__replace-note {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 4px;
  padding: 8px 12px;
  border-radius: 6px;
  background: var(--el-fill-color-light);
  color: var(--el-text-color-secondary);
  font-size: 11.5px;
  line-height: 1.4;
}
.note-icon {
  flex-shrink: 0;
  color: var(--el-color-info);
  font-size: 14px;
}
.trusted-devices__loading { margin-top: 12px; }
.trusted-devices__error {
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: 6px;
  background: var(--el-color-danger-light-9);
  color: var(--el-color-danger);
  font-size: 12px;
}
.trusted-devices__onboarding {
  margin-top: 12px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: var(--el-fill-color-blank);
  overflow: hidden;
}
.trusted-devices__onboarding-heading {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px 16px;
  border-bottom: 1px solid var(--el-border-color-lighter);
  background: var(--el-fill-color-light);
}
.onboarding-icon {
  display: grid;
  width: 34px;
  height: 34px;
  flex: 0 0 auto;
  place-items: center;
  border-radius: 8px;
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
  font-size: 17px;
}
.trusted-devices__onboarding-heading strong {
  color: var(--el-text-color-primary);
  font-size: 13.5px;
  font-weight: 600;
}
.trusted-devices__onboarding-heading p {
  margin-top: 2px;
  color: var(--el-text-color-secondary);
  font-size: 11.5px;
  line-height: 1.4;
}
.onboarding-steps {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  margin: 0;
  padding: 0;
  list-style: none;
}
.onboarding-step {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 14px 16px;
  border-left: 1px solid var(--el-border-color-lighter);
}
.onboarding-step:first-child { border-left: 0; }
.step-num {
  color: var(--el-color-primary);
  font-size: 16px;
  font-weight: 700;
  line-height: 1.2;
}
.step-body {
  min-width: 0;
}
.step-body strong {
  display: block;
  color: var(--el-text-color-primary);
  font-size: 12px;
  font-weight: 600;
}
.step-body p {
  margin-top: 3px;
  color: var(--el-text-color-secondary);
  font-size: 11px;
  line-height: 1.4;
}
.trusted-devices__onboarding-action {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  border-top: 1px solid var(--el-border-color-lighter);
  background: var(--el-fill-color-blank);
}
.trusted-devices__onboarding-action small {
  color: var(--el-text-color-secondary);
  font-size: 11px;
}
.trusted-devices__pairing-feedback {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 16px;
  border-top: 1px solid var(--el-border-color-lighter);
  background: var(--el-fill-color-extra-light);
  color: var(--el-text-color-secondary);
  font-size: 11.5px;
}
.trusted-devices__pairing-feedback span { min-width: 0; }

@media (max-width: 720px) {
  .onboarding-steps { grid-template-columns: 1fr; }
  .onboarding-step { border-top: 1px solid var(--el-border-color-lighter); border-left: 0; }
  .onboarding-step:first-child { border-top: 0; }
  .trusted-devices__onboarding-action { align-items: flex-start; flex-direction: column; }
  .trusted-devices__pairing-feedback { align-items: flex-start; flex-direction: column; }
}
</style>
