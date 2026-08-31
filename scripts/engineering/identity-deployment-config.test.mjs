import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(scriptDir, '..', '..')
const deploymentRoot = join(repoRoot, 'deploy', 'tos-identity')

async function readDeploymentFile(name) {
  return readFile(join(deploymentRoot, name), 'utf8')
}

async function readRepoFile(...segments) {
  return readFile(join(repoRoot, ...segments), 'utf8')
}

function directiveValues(source, directive) {
  const escapedDirective = directive.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(`^\\s*${escapedDirective}\\s+([^;]+);`, 'gmi')
  return Array.from(source.matchAll(pattern), (match) => match[1].trim())
}

function activeConfiguration(source) {
  return source
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith('#'))
    .join('\n')
}

function locationBody(source, modifier, path) {
  const escapedModifier = modifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const escapedPath = path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = source.match(
    new RegExp(`location\\s+${escapedModifier}\\s+${escapedPath}\\s*\\{([\\s\\S]*?)\\n\\}`, 'm'),
  )
  assert.ok(match, `missing Nginx location: ${modifier} ${path}`)
  return match[1]
}

function assertNoAutheliaInclude(source, fileName) {
  assert.doesNotMatch(
    activeConfiguration(source),
    /^\s*include\s+[^;\n]*authelia[^;\n]*;/mi,
    `${fileName} must not activate an Authelia include`,
  )
}

