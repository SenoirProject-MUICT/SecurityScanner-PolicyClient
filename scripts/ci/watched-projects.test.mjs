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
  for (const file of Object.values(rules.watch ?? {})) {
    assert.ok(existsSync(path.join(root, file)), `watch: ${file} does not exist`)
  }
})

test('the backend test that reads tone.ts is covered by the watch list', () => {
  assert.equal(rules.watch?.backend, 'apps/client/src/libs/labels/tone.ts')
})
