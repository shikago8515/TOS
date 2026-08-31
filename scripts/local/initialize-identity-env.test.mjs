import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  backfillLocalIdentityPrivateValues,
  renderLocalIdentityEnvironment,
} from './initialize-identity-env.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

test('local identity initializer replaces every required private placeholder without touching OIDC defaults', async () => {
  const example = await readFile(resolve(repoRoot, 'tms-identity-service', '.env.example'), 'utf8')
  const privateValues = {
    TOS_IDENTITY_DB_PASSWORD: 'identity-database-secret',
    TOS_INSIGHT_DATASOURCE_PASSWORD: 'insight-database-secret',
    TOS_IDENTITY_BOOTSTRAP_PASSWORD: 'Bootstrap-Secret-123',
    TOS_IDENTITY_GATEWAY_SECRET: 'gateway-secret-at-least-thirty-two-characters',
    TOS_IDENTITY_HELPER_INTROSPECTION_SECRET: 'helper-introspection-secret-at-least-thirty-two-characters',
    TOS_IDENTITY_CLOUD_SSO_SECRET: 'cloud-secret-at-least-thirty-two-characters',
    TOS_IDENTITY_NOTIFICATION_INGRESS_SECRET: 'notification-secret-at-least-thirty-two-characters',
    TOS_IDENTITY_MINIO_ACCESS_KEY: 'toslocalaccesskey',
    TOS_IDENTITY_MINIO_SECRET_KEY: 'minio-secret-at-least-thirty-two-characters',
    TOS_IDENTITY_VERIFICATION_SECRET: 'verification-secret-at-least-thirty-two-characters',
  }

  const rendered = renderLocalIdentityEnvironment(example, privateValues)

  for (const [key, value] of Object.entries(privateValues)) {
    assert.match(rendered, new RegExp(`^${key}=${value}$`, 'm'))
  }
  assert.match(rendered, /^TOS_IDENTITY_OIDC_CLIENT_SECRET=<replace-with-client-secret-min-16-chars>$/m)
})

test('local identity initializer backfills a new service secret without replacing existing values', () => {
  const existing = 'TOS_IDENTITY_DB_PASSWORD=keep-existing-secret\n'
  const result = backfillLocalIdentityPrivateValues(existing, {
    TOS_IDENTITY_DB_PASSWORD: 'must-not-replace',
    TOS_INSIGHT_DATASOURCE_PASSWORD: 'insight-secret',
    TOS_IDENTITY_BOOTSTRAP_PASSWORD: 'bootstrap-secret',
    TOS_IDENTITY_GATEWAY_SECRET: 'gateway-secret',
    TOS_IDENTITY_HELPER_INTROSPECTION_SECRET: 'helper-secret',
    TOS_IDENTITY_CLOUD_SSO_SECRET: 'cloud-secret',
    TOS_IDENTITY_NOTIFICATION_INGRESS_SECRET: 'notification-secret',
    TOS_IDENTITY_MINIO_ACCESS_KEY: 'minio-access',
    TOS_IDENTITY_MINIO_SECRET_KEY: 'minio-secret',
    TOS_IDENTITY_VERIFICATION_SECRET: 'verification-secret',
  })

  assert.match(result.rendered, /^TOS_IDENTITY_DB_PASSWORD=keep-existing-secret$/m)
  assert.doesNotMatch(result.rendered, /must-not-replace/)
  assert.match(result.rendered, /^TOS_IDENTITY_HELPER_INTROSPECTION_SECRET=helper-secret$/m)
  assert.equal(result.added.length, 9)
})

test('local identity initializer refuses an incomplete generated secret set', () => {
  assert.throws(
    () => renderLocalIdentityEnvironment('TOS_IDENTITY_DB_PASSWORD=<replace-with-secret>\n', {}),
    /Missing generated private value/,
  )
})
