import { randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { readSecrets } from './config.mjs'
import { fail, readFile } from './release.mjs'
import { prepareDirectory, writeAtomic } from './state.mjs'
import { cleanEnv } from './verify.mjs'
import {
  BACKUP_STATUS_FILE,
  DEFAULT_BACKUP_DIR,
  createBackup,
  parsePostgresMajor,
  readBackupStatus,
  redactText,
  validateManifest,
  verifyBackup,
  writeBackupStatus,
} from './backup.mjs'

const MAX_MANIFEST_BYTES = 64 * 1024 * 1024
const DB_IMAGE = 'public.ecr.aws/supabase/postgres:17.12.0.006@sha256:1fe65f6411963e7aee04b9bbf4dbec784879cf179e447ca54b040454bb01e6a7'
const LIVE_VOLUMES = Object.freeze([
  ['db', 'zentra_db'],
  ['db_config', 'zentra_db_config'],
  ['storage', 'zentra_storage'],
])
const PROJECT_VOLUMES = Object.freeze([
  'zentra_db',
  'zentra_db_config',
  'zentra_storage',
  'zentra_jobs',
  'zentra_tmp',
  'zentra_web',
])

// Post-restore cleanup (Section 9.3 & 9.4):
// - Preserves public.feature_flags (the registration setting stays as it was in the backup).
// - Preserves public.workspace_audit_log and all existing public.platform_audit_log rows.
// - Cancels ALL queued/sending emails (all purposes) so no stale mail is sent after restore.
// - Cancels queued/sending Slack & Discord deliveries in public.notification_channel_deliveries
//   and clears their leases so restored messages cannot be replayed.
// - Ends open invite, email confirmation, password reset, and registration links plus sessions.
// - Records the restore event in public.platform_audit_log under area = 'backup'.
export const RESTORE_CLEANUP_SQL = `do $$
declare
  v_job uuid;
begin
  if to_regclass('public.email_outbox') is not null then
    for v_job in
      select id from public.email_outbox
      where state in ('queued', 'sending')
      for update
    loop
      perform public.close_email(v_job, 'cancelled', 'restored');
    end loop;
  end if;
  if to_regclass('public.notification_channel_deliveries') is not null then
    update public.notification_channel_deliveries
    set state = 'cancelled',
        lease_token = null,
        lease_expires_at = null,
        finished_at = now(),
        last_error_code = 'restored',
        last_error_detail = null
    where state in ('queued', 'sending');
  end if;
  if to_regclass('public.workspace_email_invites') is not null then
    update public.workspace_email_invites
    set cancelled_at = now()
    where cancelled_at is null and consumed_at is null;
  end if;
  if to_regclass('zentra_proofs.accounts') is not null then
    delete from zentra_proofs.accounts
    where verified_at is null;
  end if;
  if to_regclass('zentra_proofs.resets') is not null then
    delete from zentra_proofs.resets;
  end if;
  if to_regclass('zentra_joins.email_proofs') is not null then
    delete from zentra_joins.email_proofs
    where consumed_at is null;
  end if;
  if to_regclass('auth.sessions') is not null then
    delete from auth.sessions;
  end if;
  if to_regclass('public.platform_audit_log') is not null then
    insert into public.platform_audit_log (actor_id, actor_name, area, action, after)
    values (null, 'Zentra server', 'backup', 'backup.restored', jsonb_build_object('source', 'restore'));
  end if;
end $$;`

const ISOLATED_VERIFY_SQL = `
select count(*) from public.email_outbox where state in ('queued', 'sending');
`

// Run inside an isolated --network none container with zero nested quoting traps.
export const ISOLATED_DB_SCRIPT = [
  'set -eu',
  'chown -R postgres:postgres /var/lib/postgresql/data',
  'chmod 0700 /var/lib/postgresql/data',
  'for d in /usr/lib/postgresql/*/bin; do [ -d "$d" ] && PATH="$d:$PATH"; done',
  'export PATH',
  "su -s /bin/sh postgres -c 'pg_ctl -D /var/lib/postgresql/data -w start' >/dev/null",
  'status=0',
  "su -s /bin/sh postgres -c 'psql -XAt -v ON_ERROR_STOP=1 -d postgres' || status=$?",
  "su -s /bin/sh postgres -c 'pg_ctl -D /var/lib/postgresql/data -m fast -w stop' >/dev/null 2>&1 || true",
  'exit "$status"',
].join('\n')

function loadSecretsFromDir(dir) {
  try {
    return readSecrets(dir) ?? {}
  } catch {
    return {}
  }
}

function runDocker(args, { run = spawnSync, secrets = {}, code = 'restore-failed', message = 'Restore command failed.' } = {}) {
  const result = run('docker', args, {
    env: { ...cleanEnv, DOCKER_HOST: 'unix:///var/run/docker.sock' },
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  })
  if (result.status !== 0 || result.error) {
    const detail = redactText(result.stderr || result.stdout || '', secrets).trim()
    fail(code, detail ? `${message} (${detail.slice(0, 200)})` : message)
  }
  return result
}

export function listBackups({ backupsDir = DEFAULT_BACKUP_DIR } = {}) {
  if (!fs.existsSync(backupsDir)) return []
  const items = []
  for (const name of fs.readdirSync(backupsDir)) {
    if (name === BACKUP_STATUS_FILE || name.startsWith('.staging-') || name.startsWith('.restore-rollback-')) continue
    const dir = path.join(backupsDir, name)
    let stat
    try { stat = fs.lstatSync(dir) } catch { continue }
    if (!stat.isDirectory() || stat.isSymbolicLink()) continue
    try {
      const bytes = readFile(path.join(dir, 'manifest.json'), MAX_MANIFEST_BYTES, 'damaged-backup')
      if (!bytes) {
        items.push({ id: name, dir, valid: false, error: 'Missing manifest.' })
        continue
      }
      const manifest = validateManifest(JSON.parse(bytes.toString()))
      items.push({
        id: manifest.id,
        dir,
        valid: true,
        kind: manifest.kind,
        createdAt: manifest.createdAt,
        version: manifest.version,
        postgres: manifest.postgres,
        postgresMajor: manifest.postgresMajor,
        arch: manifest.arch,
        paused: Boolean(manifest.paused),
        offsite: Boolean(manifest.offsite),
        changedFiles: Array.isArray(manifest.changedFiles) ? manifest.changedFiles : [],
        warnings: Array.isArray(manifest.warnings) ? manifest.warnings : [],
      })
    } catch {
      items.push({ id: name, dir, valid: false, error: 'Unreadable manifest.' })
    }
  }
  return items.sort((a, b) => {
    if (a.valid !== b.valid) return a.valid ? -1 : 1
    if (!a.valid) return a.id.localeCompare(b.id)
    return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  })
}

export function formatBackupList(items) {
  if (!items.length) return 'No backups found.'
  return items.map(item => {
    if (!item.valid) return `  ${item.id}  (damaged: ${item.error})`
    const where = item.offsite ? 'server + off-server' : 'this server only'
    const changed = item.changedFiles.length ? `  [${item.changedFiles.length} file(s) changed during copy]` : ''
    return `  ${item.id}  ${item.kind}  ${item.createdAt}  v${item.version}  (${where})${changed}`
  }).join('\n')
}

const EXCLUDED_ETC_FILES = new Set(['update.json'])

function copyEtcTree({ sourceDir, targetDir }) {
  if (!fs.existsSync(sourceDir)) return
  prepareDirectory(targetDir, 0o700)
  const stack = ['']
  while (stack.length) {
    const rel = stack.pop()
    const srcDir = rel ? path.join(sourceDir, rel) : sourceDir
    for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      if (EXCLUDED_ETC_FILES.has(childRel)) continue
      const srcPath = path.join(sourceDir, childRel)
      const destPath = path.join(targetDir, childRel)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        prepareDirectory(destPath, childRel === 'certs' ? 0o750 : 0o700)
        stack.push(childRel)
      } else if (entry.isFile()) {
        const mode = childRel.startsWith('certs/') ? 0o640 : 0o600
        writeAtomic(destPath, fs.readFileSync(srcPath), { mode })
      }
    }
  }
}

