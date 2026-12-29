import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { folder, me, release, releaseFolder } from './fixtures.mjs'
import { ensureSecrets, writeSettings } from './config.mjs'
import { readState, writeState } from './state.mjs'
import { verifyRelease } from './verify.mjs'
import { createBackup } from './backup.mjs'
import { restoreBackup } from './restore.mjs'
import { writeBackupFixture } from './update.test-helpers.mjs'
import {
  DEFAULT_UPDATE_JOURNAL_FILE,
  clearUpdateJournal,
  cleanupFailedVolumes,
  readUpdateJournal,
  rollbackUpdate,
  writeUpdateJournal,
} from './rollback.mjs'
import {
  UPDATE_STEPS,
  checkUpdate,
  createPauseHeartbeat,
  runUpdate,
  validateUpdateArgs,
} from './update.mjs'

function setupServer(t, { fromVersion = '1.4.0', toVersion = '1.5.0', openRegistration = 'false' } = {}) {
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
  writeState(etcDir, { installed: fromVersion, installing: null })

  const commandPath = path.join(binDir, 'zentra')
  fs.writeFileSync(
    commandPath,
    `#!/bin/sh\n# Zentra server command\nversion='${fromVersion}'\ntools='ghcr.io/example/zentra-tools@sha256:${'1'.repeat(64)}'\n`,
    { mode: 0o755 },
  )

  const fromRel = release({ version: fromVersion, tag: 'v' + fromVersion })
  const fromDir = path.join(releasesRoot, fromVersion)
  fs.cpSync(releaseFolder(t, fromRel), fromDir, { recursive: true })
  const verifiedFrom = verifyRelease({ dir: fromDir, tag: fromRel.tag, run: () => ({ status: 0 }) })

  const toRel = release({
    version: toVersion,
    tag: 'v' + toVersion,
    minimumFrom: '1.0.0',
    migrations: {
      '20260101000000_first.sql': fromRel.migrations['20260101000000_first.sql'],
      '20260201000000_second.sql': 'b'.repeat(64),
    },
  })
  const toStageDir = releaseFolder(t, toRel)

  const events = []
  const backupId = 'pre-update-20261229T100000Z-abc123'
  const createBackupFn = ({ version, kind, paused }) => {
    events.push(`backup:${version}:${kind}:${paused}`)
    const backupDir = writeBackupFixture({
      backupsDir,
      id: backupId,
      version,
      postgres: fromRel.postgres,
      kind,
      paused,
      etcDir,
    })
    return { ok: true, backupDir, manifest: { id: backupId, version, kind, paused } }
  }

  const dockerCalls = []
  const dockerRun = (file, args, options) => {
    dockerCalls.push({ file, args, options })
    return { status: 0, stdout: '', stderr: '' }
  }

  const makeCompose = (label, version, migrations = ['20260101000000', '20260201000000']) => (action) => {
    events.push(`compose:${label}:${action}`)
    if (action === 'readOpenRegistration') return `${openRegistration}\n`
    if (action === 'readVersion') return `${version}\n`
    if (action === 'readMigrations') return migrations.join('\n') + '\n'
    return ''
  }

  const downloadFn = ({ tag, targetDir }) => {
    events.push(`download:${tag}`)
    fs.mkdirSync(targetDir, { recursive: true })
    fs.cpSync(toStageDir, targetDir, { recursive: true })
    return verifyRelease({ dir: targetDir, tag, installed: fromVersion, run: () => ({ status: 0 }) })
  }

  return {
    root,
    etcDir,
    updateDir,
    backupsDir,
    releasesRoot,
    commandPath,
    fromRel,
    fromDir,
    verifiedFrom,
    toRel,
    toStageDir,
    events,
    backupId,
    createBackupFn,
    dockerCalls,
    dockerRun,
    makeCompose,
    downloadFn,
  }
}

