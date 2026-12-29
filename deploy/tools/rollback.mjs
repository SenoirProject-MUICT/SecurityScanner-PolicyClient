import { randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { readSecrets } from './config.mjs'
import { checkFormat, fail, readFile, version } from './release.mjs'
import { API_IDS, prepareDirectory, prepareUpdateDir, readState, writeAtomic, writeState, writeStatus } from './state.mjs'
import { cleanEnv } from './verify.mjs'
import { DEFAULT_BACKUP_DIR, parsePostgresMajor, redactText, verifyBackup } from './backup.mjs'
import { ISOLATED_DB_SCRIPT } from './restore.mjs'

export const DEFAULT_UPDATE_JOURNAL_FILE = 'update.json'
export const UPDATE_JOURNAL_PHASES = Object.freeze([
  'check',
  'download',
  'pause',
  'backup',
  'migrate',
  'start',
  'verify',
  'restored',
  'opening',
  'idle',
])
const JOURNAL_PHASE_SET = new Set(UPDATE_JOURNAL_PHASES)
const FAILED_VOLUME_PATTERN = /^zentra_(db|db_config|storage)_failed_[a-z0-9-]+$/
const BACKUP_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,120}$/
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/
const LIVE_VOLUMES = Object.freeze([
  ['db', 'zentra_db'],
  ['db_config', 'zentra_db_config'],
  ['storage', 'zentra_storage'],
])
const DB_IMAGE = 'public.ecr.aws/supabase/postgres:17.12.0.006@sha256:1fe65f6411963e7aee04b9bbf4dbec784879cf179e447ca54b040454bb01e6a7'
const ROLLBACK_VERIFY_SQL = 'select 1;\n'

function loadSecretsSafe(dir) {
  try {
    return readSecrets(dir) ?? {}
  } catch {
    return {}
  }
}

function validateJournal(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    fail('bad-journal', 'The update journal could not be read.')
  }
  checkFormat(raw.format, 'bad-journal')
  if (!JOURNAL_PHASE_SET.has(raw.phase)) {
    fail('bad-journal', 'The update journal has an unknown phase.')
  }
  if (raw.fromVersion !== undefined && raw.fromVersion !== null && !version(raw.fromVersion)) {
    fail('bad-journal', 'The update journal has an invalid previous version.')
  }
  if (raw.toVersion !== undefined && raw.toVersion !== null && !version(raw.toVersion)) {
    fail('bad-journal', 'The update journal has an invalid target version.')
  }
  if (raw.backupId !== undefined && raw.backupId !== null
    && (typeof raw.backupId !== 'string' || !BACKUP_ID_PATTERN.test(raw.backupId))) {
    fail('bad-journal', 'The update journal has an invalid backup ID.')
  }
  if (raw.token !== undefined && raw.token !== null
    && (typeof raw.token !== 'string' || !TOKEN_PATTERN.test(raw.token))) {
    fail('bad-journal', 'The update journal has an invalid token.')
  }
  if (raw.openRegistrationBefore !== undefined && raw.openRegistrationBefore !== null
    && raw.openRegistrationBefore !== 'true' && raw.openRegistrationBefore !== 'false'
    && raw.openRegistrationBefore !== 'missing') {
    fail('bad-journal', 'The update journal has an invalid registration flag.')
  }
  if (raw.failedVolumes !== undefined) {
    if (!Array.isArray(raw.failedVolumes)
      || !raw.failedVolumes.every(name => typeof name === 'string' && FAILED_VOLUME_PATTERN.test(name))) {
      fail('bad-journal', 'The update journal has an invalid failed volume list.')
    }
  }
  const out = { format: 1, phase: raw.phase }
  if (raw.fromVersion) out.fromVersion = raw.fromVersion
  if (raw.toVersion) out.toVersion = raw.toVersion
  if (raw.backupId) out.backupId = raw.backupId
  if (raw.token) out.token = raw.token
  if (raw.startedAt && typeof raw.startedAt === 'string') out.startedAt = raw.startedAt
  if (raw.openRegistrationBefore) out.openRegistrationBefore = raw.openRegistrationBefore
  if (raw.failedVolumes?.length) out.failedVolumes = [...new Set(raw.failedVolumes)]
  return out
}

