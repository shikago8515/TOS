import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const deployScript = resolve(scriptDir, 'deploy-beijing-from-local.ps1')
const powershell = process.platform === 'win32' ? 'powershell.exe' : 'pwsh'

const result = spawnSync(
  powershell,
  ['-ExecutionPolicy', 'Bypass', '-File', deployScript, ...process.argv.slice(2)],
  {
    stdio: ['ignore', 'inherit', 'inherit'],
  },
)

if (result.error) {
  console.error(`Failed to start ${powershell}: ${result.error.message}`)
  process.exit(1)
}

if (result.signal) {
  console.error(`${powershell} terminated by signal ${result.signal}`)
  process.exit(1)
}

process.exit(result.status ?? 1)
