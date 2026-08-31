const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const { isTrustedMainWindowSender } = require('../ipc-sender-policy')

test('accepts only the exact main window webContents and mainFrame', () => {
  const trustedEntryUrl = 'http://localhost:5174/'
  const mainFrame = { routingId: 1, url: 'http://localhost:5174/#/home' }
  const childFrame = { routingId: 2, url: 'http://localhost:5174/#/home' }
  const webContents = { mainFrame }
  const mainWindow = {
    isDestroyed: () => false,
    webContents,
  }

  assert.equal(isTrustedMainWindowSender({ sender: webContents, senderFrame: mainFrame }, mainWindow, trustedEntryUrl), true)
  assert.equal(isTrustedMainWindowSender({ sender: webContents, senderFrame: childFrame }, mainWindow, trustedEntryUrl), false)
  assert.equal(isTrustedMainWindowSender({ sender: webContents }, mainWindow, trustedEntryUrl), false)
  assert.equal(isTrustedMainWindowSender({ sender: {}, senderFrame: mainFrame }, mainWindow, trustedEntryUrl), false)

  mainFrame.url = 'https://evil.example.test/'
  assert.equal(isTrustedMainWindowSender({ sender: webContents, senderFrame: mainFrame }, mainWindow, trustedEntryUrl), false)
  mainFrame.url = ''
  assert.equal(isTrustedMainWindowSender({ sender: webContents, senderFrame: mainFrame }, mainWindow, trustedEntryUrl), false)
})

test('rejects senders after the main window is destroyed', () => {
  const trustedEntryUrl = 'http://localhost:5174/'
  const mainFrame = { routingId: 1, url: trustedEntryUrl }
  const webContents = { mainFrame }
  const mainWindow = {
    isDestroyed: () => true,
    webContents,
  }
  assert.equal(isTrustedMainWindowSender({ sender: webContents, senderFrame: mainFrame }, mainWindow, trustedEntryUrl), false)
})

test('all identity and backend IPC handlers route through the trusted sender policy', () => {
  const mainSource = fs.readFileSync(path.resolve(__dirname, '..', 'main-simple.js'), 'utf8')
  for (const channel of [
    'identity:request',
    'identity:clear-session',
    'backend:json-request',
    'get-backend-url',
    'get-remote-backend-url',
    'start-backend-server',
  ]) {
    const start = mainSource.indexOf(`ipcMain.handle('${channel}'`)
    assert.notEqual(start, -1, `missing IPC handler ${channel}`)
    const handlerSource = mainSource.slice(start, start + 900)
    assert.match(handlerSource, /isTrustedIdentitySender\(event\)/, `${channel} bypasses sender policy`)
  }
  for (const channel of [
    'backend:multipart-request',
    'backend:blob-request',
    'backend:cancel-request',
  ]) {
    const start = mainSource.indexOf(`ipcMain.on('${channel}'`)
    assert.notEqual(start, -1, `missing IPC listener ${channel}`)
    const handlerSource = mainSource.slice(start, start + 900)
    assert.match(handlerSource, /isTrustedIdentitySender\(event\)/, `${channel} bypasses sender policy`)
  }
})
