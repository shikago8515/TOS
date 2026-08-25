import assert from 'node:assert/strict'
import test from 'node:test'

import { planChangedChecks } from './run-changed-checks.mjs'

function commandIds(files, options) {
  return planChangedChecks(files, options).commands.map((command) => command.id)
}

test('docs-only changes only require whitespace checks', () => {
  assert.deepEqual(commandIds([
    'README.md',
    'AGENTS.md',
    'docs/engineering-entrypoints.md',
  ]), [
    'git:diff-check:committed',
    'git:diff-check:staged',
    'git:diff-check:working-tree',
  ])
})

test('docs-only committed whitespace checks honor custom base refs', () => {
  const plan = planChangedChecks([
    'docs/engineering-entrypoints.md',
  ], { base: 'main~1' })

  assert.deepEqual(plan.commands[0], {
    id: 'git:diff-check:committed',
    label: 'git:diff-check:committed',
    cwd: '.',
    runner: 'git',
    args: ['diff', '--check', 'main~1...HEAD'],
  })
})

test('frontend source changes use frontend quick checks without full project gate', () => {
  assert.deepEqual(commandIds([
    'tms-frontend/src/app/router.ts',
    'tms-frontend/src/pages/jane/JanePage.vue',
  ]), [
    'frontend:lint',
    'frontend:typecheck',
    'frontend:test',
  ])
})

test('backend module changes map to the matching unittest module', () => {
  assert.deepEqual(commandIds([
    'tms-backend/modules/jane_module.py',
  ]), [
    'backend:test:tests.test_jane_module',
  ])
})

test('backend api changes map to the matching business module unittest', () => {
  assert.deepEqual(commandIds([
    'tms-backend/api/jessca_api.py',
  ]), [
    'backend:test:tests.test_jessca_module',
  ])
})

test('backend test file changes run that test module directly', () => {
  assert.deepEqual(commandIds([
    'tms-backend/tests/test_eric_module.py',
  ]), [
    'backend:test:tests.test_eric_module',
  ])
})

test('unmapped backend changes use the backend full check', () => {
  assert.deepEqual(commandIds([
    'tms-backend/utils/excel_result_history.py',
  ]), [
    'backend:full',
  ])
})

test('Java identity service changes use the dedicated identity gate', () => {
  assert.deepEqual(commandIds([
    'tms-identity-service/src/main/java/com/luenthai/tos/identity/auth/service/AuthService.java',
  ]), [
    'identity:test',
  ])
})

test('identity Nginx deployment changes use the focused boundary gate', () => {
  assert.deepEqual(commandIds([
    'deploy/tos-identity/nginx-fastapi-auth.inc.conf',
  ]), [
    'engineering:identity-deployment-config-test',
  ])
})

test('Ticket identity documentation changes run whitespace and identity boundary gates', () => {
  assert.deepEqual(commandIds([
    'deploy/n8n-ticket-owner/README.md',
  ]), [
    'git:diff-check:committed',
    'git:diff-check:staged',
    'git:diff-check:working-tree',
    'engineering:identity-deployment-config-test',
  ])
})

test('mixed frontend and backend changes escalate to the project quick gate', () => {
  assert.deepEqual(commandIds([
    'tms-frontend/src/shared/api/backendClient.ts',
    'tms-backend/api/jane_api.py',
  ]), [
    'root:check:quick',
  ])
})

test('mapped frontend and backend changes run targeted checks without full project gate', () => {
  assert.deepEqual(commandIds([
    'tms-frontend/src/pages/jane/JanePage.vue',
    'tms-backend/modules/jane_module.py',
  ]), [
    'frontend:lint',
    'frontend:typecheck',
    'frontend:test',
    'backend:test:tests.test_jane_module',
  ])
})

test('package and dependency changes still escalate to the project quick gate', () => {
  assert.deepEqual(commandIds([
    'package.json',
  ]), [
    'root:check:quick',
  ])
})

test('Gitea workflow changes use the workflow config test without full project gate', () => {
  assert.deepEqual(commandIds([
    '.gitea/workflows/tos-check.yml',
  ]), [
    'engineering:gitea-workflow-config-test',
  ])
})

test('devcontainer changes use the focused devcontainer config test', () => {
  assert.deepEqual(commandIds([
    '.devcontainer/devcontainer.json',
    '.devcontainer/docker-compose.yml',
  ]), [
    'engineering:devcontainer-config-test',
  ])
})

test('validation planner changes use the planner test without full project gate', () => {
  assert.deepEqual(commandIds([
    'scripts/engineering/run-changed-checks.mjs',
  ]), [
    'engineering:run-changed-checks-test',
  ])
})

test('server package script changes use server package checks without full project gate', () => {
  assert.deepEqual(commandIds([
    'scripts/engineering/package-server-update.mjs',
  ]), [
    'server:package-test',
    'server:package:dry-run',
  ])
})

test('Electron script test changes use the Electron check without full project gate', () => {
  assert.deepEqual(commandIds([
    'tms-electron-app/scripts/run-pack-default.test.js',
  ]), [
    'root:check:electron',
  ])
})

test('Run Observer changes use the focused observability gate', () => {
  assert.deepEqual(commandIds([
    'run-observer/app/service.py',
    'run-observer/sdk/node/src/client.mjs',
  ]), [
    'root:check:observability',
  ])
})

test('local service changes use the focused local scripts gate', () => {
  assert.deepEqual(commandIds([
    'scripts/local/start-local-services.ps1',
  ]), [
    'root:check:local-scripts',
  ])
})

test('Source Diagnostics changes use the focused plugin gate', () => {
  assert.deepEqual(commandIds([
    'integrations/luenthai-source-diagnostics/plugins/source_diagnostics/store.py',
  ]), [
    'root:check:source-diagnostics',
  ])
})

test('commands and input files are deduplicated', () => {
  assert.deepEqual(commandIds([
    'tms-frontend/src/app/router.ts',
    'tms-frontend/src/app/router.ts',
    'tms-frontend/src/domain/moduleCatalog.ts',
  ]), [
    'frontend:lint',
    'frontend:typecheck',
    'frontend:test',
  ])
})
