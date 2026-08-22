const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { pathToFileURL } = require('node:url')

const {
  createMainWindowNavigationHandler,
  isTrustedRendererNavigation,
} = require('../main-window-navigation-policy')

test('trusts only the exact packaged file entry while allowing hash routing', () => {
  const entryPath = path.resolve('C:/Program Files/TOS/resources/app.asar/dist-frontend/index.html')
  const trustedEntryUrl = pathToFileURL(entryPath).toString()

  assert.equal(isTrustedRendererNavigation(`${trustedEntryUrl}#/login`, trustedEntryUrl), true)
  assert.equal(isTrustedRendererNavigation(`${trustedEntryUrl}?redirect=evil`, trustedEntryUrl), false)
  assert.equal(isTrustedRendererNavigation(pathToFileURL(path.join(path.dirname(entryPath), 'other.html')).toString(), trustedEntryUrl), false)
  assert.equal(isTrustedRendererNavigation('file:///C:/Windows/System32/calc.exe', trustedEntryUrl), false)
  assert.equal(isTrustedRendererNavigation('data:text/html,hello', trustedEntryUrl), false)
})

test('trusts only the configured localhost development entry origin and path', () => {
  const trustedEntryUrl = 'http://localhost:5174/'
  assert.equal(isTrustedRendererNavigation('http://localhost:5174/#/login', trustedEntryUrl), true)
  assert.equal(isTrustedRendererNavigation('http://localhost:5174/?next=evil', trustedEntryUrl), false)
  assert.equal(isTrustedRendererNavigation('http://localhost:5174/other', trustedEntryUrl), false)
  assert.equal(isTrustedRendererNavigation('http://127.0.0.1:5174/', trustedEntryUrl), false)
  assert.equal(isTrustedRendererNavigation('https://localhost:5174/', trustedEntryUrl), false)
  assert.equal(isTrustedRendererNavigation('http://localhost:5175/', trustedEntryUrl), false)
})

test('prevents all untrusted main-frame navigation and opens only allowlisted external URLs', async () => {
  const opened = []
  const normalizeExternalUrl = (url) => (
    url === 'https://network.infornexus.com/' ? url : ''
  )
  const handler = createMainWindowNavigationHandler({
    trustedEntryUrl: 'http://localhost:5174/',
    normalizeExternalUrl,
    openExternal: async (url) => opened.push(url),
  })

  const trustedEvent = { preventDefault: () => assert.fail('trusted navigation was blocked') }
  assert.equal(handler(trustedEvent, 'http://localhost:5174/#/home').action, 'allow')

  let externalPrevented = false
  const externalResult = handler({ preventDefault: () => { externalPrevented = true } }, 'https://network.infornexus.com/')
  await Promise.resolve()
  assert.equal(externalPrevented, true)
  assert.deepEqual(externalResult, { action: 'external', url: 'https://network.infornexus.com/' })
  assert.deepEqual(opened, ['https://network.infornexus.com/'])

  let deniedPrevented = false
  const deniedResult = handler({ preventDefault: () => { deniedPrevented = true } }, 'https://evil.example.test/')
  assert.equal(deniedPrevented, true)
  assert.deepEqual(deniedResult, { action: 'deny', url: '' })
  assert.equal(opened.length, 1)
})

test('main window applies the policy to direct navigation and server redirects', () => {
  const mainSource = fs.readFileSync(path.resolve(__dirname, '..', 'main-simple.js'), 'utf8')
  assert.match(mainSource, /webContents\.on\('will-navigate',\s*mainWindowNavigationHandler\)/)
  assert.match(mainSource, /webContents\.on\('will-redirect',\s*mainWindowNavigationHandler\)/)
})
