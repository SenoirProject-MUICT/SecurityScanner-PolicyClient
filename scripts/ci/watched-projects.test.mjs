import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { watchedProjects } from './watched-projects.mjs'
import { loadRules } from './rules.mjs'

const rules = loadRules()
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..')

test('a change to a client file that backend tests read makes the backend project affected', () => {
  assert.deepEqual(watchedProjects(rules, ['apps/client/src/libs/labels/tone.ts']), ['backend'])
})

test('other client files do not make the backend affected', () => {
  assert.deepEqual(watchedProjects(rules, ['apps/client/src/App.tsx', 'apps/client/src/libs/labels/types.ts']), [])
})

test('the watched files exist in the repository', () => {
  for (const file of Object.values(rules.watch ?? {}).flatMap((paths) => paths.split(','))) {
    assert.ok(existsSync(path.join(root, file)), `watch: ${file} does not exist`)
  }
})

test('the backend test that reads tone.ts is covered by the watch list', () => {
  assert.equal(rules.watch?.backend, 'apps/client/src/libs/labels/tone.ts')
})

test('a change to scripts makes the client affected, so its unit and script tests run', () => {
  assert.deepEqual(watchedProjects(rules, ['scripts/version-diff.test.mjs']), ['client'])
  assert.deepEqual(watchedProjects(rules, ['scripts/start.mjs']), ['client'])
  assert.deepEqual(watchedProjects(rules, ['scripts-old/start.mjs']), [])
})

test('a change to the backend notification catalogue makes the client affected', () => {
  // apps/client/src/libs/notifications/demo.test.mjs reads notification_catalogue.py.
  assert.deepEqual(watchedProjects(rules, ['apps/backend/src/policydesk_api/services/notification_catalogue.py']), ['client'])
  assert.deepEqual(watchedProjects(rules, ['apps/backend/src/policydesk_api/services/other.py']), [])
})

test('packaging watches both stacks and the comparison, without catching unrelated changes', () => {
  for (const file of [
    'deploy/compose.yml', 'deploy/database/roles.sql', '.github/workflows/ci-packaging.yml',
    'apps/backend/supabase/migrations/new.sql', 'apps/backend/supabase/config.toml',
    'apps/backend/package.json', 'scripts/ci/fresh-supabase.sh',
    'scripts/ci/playwright-deps.mjs', '.github/actions/setup-node/action.yml',
    'tests/e2e/company-install/database.rights.spec.ts',
  ]) {
    // The client watch covers all of scripts/, so the two scripts/ci files also affect client.
    const expected = file.startsWith('scripts/') ? ['client', 'packaging'] : ['packaging']
    assert.deepEqual(watchedProjects(rules, [file]), expected, file)
  }
  assert.deepEqual(watchedProjects(rules, ['apps/backend/src/main.py', 'deploy-old/compose.yml', 'pnpm-lock.yaml']), [])
})
