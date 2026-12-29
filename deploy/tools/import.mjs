import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
} from 'node:crypto'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { isSafeRelativePath, redactText, sha256Hex } from './backup.mjs'
import { checkFormat, fail } from './release.mjs'
import { prepareDirectory, writeAtomic } from './state.mjs'
import { cleanEnv } from './verify.mjs'

export const EXPORT_MAGIC = Buffer.from('ZENTRA-EXPORT-1\n', 'utf8')
const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024
const MAX_DECOMPRESSED_BYTES = 512 * 1024 * 1024
const MAX_HEADER_BYTES = 4096
const SCRYPT_N = 16384
const SCRYPT_R = 8
const SCRYPT_P = 1
const KEY_BYTES = 32
const IV_BYTES = 12
const TAG_BYTES = 16
const DB_CONTAINER = 'zentra-db-1'
const STORAGE_CONTAINER = 'zentra-storage-1'

const SOURCE_KEY_FIELDS = Object.freeze([
  'join_code_encryption_key',
  'email_encryption_key',
  'notification_encryption_key',
  'supabase_service_role_key',
])

const SEEDED_TABLES = Object.freeze([
  'public.email_settings',
  'public.feature_flags',
  'public.platform_maintenance',
  'public.platform_settings',
  'public.platform_setup',
  'public.scan_blocked_alert_state',
  'public.scan_risk_catalogues',
  'public.scan_risk_types',
  'public.scanner_versions',
  'zentra_admission.settings',
  'storage.buckets',
])

export const EMPTY_CHECK_SQL = `/* __ZENTRA_EMPTY_CHECK__ */
select json_build_object(
  'auth.users', (select count(*) from auth.users),
  'public.workspaces', case when to_regclass('public.workspaces') is not null then (select count(*) from public.workspaces) else 0 end,
  'public.profiles', case when to_regclass('public.profiles') is not null then (select count(*) from public.profiles) else 0 end,
  'public.policies', case when to_regclass('public.policies') is not null then (select count(*) from public.policies) else 0 end,
  'public.platform_setup_owner', case when to_regclass('public.platform_setup') is not null then (select count(*) from public.platform_setup where owner_id is not null) else 0 end,
  'storage.objects', case when to_regclass('storage.objects') is not null then (select count(*) from storage.objects) else 0 end,
  'public.workspace_audit_log', case when to_regclass('public.workspace_audit_log') is not null then (select count(*) from public.workspace_audit_log) else 0 end,
  'public.platform_audit_log', case when to_regclass('public.platform_audit_log') is not null then (select count(*) from public.platform_audit_log) else 0 end
)::text;`

