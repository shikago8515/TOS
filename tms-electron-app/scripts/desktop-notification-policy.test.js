const assert = require('node:assert/strict')
const test = require('node:test')

const { normalizeDesktopNotificationRequest } = require('../desktop-notification-policy')

test('accepts a bounded TOS notification and an internal action path', () => {
  assert.deepEqual(normalizeDesktopNotificationRequest({
    title: '共享云盘有新文件',
    body: '东莞工厂上传了新文件：packing-list.xlsx',
    actionPath: '/cloud-drive',
  }), {
    title: '共享云盘有新文件',
    body: '东莞工厂上传了新文件：packing-list.xlsx',
    actionPath: '/cloud-drive',
  })
})

test('rejects URLs, traversal, control characters and oversized notification text', () => {
  for (const request of [
    { title: '通知', body: '内容', actionPath: 'https://evil.example.test/' },
    { title: '通知', body: '内容', actionPath: '/../admin' },
    { title: '通知\n注入', body: '内容', actionPath: '/cloud-drive' },
    { title: '通知', body: 'x'.repeat(321), actionPath: '/cloud-drive' },
  ]) {
    assert.throws(() => normalizeDesktopNotificationRequest(request), TypeError)
  }
})