test('validateUpdateArgs accepts safe commands and rejects invalid or dangerous flags', () => {
  assert.deepEqual(validateUpdateArgs([]), { mode: 'update' })
  assert.deepEqual(validateUpdateArgs(['--check']), { mode: 'check' })
  assert.deepEqual(validateUpdateArgs(['--version', 'v1.5.0']), { mode: 'update', version: 'v1.5.0' })
  assert.deepEqual(validateUpdateArgs(['--version', '1.5.0']), { mode: 'update', version: 'v1.5.0' })
  assert.deepEqual(validateUpdateArgs(['repair']), { mode: 'repair', onBoot: false })
  assert.deepEqual(validateUpdateArgs(['repair', '--on-boot']), { mode: 'repair', onBoot: true })
  assert.deepEqual(validateUpdateArgs(['install-units']), { mode: 'install-units' })

  for (const bad of [
    ['--unknown'],
    ['--version'],
    ['--version', 'v1.5.0;rm'],
    ['--version', 'latest'],
    ['--check', '--version', 'v1.5.0'],
    ['repair', '--version', 'v1.5.0'],
    ['repair', '--force'],
    ['--version', 'v1.5.0', '--version', 'v1.6.0'],
  ]) {
    assert.throws(() => validateUpdateArgs(bad), error => error.code === 'bad-command', JSON.stringify(bad))
  }
})

test('status.json pause heartbeat writes atomically with mode 0640 and refreshes while main thread is blocked', async t => {
  const dir = path.join(folder(t), 'update')
  fs.mkdirSync(dir, { recursive: true })
  const statusFile = path.join(dir, 'status.json')

  const hb = createPauseHeartbeat({
    updateDir: dir,
    owner: me,
    intervalMs: 25,
    getStatus: () => ({ state: 'running', step: 1 }),
  })
  t.after(async () => { await hb.stop() })

  hb.start()
  const first = JSON.parse(fs.readFileSync(statusFile, 'utf8'))
  assert.equal(first.paused, true)
  assert.equal(fs.statSync(statusFile).mode & 0o777, 0o640)
  assert.deepEqual(fs.readdirSync(dir), ['status.json'])

  // Wait until the worker finishes loading state.mjs and writes its first tick, then block the main thread.
  const initialMtime = fs.statSync(statusFile).mtimeMs
  const deadline = Date.now() + 2000
  while (Date.now() < deadline && fs.statSync(statusFile).mtimeMs === initialMtime) {
    await new Promise(resolve => setTimeout(resolve, 15))
  }
  const oldTime = new Date(Date.now() - 10_000)
  fs.utimesSync(statusFile, oldTime, oldTime)
  const blockedBefore = fs.statSync(statusFile).mtimeMs
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 350)

  const afterBlock = fs.statSync(statusFile)
  assert.ok(afterBlock.mtimeMs > blockedBefore, 'expected worker thread heartbeat to rewrite status.json while main thread was blocked')
  assert.equal(JSON.parse(fs.readFileSync(statusFile, 'utf8')).paused, true)
  assert.equal(afterBlock.mode & 0o777, 0o640)

  // Stopping must complete before unpausing so no late worker tick overwrites paused:false.
  await hb.stop()
  fs.writeFileSync(statusFile, JSON.stringify({ state: 'succeeded', paused: false }))
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.equal(JSON.parse(fs.readFileSync(statusFile, 'utf8')).paused, false)
})