const EXTRACT_ENCRYPTED_SQL = `/* __ZENTRA_STAGE_EXTRACT__ */
select json_build_object(
  'counts', json_build_object(
    'auth.users', (select count(*) from auth.users),
    'public.workspaces', case when to_regclass('public.workspaces') is not null then (select count(*) from public.workspaces) else 0 end,
    'public.policies', case when to_regclass('public.policies') is not null then (select count(*) from public.policies) else 0 end,
    'public.platform_audit_log', case when to_regclass('public.platform_audit_log') is not null then (select count(*) from public.platform_audit_log) else 0 end,
    'public.workspace_audit_log', case when to_regclass('public.workspace_audit_log') is not null then (select count(*) from public.workspace_audit_log) else 0 end,
    'public.email_services', case when to_regclass('public.email_services') is not null then (select count(*) from public.email_services) else 0 end,
    'public.github_app_credentials', case when to_regclass('public.github_app_credentials') is not null then (select count(*) from public.github_app_credentials) else 0 end,
    'public.notification_channel_secrets', case when to_regclass('public.notification_channel_secrets') is not null then (select count(*) from public.notification_channel_secrets) else 0 end,
    'storage.objects', case when to_regclass('storage.objects') is not null then (select count(*) from storage.objects) else 0 end
  ),
  'records', json_build_object(
    'public.github_app_credentials', case when to_regclass('public.github_app_credentials') is not null then coalesce((select json_agg(json_build_object('singleton', singleton, 'encrypted_client_secret', encrypted_client_secret, 'encrypted_private_key', encrypted_private_key, 'encrypted_webhook_secret', encrypted_webhook_secret)) from public.github_app_credentials), '[]'::json) else '[]'::json end,
    'public.github_user_links', case when to_regclass('public.github_user_links') is not null then coalesce((select json_agg(json_build_object('user_id', user_id, 'access_token', access_token, 'refresh_token', refresh_token)) from public.github_user_links), '[]'::json) else '[]'::json end,
    'public.workspace_join_codes', case when to_regclass('public.workspace_join_codes') is not null then coalesce((select json_agg(json_build_object('id', id, 'code_ciphertext', code_ciphertext)) from public.workspace_join_codes where code_ciphertext is not null), '[]'::json) else '[]'::json end,
    'public.email_services', case when to_regclass('public.email_services') is not null then coalesce((select json_agg(json_build_object('id', id, 'username_ciphertext', username_ciphertext, 'credential_ciphertext', credential_ciphertext)) from public.email_services), '[]'::json) else '[]'::json end,
    'public.notification_channel_secrets', case when to_regclass('public.notification_channel_secrets') is not null then coalesce((select json_agg(json_build_object('channel_id', channel_id, 'webhook_url_ciphertext', webhook_url_ciphertext)) from public.notification_channel_secrets), '[]'::json) else '[]'::json end
  )
)::text;`

const DELETE_SEEDS_SQL = SEEDED_TABLES.map(table => `do $$ begin if to_regclass('${table}') is not null then delete from ${table}; end if; end $$;`).join('\n')

function buildPostImportCleanupSql({ openRegistration, version }) {
  const safeVersion = String(version ?? '').replace(/[^0-9A-Za-z._-]/g, '')
  const regUpdate = typeof openRegistration === 'boolean'
    ? `if to_regclass('public.feature_flags') is not null then
    insert into public.feature_flags (key, enabled)
    values ('openRegistration', ${openRegistration ? 'true' : 'false'})
    on conflict (key) do update set enabled = excluded.enabled;
  end if;`
    : ''
  return `do $$
declare
  v_job uuid;
begin
  if to_regclass('public.email_outbox') is not null then
    for v_job in
      select id from public.email_outbox
      where state in ('queued', 'sending')
      for update
    loop
      perform public.close_email(v_job, 'cancelled', 'imported');
    end loop;
  end if;
  if to_regclass('public.notification_channel_deliveries') is not null then
    update public.notification_channel_deliveries
    set state = 'cancelled',
        lease_token = null,
        lease_expires_at = null,
        finished_at = now(),
        last_error_code = 'imported',
        last_error_detail = null
    where state in ('queued', 'sending');
  end if;
  if to_regclass('public.workspace_email_invites') is not null then
    update public.workspace_email_invites
    set cancelled_at = now()
    where cancelled_at is null and consumed_at is null;
  end if;
  if to_regclass('zentra_proofs.accounts') is not null then
    delete from zentra_proofs.accounts where verified_at is null;
  end if;
  if to_regclass('zentra_proofs.resets') is not null then
    delete from zentra_proofs.resets;
  end if;
  if to_regclass('zentra_joins.email_proofs') is not null then
    delete from zentra_joins.email_proofs where consumed_at is null;
  end if;
  if to_regclass('auth.sessions') is not null then
    delete from auth.sessions;
  end if;
  if to_regclass('auth.refresh_tokens') is not null then
    delete from auth.refresh_tokens;
  end if;
  ${regUpdate}
  if to_regclass('public.platform_audit_log') is not null then
    insert into public.platform_audit_log (actor_id, actor_name, area, action, after)
    values (null, 'Zentra server', 'backup', 'backup.imported', jsonb_build_object('source', 'export', 'version', '${safeVersion}'));
  end if;
end $$;`
}

