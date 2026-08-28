const fs = require('fs')
const http = require('http')
const path = require('path')
const { spawn } = require('child_process')
const { resolveUserDataDir } = require('./core')

const host = process.env.TMS_AUTOMATION_LAUNCHER_HOST || '127.0.0.1'
const port = Number(process.env.TMS_AUTOMATION_LAUNCHER_PORT || 3210)
const automationAppRoot = process.env.TMS_AUTOMATION_APP_ROOT
  ? path.resolve(process.env.TMS_AUTOMATION_APP_ROOT)
  : path.resolve(__dirname, '..', 'automation-apps')
const userDataDir = resolveUserDataDir({
  userDataDir: process.env.TMS_AUTOMATION_LAUNCHER_DATA_DIR,
  appName: process.env.TMS_AUTOMATION_APP_NAME || 'TOS',
})
const logDir = path.join(userDataDir, 'logs')
const logPath = path.join(logDir, 'automation-launcher.log')
const launcherScriptPath = path.join(__dirname, 'server.js')
const moduleUpdatePanelUrl = `http://${host}:${port}/module-update`

async function main() {
  const protocolUrl = extractProtocolUrl(process.argv.slice(2))
  if (await requestLauncherHealth(1000)) {
    writeStdout(`Automation launcher already ready at http://${host}:${port}\n`)
    await handleProtocolCommand(protocolUrl)
    return
  }

  if (!fs.existsSync(launcherScriptPath)) {
    throw new Error(`Automation launcher entry not found: ${launcherScriptPath}`)
  }

  fs.mkdirSync(logDir, { recursive: true })
  const logFd = fs.openSync(logPath, 'a')
  const env = {
    ...process.env,
    TMS_AUTOMATION_LAUNCHER_HOST: host,
    TMS_AUTOMATION_LAUNCHER_PORT: String(port),
    TMS_AUTOMATION_APP_ROOT: automationAppRoot,
    TMS_AUTOMATION_LAUNCHER_DATA_DIR: userDataDir,
    TMS_AUTOMATION_APP_NAME: process.env.TMS_AUTOMATION_APP_NAME || 'TOS',
    TOS_AUTOMATION_MODULE_UPDATES: process.env.TOS_AUTOMATION_MODULE_UPDATES || '1',
    TOS_AUTOMATION_MODULE_STARTUP_SYNC: process.env.TOS_AUTOMATION_MODULE_STARTUP_SYNC || '1',
  }

  if (process.versions.electron) {
    env.ELECTRON_RUN_AS_NODE = '1'
  }

  try {
    const child = spawn(process.execPath, [launcherScriptPath], {
      cwd: __dirname,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', logFd, logFd],
      env,
    })
    child.unref()
  } finally {
    fs.closeSync(logFd)
  }

  const ready = await waitForLauncher(15000, 500)
  if (!ready) {
    throw new Error(`Automation launcher did not become ready. Log: ${logPath}`)
  }

  writeStdout(`Automation launcher started at http://${host}:${port}\n`)
  await handleProtocolCommand(protocolUrl)
}

function extractProtocolUrl(args) {
  if (!Array.isArray(args)) return ''
  const explicitIndex = args.findIndex(value => value === '--protocol')
  if (explicitIndex >= 0 && typeof args[explicitIndex + 1] === 'string') {
    return args[explicitIndex + 1]
  }
  return args.find(value => typeof value === 'string' && value.startsWith('tos://')) || ''
}

async function handleProtocolCommand(rawUrl) {
  if (!rawUrl) return false
  let parsed
  try {
    parsed = new URL(rawUrl)
  } catch (_error) {
    return false
  }
  if (parsed.protocol !== 'tos:' || parsed.hostname !== 'automation') return false
  if (parsed.pathname === '/launcher/start') return true
  if (parsed.pathname !== '/modules/sync-all') return false

  openLocalUrl(moduleUpdatePanelUrl)
  await requestModuleSync(10 * 60 * 1000)
  return true
}

function requestModuleSync(timeoutMs) {
  return new Promise((resolve, reject) => {
    const requestBody = '{}'
    const req = http.request({
      host,
      port,
      path: '/api/modules/sync-all',
      method: 'POST',
      timeout: timeoutMs,
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(requestBody),
      },
    }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', chunk => { body += chunk })
      res.on('end', () => {
        if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
          reject(new Error(`Automation module sync failed with HTTP ${res.statusCode || 0}.`))
          return
        }
        try {
          const payload = body ? JSON.parse(body) : {}
          if (payload && payload.ok === false) {
            reject(new Error(payload.error || payload.message || 'Automation module sync failed.'))
            return
          }
          resolve(payload)
        } catch (error) {
          reject(error)
        }
      })
    })
    req.on('error', reject)
    req.on('timeout', () => req.destroy(new Error('Automation module sync timed out.')))
    req.write(requestBody)
    req.end()
  })
}

function openLocalUrl(url) {
  if (process.platform !== 'win32') return false
  try {
    const child = spawn('explorer.exe', [url], {
      detached: true,
      windowsHide: false,
      stdio: 'ignore',
    })
    child.unref()
    return true
  } catch (_error) {
    return false
  }
}

function requestLauncherHealth(timeoutMs) {
  return new Promise((resolve) => {
    const req = http.get(`http://${host}:${port}/health`, { timeout: timeoutMs }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => {
        body += chunk
      })
      res.on('end', () => {
        if (res.statusCode !== 200) {
          resolve(false)
          return
        }
        try {
          const payload = body ? JSON.parse(body) : {}
          resolve(Boolean(payload && payload.ok))
        } catch (_error) {
          resolve(false)
        }
      })
    })

    req.on('error', () => resolve(false))
    req.on('timeout', () => {
      req.destroy()
      resolve(false)
    })
  })
}

async function waitForLauncher(timeoutMs, intervalMs) {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeoutMs) {
    if (await requestLauncherHealth(1000)) {
      return true
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
  return false
}

function writeStdout(message) {
  try {
    process.stdout.write(message)
  } catch (_error) {
    // Ignore stdout errors in detached bootstrap flows.
  }
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}

module.exports = {
  extractProtocolUrl,
  handleProtocolCommand,
}
