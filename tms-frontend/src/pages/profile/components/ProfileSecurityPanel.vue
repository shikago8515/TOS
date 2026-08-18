<template>
  <section class="profile-security" aria-labelledby="profile-security-title">
    <h2 id="profile-security-title">安全中心</h2>

    <div class="security-actions">
      <button class="security-row" type="button" @click="passwordDrawerOpen = true">
        <span class="security-row__icon"><ElIcon><Lock /></ElIcon></span>
        <span class="security-row__copy">
          <strong>密码管理</strong>
          <small>{{ profile.mustChangePassword ? '需要立即修改登录密码' : '修改密码，增强账户安全性' }}</small>
        </span>
        <ElIcon class="security-row__arrow"><ArrowRight /></ElIcon>
      </button>

      <button class="security-row" type="button" @click="sessionsOpen = true">
        <span class="security-row__icon"><ElIcon><Monitor /></ElIcon></span>
        <span class="security-row__copy">
          <strong>登录设备与会话</strong>
          <small>查看和管理当前登录设备及活动会话</small>
        </span>
        <ElIcon class="security-row__arrow"><ArrowRight /></ElIcon>
      </button>
    </div>

    <ProfilePasswordDrawer
      :open="passwordDrawerOpen"
      :profile="profile"
      :saving="saving"
      :request-password-code="requestPasswordCode"
      :change-password="changePassword"
      @update:open="setPasswordDrawerOpen"
    />

    <ElDrawer
      v-model="sessionsOpen"
      class="profile-session-drawer"
      direction="rtl"
      size="min(560px, 92vw)"
      append-to-body
    >
      <template #header>
        <div class="session-drawer__heading">
          <span class="session-drawer__icon"><ElIcon><Monitor /></ElIcon></span>
          <div>
            <h3>登录设备与会话</h3>
            <p>管理当前仍有效的登录会话</p>
          </div>
        </div>
      </template>

      <div class="session-drawer__toolbar">
        <span>{{ sessions.length }} 台设备在线</span>
        <ElButton
          v-if="otherSessionCount > 0"
          type="danger"
          plain
          size="small"
          :loading="actionId === 'others'"
          @click="confirmRevokeOthers"
        >
          撤销其他 {{ otherSessionCount }} 台
        </ElButton>
      </div>

      <div v-if="sessions.length" class="session-list">
        <article v-for="session in sessions" :key="session.id" class="session-row">
          <div class="session-row__head">
            <span class="session-row__device-icon">
              <ElIcon>
                <Monitor v-if="session.clientType === 'ELECTRON'" />
                <ChromeFilled v-else />
              </ElIcon>
            </span>

            <div class="session-row__identity">
              <strong>{{ sessionDeviceLabel(session) }}</strong>
              <div class="session-row__tags">
                <ElTag v-if="session.current" type="success" size="small" effect="light">当前设备</ElTag>
                <ElTag v-if="session.rememberMe" size="small" effect="plain">保持登录</ElTag>
              </div>
            </div>

            <ElButton
              v-if="!session.current"
              type="danger"
              text
              size="small"
              :loading="actionId === session.id"
              @click="confirmRevokeSession(session)"
            >
              撤销
            </ElButton>
          </div>

          <dl class="session-row__facts">
            <div><dt>IP 地址</dt><dd>{{ session.sourceIp || '--' }}</dd></div>
            <div><dt>登录时间</dt><dd>{{ formatProfileDate(session.createdAt) }}</dd></div>
            <div><dt>过期时间</dt><dd>{{ formatProfileDate(session.expiresAt) }}</dd></div>
          </dl>
        </article>
      </div>

      <ElEmpty v-else description="没有活跃会话" :image-size="72" />
    </ElDrawer>
  </section>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue'
import {
  ArrowRight,
  ChromeFilled,
  Lock,
  Monitor,
} from '@element-plus/icons-vue'
import {
  ElButton,
  ElDrawer,
  ElEmpty,
  ElIcon,
  ElMessageBox,
  ElTag,
} from 'element-plus'

import ProfilePasswordDrawer from './ProfilePasswordDrawer.vue'
import { formatProfileDate, sessionDeviceLabel } from '../profileModel'
import type { ProfileOverview, ProfileSession } from '../profileTypes'

const props = defineProps<{
  profile: ProfileOverview
  sessions: ProfileSession[]
  otherSessionCount: number
  actionId: string
  saving: boolean
  passwordFormRequest?: number
  requestPasswordCode: () => Promise<number | null>
  changePassword: (
    currentPassword: string,
    newPassword: string,
    verificationCode: string,
  ) => Promise<boolean>
}>()

const emit = defineEmits<{
  revokeSession: [sessionId: string]
  revokeOthers: []
  passwordFormClosed: []
}>()

const sessionsOpen = ref(false)
const passwordDrawerOpen = ref(Boolean(props.passwordFormRequest))

