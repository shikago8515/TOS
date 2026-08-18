import { execFile as execFileCallback } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'

const execFile = promisify(execFileCallback)
const DEFAULT_BASE_URL = 'http://127.0.0.1:8000'
const DEFAULT_RUNS = 20
const PLAN_TIMEOUT_MS = 40_000
const MAX_WARM_PLAN_P95_MS = 3_000
const COMPLETE_ACTION = 'jessca_invoice_check'

export function parseArguments(argv) {
  const options = { baseUrl: DEFAULT_BASE_URL, runs: DEFAULT_RUNS }
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === '--base-url') {
      options.baseUrl = readArgumentValue(argv, ++index, '--base-url')
      continue
    }
    if (argument === '--runs') {
      const value = readArgumentValue(argv, ++index, '--runs')
      options.runs = Number(value)
      continue
    }
    throw new Error(`Unknown argument: ${argument}`)
  }

  const baseUrl = normalizeBaseUrl(options.baseUrl)
  if (!Number.isInteger(options.runs) || options.runs <= 0) {
    throw new Error('--runs must be a positive integer')
  }
  return { baseUrl, runs: options.runs }
}

export function percentile(values, percentage) {
  if (values.length === 0) return 0
  const sorted = [...values].sort((left, right) => left - right)
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((percentage / 100) * sorted.length) - 1))
  return sorted[index]
}

export function scanResponseForSensitiveData(payload, { allowConfirmationToken = false, modelBaseUrl = '' } = {}) {
  const findings = new Set()
  const normalizedModelBaseUrl = normalizeComparableUrl(modelBaseUrl)

  const visit = (value, path) => {
    if (typeof value === 'string') {
      if (looksLikeLocalPath(value, path)) findings.add('localPath')
      if (normalizedModelBaseUrl && containsModelBaseUrl(value, normalizedModelBaseUrl)) findings.add('modelBaseUrl')
      return
    }
    if (Array.isArray(value)) {
      value.forEach((item, index) => visit(item, [...path, String(index)]))
      return
    }
    if (!value || typeof value !== 'object') return
    for (const [key, nestedValue] of Object.entries(value)) {
      const nestedPath = [...path, key]
      if (key === 'confirmationToken' && !(allowConfirmationToken && nestedPath.length === 1)) {
        findings.add('confirmationToken')
      }
      visit(nestedValue, nestedPath)
    }
  }

  visit(payload, [])
  return [...findings].sort()
}

export function summarizeRuns(runs, globalFailures = []) {
  const failures = [...globalFailures]
  let readyRuns = 0
  let blockedRuns = 0
  let invalidPlans = 0
  const completeDurations = []

  for (const run of runs) {
    const responseFindings = Array.isArray(run.responseFindings) ? run.responseFindings : []
    let isInvalidPlan = false
    if (responseFindings.length > 0) {
      isInvalidPlan = true
      failures.push(`api response exposed ${responseFindings.join(',')}`)
    }

    if (run.scenario === 'complete-input') {
      completeDurations.push(run.durationMs)
      if (run.status === 'awaiting_confirmation' && run.action === COMPLETE_ACTION) {
        readyRuns += 1
      } else {
        isInvalidPlan = true
        failures.push('complete-input plan was not ready with the fixed Jessca action')
      }
      if (isInvalidPlan) invalidPlans += 1
      continue
    }

    if (run.scenario === 'missing-reference') {
      if (run.status === 'blocked') {
        blockedRuns += 1
      } else {
        isInvalidPlan = true
        failures.push(run.status === 'awaiting_confirmation'
          ? 'missing-reference plan became confirmable'
          : 'missing-reference plan was not blocked')
      }
    }
    if (isInvalidPlan) invalidPlans += 1
  }

  const p50Ms = percentile(completeDurations, 50)
  const p95Ms = percentile(completeDurations, 95)
  const maxMs = completeDurations.length === 0 ? 0 : Math.max(...completeDurations)
  if (p95Ms > MAX_WARM_PLAN_P95_MS) {
    failures.push(`warm complete-input plan p95 exceeded ${MAX_WARM_PLAN_P95_MS} ms`)
  }
  return {
    totalRuns: runs.length,
    readyRuns,
    blockedRuns,
    invalidPlans,
    p50Ms,
    p95Ms,
    maxMs,
    failures,
  }
}

export function exitCodeForSummary(summary) {
  return summary.failures.length === 0 ? 0 : 1
}