test('update.previous-release runs all 8 steps in order, pauses, backs up, migrates, verifies, opens, and syncs repos', async t => {
  const env = setupServer(t)
  const journalFile = path.join(env.etcDir, DEFAULT_UPDATE_JOURNAL_FILE)
  const statusFile = path.join(env.updateDir, 'status.json')
  // Seed a stale failed volume from an earlier rolled-back update; this good update must remove it.
  writeUpdateJournal(env.etcDir, {
    format: 1,
    phase: 'idle',
    failedVolumes: ['zentra_db_failed_old'],
  })

  const previousCompose = env.makeCompose('prev', '1.4.0')
  const targetCompose = env.makeCompose('next', '1.5.0')
  const seenStatuses = []
  let wrapperAtUp = ''
  const origPrint = []

  const result = await runUpdate({
    etcDir: env.etcDir,
    updateDir: env.updateDir,
    backupsDir: env.backupsDir,
    releasesRoot: env.releasesRoot,
    commandPath: env.commandPath,
    installed: '1.4.0',
    fromRelease: env.verifiedFrom,
    targetTag: 'v1.5.0',
    owner: me,
    drainMs: 0,
    pauseRefreshMs: 60_000,
    statfs: () => ({ bavail: 1000, bsize: 10 * 1024 * 1024 }),
    downloadFn: env.downloadFn,
    createBackupFn: env.createBackupFn,
    composeFor: ({ release: rel }) => {
      if (rel.version === '1.4.0') return previousCompose
      return (action) => {
        if (action === 'up') wrapperAtUp = fs.readFileSync(env.commandPath, 'utf8')
        if (fs.existsSync(statusFile)) {
          seenStatuses.push({ action, status: JSON.parse(fs.readFileSync(statusFile, 'utf8')) })
        }
        return targetCompose(action)
      }
    },
    verifyFn: ({ dir, tag, installed }) => verifyRelease({ dir, tag, installed, run: () => ({ status: 0 }) }),
    run: env.dockerRun,
    print: line => origPrint.push(line),
  })

  assert.equal(result.ok, true)
  assert.equal(result.from, '1.4.0')
  assert.equal(result.to, '1.5.0')
  assert.equal(result.rolledBack, false)

  // State updated to 1.5.0 and host wrapper updated.
  assert.deepEqual(readState(env.etcDir), { format: 1, installed: '1.5.0', installing: null })
  const wrapper = fs.readFileSync(env.commandPath, 'utf8')
  assert.match(wrapper, /version='1\.5\.0'/)
  assert.ok(wrapper.includes(env.toRel.images.tools))

  // Target tools digest must be explicitly pulled during Step 2 download before pausing.
  assert.ok(
    env.dockerCalls.some(c => c.args[0] === 'pull' && c.args[1] === '--quiet' && c.args[2] === env.toRel.images.tools),
    'expected explicit docker pull for targetRelease.images.tools',
  )

  // Journal cleared and old failed volume cleaned up after step 8.
  assert.equal(fs.existsSync(journalFile), false)
  assert.ok(env.dockerCalls.some(c => c.args.join(' ') === 'volume rm zentra_db_failed_old'))

  // Final status is unpaused, succeeded, mode 0640, with all 8 steps done.
  const finalStatus = JSON.parse(fs.readFileSync(statusFile, 'utf8'))
  assert.equal(finalStatus.paused, false)
  assert.equal(finalStatus.state, 'succeeded')
  assert.equal(finalStatus.rolledBack, false)
  assert.equal(fs.statSync(statusFile).mode & 0o777, 0o640)
  assert.deepEqual(finalStatus.steps.map(s => s.id), UPDATE_STEPS.map(s => s.id))
  assert.ok(finalStatus.steps.every(s => s.state === 'done'))

  // During migrate/start/verify, status.json had paused: true; Step 6 starts private (no web/jobs) before verify, Step 8 calls up.
  for (const action of ['startCore', 'migrate', 'private', 'checkReady', 'readVersion', 'readMigrations', 'checkAuth', 'readOpenRegistration', 'up']) {
    const entry = seenStatuses.find(item => item.action === action)
    assert.ok(entry, `missing action ${action}`)
    assert.equal(entry.status.paused, true, `expected paused=true during ${action}`)
  }
  // Repo sync ran AFTER unpausing.
  const syncEntry = seenStatuses.find(item => item.action === 'syncRepositories')
  assert.ok(syncEntry, 'expected repository sync after opening')
  assert.equal(syncEntry.status.paused, false)

  // Wrapper must already be updated before Step 8 calls up so operators can run status/logs on failure.
  assert.match(wrapperAtUp, /version='1\.5\.0'/)

  // Strict ordering: stopApp (web, api, jobs) -> backup -> startCore -> migrate -> private -> verify -> up -> sync.
  const order = env.events
  const idx = needle => {
    const pos = order.findIndex(item => item === needle)
    assert.ok(pos >= 0, `missing event ${needle} in ${JSON.stringify(order)}`)
    return pos
  }
  assert.ok(idx('compose:prev:stopApp') < idx('backup:1.4.0:pre-update:true'))
  assert.ok(idx('backup:1.4.0:pre-update:true') < idx('compose:next:startCore'))
  assert.ok(idx('compose:next:startCore') < idx('compose:next:migrate'))
  assert.ok(idx('compose:next:migrate') < idx('compose:next:private'))
  assert.ok(idx('compose:next:private') < idx('compose:next:checkReady'))
  assert.ok(idx('compose:next:checkReady') < idx('compose:next:up'))
  assert.ok(idx('compose:next:up') < idx('compose:next:syncRepositories'))
})