function listRelativeEntries(rootDir) {
  const files = new Set()
  const dirs = new Set()
  if (!fs.existsSync(rootDir)) return { files, dirs }
  const stack = ['']
  while (stack.length) {
    const rel = stack.pop()
    const abs = rel ? path.join(rootDir, rel) : rootDir
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory() && !entry.isSymbolicLink()) {
        dirs.add(childRel)
        stack.push(childRel)
      } else {
        files.add(childRel)
      }
    }
  }
  return { files, dirs }
}

// Restores snapshotDir into targetDir and removes files/dirs introduced after the snapshot.
function reconcileEtcTree({ snapshotDir, targetDir }) {
  copyEtcTree({ sourceDir: snapshotDir, targetDir })
  if (!fs.existsSync(targetDir)) return
  const expected = listRelativeEntries(snapshotDir)
  const actual = listRelativeEntries(targetDir)
  for (const rel of actual.files) {
    if (EXCLUDED_ETC_FILES.has(rel)) continue
    if (!expected.files.has(rel)) {
      fs.rmSync(path.join(targetDir, rel), { force: true })
    }
  }
  const extraDirs = [...actual.dirs]
    .filter(rel => !expected.dirs.has(rel))
    .sort((a, b) => b.split('/').length - a.split('/').length)
  for (const rel of extraDirs) {
    fs.rmSync(path.join(targetDir, rel), { recursive: true, force: true })
  }
}

