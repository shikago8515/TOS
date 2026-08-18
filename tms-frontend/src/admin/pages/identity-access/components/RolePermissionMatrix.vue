<template>
  <section class="permission-panel" :aria-label="t('account.permissionMatrix.title')">
    <ElAlert
      v-if="!loading && roles.length === 0"
      :title="t('account.permissionMatrix.unavailable')"
      type="warning"
      :closable="false"
      show-icon
    />

    <div class="permission-panel__matrix">
      <ElTable v-loading="loading" :data="permissionRows" border>
        <ElTableColumn :label="t('account.permissionMatrix.permission')" min-width="220" fixed="left">
          <template #default="{ row }">
            <div class="permission-definition">
              <strong>{{ t(readPermission(row).labelKey) }}</strong>
            </div>
          </template>
        </ElTableColumn>

        <ElTableColumn
          v-for="role in roleAccess"
          :key="role.code"
          min-width="180"
          align="center"
        >
          <template #header>
            <div class="permission-role-heading">
              <strong>{{ t(role.labelKey) }}</strong>
              <small>{{ t(role.organizationKey) }}</small>
            </div>
          </template>
          <template #default="{ row }">
            <span
              v-if="role.configured"
              class="permission-state"
              :class="{ 'permission-state--granted': hasPermission(role, readPermission(row).code) }"
            >
              <ElIcon>
                <CircleCheckFilled v-if="hasPermission(role, readPermission(row).code)" />
                <CircleCloseFilled v-else />
              </ElIcon>
              {{ t(hasPermission(role, readPermission(row).code)
                ? 'account.permissionMatrix.granted'
                : 'account.permissionMatrix.notGranted') }}
            </span>
            <ElTag v-else size="small" type="warning" effect="plain">
              {{ t('account.permissionMatrix.notConfigured') }}
            </ElTag>
          </template>
        </ElTableColumn>
      </ElTable>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElAlert, ElIcon, ElTable, ElTableColumn, ElTag } from 'element-plus'
import { CircleCheckFilled, CircleCloseFilled } from '@element-plus/icons-vue'

import type { TosPermissionCode } from '../../../../domain/accessControl'
import type { IdentityRole } from '../../../api/identityAdminApi'
import {
  buildSystemRoleAccess,
  permissionDefinitions,
  type PermissionDefinition,
  type SystemRoleAccess,
} from '../accountAccessModel'

const props = defineProps<{
  roles: IdentityRole[]
  loading: boolean
}>()

const { t } = useI18n()
const roleAccess = computed(() => buildSystemRoleAccess(props.roles))
const permissionRows = [...permissionDefinitions]

function readPermission(value: unknown): PermissionDefinition {
  return value as PermissionDefinition
}

function hasPermission(role: SystemRoleAccess, permission: TosPermissionCode): boolean {
  return role.permissions.has(permission)
}
</script>

<style scoped>
.permission-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
  border: 1px solid var(--el-border-color-lighter, #e2e8f0);
  border-radius: 12px;
  background: var(--el-bg-color, #fff);
}

.permission-panel__matrix {
  overflow-x: auto;
}

.permission-definition strong {
  color: var(--el-text-color-primary, #172033);
  font-size: 13px;
}

.permission-role-heading strong,
.permission-role-heading small {
  display: block;
}

.permission-role-heading small {
  margin-top: 2px;
  color: var(--el-text-color-secondary, #64748b);
  font-size: 10px;
  font-weight: 400;
}

.permission-state {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--el-text-color-placeholder, #94a3b8);
  font-size: 12px;
}

.permission-state--granted {
  color: #087d79;
  font-weight: 650;
}

@media (max-width: 576px) {
  .permission-panel { padding: 14px; }
}
</style>