test('update --check reports newer release and cleans up staging without touching live server', async t => {
  const env = setupServer(t)
  const result = await checkUpdate({
    etcDir: env.etcDir,
    releasesRoot: env.releasesRoot,
    installed: '1.4.0',
    statfs: () => ({ bavail: 1000, bsize: 10 * 1024 * 1024 }),
    fetchImpl: async () => ({
      ok: true,
      url: 'https://api.github.com/repos/SenoirProject-MUICT/SecurityScanner-PolicyClient/releases',
      json: async () => [
        {
          tag_name: 'v1.6.0',
          draft: false,
          prerelease: true,
          assets: [
            'release.json', 'release.json.sigstore.json', 'compose.yml', 'compose.ports.yml',
            'compose.proxy.yml', 'roles.sql', 'pg_hba.conf', 'Caddyfile',
          ].map(name => ({ name, state: 'uploaded', size: 128 })),
        },
        {
          tag_name: 'v1.5.1',
          draft: false,
          prerelease: false,
          assets: [{ name: 'release.json', state: 'uploaded', size: 128 }, { name: 'release.json.sigstore.json', state: 'uploaded', size: 128 }],
        },
        {
          tag_name: 'v1.5.0',
          draft: false,
          prerelease: false,
          assets: [
            'release.json', 'release.json.sigstore.json', 'compose.yml', 'compose.ports.yml',
            'compose.proxy.yml', 'roles.sql', 'pg_hba.conf', 'Caddyfile',
          ].map(name => ({ name, state: 'uploaded', size: 128 })),
        },
      ],
    }),
    downloadFn: env.downloadFn,
  })

  assert.equal(result.ok, true)
  assert.equal(result.updateAvailable, true)
  assert.equal(result.currentVersion, '1.4.0')
  assert.equal(result.targetVersion, '1.5.0')
  assert.equal(fs.existsSync(path.join(env.releasesRoot, '1.5.0')), false)
  assert.deepEqual(readState(env.etcDir), { format: 1, installed: '1.4.0', installing: null })
  assert.equal(fs.existsSync(path.join(env.updateDir, 'status.json')), false)
})

test('update refuses older or same version and low disk space before pausing', async t => {
  const env = setupServer(t)
  await assert.rejects(
    () => runUpdate({
      etcDir: env.etcDir,
      updateDir: env.updateDir,
      backupsDir: env.backupsDir,
      releasesRoot: env.releasesRoot,
      installed: '1.4.0',
      fromRelease: env.verifiedFrom,
      targetTag: 'v1.3.0',
      owner: me,
      drainMs: 0,
      statfs: () => ({ bavail: 1000, bsize: 10 * 1024 * 1024 }),
      downloadFn: () => assert.fail('must not download older version'),
      createBackupFn: () => assert.fail('must not back up'),
      composeFor: () => assert.fail('must not touch docker'),
      run: env.dockerRun,
    }),
    error => error.code === 'older-version',
  )

  await assert.rejects(
    () => runUpdate({
      etcDir: env.etcDir,
      updateDir: env.updateDir,
      backupsDir: env.backupsDir,
      releasesRoot: env.releasesRoot,
      installed: '1.4.0',
      fromRelease: env.verifiedFrom,
      targetTag: 'v1.5.0',
      owner: me,
      drainMs: 0,
      statfs: () => ({ bavail: 10, bsize: 1024 }),
      downloadFn: () => assert.fail('must not download with low disk space'),
      createBackupFn: () => assert.fail('must not back up'),
      composeFor: () => assert.fail('must not touch docker'),
      run: env.dockerRun,
    }),
    error => error.code === 'disk-space',
  )
})

test('rollback journal helpers persist root-only state and clean up failed volumes', t => {
  const etcDir = folder(t)
  assert.equal(readUpdateJournal(etcDir), null)
  writeUpdateJournal(etcDir, {
    format: 1,
    phase: 'migrate',
    fromVersion: '1.4.0',
    toVersion: '1.5.0',
    backupId: 'pre-update-1',
    openRegistrationBefore: 'false',
    failedVolumes: ['zentra_db_failed_abc123'],
  })
  const file = path.join(etcDir, DEFAULT_UPDATE_JOURNAL_FILE)
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  const read = readUpdateJournal(etcDir)
  assert.equal(read.phase, 'migrate')
  assert.deepEqual(read.failedVolumes, ['zentra_db_failed_abc123'])

  const removed = []
  cleanupFailedVolumes({
    etcDir,
    run: (_file, args) => {
      removed.push(args.join(' '))
      return { status: 0, stdout: '', stderr: '' }
    },
  })
  assert.deepEqual(removed, ['volume rm zentra_db_failed_abc123'])
  clearUpdateJournal(etcDir)
  assert.equal(readUpdateJournal(etcDir), null)
})

