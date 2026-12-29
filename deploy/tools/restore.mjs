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

// Post-restore cleanup (Section 9.3 & 9.4):
// - Preserves public.feature_flags (the registration setting stays as it was in the backup).
// - Preserves public.workspace_audit_log and all existing public.platform_audit_log rows.
// - Cancels ALL queued/sending emails (all purposes) so no stale mail is sent after restore.
// - Clears pending channel outbound deliveries if public.channel_delivery_queue exists.
// - Ends open invite, email confirmation, password reset, and registration links plus sessions.
// - Records the restore event in public.platform_audit_log under area = 'backup'.
export const RESTORE_CLEANUP_SQL = `do $$
declare
  v_job uuid;
  v_col text;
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
  if to_regclass('public.channel_delivery_queue') is not null then
    select column_name into v_col
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'channel_delivery_queue'
      and column_name = 'state'
    limit 1;
    if v_col is not null then
      execute 'delete from public.channel_delivery_queue where state in (''queued'', ''pending'', ''sending'')';
    end if;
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
    if (name === BACKUP_STATUS_FILE || name.startsWith('.staging-')) continue
    const dir = path.join(backupsDir, name)
    let stat
    try { stat = fs.lstatSync(dir) } catch { continue }
    if (!stat.isDirectory() || stat.isSymbolicLink()) continue
    const bytes = readFile(path.join(dir, 'manifest.json'), MAX_MANIFEST_BYTES, 'damaged-backup')
    if (!bytes) {
      items.push({ id: name, dir, valid: false, error: 'Missing manifest.' })
      continue
    }
    try {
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

function restoreEtcFromBackup({ backupEtcDir, targetEtcDir }) {
  if (!fs.existsSync(backupEtcDir)) return
  prepareDirectory(targetEtcDir, 0o700)
  const stack = ['']
  while (stack.length) {
    const rel = stack.pop()
    const srcDir = rel ? path.join(backupEtcDir, rel) : backupEtcDir
    for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      const srcPath = path.join(backupEtcDir, childRel)
      const destPath = path.join(targetEtcDir, childRel)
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

function copyTreeToVolume({ sourceDir, volumeName, run, secrets }) {
  if (!fs.existsSync(sourceDir)) return
  const helper = `zentra-copy-${randomBytes(4).toString('hex')}`
  try {
    runDocker(['create', '--name', helper, '--network', 'none', '-v', `${volumeName}:/target`, DB_IMAGE, 'true'], {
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
      'sh', '-eu', '-c',
      'chown -R postgres:postgres /var/lib/postgresql/data && chmod 0700 /var/lib/postgresql/data'
      + ' && su - postgres -c "/usr/lib/postgresql/*/bin/pg_ctl -D /var/lib/postgresql/data -o \'-c listen_addresses=\\\'\\\'\' -w start" >/dev/null'
      + ' && su - postgres -c "psql -XAt -v ON_ERROR_STOP=1 -d postgres"'
      + ' ; status=$?; su - postgres -c "/usr/lib/postgresql/*/bin/pg_ctl -D /var/lib/postgresql/data -m fast -w stop" >/dev/null 2>&1 || true; exit $status',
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

  // 1. Verify backup integrity BEFORE touching anything live.
  const major = expectedPostgresMajor ?? parsePostgresMajor(postgres)
  const { manifest } = verifyBackup({
    backupDir,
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
  const tempDbVolume = `zentra_db_restore_${suffix}`
  const tempCfgVolume = `zentra_db_config_restore_${suffix}`
  const tempStorageVolume = `zentra_storage_restore_${suffix}`
  const createdVolumes = []

  const cleanupTempVolumes = () => {
    for (const vol of createdVolumes) {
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
    for (const vol of [tempDbVolume, tempCfgVolume, tempStorageVolume]) {
      runDocker(['volume', 'create', vol], { run, secrets, code: 'restore-volume-failed', message: 'Could not create restore volume.' })
      createdVolumes.push(vol)
    }
    copyTreeToVolume({ sourceDir: path.join(backupDir, 'db'), volumeName: tempDbVolume, run, secrets })
    copyTreeToVolume({ sourceDir: path.join(backupDir, 'db_config'), volumeName: tempCfgVolume, run, secrets })
    copyTreeToVolume({ sourceDir: path.join(backupDir, 'storage'), volumeName: tempStorageVolume, run, secrets })

    // 4. Test the restored DB in an isolated --network none container (never starts mail sender).
    runIsolatedDatabaseCheck({
      dbVolume: tempDbVolume,
      dbConfigVolume: tempCfgVolume,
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

    // 5. Switch live volumes safely after isolated verification passed.
    const emptyServer = Boolean(from && !hasLiveData)
    if (!emptyServer) {
      compose('stop')
    }
    restoreEtcFromBackup({ backupEtcDir: path.join(backupDir, 'etc'), targetEtcDir: etcDir })

    for (const [tempVol, liveVol] of [
      [tempDbVolume, 'zentra_db'],
      [tempCfgVolume, 'zentra_db_config'],
      [tempStorageVolume, 'zentra_storage'],
    ]) {
      runDocker(['volume', 'create', liveVol], { run, secrets, code: 'restore-switch-failed', message: 'Could not prepare the live volume.' })
      const helper = `zentra-swap-${randomBytes(4).toString('hex')}`
      try {
        runDocker([
          'run', '--rm', '--name', helper, '--network', 'none',
          '-v', `${tempVol}:/from:ro`,
          '-v', `${liveVol}:/to`,
          DB_IMAGE,
          'sh', '-eu', '-c', 'find /to -mindepth 1 -maxdepth 1 -exec rm -rf {} + && cp -a /from/. /to/',
        ], { run, secrets, code: 'restore-switch-failed', message: 'Could not switch to the restored data.' })
      } catch (err) {
        if (!emptyServer) {
          try { compose('up') } catch { /* best effort restart */ }
        }
        throw err
      }
    }

    // 6. Start Zentra with restored volumes (queued emails and open links already cancelled).
    compose('up')
    print(redactText(`Restore complete: ${manifest.id}`, secrets))
    if (changedFiles.length) {
      print(`Check these files that changed during the backup copy:`)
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
    cleanupTempVolumes()
  }
}
