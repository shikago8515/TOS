import { describe, expect, it } from 'vitest'

import { normalizeCloudDriveGroupMemberIds } from './cloudDriveGroupMemberSelection'

describe('normalizeCloudDriveGroupMemberIds', () => {
  it('在新建群组时把群主明确计入已选成员', () => {
    expect(normalizeCloudDriveGroupMemberIds('owner-1')).toEqual(['owner-1'])
  })

  it('只保留群主和用户实际选择的账号，不读取未选择账号', () => {
    const allAvailableUsers = ['owner-1', 'member-1', 'member-2', 'member-3']
    const selectedUsers = [allAvailableUsers[1]]

    expect(normalizeCloudDriveGroupMemberIds(allAvailableUsers[0], selectedUsers)).toEqual([
      'owner-1',
      'member-1',
    ])
  })

  it('去除空值和重复成员并保持群主排在首位', () => {
    expect(normalizeCloudDriveGroupMemberIds(' owner-1 ', [
      'member-1',
      'owner-1',
      '',
      ' member-1 ',
    ])).toEqual(['owner-1', 'member-1'])
  })
})
