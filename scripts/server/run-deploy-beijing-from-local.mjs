import { spawn, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(scriptDir, '..', '..')
const deployScriptPath = resolve(scriptDir, 'deploy-beijing-from-local.ps1.txt')
const deployScriptSource = readFileSync(deployScriptPath, 'utf8')
const pwshLookup = process.platform === 'win32'
  ? spawnSync('where.exe', ['pwsh.exe'], { stdio: 'ignore' })
  : null
const powershell = process.platform === 'win32'
  ? pwshLookup.status === 0 ? 'pwsh.exe' : 'powershell.exe'
  : 'pwsh'
const deployArgumentsEnvironmentName = 'TOS_DEPLOY_ARGUMENTS_JSON'
const stringArguments = new Map([
  ['remotehost', 'RemoteHost'],
  ['remoteuser', 'RemoteUser'],
  ['remotesourcedir', 'RemoteSourceDir'],
  ['remotedeploydir', 'RemoteDeployDir'],
])
const switchArguments = new Map([
  ['dryrun', 'DryRun'],
  ['skipfetch', 'SkipFetch'],
  ['nocache', 'NoCache'],
  ['allowsameorigincloudreve', 'AllowSameOriginCloudreve'],
  ['allowinsecurehttp', 'AllowInsecureHttp'],
  ['gracefuldeploy', 'GracefulDeploy'],
  ['preserverunobserver', 'PreserveRunObserver'],
  ['validatecandidatesbeforeswitch', 'ValidateCandidatesBeforeSwitch'],
])

function parseDeployArguments(args) {
  const parsedArguments = {}

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]
    const match = /^--?([A-Za-z][A-Za-z0-9-]*)$/.exec(argument)
    const normalizedName = match?.[1].replaceAll('-', '').toLowerCase()

    if (switchArguments.has(normalizedName)) {
      parsedArguments[switchArguments.get(normalizedName)] = true
      continue
    }

    if (stringArguments.has(normalizedName)) {
      const value = args[index + 1]
      if (typeof value !== 'string' || /^--?[A-Za-z]/.test(value)) {
        throw new Error(`Missing value for deployment argument: ${argument}`)
      }
      parsedArguments[stringArguments.get(normalizedName)] = value
      index += 1
      continue
    }

    throw new Error(`Unknown deployment argument: ${argument}`)
  }

  return parsedArguments
}

const deployArguments = parseDeployArguments(process.argv.slice(2))
const powershellCommand = [
  '[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)',
  `$rawDeployParameters = ConvertFrom-Json -InputObject $env:${deployArgumentsEnvironmentName}`,
  '$deployParameters = @{}',
  'foreach ($property in $rawDeployParameters.PSObject.Properties) { $deployParameters[$property.Name] = $property.Value }',
  '$deployScriptSource = [Console]::In.ReadToEnd()',
  '& ([ScriptBlock]::Create($deployScriptSource)) @deployParameters',
].join('; ')

const child = spawn(
  powershell,
  ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', powershellCommand],
  {
    env: {
      ...process.env,
      [deployArgumentsEnvironmentName]: JSON.stringify(deployArguments),
      TOS_DEPLOY_REPO_ROOT: repoRoot,
    },
    stdio: ['pipe', 'inherit', 'inherit'],
  },
)

child.stdin.on('error', (error) => {
  if (error.code !== 'EPIPE') {
    console.error(`Failed to stream the deployment script to ${powershell}: ${error.message}`)
  }
})
child.stdin.end(deployScriptSource)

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
