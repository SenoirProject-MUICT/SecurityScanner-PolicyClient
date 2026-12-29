import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { folder } from './fixtures.mjs'
import { ensureSecrets, readSecrets, writeSettings } from './config.mjs'
import {
  BACKUP_WARNING_HOURS,
  RETENTION,
  createBackup,
  evaluateBackupHealth,
  finalizeBackupRun,
  formatBackupWarnings,
  pruneBackups,
  readOffsiteConfig,
  runResticBackup,
  serializeManifest,
  verifyBackup,
  writeOffsiteConfig,
} from './backup.mjs'

const refused = code => error => error.code === code

function makeServerFixture(t) {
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
  fs.writeFileSync(path.join(storageDir, 'logo.png'), Buffer.from('png-logo-bytes'))
  fs.writeFileSync(path.join(storageDir, 'avatar.png'), Buffer.from('png-avatar-bytes'))
  fs.writeFileSync(path.join(dbConfigDir, 'custom.conf'), 'max_connections = 50\n')
  return { root, etcDir, backupsDir, storageDir, dbConfigDir }
}

function fakeDocker({ failVerify = false, secretToLeak = '', onDbCopy } = {}) {
  const calls = []
  const run = (file, args, options) => {
    calls.push({ file, args, options })
    if (args.includes('pg_basebackup')) {
      const destIndex = args.indexOf('-D')
      const dest = destIndex >= 0 ? args[destIndex + 1] : null
      if (dest && options?.hostCopyDir) {
        fs.mkdirSync(options.hostCopyDir, { recursive: true })
      }
      if (onDbCopy) onDbCopy(args)
      return { status: 0, stdout: '', stderr: secretToLeak }
    }
    if (args.includes('pg_verifybackup')) {
      if (failVerify) return { status: 1, stdout: '', stderr: 'manifest mismatch ' + secretToLeak }
      return { status: 0, stdout: 'backup successfully verified\n', stderr: '' }
    }
    if (args[0] === 'cp' && args.length >= 3) {
      // Simulate copying pg_basebackup output out of container to host staging dir
      const target = args[2]
      fs.mkdirSync(target, { recursive: true })
      fs.writeFileSync(path.join(target, 'PG_VERSION'), '17\n')
      fs.writeFileSync(path.join(target, 'backup_manifest'), '{"PostgreSQL-Backup-Manifest-Version":1}\n')
      return { status: 0, stdout: '', stderr: '' }
    }
    if (args[0] === 'volume' && args[1] === 'inspect') {
      const name = args.at(-1)
      return { status: 0, stdout: JSON.stringify({ Name: name }), stderr: '' }
    }
    return { status: 0, stdout: '', stderr: '' }
  }
  return { run, calls }
}