test('rollbackUpdate keeps failed volumes, restores backup into new volumes, and restarts previous release', async t => {
  const env = setupServer(t)
  const backupDir = writeBackupFixture({
    backupsDir: env.backupsDir,
    id: env.backupId,
    version: '1.4.0',
    postgres: env.fromRel.postgres,
    kind: 'pre-update',
    paused: true,
    etcDir: env.etcDir,
  })
  const prevCompose = env.makeCompose('prev', '1.4.0', ['20260101000000'])
  const result = await rollbackUpdate({
    etcDir: env.etcDir,
    updateDir: env.updateDir,
    backupsDir: env.backupsDir,
    backupId: path.basename(backupDir),
    fromVersion: '1.4.0',
    fromRelease: env.verifiedFrom,
    toVersion: '1.5.0',
    owner: me,
    composePrevious: prevCompose,
    run: env.dockerRun,
  })

  assert.equal(result.ok, true)
  assert.equal(result.failedVolumes.length, 3)
  assert.ok(result.failedVolumes.every(v => /^zentra_(db|db_config|storage)_failed_/.test(v)))
  assert.deepEqual(readState(env.etcDir), { format: 1, installed: '1.4.0', installing: null })

  const journal = readUpdateJournal(env.etcDir)
  assert.equal(journal.phase, 'idle')
  assert.deepEqual(journal.failedVolumes, result.failedVolumes)

  const status = JSON.parse(fs.readFileSync(path.join(env.updateDir, 'status.json'), 'utf8'))
  assert.equal(status.paused, false)
  assert.equal(status.rolledBack, true)
  assert.equal(status.state, 'failed')
  assert.equal(fs.statSync(path.join(env.updateDir, 'status.json')).mode & 0o777, 0o640)

  // Verify isolated check used --network none and never ran destructive restore cleanup SQL.
  const isoCall = env.dockerCalls.find(c => c.args.includes('--network') && c.args.includes('none') && c.options?.input)
  assert.ok(isoCall, 'expected isolated DB check with --network none')
  assert.doesNotMatch(isoCall.options.input, /delete from auth\.sessions/i)
  assert.doesNotMatch(isoCall.options.input, /backup\.restored/i)
})

test('rollbackUpdate restores certs directory group and certificate file ownership for web user 10001', async t => {
  const env = setupServer(t)
  const certsDir = path.join(env.etcDir, 'certs')
  fs.mkdirSync(certsDir, { recursive: true, mode: 0o750 })
  fs.writeFileSync(path.join(certsDir, 'cert.pem'), 'CERT')
  fs.writeFileSync(path.join(certsDir, 'key.pem'), 'KEY')
  const backupDir = writeBackupFixture({
    backupsDir: env.backupsDir,
    id: env.backupId,
    version: '1.4.0',
    postgres: env.fromRel.postgres,
    kind: 'pre-update',
    paused: true,
    etcDir: env.etcDir,
  })
  // Add etc/certs/cert.pem and etc/certs/key.pem to the backup manifest.
  const { sha256Hex, serializeManifest } = await import('./backup.mjs')
  const manifestPath = path.join(backupDir, 'manifest.json')
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  fs.mkdirSync(path.join(backupDir, 'etc', 'certs'), { recursive: true, mode: 0o700 })
  for (const [name, content] of [['cert.pem', 'CERT'], ['key.pem', 'KEY']]) {
    const data = Buffer.from(content)
    fs.writeFileSync(path.join(backupDir, 'etc', 'certs', name), data, { mode: 0o600 })
    manifest.files.push({ path: `etc/certs/${name}`, size: data.length, sha256: sha256Hex(data) })
  }
  manifest.files.sort((a, b) => a.path.localeCompare(b.path))
  fs.writeFileSync(manifestPath, serializeManifest(manifest))

  const dirChowns = []
  const fileChowns = []
  t.mock.method(fs, 'chownSync', (target, uid, gid) => { dirChowns.push({ target, uid, gid }) })
  t.mock.method(fs, 'fchownSync', (_fd, uid, gid) => { fileChowns.push({ uid, gid }) })

  const prevCompose = env.makeCompose('prev', '1.4.0', ['20260101000000'])
  const webOwner = { uid: 10001, gid: 10001 }
  const result = await rollbackUpdate({
    etcDir: env.etcDir,
    updateDir: env.updateDir,
    backupsDir: env.backupsDir,
    backupId: path.basename(backupDir),
    fromVersion: '1.4.0',
    fromRelease: env.verifiedFrom,
    toVersion: '1.5.0',
    owner: webOwner,
    composePrevious: prevCompose,
    run: env.dockerRun,
  })
  assert.equal(result.ok, true)
  const certsChown = dirChowns.find(call => call.target === certsDir)
  assert.deepEqual(certsChown, { target: certsDir, uid: process.getuid(), gid: 10001 })
  assert.ok(fileChowns.filter(call => call.uid === 10001 && call.gid === 10001).length >= 2)
  assert.equal(fs.statSync(path.join(certsDir, 'cert.pem')).mode & 0o777, 0o640)
  assert.equal(fs.statSync(path.join(certsDir, 'key.pem')).mode & 0o777, 0o640)
})