function normalizeSourceKeys(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    fail('damaged-archive', 'The export file is missing source key metadata.')
  }
  const out = {}
  for (const field of SOURCE_KEY_FIELDS) {
    const val = raw[field] ?? ''
    if (typeof val !== 'string') fail('damaged-archive', 'The export file has invalid key metadata.')
    out[field] = val
  }
  return out
}

function deriveArchiveKey(passphrase, salt, { n = SCRYPT_N, r = SCRYPT_R, p = SCRYPT_P } = {}) {
  return scryptSync(passphrase, salt, KEY_BYTES, {
    N: n,
    r,
    p,
    maxmem: 128 * 1024 * 1024,
  })
}

export function packEncryptedArchive(
  { manifest, sourceKeys, databaseSql, storageFiles = [] },
  passphrase,
  { allowUnsafePathsForTest = false } = {},
) {
  if (typeof passphrase !== 'string' || passphrase.length < 1) {
    fail('bad-command', 'A passphrase is required to encrypt the export file.')
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    fail('bad-command', 'Export manifest is missing.')
  }
  if (typeof databaseSql !== 'string') {
    fail('bad-command', 'Database dump is missing.')
  }

  const normalizedKeys = normalizeSourceKeys(sourceKeys)
  const filePayloads = []
  const dbBytes = Buffer.from(databaseSql, 'utf8')
  const keyBytes = Buffer.from(JSON.stringify(normalizedKeys), 'utf8')
  filePayloads.push({ path: 'database.sql', data: dbBytes })
  filePayloads.push({ path: 'source-keys.json', data: keyBytes })

  for (const item of storageFiles) {
    if (!item || typeof item.path !== 'string' || !Buffer.isBuffer(item.data)) {
      fail('bad-command', 'Invalid storage file entry for export.')
    }
    if (!allowUnsafePathsForTest && !isSafeRelativePath(item.path)) {
      fail('bad-command', 'Unsafe storage file path in export.')
    }
    filePayloads.push({ path: `storage/${item.path}`, data: item.data })
  }

  filePayloads.sort((a, b) => a.path.localeCompare(b.path))
  const manifestFiles = filePayloads.map(entry => ({
    path: entry.path,
    size: entry.data.length,
    sha256: sha256Hex(entry.data),
  }))

  const finalManifest = {
    format: 1,
    kind: 'zentra-export',
    ...manifest,
    files: manifestFiles,
  }
  const bundle = {
    manifest: finalManifest,
    files: filePayloads.map(entry => ({
      path: entry.path,
      data: entry.data.toString('base64'),
    })),
  }
  const compressed = gzipSync(Buffer.from(JSON.stringify(bundle), 'utf8'))
  const salt = randomBytes(16)
  const iv = randomBytes(IV_BYTES)
  const key = deriveArchiveKey(passphrase, salt)
  const headerLine = Buffer.from(
    JSON.stringify({
      format: 1,
      kdf: 'scrypt',
      salt: salt.toString('hex'),
      n: SCRYPT_N,
      r: SCRYPT_R,
      p: SCRYPT_P,
      iv: iv.toString('hex'),
      cipher: 'aes-256-gcm',
    }) + '\n',
    'utf8',
  )
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(headerLine)
  const ciphertext = Buffer.concat([cipher.update(compressed), cipher.final()])
  const authTag = cipher.getAuthTag()
  return Buffer.concat([EXPORT_MAGIC, headerLine, ciphertext, authTag])
}

function damagedArchive(message = 'This export file is damaged or the passphrase is wrong.') {
  fail('damaged-archive', message)
}