test('identity proxy locations explicitly disable inherited outer authentication', async () => {
  const source = await readDeploymentFile('nginx-identity.locations.conf')
  const rateLimitSource = await readDeploymentFile('nginx-identity-rate-limit.http.conf')

  const authRequestValues = directiveValues(source, 'auth_request')
  assert.equal(authRequestValues.filter((value) => value === 'off').length, 12)
  assert.equal(
    authRequestValues.filter((value) => value === '/_tos_process_history_archive_auth').length,
    3,
  )
  assert.deepEqual(directiveValues(source, 'auth_basic'), Array(15).fill('off'))
  assert.match(source, /location\s+\^~\s+\/tos\/identity-api\//)
  assert.match(source, /location\s+=\s+\/tos\/identity-api\s*\{[\s\S]*?return\s+308\s+\/tos\/identity-api\//)
  assert.doesNotMatch(source, /location\s+=\s+\/tos\/identity-api\s*\{[\s\S]*?return\s+301\s+/)
  const identityBody = locationBody(source, '^~', '/tos/identity-api/')
  assert.deepEqual(directiveValues(identityBody, 'proxy_pass'), ['http://127.0.0.1:18088/'])
  assert.doesNotMatch(identityBody, /\blimit_except\b/)
  assert.match(source, /location\s+=\s+\/_tos_identity_authz/)
  assert.match(source, /\binternal;/)
  assert.match(source, /^\s*proxy_set_header\s+X-Forwarded-For\s+\$remote_addr;/mi)
  assert.match(source, /^\s*proxy_set_header\s+Forwarded\s+"";/mi)
  assert.match(source, /^\s*proxy_set_header\s+X-Forwarded-Port\s+\$server_port;/mi)
  assert.doesNotMatch(source, /\$proxy_add_x_forwarded_for/)
  assert.match(source, /^\s*limit_req\s+zone=tos_identity_edge_ip\s+burst=40\s+nodelay;/mi)
  assert.match(source, /^\s*limit_req_status\s+429;/mi)
  assert.match(
    rateLimitSource,
    /^\s*limit_req_zone\s+\$binary_remote_addr\s+zone=tos_identity_edge_ip:10m\s+rate=20r\/s;/mi,
  )
  assertNoAutheliaInclude(source, 'nginx-identity.locations.conf')

  const authzBody = locationBody(source, '=', '/_tos_identity_authz')
  assert.deepEqual(directiveValues(authzBody, 'proxy_method'), ['GET'])
  assert.deepEqual(directiveValues(authzBody, 'proxy_pass_request_body'), ['off'])
  assert.deepEqual(directiveValues(authzBody, 'proxy_set_header X-TOS-Gateway-Secret'), [
    '"__TOS_IDENTITY_GATEWAY_SECRET__"',
  ])
})

test('installed Helper routes bypass browser auth only for the three device-token endpoints', async () => {
  const source = await readDeploymentFile('nginx-identity.locations.conf')
  const routePattern = '^/tos/desktop-api/api/run-observer/(?:helpers/register|evidence-requests/poll|evidence-responses)$'
  const body = locationBody(source, '~', routePattern)

  assert.deepEqual(directiveValues(body, 'auth_request'), ['off'])
  assert.deepEqual(directiveValues(body, 'auth_basic'), ['off'])
  assert.deepEqual(directiveValues(body, 'proxy_set_header Authorization'), ['$http_authorization'])
  assert.deepEqual(directiveValues(body, 'proxy_set_header Cookie'), ['""'])
  assert.deepEqual(directiveValues(body, 'proxy_pass'), ['http://127.0.0.1:18000'])
  assert.deepEqual(directiveValues(body, 'proxy_read_timeout'), ['35s'])
  assert.match(body, /rewrite\s+\^\/tos\/desktop-api\(\/\.\*\)\$\s+\$1\s+break;/)
  for (const header of [
    'X-TOS-User-Id',
    'X-TOS-Tenant-Id',
    'X-TOS-Username',
    'X-TOS-Roles',
    'X-TOS-Permissions',
    'X-TOS-Workspace-Codes',
    'X-TOS-Proxy-Secret',
    'X-TOS-Gateway-Secret',
    'Remote-User',
    'X-Forwarded-User',
  ]) {
    assert.deepEqual(directiveValues(body, `proxy_set_header ${header}`), ['""'])
  }
  assertNoAutheliaInclude(body, routePattern)
  const evidenceResponse = locationBody(
    source,
    '=',
    '/tos/desktop-api/api/run-observer/evidence-responses',
  )
  assert.deepEqual(directiveValues(evidenceResponse, 'auth_request'), ['off'])
  assert.deepEqual(directiveValues(evidenceResponse, 'auth_basic'), ['off'])
  assert.deepEqual(directiveValues(evidenceResponse, 'client_max_body_size'), ['24m'])
  assert.deepEqual(directiveValues(evidenceResponse, 'proxy_read_timeout'), ['60s'])
  assert.deepEqual(directiveValues(evidenceResponse, 'proxy_send_timeout'), ['60s'])
  assert.deepEqual(directiveValues(evidenceResponse, 'proxy_set_header Authorization'), [
    '$http_authorization',
  ])
  assert.deepEqual(directiveValues(evidenceResponse, 'proxy_set_header Cookie'), ['""'])
  assertNoAutheliaInclude(evidenceResponse, '/tos/desktop-api/api/run-observer/evidence-responses')
  assert.doesNotMatch(source, /location\s+\^~\s+\/tos\/desktop-api\/api\/run-observer\/(?:helpers|evidence-requests|evidence-responses)\//)
})

test('Source Agent public routes bypass only Java browser auth and keep a dedicated Bearer boundary', async () => {
  const source = await readDeploymentFile('nginx-identity.locations.conf')
  const routePairs = [
    [
      '/tos/desktop-api/api/run-observer/v1/source-agents/',
      'http://127.0.0.1:18000/api/run-observer/v1/source-agents/',
    ],
    [
      '/tos/desktop-api/api/run-observer/v1/source-investigations/',
      'http://127.0.0.1:18000/api/run-observer/v1/source-investigations/',
    ],
  ]

  for (const [publicPath, upstream] of routePairs) {
    const body = locationBody(source, '^~', publicPath)
    assert.deepEqual(directiveValues(body, 'auth_request'), ['off'])
    assert.deepEqual(directiveValues(body, 'auth_basic'), ['off'])
    assert.deepEqual(directiveValues(body, 'client_max_body_size'), ['256k'])
    assert.deepEqual(directiveValues(body, 'proxy_pass'), [upstream])
    assert.deepEqual(directiveValues(body, 'proxy_set_header Authorization'), ['$http_authorization'])
    assert.deepEqual(directiveValues(body, 'proxy_set_header Cookie'), ['""'])
    assert.deepEqual(directiveValues(body, 'proxy_read_timeout'), ['35s'])
    assert.deepEqual(directiveValues(body, 'proxy_send_timeout'), ['35s'])
    assertNoAutheliaInclude(body, publicPath)

    for (const header of [
      'X-TOS-User-Id',
      'X-TOS-Tenant-Id',
      'X-TOS-Username',
      'X-TOS-Roles',
      'X-TOS-Permissions',
      'X-TOS-Workspace-Codes',
      'X-TOS-Proxy-Secret',
      'X-TOS-Gateway-Secret',
      'Remote-User',
      'X-Forwarded-User',
    ]) {
      assert.deepEqual(
        directiveValues(body, `proxy_set_header ${header}`),
        ['""'],
        `${publicPath} must clear caller-supplied ${header}`,
      )
    }
  }

  const exchange = locationBody(
    source,
    '=',
    '/tos/desktop-api/api/run-observer/v1/source-agent-authorizations/exchange',
  )
  assert.deepEqual(directiveValues(exchange, 'auth_request'), ['off'])
  assert.deepEqual(directiveValues(exchange, 'auth_basic'), ['off'])
  assert.deepEqual(directiveValues(exchange, 'proxy_set_header Authorization'), ['""'])
  assert.deepEqual(directiveValues(exchange, 'proxy_set_header Cookie'), ['""'])
  assert.deepEqual(directiveValues(exchange, 'proxy_set_header X-TOS-Proxy-Secret'), ['""'])
  assert.deepEqual(directiveValues(exchange, 'proxy_pass'), [
    'http://127.0.0.1:18000/api/run-observer/v1/source-agent-authorizations/exchange',
  ])
  assert.doesNotMatch(
    activeConfiguration(source),
    /location\s+\^~\s+\/tos\/desktop-api\/api\/run-observer\/v1\/source-agent-authorizations\//,
  )

  assert.doesNotMatch(
    activeConfiguration(source),
    /location\s+\^~\s+\/tos\/desktop-api\/api\/admin\/run-observer\//,
  )
  assert.doesNotMatch(
    activeConfiguration(source),
    /location\s+\^~\s+\/tos\/desktop-api\/api\/run-observer\/(?!v1\/source-)/,
  )
})

test('automation helpers can anonymously read only the global manifest and exact package downloads', async () => {
  const source = await readDeploymentFile('nginx-identity.locations.conf')
  const manifestPath = '/tos/desktop-api/api/system/config/automation-modules'
  const manifest = locationBody(source, '=', manifestPath)

  assert.deepEqual(directiveValues(manifest, 'auth_request'), ['off'])
  assert.deepEqual(directiveValues(manifest, 'auth_basic'), ['off'])
  assert.deepEqual(directiveValues(manifest, 'proxy_pass'), [
    'http://127.0.0.1:18000/api/system/config/automation-modules',
  ])
  assert.deepEqual(directiveValues(manifest, 'proxy_set_header Authorization'), ['""'])
  assert.deepEqual(directiveValues(manifest, 'proxy_set_header Cookie'), ['""'])
  assert.match(manifest, /limit_except\s+GET\s*\{\s*deny\s+all;/)

  assert.match(
    source,
    /location\s+~\s+\^\/tos\/desktop-api\/api\/system\/config\/automation-modules\/\[\^\/\]\+\/download\$\s*\{/,
  )
  assert.match(source, /rewrite\s+\^\/tos\/desktop-api\(\/\.\*\)\$\s+\$1\s+break;/)
  assert.doesNotMatch(
    activeConfiguration(source),
    /location\s+\^~\s+\/tos\/desktop-api\/api\/system\/config\//,
  )
  assert.doesNotMatch(
    activeConfiguration(source),
    /location\s+\^~\s+\/tos\/desktop-api\/api\/system\/config\/automation-modules\//,
  )

  const installerRoutes = source.split('# BEGIN PUBLIC INSTALLER READ ROUTES')[1]
    ?.split('# END PUBLIC INSTALLER READ ROUTES')[0] ?? ''
  assert.match(
    installerRoutes,
    /location\s+~\s+"\^\/tos\/desktop-api\/api\/system\/config\/\(\?:installer-versions\|automation-helper\//,
  )
  assert.match(installerRoutes, /tos-desktop-full\/download\)\$"\s*\{/)
  assert.match(installerRoutes, /payload\(\?:\/\[A-Fa-f0-9\]\{64\}\)\?/)
  assert.deepEqual(directiveValues(installerRoutes, 'auth_request'), ['off'])
  assert.deepEqual(directiveValues(installerRoutes, 'auth_basic'), ['off'])
  assert.deepEqual(directiveValues(installerRoutes, 'proxy_pass'), ['http://127.0.0.1:18000'])
  assert.deepEqual(directiveValues(installerRoutes, 'proxy_set_header Authorization'), ['""'])
  assert.deepEqual(directiveValues(installerRoutes, 'proxy_set_header Cookie'), ['""'])
  assert.deepEqual(directiveValues(installerRoutes, 'proxy_set_header X-TOS-User-Id'), ['""'])
  assert.deepEqual(directiveValues(installerRoutes, 'proxy_set_header X-TOS-Workspace-Codes'), ['""'])
  assert.match(installerRoutes, /limit_except\s+GET\s*\{\s*deny\s+all;/)
  assert.doesNotMatch(installerRoutes, /location\s+\^~\s+\/tos\/desktop-api\/api\/system\/config\//)
})

test('cross-site process archives pre-authenticate scoped writers and limit exact POST routes', async () => {
  const source = await readDeploymentFile('nginx-identity.locations.conf')
  const rateLimitSource = await readDeploymentFile('nginx-identity-rate-limit.http.conf')
  const routePairs = [
    [
      '/tos/desktop-api/api/process-history/source-files',
      'http://127.0.0.1:18000/api/process-history/source-files',
    ],
    [
      '/tos/desktop-api/api/process-history/result-files',
      'http://127.0.0.1:18000/api/process-history/result-files',
    ],
    [
      '/tos/desktop-api/api/process-history/failures',
      'http://127.0.0.1:18000/api/process-history/failures',
    ],
  ]

  for (const [publicPath, upstream] of routePairs) {
    const body = locationBody(source, '=', publicPath)
    assert.deepEqual(directiveValues(body, 'auth_request'), [
      '/_tos_process_history_archive_auth',
    ])
    assert.deepEqual(directiveValues(body, 'auth_basic'), ['off'])
    assert.deepEqual(directiveValues(body, 'client_max_body_size'), ['128m'])
    assert.deepEqual(directiveValues(body, 'client_body_timeout'), ['30s'])
    assert.deepEqual(directiveValues(body, 'limit_req'), [
      'zone=tos_process_archive_edge_ip burst=10 nodelay',
    ])
    assert.deepEqual(directiveValues(body, 'limit_req_status'), ['429'])
    assert.deepEqual(directiveValues(body, 'limit_conn'), [
      'tos_process_archive_edge_conn 4',
    ])
    assert.deepEqual(directiveValues(body, 'proxy_pass'), [upstream])
    assert.deepEqual(directiveValues(body, 'proxy_set_header Authorization'), ['""'])
    assert.deepEqual(directiveValues(body, 'proxy_set_header Cookie'), ['""'])
    assert.deepEqual(
      directiveValues(body, 'proxy_set_header X-TOS-History-Writer-Id'),
      ['$http_x_tos_history_writer_id'],
    )
    assert.deepEqual(
      directiveValues(body, 'proxy_set_header X-TOS-History-Write-Token'),
      ['$http_x_tos_history_write_token'],
    )
    assert.match(body, /limit_except\s+POST\s*\{\s*deny\s+all;/)

    for (const header of [
      'X-TOS-User-Id',
      'X-TOS-Tenant-Id',
      'X-TOS-Username',
      'X-TOS-Roles',
      'X-TOS-Permissions',
      'X-TOS-Workspace-Codes',
      'X-TOS-Proxy-Secret',
      'X-TOS-Gateway-Secret',
      'Remote-User',
      'X-Forwarded-User',
    ]) {
      assert.deepEqual(directiveValues(body, `proxy_set_header ${header}`), ['""'])
    }
  }

  const archiveAuth = locationBody(source, '=', '/_tos_process_history_archive_auth')
  assert.deepEqual(directiveValues(archiveAuth, 'auth_request'), ['off'])
  assert.match(archiveAuth, /^\s*internal;/mi)
  assert.deepEqual(directiveValues(archiveAuth, 'proxy_method'), ['GET'])
  assert.deepEqual(directiveValues(archiveAuth, 'proxy_pass_request_body'), ['off'])
  assert.deepEqual(directiveValues(archiveAuth, 'proxy_set_header Content-Length'), ['""'])
  assert.deepEqual(directiveValues(archiveAuth, 'proxy_pass'), [
    'http://127.0.0.1:18000/api/process-history/archive-auth',
  ])
  assert.deepEqual(
    directiveValues(archiveAuth, 'proxy_set_header X-TOS-History-Writer-Id'),
    ['$http_x_tos_history_writer_id'],
  )
  assert.deepEqual(
    directiveValues(archiveAuth, 'proxy_set_header X-TOS-History-Write-Token'),
    ['$http_x_tos_history_write_token'],
  )
  assert.match(
    rateLimitSource,
    /^\s*limit_req_zone\s+\$binary_remote_addr\s+zone=tos_process_archive_edge_ip:10m\s+rate=5r\/s;/mi,
  )
  assert.match(
    rateLimitSource,
    /^\s*limit_conn_zone\s+\$binary_remote_addr\s+zone=tos_process_archive_edge_conn:10m;/mi,
  )

  assert.doesNotMatch(
    activeConfiguration(source),
    /location\s+\^~\s+\/tos\/desktop-api\/api\/process-history\//,
  )
})

test('Shipping executor checkpoint writes use only a scoped capability boundary', async () => {
  const source = await readDeploymentFile('nginx-identity.locations.conf')
  const body = locationBody(
    source,
    '^~',
    '/tos/desktop-api/api/automation-executor/',
  )

  assert.deepEqual(directiveValues(body, 'auth_request'), ['off'])
  assert.deepEqual(directiveValues(body, 'auth_basic'), ['off'])
  assert.deepEqual(directiveValues(body, 'proxy_pass'), [
    'http://127.0.0.1:18000/api/automation-executor/',
  ])
  assert.deepEqual(directiveValues(body, 'proxy_set_header Authorization'), ['""'])
  assert.deepEqual(directiveValues(body, 'proxy_set_header Cookie'), ['""'])
  assert.deepEqual(directiveValues(body, 'proxy_set_header X-TOS-Proxy-Secret'), ['""'])
  assert.deepEqual(
    directiveValues(body, 'proxy_set_header X-TOS-Automation-Checkpoint-Token'),
    ['$http_x_tos_automation_checkpoint_token'],
  )
  assert.match(body, /limit_except\s+POST\s*\{\s*deny\s+all;/)
})

test('public TOS include disables inherited Authelia without adding another authenticator', async () => {
  const source = await readDeploymentFile('nginx-public-tos-no-authelia.inc.conf')

  assert.deepEqual(directiveValues(source, 'auth_request'), ['off'])
  assert.deepEqual(directiveValues(source, 'auth_basic'), ['off'])
  assertNoAutheliaInclude(source, 'nginx-public-tos-no-authelia.inc.conf')
  assert.doesNotMatch(activeConfiguration(source), /^\s*proxy_pass\s+/mi)
  assert.match(source, /Cloudreve may use the explicit same-origin SSO bridge/)
})

test('Cloudreve example uses an independent HTTPS server without Authelia', async () => {
  const source = await readDeploymentFile('nginx-cloudreve-independent-server.example.conf')

  assert.match(source, /^\s*listen\s+443\s+ssl\s+http2;/mi)
  assert.match(source, /^\s*server_name\s+cloud\.tos\.example\.internal;/mi)
  assert.match(source, /location\s+\^~\s+\/tos\/cloudreve\//)
  assert.ok(directiveValues(source, 'auth_request').every((value) => value === 'off'))
  assert.ok(directiveValues(source, 'auth_basic').every((value) => value === 'off'))
  assertNoAutheliaInclude(source, 'nginx-cloudreve-independent-server.example.conf')
  assert.match(source, /^\s*proxy_set_header\s+X-Forwarded-For\s+\$remote_addr;/mi)
  assert.match(source, /^\s*proxy_set_header\s+Forwarded\s+"";/mi)
  assert.doesNotMatch(source, /TOS_SESSION|XSRF-TOKEN/)
})

test('integrated Cloudreve template routes every guarded path through the SSO bridge', async () => {
  const source = await readDeploymentFile('nginx-cloudreve-integrated.locations.conf')

  for (const route of ['/tos/cloudreve', '/tos/cloudreve-sso', '/tos/cloudreve/']) {
    assert.match(source, new RegExp(route.replaceAll('/', '\\/')))
  }
  assert.ok(directiveValues(source, 'auth_request').every((value) => value === 'off'))
  assert.ok(directiveValues(source, 'auth_basic').every((value) => value === 'off'))
  assertNoAutheliaInclude(source, 'nginx-cloudreve-integrated.locations.conf')
  assert.match(source, /proxy_pass http:\/\/127\.0\.0\.1:15212;/)
  assert.doesNotMatch(source, /proxy_pass http:\/\/127\.0\.0\.1:15212\//)
  assert.match(source, /^\s*proxy_set_header\s+X-Forwarded-For\s+\$remote_addr;/mi)
  assert.match(source, /^\s*proxy_set_header\s+Forwarded\s+"";/mi)
})

test('Compose keeps Java private, secure, and aligned with its readiness probe', async () => {
  const compose = await readDeploymentFile('docker-compose.identity.example.yml')
  const dockerfile = await readRepoFile('tms-identity-service', 'Dockerfile')
  const environmentExample = await readRepoFile('tms-identity-service', '.env.example')

  assert.match(compose, /TOS_IDENTITY_PORT:\s*"8080"/)
  assert.match(compose, /TOS_IDENTITY_BIND_ADDRESS:\s*"0\.0\.0\.0"/)
  assert.match(compose, /TOS_IDENTITY_SECURE_COOKIE:\s*"true"/)
  assert.match(compose, /TOS_IDENTITY_SESSION_COOKIE_NAME:\s*"__Host-TOS_SESSION"/)
  assert.match(compose, /"127\.0\.0\.1:18088:8080"/)
  assert.match(compose, /http:\/\/127\.0\.0\.1:8080\/actuator\/health\/readiness/)
  assert.match(dockerfile, /apk add --no-cache wget/)
  assert.match(environmentExample, /^TOS_IDENTITY_DB_URL=jdbc:mysql:\/\/127\.0\.0\.1:3307\/tos_identity\?/m)
  assert.match(environmentExample, /^TOS_IDENTITY_REDIS_URL=redis:\/\/127\.0\.0\.1:6380\/5$/m)
  assert.match(environmentExample, /^TOS_IDENTITY_SMTP_HOST=127\.0\.0\.1$/m)
  assert.match(environmentExample, /^TOS_IDENTITY_PORTAL_URL=http:\/\/127\.0\.0\.1:5174\/$/m)
  assert.match(environmentExample, /^TOS_IDENTITY_CLOUD_DRIVE_URL=http:\/\/localhost:15212\/tos\/cloudreve\/$/m)
  assert.match(environmentExample, /^TOS_IDENTITY_SESSION_COOKIE_NAME=TOS_SESSION_DEV$/m)
  assert.doesNotMatch(compose, /TOS_IDENTITY_(?:DB_PASSWORD|SMTP_PASSWORD|GATEWAY_SECRET)=/)
})

test('server update public URL template is non-sensitive, HTTPS-only, and Cloudreve-isolated', async () => {
  const source = await readDeploymentFile('public-deployment-urls.env.example')
  const values = Object.fromEntries(
    source
      .split(/\r?\n/)
      .filter((line) => line && !line.startsWith('#'))
      .map((line) => line.split('=', 2)),
  )

  assert.deepEqual(Object.keys(values).sort(), [
    'TOS_CLOUDREVE_PUBLIC_BASE_URL',
    'TOS_IDENTITY_PUBLIC_BASE_URL',
    'TOS_PORTAL_PUBLIC_URL',
  ])
  for (const value of Object.values(values)) {
    assert.match(value, /^https:\/\//)
    assert.doesNotMatch(value, /@|\?|#/)
  }
  assert.equal(new URL(values.TOS_PORTAL_PUBLIC_URL).hostname, 'tos.example.internal')
  assert.equal(new URL(values.TOS_IDENTITY_PUBLIC_BASE_URL).hostname, 'tos.example.internal')
  assert.equal(new URL(values.TOS_CLOUDREVE_PUBLIC_BASE_URL).hostname, 'cloud.tos.example.internal')
})

test('FastAPI include has exactly one Java auth_request and overwrites trusted identity headers', async () => {
  const source = await readDeploymentFile('nginx-fastapi-auth.inc.conf')

  assert.deepEqual(directiveValues(source, 'auth_request'), ['/_tos_identity_authz'])
  assertNoAutheliaInclude(source, 'nginx-fastapi-auth.inc.conf')
  for (const header of [
    'X-TOS-User-Id',
    'X-TOS-Tenant-Id',
    'X-TOS-Username',
    'X-TOS-Roles',
    'X-TOS-Permissions',
    'X-TOS-Workspace-Codes',
  ]) {
    assert.match(source, new RegExp(`^\\s*proxy_set_header\\s+${header}\\s+\\$tos_identity_`, 'mi'))
  }
  assert.match(source, /^\s*proxy_set_header\s+Remote-User\s+\$tos_identity_username;/mi)
  assert.match(source, /^\s*proxy_set_header\s+X-Forwarded-User\s+\$tos_identity_username;/mi)
})

test('deployment README keeps the Java and integrated Cloudreve SSO boundary explicit', async () => {
  const source = await readDeploymentFile('README.md')

  for (const route of ['/tos/', '/tos/identity-api/', '/tos/desktop-api/', '/tos/cloudreve/']) {
    assert.match(source, new RegExp(route.replaceAll('/', '\\/')))
  }
  assert.match(source, /启用同源 SSO 模式/)
  assert.match(source, /nginx-cloudreve-integrated\.locations\.conf/)
  assert.match(source, /bridge 向原始 Cloudreve/)
  assert.match(source, /nginx-cloudreve-independent-server\.example\.conf/)
  assert.match(source, /Authelia 只允许保留给 TOS 之外的运维入口/)
  assert.match(source, /必须显式\s+`auth_request off`/)
  assert.match(source, /必须且只能使用 Java 身份服务的\s+`auth_request`/)
  for (const variable of [
    'TOS_IDENTITY_BOOTSTRAP_USERNAME',
    'TOS_IDENTITY_BOOTSTRAP_EMAIL',
    'TOS_IDENTITY_BOOTSTRAP_PASSWORD',
    'TOS_IDENTITY_BOOTSTRAP_DISPLAY_NAME',
  ]) {
    assert.match(source, new RegExp(variable))
  }
  assert.match(source, /首次登录必须改密/)
  assert.match(source, /移除全部\s+`TOS_IDENTITY_BOOTSTRAP_\*`/)
  assert.match(source, /`--force-recreate`/)
  assert.match(source, /Compose 缺少 `tos-identity`、配置无法解析或环境 URL 不合格时立即退出/)
  assert.match(source, /TOS_PORTAL_PUBLIC_URL/)
  assert.match(source, /TOS_IDENTITY_PUBLIC_BASE_URL/)
  assert.match(source, /TOS_CLOUDREVE_PUBLIC_BASE_URL/)
  assert.match(source, /\/api\/v1\/auth\/capabilities/)
  assert.match(source, /\/api\/v4\/site\/ping/)
  assert.match(source, /\/tos\/desktop-api\/api\/run-observer\/v1\/source-agents\/\*\*/)
  assert.match(source, /\/tos\/desktop-api\/api\/run-observer\/v1\/source-investigations\/\*\*/)
  assert.match(source, /RUN_OBSERVER_SOURCE_AGENT_TOKEN/)
  assert.match(source, /client_max_body_size 256k/)
  assert.match(source, /25 秒/)
  assert.match(source, /不得给 `\/api\/admin\/run-observer\/`/)
  assert.match(source, /任何非 200、TLS\/DNS 错误，或响应头\/正文中出现 Authelia/)
})

test('Beijing temporary HTTP configurator is explicit, recoverable, and verifies login POST routing', async () => {
  const source = await readRepoFile('scripts', 'server', 'configure-beijing-integrated-http-edge.sh')

  assert.match(source, /TOS_ACCEPT_INSECURE_HTTP_LOGIN_RISK/)
  assert.match(source, /\[ "\$RISK_ACK" = "YES" \]/)
  assert.match(
    source,
    /expected = \("http:\/\/218\.240\.184\.58", "http:\/\/172\.16\.8\.13"\)/,
  )
  assert.match(source, /TOS_INTERNAL_ORIGIN:-http:\/\/172\.16\.8\.13/)
  assert.match(source, /BACKUP_ROOT="\$ROOT\/backups"/)
  assert.match(source, /deployment backup root must be pre-created as a real directory/)
  assert.match(source, /stat -c '%u:%g:%a' "\$BACKUP_ROOT"/)
  assert(
    source.indexOf('deployment backup root must be pre-created as a real directory')
      < source.indexOf('install -d -o root -g root -m 700 "$BACKUP"'),
  )
  assert.match(source, /TOS_IDENTITY_CORS_ALLOWED_ORIGINS.*origin.*internal_origin/)
  assert.match(source, /EXPECTED_USERS="\$\{TOS_EXPECTED_IDENTITY_USER_COUNT:-\}"/)
  assert.match(source, /SELECT COUNT\(\*\) FROM iam_user/)
  assert.doesNotMatch(source, /TOS_EXPECTED_IDENTITY_USER_COUNT:-6/)
  assert.match(source, /sqlite3\.connect\(f"file:\{source\}\?mode=ro"/)
  assert.match(source, /PRAGMA integrity_check/)
  assert.match(source, /rollback\(\)/)
  assert.match(source, /Dockerfile\.prebuilt/)
  assert.match(source, /"TOS_FASTAPI_IDENTITY_MODE": "server"/)
  assert.match(source, /TOS_IDENTITY_ALLOW_INSECURE_TRUSTED_HTTP/)
  assert.match(source, /initialize_default_user_quota/)
  assert.match(source, /api\/v1\/auth\/login/)
  assert.match(source, /CSRF_TOKEN_INVALID/)
  assert.match(source, /405 Not Allowed/)
  assert.match(source, /BACKEND_UNAUTH/)
  assert.match(source, /BACKEND_MANIFEST_WRITE/)
  assert.match(source, /\[ "\$backend_unauth" = 200 \]/)
  assert.match(source, /\[ "\$backend_manifest_write" = 403 \]/)
  assert.match(source, /marker_start = block\.find\(begin_marker\)/)
  assert.match(source, /marker_end = block\.find\(end_marker, marker_start\)/)
  assert.match(source, /text = text\[:start \+ line_start\] \+ insertion \+ text\[start \+ line_end:\]/)
  assert.doesNotMatch(source, /if "# BEGIN TOS JAVA AUTH" in block:\s*\n\s*return/)
})

test('Beijing temporary HTTP configurator preserves unrelated FastAPI private environment entries', async () => {
  const source = await readRepoFile('scripts', 'server', 'configure-beijing-integrated-http-edge.sh')

  assert.match(source, /def update_env_preserving_unknown\(path, updates\):/)
  assert.match(source, /result\.append\(raw\)/)
  assert.match(source, /raise SystemExit\(f"Duplicate environment key: \{key\}"\)/)
  assert.match(
    source,
    /update_env_preserving_unknown\(fastapi_path, \{[\s\S]*?"TOS_FASTAPI_IDENTITY_MODE": "server"[\s\S]*?"TOS_FASTAPI_PROXY_SECRET": proxy_secret/,
  )
  assert.doesNotMatch(source, /atomic_write\(fastapi_path, "\\n"\.join\(\[/)
})

test('Beijing identity keeps its database network and the existing shared MinIO network', async () => {
  const source = await readDeploymentFile('docker-compose.identity-minio-shared.yml')
  const configurator = await readRepoFile('scripts', 'server', 'configure-beijing-integrated-http-edge.sh')

  assert.match(source, /tos-identity:[\s\S]*?networks:[\s\S]*?- tos-network[\s\S]*?- minio-shared/)
  assert.match(source, /tos-network:[\s\S]*?external:\s*true[\s\S]*?name:\s*tos_default/)
  assert.match(
    source,
    /minio-shared:[\s\S]*?external:\s*true[\s\S]*?TOS_IDENTITY_MINIO_DOCKER_NETWORK:-automation-stack_default/,
  )
  assert.match(configurator, /docker-compose\.identity-minio-shared\.yml/)
  assert.match(configurator, /docker network inspect automation-stack_default/)
  assert.match(configurator, /TOS_IDENTITY_MINIO_ENDPOINT\/minio\/health\/live/)
})

test('Ticket owner deployment trusts only Java-overwritten proxy identity', async () => {
  const source = await readRepoFile('deploy', 'n8n-ticket-owner', 'README.md')

  assert.doesNotMatch(source, /Authelia/)
  assert.match(source, /Java `\/api\/v1\/authz` 返回的用户名覆盖写入 `Remote-User`/)
  assert.match(source, /proxy_set_header Remote-User \$tos_identity_username;/)
  assert.match(source, /proxy_set_header X-Forwarded-User \$tos_identity_username;/)
  assert.match(source, /TOS_TICKET_SCHEDULER_TRUST_PROXY_IDENTITY=1/)
  assert.match(source, /不得允许客户端绕过 Nginx 直接提交这些身份头/)
})