test('createBackup writes manifest with checksums, private 0700/0600 permissions, and no leaked secrets', t => {
  const fx = makeServerFixture(t)
  const secrets = readSecrets(fx.etcDir)
  const { run, calls } = fakeDocker({ secretToLeak: secrets.DB_PASSWORD })
  const printed = []
  const result = createBackup({
    etcDir: fx.etcDir,
    backupsDir: fx.backupsDir,
    storageDir: fx.storageDir,
    dbConfigDir: fx.dbConfigDir,
    version: '1.4.0',
    postgres: '17.12.0.006',
    arch: 'x64',
    kind: 'daily',
    paused: false,
    now: new Date('2026-12-29T01:30:00Z'),
    run,
    print: line => printed.push(line),
  })

  assert.equal(result.ok, true)
  assert.equal(result.manifest.format, 1)
  assert.equal(result.manifest.kind, 'daily')
  assert.equal(result.manifest.version, '1.4.0')
  assert.equal(result.manifest.postgresMajor, 17)
  assert.equal(result.manifest.arch, 'x64')
  assert.equal(result.manifest.paused, false)
  assert.equal(result.manifest.verified.pgVerifyBackup, true)
  assert.equal(result.manifest.verified.checksums, true)
  assert.ok(result.manifest.files.length >= 4)

  // Permissions: backup root and backup folder 0700, manifest & copied files 0600
  assert.equal(fs.statSync(fx.backupsDir).mode & 0o777, 0o700)
  assert.equal(fs.statSync(result.backupDir).mode & 0o777, 0o700)
  assert.equal(fs.statSync(path.join(result.backupDir, 'manifest.json')).mode & 0o777, 0o600)
  for (const entry of result.manifest.files) {
    const filePath = path.join(result.backupDir, entry.path)
    assert.equal(fs.statSync(filePath).mode & 0o777, 0o600, entry.path)
  }

  // Staging folder cleaned up
  const entries = fs.readdirSync(fx.backupsDir)
  assert.ok(!entries.some(name => name.startsWith('.staging-')))

  // No secrets leaked in printed output or manifest metadata
  const combined = printed.join('\n') + '\n' + JSON.stringify(result.manifest)
  for (const value of Object.values(secrets)) {
    assert.ok(!combined.includes(value), 'secret leaked in backup output/manifest')
  }

  // Ensure docker ran pg_basebackup and pg_verifybackup without a shell
  assert.ok(calls.some(c => c.args.includes('pg_basebackup')))
  assert.ok(calls.some(c => c.args.includes('pg_verifybackup')))
  for (const c of calls) assert.equal(c.options?.shell, undefined)

  // Verify passes cleanly
  const check = verifyBackup({
    backupDir: result.backupDir,
    expectedPostgresMajor: 17,
    expectedArch: 'x64',
  })
  assert.equal(check.ok, true)
})

test('createBackup refuses and removes staging when pg_verifybackup fails', t => {
  const fx = makeServerFixture(t)
  const secrets = readSecrets(fx.etcDir)
  const { run } = fakeDocker({ failVerify: true, secretToLeak: secrets.SERVICE_ROLE_KEY })

  assert.throws(
    () => createBackup({
      etcDir: fx.etcDir,
      backupsDir: fx.backupsDir,
      storageDir: fx.storageDir,
      dbConfigDir: fx.dbConfigDir,
      version: '1.4.0',
      postgres: '17.12.0.006',
      arch: 'x64',
      kind: 'daily',
      now: new Date('2026-12-29T01:30:00Z'),
      run,
    }),
    error => {
      assert.equal(error.code, 'backup-verify-failed')
      assert.ok(!error.message.includes(secrets.SERVICE_ROLE_KEY))
      return true
    },
  )

  const entries = fs.readdirSync(fx.backupsDir)
  assert.deepEqual(entries, [])
})

test('picture changed or deleted during live copy is handled cleanly and named in manifest', t => {
  const fx = makeServerFixture(t)
  const { run } = fakeDocker()
  let seenAvatar = false

  // Hook readFileSync to mutate one picture mid-copy and remove another before copy
  const hooks = {
    beforeReadFile(relPath, absPath) {
      if (relPath === 'storage/avatar.png' && !seenAvatar) {
        seenAvatar = true
        // Simulate a concurrent replacement during read
        return () => fs.writeFileSync(absPath, Buffer.from('avatar-replaced-mid-copy'))
      }
      if (relPath === 'storage/logo.png') {
        fs.unlinkSync(absPath)
      }
      return undefined
    },
  }

  const result = createBackup({
    etcDir: fx.etcDir,
    backupsDir: fx.backupsDir,
    storageDir: fx.storageDir,
    dbConfigDir: fx.dbConfigDir,
    version: '1.4.0',
    postgres: '17.12.0.006',
    arch: 'x64',
    kind: 'daily',
    paused: false,
    now: new Date('2026-12-29T01:30:00Z'),
    run,
    hooks,
  })

  assert.equal(result.ok, true)
  assert.deepEqual(result.manifest.changedFiles.sort(), ['storage/avatar.png', 'storage/logo.png'])
  assert.ok(result.manifest.warnings.some(w => /picture|file/i.test(w)))

  // Manifest checksums still match every file that WAS written into the backup
  const check = verifyBackup({ backupDir: result.backupDir, expectedPostgresMajor: 17, expectedArch: 'x64' })
  assert.equal(check.ok, true)
  assert.deepEqual(check.manifest.changedFiles.sort(), ['storage/avatar.png', 'storage/logo.png'])
})