function validateManifest(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) damagedArchive()
  checkFormat(manifest.format, 'damaged-archive')
  if (manifest.kind !== 'zentra-export') damagedArchive()
  if (typeof manifest.createdAt !== 'string' || Number.isNaN(new Date(manifest.createdAt).getTime())) damagedArchive()
  if (typeof manifest.version !== 'string' || !manifest.version.length) damagedArchive()
  if (!Number.isInteger(manifest.postgresMajor) || manifest.postgresMajor < 1) damagedArchive()
  if (!Array.isArray(manifest.migrations) || manifest.migrations.some(item => typeof item !== 'string' || !item.length)) damagedArchive()
  if (manifest.openRegistration !== null && manifest.openRegistration !== undefined && typeof manifest.openRegistration !== 'boolean') {
    damagedArchive()
  }
  if (!manifest.counts || typeof manifest.counts !== 'object' || Array.isArray(manifest.counts)) damagedArchive()
  if (!Array.isArray(manifest.files)) damagedArchive()
  const seen = new Set()
  for (const item of manifest.files) {
    if (!item || typeof item !== 'object' || !isSafeRelativePath(item.path)) {
      damagedArchive('The export file contains an unsafe file path.')
    }
    if (seen.has(item.path)) damagedArchive('The export file lists the same file twice.')
    seen.add(item.path)
    if (!Number.isSafeInteger(item.size) || item.size < 0 || !/^[a-f0-9]{64}$/.test(item.sha256)) {
      damagedArchive('The export file contains an invalid file checksum.')
    }
  }
  if (!seen.has('database.sql') || !seen.has('source-keys.json')) {
    damagedArchive('The export file is missing required data.')
  }
  return manifest
}

export function unpackEncryptedArchive(rawBytes, passphrase) {
  if (typeof passphrase !== 'string' || !passphrase.length) {
    damagedArchive('Enter the passphrase for this export file.')
  }
  if (!Buffer.isBuffer(rawBytes) || rawBytes.length < EXPORT_MAGIC.length + 2 + TAG_BYTES) {
    damagedArchive()
  }
  if (!rawBytes.subarray(0, EXPORT_MAGIC.length).equals(EXPORT_MAGIC)) {
    damagedArchive()
  }
  const newlineIdx = rawBytes.indexOf(0x0a, EXPORT_MAGIC.length)
  if (newlineIdx < 0 || newlineIdx - EXPORT_MAGIC.length > MAX_HEADER_BYTES) {
    damagedArchive()
  }
  const headerLine = rawBytes.subarray(EXPORT_MAGIC.length, newlineIdx + 1)
  let header
  try {
    header = JSON.parse(headerLine.toString('utf8'))
  } catch {
    damagedArchive()
  }
  if (
    !header || typeof header !== 'object' || Array.isArray(header)
    || header.format !== 1 || header.kdf !== 'scrypt' || header.cipher !== 'aes-256-gcm'
    || typeof header.salt !== 'string' || !/^[a-f0-9]{32}$/.test(header.salt)
    || typeof header.iv !== 'string' || !/^[a-f0-9]{24}$/.test(header.iv)
    || !Number.isInteger(header.n) || header.n < 16384 || header.n > 131072 || (header.n & (header.n - 1)) !== 0
    || header.r !== 8 || header.p !== 1
  ) {
    damagedArchive()
  }
  const body = rawBytes.subarray(newlineIdx + 1)
  if (body.length < TAG_BYTES) damagedArchive()
  const ciphertext = body.subarray(0, body.length - TAG_BYTES)
  const authTag = body.subarray(body.length - TAG_BYTES)

  let compressed
  try {
    const key = deriveArchiveKey(passphrase, Buffer.from(header.salt, 'hex'), {
      n: header.n, r: header.r, p: header.p,
    })
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(header.iv, 'hex'))
    decipher.setAAD(headerLine)
    decipher.setAuthTag(authTag)
    compressed = Buffer.concat([decipher.update(ciphertext), decipher.final()])
  } catch {
    damagedArchive()
  }

  let bundle
  try {
    const plain = gunzipSync(compressed, { maxOutputLength: MAX_DECOMPRESSED_BYTES })
    bundle = JSON.parse(plain.toString('utf8'))
  } catch {
    damagedArchive()
  }
  if (!bundle || typeof bundle !== 'object' || !Array.isArray(bundle.files)) damagedArchive()

  const manifest = validateManifest(bundle.manifest)
  const expectedByPath = new Map(manifest.files.map(item => [item.path, item]))
  const seen = new Set()
  const fileMap = new Map()
  for (const entry of bundle.files) {
    if (!entry || typeof entry.path !== 'string' || typeof entry.data !== 'string') damagedArchive()
    if (!isSafeRelativePath(entry.path)) damagedArchive('The export file contains an unsafe file path.')
    if (seen.has(entry.path) || !expectedByPath.has(entry.path)) {
      damagedArchive('The export file contains unexpected files.')
    }
    seen.add(entry.path)
    const data = Buffer.from(entry.data, 'base64')
    const expected = expectedByPath.get(entry.path)
    if (data.length !== expected.size || sha256Hex(data) !== expected.sha256) {
      damagedArchive('A file inside the export failed its integrity check.')
    }
    fileMap.set(entry.path, data)
  }
  if (seen.size !== expectedByPath.size) {
    damagedArchive('The export file is missing one or more files.')
  }

  const databaseSql = fileMap.get('database.sql').toString('utf8')
  let parsedKeys
  try {
    parsedKeys = JSON.parse(fileMap.get('source-keys.json').toString('utf8'))
  } catch {
    damagedArchive('The export file has unreadable key metadata.')
  }
  const sourceKeys = normalizeSourceKeys(parsedKeys)
  const storageFiles = []
  for (const [entryPath, data] of fileMap.entries()) {
    if (entryPath.startsWith('storage/')) {
      const rel = entryPath.slice('storage/'.length)
      if (!isSafeRelativePath(rel)) damagedArchive('The export file contains an unsafe picture path.')
      storageFiles.push({ path: rel, data })
    }
  }
  return { manifest, sourceKeys, databaseSql, storageFiles }
}

