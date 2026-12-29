import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { folder, me, release, releaseFolder } from './fixtures.mjs'
import { ensureSecrets, writeSettings } from './config.mjs'
import { readState, writeState } from './state.mjs'
import { verifyRelease } from './verify.mjs'
import { writeBackupFixture } from './update.test-helpers.mjs'
import { readUpdateJournal, writeUpdateJournal } from './rollback.mjs'
import { PAUSE_GATE_UNIT, RECOVERY_UNIT, RECOVERY_UNITS, installRecoveryUnit, repairUpdate } from './update.mjs'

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

test('systemd recovery units guard before Docker starts and run repair after Docker starts', t => {
  assert.deepEqual([...RECOVERY_UNITS], [PAUSE_GATE_UNIT, RECOVERY_UNIT])
  const gateUnit = fs.readFileSync(path.join(systemdSourceDir, PAUSE_GATE_UNIT), 'utf8')
  assert.match(gateUnit, /Before=docker\.service/)
  assert.match(gateUnit, /After=local-fs\.target/)
  assert.match(gateUnit, /Type=oneshot/)
  assert.match(gateUnit, /ExecStart=\/usr\/local\/bin\/zentra update gate/)
  assert.match(gateUnit, /WantedBy=multi-user\.target docker\.service/)

  const unit = fs.readFileSync(path.join(systemdSourceDir, RECOVERY_UNIT), 'utf8')
  assert.match(unit, /After=docker\.service zentra-update-pause\.service/)
  assert.match(unit, /Requires=docker\.service/)
  assert.match(unit, /Wants=zentra-update-pause\.service/)
  assert.match(unit, /Type=oneshot/)
  assert.match(unit, /ExecStart=\/usr\/local\/bin\/zentra update repair --on-boot/)
  assert.match(unit, /WantedBy=multi-user\.target/)

  const targetDir = folder(t)
  const installed = installRecoveryUnit({ sourceDir: systemdSourceDir, targetDir })
  assert.equal(installed.ok, true)
  for (const name of RECOVERY_UNITS) {
    assert.equal(fs.statSync(path.join(targetDir, name)).mode & 0o777, 0o644)
  }

  // Wrapper installs and enables both units BEFORE running the update (no || true swallowing errors),
  // and handles update gate before Docker is ever called.
  const wrapper = fs.readFileSync(path.resolve(import.meta.dirname, '../zentra'), 'utf8')
  const gatePos = wrapper.indexOf('if [ "${1:-}" = update ] && [ "${2:-}" = gate ]; then')
  const probePos = wrapper.indexOf('docker volume inspect zentra_storage')
  const updatePos = wrapper.indexOf('if [ "${1:-}" = update ] && [ "${2:-}" != --check ]')
  assert.ok(gatePos > 0 && probePos > gatePos && updatePos > probePos)
  const updateBlock = wrapper.slice(updatePos)
  assert.ok(updateBlock.indexOf('run_tools update install-units') < updateBlock.indexOf('run_tools "$@"'))
  assert.match(updateBlock, /systemctl enable zentra-update-pause\.service zentra-update-recover\.service\n/)
  assert.doesNotMatch(updateBlock, /systemctl enable[^\n]*\|\|/)
  assert.match(wrapper, /for unit in zentra-update-pause\.service zentra-update-recover\.service; do/)
})

test('update.power-cut real wrapper executes update gate without invoking docker', t => {
  const wrapper = fs.readFileSync(path.resolve(import.meta.dirname, '../zentra'), 'utf8')
  const root = folder(t)
  const fakeBin = path.join(root, 'bin')
  const marker = path.join(root, 'docker-was-called')
  const journalPath = path.join(root, 'update.json')
  const updateDir = path.join(root, 'update')
  fs.mkdirSync(fakeBin, { recursive: true })
  fs.writeFileSync(path.join(fakeBin, 'docker'), `#!/bin/sh\ntouch ${JSON.stringify(marker)}\nexit 99\n`, { mode: 0o755 })
  fs.writeFileSync(journalPath, JSON.stringify({ format: 1, phase: 'migrate' }))

  const patched = wrapper
    .replace('export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', `export PATH=${JSON.stringify(fakeBin)}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`)
    .replace('[ "$(id -u)" = 0 ]', 'true')
    .replace('journal=/etc/zentra/update.json', `journal=${JSON.stringify(journalPath)}`)
    .replace('update_dir=/var/lib/zentra/update', `update_dir=${JSON.stringify(updateDir)}`)
    .replaceAll('chown 10001:10001 ', 'true ')
  const wrapperPath = path.join(root, 'zentra')
  fs.writeFileSync(wrapperPath, patched, { mode: 0o755 })

  const res = spawnSync('sh', [wrapperPath, 'update', 'gate'], { encoding: 'utf8' })
  assert.equal(res.status, 0, res.stderr)
  assert.equal(fs.existsSync(marker), false, 'update gate must never call docker')
  const statusPath = path.join(updateDir, 'status.json')
  assert.equal(fs.existsSync(statusPath), true)
  assert.equal(JSON.parse(fs.readFileSync(statusPath, 'utf8')).paused, true)
  assert.equal(fs.statSync(statusPath).mode & 0o777, 0o640)
})