test('verifyBackup refuses tampered, missing, extra, symlinked, traversal, and incompatible backups', t => {
  const fx = makeServerFixture(t)
  const { run } = fakeDocker()
  const { backupDir } = createBackup({
    etcDir: fx.etcDir,
    backupsDir: fx.backupsDir,
    storageDir: fx.storageDir,
    dbConfigDir: fx.dbConfigDir,
    version: '1.4.0',
    postgres: '17.12.0.006',
    arch: 'x64',
    kind: 'daily',
    now: new Date('2026-12-29T01:30:00Z'),
    run,
  })

  // Incompatible Zentra release, postgres major, or arch
  assert.throws(
    () => verifyBackup({ backupDir, expectedVersion: '1.3.0', expectedPostgresMajor: 17, expectedArch: 'x64' }),
    refused('incompatible-backup'),
  )
  assert.throws(
    () => verifyBackup({ backupDir, expectedPostgresMajor: 16, expectedArch: 'x64' }),
    refused('incompatible-backup'),
  )
  assert.throws(
    () => verifyBackup({ backupDir, expectedPostgresMajor: 17, expectedArch: 'arm64' }),
    refused('incompatible-backup'),
  )

  // Tampered file byte
  const logoBackup = path.join(backupDir, 'storage/logo.png')
  fs.writeFileSync(logoBackup, Buffer.from('tampered-bytes!!'))
  assert.throws(
    () => verifyBackup({ backupDir, expectedPostgresMajor: 17, expectedArch: 'x64' }),
    refused('damaged-backup'),
  )
  fs.writeFileSync(logoBackup, Buffer.from('png-logo-bytes'))

  // Extra unexpected file in backup directory
  const extraFile = path.join(backupDir, 'storage/injected.png')
  fs.writeFileSync(extraFile, 'evil')
  assert.throws(
    () => verifyBackup({ backupDir, expectedPostgresMajor: 17, expectedArch: 'x64' }),
    refused('damaged-backup'),
  )
  fs.unlinkSync(extraFile)

  // Missing file
  fs.unlinkSync(logoBackup)
  assert.throws(
    () => verifyBackup({ backupDir, expectedPostgresMajor: 17, expectedArch: 'x64' }),
    refused('damaged-backup'),
  )

  // Symlink replacing a file
  fs.symlinkSync('/etc/passwd', logoBackup)
  assert.throws(
    () => verifyBackup({ backupDir, expectedPostgresMajor: 17, expectedArch: 'x64' }),
    refused('damaged-backup'),
  )
  fs.unlinkSync(logoBackup)
  fs.writeFileSync(logoBackup, Buffer.from('png-logo-bytes'))

  // Path traversal in manifest
  const manifestPath = path.join(backupDir, 'manifest.json')
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  manifest.files.push({ path: '../escape', size: 1, sha256: createHash('sha256').update('x').digest('hex') })
  fs.writeFileSync(manifestPath, JSON.stringify(manifest), { mode: 0o600 })
  assert.throws(
    () => verifyBackup({ backupDir, expectedPostgresMajor: 17, expectedArch: 'x64' }),
    refused('damaged-backup'),
  )
})

