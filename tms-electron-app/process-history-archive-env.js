const fs = require('fs');

const ARCHIVE_ENVIRONMENT_NAMES = Object.freeze([
  'TOS_PROCESS_HISTORY_ARCHIVE_MODE',
  'TOS_PROCESS_HISTORY_ARCHIVE_URL',
  'TOS_PROCESS_HISTORY_ARCHIVE_WRITER_ID',
  'TOS_PROCESS_HISTORY_ARCHIVE_TOKEN',
  'TOS_PROCESS_HISTORY_DISABLE_LOCAL_ARCHIVE',
  'TOS_ALLOW_REMOTE_HISTORY_ARCHIVE',
]);

const INVALID_PRIVATE_CONFIGURATION_MODE = 'invalid-private-config';
const MAX_PRIVATE_CONFIGURATION_BYTES = 64 * 1024;

function resolveProcessHistoryArchiveEnvironment({
  processEnvironment = process.env,
  privateConfigurationPath = '',
} = {}) {
  const inheritedValues = pickArchiveEnvironment(processEnvironment);
  if (Object.keys(inheritedValues).length > 0) {
    return normalizeArchiveEnvironment(inheritedValues);
  }

  if (privateConfigurationPath && fs.existsSync(privateConfigurationPath)) {
    try {
      const privateValues = readPrivateArchiveEnvironment(privateConfigurationPath);
      return normalizeArchiveEnvironment(privateValues);
    } catch (_error) {
      // 私有配置错误不得阻断本机业务后端；无效 mode 会通过 readiness 暴露脱敏 issue。
      return {
        TOS_PROCESS_HISTORY_ARCHIVE_MODE: INVALID_PRIVATE_CONFIGURATION_MODE,
      };
    }
  }

  return {
    TOS_PROCESS_HISTORY_ARCHIVE_MODE: 'disabled',
  };
}

function applyProcessHistoryArchiveEnvironment(targetEnvironment, archiveEnvironment) {
  const result = { ...(targetEnvironment || {}) };
  for (const name of ARCHIVE_ENVIRONMENT_NAMES) {
    delete result[name];
  }
  for (const [name, value] of Object.entries(archiveEnvironment || {})) {
    if (ARCHIVE_ENVIRONMENT_NAMES.includes(name)) {
      result[name] = String(value);
    }
  }
  return result;
}

function readPrivateArchiveEnvironment(configurationPath) {
  const stat = fs.statSync(configurationPath);
  if (!stat.isFile() || stat.size > MAX_PRIVATE_CONFIGURATION_BYTES) {
    throw new Error('Process history archive private configuration is invalid.');
  }

  const values = {};
  const contents = fs.readFileSync(configurationPath, 'utf8');
  for (const rawLine of contents.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const separatorIndex = line.indexOf('=');
    if (separatorIndex <= 0) {
      throw new Error('Process history archive private configuration is invalid.');
    }
    const name = line.slice(0, separatorIndex).trim();
    let value = line.slice(separatorIndex + 1).trim();
    if (!ARCHIVE_ENVIRONMENT_NAMES.includes(name) || Object.hasOwn(values, name)) {
      throw new Error('Process history archive private configuration is invalid.');
    }
    if (
      value.length >= 2
      && ((value.startsWith('"') && value.endsWith('"'))
        || (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    values[name] = value;
  }
  return values;
}

function pickArchiveEnvironment(source) {
  const values = {};
  for (const name of ARCHIVE_ENVIRONMENT_NAMES) {
    if (Object.prototype.hasOwnProperty.call(source || {}, name)) {
      values[name] = String(source[name] ?? '');
    }
  }
  return values;
}

function normalizeArchiveEnvironment(values) {
  const explicitMode = String(values.TOS_PROCESS_HISTORY_ARCHIVE_MODE || '').trim().toLowerCase();
  if (explicitMode) {
    if (explicitMode === 'disabled' || explicitMode === 'local') {
      return { TOS_PROCESS_HISTORY_ARCHIVE_MODE: explicitMode };
    }
    if (explicitMode !== 'remote') {
      return { TOS_PROCESS_HISTORY_ARCHIVE_MODE: explicitMode };
    }
    return pickExplicitRemoteEnvironment(values);
  }

  if (Object.hasOwn(values, 'TOS_ALLOW_REMOTE_HISTORY_ARCHIVE')) {
    if (!isTruthy(values.TOS_ALLOW_REMOTE_HISTORY_ARCHIVE)) {
      return {
        TOS_ALLOW_REMOTE_HISTORY_ARCHIVE: values.TOS_ALLOW_REMOTE_HISTORY_ARCHIVE,
      };
    }
    return {
      TOS_ALLOW_REMOTE_HISTORY_ARCHIVE: values.TOS_ALLOW_REMOTE_HISTORY_ARCHIVE,
      ...pickRemoteCredentials(values),
    };
  }

  if (
    Object.hasOwn(values, 'TOS_PROCESS_HISTORY_ARCHIVE_URL')
    || Object.hasOwn(values, 'TOS_PROCESS_HISTORY_ARCHIVE_WRITER_ID')
    || Object.hasOwn(values, 'TOS_PROCESS_HISTORY_ARCHIVE_TOKEN')
  ) {
    return pickRemoteCredentials(values);
  }

  if (Object.hasOwn(values, 'TOS_PROCESS_HISTORY_DISABLE_LOCAL_ARCHIVE')) {
    return {
      TOS_PROCESS_HISTORY_DISABLE_LOCAL_ARCHIVE: values.TOS_PROCESS_HISTORY_DISABLE_LOCAL_ARCHIVE,
    };
  }

  return {
    TOS_PROCESS_HISTORY_ARCHIVE_MODE: 'disabled',
  };
}

function pickExplicitRemoteEnvironment(values) {
  return {
    TOS_PROCESS_HISTORY_ARCHIVE_MODE: 'remote',
    ...pickRemoteCredentials(values),
  };
}

function pickRemoteCredentials(values) {
  const result = {};
  for (const name of [
    'TOS_PROCESS_HISTORY_ARCHIVE_URL',
    'TOS_PROCESS_HISTORY_ARCHIVE_WRITER_ID',
    'TOS_PROCESS_HISTORY_ARCHIVE_TOKEN',
  ]) {
    if (Object.hasOwn(values, name)) {
      result[name] = values[name];
    }
  }
  return result;
}

function isTruthy(value) {
  return ['1', 'true', 'yes', 'on'].includes(String(value || '').trim().toLowerCase());
}

module.exports = {
  ARCHIVE_ENVIRONMENT_NAMES,
  INVALID_PRIVATE_CONFIGURATION_MODE,
  applyProcessHistoryArchiveEnvironment,
  readPrivateArchiveEnvironment,
  resolveProcessHistoryArchiveEnvironment,
};
