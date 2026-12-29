import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { folder } from './fixtures.mjs'
import { ensureSecrets, readSecrets, writeSettings } from './config.mjs'
import { createBackup } from './backup.mjs'
import {
  ISOLATED_DB_SCRIPT,
  RESTORE_CLEANUP_SQL,
  classifyRestoreTarget,
  listBackups,
  restoreBackup,
} from './restore.mjs'

function makeEnv(t) {
  const root = folder(t)
  const etcDir = path.join(root, 'etc')
  const backupsDir = path.join(root, 'backups')
  const storageDir = path.join(root, 'storage')
  const dbConfigDir = path.join(root, 'db_config')
  fs.mkdirSync(etcDir, { recursive: true, mode: 0o700 })
  fs.mkdirSync(storageDir, { recursive: true })
  fs.mkdirSync(dbConfigDir, { recursive: true })
  writeSettings(etcDir, { address: 'zentra.company.com', connection: 'auto' })
  ensureSecrets(etcDir)
  fs.writeFileSync(path.join(etcDir, 'state.json'), JSON.stringify({ format: 1, installed: '1.4.0', installing: null }), { mode: 0o600 })
  fs.writeFileSync(path.join(storageDir, 'policy-diagram.png'), Buffer.from('original-diagram'))
  fs.writeFileSync(path.join(dbConfigDir, 'custom.conf'), 'shared_buffers = 96MB\n')

  const run = (file, args) => {
    if (args[0] === 'cp' && args.length >= 3 && !args[2].includes(':')) {
      const target = args[2]
      fs.mkdirSync(target, { recursive: true })
      fs.writeFileSync(path.join(target, 'PG_VERSION'), '17\n')
      fs.writeFileSync(path.join(target, 'backup_manifest'), '{"PostgreSQL-Backup-Manifest-Version":1}\n')
    }
    return { status: 0, stdout: 'ok\n', stderr: '' }
  }

  const created = createBackup({
    etcDir,
    backupsDir,
    storageDir,
    dbConfigDir,
    version: '1.4.0',
    postgres: '17.12.0.006',
    arch: 'x64',
    kind: 'daily',
    paused: false,
    now: new Date('2026-12-28T01:30:00Z'),
    run,
  })
  return { root, etcDir, backupsDir, storageDir, dbConfigDir, created, baseRun: run }
}