watch(
  () => props.passwordFormRequest,
  (requestVersion) => {
    if (requestVersion) passwordDrawerOpen.value = true
  },
)

function setPasswordDrawerOpen(open: boolean): void {
  passwordDrawerOpen.value = open
  if (!open) emit('passwordFormClosed')
}

async function confirmRevokeSession(session: ProfileSession): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `确认撤销 ${sessionDeviceLabel(session)} 的登录会话？`,
      '撤销登录设备',
      { confirmButtonText: '确认撤销', cancelButtonText: '取消', type: 'warning' },
    )
    emit('revokeSession', session.id)
  } catch (_error) {
    // 取消确认时保持当前会话。
  }
}

async function confirmRevokeOthers(): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `将撤销当前设备之外的 ${props.otherSessionCount} 个活跃会话。`,
      '撤销其他设备',
      { confirmButtonText: '全部撤销', cancelButtonText: '取消', type: 'warning' },
    )
    emit('revokeOthers')
  } catch (_error) {
    // 取消确认时保持当前会话。
  }
}
</script>

<style scoped>
.profile-security {
  width: 100%;
  min-width: 0;
}

.profile-security h2 {
  margin: 0 0 10px;
  color: var(--el-text-color-primary);
  font-size: 15px;
  font-weight: 680;
  line-height: 1.3;
}

.security-actions {
  display: block;
  width: 100%;
  border-top: 1px solid var(--el-border-color-lighter);
}

.security-row {
  box-sizing: border-box;
  appearance: none;
  display: grid;
  grid-template-columns: 25px minmax(0, 1fr) 18px;
  align-items: center;
  gap: 15px;
  width: 100%;
  min-height: 54px;
  padding: 0 6px 0 10px;
  border: 0;
  border-bottom: 1px solid var(--el-border-color-lighter);
  border-radius: 0;
  background: transparent;
  box-shadow: none;
  color: inherit;
  cursor: pointer;
  font: inherit;
  text-align: left;
  transition: background 0.16s ease;
}

.security-row:hover,
.security-row:focus-visible {
  background: color-mix(in srgb, var(--el-color-primary) 4%, transparent);
  outline: none;
}

.security-row__icon {
  display: grid;
  place-items: center;
  color: var(--el-text-color-regular);
  font-size: 20px;
}

.security-row__copy {
  min-width: 0;
}

.security-row__copy strong,
.security-row__copy small {
  display: block;
}

.security-row__copy strong {
  color: var(--el-text-color-primary);
  font-size: 12.5px;
  font-weight: 620;
  line-height: 1.35;
}

.security-row__copy small {
  margin-top: 3px;
  color: var(--el-text-color-secondary);
  font-size: 10.5px;
  line-height: 1.35;
}

.security-row__arrow {
  color: var(--el-text-color-placeholder);
  font-size: 14px;
}

.session-drawer__heading {
  display: flex;
  align-items: center;
  gap: 12px;
}

.session-drawer__icon,
.session-row__device-icon {
  display: grid;
  place-items: center;
  flex: 0 0 38px;
  width: 38px;
  height: 38px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--el-color-primary) 11%, transparent);
  color: var(--el-color-primary);
  font-size: 17px;
}

.session-drawer__heading h3,
.session-drawer__heading p {
  margin: 0;
}

.session-drawer__heading h3 {
  color: var(--el-text-color-primary);
  font-size: 15px;
}

.session-drawer__heading p {
  margin-top: 3px;
  color: var(--el-text-color-secondary);
  font-size: 11px;
}

.session-drawer__toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 14px;
  padding: 9px 12px;
  border-radius: 8px;
  background: var(--el-fill-color-light);
  color: var(--el-text-color-secondary);
  font-size: 11px;
}

.session-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.session-row {
  padding: 13px 14px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 10px;
  background: var(--el-bg-color);
}

.session-row__head {
  display: flex;
  align-items: center;
  gap: 10px;
}

.session-row__identity {
  min-width: 0;
  flex: 1;
}

.session-row__identity strong {
  display: block;
  color: var(--el-text-color-primary);
  font-size: 12px;
}

.session-row__tags {
  display: flex;
  gap: 5px;
  margin-top: 4px;
}

.session-row__facts {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  margin: 12px 0 0;
  padding-top: 11px;
  border-top: 1px solid var(--el-border-color-lighter);
}

.session-row__facts dt {
  color: var(--el-text-color-secondary);
  font-size: 10.5px;
}

.session-row__facts dd {
  margin: 3px 0 0;
  overflow: hidden;
  color: var(--el-text-color-primary);
  font-size: 10.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (max-width: 560px) {
  .session-row__facts {
    grid-template-columns: 1fr;
  }
}

@media (prefers-reduced-motion: reduce) {
  .security-row {
    transition: none;
  }
}
</style>
