<template>
  <ElDrawer
    v-model="open"
    size="min(640px, 94vw)"
    destroy-on-close
    append-to-body
    class="shared-group-editor-drawer"
    @closed="resetEditor"
  >
    <template #header>
      <div class="editor-heading">
        <span class="editor-heading__icon">
          <ElIcon><Connection /></ElIcon>
        </span>
        <div class="editor-heading__text">
          <strong>{{ editor.mode === 'create' ? t('sharedGroup.create') : t('sharedGroup.edit') }}</strong>
        </div>
      </div>
    </template>

    <ElForm label-position="top" class="editor-form" @submit.prevent>
      <div class="editor-form-row">
        <ElFormItem :label="t('sharedGroup.name')" required>
          <ElInput v-model="editor.name" maxlength="96" show-word-limit />
        </ElFormItem>
        <ElFormItem v-if="editor.mode === 'edit'" :label="t('sharedGroup.status')">
          <div class="editor-status">
            <ElSwitch v-model="editor.enabled" />
            <span>{{ editor.enabled ? t('sharedGroup.enabled') : t('sharedGroup.disabled') }}</span>
          </div>
        </ElFormItem>
      </div>
      <ElFormItem :label="t('sharedGroup.description')">
        <ElInput
          v-model="editor.description"
          type="textarea"
          :rows="3"
          maxlength="255"
          show-word-limit
          :placeholder="t('sharedGroup.descriptionPlaceholder')"
        />
      </ElFormItem>
    </ElForm>

    <section class="member-picker">
      <header class="member-picker__head">
        <div>
          <strong>{{ t('sharedGroup.accountList') }}</strong>
          <span>{{ t('sharedGroup.selectedCount', { count: editor.memberUserIds.length }) }}</span>
        </div>
        <ElInput v-model="accountKeyword" clearable :placeholder="t('sharedGroup.accountSearch')">
          <template #prefix><ElIcon><Search /></ElIcon></template>
        </ElInput>
      </header>
      <ElScrollbar class="member-picker__scroll">
        <ElCheckboxGroup v-model="editor.memberUserIds" class="member-picker__list">
          <ElCheckbox
            v-for="user in filteredUsers"
            :key="user.id"
            :value="user.id"
            :disabled="editor.ownerUserId === user.id"
            class="member-picker__item"
          >
            <ElAvatar :size="34" class="member-picker__avatar">
              {{ initials(user.displayName) }}
            </ElAvatar>
            <span class="member-picker__copy">
              <strong>{{ user.displayName }}</strong>
              <small>{{ user.username }} · {{ user.email }}</small>
            </span>
            <ElTag v-if="editor.ownerUserId === user.id" size="small" effect="plain" type="warning" round>
              <ElIcon><StarFilled /></ElIcon>
              {{ t('sharedGroup.owner') }}
            </ElTag>
          </ElCheckbox>
        </ElCheckboxGroup>
        <ElEmpty v-if="filteredUsers.length === 0" :description="t('sharedGroup.noAccounts')" :image-size="72" />
      </ElScrollbar>
    </section>

    <template #footer>
      <div class="editor-footer">
        <span class="editor-footer__count">{{ t('sharedGroup.selectedCount', { count: editor.memberUserIds.length }) }}</span>
        <div class="editor-footer__actions">
          <ElButton @click="open = false">{{ t('sharedGroup.cancel') }}</ElButton>
          <ElButton type="primary" :loading="saving" class="save-command" @click="saveGroup">
            {{ t('sharedGroup.save') }}
          </ElButton>
        </div>
      </div>
    </template>
  </ElDrawer>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  ElAvatar,
  ElButton,
  ElCheckbox,
  ElCheckboxGroup,
  ElDrawer,
  ElEmpty,
  ElForm,
  ElFormItem,
  ElIcon,
  ElInput,
  ElMessage,
  ElScrollbar,
  ElSwitch,
  ElTag,
} from 'element-plus'
import { Connection, Search, StarFilled } from '@element-plus/icons-vue'