function copyTreeToVolume({ sourceDir, volumeName, run, secrets, postgresImage = DB_IMAGE }) {
  if (!fs.existsSync(sourceDir)) return
  const helper = `zentra-copy-${randomBytes(4).toString('hex')}`
  try {
    runDocker(['create', '--name', helper, '--network', 'none', '-v', `${volumeName}:/target`, postgresImage, 'true'], {
      run, secrets, code: 'restore-volume-failed', message: 'Could not prepare the restore volume.',
    })
    runDocker(['cp', `${sourceDir}/.`, `${helper}:/target`], {
      run, secrets, code: 'restore-volume-failed', message: 'Could not copy backup files into the restore volume.',
    })
  } finally {
    try {
      run('docker', ['rm', '-f', helper], { env: { ...cleanEnv, DOCKER_HOST: 'unix:///var/run/docker.sock' }, stdio: 'ignore' })
    } catch { /* best effort */ }
  }
}

function copyVolumeToVolume({ fromVolume, toVolume, run, secrets, postgresImage = DB_IMAGE, code = 'restore-switch-failed', message = 'Could not copy volume data.' }) {
  const helper = `zentra-swap-${randomBytes(4).toString('hex')}`
  runDocker([
    'run', '--rm', '--name', helper, '--network', 'none',
    '-v', `${fromVolume}:/from:ro`,
    '-v', `${toVolume}:/to`,
    postgresImage,
    'sh', '-eu', '-c', 'find /to -mindepth 1 -maxdepth 1 -exec rm -rf {} + && cp -a /from/. /to/',
  ], { run, secrets, code, message })
}

function createLabeledLiveVolume({ key, volumeName, run, secrets }) {
  runDocker([
    'volume', 'create',
    '--label', 'com.docker.compose.project=zentra',
    '--label', `com.docker.compose.volume=${key}`,
    volumeName,
  ], { run, secrets, code: 'restore-switch-failed', message: 'Could not prepare the live volume.' })
}

function runIsolatedDatabaseCheck({
  dbVolume,
  dbConfigVolume,
  testOnly,
  run,
  secrets,
  postgresImage = DB_IMAGE,
}) {
  const container = `zentra-restore-test-${randomBytes(4).toString('hex')}`
  const sql = testOnly ? ISOLATED_VERIFY_SQL : `${RESTORE_CLEANUP_SQL}\n${ISOLATED_VERIFY_SQL}`
  try {
    // Run with --network none so nothing can reach outside and no mail sender can ever start.
    const args = [
      'run', '--rm', '-i', '--name', container, '--network', 'none',
      '-v', `${dbVolume}:/var/lib/postgresql/data`,
      ...(dbConfigVolume ? ['-v', `${dbConfigVolume}:/etc/postgresql-custom:ro`] : []),
      postgresImage,
      'sh', '-eu', '-c', ISOLATED_DB_SCRIPT,
    ]
    const result = run('docker', args, {
      env: { ...cleanEnv, DOCKER_HOST: 'unix:///var/run/docker.sock' },
      input: sql,
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
    })
    if (result.status !== 0 || result.error) {
      const detail = redactText(result.stderr || result.stdout || '', secrets).trim()
      fail(
        'restore-test-failed',
        detail ? `The restored database failed its isolated check (${detail.slice(0, 200)}).` : 'The restored database failed its isolated check.',
      )
    }
    return result
  } finally {
    try {
      run('docker', ['rm', '-f', container], { env: { ...cleanEnv, DOCKER_HOST: 'unix:///var/run/docker.sock' }, stdio: 'ignore' })
    } catch { /* best effort */ }
  }
}

