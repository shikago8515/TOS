import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const editorSource = readFileSync(
  new URL('./components/SharedGroupEditorDrawer.vue', import.meta.url),
  'utf8',
)

describe('SharedGroupEditorDrawer member selection wiring', () => {
  it('新建群组时预选当前登录账号作为不可移除的群主', () => {
    expect(editorSource).toContain("editor.ownerUserId = authStore.user?.id ?? ''")
    expect(editorSource).toContain('editor.memberUserIds = normalizeCloudDriveGroupMemberIds(editor.ownerUserId)')
    expect(editorSource).toContain(':disabled="editor.ownerUserId === user.id"')
  })

  it('使用明确的 checkbox value 并只提交规范化后的选择', () => {
    expect(editorSource).toContain(':value="user.id"')
    expect(editorSource).not.toContain(':label="user.id"')
    expect(editorSource).toContain(
      'memberUserIds: normalizeCloudDriveGroupMemberIds(editor.ownerUserId, editor.memberUserIds)',
    )
  })
})
