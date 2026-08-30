const assert = require('node:assert/strict');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  INVALID_PRIVATE_CONFIGURATION_MODE,
  applyProcessHistoryArchiveEnvironment,
  resolveProcessHistoryArchiveEnvironment,
} = require('../process-history-archive-env');

test('defaults Electron local backend archive mode to disabled', () => {
  assert.deepEqual(resolveProcessHistoryArchiveEnvironment({ processEnvironment: {} }), {
    TOS_PROCESS_HISTORY_ARCHIVE_MODE: 'disabled',
  });
});

test('loads ignored development private archive configuration without exposing it elsewhere', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tos-history-archive-env-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const configurationPath = path.join(directory, 'process-history-archive.env');
  await writeFile(configurationPath, [
    'TOS_PROCESS_HISTORY_ARCHIVE_MODE=remote',
    'TOS_PROCESS_HISTORY_ARCHIVE_URL=https://tos.example.test/tos/desktop-api/api/process-history/result-files',
    'TOS_PROCESS_HISTORY_ARCHIVE_WRITER_ID=desktop-local',
    'TOS_PROCESS_HISTORY_ARCHIVE_TOKEN=test-only-private-token',
    '',
  ].join('\n'));

  assert.deepEqual(resolveProcessHistoryArchiveEnvironment({
    processEnvironment: {},
    privateConfigurationPath: configurationPath,
  }), {
    TOS_PROCESS_HISTORY_ARCHIVE_MODE: 'remote',
    TOS_PROCESS_HISTORY_ARCHIVE_URL: 'https://tos.example.test/tos/desktop-api/api/process-history/result-files',
    TOS_PROCESS_HISTORY_ARCHIVE_WRITER_ID: 'desktop-local',
    TOS_PROCESS_HISTORY_ARCHIVE_TOKEN: 'test-only-private-token',
  });
});

test('explicit process environment wins over the private development file', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tos-history-archive-env-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const configurationPath = path.join(directory, 'process-history-archive.env');
  await writeFile(configurationPath, 'TOS_PROCESS_HISTORY_ARCHIVE_MODE=remote\nTOS_PROCESS_HISTORY_ARCHIVE_TOKEN=private\n');

  assert.deepEqual(resolveProcessHistoryArchiveEnvironment({
    processEnvironment: { TOS_PROCESS_HISTORY_ARCHIVE_MODE: 'local' },
    privateConfigurationPath: configurationPath,
  }), {
    TOS_PROCESS_HISTORY_ARCHIVE_MODE: 'local',
  });
});

test('malformed private configuration degrades safely instead of blocking backend startup', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tos-history-archive-env-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const configurationPath = path.join(directory, 'process-history-archive.env');
  await writeFile(configurationPath, 'UNSUPPORTED_SECRET=must-not-leak\n');

  assert.deepEqual(resolveProcessHistoryArchiveEnvironment({
    processEnvironment: {},
    privateConfigurationPath: configurationPath,
  }), {
    TOS_PROCESS_HISTORY_ARCHIVE_MODE: INVALID_PRIVATE_CONFIGURATION_MODE,
  });
});

test('clears stale inherited archive credentials before applying disabled mode', () => {
  const result = applyProcessHistoryArchiveEnvironment({
    KEEP_ME: 'yes',
    TOS_PROCESS_HISTORY_ARCHIVE_URL: 'http://unsafe.example.test/result-files',
    TOS_PROCESS_HISTORY_ARCHIVE_TOKEN: 'stale-secret',
    TOS_ALLOW_REMOTE_HISTORY_ARCHIVE: '1',
  }, {
    TOS_PROCESS_HISTORY_ARCHIVE_MODE: 'disabled',
  });

  assert.deepEqual(result, {
    KEEP_ME: 'yes',
    TOS_PROCESS_HISTORY_ARCHIVE_MODE: 'disabled',
  });
});

test('preserves one-version legacy remote configuration for backend deprecation handling', () => {
  assert.deepEqual(resolveProcessHistoryArchiveEnvironment({
    processEnvironment: {
      TOS_ALLOW_REMOTE_HISTORY_ARCHIVE: '1',
      TOS_PROCESS_HISTORY_ARCHIVE_URL: 'https://tos.example.test/api/process-history/result-files',
      TOS_PROCESS_HISTORY_ARCHIVE_WRITER_ID: 'legacy-writer',
      TOS_PROCESS_HISTORY_ARCHIVE_TOKEN: 'legacy-token',
    },
  }), {
    TOS_ALLOW_REMOTE_HISTORY_ARCHIVE: '1',
    TOS_PROCESS_HISTORY_ARCHIVE_URL: 'https://tos.example.test/api/process-history/result-files',
    TOS_PROCESS_HISTORY_ARCHIVE_WRITER_ID: 'legacy-writer',
    TOS_PROCESS_HISTORY_ARCHIVE_TOKEN: 'legacy-token',
  });
});