test('pruneBackups keeps 7 daily, 4 weekly, 3 pre-update, and keeps manual/safety backups', t => {
  const backupsDir = folder(t)
  const make = (id, kind, iso) => {
    const dir = path.join(backupsDir, id)
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
      format: 1,
      id,
      kind,
      createdAt: iso,
      version: '1.4.0',
      postgres: '17.12.0.006',
      postgresMajor: 17,
      arch: 'x64',
      paused: kind === 'pre-update',
      offsite: false,
      changedFiles: [],
      warnings: [],
      verified: { pgVerifyBackup: true, checksums: true },
      files: [],
    }), { mode: 0o600 })
  }

  // 10 consecutive daily backups
  for (let day = 1; day <= 10; day++) {
    make(`daily-${day}`, 'daily', `2026-12-${String(day).padStart(2, '0')}T01:30:00Z`)
  }
  // 6 weekly backups across 6 distinct weeks
  for (let w = 1; w <= 6; w++) {
    const date = new Date(Date.UTC(2026, 9, 5 + (w - 1) * 7, 1, 30, 0))
    make(`weekly-${w}`, 'weekly', date.toISOString())
  }
  // 5 pre-update backups
  for (let u = 1; u <= 5; u++) {
    make(`pre-update-${u}`, 'pre-update', `2026-12-${String(u + 10).padStart(2, '0')}T12:00:00Z`)
  }
  // Manual & pre-restore safety backups
  make('manual-1', 'manual', '2026-08-01T09:00:00Z')
  make('safety-1', 'pre-restore', '2026-12-20T09:00:00Z')

  const pruned = pruneBackups({ backupsDir, retention: RETENTION })
  const remaining = new Set(fs.readdirSync(backupsDir))

  // Daily: newest 7 kept (4..10), oldest 3 removed (1..3)
  for (let day = 4; day <= 10; day++) assert.ok(remaining.has(`daily-${day}`), `daily-${day}`)
  for (let day = 1; day <= 3; day++) assert.ok(!remaining.has(`daily-${day}`), `daily-${day} should be pruned`)

  // Weekly: newest 4 distinct weeks kept (3..6), oldest 2 removed (1..2)
  for (let w = 3; w <= 6; w++) assert.ok(remaining.has(`weekly-${w}`), `weekly-${w}`)
  for (let w = 1; w <= 2; w++) assert.ok(!remaining.has(`weekly-${w}`), `weekly-${w} should be pruned`)

  // Pre-update: newest 3 kept (3..5), oldest 2 removed (1..2)
  for (let u = 3; u <= 5; u++) assert.ok(remaining.has(`pre-update-${u}`), `pre-update-${u}`)
  for (let u = 1; u <= 2; u++) assert.ok(!remaining.has(`pre-update-${u}`), `pre-update-${u} should be pruned`)

  // Manual and safety kept
  assert.ok(remaining.has('manual-1'))
  assert.ok(remaining.has('safety-1'))
  assert.equal(pruned.removed.length, 7)
})

test('evaluateBackupHealth warns when backup is older than 2 days or only on this server', () => {
  const now = new Date('2026-12-29T10:00:00Z')
  assert.equal(BACKUP_WARNING_HOURS, 48)

  const none = evaluateBackupHealth({ backups: [], offsiteConfig: null, now })
  assert.equal(none.ok, false)
  assert.ok(none.warnings.some(w => /no good backup/i.test(w)))
  assert.ok(none.warnings.some(w => /only on this server/i.test(w)))

  const staleLocal = evaluateBackupHealth({
    backups: [{ id: 'b1', createdAt: '2026-12-27T08:00:00Z', offsite: false, valid: true }],
    offsiteConfig: null,
    now,
  })
  assert.equal(staleLocal.ok, false)
  assert.ok(staleLocal.warnings.some(w => /older than 2 days/i.test(w)))
  assert.ok(staleLocal.warnings.some(w => /only on this server/i.test(w)))
  assert.match(formatBackupWarnings(staleLocal), /older than 2 days/i)

  const freshOffsite = evaluateBackupHealth({
    backups: [{ id: 'b2', createdAt: '2026-12-29T01:30:00Z', offsite: true, valid: true }],
    offsiteConfig: { repository: 'sftp:backup@host:/zentra', passwordFile: '/etc/zentra/restic-password' },
    now,
  })
  assert.equal(freshOffsite.ok, true)
  assert.deepEqual(freshOffsite.warnings, [])
})

