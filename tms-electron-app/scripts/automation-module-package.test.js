const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

test('automation module packages exclude nested pnpm publish artifacts', () => {
  const source = fs.readFileSync(
    path.join(__dirname, 'build-automation-module-packages.js'),
    'utf8',
  )

  assert.match(
    source,
    /return \[\s*'node_modules',\s*'\.pnpm',/,
    'nested .pnpm trees can exceed the helper Expand-Archive path limit',
  )
})

test('hot-update executors keep shared browser runtime inside each module package', () => {
  const appIds = ['shipping-automation-demo', 'microsoft-login-n8n-demo']
  const sharedFiles = [
    'active-run-browser-session.mjs',
    'browser-mode.mjs',
    'browser-run-context.mjs',
    'browser-session-factory.mjs',
    'embedded-browser-client.mjs',
    'run-queue.mjs',
  ]

  for (const appId of appIds) {
    for (const filename of sharedFiles) {
      const source = fs.readFileSync(
        path.join(__dirname, '..', 'automation-apps', appId, 'shared', filename),
        'utf8',
      )
      assert.doesNotMatch(
        source,
        /playwright-console\/lib\/browser/,
        `${appId}/${filename} must not import a sibling app that is absent from its hot-update zip`,
      )
      assert.ok(source.length > 100, `${appId}/${filename} must contain its module-local implementation`)
    }
  }
})
