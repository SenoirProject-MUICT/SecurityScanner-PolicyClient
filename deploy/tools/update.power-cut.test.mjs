import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { folder, me, release, releaseFolder } from './fixtures.mjs'
import { ensureSecrets, writeSettings } from './config.mjs'
import { readState, writeState } from './state.mjs'
import { verifyRelease } from './verify.mjs'
import { writeBackupFixture } from './update.test-helpers.mjs'
import { readUpdateJournal, writeUpdateJournal } from './rollback.mjs'
import { RECOVERY_UNIT, repairUpdate } from './update.mjs'

const systemdSourceDir = path.resolve(import.meta.dirname, '../systemd')

function setupPowerCutServer(t, { fromVersion = '1.4.0', toVersion = '1.5.0' } = {}) {
  const root = folder(t)
  const etcDir = path.join(root, 'etc')
  const updateDir = path.join(root, 'update')
  const backupsDir = path.join(root, 'backups')
  const releasesRoot = path.join(root, 'releases')
  const binDir = path.join(root, 'bin')
  for (const dir of [etcDir, updateDir, backupsDir, releasesRoot, binDir]) {
    fs.mkdirSync(dir, { recursive: true })
  }
  writeSettings(etcDir, { address: 'zentra.company.com', connection: 'auto' })
  ensureSecrets(etcDir)
  writeState(etcDir, { installed: fromVersion, installing: toVersion })

  const commandPath = path.join(binDir, 'zentra')
  fs.writeFileSync(
    commandPath,
    `#!/bin/sh\n# Zentra server command\nversion='${fromVersion}'\ntools='ghcr.io/example/zentra-tools@sha256:${'1'.repeat(64)}'\n`,
    { mode: 0o755 },
  )

  const fromRel = release({ version: fromVersion, tag: 'v' + fromVersion })
  const fromDir = path.join(releasesRoot, fromVersion)
  fs.cpSync(releaseFolder(t, fromRel), fromDir, { recursive: true })

  const toRel = release({ version: toVersion, tag: 'v' + toVersion })
  const toDir = path.join(releasesRoot, toVersion)
  fs.cpSync(releaseFolder(t, toRel), toDir, { recursive: true })

  const backupId = 'pre-update-20261229T120000Z-789abc'
  writeBackupFixture({
    backupsDir,
    id: backupId,
    version: fromVersion,
    postgres: fromRel.postgres,
    kind: 'pre-update',
    paused: true,
    etcDir,
  })

  return {
    etcDir,
    updateDir,
    backupsDir,
    releasesRoot,
    commandPath,
    fromRel,
    toRel,
    backupId,
  }
}

test('systemd recovery unit runs zentra update repair --on-boot after Docker starts', () => {
  const unit = fs.readFileSync(path.join(systemdSourceDir, RECOVERY_UNIT), 'utf8')
  assert.match(unit, /After=docker\.service/)
  assert.match(unit, /Requires=docker\.service/)
  assert.match(unit, /Type=oneshot/)
  assert.match(unit, /ExecStart=\/usr\/local\/bin\/zentra update repair --on-boot/)
  assert.match(unit, /WantedBy=multi-user\.target/)
})

test('update.power-cut is a no-op when no interrupted update exists', async t => {
  const env = setupPowerCutServer(t)
  writeState(env.etcDir, { installed: '1.4.0', installing: null })

  const result = await repairUpdate({
    etcDir: env.etcDir,
    updateDir: env.updateDir,
    backupsDir: env.backupsDir,
    releasesRoot: env.releasesRoot,
    owner: me,
    onBoot: true,
    composeFor: () => () => assert.fail('must not touch Docker on clean boot'),
    run: () => assert.fail('must not invoke Docker on clean boot'),
  })

  assert.equal(result.ok, true)
  assert.equal(result.recovered, false)
  assert.equal(fs.existsSync(path.join(env.updateDir, 'status.json')), false)
})