function readArchiveFile(archivePath) {
  let fd
  try {
    const { O_RDONLY, O_NONBLOCK, O_NOFOLLOW } = fs.constants
    fd = fs.openSync(archivePath, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
    const stat = fs.fstatSync(fd)
    if (!stat.isFile() || stat.size > MAX_ARCHIVE_BYTES) {
      damagedArchive('The export file is unreadable or too large.')
    }
    const buf = Buffer.allocUnsafe(stat.size)
    const read = fs.readSync(fd, buf, 0, stat.size, 0)
    if (read !== stat.size) damagedArchive()
    return buf
  } catch (error) {
    if (error.code === 'damaged-archive') throw error
    fail('damaged-archive', 'Could not read the export file.')
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

function migrationVersionKey(name) {
  const match = /^(\d{14})/.exec(String(name ?? '').trim())
  return match ? match[1] : String(name ?? '').trim()
}

function migrationsEqual(left, right) {
  const a = [...new Set(left.map(migrationVersionKey).filter(Boolean))].sort()
  const b = [...new Set(right.map(migrationVersionKey).filter(Boolean))].sort()
  return a.length === b.length && a.every((val, i) => val === b[i])
}

function defaultRunDb(sql, { secrets = {}, run = spawnSync } = {}) {
  const result = run(
    'docker',
    ['exec', '-i', '-u', 'postgres', DB_CONTAINER, 'psql', '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-d', 'postgres'],
    {
      env: { ...cleanEnv, DOCKER_HOST: 'unix:///var/run/docker.sock' },
      input: sql,
      encoding: 'utf8',
      maxBuffer: 128 * 1024 * 1024,
    },
  )
  if (result.status !== 0 || result.error) {
    const detail = redactText(result.stderr || '', secrets).trim()
    fail('import-failed', detail ? `Database import failed (${detail.slice(0, 200)}).` : 'Database import failed.')
  }
  return result.stdout ?? ''
}

function defaultRunReencrypt(payload, { etcDir, releaseDir, release, secrets = {}, run = spawnSync } = {}) {
  const composeArgs = [
    'compose', '--project-name', 'zentra', '--project-directory', releaseDir,
    '--env-file', path.join(etcDir, 'settings.env'),
    '--env-file', path.join(etcDir, 'secrets.env'),
    '--env-file', path.join(releaseDir, 'images.env'),
    '--file', path.join(releaseDir, 'compose.yml'),
    'run', '--rm', '-T', '--no-deps', '--network', 'none',
    'api', 'python', '-m', 'policydesk_api.services.reencrypt', '--format', 'sql', '--no-transaction',
  ]
  const result = run('docker', composeArgs, {
    env: { ...cleanEnv, DOCKER_HOST: 'unix:///var/run/docker.sock' },
    input: JSON.stringify(payload),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  if (result.status !== 0 || result.error) {
    const detail = redactText(result.stderr || '', secrets).trim()
    fail(
      'reencrypt-failed',
      detail ? `Could not re-encrypt saved secrets (${detail.slice(0, 200)}).` : 'Could not re-encrypt saved secrets.',
    )
  }
  if (release && typeof result.stderr === 'string' && result.stderr.trim()) {
    // Summary line contains only counts, never secrets.
  }
  return { sql: result.stdout ?? '', summary: redactText(result.stderr ?? '', secrets).trim() }
}

function writeStorageFiles(storageDir, storageFiles) {
  const writtenFiles = []
  const createdDirs = []
  try {
    prepareDirectory(storageDir, 0o750)
    for (const item of storageFiles) {
      if (!isSafeRelativePath(item.path)) {
        fail('damaged-archive', 'The export file contains an unsafe picture path.')
      }
      const destPath = path.join(storageDir, item.path)
      const relParts = item.path.split('/')
      let cursor = storageDir
      for (const part of relParts.slice(0, -1)) {
        cursor = path.join(cursor, part)
        if (!fs.existsSync(cursor)) {
          fs.mkdirSync(cursor, { mode: 0o750 })
          createdDirs.push(cursor)
        } else if (fs.lstatSync(cursor).isSymbolicLink()) {
          fail('import-failed', 'Target picture folder contains an unexpected link.')
        }
      }
      writeAtomic(destPath, item.data, { mode: 0o640 })
      writtenFiles.push(destPath)
    }
    return { writtenFiles, createdDirs }
  } catch (error) {
    rollbackStorageFiles({ writtenFiles, createdDirs })
    throw error
  }
}

function rollbackStorageFiles({ writtenFiles, createdDirs }) {
  for (const file of [...writtenFiles].reverse()) {
    fs.rmSync(file, { force: true })
  }
  for (const dir of [...createdDirs].reverse()) {
    try { fs.rmdirSync(dir) } catch { /* ignore non-empty */ }
  }
}

function copyStorageToContainer(storageFiles, { secrets = {}, run = spawnSync } = {}) {
  const tmpRoot = fs.mkdtempSync('/tmp/zentra-import-storage-')
  try {
    fs.chmodSync(tmpRoot, 0o700)
    writeStorageFiles(tmpRoot, storageFiles)
    const result = run('docker', ['cp', `${tmpRoot}/.`, `${STORAGE_CONTAINER}:/var/lib/storage`], {
      env: { ...cleanEnv, DOCKER_HOST: 'unix:///var/run/docker.sock' },
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
    })
    if (result.status !== 0 || result.error) {
      const detail = redactText(result.stderr || '', secrets).trim()
      fail('import-failed', detail ? `Could not import pictures (${detail.slice(0, 200)}).` : 'Could not import pictures.')
    }
    return { writtenFiles: [], createdDirs: [], containerUsed: true }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
}

function clearContainerStorage({ run = spawnSync } = {}) {
  run(
    'docker',
    ['exec', STORAGE_CONTAINER, 'sh', '-eu', '-c', 'find /var/lib/storage -mindepth 1 -maxdepth 1 -exec rm -rf {} +'],
    { env: { ...cleanEnv, DOCKER_HOST: 'unix:///var/run/docker.sock' }, stdio: 'ignore' },
  )
}

function parseJsonLine(text, code, message) {
  const lines = String(text ?? '').split('\n').map(line => line.trim()).filter(Boolean)
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]
    if (!line.startsWith('{')) continue
    try {
      const parsed = JSON.parse(line)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
    } catch { /* keep searching */ }
  }
  fail(code, message)
}

export async function importInstallation({
  archivePath,
  passphrase,
  storageDir,
  etcDir = '/etc/zentra',
  releaseDir,
  release,
  targetVersion,
  targetPostgresMajor,
  targetKeys,
  yes = false,
  keepOpenRegistration,
  ask,
  print = () => {},
  compose = () => '',
  runDb,
  runReencrypt,
  run = spawnSync,
} = {}) {
  if (!archivePath || typeof archivePath !== 'string') {
    fail('bad-command', 'Use: sudo zentra import <file>')
  }

  // 1. Read, authenticate, decompress and checksum-verify the encrypted archive.
  const rawBytes = readArchiveFile(archivePath)
  const unpacked = unpackEncryptedArchive(rawBytes, passphrase)
  const { manifest, sourceKeys, databaseSql, storageFiles } = unpacked
  const secrets = { ...sourceKeys, ...(targetKeys ?? {}) }

  // 2. Check exact Zentra version, Postgres major, and applied migrations.
  if (targetVersion !== undefined && manifest.version !== targetVersion) {
    fail(
      'wrong-version',
      `This export is from Zentra ${manifest.version}, but this server runs Zentra ${targetVersion}. Install the same version first.`,
    )
  }
  if (targetPostgresMajor !== undefined && manifest.postgresMajor !== targetPostgresMajor) {
    fail(
      'wrong-postgres-version',
      `This export uses Postgres ${manifest.postgresMajor}, but this server uses Postgres ${targetPostgresMajor}.`,
    )
  }
  const serverMigrationsRaw = compose('readMigrations') ?? ''
  const serverMigrations = serverMigrationsRaw.split('\n').map(s => s.trim()).filter(Boolean)
  if (serverMigrations.length > 0 && !migrationsEqual(manifest.migrations, serverMigrations)) {
    fail(
      'wrong-schema',
      'This export does not match the database schema on this server. Install the same Zentra version first.',
    )
  }

  const execDb = runDb ?? (sql => defaultRunDb(sql, { secrets, run }))
  const execReencrypt = runReencrypt ?? (payload => defaultRunReencrypt(payload, { etcDir, releaseDir, release, secrets, run }))

  // 3. Refuse if target server has any data at all.
  const emptyCheck = parseJsonLine(
    execDb(EMPTY_CHECK_SQL, { queryOnly: true }),
    'import-failed',
    'Could not check whether this server is empty.',
  )
  const nonEmptyFields = Object.entries(emptyCheck).filter(([, count]) => Number(count) > 0)
  if (nonEmptyFields.length > 0) {
    fail('target-not-empty', 'This server already has data. Import works only on a new, empty Zentra server.')
  }

  // 4. Confirm open registration policy before changing anything.
  let finalOpenRegistration = manifest.openRegistration ?? null
  if (manifest.openRegistration === true) {
    if (typeof keepOpenRegistration === 'boolean') {
      finalOpenRegistration = keepOpenRegistration
    } else if (yes) {
      finalOpenRegistration = false
    } else if (typeof ask === 'function') {
      const answer = String(await ask('Anyone who can reach this server can register. Keep it that way? [y/N] ')).trim().toLowerCase()
      finalOpenRegistration = answer === 'y' || answer === 'yes'
    } else {
      finalOpenRegistration = false
    }
  }

  // 5. Stop app services while keeping Postgres running.
  compose('stopApp')

  // 6. Phase 1: Dry-run load in a rolled-back transaction to validate SQL, extract counts & encrypted rows.
  //    Nothing is committed to workspace_audit_log until re-encryption succeeds.
  const stageSql = [
    'BEGIN;',
    'SET session_replication_role = replica;',
    DELETE_SEEDS_SQL,
    databaseSql,
    EXTRACT_ENCRYPTED_SQL,
    'ROLLBACK;',
  ].join('\n')
  const staged = parseJsonLine(
    execDb(stageSql, { queryOnly: false }),
    'import-failed',
    'Could not validate the database export against this server.',
  )
  const importedCounts = staged.counts ?? {}
  for (const [table, expected] of Object.entries(manifest.counts)) {
    if (Number(importedCounts[table] ?? 0) !== Number(expected)) {
      fail('count-mismatch', `Row count mismatch for ${table}. Nothing was imported.`)
    }
  }

  // 7. Phase 2: Re-encrypt ALL secrets from source keys to target server keys in memory.
  const reencrypted = execReencrypt({
    source_keys: sourceKeys,
    target_keys: targetKeys ?? {},
    records: staged.records ?? {},
  })

  // 8. Copy pictures; roll back if Phase 3 commit fails.
  const storageHandle = storageFiles.length === 0
    ? { writtenFiles: [], createdDirs: [], containerUsed: false }
    : storageDir
      ? { ...writeStorageFiles(storageDir, storageFiles), containerUsed: false }
      : copyStorageToContainer(storageFiles, { secrets, run })

  // 9. Phase 3: Commit data, re-encrypted secrets, and queue/session cleanup in ONE atomic transaction.
  const commitSql = [
    'BEGIN;',
    'SET session_replication_role = replica;',
    DELETE_SEEDS_SQL,
    databaseSql,
    reencrypted.sql ?? '',
    'SET session_replication_role = DEFAULT;',
    buildPostImportCleanupSql({ openRegistration: finalOpenRegistration, version: manifest.version }),
    'COMMIT;',
  ].join('\n')
  try {
    execDb(commitSql, { queryOnly: false })
  } catch (error) {
    if (storageHandle.containerUsed) {
      clearContainerStorage({ run })
    } else {
      rollbackStorageFiles(storageHandle)
    }
    throw error
  }

  // 10. Start Zentra services now that everything is verified and committed.
  compose('up')

  const reencryptedTotal = Object.values(reencrypted.counts ?? {}).reduce((sum, n) => sum + Number(n), 0)
  print(redactText(`Imported Zentra ${manifest.version} data (${storageFiles.length} picture file(s)).`, secrets))
  if (reencrypted.summary) {
    print(reencrypted.summary)
  } else {
    print(`Re-encrypted ${reencryptedTotal} secret row(s) with this server's encryption keys.`)
  }
  print('All queued emails, channel deliveries, open links, and sessions were cleared. Everyone signs in once more.')
  if (finalOpenRegistration === true) {
    print('Open registration is enabled on this server.')
  } else if (finalOpenRegistration === false) {
    print('Open registration is off. New people need an invite link or join code.')
  }
  print('Update your GitHub App callback and webhook addresses to point at this server.')
  if (manifest.sourceKeySource === 'supabase_service_role_key') {
    print('Note: the old installation used its local default key. Create new GitHub App keys after checking your data.')
  }

  return {
    ok: true,
    version: manifest.version,
    counts: importedCounts,
    reencryptedCounts: reencrypted.counts ?? {},
    storageFileCount: storageFiles.length,
    openRegistration: finalOpenRegistration,
  }
}