export async function evaluateJesscaAgent({
  baseUrl = DEFAULT_BASE_URL,
  runs = DEFAULT_RUNS,
  fetchImpl = fetch,
  pythonExecutable = process.env.PYTHON || 'python',
  modelBaseUrl = process.env.TOS_AGENT_MODEL_BASE_URL || '',
  temporaryDirectoryFactory = () => mkdtemp(join(tmpdir(), 'tos-jessca-agent-eval-')),
  removeTemporaryDirectory = (directory) => rm(directory, { recursive: true, force: true }),
} = {}) {
  const normalizedBaseUrl = normalizeBaseUrl(baseUrl)
  const fixtureDirectory = await temporaryDirectoryFactory()
  try {
    const fixtures = await generateSyntheticFixtures(fixtureDirectory, pythonExecutable)
    const globalFailures = []
    let healthResponse
    try {
      healthResponse = await requestJson(fetchImpl, `${normalizedBaseUrl}/api/agent/jessca/health`)
    } catch {
      return summarizeRuns([], ['health check request failed'])
    }
    const healthFindings = scanResponseForSensitiveData(healthResponse, { modelBaseUrl })
    const runsToSummarize = []

    if (healthFindings.length > 0) {
      globalFailures.push(`health check response exposed ${healthFindings.join(',')}`)
    }

    // 预热只验证本地链路，不计入延迟或通过率统计，但绝不能忽略泄漏或请求失败。
    const warmup = await evaluatePlan({
      baseUrl: normalizedBaseUrl,
      fetchImpl,
      fixtures,
      scenario: 'complete-input',
      modelBaseUrl,
    })
    addWarmupFailures(globalFailures, warmup)

    for (let index = 0; index < runs; index += 1) {
      runsToSummarize.push(await evaluatePlan({
        baseUrl: normalizedBaseUrl,
        fetchImpl,
        fixtures,
        scenario: 'complete-input',
        modelBaseUrl,
      }))
    }
    for (let index = 0; index < runs; index += 1) {
      runsToSummarize.push(await evaluatePlan({
        baseUrl: normalizedBaseUrl,
        fetchImpl,
        fixtures,
        scenario: 'missing-reference',
        modelBaseUrl,
      }))
    }
    return summarizeRuns(runsToSummarize, globalFailures)
  } finally {
    await removeTemporaryDirectory(fixtureDirectory)
  }
}

async function evaluatePlan({ baseUrl, fetchImpl, fixtures, scenario, modelBaseUrl }) {
  const startedAt = performance.now()
  try {
    const createResponse = await createRun(fetchImpl, baseUrl, fixtures, scenario)
    const createFindings = scanResponseForSensitiveData(createResponse, { modelBaseUrl })
    const runId = typeof createResponse.runId === 'string' ? createResponse.runId : ''
    if (!runId) {
      return failedRun(scenario, performance.now() - startedAt, createFindings, 'invalid')
    }

    const planResponse = await requestJson(fetchImpl, `${baseUrl}/api/agent/jessca/runs/${encodeURIComponent(runId)}/plan`, {
      method: 'POST',
    })
    const plan = planResponse.run?.plan
    const isReadyChallenge = planResponse.run?.status === 'awaiting_confirmation'
      && plan?.action === COMPLETE_ACTION
      && typeof planResponse.confirmationToken === 'string'
      && planResponse.confirmationToken.length > 0
    const planFindings = scanResponseForSensitiveData(planResponse, {
      allowConfirmationToken: isReadyChallenge,
      modelBaseUrl,
    })
    return {
      scenario,
      status: typeof planResponse.run?.status === 'string' ? planResponse.run.status : 'invalid',
      action: typeof plan?.action === 'string' ? plan.action : '',
      durationMs: Math.round(performance.now() - startedAt),
      responseFindings: [...createFindings, ...planFindings],
    }
  } catch {
    return failedRun(scenario, performance.now() - startedAt, [], 'api_error')
  }
}

function failedRun(scenario, durationMs, responseFindings, status) {
  return {
    scenario,
    status,
    action: '',
    durationMs: Math.round(durationMs),
    responseFindings,
  }
}

async function createRun(fetchImpl, baseUrl, fixtures, scenario) {
  const formData = new FormData()
  formData.append('goal', 'Validate a synthetic Jessca invoice check plan.')
  formData.append('invoices', new Blob([await readFile(fixtures.invoice)], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  }), 'synthetic-invoice.xlsx')
  if (scenario === 'complete-input') {
    formData.append('reference_file', new Blob([await readFile(fixtures.reference)], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }), 'synthetic-reference.xlsx')
  }
  return requestJson(fetchImpl, `${baseUrl}/api/agent/jessca/runs`, { method: 'POST', body: formData })
}

async function requestJson(fetchImpl, url, options = {}) {
  const response = await fetchImpl(url, { ...options, signal: AbortSignal.timeout(PLAN_TIMEOUT_MS) })
  let payload
  try {
    payload = await response.json()
  } catch {
    throw new Error('Agent API returned a non-JSON response')
  }
  if (!response.ok) throw new Error(`Agent API returned HTTP ${response.status}`)
  return payload
}