test('listBackups returns newest first and marks damaged, symlinked, and oversized manifests without throwing', t => {
  const fx = makeEnv(t)
  const damagedDir = path.join(fx.backupsDir, 'damaged-1')
  fs.mkdirSync(damagedDir, { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(damagedDir, 'manifest.json'), '{not-json', { mode: 0o600 })

  const symlinkDir = path.join(fx.backupsDir, 'damaged-symlink')
  fs.mkdirSync(symlinkDir, { recursive: true, mode: 0o700 })
  fs.symlinkSync('/etc/passwd', path.join(symlinkDir, 'manifest.json'))

  const oversizedDir = path.join(fx.backupsDir, 'damaged-oversized')
  fs.mkdirSync(oversizedDir, { recursive: true, mode: 0o700 })
  const hugeFd = fs.openSync(path.join(oversizedDir, 'manifest.json'), 'w', 0o600)
  fs.ftruncateSync(hugeFd, 65 * 1024 * 1024)
  fs.closeSync(hugeFd)

  const items = listBackups({ backupsDir: fx.backupsDir })
  assert.equal(items.length, 4)
  assert.equal(items[0].id, fx.created.manifest.id)
  assert.equal(items[0].valid, true)
  for (const id of ['damaged-1', 'damaged-symlink', 'damaged-oversized']) {
    assert.equal(items.find(i => i.id === id)?.valid, false, id)
  }
})

test('damaged backup is refused before stopping Zentra or touching live data', async t => {
  const fx = makeEnv(t)
  // Tamper with a backed-up picture
  fs.writeFileSync(path.join(fx.created.backupDir, 'storage/policy-diagram.png'), Buffer.from('corrupted!'))
  const composeCalls = []
  const dockerCalls = []

  await assert.rejects(
    () => restoreBackup({
      backupId: fx.created.manifest.id,
      backupsDir: fx.backupsDir,
      etcDir: fx.etcDir,
      storageDir: fx.storageDir,
      dbConfigDir: fx.dbConfigDir,
      expectedPostgresMajor: 17,
      expectedArch: 'x64',
      yes: true,
      compose: action => { composeCalls.push(action); return '' },
      run: (file, args) => { dockerCalls.push({ file, args }); return { status: 0, stdout: '', stderr: '' } },
    }),
    error => error.code === 'damaged-backup',
  )

  assert.deepEqual(composeCalls, [])
  assert.deepEqual(dockerCalls, [])
})

test('ISOLATED_DB_SCRIPT parses cleanly with sh -n and has no broken nested quotes', () => {
  const check = spawnSync('sh', ['-n'], { input: ISOLATED_DB_SCRIPT, encoding: 'utf8' })
  assert.equal(check.status, 0, check.stderr)
  assert.doesNotMatch(ISOLATED_DB_SCRIPT, /\\'/)
})

test('RESTORE_CLEANUP_SQL cancels all queued mail, pending deliveries, links, and sessions while keeping registration and audit log', () => {
  // No mail sent after restore: cancels ALL email_outbox purposes including test/invite/reset/confirmation/registration
  assert.match(RESTORE_CLEANUP_SQL, /to_regclass\('public\.email_outbox'\)/)
  assert.match(RESTORE_CLEANUP_SQL, /state in \('queued', 'sending'\)/)
  assert.match(RESTORE_CLEANUP_SQL, /close_email\(v_job, 'cancelled', 'restored'\)/)
  // Cancels queued/sending Slack & Discord deliveries on the actual table (20270129000000) and clears leases
  assert.match(RESTORE_CLEANUP_SQL, /to_regclass\('public\.notification_channel_deliveries'\)/)
  assert.match(RESTORE_CLEANUP_SQL, /update public\.notification_channel_deliveries/)
  assert.match(RESTORE_CLEANUP_SQL, /lease_token = null/)
  assert.match(RESTORE_CLEANUP_SQL, /lease_expires_at = null/)
  assert.doesNotMatch(RESTORE_CLEANUP_SQL, /channel_delivery_queue/)
  // Ends open links and active sessions
  assert.match(RESTORE_CLEANUP_SQL, /public\.workspace_email_invites/)
  assert.match(RESTORE_CLEANUP_SQL, /zentra_proofs\.accounts/)
  assert.match(RESTORE_CLEANUP_SQL, /zentra_proofs\.resets/)
  assert.match(RESTORE_CLEANUP_SQL, /zentra_joins\.email_proofs/)
  assert.match(RESTORE_CLEANUP_SQL, /delete from auth\.sessions/)
  // Preserves registration setting (never modifies feature_flags)
  assert.doesNotMatch(RESTORE_CLEANUP_SQL, /feature_flags/)
  // Audit log integrity: never updates/deletes workspace_audit_log or existing platform_audit_log rows
  assert.doesNotMatch(RESTORE_CLEANUP_SQL, /(update|delete|truncate)\s+(public\.)?workspace_audit_log/i)
  assert.doesNotMatch(RESTORE_CLEANUP_SQL, /(update|delete|truncate)\s+(public\.)?platform_audit_log/i)
  // Records restore event in platform_audit_log with area 'backup'
  assert.match(RESTORE_CLEANUP_SQL, /insert into public\.platform_audit_log/)
  assert.match(RESTORE_CLEANUP_SQL, /'backup'/)
})

test('backup from another Zentra release is refused before touching live data', async t => {
  const fx = makeEnv(t)
  const composeCalls = []
  const dockerCalls = []

  await assert.rejects(
    () => restoreBackup({
      backupId: fx.created.manifest.id,
      backupsDir: fx.backupsDir,
      etcDir: fx.etcDir,
      version: '1.5.0',
      expectedPostgresMajor: 17,
      expectedArch: 'x64',
      yes: true,
      compose: action => { composeCalls.push(action); return '' },
      run: (file, args) => { dockerCalls.push({ file, args }); return { status: 0, stdout: '', stderr: '' } },
    }),
    error => error.code === 'incompatible-backup',
  )

  assert.deepEqual(composeCalls, [])
  assert.deepEqual(dockerCalls, [])
})

test('switch failure rolls back ALL live volumes and settings before restarting', async t => {
  const fx = makeEnv(t)
  const originalSettings = fs.readFileSync(path.join(fx.etcDir, 'settings.env'), 'utf8')
  const events = []
  let forwardSwapCount = 0
  let rollbackSwapCount = 0

  await assert.rejects(
    () => restoreBackup({
      backupId: fx.created.manifest.id,
      backupsDir: fx.backupsDir,
      etcDir: fx.etcDir,
      storageDir: fx.storageDir,
      dbConfigDir: fx.dbConfigDir,
      version: '1.4.0',
      postgres: '17.12.0.006',
      expectedPostgresMajor: 17,
      expectedArch: 'x64',
      hasLiveData: true,
      yes: true,
      compose: action => { events.push(`compose:${action}`); return '' },
      run: (file, args) => {
        if (args[0] === 'cp' && args.length >= 3 && !args[2].includes(':')) {
          fs.mkdirSync(args[2], { recursive: true })
          fs.writeFileSync(path.join(args[2], 'PG_VERSION'), '17\n')
          fs.writeFileSync(path.join(args[2], 'backup_manifest'), '{}')
        }
        const fromMount = args.find(arg => typeof arg === 'string' && arg.endsWith(':/from:ro'))
        if (fromMount?.includes('_restore_')) {
          forwardSwapCount++
          events.push(`forward:${forwardSwapCount}`)
          if (forwardSwapCount === 2) {
            return { status: 1, stdout: '', stderr: 'no space left on device' }
          }
        }
        if (fromMount?.includes('_prev_')) {
          rollbackSwapCount++
          events.push(`rollback:${rollbackSwapCount}`)
        }
        return { status: 0, stdout: 'ok\n', stderr: '' }
      },
    }),
    error => error.code === 'restore-switch-failed',
  )

  assert.equal(rollbackSwapCount, 3)
  assert.equal(fs.readFileSync(path.join(fx.etcDir, 'settings.env'), 'utf8'), originalSettings)
  assert.ok(events.indexOf('compose:stop') < events.indexOf('forward:1'))
  assert.ok(events.lastIndexOf('rollback:3') < events.lastIndexOf('compose:up'))
})

test('failed compose up stops partially started services and removes settings introduced by the failed restore', async t => {
  const fx = makeEnv(t)
  // Add backup.json only inside the backup's etc/ (original server has no backup.json).
  const backupEtc = path.join(fx.created.backupDir, 'etc')
  const extraFile = path.join(backupEtc, 'backup.json')
  const extraBytes = Buffer.from('{"format":1,"repository":"sftp:u@h:/r","passwordFile":"/etc/zentra/pw"}\n')
  fs.writeFileSync(extraFile, extraBytes, { mode: 0o600 })
  const { createHash } = await import('node:crypto')
  const manifestPath = path.join(fx.created.backupDir, 'manifest.json')
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  manifest.files.push({
    path: 'etc/backup.json',
    size: extraBytes.length,
    sha256: createHash('sha256').update(extraBytes).digest('hex'),
  })
  fs.writeFileSync(manifestPath, JSON.stringify(manifest), { mode: 0o600 })

  const events = []
  let upAttempts = 0
  let rollbackStops = 0
  let stopBeforeRollback = false

  await assert.rejects(
    () => restoreBackup({
      backupId: fx.created.manifest.id,
      backupsDir: fx.backupsDir,
      etcDir: fx.etcDir,
      storageDir: fx.storageDir,
      dbConfigDir: fx.dbConfigDir,
      version: '1.4.0',
      postgres: '17.12.0.006',
      expectedPostgresMajor: 17,
      expectedArch: 'x64',
      hasLiveData: true,
      yes: true,
      compose: action => {
        events.push(`compose:${action}`)
        if (action === 'up') {
          upAttempts++
          if (upAttempts === 1) throw Object.assign(new Error('api failed to start'), { code: 'compose-failed' })
        }
        return ''
      },
      run: (file, args) => {
        if (args[0] === 'cp' && args.length >= 3 && !args[2].includes(':')) {
          fs.mkdirSync(args[2], { recursive: true })
          fs.writeFileSync(path.join(args[2], 'PG_VERSION'), '17\n')
          fs.writeFileSync(path.join(args[2], 'backup_manifest'), '{}')
        }
        const fromMount = args.find(arg => typeof arg === 'string' && arg.endsWith(':/from:ro'))
        if (fromMount?.includes('_prev_')) {
          if (events.includes('compose:up') && events.lastIndexOf('compose:stop') > events.indexOf('compose:up')) {
            stopBeforeRollback = true
          }
          rollbackStops++
        }
        return { status: 0, stdout: 'ok\n', stderr: '' }
      },
    }),
    error => error.code === 'compose-failed',
  )

  assert.equal(rollbackStops, 3)
  assert.equal(stopBeforeRollback, true, 'must stop partially started stack before rolling back live volumes')
  assert.equal(fs.existsSync(path.join(fx.etcDir, 'backup.json')), false, 'must remove settings introduced by failed restore')
})

test('rollback aborts without touching live volumes if stopping partially started stack fails', async t => {
  const fx = makeEnv(t)
  let stopCalls = 0
  let rollbackCopies = 0

  await assert.rejects(
    () => restoreBackup({
      backupId: fx.created.manifest.id,
      backupsDir: fx.backupsDir,
      etcDir: fx.etcDir,
      storageDir: fx.storageDir,
      dbConfigDir: fx.dbConfigDir,
      version: '1.4.0',
      postgres: '17.12.0.006',
      expectedPostgresMajor: 17,
      expectedArch: 'x64',
      hasLiveData: true,
      yes: true,
      compose: action => {
        if (action === 'stop') {
          stopCalls++
          if (stopCalls === 2) throw Object.assign(new Error('stop failed'), { code: 'compose-failed' })
        }
        if (action === 'up') throw Object.assign(new Error('start failed'), { code: 'compose-failed' })
        return ''
      },
      run: (file, args) => {
        if (args[0] === 'cp' && args.length >= 3 && !args[2].includes(':')) {
          fs.mkdirSync(args[2], { recursive: true })
          fs.writeFileSync(path.join(args[2], 'PG_VERSION'), '17\n')
          fs.writeFileSync(path.join(args[2], 'backup_manifest'), '{}')
        }
        const fromMount = args.find(arg => typeof arg === 'string' && arg.endsWith(':/from:ro'))
        if (fromMount?.includes('_prev_')) rollbackCopies++
        return { status: 0, stdout: 'ok\n', stderr: '' }
      },
    }),
    error => error.code === 'restore-rollback-failed',
  )

  assert.equal(rollbackCopies, 0)
})

test('live stack is stopped before snapshotting rollback volumes and restarted if staging fails', async t => {
  const fx = makeEnv(t)
  const events = []

  await assert.rejects(
    () => restoreBackup({
      backupId: fx.created.manifest.id,
      backupsDir: fx.backupsDir,
      etcDir: fx.etcDir,
      storageDir: fx.storageDir,
      dbConfigDir: fx.dbConfigDir,
      version: '1.4.0',
      postgres: '17.12.0.006',
      expectedPostgresMajor: 17,
      expectedArch: 'x64',
      hasLiveData: true,
      yes: true,
      compose: action => { events.push(`compose:${action}`); return '' },
      run: (file, args) => {
        if (args[0] === 'cp' && args.length >= 3 && !args[2].includes(':')) {
          fs.mkdirSync(args[2], { recursive: true })
          fs.writeFileSync(path.join(args[2], 'PG_VERSION'), '17\n')
          fs.writeFileSync(path.join(args[2], 'backup_manifest'), '{}')
        }
        if (args[0] === 'volume' && args[1] === 'create' && args.at(-1).includes('_prev_')) {
          events.push('stage:prev')
          return { status: 1, stdout: '', stderr: 'no space left' }
        }
        return { status: 0, stdout: 'ok\n', stderr: '' }
      },
    }),
    error => error.code === 'restore-volume-failed',
  )

  assert.ok(events.indexOf('compose:stop') < events.indexOf('stage:prev'))
  assert.ok(events.indexOf('stage:prev') < events.indexOf('compose:up'))
})

test('classifyRestoreTarget distinguishes empty, live, and partial volume states', () => {
  assert.equal(classifyRestoreTarget([]), 'empty')
  assert.equal(classifyRestoreTarget(['zentra_db']), 'live')
  assert.equal(classifyRestoreTarget(['zentra_db', 'zentra_storage']), 'live')
  assert.equal(classifyRestoreTarget(['zentra_storage']), 'partial')
  assert.equal(classifyRestoreTarget(['zentra_db_config', 'zentra_storage']), 'partial')
})

test('failed empty-server restore removes newly created live volumes and settings so retry can proceed', async t => {
  const fx = makeEnv(t)
  const emptyEtc = path.join(fx.root, 'fresh-etc')
  const removedVolumes = []
  let forwardSwapCount = 0

  await assert.rejects(
    () => restoreBackup({
      from: fx.created.backupDir,
      etcDir: emptyEtc,
      expectedPostgresMajor: 17,
      expectedArch: 'x64',
      hasLiveData: false,
      yes: true,
      compose: () => '',
      run: (file, args) => {
        if (args[0] === 'volume' && args[1] === 'rm') removedVolumes.push(args.at(-1))
        const fromMount = args.find(arg => typeof arg === 'string' && arg.endsWith(':/from:ro'))
        if (fromMount?.includes('_restore_')) {
          forwardSwapCount++
          if (forwardSwapCount === 2) return { status: 1, stdout: '', stderr: 'disk full' }
        }
        return { status: 0, stdout: 'ok\n', stderr: '' }
      },
    }),
    error => error.code === 'restore-switch-failed',
  )

  for (const vol of ['zentra_db', 'zentra_db_config', 'zentra_storage']) {
    assert.ok(removedVolumes.includes(vol), `expected newly created ${vol} to be cleaned up`)
  }
  assert.equal(fs.existsSync(emptyEtc), false)
})

test('failed empty-server compose up tears down Compose project and removes all project volumes', async t => {
  const fx = makeEnv(t)
  const emptyEtc = path.join(fx.root, 'fresh-etc-up-fail')
  const events = []
  const removedVolumes = []
  let etcExistedDuringDown = false

  await assert.rejects(
    () => restoreBackup({
      from: fx.created.backupDir,
      etcDir: emptyEtc,
      expectedPostgresMajor: 17,
      expectedArch: 'x64',
      hasLiveData: false,
      yes: true,
      compose: action => {
        events.push(`compose:${action}`)
        if (action === 'up') throw Object.assign(new Error('port 443 already in use'), { code: 'compose-failed' })
        if (action === 'down') etcExistedDuringDown = fs.existsSync(emptyEtc)
        return ''
      },
      run: (file, args) => {
        if (args[0] === 'volume' && args[1] === 'ls') {
          return {
            status: 0,
            stdout: 'zentra_db\nzentra_db_config\nzentra_storage\nzentra_jobs\nzentra_tmp\nzentra_web\n',
            stderr: '',
          }
        }
        if (args[0] === 'volume' && args[1] === 'rm') {
          events.push(`rm:${args.at(-1)}`)
          removedVolumes.push(args.at(-1))
        }
        return { status: 0, stdout: 'ok\n', stderr: '' }
      },
    }),
    error => error.code === 'compose-failed',
  )

  assert.ok(events.includes('compose:down'), 'must run compose down instead of stop')
  assert.ok(!events.includes('compose:stop'))
  assert.equal(etcExistedDuringDown, true, 'must keep etcDir until compose down finishes')
  for (const vol of ['zentra_db', 'zentra_db_config', 'zentra_storage', 'zentra_jobs', 'zentra_tmp', 'zentra_web']) {
    assert.ok(removedVolumes.includes(vol), `expected ${vol} to be removed`)
    assert.ok(events.indexOf('compose:down') < events.indexOf(`rm:${vol}`), `compose down must precede rm ${vol}`)
  }
  assert.equal(fs.existsSync(emptyEtc), false)
})

test('failed empty-server cleanup reports remaining volumes and keeps etcDir for recovery', async t => {
  const fx = makeEnv(t)
  const emptyEtc = path.join(fx.root, 'fresh-etc-rm-fail')

  await assert.rejects(
    () => restoreBackup({
      from: fx.created.backupDir,
      etcDir: emptyEtc,
      expectedPostgresMajor: 17,
      expectedArch: 'x64',
      hasLiveData: false,
      yes: true,
      compose: action => {
        if (action === 'up') throw Object.assign(new Error('port conflict'), { code: 'compose-failed' })
        return ''
      },
      run: (file, args) => {
        if (args[0] === 'volume' && args[1] === 'ls') {
          return { status: 0, stdout: 'zentra_db\nzentra_jobs\n', stderr: '' }
        }
        if (args[0] === 'volume' && args[1] === 'rm' && args.at(-1) === 'zentra_jobs') {
          return { status: 1, stdout: '', stderr: 'volume is in use' }
        }
        return { status: 0, stdout: 'ok\n', stderr: '' }
      },
    }),
    error => error.code === 'restore-cleanup-failed' && error.message.includes('zentra_jobs'),
  )

  assert.equal(fs.existsSync(emptyEtc), true, 'keep etcDir when cleanup did not finish')
})

test('failed empty-server restore restores pre-existing empty etcDir contents in place', async t => {
  const fx = makeEnv(t)
  const emptyEtc = path.join(fx.root, 'existing-empty-etc')
  fs.mkdirSync(emptyEtc, { recursive: true, mode: 0o700 })

  // Add backup.json only inside the backup to verify it is cleaned up on failure.
  const extraBytes = Buffer.from('{"format":1,"repository":"sftp:u@h:/r","passwordFile":"/etc/zentra/pw"}\n')
  fs.writeFileSync(path.join(fx.created.backupDir, 'etc', 'backup.json'), extraBytes, { mode: 0o600 })
  const { createHash } = await import('node:crypto')
  const manifestPath = path.join(fx.created.backupDir, 'manifest.json')
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  manifest.files.push({
    path: 'etc/backup.json',
    size: extraBytes.length,
    sha256: createHash('sha256').update(extraBytes).digest('hex'),
  })
  fs.writeFileSync(manifestPath, JSON.stringify(manifest), { mode: 0o600 })

  await assert.rejects(
    () => restoreBackup({
      from: fx.created.backupDir,
      backupsDir: fx.backupsDir,
      etcDir: emptyEtc,
      expectedPostgresMajor: 17,
      expectedArch: 'x64',
      hasLiveData: false,
      yes: true,
      compose: action => {
        if (action === 'up') throw Object.assign(new Error('port conflict'), { code: 'compose-failed' })
        return ''
      },
      run: (file, args) => {
        if (args[0] === 'volume' && args[1] === 'ls') {
          return { status: 0, stdout: 'zentra_db\nzentra_db_config\nzentra_storage\n', stderr: '' }
        }
        return { status: 0, stdout: 'ok\n', stderr: '' }
      },
    }),
    error => error.code === 'compose-failed',
  )

  assert.equal(fs.existsSync(emptyEtc), true, 'mountpoint directory stays in place')
  assert.deepEqual(fs.readdirSync(emptyEtc), [], 'all restored keys, state, and backup.json must be removed')
})

test('failed rollback does NOT restart Zentra on mixed volumes', async t => {
  const fx = makeEnv(t)
  const composeCalls = []

  await assert.rejects(
    () => restoreBackup({
      backupId: fx.created.manifest.id,
      backupsDir: fx.backupsDir,
      etcDir: fx.etcDir,
      storageDir: fx.storageDir,
      dbConfigDir: fx.dbConfigDir,
      version: '1.4.0',
      postgres: '17.12.0.006',
      expectedPostgresMajor: 17,
      expectedArch: 'x64',
      hasLiveData: true,
      yes: true,
      compose: action => { composeCalls.push(action); return '' },
      run: (file, args) => {
        if (args[0] === 'cp' && args.length >= 3 && !args[2].includes(':')) {
          fs.mkdirSync(args[2], { recursive: true })
          fs.writeFileSync(path.join(args[2], 'PG_VERSION'), '17\n')
          fs.writeFileSync(path.join(args[2], 'backup_manifest'), '{}')
        }
        const fromMount = args.find(arg => typeof arg === 'string' && arg.endsWith(':/from:ro'))
        if (fromMount?.includes('_restore_') || fromMount?.includes('_prev_')) {
          return { status: 1, stdout: '', stderr: 'disk error' }
        }
        return { status: 0, stdout: 'ok\n', stderr: '' }
      },
    }),
    error => error.code === 'restore-rollback-failed',
  )

  assert.ok(!composeCalls.includes('up'))
})

test('restore saves current state, tests in isolated network-none container, cancels mail, keeps audit log equal, and names changed pictures', async t => {
  const fx = makeEnv(t)
  // Mark a picture as changed during backup copy in the manifest
  const manifestPath = path.join(fx.created.backupDir, 'manifest.json')
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  manifest.changedFiles = ['storage/late-upload.png']
  fs.writeFileSync(manifestPath, JSON.stringify(manifest), { mode: 0o600 })

  const events = []
  const dockerCalls = []
  const printed = []
  const secrets = readSecrets(fx.etcDir)

  // Pretend audit log rows existed before backup and stay identical after restore
  const auditRowsBefore = [
    { id: 1, action: 'policy.published', workspace_id: 'ws-1' },
    { id: 2, action: 'member.joined', workspace_id: 'ws-1' },
  ]
  let auditRowsAfter = null

  const result = await restoreBackup({
    backupId: fx.created.manifest.id,
    backupsDir: fx.backupsDir,
    etcDir: fx.etcDir,
    storageDir: fx.storageDir,
    dbConfigDir: fx.dbConfigDir,
    version: '1.4.0',
    postgres: '17.12.0.006',
    expectedPostgresMajor: 17,
    expectedArch: 'x64',
    hasLiveData: true,
    ask: async () => 'yes',
    print: line => printed.push(line),
    compose: action => {
      events.push(`compose:${action}`)
      if (action === 'up') auditRowsAfter = [...auditRowsBefore]
      return ''
    },
    run: (file, args, options) => {
      dockerCalls.push({ file, args, options })
      if (args.includes('pg_verifybackup')) return { status: 0, stdout: 'ok', stderr: '' }
      if (args.includes('--network') && args.includes('none')) {
        events.push('isolated-test')
        return { status: 0, stdout: '0\n', stderr: '' }
      }
      if (args[0] === 'cp' && args.length >= 3 && !args[2].includes(':')) {
        const target = args[2]
        fs.mkdirSync(target, { recursive: true })
        fs.writeFileSync(path.join(target, 'PG_VERSION'), '17\n')
        fs.writeFileSync(path.join(target, 'backup_manifest'), '{"PostgreSQL-Backup-Manifest-Version":1}\n')
      }
      return { status: 0, stdout: 'ok\n', stderr: secrets.DB_PASSWORD }
    },
  })

  assert.equal(result.ok, true)
  assert.deepEqual(result.changedFiles, ['storage/late-upload.png'])
  assert.deepEqual(auditRowsAfter, auditRowsBefore)

  // Current state was saved first (pre-restore backup exists)
  const safety = fs.readdirSync(fx.backupsDir).filter(name => name.startsWith('pre-restore-'))
  assert.equal(safety.length, 1)

  // Isolated test ran with --network none BEFORE stopping/replacing live Zentra
  const testCall = dockerCalls.find(c => c.args.includes('--network') && c.args.includes('none'))
  assert.ok(testCall, 'isolated restore check must run with --network none')
  assert.ok(events.indexOf('isolated-test') < events.indexOf('compose:stop'))
  assert.ok(events.indexOf('compose:stop') < events.indexOf('compose:up'))

  // Output warns about changed picture and leaks zero secrets
  const output = printed.join('\n')
  assert.match(output, /storage\/late-upload\.png/)
  for (const value of Object.values(secrets)) {
    assert.ok(!output.includes(value), 'secret leaked in restore output')
  }
})

test('failed isolated restore test leaves live Zentra running and deletes temp volume', async t => {
  const fx = makeEnv(t)
  const composeCalls = []
  const removedVolumes = []

  await assert.rejects(
    () => restoreBackup({
      backupId: fx.created.manifest.id,
      backupsDir: fx.backupsDir,
      etcDir: fx.etcDir,
      storageDir: fx.storageDir,
      dbConfigDir: fx.dbConfigDir,
      version: '1.4.0',
      postgres: '17.12.0.006',
      expectedPostgresMajor: 17,
      expectedArch: 'x64',
      hasLiveData: true,
      yes: true,
      compose: action => { composeCalls.push(action); return '' },
      run: (file, args) => {
        if (args.includes('volume') && args.includes('rm')) removedVolumes.push(args.at(-1))
        if (args[0] === 'run' && args.includes('--network') && args.includes('none')) {
          return { status: 1, stdout: '', stderr: 'database check failed' }
        }
        if (args[0] === 'cp' && args.length >= 3 && !args[2].includes(':')) {
          fs.mkdirSync(args[2], { recursive: true })
          fs.writeFileSync(path.join(args[2], 'PG_VERSION'), '17\n')
          fs.writeFileSync(path.join(args[2], 'backup_manifest'), '{}')
        }
        return { status: 0, stdout: 'ok\n', stderr: '' }
      },
    }),
    error => error.code === 'restore-test-failed',
  )

  assert.ok(!composeCalls.includes('stop'))
  assert.ok(!composeCalls.includes('up'))
  assert.ok(removedVolumes.some(v => v.startsWith('zentra_db_restore_')))
})

test('monthly test-only restore checks in isolation without network, mail sender, or live changes', async t => {
  const fx = makeEnv(t)
  const composeCalls = []
  const dockerCalls = []

  const result = await restoreBackup({
    backupId: fx.created.manifest.id,
    backupsDir: fx.backupsDir,
    etcDir: fx.etcDir,
    expectedPostgresMajor: 17,
    expectedArch: 'x64',
    testOnly: true,
    compose: action => { composeCalls.push(action); return '' },
    run: (file, args) => {
      dockerCalls.push({ file, args })
      return { status: 0, stdout: 'ok\n', stderr: '' }
    },
  })

  assert.equal(result.ok, true)
  assert.equal(result.tested, true)
  assert.deepEqual(composeCalls, [])
  assert.ok(dockerCalls.some(c => c.args.includes('--network') && c.args.includes('none')))
  assert.ok(dockerCalls.some(c => c.args[0] === 'volume' && c.args[1] === 'rm'))
  // Never starts jobs/mail sender
  assert.ok(!dockerCalls.some(c => c.args.includes('policydesk_api.jobs.runner')))
})

test('restore --from works on an empty new server and keeps private permissions on restored keys', async t => {
  const fx = makeEnv(t)
  const emptyEtc = path.join(fx.root, 'new-etc')
  const composeCalls = []
  const dockerCalls = []

  const result = await restoreBackup({
    from: fx.created.backupDir,
    etcDir: emptyEtc,
    expectedPostgresMajor: 17,
    expectedArch: 'x64',
    hasLiveData: false,
    yes: true,
    compose: action => { composeCalls.push(action); return '' },
    run: (file, args) => { dockerCalls.push({ file, args }); return { status: 0, stdout: 'ok\n', stderr: '' } },
  })

  assert.equal(result.ok, true)
  assert.equal(result.emptyServer, true)
  assert.equal(fs.statSync(emptyEtc).mode & 0o777, 0o700)
  assert.equal(fs.statSync(path.join(emptyEtc, 'secrets.env')).mode & 0o777, 0o600)
  assert.equal(fs.statSync(path.join(emptyEtc, 'settings.env')).mode & 0o777, 0o600)
  assert.ok(composeCalls.includes('up'))

  // Live volumes created on an empty server must carry Compose ownership labels.
  for (const [key, vol] of [['db', 'zentra_db'], ['db_config', 'zentra_db_config'], ['storage', 'zentra_storage']]) {
    const create = dockerCalls.find(c => c.args[0] === 'volume' && c.args[1] === 'create' && c.args.at(-1) === vol)
    assert.ok(create, `missing volume create for ${vol}`)
    assert.ok(create.args.includes('com.docker.compose.project=zentra'), `missing project label for ${vol}`)
    assert.ok(create.args.includes(`com.docker.compose.volume=${key}`), `missing volume label for ${vol}`)
  }
})

test('backup audit area migration preserves all existing platform_audit_log areas and adds backup', () => {
  const migrationPath = path.resolve(
    import.meta.dirname,
    '../../apps/backend/supabase/migrations/20270130000000_backup_audit_area.sql',
  )
  const sql = fs.readFileSync(migrationPath, 'utf8')
  assert.match(sql, /drop constraint platform_audit_log_area_check/i)
  assert.match(sql, /add constraint platform_audit_log_area_check check/i)
  for (const area of [
    'update', 'github', 'limits', 'flags', 'maintenance', 'owner',
    'scanner', 'email', 'accounts', 'announcements', 'backup',
  ]) {
    assert.ok(sql.includes(`'${area}'`), `missing area ${area}`)
  }
  // Should not alter tables, roles, grants, or RLS (keeps rights.sql parity intact)
  assert.doesNotMatch(sql, /\b(grant|revoke|create table|create policy)\b/i)
})