test('createBackup and restoreBackup exclude the active update.json journal', async t => {
  const root = folder(t)
  const etcDir = path.join(root, 'etc')
  const backupsDir = path.join(root, 'backups')
  const storageDir = path.join(root, 'storage')
  const dbConfigDir = path.join(root, 'db_config')
  for (const dir of [etcDir, backupsDir, storageDir, dbConfigDir]) fs.mkdirSync(dir, { recursive: true })
  writeSettings(etcDir, { address: 'zentra.company.com', connection: 'auto' })
  ensureSecrets(etcDir)
  writeUpdateJournal(etcDir, { format: 1, phase: 'backup', fromVersion: '1.4.0', toVersion: '1.5.0' })
  fs.writeFileSync(path.join(storageDir, 'pic.txt'), 'ok')
  fs.writeFileSync(path.join(dbConfigDir, 'custom.conf'), '# cfg\n')

  const created = createBackup({
    etcDir,
    backupsDir,
    storageDir,
    dbConfigDir,
    version: '1.4.0',
    postgres: '17.12.0.006',
    kind: 'pre-update',
    paused: true,
    run: () => ({ status: 0, stdout: '', stderr: '' }),
  })
  assert.equal(created.manifest.files.some(item => item.path === 'etc/update.json'), false)
  assert.equal(fs.existsSync(path.join(created.backupDir, 'etc', 'update.json')), false)

  // Defense in depth: even an older backup that contains etc/update.json must never restore it.
  const restoreEtc = path.join(root, 'restore-etc')
  const legacyBackupDir = writeBackupFixture({
    backupsDir,
    id: 'legacy-with-journal',
    version: '1.4.0',
    postgres: '17.12.0.006',
    kind: 'pre-update',
    paused: true,
    etcDir,
  })
  const legacyJournal = Buffer.from(JSON.stringify({ format: 1, phase: 'backup', fromVersion: '1.4.0', toVersion: '1.5.0' }))
  fs.writeFileSync(path.join(legacyBackupDir, 'etc', 'update.json'), legacyJournal)
  const manifestPath = path.join(legacyBackupDir, 'manifest.json')
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  const { sha256Hex, serializeManifest } = await import('./backup.mjs')
  manifest.files.push({ path: 'etc/update.json', size: legacyJournal.length, sha256: sha256Hex(legacyJournal) })
  manifest.files.sort((a, b) => a.path.localeCompare(b.path))
  fs.writeFileSync(manifestPath, serializeManifest(manifest))

  const restored = await restoreBackup({
    from: legacyBackupDir,
    backupsDir,
    etcDir: restoreEtc,
    version: '1.4.0',
    postgres: '17.12.0.006',
    hasLiveData: false,
    yes: true,
    run: () => ({ status: 0, stdout: '', stderr: '' }),
  })
  assert.equal(restored.ok, true)
  assert.equal(fs.existsSync(path.join(restoreEtc, 'settings.env')), true)
  assert.equal(fs.existsSync(path.join(restoreEtc, 'update.json')), false)
})
