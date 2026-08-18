export type AdminNavigationIcon = 'identity' | 'organization' | 'shared-group' | 'download' | 'monitor' | 'release'

export interface AdminNavigationItem {
  id: string
  path: string
  routeName: string
  titleKey: string
  subtitleKey: string
  icon: AdminNavigationIcon
  keywords: readonly string[]
}

export interface AdminSearchOption extends AdminNavigationItem {
  title: string
  subtitle: string
}

export interface AdminSearchHighlightSegment {
  text: string
  highlighted: boolean
}

export const adminNavigationItems: readonly AdminNavigationItem[] = [
  {
    id: 'identity-access',
    path: '/admin',
    routeName: 'admin-console',
    titleKey: 'adminConsole.identity',
    subtitleKey: 'account.pageSubtitle',
    icon: 'identity',
    keywords: ['身份', '访问', '用户', '账号', '角色', '权限', '审批', 'user', 'account', 'role', 'permission', 'approval'],
  },
  {
    id: 'organizations',
    path: '/admin/organizations',
    routeName: 'admin-organizations',
    titleKey: 'adminConsole.organizations',
    subtitleKey: 'organization.subtitle',
    icon: 'organization',
    keywords: ['组织', '工厂', '总部', 'organization', 'factory', 'tenant'],
  },
  {
    id: 'cloud-drive-groups',
    path: '/admin/cloud-drive-groups',
    routeName: 'admin-cloud-drive-groups',
    titleKey: 'adminConsole.sharedGroups',
    subtitleKey: 'adminConsole.sharedGroupsSubtitle',
    icon: 'shared-group',
    keywords: ['共享', '群组', '云盘', '成员', '文件', 'share', 'group', 'drive', 'member', 'file'],
  },
  {
    id: 'download-center',
    path: '/admin/download-center',
    routeName: 'admin-download-center',
    titleKey: 'adminConsole.downloadCenter',
    subtitleKey: 'adminConsole.downloadCenterSubtitle',
    icon: 'download',
    keywords: ['下载', '文件', '执行记录', '结果', 'download', 'file', 'result', 'run'],
  },
  {
    id: 'run-monitor',
    path: '/admin/run-monitor',
    routeName: 'admin-run-monitor',
    titleKey: 'adminConsole.runMonitor',
    subtitleKey: 'adminConsole.runMonitorSubtitle',
    icon: 'monitor',
    keywords: ['运行', '监控', '失败', '异常', '日志', '结果', '智能分析', 'agent', 'run', 'monitor', 'failure'],
  },
  {
    id: 'release-updates',
    path: '/admin/release-updates',
    routeName: 'admin-release-updates',
    titleKey: 'adminConsole.releaseUpdates',
    subtitleKey: 'adminConsole.releaseUpdatesSubtitle',
    icon: 'release',
    keywords: ['版本', '更新', '发布', '日志', 'version', 'release', 'update', 'changelog'],
  },
]

export function filterAdminNavigationOptions(
  options: readonly AdminSearchOption[],
  query: string,
): AdminSearchOption[] {
  const tokens = normalizeSearchText(query).split(' ').filter(Boolean)
  if (tokens.length === 0) return [...options]

  return options
    .map((option, originalIndex) => ({
      option,
      originalIndex,
      score: scoreOption(option, tokens),
    }))
    .filter((entry) => Number.isFinite(entry.score))
    .sort((left, right) => left.score - right.score || left.originalIndex - right.originalIndex)
    .map((entry) => entry.option)
}

export function highlightAdminSearchText(
  value: string,
  query: string,
): AdminSearchHighlightSegment[] {
  const normalizedValue = value.toLocaleLowerCase()
  const matchingToken = normalizeSearchText(query)
    .split(' ')
    .filter(Boolean)
    .find((token) => normalizedValue.includes(token))

  if (!matchingToken) return [{ text: value, highlighted: false }]

  const start = normalizedValue.indexOf(matchingToken)
  const end = start + matchingToken.length
  return [
    ...(start > 0 ? [{ text: value.slice(0, start), highlighted: false }] : []),
    { text: value.slice(start, end), highlighted: true },
    ...(end < value.length ? [{ text: value.slice(end), highlighted: false }] : []),
  ]
}

export function moveAdminSearchSelection(
  currentIndex: number,
  direction: 1 | -1,
  optionCount: number,
): number {
  if (optionCount <= 0) return -1
  if (currentIndex < 0 || currentIndex >= optionCount) {
    return direction === 1 ? 0 : optionCount - 1
  }
  return (currentIndex + direction + optionCount) % optionCount
}

function scoreOption(option: AdminSearchOption, tokens: readonly string[]): number {
  const fields = [
    { value: normalizeSearchText(option.title), weight: 0 },
    ...option.keywords.map((keyword) => ({ value: normalizeSearchText(keyword), weight: 20 })),
    { value: normalizeSearchText(option.subtitle), weight: 40 },
  ]

  let total = 0
  for (const token of tokens) {
    const matches = fields
      .map((field) => {
        const position = field.value.indexOf(token)
        return position === -1 ? Number.POSITIVE_INFINITY : field.weight + position
      })
    const bestMatch = Math.min(...matches)
    if (!Number.isFinite(bestMatch)) return Number.POSITIVE_INFINITY
    total += bestMatch
  }
  return total
}

function normalizeSearchText(value: string): string {
  return String(value ?? '')
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}
