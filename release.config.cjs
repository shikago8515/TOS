const releaseNoteTypes = [
  { type: 'feat', section: '新增功能' },
  { type: 'feature', section: '新增功能' },
  { type: 'fix', section: '问题修复' },
  { type: 'perf', section: '性能优化' },
  { type: 'revert', section: '回退变更' },
  { type: 'docs', section: '文档', hidden: true },
  { type: 'style', section: '代码样式', hidden: true },
  { type: 'chore', section: '维护', hidden: true },
  { type: 'refactor', section: '代码重构', hidden: true },
  { type: 'test', section: '测试', hidden: true },
  { type: 'build', section: '构建调整', hidden: true },
  { type: 'ci', section: '持续集成', hidden: true },
]

module.exports = {
  repositoryUrl: 'http://172.16.48.208:3001/luenthai-ai/TOS.git',
  tagFormat: 'v${version}',
  branches: [
    'stable',
    {
      name: 'main',
      prerelease: 'beta',
      channel: 'beta.3',
    },
  ],
  plugins: [
    [
      '@semantic-release/commit-analyzer',
      {
        preset: 'conventionalcommits',
        releaseRules: [
          { type: 'feat', release: 'minor' },
          { type: 'fix', release: 'patch' },
          { type: 'perf', release: 'patch' },
          { type: 'refactor', release: 'patch' },
          { type: 'build', release: 'patch' },
          { type: 'ci', release: 'patch' },
          { type: 'docs', release: false },
          { type: 'test', release: false },
          { type: 'chore', release: false },
        ],
      },
    ],
    [
      '@semantic-release/release-notes-generator',
      {
        preset: 'conventionalcommits',
        presetConfig: {
          types: releaseNoteTypes,
        },
      },
    ],
    [
      '@semantic-release/changelog',
      {
        changelogFile: 'CHANGELOG.md',
      },
    ],
    [
      './scripts/engineering/semantic-release-tos-plugin.mjs',
      {
        repository: 'luenthai-ai/TOS',
      },
    ],
    [
      '@semantic-release/git',
      {
        assets: [
          'CHANGELOG.md',
          'app-version.json',
          'tms-backend/app_version.py',
          'tms-backend/data/release_updates_seed.json',
          'tms-frontend/src/shared/version/appVersion.ts',
          'tms-frontend/src/shared/version/releaseHistory.json',
          'tms-frontend/src/shared/version/releaseManifest.json',
          'tms-frontend/src/shared/version/releaseNotes.json',
          'tms-electron-app/package.json',
          'tms-electron-app/package-lock.json',
          'tms-electron-app/automation-helper-version.json',
          'tms-electron-app/automation-apps/registry.json',
          'tms-electron-app/automation-apps/shipping-automation-demo/package.json',
        ],
        message: 'chore(release): 发布 v${nextRelease.version} [skip ci]\n\n${nextRelease.notes}',
      },
    ],
  ],
}
