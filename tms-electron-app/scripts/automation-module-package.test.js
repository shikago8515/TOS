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
