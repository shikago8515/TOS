import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { generateNotes } from '@semantic-release/release-notes-generator'

const require = createRequire(import.meta.url)
const config = require('../../release.config.cjs')
const semver = require('semver')
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

test('semantic-release recognizes beta.3 tags while publishing the beta.3 channel', () => {
  assert.equal(config.repositoryUrl, 'http://172.16.48.208:3001/luenthai-ai/TOS.git')
  assert.deepEqual(config.branches, [
    'stable',
    {
      name: 'main',
      prerelease: 'beta',
      channel: 'beta.3',
    },
  ])
  assert.equal(config.tagFormat, 'v${version}')
  assert.equal(semver.inc('1.0.0-beta.3.1', 'prerelease', config.branches[1].prerelease), '1.0.0-beta.3.2')
})

test('semantic-release updates TOS version files before committing release assets', () => {
  const pluginNames = config.plugins.map((plugin) => (Array.isArray(plugin) ? plugin[0] : plugin))
  const tosPluginIndex = pluginNames.indexOf('./scripts/engineering/semantic-release-tos-plugin.mjs')
  const gitPluginIndex = pluginNames.indexOf('@semantic-release/git')

  assert(tosPluginIndex >= 0)
  assert(gitPluginIndex >= 0)
  assert(tosPluginIndex < gitPluginIndex)

  const gitPlugin = config.plugins.find((plugin) => Array.isArray(plugin) && plugin[0] === '@semantic-release/git')
  const expectedReleaseAssets = [
    'app-version.json',
    'tms-backend/app_version.py',
    'tms-frontend/src/shared/version/appVersion.ts',
    'tms-frontend/src/shared/version/releaseHistory.json',
    'tms-frontend/src/shared/version/releaseManifest.json',
    'tms-frontend/src/shared/version/releaseNotes.json',
    'tms-backend/data/release_updates_seed.json',
    'tms-electron-app/package.json',
    'tms-electron-app/package-lock.json',
    'tms-electron-app/automation-helper-version.json',
    'tms-electron-app/automation-apps/registry.json',
    'tms-electron-app/automation-apps/shipping-automation-demo/package.json',
  ]

  for (const expectedAsset of expectedReleaseAssets) {
    assert(gitPlugin[1].assets.includes(expectedAsset), `${expectedAsset} must be committed by semantic-release`)
  }

  assert.equal(
    gitPlugin[1].message,
    'chore(release): 发布 v${nextRelease.version} [skip ci]\n\n${nextRelease.notes}',
  )
})

test('semantic-release generates Chinese release section titles', async () => {
  const releaseNotesPlugin = config.plugins.find(
    (plugin) => Array.isArray(plugin) && plugin[0] === '@semantic-release/release-notes-generator',
  )
  assert(releaseNotesPlugin)

  const notes = await generateNotes(releaseNotesPlugin[1], {
    commits: [
      { hash: '1111111', message: 'feat(storage): 新增公司归档镜像' },
      { hash: '2222222', message: 'fix: 修复历史结果下载' },
      { hash: '3333333', message: 'perf: 优化文件校验速度' },
    ],
    lastRelease: { gitTag: 'v1.0.0-beta.3.1', gitHead: '0000000' },
    nextRelease: { version: '1.0.0-beta.3.2', gitTag: 'v1.0.0-beta.3.2', gitHead: '4444444' },
    options: { repositoryUrl: config.repositoryUrl },
    cwd: repoRoot,
  })

  assert.match(notes, /### 新增功能/)
  assert.match(notes, /### 问题修复/)
  assert.match(notes, /### 性能优化/)
  assert.doesNotMatch(notes, /Features|Bug Fixes|Performance Improvements/)
})

test('Gitea semantic-release skips stale main push runs', () => {
  const workflow = readFileSync(resolve(repoRoot, '.gitea', 'workflows', 'tos-check.yml'), 'utf8')

  assert.match(workflow, /^name: TOS 检查$/m)
  assert.match(workflow, /^\s+name: 全仓库检查$/m)
  assert.match(workflow, /^\s+- name: 自动生成版本并发布$/m)
  assert.match(workflow, /latest_main_sha=.*git ls-remote .*refs\/heads\/main/)
  assert.match(workflow, /\[ "\$latest_main_sha" != "\$GITEA_SHA" \]/)
  assert.match(workflow, /Skip semantic-release: main has moved/)
})
