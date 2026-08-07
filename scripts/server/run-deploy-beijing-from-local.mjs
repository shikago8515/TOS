import { spawn } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const deployScript = resolve(scriptDir, 'deploy-beijing-from-local.ps1')
const powershell = process.platform === 'win32' ? 'powershell.exe' : 'pwsh'

const child = spawn(
  powershell,
  ['-ExecutionPolicy', 'Bypass', '-File', deployScript, ...process.argv.slice(2)],
  {
    stdio: ['pipe', 'inherit', 'inherit'],
  },
)

child.stdin.on('error', () => {})

child.on('error', (error) => {
  console.error(`Failed to start ${powershell}: ${error.message}`)
  process.exit(1)
})

child.on('exit', (code, signal) => {
  if (signal) {
    console.error(`${powershell} terminated by signal ${signal}`)
    process.exit(1)
  }

  process.exit(code ?? 1)
})