test('update.power-cut gate refreshes paused:true before Docker for active or corrupt journals', t => {
  const wrapper = fs.readFileSync(path.resolve(import.meta.dirname, '../zentra'), 'utf8')
  const match = wrapper.match(/if \[ "\$\{1:-\}" = update \] && \[ "\$\{2:-\}" = gate \]; then\n([\s\S]*?)\nfi(?:\n|$)/)
  assert.ok(match, 'missing update gate block in deploy/zentra')

  const runGate = (journalContent) => {
    const root = folder(t)
    const journalPath = path.join(root, 'update.json')
    const updateDir = path.join(root, 'update')
    if (journalContent !== null) fs.writeFileSync(journalPath, journalContent)
    const script = match[1]
      .replace('journal=/etc/zentra/update.json', `journal=${JSON.stringify(journalPath)}`)
      .replace('update_dir=/var/lib/zentra/update', `update_dir=${JSON.stringify(updateDir)}`)
      .replaceAll('chown 10001:10001 ', 'true ')
    const res = spawnSync('sh', ['-eu', '-c', script], { encoding: 'utf8' })
    assert.equal(res.status, 0, res.stderr)
    const statusPath = path.join(updateDir, 'status.json')
    return {
      exists: fs.existsSync(statusPath),
      status: fs.existsSync(statusPath) ? JSON.parse(fs.readFileSync(statusPath, 'utf8')) : null,
      mode: fs.existsSync(statusPath) ? (fs.statSync(statusPath).mode & 0o777) : null,
    }
  }

  assert.equal(runGate(null).exists, false)
  assert.equal(runGate(JSON.stringify({ format: 1, phase: 'idle', failedVolumes: ['zentra_db_failed_x'] })).exists, false)
  assert.equal(runGate(JSON.stringify({ format: 1, phase: 'download' })).exists, false)
  for (const content of [
    JSON.stringify({ format: 1, phase: 'pause' }),
    JSON.stringify({ format: 1, phase: 'backup' }),
    JSON.stringify({ format: 1, phase: 'migrate' }),
    JSON.stringify({ format: 1, phase: 'start' }),
    JSON.stringify({ format: 1, phase: 'verify' }),
    JSON.stringify({ format: 1, phase: 'opening' }),
    '{corrupt json',
  ]) {
    const out = runGate(content)
    assert.equal(out.exists, true, content)
    assert.equal(out.status.paused, true, content)
    assert.equal(out.mode, 0o640, content)
  }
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

test('update.power-cut updates wrapper alongside state before up in opening repair so status and logs work on failure', async t => {
  const env = setupPowerCutServer(t)
  writeState(env.etcDir, { installed: '1.5.0', installing: null })
  writeUpdateJournal(env.etcDir, {
    format: 1,
    phase: 'opening',
    fromVersion: '1.4.0',
    toVersion: '1.5.0',
    backupId: env.backupId,
    token: 't'.repeat(43),
    startedAt: '2026-12-29T12:00:00.000Z',
  })

  await assert.rejects(
    () => repairUpdate({
      etcDir: env.etcDir,
      updateDir: env.updateDir,
      backupsDir: env.backupsDir,
      releasesRoot: env.releasesRoot,
      commandPath: env.commandPath,
      owner: me,
      verifyFn: ({ dir, tag }) => verifyRelease({ dir, tag, run: () => ({ status: 0 }) }),
      composeFor: () => (action) => {
        if (action === 'up') {
          throw Object.assign(new Error('web port occupied'), { code: 'compose-failed' })
        }
        return ''
      },
      run: () => ({ status: 0, stdout: '', stderr: '' }),
    }),
    error => error.code === 'compose-failed',
  )

  const wrapper = fs.readFileSync(env.commandPath, 'utf8')
  assert.match(wrapper, /version='1\.5\.0'/)
  assert.ok(wrapper.includes(env.toRel.images.tools))
  assert.deepEqual(readState(env.etcDir), { format: 1, installed: '1.5.0', installing: null })
  assert.equal(readUpdateJournal(env.etcDir)?.phase, 'opening')
})

test('update.power-cut stops writers independently before previous-release verification when recovery fails in a rollback phase', async t => {
  const env = setupPowerCutServer(t)
  writeUpdateJournal(env.etcDir, {
    format: 1,
    phase: 'verify',
    fromVersion: '1.4.0',
    toVersion: '1.5.0',
    backupId: env.backupId,
    token: 't'.repeat(43),
    startedAt: '2026-12-29T12:00:00.000Z',
  })
  const dockerCalls = []
  const statusFile = path.join(env.updateDir, 'status.json')

  await assert.rejects(
    () => repairUpdate({
      etcDir: env.etcDir,
      updateDir: env.updateDir,
      backupsDir: env.backupsDir,
      releasesRoot: env.releasesRoot,
      owner: me,
      verifyFn: () => {
        throw Object.assign(new Error('previous release missing'), { code: 'signature' })
      },
      composeFor: () => () => assert.fail('must not call compose when previous release cannot verify'),
      run: (_file, args) => {
        dockerCalls.push(args)
        return { status: 0, stdout: '', stderr: '' }
      },
    }),
    error => error.code === 'signature',
  )

  const stopCall = dockerCalls.find(args =>
    args[0] === 'stop'
    && args.includes('zentra-web-1')
    && args.includes('zentra-api-1')
    && args.includes('zentra-jobs-1'))
  assert.ok(stopCall, `expected direct docker stop for web/api/jobs, got ${JSON.stringify(dockerCalls)}`)
  assert.equal(JSON.parse(fs.readFileSync(statusFile, 'utf8')).paused, true)
  assert.equal(readUpdateJournal(env.etcDir).phase, 'verify')
})

test('update.power-cut records restored phase before compose up so retry never re-restores backup over writes', async t => {
  const env = setupPowerCutServer(t)
  writeUpdateJournal(env.etcDir, {
    format: 1,
    phase: 'migrate',
    fromVersion: '1.4.0',
    toVersion: '1.5.0',
    backupId: env.backupId,
    token: 't'.repeat(43),
    startedAt: '2026-12-29T12:00:00.000Z',
  })

  // First repair restores volumes, writes phase=restored and removes *_rollback_* temp volumes
  // BEFORE up, then fails checkReady.
  const firstRepairDocker = []
  await assert.rejects(
    () => repairUpdate({
      etcDir: env.etcDir,
      updateDir: env.updateDir,
      backupsDir: env.backupsDir,
      releasesRoot: env.releasesRoot,
      owner: me,
      verifyFn: ({ dir, tag }) => verifyRelease({ dir, tag, run: () => ({ status: 0 }) }),
      composeFor: ({ release: rel }) => (action) => {
        if (action === 'up') {
          assert.equal(readUpdateJournal(env.etcDir)?.phase, 'restored', 'must record restored phase before starting previous app')
        }
        if (action === 'checkReady') {
          throw Object.assign(new Error('transient ready failure'), { code: 'compose-failed' })
        }
        if (action === 'readVersion') return `${rel.version}\n`
        return ''
      },
      run: (_file, args) => {
        firstRepairDocker.push(args)
        return { status: 0, stdout: '', stderr: '' }
      },
    }),
    error => error.code === 'compose-failed',
  )

  const journalAfterFail = readUpdateJournal(env.etcDir)
  assert.equal(journalAfterFail.phase, 'restored')
  assert.equal(journalAfterFail.failedVolumes.length, 3)

  const removedRollbackVols = firstRepairDocker
    .filter(args => args[0] === 'volume' && args[1] === 'rm' && /_rollback_/.test(args[2] ?? ''))
    .map(args => args[2])
  assert.equal(removedRollbackVols.length, 3, `expected all 3 temp rollback volumes removed after committing restored, got ${JSON.stringify(removedRollbackVols)}`)
  const removedFailedVols = firstRepairDocker
    .filter(args => args[0] === 'volume' && args[1] === 'rm' && /_failed_/.test(args[2] ?? ''))
  assert.equal(removedFailedVols.length, 0, 'must preserve *_failed_* volumes until next good update')

  // Second repair retries startup & verification ONLY — must NOT invoke Docker volume restore again.
  const actions = []
  const result = await repairUpdate({
    etcDir: env.etcDir,
    updateDir: env.updateDir,
    backupsDir: env.backupsDir,
    releasesRoot: env.releasesRoot,
    owner: me,
    verifyFn: ({ dir, tag }) => verifyRelease({ dir, tag, run: () => ({ status: 0 }) }),
    composeFor: ({ release: rel }) => (action) => {
      actions.push(`${rel.version}:${action}`)
      if (action === 'readVersion') return `${rel.version}\n`
      return ''
    },
    run: () => assert.fail('must not re-restore volumes on retry from restored phase'),
  })

  assert.equal(result.ok, true)
  assert.equal(result.recovered, true)
  assert.equal(result.action, 'rolled-back')
  assert.ok(actions.includes('1.4.0:up'))
  assert.ok(actions.includes('1.4.0:checkReady'))
  assert.ok(actions.includes('1.4.0:syncRepositories'))
  assert.equal(readUpdateJournal(env.etcDir).phase, 'idle')
  assert.equal(readUpdateJournal(env.etcDir).failedVolumes.length, 3)
  assert.equal(JSON.parse(fs.readFileSync(path.join(env.updateDir, 'status.json'), 'utf8')).paused, false)
  assert.equal(JSON.parse(fs.readFileSync(path.join(env.updateDir, 'status.json'), 'utf8')).rolledBack, true)
})