test('update.power-cut writes paused:true BEFORE starting API and rolls back an interrupted migration', async t => {
  const env = setupPowerCutServer(t)
  writeUpdateJournal(env.etcDir, {
    format: 1,
    phase: 'migrate',
    fromVersion: '1.4.0',
    toVersion: '1.5.0',
    backupId: env.backupId,
    openRegistrationBefore: 'false',
    token: 't'.repeat(43),
    startedAt: '2026-12-29T12:00:00.000Z',
  })

  const statusFile = path.join(env.updateDir, 'status.json')
  const observedBeforeUp = []

  const result = await repairUpdate({
    etcDir: env.etcDir,
    updateDir: env.updateDir,
    backupsDir: env.backupsDir,
    releasesRoot: env.releasesRoot,
    commandPath: env.commandPath,
    owner: me,
    onBoot: true,
    verifyFn: ({ dir, tag }) => verifyRelease({ dir, tag, run: () => ({ status: 0 }) }),
    composeFor: ({ release: rel }) => (action) => {
      const current = fs.existsSync(statusFile) ? JSON.parse(fs.readFileSync(statusFile, 'utf8')) : null
      observedBeforeUp.push({ action, paused: current?.paused ?? null, mode: fs.existsSync(statusFile) ? (fs.statSync(statusFile).mode & 0o777) : null })
      if (action === 'readVersion') return `${rel.version}\n`
      return ''
    },
    run: () => ({ status: 0, stdout: '', stderr: '' }),
  })

  assert.equal(result.ok, true)
  assert.equal(result.recovered, true)
  assert.equal(result.action, 'rolled-back')
  assert.deepEqual(readState(env.etcDir), { format: 1, installed: '1.4.0', installing: null })

  // status.json MUST have been written with paused:true and mode 0640 BEFORE compose('up') started the API!
  const upCall = observedBeforeUp.find(item => item.action === 'up')
  assert.ok(upCall, 'expected compose up for previous release')
  assert.equal(upCall.paused, true)
  assert.equal(upCall.mode, 0o640)

  const finalStatus = JSON.parse(fs.readFileSync(statusFile, 'utf8'))
  assert.equal(finalStatus.paused, false)
  assert.equal(finalStatus.rolledBack, true)
  assert.equal(readUpdateJournal(env.etcDir).phase, 'idle')
  assert.equal(readUpdateJournal(env.etcDir).failedVolumes.length, 3)
  assert.ok(observedBeforeUp.some(item => item.action === 'syncRepositories'))
})

test('update.power-cut resumes previous release cleanly if interrupted during backup before migration', async t => {
  const env = setupPowerCutServer(t)
  writeUpdateJournal(env.etcDir, {
    format: 1,
    phase: 'backup',
    fromVersion: '1.4.0',
    toVersion: '1.5.0',
    backupId: env.backupId,
    token: 't'.repeat(43),
    startedAt: '2026-12-29T12:00:00.000Z',
  })
  const statusFile = path.join(env.updateDir, 'status.json')
  const actions = []

  const result = await repairUpdate({
    etcDir: env.etcDir,
    updateDir: env.updateDir,
    backupsDir: env.backupsDir,
    releasesRoot: env.releasesRoot,
    owner: me,
    verifyFn: ({ dir, tag }) => verifyRelease({ dir, tag, run: () => ({ status: 0 }) }),
    composeFor: ({ release: rel }) => (action) => {
      const current = fs.existsSync(statusFile) ? JSON.parse(fs.readFileSync(statusFile, 'utf8')) : null
      actions.push({ version: rel.version, action, paused: current?.paused ?? null })
      if (action === 'readVersion') return `${rel.version}\n`
      return ''
    },
    run: () => assert.fail('must not roll back volumes when interrupted before migrate'),
  })

  assert.equal(result.ok, true)
  assert.equal(result.recovered, true)
  assert.equal(result.action, 'resumed')
  assert.deepEqual(readState(env.etcDir), { format: 1, installed: '1.4.0', installing: null })
  assert.equal(actions.find(a => a.action === 'up').paused, true)
  assert.ok(actions.some(a => a.action === 'syncRepositories'))
  assert.equal(JSON.parse(fs.readFileSync(statusFile, 'utf8')).paused, false)
  assert.equal(readUpdateJournal(env.etcDir), null)
})

test('update.power-cut finishes forward if interrupted during opening after step 7 passed', async t => {
  const env = setupPowerCutServer(t)
  writeState(env.etcDir, { installed: '1.5.0', installing: null })
  writeUpdateJournal(env.etcDir, {
    format: 1,
    phase: 'opening',
    fromVersion: '1.4.0',
    toVersion: '1.5.0',
    backupId: env.backupId,
    failedVolumes: ['zentra_db_failed_old'],
    token: 't'.repeat(43),
    startedAt: '2026-12-29T12:00:00.000Z',
  })
  const dockerRemoved = []
  const actions = []

  const result = await repairUpdate({
    etcDir: env.etcDir,
    updateDir: env.updateDir,
    backupsDir: env.backupsDir,
    releasesRoot: env.releasesRoot,
    commandPath: env.commandPath,
    owner: me,
    verifyFn: ({ dir, tag }) => verifyRelease({ dir, tag, run: () => ({ status: 0 }) }),
    composeFor: ({ release: rel }) => (action) => {
      actions.push(`${rel.version}:${action}`)
      if (action === 'readVersion') return `${rel.version}\n`
      return ''
    },
    run: (_file, args) => {
      dockerRemoved.push(args.join(' '))
      return { status: 0, stdout: '', stderr: '' }
    },
  })

  assert.equal(result.ok, true)
  assert.equal(result.recovered, true)
  assert.equal(result.action, 'finished')
  assert.deepEqual(readState(env.etcDir), { format: 1, installed: '1.5.0', installing: null })
  assert.ok(actions.includes('1.5.0:up'))
  assert.ok(actions.includes('1.5.0:syncRepositories'))
  assert.deepEqual(dockerRemoved, ['volume rm zentra_db_failed_old'])
  assert.equal(readUpdateJournal(env.etcDir), null)
  assert.match(fs.readFileSync(env.commandPath, 'utf8'), /version='1\.5\.0'/)
})