test('restic offsite config enforces accessible repo, private password and SSH files, and env-only creds', t => {
  const fx = makeServerFixture(t)
  const pwFile = path.join(fx.etcDir, 'restic-password')
  const sshKeyFile = path.join(fx.etcDir, 'id_ed25519')
  const knownHostsFile = path.join(fx.etcDir, 'known_hosts')
  fs.writeFileSync(pwFile, 'super-secret-restic-pass\n', { mode: 0o644 })
  fs.writeFileSync(sshKeyFile, 'fake-private-key\n', { mode: 0o644 })
  fs.writeFileSync(knownHostsFile, 'backup.example ssh-ed25519 AAAAC3\n', { mode: 0o644 })

  // Unmounted host local repository is rejected
  fs.chmodSync(pwFile, 0o600)
  assert.throws(
    () => writeOffsiteConfig(fx.etcDir, {
      repository: '/mnt/offsite',
      passwordFile: pwFile,
      allowedLocalRoots: ['/var/lib/zentra'],
    }),
    refused('bad-offsite'),
  )
  // Repositories inside etcDir or backupsDir are rejected so backups never copy themselves
  assert.throws(
    () => writeOffsiteConfig(fx.etcDir, {
      repository: path.join(fx.etcDir, 'repo'),
      passwordFile: pwFile,
      backupsDir: fx.backupsDir,
    }),
    refused('bad-offsite'),
  )
  assert.throws(
    () => writeOffsiteConfig(fx.etcDir, {
      repository: path.join(fx.backupsDir, 'repo'),
      passwordFile: pwFile,
      backupsDir: fx.backupsDir,
    }),
    refused('bad-offsite'),
  )
  // Separate local folder outside etcDir and backupsDir is accepted
  const localRepo = path.join(fx.root, 'restic-repo')
  writeOffsiteConfig(fx.etcDir, { repository: localRepo, passwordFile: pwFile, backupsDir: fx.backupsDir })
  assert.equal(readOffsiteConfig(fx.etcDir, { backupsDir: fx.backupsDir }).repository, localRepo)

  // Password file permissions checked
  fs.chmodSync(pwFile, 0o644)
  assert.throws(
    () => writeOffsiteConfig(fx.etcDir, { repository: 'sftp:user@backup.example:/srv/zentra', passwordFile: pwFile, sshKeyFile, knownHostsFile }),
    refused('insecure-password-file'),
  )
  fs.chmodSync(pwFile, 0o600)

  // SFTP requires dedicated ssh key and known_hosts files
  assert.throws(
    () => writeOffsiteConfig(fx.etcDir, { repository: 'sftp:user@backup.example:/srv/zentra', passwordFile: pwFile }),
    refused('bad-offsite'),
  )
  assert.throws(
    () => writeOffsiteConfig(fx.etcDir, { repository: 'sftp:user@backup.example:/srv/zentra', passwordFile: pwFile, sshKeyFile, knownHostsFile }),
    refused('insecure-ssh-file'),
  )

  fs.chmodSync(sshKeyFile, 0o600)
  writeOffsiteConfig(fx.etcDir, { repository: 'sftp:user@backup.example:/srv/zentra', passwordFile: pwFile, sshKeyFile, knownHostsFile })
  const cfg = readOffsiteConfig(fx.etcDir)
  assert.equal(cfg.repository, 'sftp:user@backup.example:/srv/zentra')
  assert.equal(fs.statSync(path.join(fx.etcDir, 'backup.json')).mode & 0o777, 0o600)

  const seen = []
  const run = (file, args, options) => {
    seen.push({ file, args, options })
    return { status: 0, stdout: 'snapshot abc123 saved\n', stderr: '' }
  }
  const result = runResticBackup({
    etcDir: fx.etcDir,
    backupDir: path.join(fx.root, 'sample-backup'),
    run,
  })
  assert.equal(result.ok, true)
  assert.equal(seen[0].file, 'restic')
  assert.equal(seen[0].options.env.RESTIC_PASSWORD_FILE, pwFile)
  assert.equal(seen[0].options.env.RESTIC_REPOSITORY, cfg.repository)
  assert.ok(!seen[0].args.join(' ').includes('super-secret-restic-pass'))
  const sftpArg = seen[0].args.find(arg => arg.startsWith('sftp.args='))
  assert.ok(sftpArg, 'must pass dedicated sftp.args')
  assert.ok(sftpArg.includes(`-i ${sshKeyFile}`))
  assert.ok(sftpArg.includes(`UserKnownHostsFile=${knownHostsFile}`))
  assert.ok(sftpArg.includes('StrictHostKeyChecking=yes'))
  assert.ok(sftpArg.includes('BatchMode=yes'))
  assert.equal(seen[0].options.shell, undefined)

  // Tools Dockerfile must package restic and openssh-client for SFTP offsite backups.
  const dockerfile = fs.readFileSync(path.resolve(import.meta.dirname, './Dockerfile'), 'utf8')
  assert.match(dockerfile, /apt-get install[^\n]*\brestic\b/)
  assert.match(dockerfile, /apt-get install[^\n]*\bopenssh-client\b/)
  assert.match(dockerfile, /restic version/)
})

