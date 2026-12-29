import { createHash, randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { readSecrets } from './config.mjs'
import { checkFormat, fail, readFile } from './release.mjs'
import { prepareDirectory, writeAtomic } from './state.mjs'
import { cleanEnv } from './verify.mjs'

export const DEFAULT_BACKUP_DIR = '/var/lib/zentra/backups'
export const DEFAULT_SYSTEMD_DIR = '/etc/systemd/system'
export const BACKUP_STATUS_FILE = 'status.json'
export const OFFSITE_CONFIG_FILE = 'backup.json'
export const BACKUP_WARNING_HOURS = 48
export const RETENTION = Object.freeze({ daily: 7, weekly: 4, preUpdate: 3 })
export const SYSTEMD_UNITS = Object.freeze([
  'zentra-backup.service',
  'zentra-backup.timer',
  'zentra-backup-test.service',
  'zentra-backup-test.timer',
])
const VALID_KINDS = new Set(['daily', 'weekly', 'pre-update', 'pre-restore', 'manual'])
const MAX_MANIFEST_BYTES = 64 * 1024 * 1024
const DB_CONTAINER = 'zentra-db-1'
const STORAGE_CONTAINER = 'zentra-storage-1'

export function isSafeRelativePath(relPath) {
  if (typeof relPath !== 'string' || !relPath.length) return false
  if (relPath.startsWith('/') || relPath.endsWith('/') || relPath.includes('\0') || relPath.includes('\\')) return false
  const parts = relPath.split('/')
  return parts.every(part => part.length > 0 && part !== '.' && part !== '..')
}

export function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

export function redactText(text, secrets = {}) {
  let out = String(text ?? '')
  for (const value of Object.values(secrets)) {
    if (typeof value === 'string' && value.length >= 6) {
      out = out.replaceAll(value, '[secret]')
    }
  }
  return out
}

function loadSecretsSafe(etcDir) {
  try {
    return readSecrets(etcDir) ?? {}
  } catch {
    return {}
  }
}

export function parsePostgresMajor(versionText) {
  const match = /^(\d+)(?:\.|$)/.exec(String(versionText ?? '').trim())
  return match ? Number(match[1]) : null
}

function formatStamp(date) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
}

function makeBackupId(kind, now) {
  const suffix = randomBytes(3).toString('hex')
  return `${kind}-${formatStamp(now)}-${suffix}`
}

