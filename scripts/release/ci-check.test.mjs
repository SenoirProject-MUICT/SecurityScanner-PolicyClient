import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { ciResultPassed, findPassingPushRun } from './ci-check.mjs'

const cli = fileURLToPath(new URL('./ci-check.mjs', import.meta.url))
const SHA = 'a'.repeat(40)
const run = (changes = {}) => ({
  id: 42,
  name: 'Policy Platform',
  path: '.github/workflows/ci.yml',
  head_sha: SHA,
  head_branch: 'main',
  event: 'push',
  status: 'completed',
  conclusion: 'success',
  ...changes,
})

test('only a successful push run of ci.yml on main for the exact commit counts', () => {
  const pages = [{ workflow_runs: [run()] }]
  assert.equal(findPassingPushRun(pages, { commit: SHA })?.id, 42)
  assert.equal(findPassingPushRun({ workflow_runs: [run()] }, { commit: SHA })?.id, 42)

  // A manual client-only run on the same SHA has the same check name but must not count.
  assert.equal(findPassingPushRun([{ workflow_runs: [run({ event: 'workflow_dispatch' })] }], { commit: SHA }), null)
  assert.equal(findPassingPushRun([{ workflow_runs: [run({ name: 'Other', path: '.github/workflows/other.yml' })] }], { commit: SHA }), null)
  assert.equal(findPassingPushRun([{ workflow_runs: [run({ head_branch: 'feature' })] }], { commit: SHA }), null)
  assert.equal(findPassingPushRun([{ workflow_runs: [run({ head_sha: 'b'.repeat(40) })] }], { commit: SHA }), null)
  assert.equal(findPassingPushRun([{ workflow_runs: [run({ conclusion: 'failure' })] }], { commit: SHA }), null)
  assert.equal(findPassingPushRun([{ workflow_runs: [run({ status: 'in_progress', conclusion: null })] }], { commit: SHA }), null)
  assert.equal(findPassingPushRun([], { commit: SHA }), null)
})

test('the CI result job of that run must have succeeded', () => {
  const jobs = (changes = {}) => ({ jobs: [{ id: 7, run_id: 42, name: 'CI result', status: 'completed', conclusion: 'success', ...changes }] })
  assert.equal(ciResultPassed(jobs(), { runId: 42 }), true)
  assert.equal(ciResultPassed([jobs()], { runId: 42 }), true)
  assert.equal(ciResultPassed(jobs({ conclusion: 'failure' }), { runId: 42 }), false)
  assert.equal(ciResultPassed(jobs({ status: 'in_progress', conclusion: null }), { runId: 42 }), false)
  assert.equal(ciResultPassed(jobs({ run_id: 43 }), { runId: 42 }), false)
  assert.equal(ciResultPassed(jobs({ name: 'Client / Lint and build' }), { runId: 42 }), false)
  assert.equal(ciResultPassed({ jobs: [] }, { runId: 42 }), false)
})

test('the command fails clearly when no push run passed and passes with the CI result job', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'zentra-ci-check-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const runs = path.join(dir, 'runs.json')
  const jobs = path.join(dir, 'jobs.json')
  writeFileSync(runs, JSON.stringify([{ workflow_runs: [run()] }]))
  writeFileSync(jobs, JSON.stringify([{ jobs: [{ id: 7, run_id: 42, name: 'CI result', status: 'completed', conclusion: 'success' }] }]))

  const positive = spawnSync(process.execPath, [cli, '--commit', SHA, '--runs', runs, '--jobs', jobs], { encoding: 'utf8' })
  assert.equal(positive.status, 0, positive.stderr)
  assert.match(positive.stdout, /CI passed/)

  const id = spawnSync(process.execPath, [cli, '--commit', SHA, '--runs', runs, '--find-run-id'], { encoding: 'utf8' })
  assert.equal(id.status, 0, id.stderr)
  assert.equal(id.stdout.trim(), '42')

  const none = path.join(dir, 'none.json')
  writeFileSync(none, JSON.stringify([{ workflow_runs: [run({ event: 'workflow_dispatch' })] }]))
  const negative = spawnSync(process.execPath, [cli, '--commit', SHA, '--runs', none], { encoding: 'utf8' })
  assert.equal(negative.status, 1)
  assert.match(negative.stderr, /push run on main/i)
  const noId = spawnSync(process.execPath, [cli, '--commit', SHA, '--runs', none, '--find-run-id'], { encoding: 'utf8' })
  assert.equal(noId.status, 1)
  assert.equal(noId.stdout, '')
})