// Stored inside /etc/zentra (root-only, mode 0600), never in /var/lib/zentra/update
// which is writable by the API container.
export function readUpdateJournal(etcDir) {
  const bytes = readFile(path.join(etcDir, DEFAULT_UPDATE_JOURNAL_FILE), 16384, 'bad-journal', { privateFile: true })
  if (!bytes) return null
  let parsed
  try {
    parsed = JSON.parse(bytes.toString())
  } catch {
    fail('bad-journal', 'The update journal could not be read.')
  }
  return validateJournal(parsed)
}

export function writeUpdateJournal(etcDir, journal) {
  const checked = validateJournal({ format: 1, ...journal })
  prepareDirectory(etcDir, 0o700)
  writeAtomic(path.join(etcDir, DEFAULT_UPDATE_JOURNAL_FILE), JSON.stringify(checked), { mode: 0o600 })
  return checked
}

export function clearUpdateJournal(etcDir) {
  fs.rmSync(path.join(etcDir, DEFAULT_UPDATE_JOURNAL_FILE), { force: true })
}

function runDocker(args, { run = spawnSync, secrets = {}, code = 'rollback-failed', message = 'Rollback command failed.' } = {}) {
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

function createVolume(volumeName, { labels = [], run, secrets }) {
  const labelArgs = labels.flatMap(([key, value]) => ['--label', `${key}=${value}`])
  runDocker(['volume', 'create', ...labelArgs, volumeName], {
    run,
    secrets,
    code: 'rollback-failed',
    message: 'Could not create rollback volume.',
  })
}

function copyTreeToVolume({ sourceDir, volumeName, postgresImage, run, secrets }) {
  if (!fs.existsSync(sourceDir)) return
  const helper = `zentra-rb-copy-${randomBytes(4).toString('hex')}`
  try {
    runDocker(['create', '--name', helper, '--network', 'none', '-v', `${volumeName}:/target`, postgresImage, 'true'], {
      run, secrets, code: 'rollback-failed', message: 'Could not prepare rollback volume.',
    })
    runDocker(['cp', `${sourceDir}/.`, `${helper}:/target`], {
      run, secrets, code: 'rollback-failed', message: 'Could not copy backup files into rollback volume.',
    })
  } finally {
    try {
      run('docker', ['rm', '-f', helper], { env: { ...cleanEnv, DOCKER_HOST: 'unix:///var/run/docker.sock' }, stdio: 'ignore' })
    } catch { /* best effort cleanup */ }
  }
}

function copyVolumeToVolume({ fromVolume, toVolume, postgresImage, run, secrets }) {
  const helper = `zentra-rb-swap-${randomBytes(4).toString('hex')}`
  runDocker([
    'run', '--rm', '--name', helper, '--network', 'none',
    '-v', `${fromVolume}:/from:ro`,
    '-v', `${toVolume}:/to`,
    postgresImage,
    'sh', '-eu', '-c', 'find /to -mindepth 1 -maxdepth 1 -exec rm -rf {} + && cp -a /from/. /to/',
  ], {
    run, secrets, code: 'rollback-failed', message: 'Could not switch volume data during rollback.',
  })
}

// Isolated --network none check with NO destructive SQL: nobody could write between steps 3 and 8,
// so sessions, open links, and audit logs from the pre-update backup must stay intact.
function verifyRestoredDbIsolated({ dbVolume, dbConfigVolume, postgresImage, run, secrets }) {
  const container = `zentra-rb-check-${randomBytes(4).toString('hex')}`
  try {
    const args = [
      'run', '--rm', '-i', '--name', container, '--network', 'none',
      '-v', `${dbVolume}:/var/lib/postgresql/data`,
      ...(dbConfigVolume ? ['-v', `${dbConfigVolume}:/etc/postgresql-custom:ro`] : []),
      postgresImage,
      'sh', '-eu', '-c', ISOLATED_DB_SCRIPT,
    ]
    const result = run('docker', args, {
      env: { ...cleanEnv, DOCKER_HOST: 'unix:///var/run/docker.sock' },
      input: ROLLBACK_VERIFY_SQL,
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
    })
    if (result.status !== 0 || result.error) {
      const detail = redactText(result.stderr || result.stdout || '', secrets).trim()
      fail(
        'rollback-failed',
        detail ? `The pre-update database backup failed its isolated check (${detail.slice(0, 200)}).`
          : 'The pre-update database backup failed its isolated check.',
      )
    }
  } finally {
    try {
      run('docker', ['rm', '-f', container], { env: { ...cleanEnv, DOCKER_HOST: 'unix:///var/run/docker.sock' }, stdio: 'ignore' })
    } catch { /* best effort cleanup */ }
  }
}

function restoreConfigFromBackup({ backupEtcDir, etcDir, owner = API_IDS }) {
  if (!fs.existsSync(backupEtcDir)) return
  for (const name of ['settings.env', 'secrets.env']) {
    const src = path.join(backupEtcDir, name)
    if (fs.existsSync(src) && fs.lstatSync(src).isFile()) {
      writeAtomic(path.join(etcDir, name), fs.readFileSync(src), { mode: 0o600 })
    }
  }
  const srcCerts = path.join(backupEtcDir, 'certs')
  if (fs.existsSync(srcCerts) && fs.lstatSync(srcCerts).isDirectory()) {
    const destCerts = path.join(etcDir, 'certs')
    prepareDirectory(destCerts, 0o750, { uid: process.getuid(), gid: owner.gid })
    for (const entry of fs.readdirSync(srcCerts, { withFileTypes: true })) {
      if (!entry.isFile()) continue
      writeAtomic(path.join(destCerts, entry.name), fs.readFileSync(path.join(srcCerts, entry.name)), { mode: 0o640, owner })
    }
  }
}

function removeVolumesBestEffort(volumes, run) {
  for (const vol of volumes) {
    try {
      run('docker', ['volume', 'rm', vol], {
        env: { ...cleanEnv, DOCKER_HOST: 'unix:///var/run/docker.sock' },
        stdio: 'ignore',
      })
    } catch { /* best effort */ }
  }
}

// Called only after the NEXT update finishes step 8 successfully.
export function cleanupFailedVolumes({ etcDir, run = spawnSync, print = () => {} }) {
  const journal = readUpdateJournal(etcDir)
  const failedVolumes = journal?.failedVolumes ?? []
  const removed = []
  for (const vol of failedVolumes) {
    if (!FAILED_VOLUME_PATTERN.test(vol)) continue
    try {
      const result = run('docker', ['volume', 'rm', vol], {
        env: { ...cleanEnv, DOCKER_HOST: 'unix:///var/run/docker.sock' },
        encoding: 'utf8',
      })
      const missing = /no such volume/i.test(String(result?.stderr ?? ''))
      if (result?.status === 0 || missing) {
        removed.push(vol)
      } else {
        print(`Warning: Could not remove old failed update volume ${vol}.`)
      }
    } catch {
      print(`Warning: Could not remove old failed update volume ${vol}.`)
    }
  }
  return removed
}

export async function rollbackUpdate({
  etcDir = '/etc/zentra',
  updateDir = '/var/lib/zentra/update',
  backupsDir = DEFAULT_BACKUP_DIR,
  backupId,
  fromVersion,
  fromRelease,
  toVersion,
  composePrevious,
  token,
  startedAt,
  message = 'The update failed and Zentra rolled back to the previous version.',
  steps = [],
  owner = API_IDS,
  run = spawnSync,
  print = () => {},
  postgresImage = fromRelease?.images?.db ?? DB_IMAGE,
  now = () => new Date(),
  onHeartbeat,
  onBeforeUnpause,
} = {}) {
  if (!backupId || !BACKUP_ID_PATTERN.test(backupId)) {
    fail('rollback-failed', 'No valid pre-update backup was found to roll back to.')
  }
  if (!version(fromVersion)) {
    fail('rollback-failed', 'The previous Zentra version is unknown.')
  }
  if (typeof composePrevious !== 'function') {
    fail('rollback-failed', 'Cannot reach the previous release to roll back.')
  }

  const backupDir = path.join(backupsDir, backupId)
  const secrets = {
    ...loadSecretsSafe(etcDir),
    ...loadSecretsSafe(path.join(backupDir, 'etc')),
  }
  const existingJournal = readUpdateJournal(etcDir)
  const previousFailedVolumes = existingJournal?.failedVolumes ?? []

  // Keep the API paused while rolling back; readable by the API user (mode 0640).
  prepareUpdateDir(updateDir, owner)
  const pushStatus = (extra) => {
    const status = {
      ...(token ? { token } : {}),
      from: fromVersion,
      ...(toVersion ? { to: toVersion } : {}),
      ...(startedAt ? { startedAt } : {}),
      steps,
      log: [],
      ...extra,
    }
    writeStatus(updateDir, status, owner)
    if (status.paused) onHeartbeat?.(status)
  }

  pushStatus({ state: 'running', paused: true, rolledBack: false, message: 'Rolling back to the previous version.' })

  // 1. Stop all containers BEFORE touching live volumes. If stopping fails, abort without corrupting data.
  composePrevious('stop')

  // 2. Verify backup integrity and compatibility with the previous release.
  const expectedPostgresMajor = parsePostgresMajor(fromRelease?.postgres)
  verifyBackup({
    backupDir,
    expectedVersion: fromVersion,
    expectedPostgresMajor: expectedPostgresMajor ?? undefined,
  })

  const suffix = `${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`
  const restoreVolumes = {
    db: `zentra_db_rollback_${suffix}`,
    db_config: `zentra_db_config_rollback_${suffix}`,
    storage: `zentra_storage_rollback_${suffix}`,
  }
  const failedVolumesMap = {
    db: `zentra_db_failed_${suffix}`,
    db_config: `zentra_db_config_failed_${suffix}`,
    storage: `zentra_storage_failed_${suffix}`,
  }
  const createdRestoreVolumes = []
  const createdFailedVolumes = []
  let keepRollbackVolumes = false

  try {
    // 3. Restore backup into fresh temporary volumes.
    for (const [key, vol] of Object.entries(restoreVolumes)) {
      createVolume(vol, { run, secrets })
      createdRestoreVolumes.push(vol)
      copyTreeToVolume({ sourceDir: path.join(backupDir, key), volumeName: vol, postgresImage, run, secrets })
    }

    // 4. Verify the restored database starts cleanly in isolation (--network none).
    pushStatus({ state: 'running', paused: true, rolledBack: false, message: 'Checking the pre-update backup.' })
    verifyRestoredDbIsolated({
      dbVolume: restoreVolumes.db,
      dbConfigVolume: restoreVolumes.db_config,
      postgresImage,
      run,
      secrets,
    })

    // 5. Preserve failed live volumes until the next good update (Section 7.2).
    for (const [key, liveVol] of LIVE_VOLUMES) {
      const failedVol = failedVolumesMap[key]
      createVolume(failedVol, {
        labels: [['com.docker.compose.project', 'zentra'], ['zentra.rollback', 'failed']],
        run,
        secrets,
      })
      createdFailedVolumes.push(failedVol)
      copyVolumeToVolume({ fromVolume: liveVol, toVolume: failedVol, postgresImage, run, secrets })
    }

    const allFailedVolumes = [...new Set([...previousFailedVolumes, ...createdFailedVolumes])]
    writeUpdateJournal(etcDir, {
      format: 1,
      phase: existingJournal?.phase && existingJournal.phase !== 'idle' ? existingJournal.phase : 'migrate',
      fromVersion,
      ...(toVersion ? { toVersion } : {}),
      backupId,
      ...(token ? { token } : {}),
      ...(startedAt ? { startedAt } : {}),
      failedVolumes: allFailedVolumes,
    })

    // 6. Replace live volumes with the verified pre-update backup volumes.
    for (const [key, liveVol] of LIVE_VOLUMES) {
      copyVolumeToVolume({ fromVolume: restoreVolumes[key], toVolume: liveVol, postgresImage, run, secrets })
    }

    // 7. Restore config files from backup while keeping state.json and update.json intact.
    restoreConfigFromBackup({ backupEtcDir: path.join(backupDir, 'etc'), etcDir, owner })

    // 8. Record restored phase BEFORE starting the previous app so any retry only resumes
    //    startup and verification instead of re-restoring the backup over newer writes.
    if (readState(etcDir)) {
      writeState(etcDir, { installed: fromVersion, installing: null })
    }
    writeUpdateJournal(etcDir, {
      format: 1,
      phase: 'restored',
      fromVersion,
      ...(toVersion ? { toVersion } : {}),
      backupId,
      ...(token ? { token } : {}),
      ...(startedAt ? { startedAt } : {}),
      failedVolumes: allFailedVolumes,
    })
    // Now that the live volumes are restored and phase=restored is durable, drop the temporary
    // *_rollback_* copies immediately so a later startup/check failure cannot leak them on disk.
    // The separate *_failed_* volumes stay preserved until the next good update.
    removeVolumesBestEffort(createdRestoreVolumes, run)
    createdRestoreVolumes.length = 0
    pushStatus({ state: 'running', paused: true, rolledBack: false, message: 'Starting the previous version.' })
    composePrevious('up')

    // 9. Confirm the previous version is ready and reports the right version.
    composePrevious('checkReady')
    const runningVersion = String(composePrevious('readVersion') ?? '').trim().replace(/^v/, '')
    if (runningVersion && runningVersion !== fromVersion) {
      fail('rollback-failed', `Expected Zentra ${fromVersion} after rollback, but saw ${runningVersion}.`)
    }

    // 10. Commit state back to previous release, retain failedVolumes in idle journal, and unpause.
    if (readState(etcDir)) {
      writeState(etcDir, { installed: fromVersion, installing: null })
    }
    writeUpdateJournal(etcDir, {
      format: 1,
      phase: 'idle',
      failedVolumes: allFailedVolumes,
    })
    await onBeforeUnpause?.()
    pushStatus({
      state: 'failed',
      paused: false,
      rolledBack: true,
      finishedAt: now().toISOString(),
      message: redactText(message, secrets),
    })

    // Best-effort repo sync because webhooks were refused while paused.
    try {
      composePrevious('syncRepositories')
    } catch {
      print('Warning: Could not run repository sync after rollback. Run a manual sync later.')
    }

    print(redactText(`Rolled back to Zentra ${fromVersion}. Failed data was kept for inspection until the next good update.`, secrets))
    return {
      ok: true,
      rolledBack: true,
      from: fromVersion,
      failedVolumes: createdFailedVolumes,
    }
  } catch (error) {
    keepRollbackVolumes = true
    if (error?.code) {
      error.message = redactText(error.message, secrets)
      throw error
    }
    fail('rollback-failed', redactText('Automatic rollback could not finish. Run sudo zentra update repair after checking Docker.', secrets))
  } finally {
    if (!keepRollbackVolumes) {
      removeVolumesBestEffort(createdRestoreVolumes, run)
    }
  }
}