// Classifies existing Docker volumes before restoring so a partial server state
// (e.g. missing zentra_db while zentra_storage or zentra_db_config still exists)
// is never mistaken for an empty server.
export function classifyRestoreTarget(owned = []) {
  const names = new Set(owned)
  if (names.has('zentra_db')) return 'live'
  if (names.size === 0) return 'empty'
  return 'partial'
}

export async function restoreBackup({
  backupId,
  from,
  backupsDir = DEFAULT_BACKUP_DIR,
  etcDir = '/etc/zentra',
  storageDir,
  dbConfigDir,
  version,
  postgres,
  postgresImage = DB_IMAGE,
  expectedPostgresMajor,
  expectedArch = process.arch,
  hasLiveData = true,
  testOnly = false,
  yes = false,
  ask,
  print = () => {},
  compose = () => '',
  run = spawnSync,
  now = new Date(),
} = {}) {
  const backupDir = from ?? (backupId ? path.join(backupsDir, backupId) : null)
  if (!backupDir) fail('bad-command', 'Choose a backup ID or use --from <folder>.')
  if (backupId && (backupId.includes('/') || backupId.includes('..'))) {
    fail('bad-command', 'Invalid backup ID.')
  }

  // Combine live secrets (if any) with secrets inside backup for thorough redaction.
  const secrets = {
    ...loadSecretsFromDir(etcDir),
    ...loadSecretsFromDir(path.join(backupDir, 'etc')),
  }

  // 1. Verify backup integrity AND release/Postgres/arch compatibility BEFORE touching anything live.
  const major = expectedPostgresMajor ?? parsePostgresMajor(postgres)
  const { manifest } = verifyBackup({
    backupDir,
    expectedVersion: version,
    expectedPostgresMajor: major,
    expectedArch,
  })

  const changedFiles = Array.isArray(manifest.changedFiles) ? manifest.changedFiles : []
  if (!testOnly) {
    print(redactText(`Backup to restore: ${manifest.id} (${manifest.createdAt}, Zentra ${manifest.version})`, secrets))
    if (hasLiveData) {
      print('Everything created after this backup will be replaced. The current state will be saved first.')
    }
    if (changedFiles.length) {
      print(`Warning: ${changedFiles.length} file(s) changed while this backup ran and may be missing:`)
      for (const file of changedFiles) print(redactText(`  - ${file}`, secrets))
    }
    if (!yes) {
      if (typeof ask !== 'function') fail('restore-cancelled', 'Confirmation required to restore.')
      const answer = String(await ask('Type yes to continue: ')).trim().toLowerCase()
      if (answer !== 'yes' && answer !== 'y') {
        print('Restore cancelled. Nothing was changed.')
        return { ok: false, cancelled: true }
      }
    }
  }

  const suffix = `${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`
  const tempVolumes = {
    db: `zentra_db_restore_${suffix}`,
    db_config: `zentra_db_config_restore_${suffix}`,
    storage: `zentra_storage_restore_${suffix}`,
  }
  const prevVolumes = {
    db: `zentra_db_prev_${suffix}`,
    db_config: `zentra_db_config_prev_${suffix}`,
    storage: `zentra_storage_prev_${suffix}`,
  }
  const previousEtcDir = path.join(backupsDir, `.restore-rollback-${suffix}`)
  const createdTempVolumes = []
  const createdPrevVolumes = []
  let keepRollbackArtifacts = false

  const removeVolumes = volumes => {
    for (const vol of volumes) {
      try {
        run('docker', ['volume', 'rm', vol], {
          env: { ...cleanEnv, DOCKER_HOST: 'unix:///var/run/docker.sock' },
          stdio: 'ignore',
        })
      } catch { /* best effort */ }
    }
  }

  try {
    // 2. For an existing server (non-test), save the current state first.
    let safetyBackup = null
    if (!testOnly && hasLiveData) {
      safetyBackup = createBackup({
        etcDir,
        backupsDir,
        storageDir,
        dbConfigDir,
        version: version ?? manifest.version,
        postgres: postgres ?? manifest.postgres,
        arch: expectedArch,
        kind: 'pre-restore',
        paused: false,
        now,
        run,
        print,
      })
    }

    // 3. Create new temporary volumes and restore backup files into them.
    for (const vol of Object.values(tempVolumes)) {
      runDocker(['volume', 'create', vol], { run, secrets, code: 'restore-volume-failed', message: 'Could not create restore volume.' })
      createdTempVolumes.push(vol)
    }
    copyTreeToVolume({ sourceDir: path.join(backupDir, 'db'), volumeName: tempVolumes.db, run, secrets, postgresImage })
    copyTreeToVolume({ sourceDir: path.join(backupDir, 'db_config'), volumeName: tempVolumes.db_config, run, secrets, postgresImage })
    copyTreeToVolume({ sourceDir: path.join(backupDir, 'storage'), volumeName: tempVolumes.storage, run, secrets, postgresImage })

    // 4. Test the restored DB in an isolated --network none container (never starts mail sender).
    runIsolatedDatabaseCheck({
      dbVolume: tempVolumes.db,
      dbConfigVolume: tempVolumes.db_config,
      testOnly,
      run,
      secrets,
      postgresImage,
    })

    // Monthly restore test ends here and removes the temporary volumes.
    if (testOnly) {
      writeBackupStatus(backupsDir, {
        ...(readBackupStatus(backupsDir) ?? {}),
        lastTestAt: now.toISOString(),
        lastTestOk: true,
        lastTestId: manifest.id,
      })
      print(redactText(`Restore test passed: ${manifest.id}`, secrets))
      return { ok: true, tested: true, id: manifest.id, changedFiles }
    }

    const emptyServer = Boolean(from && !hasLiveData)
    const createdLiveVolumes = []
    const etcExisted = fs.existsSync(etcDir)
    let attemptedComposeUp = false
    let emptyEtcSnapshotted = false

    // 5. On an existing server, stop PostgreSQL and all services FIRST so the rollback copy
    //    captures a quiesced, consistent cluster with zero writes lost after copying.
    if (!emptyServer) {
      compose('stop')
      try {
        prepareDirectory(backupsDir, 0o700)
        copyEtcTree({ sourceDir: etcDir, targetDir: previousEtcDir })
        for (const [key, liveVol] of LIVE_VOLUMES) {
          const prevVol = prevVolumes[key]
          runDocker(['volume', 'create', prevVol], {
            run, secrets, code: 'restore-volume-failed', message: 'Could not create rollback volume.',
          })
          createdPrevVolumes.push(prevVol)
          copyVolumeToVolume({
            fromVolume: liveVol,
            toVolume: prevVol,
            run,
            secrets,
            postgresImage,
            code: 'restore-volume-failed',
            message: 'Could not save the current volume before switching.',
          })
        }
      } catch (stageErr) {
        // Nothing live was modified; restart the untouched original stack.
        try { compose('up') } catch { /* best effort restart */ }
        throw stageErr
      }
    }

    // 6. Activate the verified restored volumes and settings. On any failure:
    //    - On an existing server: stop any partially started services FIRST, then roll back
    //      the ENTIRE set (including removing settings introduced only by the failed restore).
    //    - On an empty server: remove newly created live volumes and any settings directory
    //      created by this attempt so a retry starts cleanly instead of hitting partial state.
    try {
      if (emptyServer) {
        for (const [key, liveVol] of LIVE_VOLUMES) {
          createLabeledLiveVolume({ key, volumeName: liveVol, run, secrets })
          createdLiveVolumes.push(liveVol)
        }
      }
      for (const [key, liveVol] of LIVE_VOLUMES) {
        copyVolumeToVolume({
          fromVolume: tempVolumes[key],
          toVolume: liveVol,
          run,
          secrets,
          postgresImage,
          code: 'restore-switch-failed',
          message: 'Could not switch to the restored data.',
        })
      }
      if (emptyServer && etcExisted) {
        prepareDirectory(backupsDir, 0o700)
        prepareDirectory(previousEtcDir, 0o700)
        copyEtcTree({ sourceDir: etcDir, targetDir: previousEtcDir })
        emptyEtcSnapshotted = true
      }
      copyEtcTree({ sourceDir: path.join(backupDir, 'etc'), targetDir: etcDir })
      attemptedComposeUp = true
      compose('up')
    } catch (switchErr) {
      if (!emptyServer) {
        try {
          compose('stop')
        } catch {
          keepRollbackArtifacts = true
          fail(
            'restore-rollback-failed',
            `Restore failed and services could not be stopped before rollback. Original data is kept in ${previousEtcDir} and *_prev_${suffix} volumes.`,
          )
        }
        try {
          for (const [key, liveVol] of LIVE_VOLUMES) {
            copyVolumeToVolume({
              fromVolume: prevVolumes[key],
              toVolume: liveVol,
              run,
              secrets,
              postgresImage,
              code: 'restore-rollback-failed',
              message: 'Could not roll back the live volume.',
            })
          }
          reconcileEtcTree({ snapshotDir: previousEtcDir, targetDir: etcDir })
        } catch {
          keepRollbackArtifacts = true
          fail(
            'restore-rollback-failed',
            `Restore failed and automatic rollback did not finish. Original data is kept in ${previousEtcDir} and *_prev_${suffix} volumes.`,
          )
        }
        try { compose('up') } catch { /* best effort restart after full rollback */ }
      } else {
        let downFailed = false
        if (attemptedComposeUp) {
          try { compose('down') } catch { downFailed = true }
        }
        const toRemove = [...new Set([...createdLiveVolumes, ...(attemptedComposeUp ? PROJECT_VOLUMES : [])])]
        let existingVolumes = null
        try {
          const ls = run('docker', ['volume', 'ls', '-q'], {
            env: { ...cleanEnv, DOCKER_HOST: 'unix:///var/run/docker.sock' },
            encoding: 'utf8',
          })
          if (ls.status === 0 && !ls.error && typeof ls.stdout === 'string' && ls.stdout.trim()) {
            existingVolumes = new Set(ls.stdout.split('\n').map(line => line.trim()).filter(Boolean))
          }
        } catch { /* fall through and attempt removing tracked volumes */ }
        const failedRemovals = []
        for (const vol of toRemove) {
          if (existingVolumes && !existingVolumes.has(vol) && !createdLiveVolumes.includes(vol)) continue
          const rm = run('docker', ['volume', 'rm', vol], {
            env: { ...cleanEnv, DOCKER_HOST: 'unix:///var/run/docker.sock' },
            encoding: 'utf8',
          })
          const stderr = String(rm?.stderr ?? '')
          const missing = /no such volume/i.test(stderr)
          if ((rm?.status !== 0 || rm?.error) && !missing) {
            failedRemovals.push(vol)
          }
        }
        if (downFailed || failedRemovals.length) {
          const detail = [
            downFailed ? 'failed to remove Compose containers' : '',
            failedRemovals.length ? `remaining volume(s): ${failedRemovals.join(', ')}` : '',
          ].filter(Boolean).join('; ')
          fail('restore-cleanup-failed', `Restore failed and cleanup did not finish (${detail}). Clean them up before retrying.`)
        }
        if (!etcExisted) {
          fs.rmSync(etcDir, { recursive: true, force: true })
        } else if (emptyEtcSnapshotted) {
          reconcileEtcTree({ snapshotDir: previousEtcDir, targetDir: etcDir })
        }
      }
      throw switchErr
    }

    print(redactText(`Restore complete: ${manifest.id}`, secrets))
    if (changedFiles.length) {
      print('Check these files that changed during the backup copy:')
      for (const file of changedFiles) print(redactText(`  - ${file}`, secrets))
    }
    return {
      ok: true,
      emptyServer,
      id: manifest.id,
      safetyBackupId: safetyBackup?.manifest?.id ?? null,
      changedFiles,
    }
  } catch (error) {
    if (error?.code) {
      error.message = redactText(error.message, secrets)
      throw error
    }
    fail('restore-failed', redactText('Could not restore the Zentra backup.', secrets))
  } finally {
    removeVolumes(createdTempVolumes)
    if (!keepRollbackArtifacts) {
      removeVolumes(createdPrevVolumes)
      fs.rmSync(previousEtcDir, { recursive: true, force: true })
    }
  }
}