import { useAuthStore } from '../../../../app/stores/authStore'
import { ControlPlaneHttpError } from '../../../../shared/api/controlPlaneClient'
import type { IdentityUser } from '../../../../features/auth/authTypes'
import {
  createCloudDriveGroup,
  fetchIdentityUsers,
  updateCloudDriveGroup,
  type IdentityCloudDriveGroup,
} from '../../../api/identityAdminApi'
import { normalizeCloudDriveGroupMemberIds } from '../cloudDriveGroupMemberSelection'

type EditorMode = 'create' | 'edit'

interface GroupEditorState {
  mode: EditorMode
  groupId: string
  ownerUserId: string
  name: string
  description: string
  enabled: boolean
  version: number
  memberUserIds: string[]
}

const emit = defineEmits<{
  saved: [groupId: string]
  error: [message: string]
}>()

const { t } = useI18n()
const authStore = useAuthStore()
const open = ref(false)
const users = ref<IdentityUser[]>([])
const accountKeyword = ref('')
const saving = ref(false)
const editor = reactive<GroupEditorState>({
  mode: 'create',
  groupId: '',
  ownerUserId: '',
  name: '',
  description: '',
  enabled: true,
  version: 0,
  memberUserIds: [],
})

const filteredUsers = computed(() => {
  const query = accountKeyword.value.trim().toLocaleLowerCase()
  if (!query) return users.value
  return users.value.filter((user) => (
    user.displayName.toLocaleLowerCase().includes(query)
    || user.username.toLocaleLowerCase().includes(query)
    || user.email.toLocaleLowerCase().includes(query)
  ))
})

async function openCreate(): Promise<void> {
  try {
    await ensureUsers()
    resetEditor()
    editor.ownerUserId = authStore.user?.id ?? ''
    editor.memberUserIds = normalizeCloudDriveGroupMemberIds(editor.ownerUserId)
    open.value = true
  } catch (error) {
    emit('error', readError(error))
  }
}

async function openEdit(group: IdentityCloudDriveGroup): Promise<void> {
  try {
    await ensureUsers()
    editor.mode = 'edit'
    editor.groupId = group.id
    editor.ownerUserId = group.ownerUserId
    editor.name = group.name
    editor.description = group.description
    editor.enabled = group.enabled
    editor.version = group.version
    editor.memberUserIds = normalizeCloudDriveGroupMemberIds(
      group.ownerUserId,
      group.members.map((member) => member.userId),
    )
    open.value = true
  } catch (error) {
    emit('error', readError(error))
  }
}

async function ensureUsers(): Promise<void> {
  if (users.value.length > 0) return
  const loaded = new Map<string, IdentityUser>()
  let pageNumber = 1
  let total = 0
  do {
    const page = await fetchIdentityUsers({
      page: pageNumber,
      pageSize: 100,
      enabled: true,
      status: 'ACTIVE',
    })
    page.items.forEach((user) => loaded.set(user.id, user))
    total = page.total
    if (page.items.length === 0) break
    pageNumber += 1
  } while (loaded.size < total && pageNumber <= 100)
  users.value = [...loaded.values()]
}

async function saveGroup(): Promise<void> {
  if (!editor.name.trim()) {
    ElMessage.warning(t('sharedGroup.nameRequired'))
    return
  }
  saving.value = true
  try {
    const payload = {
      name: editor.name.trim(),
      description: editor.description.trim(),
      memberUserIds: normalizeCloudDriveGroupMemberIds(editor.ownerUserId, editor.memberUserIds),
    }
    let savedGroupId = editor.groupId
    if (editor.mode === 'create') {
      const created = await createCloudDriveGroup(payload)
      savedGroupId = created.id
      ElMessage.success(t('sharedGroup.createSuccess'))
    } else {
      await updateCloudDriveGroup(editor.groupId, {
        ...payload,
        enabled: editor.enabled,
        version: editor.version,
      })
      ElMessage.success(t('sharedGroup.updateSuccess'))
    }
    open.value = false
    emit('saved', savedGroupId)
  } catch (error) {
    emit('error', readError(error))
  } finally {
    saving.value = false
  }
}

function resetEditor(): void {
  editor.mode = 'create'
  editor.groupId = ''
  editor.ownerUserId = ''
  editor.name = ''
  editor.description = ''
  editor.enabled = true
  editor.version = 0
  editor.memberUserIds = []
  accountKeyword.value = ''
}