function isoWeekKey(isoString) {
  const d = new Date(isoString)
  if (Number.isNaN(d.getTime())) return ''
  const dayNum = d.getUTCDay() || 7
  d.setUTCDate(d.getUTCDate() + 4 - dayNum)
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1))
  const weekNo = Math.ceil((((d - yearStart) / 86400000) + 1) / 7)
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`
}

function utcDayKey(isoString) {
  const d = new Date(isoString)
  if (Number.isNaN(d.getTime())) return ''
  return d.toISOString().slice(0, 10)
}

function readSingleFileSnapshot(absPath, relPath, hooks) {
  let beforeStat
  try {
    beforeStat = fs.lstatSync(absPath)
  } catch (err) {
    if (err.code === 'ENOENT') return { changed: true, data: null }
    throw err
  }
  if (beforeStat.isSymbolicLink() || !beforeStat.isFile()) {
    return { changed: true, data: null }
  }

  let modifiedDuringCopy = false
  for (let attempt = 0; attempt < 2; attempt++) {
    const afterHook = hooks?.beforeReadFile?.(relPath, absPath)
    let fd
    let data
    try {
      const { O_RDONLY, O_NONBLOCK, O_NOFOLLOW } = fs.constants
      fd = fs.openSync(absPath, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
      const openStat = fs.fstatSync(fd)
      if (!openStat.isFile()) return { changed: true, data: null }
      data = fs.readFileSync(fd)
      if (typeof afterHook === 'function') afterHook()
      const afterStat = fs.lstatSync(absPath)
      const same = afterStat.isFile()
        && !afterStat.isSymbolicLink()
        && afterStat.ino === openStat.ino
        && afterStat.size === openStat.size
        && afterStat.mtimeMs === openStat.mtimeMs
        && data.length === openStat.size
      if (same) {
        return { changed: modifiedDuringCopy, data }
      }
      modifiedDuringCopy = true
      if (attempt === 1) {
        return { changed: true, data: null }
      }
    } catch (err) {
      if (err.code === 'ENOENT' || err.code === 'ELOOP') {
        return { changed: true, data: null }
      }
      throw err
    } finally {
      if (fd !== undefined) fs.closeSync(fd)
    }
  }
  return { changed: true, data: null }
}

function listTreeFiles(rootDir, basePrefix) {
  const results = []
  if (!fs.existsSync(rootDir)) return results
  const stack = ['']
  while (stack.length) {
    const rel = stack.pop()
    const abs = rel ? path.join(rootDir, rel) : rootDir
    let entries
    try {
      entries = fs.readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
    } catch (err) {
      if (err.code === 'ENOENT') continue
      throw err
    }
    for (const entry of entries) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      const fullRel = `${basePrefix}/${childRel}`
      if (entry.isDirectory()) {
        stack.push(childRel)
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        results.push({ abs: path.join(rootDir, childRel), rel: fullRel })
      }
    }
  }
  return results.sort((a, b) => a.rel.localeCompare(b.rel))
}

function writePrivateFile(destRoot, relPath, bytes) {
  if (!isSafeRelativePath(relPath)) fail('damaged-backup', 'Unsafe file path in backup.')
  const destPath = path.join(destRoot, relPath)
  prepareDirectory(path.dirname(destPath), 0o700)
  writeAtomic(destPath, bytes, { mode: 0o600 })
  return { path: relPath, size: bytes.length, sha256: sha256Hex(bytes) }
}

function normalizePermissionsAndHash(destRoot, prefix) {
  const files = []
  const baseDir = path.join(destRoot, prefix)
  if (!fs.existsSync(baseDir)) return files
  const stack = [baseDir]
  while (stack.length) {
    const current = stack.pop()
    fs.chmodSync(current, 0o700)
    for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const abs = path.join(current, entry.name)
      const rel = path.relative(destRoot, abs).split(path.sep).join('/')
      if (!isSafeRelativePath(rel)) fail('damaged-backup', 'Unsafe file path in backup.')
      if (entry.isSymbolicLink()) {
        fail('damaged-backup', 'Backup contains an unexpected link.')
      }
      if (entry.isDirectory()) {
        stack.push(abs)
      } else if (entry.isFile()) {
        fs.chmodSync(abs, 0o600)
        const bytes = fs.readFileSync(abs)
        files.push({ path: rel, size: bytes.length, sha256: sha256Hex(bytes) })
      }
    }
  }
  return files
}

function copyLocalTreeIntoBackup({ sourceDir, stagingDir, prefix, files, changedFiles, hooks, excludeRel = new Set() }) {
  const entries = listTreeFiles(sourceDir, prefix)
  for (const item of entries) {
    if (excludeRel.has(item.rel)) continue
    const snapshot = readSingleFileSnapshot(item.abs, item.rel, hooks)
    if (snapshot.changed) {
      changedFiles.push(item.rel)
      if (!snapshot.data) continue
    }
    if (snapshot.data !== null) {
      files.push(writePrivateFile(stagingDir, item.rel, snapshot.data))
    }
  }
}

export function serializeManifest(manifest, limit = MAX_MANIFEST_BYTES) {
  const text = JSON.stringify(manifest) + '\n'
  if (Buffer.byteLength(text, 'utf8') > limit) {
    fail('backup-manifest-too-large', 'The backup manifest is too large to verify safely.')
  }
  return text
}

export function writeBackupStatus(backupsDir, status) {
  prepareDirectory(backupsDir, 0o700)
  const file = path.join(backupsDir, BACKUP_STATUS_FILE)
  const next = { format: 1, ...status }
  writeAtomic(file, JSON.stringify(next), { mode: 0o600 })
  return next
}

export function readBackupStatus(backupsDir) {
  const bytes = readFile(path.join(backupsDir, BACKUP_STATUS_FILE), 16384, 'bad-backup-status')
  if (!bytes) return null
  try {
    const data = JSON.parse(bytes.toString())
    if (data && typeof data === 'object' && !Array.isArray(data) && data.format === 1) return data
  } catch { /* ignore malformed status */ }
  return null
}

function runDocker(args, { run = spawnSync, secrets = {}, code = 'backup-failed', message = 'Backup command failed.' } = {}) {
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

function copyContainerFolder({ container, containerPath, destDir, run, secrets }) {
  prepareDirectory(destDir, 0o700)
  runDocker(['cp', `${container}:${containerPath}/.`, destDir], {
    run,
    secrets,
    code: 'backup-copy-failed',
    message: 'Could not copy files from the Zentra container.',
  })
}

export function createBackup({
  etcDir = '/etc/zentra',
  backupsDir = DEFAULT_BACKUP_DIR,
  storageDir,
  dbConfigDir,
  version,
  postgres,
  arch = process.arch,
  kind = 'manual',
  paused = false,
  now = new Date(),
  run = spawnSync,
  print = () => {},
  hooks,
} = {}) {
  if (!VALID_KINDS.has(kind)) fail('bad-command', 'Unknown backup kind.')
  if (!version || typeof version !== 'string') fail('bad-command', 'Zentra version is required for backup.')
  const postgresMajor = parsePostgresMajor(postgres)
  if (!postgresMajor) fail('bad-command', 'Postgres version is required for backup.')

  const secrets = loadSecretsSafe(etcDir)
  prepareDirectory(backupsDir, 0o700)
  const id = makeBackupId(kind, now)
  const stagingDir = path.join(backupsDir, `.staging-${id}`)
  const finalDir = path.join(backupsDir, id)
  const containerTemp = `/tmp/zentra-backup-${id}`
  const files = []
  const changedFiles = []
  const warnings = []

  prepareDirectory(stagingDir, 0o700)
  try {
    // 1. Physical database backup while Zentra runs (or while paused before update).
    runDocker(
      ['exec', '-u', 'postgres', DB_CONTAINER, 'pg_basebackup',
        '-h', '/var/run/postgresql', '-U', 'postgres', '-D', containerTemp, '--checkpoint=fast'],
      { run, secrets, code: 'backup-db-failed', message: 'Could not copy the Zentra database.' },
    )
    // 2. Verify unpacked physical backup inside Postgres 17 before saving it.
    runDocker(
      ['exec', '-u', 'postgres', DB_CONTAINER, 'pg_verifybackup', containerTemp],
      { run, secrets, code: 'backup-verify-failed', message: 'Database backup check failed.' },
    )
    const stagedDbDir = path.join(stagingDir, 'db')
    prepareDirectory(stagedDbDir, 0o700)
    runDocker(
      ['cp', `${DB_CONTAINER}:${containerTemp}/.`, stagedDbDir],
      { run, secrets, code: 'backup-copy-failed', message: 'Could not save the database backup.' },
    )
    files.push(...normalizePermissionsAndHash(stagingDir, 'db'))

    // 3. Database config volume.
    if (dbConfigDir) {
      copyLocalTreeIntoBackup({ sourceDir: dbConfigDir, stagingDir, prefix: 'db_config', files, changedFiles, hooks })
    } else {
      const stagedCfgDir = path.join(stagingDir, 'db_config')
      copyContainerFolder({ container: DB_CONTAINER, containerPath: '/etc/postgresql-custom', destDir: stagedCfgDir, run, secrets })
      files.push(...normalizePermissionsAndHash(stagingDir, 'db_config'))
    }

    // 4. Pictures / storage volume. Prefer a read-only mount of the real volume for per-file change detection.
    const effectiveStorageDir = storageDir ?? (fs.existsSync('/mnt/zentra-storage') ? '/mnt/zentra-storage' : undefined)
    if (effectiveStorageDir) {
      copyLocalTreeIntoBackup({ sourceDir: effectiveStorageDir, stagingDir, prefix: 'storage', files, changedFiles, hooks })
    } else {
      const stagedStorageDir = path.join(stagingDir, 'storage')
      copyContainerFolder({ container: STORAGE_CONTAINER, containerPath: '/var/lib/storage', destDir: stagedStorageDir, run, secrets })
      files.push(...normalizePermissionsAndHash(stagingDir, 'storage'))
    }

    // 5. Server settings, keys and certificates from /etc/zentra (never the active update journal).
    copyLocalTreeIntoBackup({
      sourceDir: etcDir, stagingDir, prefix: 'etc', files, changedFiles, hooks,
      excludeRel: new Set(['etc/update.json']),
    })

    if (changedFiles.length) {
      warnings.push(
        `${changedFiles.length} file(s) changed while Zentra was running and may be missing after a restore.`,
      )
    }

    const sortedFiles = [...files].sort((a, b) => a.path.localeCompare(b.path))
    const manifest = {
      format: 1,
      id,
      kind,
      createdAt: now.toISOString(),
      version,
      postgres,
      postgresMajor,
      arch,
      paused: Boolean(paused),
      offsite: false,
      changedFiles: [...new Set(changedFiles)].sort(),
      warnings,
      verified: {
        pgVerifyBackup: true,
        checksums: true,
      },
      files: sortedFiles,
    }
    const manifestText = serializeManifest(manifest)
    writeAtomic(path.join(stagingDir, 'manifest.json'), manifestText, { mode: 0o600 })

    // Atomic promotion into final backup directory.
    fs.renameSync(stagingDir, finalDir)
    fs.chmodSync(finalDir, 0o700)
    writeBackupStatus(backupsDir, {
      ...(readBackupStatus(backupsDir) ?? {}),
      lastGoodAt: manifest.createdAt,
      lastGoodId: manifest.id,
      lastKind: manifest.kind,
    })

    print(redactText(`Backup saved: ${id}`, secrets))
    for (const warning of warnings) print(redactText(`Warning: ${warning}`, secrets))
    return { ok: true, backupDir: finalDir, manifest }
  } catch (error) {
    fs.rmSync(stagingDir, { recursive: true, force: true })
    if (error?.code) {
      error.message = redactText(error.message, secrets)
      throw error
    }
    fail('backup-failed', redactText('Could not create the Zentra backup.', secrets))
  } finally {
    try {
      run('docker', ['exec', '-u', 'postgres', DB_CONTAINER, 'rm', '-rf', containerTemp], {
        env: { ...cleanEnv, DOCKER_HOST: 'unix:///var/run/docker.sock' },
        stdio: 'ignore',
      })
    } catch { /* best effort temp cleanup inside container */ }
  }
}

export function validateManifest(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    fail('damaged-backup', 'The backup manifest is unreadable.')
  }
  checkFormat(manifest.format, 'damaged-backup')
  if (typeof manifest.id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,120}$/.test(manifest.id)) {
    fail('damaged-backup', 'The backup manifest has an invalid ID.')
  }
  if (!VALID_KINDS.has(manifest.kind)) {
    fail('damaged-backup', 'The backup manifest has an unknown kind.')
  }
  if (typeof manifest.createdAt !== 'string' || Number.isNaN(new Date(manifest.createdAt).getTime())) {
    fail('damaged-backup', 'The backup manifest has an invalid timestamp.')
  }
  if (typeof manifest.version !== 'string' || !manifest.version.length) {
    fail('damaged-backup', 'The backup manifest is missing the Zentra version.')
  }
  if (!Number.isInteger(manifest.postgresMajor) || manifest.postgresMajor < 1) {
    fail('damaged-backup', 'The backup manifest is missing the Postgres version.')
  }
  if (typeof manifest.arch !== 'string' || !manifest.arch.length) {
    fail('damaged-backup', 'The backup manifest is missing the processor type.')
  }
  if (!Array.isArray(manifest.files)) {
    fail('damaged-backup', 'The backup manifest is missing its file list.')
  }
  const seen = new Set()
  for (const item of manifest.files) {
    if (!item || typeof item !== 'object' || !isSafeRelativePath(item.path)) {
      fail('damaged-backup', 'The backup manifest contains an unsafe file path.')
    }
    if (seen.has(item.path)) {
      fail('damaged-backup', 'The backup manifest lists the same file twice.')
    }
    seen.add(item.path)
    if (!Number.isSafeInteger(item.size) || item.size < 0 || !/^[a-f0-9]{64}$/.test(item.sha256)) {
      fail('damaged-backup', 'The backup manifest contains an invalid file checksum.')
    }
  }
  return manifest
}

function collectBackupEntriesOnDisk(backupDir) {
  const onDisk = new Set()
  const stack = ['']
  while (stack.length) {
    const rel = stack.pop()
    const abs = rel ? path.join(backupDir, rel) : backupDir
    for (const name of fs.readdirSync(abs)) {
      const childRel = rel ? `${rel}/${name}` : name
      if (!isSafeRelativePath(childRel)) {
        fail('damaged-backup', 'The backup contains an unsafe path.')
      }
      const stat = fs.lstatSync(path.join(backupDir, childRel))
      if (stat.isSymbolicLink()) {
        fail('damaged-backup', 'The backup contains an unexpected link.')
      }
      if (stat.isDirectory()) {
        stack.push(childRel)
      } else if (stat.isFile()) {
        if (childRel !== 'manifest.json') onDisk.add(childRel)
      } else {
        fail('damaged-backup', 'The backup contains an unsupported file type.')
      }
    }
  }
  return onDisk
}

export function verifyBackup({ backupDir, expectedVersion, expectedPostgresMajor, expectedArch } = {}) {
  if (!backupDir || typeof backupDir !== 'string') {
    fail('damaged-backup', 'Choose a backup folder to check.')
  }
  let dirStat
  try {
    dirStat = fs.lstatSync(backupDir)
  } catch {
    fail('damaged-backup', 'The backup folder could not be found.')
  }
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    fail('damaged-backup', 'The backup path is not a folder.')
  }

  const manifestBytes = readFile(path.join(backupDir, 'manifest.json'), MAX_MANIFEST_BYTES, 'damaged-backup')
  if (!manifestBytes) fail('damaged-backup', 'The backup manifest is missing.')
  let parsed
  try {
    parsed = JSON.parse(manifestBytes.toString())
  } catch {
    fail('damaged-backup', 'The backup manifest could not be read.')
  }
  const manifest = validateManifest(parsed)

  if (expectedVersion !== undefined && manifest.version !== expectedVersion) {
    fail(
      'incompatible-backup',
      `This backup is from Zentra ${manifest.version}, but this server runs Zentra ${expectedVersion}.`,
    )
  }
  if (expectedPostgresMajor !== undefined && manifest.postgresMajor !== expectedPostgresMajor) {
    fail(
      'incompatible-backup',
      `This backup uses Postgres ${manifest.postgresMajor}, but this server uses Postgres ${expectedPostgresMajor}.`,
    )
  }
  if (expectedArch !== undefined && manifest.arch !== expectedArch) {
    fail(
      'incompatible-backup',
      `This backup was made for ${manifest.arch}, but this server uses ${expectedArch}.`,
    )
  }

  const onDisk = collectBackupEntriesOnDisk(backupDir)
  const expected = new Set(manifest.files.map(item => item.path))

  for (const extra of onDisk) {
    if (!expected.has(extra)) {
      fail('damaged-backup', 'The backup contains unexpected extra files.')
    }
  }
  for (const entry of manifest.files) {
    if (!onDisk.has(entry.path)) {
      fail('damaged-backup', 'The backup is missing one or more files.')
    }
    const filePath = path.join(backupDir, entry.path)
    const { O_RDONLY, O_NONBLOCK, O_NOFOLLOW } = fs.constants
    let fd
    try {
      fd = fs.openSync(filePath, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
      const stat = fs.fstatSync(fd)
      if (!stat.isFile() || stat.size !== entry.size) {
        fail('damaged-backup', 'A file in the backup does not match its expected size.')
      }
      const data = fs.readFileSync(fd)
      if (data.length !== entry.size || sha256Hex(data) !== entry.sha256) {
        fail('damaged-backup', 'A file in the backup failed its integrity check.')
      }
    } catch (error) {
      if (error.code === 'damaged-backup') throw error
      fail('damaged-backup', 'Could not read a file in the backup.')
    } finally {
      if (fd !== undefined) fs.closeSync(fd)
    }
  }

  return { ok: true, manifest }
}

export function pruneBackups({ backupsDir = DEFAULT_BACKUP_DIR, retention = RETENTION } = {}) {
  if (!fs.existsSync(backupsDir)) return { kept: [], removed: [] }
  const records = []
  for (const name of fs.readdirSync(backupsDir)) {
    if (name === BACKUP_STATUS_FILE || name.startsWith('.staging-') || name.startsWith('.restore-rollback-')) continue
    const dir = path.join(backupsDir, name)
    let stat
    try { stat = fs.lstatSync(dir) } catch { continue }
    if (!stat.isDirectory() || stat.isSymbolicLink()) continue
    try {
      const bytes = readFile(path.join(dir, 'manifest.json'), MAX_MANIFEST_BYTES, 'damaged-backup')
      if (!bytes) continue
      const manifest = validateManifest(JSON.parse(bytes.toString()))
      records.push({ name, dir, manifest, time: new Date(manifest.createdAt).getTime() })
    } catch { /* never blindly prune unreadable, symlinked, or oversized folders */ }
  }

  records.sort((a, b) => b.time - a.time)
  const keep = new Set()

  // Keep newest N distinct UTC days of daily backups.
  const keptDays = new Set()
  for (const rec of records.filter(r => r.manifest.kind === 'daily')) {
    const day = utcDayKey(rec.manifest.createdAt)
    if (!keptDays.has(day) && keptDays.size < retention.daily) {
      keptDays.add(day)
      keep.add(rec.dir)
    }
  }

  // Keep newest N distinct ISO weeks of explicit weekly backups first; if fewer exist
  // (e.g. when running only the nightly timer), fill remaining slots from daily backups.
  const keptWeeks = new Set()
  for (const rec of records.filter(r => r.manifest.kind === 'weekly')) {
    const week = isoWeekKey(rec.manifest.createdAt)
    if (!keptWeeks.has(week) && keptWeeks.size < retention.weekly) {
      keptWeeks.add(week)
      keep.add(rec.dir)
    }
  }
  for (const rec of records.filter(r => r.manifest.kind === 'daily')) {
    if (keptWeeks.size >= retention.weekly) break
    const week = isoWeekKey(rec.manifest.createdAt)
    if (!keptWeeks.has(week)) {
      keptWeeks.add(week)
      keep.add(rec.dir)
    }
  }

  // Keep newest N pre-update backups.
  for (const rec of records.filter(r => r.manifest.kind === 'pre-update').slice(0, retention.preUpdate)) {
    keep.add(rec.dir)
  }

  // Keep manual and pre-restore safety backups.
  for (const rec of records.filter(r => r.manifest.kind === 'manual' || r.manifest.kind === 'pre-restore')) {
    keep.add(rec.dir)
  }

  const kept = []
  const removed = []
  for (const rec of records) {
    if (keep.has(rec.dir)) {
      kept.push(rec.manifest.id)
    } else {
      fs.rmSync(rec.dir, { recursive: true, force: true })
      removed.push(rec.manifest.id)
    }
  }
  return { kept, removed }
}

export function evaluateBackupHealth({ backups = [], offsiteConfig = null, now = new Date() } = {}) {
  const valid = backups
    .filter(item => item.valid !== false && item.createdAt && !Number.isNaN(new Date(item.createdAt).getTime()))
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
  const latest = valid[0] ?? null
  const warnings = []
  let ageHours = null

  if (!latest) {
    warnings.push('No good backup has been made yet.')
  } else {
    ageHours = (now.getTime() - new Date(latest.createdAt).getTime()) / 3600000
    if (ageHours > BACKUP_WARNING_HOURS) {
      warnings.push('The last good backup is older than 2 days.')
    }
  }

  const hasOffsite = isRemoteRepository(offsiteConfig?.repository) && valid.some(item => item.offsite === true)
  if (!hasOffsite) {
    warnings.push('Backups exist only on this server. Add an off-server backup location.')
  }

  return {
    ok: warnings.length === 0,
    lastGoodAt: latest?.createdAt ?? null,
    ageHours,
    offsiteConfigured: Boolean(offsiteConfig?.repository),
    warnings,
  }
}

export function formatBackupWarnings(health) {
  if (!health?.warnings?.length) return ''
  return health.warnings.map(warning => `Warning: ${warning}`).join('\n')
}

const ACCESSIBLE_CONTAINER_ROOTS = Object.freeze(['/var/lib/zentra'])
const EXCLUDED_REPO_ROOTS = Object.freeze(['/etc/zentra', '/var/lib/zentra/backups', '/var/lib/zentra/update'])

export function isRemoteRepository(repository) {
  return typeof repository === 'string' && repository.startsWith('sftp:')
}

function isSameOrInsideRoot(targetPath, root) {
  const rel = path.relative(path.resolve(root), path.resolve(targetPath))
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function isInsideRoot(targetPath, root) {
  const rel = path.relative(path.resolve(root), path.resolve(targetPath))
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

function validateRepository(repository, {
  allowedLocalRoots = ACCESSIBLE_CONTAINER_ROOTS,
  excludedLocalRoots = EXCLUDED_REPO_ROOTS,
} = {}) {
  if (typeof repository !== 'string' || !repository.length || repository.startsWith('-') || /[\s\0]/.test(repository)) {
    fail('bad-offsite', 'Use a local folder under /var/lib/zentra (outside backups) or an SFTP address for off-server backups.')
  }
  if (repository.startsWith('/')) {
    const resolved = path.resolve(repository)
    if (excludedLocalRoots.some(root => isSameOrInsideRoot(resolved, root))) {
      fail('bad-offsite', 'Local restic repositories must be outside /etc/zentra and /var/lib/zentra/backups so backups never copy themselves.')
    }
    if (!allowedLocalRoots.some(root => isInsideRoot(resolved, root))) {
      fail('bad-offsite', 'Local restic repositories must be inside /var/lib/zentra so Zentra can reach them.')
    }
    return resolved
  }
  if (!isRemoteRepository(repository)) {
    fail('bad-offsite', 'Use a local folder under /var/lib/zentra (outside backups) or an SFTP address for off-server backups.')
  }
  return repository
}

function checkPrivateFile(filePath, { code, label, allowedRoots, requirePrivateMode = true }) {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) {
    fail(code, `${label} must be an absolute path.`)
  }
  const resolved = path.resolve(filePath)
  if (allowedRoots && !allowedRoots.some(root => isInsideRoot(resolved, root))) {
    fail(code, `${label} must be inside ${allowedRoots.join(' or ')} so Zentra can reach it.`)
  }
  let stat
  try {
    stat = fs.lstatSync(resolved)
  } catch {
    fail(code, `${label} could not be found.`)
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid()
    || (requirePrivateMode && (stat.mode & 0o077) !== 0)) {
    fail(code, requirePrivateMode
      ? `${label} must be owned by root with mode 0600.`
      : `${label} must be a regular file owned by root.`)
  }
  return resolved
}

function checkPasswordFile(passwordFile, allowedRoots) {
  return checkPrivateFile(passwordFile, {
    code: 'insecure-password-file',
    label: 'The backup password file',
    allowedRoots,
    requirePrivateMode: true,
  })
}

function checkSshFiles({ sshKeyFile, knownHostsFile }, allowedRoots) {
  if (!sshKeyFile || !knownHostsFile) {
    fail('bad-offsite', 'SFTP off-server backups need --ssh-key and --known-hosts files inside /etc/zentra.')
  }
  const validKey = checkPrivateFile(sshKeyFile, {
    code: 'insecure-ssh-file',
    label: 'The SSH key file',
    allowedRoots,
    requirePrivateMode: true,
  })
  const validKnownHosts = checkPrivateFile(knownHostsFile, {
    code: 'insecure-ssh-file',
    label: 'The SSH known_hosts file',
    allowedRoots,
    requirePrivateMode: false,
  })
  return { sshKeyFile: validKey, knownHostsFile: validKnownHosts }
}

function sanitizeSshPath(filePath) {
  if (/[\s'"\\]/.test(filePath)) {
    fail('insecure-ssh-file', 'SSH credential paths must not contain spaces or quotes.')
  }
  return filePath
}

export function writeOffsiteConfig(etcDir, {
  repository,
  passwordFile,
  sshKeyFile,
  knownHostsFile,
  backupsDir = DEFAULT_BACKUP_DIR,
  allowedLocalRoots,
  excludedLocalRoots,
  allowedCredRoots,
}) {
  const defaultCredRoots = etcDir === '/etc/zentra' ? ['/etc/zentra'] : [etcDir]
  const repoRoots = allowedLocalRoots ?? (etcDir === '/etc/zentra' ? ACCESSIBLE_CONTAINER_ROOTS : [path.dirname(etcDir)])
  const excludedRoots = excludedLocalRoots ?? [etcDir, backupsDir, '/var/lib/zentra/update']
  const credRoots = allowedCredRoots ?? defaultCredRoots
  const validRepo = validateRepository(repository, { allowedLocalRoots: repoRoots, excludedLocalRoots: excludedRoots })
  const validPasswordFile = checkPasswordFile(passwordFile, credRoots)
  const data = { format: 1, repository: validRepo, passwordFile: validPasswordFile }
  if (isRemoteRepository(validRepo)) {
    const ssh = checkSshFiles({ sshKeyFile, knownHostsFile }, credRoots)
    data.sshKeyFile = sanitizeSshPath(ssh.sshKeyFile)
    data.knownHostsFile = sanitizeSshPath(ssh.knownHostsFile)
  }
  prepareDirectory(etcDir, 0o700)
  writeAtomic(path.join(etcDir, OFFSITE_CONFIG_FILE), JSON.stringify(data), { mode: 0o600 })
  return data
}

export function readOffsiteConfig(etcDir, { backupsDir = DEFAULT_BACKUP_DIR, allowedLocalRoots, excludedLocalRoots } = {}) {
  const bytes = readFile(path.join(etcDir, OFFSITE_CONFIG_FILE), 16384, 'bad-offsite', { privateFile: true })
  if (!bytes) return null
  const repoRoots = allowedLocalRoots ?? (etcDir === '/etc/zentra' ? ACCESSIBLE_CONTAINER_ROOTS : [path.dirname(etcDir)])
  const excludedRoots = excludedLocalRoots ?? [etcDir, backupsDir, '/var/lib/zentra/update']
  try {
    const data = JSON.parse(bytes.toString())
    if (data && data.format === 1 && typeof data.repository === 'string' && typeof data.passwordFile === 'string') {
      const cfg = {
        repository: validateRepository(data.repository, { allowedLocalRoots: repoRoots, excludedLocalRoots: excludedRoots }),
        passwordFile: data.passwordFile,
      }
      if (typeof data.sshKeyFile === 'string') cfg.sshKeyFile = data.sshKeyFile
      if (typeof data.knownHostsFile === 'string') cfg.knownHostsFile = data.knownHostsFile
      return cfg
    }
  } catch { /* fall through */ }
  fail('bad-offsite', 'The off-server backup settings could not be read.')
}

export function runResticBackup({ etcDir = '/etc/zentra', backupDir, run = spawnSync, allowedCredRoots } = {}) {
  const cfg = readOffsiteConfig(etcDir)
  if (!cfg) fail('no-offsite', 'Off-server backups are not configured.')
  const credRoots = allowedCredRoots ?? (etcDir === '/etc/zentra' ? ['/etc/zentra'] : [etcDir])
  checkPasswordFile(cfg.passwordFile, credRoots)
  const args = ['backup', '--json']
  if (cfg.repository.startsWith('sftp:')) {
    const ssh = checkSshFiles({ sshKeyFile: cfg.sshKeyFile, knownHostsFile: cfg.knownHostsFile }, credRoots)
    const keyPath = sanitizeSshPath(ssh.sshKeyFile)
    const hostsPath = sanitizeSshPath(ssh.knownHostsFile)
    args.push('-o', `sftp.args=-i ${keyPath} -o UserKnownHostsFile=${hostsPath} -o StrictHostKeyChecking=yes -o BatchMode=yes`)
  }
  args.push('--', backupDir)
  const secrets = loadSecretsSafe(etcDir)
  const env = {
    ...cleanEnv,
    RESTIC_REPOSITORY: cfg.repository,
    RESTIC_PASSWORD_FILE: cfg.passwordFile,
  }
  const result = run('restic', args, {
    env,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  })
  if (result.status !== 0 || result.error) {
    let pw = ''
    try { pw = fs.readFileSync(cfg.passwordFile, 'utf8').trim() } catch { /* ignore */ }
    const redactMap = pw ? { ...secrets, RESTIC_PASSWORD: pw } : secrets
    const detail = redactText(result.stderr || '', redactMap).trim()
    fail('offsite-failed', detail ? `Off-server backup failed (${detail.slice(0, 200)}).` : 'Off-server backup failed.')
  }
  return { ok: true, repository: cfg.repository }
}

export function finalizeBackupRun({
  etcDir,
  backupsDir,
  backupDir,
  manifest,
  kind,
  maxManifestBytes = MAX_MANIFEST_BYTES,
  readOffsite = readOffsiteConfig,
  uploadOffsite = runResticBackup,
  prune = pruneBackups,
  print = () => {},
}) {
  try {
    const cfg = readOffsite(etcDir)
    if (cfg) {
      uploadOffsite({ etcDir, backupDir })
      if (isRemoteRepository(cfg.repository)) {
        manifest.offsite = true
        print('Off-server copy saved.')
      } else {
        manifest.offsite = false
        manifest.localRestic = true
        print('Local restic snapshot saved. Backups are still only on this server.')
      }
      const manifestText = serializeManifest(manifest, maxManifestBytes)
      writeAtomic(path.join(backupDir, 'manifest.json'), manifestText, { mode: 0o600 })
    }
  } finally {
    if (['daily', 'weekly', 'pre-update'].includes(kind)) {
      prune({ backupsDir })
    }
  }
}

export function describeSchedule() {
  return 'Backup schedule: every night at 01:30. Restore test: once a month on the 1st at 03:30.'
}

export function manageSchedule({
  action,
  sourceDir = path.resolve(import.meta.dirname, 'systemd'),
  targetDir = DEFAULT_SYSTEMD_DIR,
  run = spawnSync,
} = {}) {
  if (!['enable', 'disable', 'status', 'install-units'].includes(action)) {
    fail('bad-command', 'Use backup schedule enable, disable, or status.')
  }
  const timers = ['zentra-backup.timer', 'zentra-backup-test.timer']
  const systemctl = args => run('systemctl', args, { env: cleanEnv, encoding: 'utf8' })

  if (action === 'install-units') {
    prepareDirectory(targetDir, 0o755)
    for (const unit of SYSTEMD_UNITS) {
      const content = fs.readFileSync(path.join(sourceDir, unit))
      writeAtomic(path.join(targetDir, unit), content, { mode: 0o644 })
    }
    return { ok: true, installed: true, message: 'Backup schedule files installed.' }
  }

  if (action === 'enable') {
    prepareDirectory(targetDir, 0o755)
    for (const unit of SYSTEMD_UNITS) {
      const content = fs.readFileSync(path.join(sourceDir, unit))
      writeAtomic(path.join(targetDir, unit), content, { mode: 0o644 })
    }
    const reload = systemctl(['daemon-reload'])
    if (reload.error?.code === 'ENOENT') {
      return { ok: false, message: 'systemd is not available on this server.' }
    }
    if (reload.status !== 0) {
      return { ok: false, message: 'Could not reload systemd.' }
    }
    const enable = systemctl(['enable', '--now', ...timers])
    if (enable.status !== 0 || enable.error) {
      return { ok: false, message: 'Could not enable the Zentra backup timers.' }
    }
    return { ok: true, enabled: true, message: describeSchedule() }
  }

  if (action === 'disable') {
    const disable = systemctl(['disable', '--now', ...timers])
    if (disable.error?.code === 'ENOENT') {
      return { ok: false, message: 'systemd is not available on this server.' }
    }
    if (disable.status !== 0) {
      return { ok: false, message: 'Could not disable the Zentra backup timers.' }
    }
    return { ok: true, enabled: false, message: 'Zentra backup timers disabled.' }
  }

  const backupCheck = systemctl(['is-enabled', 'zentra-backup.timer'])
  if (backupCheck.error?.code === 'ENOENT') {
    return { ok: false, enabled: false, message: 'systemd is not available on this server.' }
  }
  const testCheck = systemctl(['is-enabled', 'zentra-backup-test.timer'])
  if (testCheck.error?.code === 'ENOENT') {
    return { ok: false, enabled: false, message: 'systemd is not available on this server.' }
  }
  const backupEnabled = backupCheck.status === 0
  const testEnabled = testCheck.status === 0
  if (backupEnabled && testEnabled) {
    return { ok: true, enabled: true, message: describeSchedule() }
  }
  const missing = []
  if (!backupEnabled) missing.push('Nightly backup timer is disabled or missing.')
  if (!testEnabled) missing.push('Monthly restore test timer is disabled or missing.')
  return {
    ok: true,
    enabled: false,
    message: missing.join(' '),
  }
}
