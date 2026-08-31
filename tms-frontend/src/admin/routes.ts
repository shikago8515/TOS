import type { RouteRecordRaw } from 'vue-router'

import { tosPermissions } from '../domain/accessControl'

export const adminRoutes: RouteRecordRaw[] = [
  {
    path: '/admin/profile',
    name: 'admin-personal-profile',
    component: () => import('../pages/profile/ProfilePage.vue'),
    meta: {
      title: '个人主页',
      requiredPermission: tosPermissions.userManage,
      appArea: 'admin',
      layout: 'admin',
      isKeepAlive: '1',
      isVisible: '0',
    },
  },
  {
    path: '/admin',
    name: 'admin-console',
    component: () => import('./pages/identity-access/IdentityAccessPage.vue'),
    meta: {
      title: '身份与访问管理',
      requiredPermission: tosPermissions.userManage,
      appArea: 'admin',
      layout: 'admin',
      isKeepAlive: '1',
      isVisible: '1',
    },
  },
  {
    path: '/admin/organizations',
    name: 'admin-organizations',
    component: () => import('./pages/organization-management/OrganizationManagementPage.vue'),
    meta: {
      title: '组织管理',
      requiredPermission: tosPermissions.userManage,
      appArea: 'admin',
      layout: 'admin',
      isKeepAlive: '1',
      isVisible: '1',
    },
  },
  {
    path: '/admin/download-center',
    name: 'admin-download-center',
    component: () => import('./pages/download-center/AdminDownloadCenterPage.vue'),
    meta: {
      title: '下载中心',
      requiredPermission: tosPermissions.userManage,
      appArea: 'admin',
      layout: 'admin',
      isKeepAlive: '1',
      isVisible: '1',
    },
  },
  {
    path: '/admin/run-monitor',
    name: 'admin-run-monitor',
    component: () => import('./pages/run-monitor/RunMonitorPage.vue'),
    meta: {
      title: 'AI 智能监控',
      requiredPermission: tosPermissions.runMonitorView,
      appArea: 'admin',
      layout: 'monitor',
      hideTabs: true,
      isKeepAlive: '0',
      isVisible: '1',
    },
  },
  {
    path: '/admin/cloud-drive-groups',
    name: 'admin-cloud-drive-groups',
    component: () => import('./pages/cloud-drive-groups/CloudDriveGroupsPage.vue'),
    meta: {
      title: '共享群组',
      requiredPermission: tosPermissions.userManage,
      appArea: 'admin',
      layout: 'admin',
      isKeepAlive: '1',
      isVisible: '1',
    },
  },
  {
    path: '/admin/release-updates',
    name: 'admin-release-updates',
    component: () => import('../pages/release-updates/ReleaseUpdatesPage.vue'),
    meta: {
      title: '版本更新记录',
      requiredPermission: tosPermissions.userManage,
      appArea: 'admin',
      layout: 'admin',
      isKeepAlive: '1',
      isVisible: '1',
    },
  },
  {
    path: '/account-management',
    name: 'account-management',
    redirect: { name: 'admin-console' },
    meta: {
      title: '身份与访问管理',
      requiredPermission: tosPermissions.userManage,
      appArea: 'admin',
      layout: 'admin',
      isKeepAlive: '0',
      isVisible: '0',
    },
  },
]