function initials(value: string): string {
  const normalized = value.trim()
  if (!normalized) return '?'
  return Array.from(normalized).slice(0, 2).join('').toLocaleUpperCase()
}

function readError(error: unknown): string {
  if (error instanceof ControlPlaneHttpError || error instanceof Error) return error.message
  return t('sharedGroup.requestFailed')
}

defineExpose({ openCreate, openEdit })
</script>

<style scoped>
.editor-heading,
.editor-footer,
.editor-footer > div,
.editor-status {
  display: flex;
  align-items: center;
}

.editor-heading { gap: 12px; }

.editor-heading__icon {
  width: 36px;
  height: 36px;
  display: grid;
  place-items: center;
  border-radius: 9px;
  background: linear-gradient(135deg, var(--sg-accent-strong, #0d9488), var(--sg-accent, #0f766e));
  color: #ffffff;
  font-size: 16px;
  box-shadow: 0 2px 6px rgba(13, 148, 136, 0.2);
}

.editor-heading strong { color: var(--sg-ink, #0f172a); font-size: 16px; font-weight: 700; }

.editor-form-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 150px;
  gap: 12px;
}

.editor-status {
  min-height: 32px;
  gap: 8px;
  color: var(--sg-text, #334155);
  font-size: 12px;
}

.member-picker {
  overflow: hidden;
  border: 1px solid var(--sg-border, #e2e8f0);
  border-radius: 10px;
}

.member-picker__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--sg-border, #e2e8f0);
  background: var(--sg-surface-subtle, #f8fafc);
}

.member-picker__head strong,
.member-picker__head span { display: block; }
.member-picker__head strong { color: var(--sg-ink, #0f172a); font-size: 13px; font-weight: 700; }
.member-picker__head span { margin-top: 1px; color: var(--sg-muted, #64748b); font-size: 11px; }
.member-picker__head .el-input { width: 260px; }

.member-picker :deep(.el-input__wrapper) {
  border-radius: 8px;
  background: var(--sg-surface, #ffffff);
  box-shadow: 0 0 0 1px var(--sg-border, #e2e8f0) inset;
}

.member-picker__scroll { height: min(420px, calc(100vh - 380px)); min-height: 240px; }

.member-picker__list {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  padding: 10px;
}

.member-picker__item {
  width: 100%;
  height: auto;
  display: flex;
  align-items: center;
  margin: 0;
  padding: 8px 10px;
  border: 1px solid var(--sg-border, #e2e8f0);
  border-radius: 8px;
  background: var(--sg-surface, #ffffff);
  transition: all 0.18s ease;
}

.member-picker__item:hover {
  border-color: #99f6e4;
  background: var(--sg-accent-soft, #f0fdfa);
  transform: translateY(-1px);
}

.member-picker__item :deep(.el-checkbox__label) {
  min-width: 0;
  display: flex;
  flex: 1;
  align-items: center;
  gap: 8px;
  padding-left: 8px;
}

.member-picker__avatar {
  flex: 0 0 auto;
  background: var(--sg-accent-strong, #0d9488);
  color: #ffffff;
  font-size: 12px;
  font-weight: 700;
}

.member-picker__copy { min-width: 0; flex: 1; }
.member-picker__copy strong,
.member-picker__copy small {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.member-picker__copy strong { color: var(--sg-ink, #0f172a); font-size: 12px; font-weight: 700; }
.member-picker__copy small { margin-top: 2px; color: var(--sg-muted, #64748b); font-size: 11px; }

.editor-footer { justify-content: space-between; gap: 12px; }
.editor-footer__count { color: var(--sg-muted, #64748b); font-size: 12px; }
.editor-footer__actions { gap: 8px; }

.save-command {
  border-color: var(--sg-accent-strong, #0d9488);
  border-radius: 8px;
  background: var(--sg-accent-strong, #0d9488);
  font-weight: 600;
}

@media (max-width: 620px) {
  .editor-form-row { grid-template-columns: 1fr; }
  .member-picker__head { align-items: stretch; flex-direction: column; }
  .member-picker__head .el-input { width: 100%; }
  .member-picker__list { grid-template-columns: 1fr; }
  .editor-footer { align-items: flex-end; flex-direction: column; }
}

@media (prefers-reduced-motion: reduce) {
  .member-picker__item { transition: none; }
}
</style>