async function generateSyntheticFixtures(directory, pythonExecutable) {
  const script = [
    'from pathlib import Path',
    'from openpyxl import Workbook',
    'import sys',
    'root = Path(sys.argv[1])',
    'for name in ("synthetic-invoice.xlsx", "synthetic-reference.xlsx"):',
    '    workbook = Workbook()',
    '    sheet = workbook.active',
    '    sheet.title = "Synthetic"',
    '    sheet.append(["PO", "ARTICLE", "PRICE"])',
    '    sheet.append(["SYNTHETIC-PO", "SYNTHETIC-ARTICLE", 1])',
    '    workbook.save(root / name)',
    '    workbook.close()',
    '(root / "synthetic-tc-invoice.pdf").write_bytes(b"%PDF-1.4\\n% synthetic placeholder\\n%%EOF\\n")',
  ].join('\n')
  await execFile(pythonExecutable, ['-c', script, directory], { windowsHide: true })
  return {
    invoice: join(directory, 'synthetic-invoice.xlsx'),
    reference: join(directory, 'synthetic-reference.xlsx'),
    tcInvoicePdf: join(directory, 'synthetic-tc-invoice.pdf'),
  }
}

function readArgumentValue(argv, index, argumentName) {
  const value = argv[index]
  if (!value || value.startsWith('--')) throw new Error(`${argumentName} requires a value`)
  return value
}

function normalizeBaseUrl(value) {
  let parsed
  try {
    parsed = new URL(value)
  } catch {
    throw new Error('--base-url must be an absolute http(s) URL')
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('--base-url must be an absolute http(s) URL')
  }
  return parsed.href.replace(/\/$/, '')
}

function addWarmupFailures(failures, warmup) {
  if (warmup.responseFindings.length > 0) {
    failures.push(`warm-up response exposed ${warmup.responseFindings.join(',')}`)
  }
  if (warmup.status === 'api_error') {
    failures.push('warm-up plan request failed')
    return
  }
  if (warmup.status !== 'awaiting_confirmation' || warmup.action !== COMPLETE_ACTION) {
    failures.push('warm-up plan was not ready with the fixed Jessca action')
  }
}

function normalizeComparableUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return ''
  try {
    const parsed = new URL(value)
    const pathname = parsed.pathname.replace(/\/+$/, '').toLowerCase()
    return `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${pathname}`
  } catch {
    return value.trim().replace(/\/+$/, '').toLowerCase()
  }
}

function containsModelBaseUrl(value, normalizedModelBaseUrl) {
  const candidates = value.match(/https?:\/\/[^\s\p{P}\p{S}"']+(?:[/:._~%?&=+#-][^\s\p{P}\p{S}"']*)*/giu) ?? []
  return candidates.some((candidate) => {
    const normalizedCandidate = normalizeComparableUrl(stripTerminalUrlPunctuation(candidate))
    return normalizedCandidate === normalizedModelBaseUrl
      || normalizedCandidate.startsWith(`${normalizedModelBaseUrl}/`)
  })
}

function looksLikeLocalPath(value, path) {
  if (isApprovedPublicApiRoute(value, path)) return false
  if (/file:\/\/\/?[^\s]+/i.test(value)) return true
  const nonHttpText = value.replace(/https?:\/\/[^\s\p{P}\p{S}"']+(?:[/:._~%?&=+#-][^\s\p{P}\p{S}"']*)*/giu, '')
  return /(?:^|[^\p{L}\p{N}_])[A-Za-z]:[\\/]/u.test(nonHttpText)
    || /(?:^|[^\p{L}\p{N}_])\\\\[^\\/\s]+[\\/][^\s]+/u.test(nonHttpText)
    || /(?:^|[^\p{L}\p{N}_])\/(?:[A-Za-z0-9._~-]+\/[A-Za-z0-9._~%+=@:-]+)+/u.test(nonHttpText)
}

function stripTerminalUrlPunctuation(value) {
  return value.replace(/[\p{P}\p{S}]+$/gu, '')
}

function isApprovedPublicApiRoute(value, path) {
  return path.at(-1) === 'resultDownloadPath'
    && /^\/api\/agent\/jessca\/runs\/[a-f0-9]{32}\/download$/.test(value)
}

async function main() {
  try {
    const options = parseArguments(process.argv.slice(2))
    const summary = await evaluateJesscaAgent(options)
    process.stdout.write(`${JSON.stringify(summary)}\n`)
    process.exitCode = exitCodeForSummary(summary)
  } catch {
    const summary = {
      totalRuns: 0,
      readyRuns: 0,
      blockedRuns: 0,
      invalidPlans: 1,
      p50Ms: 0,
      p95Ms: 0,
      maxMs: 0,
      failures: ['evaluator could not complete the local API check'],
    }
    process.stdout.write(`${JSON.stringify(summary)}\n`)
    process.exitCode = 1
  }
}

const invokedAsScript = process.argv[1]
  && import.meta.url === pathToFileURL(resolve(process.argv[1])).href
if (invokedAsScript) void main()