test('pruneBackups selects weekly representatives from daily backups when no explicit weekly backups exist', t => {
  const backupsDir = folder(t)
  for (let i = 0; i < 35; i++) {
    const date = new Date(Date.UTC(2026, 10, 25 + i, 1, 30, 0))
    const id = `daily-${String(i + 1).padStart(2, '0')}`
    const dir = path.join(backupsDir, id)
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
      format: 1,
      id,
      kind: 'daily',
      createdAt: date.toISOString(),
      version: '1.4.0',
      postgres: '17.12.0.006',
      postgresMajor: 17,
      arch: 'x64',
      paused: false,
      offsite: false,
      changedFiles: [],
      warnings: [],
      verified: { pgVerifyBackup: true, checksums: true },
      files: [],
    }), { mode: 0o600 })
  }

  const pruned = pruneBackups({ backupsDir, retention: RETENTION })
  // 7 newest daily backups + weekly representatives across 4 distinct ISO weeks (> 7 kept total).
  assert.ok(pruned.kept.includes('daily-35'))
  assert.ok(pruned.kept.includes('daily-29'))
  assert.ok(pruned.kept.length >= 9 && pruned.kept.length <= 11, `kept=${pruned.kept.length}`)
  assert.ok(pruned.removed.length >= 24)
})

test('finalizeBackupRun prunes local backups even when offsite upload fails', () => {
  let pruned = false
  assert.throws(
    () => finalizeBackupRun({
      etcDir: '/etc/zentra',
      backupsDir: '/var/lib/zentra/backups',
      backupDir: '/var/lib/zentra/backups/daily-1',
      manifest: { offsite: false },
      kind: 'daily',
      readOffsite: () => ({ repository: 'sftp:u@h:/r', passwordFile: '/etc/zentra/pw' }),
      uploadOffsite: () => { throw Object.assign(new Error('network down'), { code: 'offsite-failed' }) },
      prune: () => { pruned = true },
    }),
    error => error.code === 'offsite-failed',
  )
  assert.equal(pruned, true)
})

test('finalizeBackupRun keeps local-only warning for local restic paths and sets offsite only for remotes', t => {
  const backupsDir = folder(t)
  const localDir = path.join(backupsDir, 'b-local')
  const remoteDir = path.join(backupsDir, 'b-remote')
  fs.mkdirSync(localDir, { recursive: true })
  fs.mkdirSync(remoteDir, { recursive: true })

  const localMessages = []
  const localManifest = { id: 'b-local', offsite: false }
  finalizeBackupRun({
    etcDir: '/etc/zentra',
    backupsDir,
    backupDir: localDir,
    manifest: localManifest,
    kind: 'daily',
    readOffsite: () => ({ repository: '/var/lib/zentra/restic-repo', passwordFile: '/etc/zentra/pw' }),
    uploadOffsite: () => ({ ok: true }),
    prune: () => {},
    print: line => localMessages.push(line),
  })
  assert.equal(localManifest.offsite, false)
  assert.equal(localManifest.localRestic, true)
  assert.match(localMessages.join('\n'), /only on this server/i)
  const localHealth = evaluateBackupHealth({
    backups: [{ id: 'b-local', createdAt: '2026-12-29T01:30:00Z', offsite: localManifest.offsite, valid: true }],
    offsiteConfig: { repository: '/var/lib/zentra/restic-repo', passwordFile: '/etc/zentra/pw' },
    now: new Date('2026-12-29T02:00:00Z'),
  })
  assert.equal(localHealth.ok, false)
  assert.ok(localHealth.warnings.some(w => /only on this server/i.test(w)))

  const remoteMessages = []
  const remoteManifest = { id: 'b-remote', offsite: false }
  finalizeBackupRun({
    etcDir: '/etc/zentra',
    backupsDir,
    backupDir: remoteDir,
    manifest: remoteManifest,
    kind: 'daily',
    readOffsite: () => ({ repository: 'sftp:u@h:/r', passwordFile: '/etc/zentra/pw' }),
    uploadOffsite: () => ({ ok: true }),
    prune: () => {},
    print: line => remoteMessages.push(line),
  })
  assert.equal(remoteManifest.offsite, true)
  assert.match(remoteMessages.join('\n'), /Off-server copy saved/i)
})

