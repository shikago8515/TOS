function normalizeUserId(value: string): string {
  return value.trim()
}

/**
 * 群主是共享群组的强制成员。统一在编辑器初始化和提交前补齐群主，
 * 避免界面显示的勾选数量与后端最终成员数量不一致。
 */
export function normalizeCloudDriveGroupMemberIds(
  ownerUserId: string,
  selectedUserIds: readonly string[] = [],
): string[] {
  const normalizedOwnerUserId = normalizeUserId(ownerUserId)
  const memberUserIds = new Set<string>()
  if (normalizedOwnerUserId) memberUserIds.add(normalizedOwnerUserId)
  selectedUserIds.forEach((userId) => {
    const normalizedUserId = normalizeUserId(userId)
    if (normalizedUserId) memberUserIds.add(normalizedUserId)
  })
  return [...memberUserIds]
}
