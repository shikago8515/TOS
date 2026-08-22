import type { Component } from 'vue'
import {
  Clock,
  Connection,
  DataAnalysis,
  Download,
  OfficeBuilding,
  User,
} from '@element-plus/icons-vue'

import type { AdminNavigationIcon } from './adminNavigation'

/** 管理端导航统一使用 Element Plus 官方图标，避免同一入口出现不同视觉语义。 */
export const adminNavigationIcons: Readonly<Record<AdminNavigationIcon, Component>> = Object.freeze({
  identity: User,
  organization: OfficeBuilding,
  'shared-group': Connection,
  download: Download,
  monitor: DataAnalysis,
  release: Clock,
})
