import { spawn } from 'node:child_process'

const DEFAULT_TIMEOUT_MS = 7_000
const MAX_OUTPUT_BYTES = 16 * 1024

export class CloudreveProvisioningError extends Error {
  constructor(message) {
    super(message)
    this.name = 'CloudreveProvisioningError'
  }
}

/**
 * 通过独立 Python 进程写入本地 Cloudreve SQLite。
 * 密码只经 stdin 传递，避免出现在命令行、进程列表或日志中。
 */
export class CloudreveSqliteProvisioner {
  constructor({
    databasePath,
    scriptPath,
    pythonCommand = 'python3',
    spawnImpl = spawn,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  } = {}) {
    this.databasePath = String(databasePath ?? '').trim()
    this.scriptPath = String(scriptPath ?? '').trim()
    this.pythonCommand = String(pythonCommand ?? '').trim()
    this.spawnImpl = spawnImpl
    this.timeoutMs = timeoutMs
  }

  get enabled() {
    return Boolean(this.databasePath && this.scriptPath && this.pythonCommand)
  }

  async provision({ email, password, displayName }) {
    if (!this.enabled || !isEmail(email) || typeof password !== 'string' || password.length < 16) {
      throw new CloudreveProvisioningError('Cloudreve provisioner configuration is invalid.')
    }

    return await this.#execute({
      operation: 'provision_account',
      email: email.trim().toLowerCase(),
      password,
      displayName: typeof displayName === 'string' ? displayName.trim() : '',
    }, new Set(['created', 'exists']))
  }

  async configureLocalRuntime({ publicBaseUrl, storagePathRule }) {
    if (!this.enabled || typeof publicBaseUrl !== 'string' || typeof storagePathRule !== 'string') {
      throw new CloudreveProvisioningError('Cloudreve local runtime configuration is invalid.')
    }

    return await this.#execute({
      operation: 'configure_local_runtime',
      publicBaseUrl: publicBaseUrl.trim(),
      storagePathRule: storagePathRule.trim(),
    }, new Set(['configured']))
  }

  async #execute(payload, expectedStatuses) {
    const input = JSON.stringify(payload)
    return await new Promise((resolve, reject) => {
      const child = this.spawnImpl(this.pythonCommand, [this.scriptPath], {
        env: {
          PATH: process.env.PATH ?? '',
          LANG: 'C.UTF-8',
          PYTHONIOENCODING: 'utf-8',
          PYTHONUTF8: '1',
          TOS_CLOUDREVE_DB_PATH: this.databasePath,
        },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      })

      let stdout = ''
      let stderrBytes = 0
      let settled = false
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        finishReject('Cloudreve provisioner timed out.')
      }, this.timeoutMs)

      const finishReject = (message) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(new CloudreveProvisioningError(message))
      }

      child.once('error', () => finishReject('Cloudreve provisioner could not start.'))
      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString('utf8')
        if (Buffer.byteLength(stdout, 'utf8') > MAX_OUTPUT_BYTES) {
          child.kill('SIGKILL')
          finishReject('Cloudreve provisioner returned too much output.')
        }
      })
      child.stderr.on('data', (chunk) => {
        stderrBytes += chunk.length
        if (stderrBytes > MAX_OUTPUT_BYTES) {
          child.kill('SIGKILL')
          finishReject('Cloudreve provisioner returned too much error output.')
        }
      })
      child.once('close', (code) => {
        if (settled) return
        if (code !== 0) {
          finishReject('Cloudreve provisioner failed.')
          return
        }
        try {
          const result = JSON.parse(stdout)
          if (!expectedStatuses.has(result?.status)) {
            finishReject('Cloudreve provisioner returned an invalid status.')
            return
          }
          settled = true
          clearTimeout(timer)
          resolve({ status: result.status })
        } catch (_) {
          finishReject('Cloudreve provisioner returned invalid JSON.')
        }
      })

      child.stdin.on('error', () => finishReject('Cloudreve provisioner input failed.'))
      child.stdin.end(input)
    })
  }
}

function isEmail(value) {
  return typeof value === 'string'
    && value.length <= 100
    && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())
}