test('serializeManifest and finalizeBackupRun enforce the manifest size limit before writing', t => {
  assert.throws(
    () => serializeManifest({ id: 'big', files: [{ path: 'storage/a.png', size: 1, sha256: 'a'.repeat(64) }] }, 20),
    refused('backup-manifest-too-large'),
  )
  const backupsDir = folder(t)
  const backupDir = path.join(backupsDir, 'b-big')
  fs.mkdirSync(backupDir, { recursive: true })
  const manifestPath = path.join(backupDir, 'manifest.json')
  fs.writeFileSync(manifestPath, '{"ok":true}\n', { mode: 0o600 })
  assert.throws(
    () => finalizeBackupRun({
      etcDir: '/etc/zentra',
      backupsDir,
      backupDir,
      manifest: { id: 'b-big', offsite: false, files: [{ path: 'storage/a.png', size: 1, sha256: 'a'.repeat(64) }] },
      kind: 'daily',
      maxManifestBytes: 30,
      readOffsite: () => ({ repository: 'sftp:u@h:/r', passwordFile: '/etc/zentra/pw' }),
      uploadOffsite: () => ({ ok: true }),
      prune: () => {},
    }),
    refused('backup-manifest-too-large'),
  )
  assert.equal(fs.readFileSync(manifestPath, 'utf8'), '{"ok":true}\n')
})

test('pruneBackups skips symlinked and oversized manifests without throwing', t => {
  const backupsDir = folder(t)
  const goodDir = path.join(backupsDir, 'daily-good')
  fs.mkdirSync(goodDir, { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(goodDir, 'manifest.json'), JSON.stringify({
    format: 1,
    id: 'daily-good',
    kind: 'daily',
    createdAt: '2026-12-28T01:30:00Z',
    version: '1.4.0',
    postgres: '17.12.0.006',
    postgresMajor: 17,
    arch: 'x64',
    paused: false,
    offsite: false,
    changedFiles: [],
    warnings: [],
    verified: { pgVerifyBackup: true, checksums: true },
    files: [],
  }), { mode: 0o600 })

  const symlinkDir = path.join(backupsDir, 'daily-symlink')
  fs.mkdirSync(symlinkDir, { recursive: true, mode: 0o700 })
  fs.symlinkSync('/etc/passwd', path.join(symlinkDir, 'manifest.json'))

  const hugeDir = path.join(backupsDir, 'daily-huge')
  fs.mkdirSync(hugeDir, { recursive: true, mode: 0o700 })
  const hugeFd = fs.openSync(path.join(hugeDir, 'manifest.json'), 'w', 0o600)
  fs.ftruncateSync(hugeFd, 65 * 1024 * 1024)
  fs.closeSync(hugeFd)

  const pruned = pruneBackups({ backupsDir, retention: RETENTION })
  assert.deepEqual(pruned.kept, ['daily-good'])
  assert.deepEqual(pruned.removed, [])
  assert.ok(fs.existsSync(symlinkDir))
  assert.ok(fs.existsSync(hugeDir))
})
