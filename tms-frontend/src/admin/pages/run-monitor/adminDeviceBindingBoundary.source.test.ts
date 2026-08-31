import { readdirSync, readFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const monitorRoot = fileURLToPath(new URL('.', import.meta.url))
const identityAdminApiSource = readFileSync(
  fileURLToPath(new URL('../../api/identityAdminApi.ts', import.meta.url)),
  'utf8',
)

function collectMonitorSource(directory: string): string {
  return readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) return [collectMonitorSource(path)]
      if (!entry.isFile() || !['.ts', '.vue'].includes(extname(path)) || entry.name.includes('.test.')) return []
      return [readFileSync(path, 'utf8')]
    })
    .join('\n')
}

describe('admin monitor trusted-device boundary', () => {
  it('keeps pairing approval and revocation out of the admin AI monitor', () => {
    const source = collectMonitorSource(monitorRoot)
    const forbiddenBindingOperations = [
      'createLocalTrustedDevicePairing',
      'decideDevicePairing',
      'revokeProfileTrustedDevice',
      'trustedDeviceHelperClient',
      'devicePairingApi',
      '/api/v1/device-pairings',
      '/api/v1/profile/devices',
      '/api/v1/helper-auth/tokens',
    ]

    for (const operation of forbiddenBindingOperations) {
      expect(source, operation).not.toContain(operation)
    }
  })

  it('exposes admin device inventory through a GET-only client operation', () => {
    const functionStart = identityAdminApiSource.indexOf('export async function fetchIdentityAdminDevices')
    const functionEnd = identityAdminApiSource.indexOf('\nexport ', functionStart + 1)
    const functionSource = identityAdminApiSource.slice(
      functionStart,
      functionEnd === -1 ? identityAdminApiSource.length : functionEnd,
    )

    expect(functionStart).toBeGreaterThanOrEqual(0)
    expect(functionSource).toContain("path: `/api/v1/admin/devices?")
    expect(functionSource).not.toMatch(/method:\s*['"](?:POST|PUT|PATCH|DELETE)['"]/)
    expect(functionSource).not.toContain('/revoke')
  })
})
