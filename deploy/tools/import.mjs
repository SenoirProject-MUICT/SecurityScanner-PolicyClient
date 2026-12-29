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
import { prepareDirectory } from './state.mjs'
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
const DEFAULT_TARGET_STORAGE_BUCKET = 'zentra'
const DEFAULT_TARGET_STORAGE_TENANT = 'zentra'

function mapStorageFilesToTarget(storageFiles, manifest, {
  targetBucket = DEFAULT_TARGET_STORAGE_BUCKET,
  targetTenant = DEFAULT_TARGET_STORAGE_TENANT,
} = {}) {
  const prefix = `${targetBucket}/${targetTenant}`
  if (manifest?.storageLayout === 'logical-v1') {
    return storageFiles.map(item => {
      validateStorageFilePath(item.path)
      return { path: `${prefix}/${item.path}`, data: item.data }
    })
  }
  const objects = Array.isArray(manifest?.storageObjects) ? manifest.storageObjects : null
  if (!objects) {
    return storageFiles.map(item => {
      validateStorageFilePath(item.path)
      return { path: `${prefix}/${item.path}`, data: item.data }
    })
  }
  const byLogicalKey = new Map()
  for (const item of storageFiles) {
    validateStorageFilePath(item.path)
    const parts = item.path.split('/')
    for (const skip of [0, 1, 2]) {
      if (parts.length <= skip) continue
      const candidate = parts.slice(skip).join('/')
      if (!byLogicalKey.has(candidate)) byLogicalKey.set(candidate, [])
      byLogicalKey.get(candidate).push(item)
    }
  }
  return objects.map(obj => {
    if (!obj || typeof obj.bucket_id !== 'string' || typeof obj.name !== 'string') {
      fail('damaged-archive', 'The export file has invalid picture metadata.')
    }
    const cleanName = obj.name.replace(/^\/+/, '')
    const hasVersion = typeof obj.version === 'string' && obj.version.length > 0
    const expectedKey = hasVersion
      ? `${obj.bucket_id}/${cleanName}/${obj.version}`
      : `${obj.bucket_id}/${cleanName}`
    const matches = byLogicalKey.get(expectedKey) ?? []
    if (matches.length !== 1) {
      fail('damaged-archive', 'The export file is missing or has ambiguous picture files.')
    }
    return { path: `${prefix}/${expectedKey}`, data: matches[0].data }
  })
}

const SOURCE_KEY_FIELDS = Object.freeze([
  'join_code_encryption_key',
  'email_encryption_key',
  'notification_encryption_key',
  'two_step_encryption_key',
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
    'private.user_totp', case when to_regclass('private.user_totp') is not null then (select count(*) from private.user_totp) else 0 end,
    'storage.objects', case when to_regclass('storage.objects') is not null then (select count(*) from storage.objects) else 0 end
  ),
  'records', json_build_object(
    'public.github_app_credentials', case when to_regclass('public.github_app_credentials') is not null then coalesce((select json_agg(json_build_object('singleton', singleton, 'encrypted_client_secret', encrypted_client_secret, 'encrypted_private_key', encrypted_private_key, 'encrypted_webhook_secret', encrypted_webhook_secret)) from public.github_app_credentials), '[]'::json) else '[]'::json end,
    'public.github_user_links', case when to_regclass('public.github_user_links') is not null then coalesce((select json_agg(json_build_object('user_id', user_id, 'access_token', access_token, 'refresh_token', refresh_token)) from public.github_user_links), '[]'::json) else '[]'::json end,
    'public.workspace_join_codes', case when to_regclass('public.workspace_join_codes') is not null then coalesce((select json_agg(json_build_object('id', id, 'code_ciphertext', code_ciphertext)) from public.workspace_join_codes where code_ciphertext is not null), '[]'::json) else '[]'::json end,
    'public.email_services', case when to_regclass('public.email_services') is not null then coalesce((select json_agg(json_build_object('id', id, 'username_ciphertext', username_ciphertext, 'credential_ciphertext', credential_ciphertext)) from public.email_services), '[]'::json) else '[]'::json end,
    'public.notification_channel_secrets', case when to_regclass('public.notification_channel_secrets') is not null then coalesce((select json_agg(json_build_object('channel_id', channel_id, 'webhook_url_ciphertext', webhook_url_ciphertext)) from public.notification_channel_secrets), '[]'::json) else '[]'::json end,
    'private.user_totp', case when to_regclass('private.user_totp') is not null then coalesce((select json_agg(json_build_object('user_id', user_id, 'secret_ciphertext', secret_ciphertext, 'pending_secret_ciphertext', pending_secret_ciphertext)) from private.user_totp where secret_ciphertext is not null or pending_secret_ciphertext is not null), '[]'::json) else '[]'::json end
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
  if to_regclass('private.mfa_pending_sign_ins') is not null then
    delete from private.mfa_pending_sign_ins;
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

export function splitDatabaseSql(databaseSql) {
  const dataLines = []
  const sequenceStatements = []
  let inCopy = false
  const setvalPattern = /^\s*SELECT\s+pg_catalog\.setval\(\s*'([a-zA-Z0-9_."]+)'\s*,\s*(-?\d+)\s*,\s*(true|false)\s*\)\s*;\s*$/i
  const anySetvalPattern = /^\s*SELECT\s+pg_catalog\.setval\(/i

  for (const line of String(databaseSql ?? '').split('\n')) {
    if (inCopy) {
      dataLines.push(line)
      if (line === '\\.') inCopy = false
      continue
    }
    if (/^\s*COPY\s+.+\s+FROM\s+stdin\s*;\s*$/i.test(line)) {
      inCopy = true
      dataLines.push(line)
      continue
    }
    const match = setvalPattern.exec(line)
    if (match) {
      const seqName = match[1]
      const value = BigInt(match[2])
      const isCalled = match[3].toLowerCase() === 'true'
      const nextVal = isCalled ? value + 1n : value
      sequenceStatements.push(
        `DO $$ BEGIN IF to_regclass('${seqName}') IS NOT NULL THEN ALTER SEQUENCE ${seqName} RESTART WITH ${nextVal.toString()}; END IF; END $$;`,
      )
      continue
    }
    if (anySetvalPattern.test(line)) {
      sequenceStatements.push(line)
      continue
    }
    dataLines.push(line)
  }

  return {
    dataSql: dataLines.join('\n'),
    sequenceSql: sequenceStatements.join('\n'),
  }
}

const API_IMAGE_PATTERN = /^ghcr\.io\/[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)+@sha256:[a-f0-9]{64}$/

export function defaultRunReencrypt(payload, { release, secrets = {}, run = spawnSync } = {}) {
  const apiImage = release?.images?.api
  if (typeof apiImage !== 'string' || !API_IMAGE_PATTERN.test(apiImage)) {
    fail('reencrypt-failed', 'Verified API image is missing.')
  }
  const dockerArgs = [
    'run', '--rm', '-i', '--network', 'none', '--read-only',
    '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true',
    apiImage,
    'python', '-m', 'policydesk_api.services.reencrypt', '--format', 'sql', '--no-transaction',
  ]
  const result = run('docker', dockerArgs, {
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
  return { sql: result.stdout ?? '', summary: redactText(result.stderr ?? '', secrets).trim() }
}

function validateStorageFilePath(relPath) {
  if (!isSafeRelativePath(relPath) || /[\r\n]/.test(relPath)) {
    fail('damaged-archive', 'The export file contains an unsafe picture path.')
  }
}

function writeFileExclusive(destPath, data, mode = 0o640) {
  const { O_WRONLY, O_CREAT, O_EXCL, O_NOFOLLOW } = fs.constants
  const fd = fs.openSync(destPath, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, mode)
  try {
    fs.writeFileSync(fd, data)
    fs.fchmodSync(fd, mode)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
}

function writeStorageFiles(storageDir, storageFiles) {
  const writtenFiles = []
  const createdDirs = []
  try {
    prepareDirectory(storageDir, 0o750)
    // Preflight: refuse to overwrite any existing file or traverse symlinks.
    for (const item of storageFiles) {
      validateStorageFilePath(item.path)
      const relParts = item.path.split('/')
      let cursor = storageDir
      for (const part of relParts.slice(0, -1)) {
        cursor = path.join(cursor, part)
        let stat
        try { stat = fs.lstatSync(cursor) } catch (err) {
          if (err.code === 'ENOENT') break
          throw err
        }
        if (stat.isSymbolicLink() || !stat.isDirectory()) {
          fail('import-failed', 'Target picture folder contains an unexpected link or file.')
        }
      }
      const destPath = path.join(storageDir, item.path)
      let destExists = false
      try {
        fs.lstatSync(destPath)
        destExists = true
      } catch (err) {
        if (err.code !== 'ENOENT') throw err
      }
      if (destExists) {
        fail('import-failed', 'Target picture folder already contains a file with the same name.')
      }
    }

    for (const item of storageFiles) {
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
      writeFileExclusive(destPath, item.data, 0o640)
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

const CONTAINER_CHECK_SCRIPT = `
set -eu
for rel in "$@"; do
  p="/var/lib/storage/$rel"
  if [ -e "$p" ] || [ -L "$p" ]; then
    exit 42
  fi
done
`

const CONTAINER_WRITE_SCRIPT = `
set -eu
rel="$1"
dest="/var/lib/storage/$rel"
if [ -e "$dest" ] || [ -L "$dest" ]; then
  exit 42
fi
cur="/var/lib/storage"
dir_part=$(dirname "$rel")
if [ "$dir_part" != "." ]; then
  oldifs=$IFS
  IFS=/
  for part in $dir_part; do
    cur="$cur/$part"
    if [ -L "$cur" ]; then
      exit 43
    fi
    if [ ! -e "$cur" ]; then
      mkdir "$cur"
      chmod 0750 "$cur"
      printf 'DIR:%s\n' "$cur"
    elif [ ! -d "$cur" ]; then
      exit 43
    fi
  done
  IFS=$oldifs
fi
set -C
if ! : > "$dest" 2>/dev/null; then
  exit 42
fi
set +C
printf 'FILE:%s\n' "$dest"
cat > "$dest"
chmod 0640 "$dest"
`

function rollbackContainerStorage({ createdFiles, createdDirs, run = spawnSync }) {
  const env = { ...cleanEnv, DOCKER_HOST: 'unix:///var/run/docker.sock' }
  if (createdFiles.length > 0) {
    run(
      'docker',
      ['exec', STORAGE_CONTAINER, 'rm', '-f', '--', ...[...createdFiles].reverse()],
      { env, stdio: 'ignore' },
    )
  }
  if (createdDirs.length > 0) {
    run(
      'docker',
      ['exec', STORAGE_CONTAINER, 'sh', '-c', 'for d in "$@"; do rmdir -- "$d" 2>/dev/null || true; done', '_', ...[...createdDirs].reverse()],
      { env, stdio: 'ignore' },
    )
  }
}

function recordCreatedContainerPaths(output, createdFiles, createdDirs) {
  for (const line of String(output ?? '').split('\n')) {
    if (line.startsWith('DIR:')) {
      const dir = line.slice(4)
      if (dir.startsWith('/var/lib/storage/')) createdDirs.push(dir)
    } else if (line.startsWith('FILE:')) {
      const file = line.slice(5)
      if (file.startsWith('/var/lib/storage/')) createdFiles.push(file)
    }
  }
}

export function copyStorageToContainer(storageFiles, { secrets = {}, run = spawnSync } = {}) {
  const env = { ...cleanEnv, DOCKER_HOST: 'unix:///var/run/docker.sock' }
  for (const item of storageFiles) validateStorageFilePath(item.path)

  // Preflight check in batches so we never overwrite or delete pre-existing files.
  const batchSize = 200
  for (let i = 0; i < storageFiles.length; i += batchSize) {
    const batch = storageFiles.slice(i, i + batchSize).map(item => item.path)
    const check = run(
      'docker',
      ['exec', STORAGE_CONTAINER, 'sh', '-c', CONTAINER_CHECK_SCRIPT, '_', ...batch],
      { env, encoding: 'utf8', maxBuffer: 1024 * 1024 },
    )
    if (check.status === 42) {
      fail('import-failed', 'Target picture folder already contains a file with the same name.')
    }
    if (check.status !== 0 || check.error) {
      const detail = redactText(check.stderr || '', secrets).trim()
      fail('import-failed', detail ? `Could not inspect the target picture folder (${detail.slice(0, 200)}).` : 'Could not inspect the target picture folder.')
    }
  }

  const createdFiles = []
  const createdDirs = []
  try {
    for (const item of storageFiles) {
      const result = run(
        'docker',
        ['exec', '-i', STORAGE_CONTAINER, 'sh', '-c', CONTAINER_WRITE_SCRIPT, '_', item.path],
        {
          env,
          input: item.data,
          encoding: 'utf8',
          maxBuffer: 4 * 1024 * 1024,
        },
      )
      recordCreatedContainerPaths(result.stdout, createdFiles, createdDirs)
      if (result.status === 42) {
        fail('import-failed', 'Target picture folder already contains a file with the same name.')
      }
      if (result.status === 43) {
        fail('import-failed', 'Target picture folder contains an unexpected link or file.')
      }
      if (result.status !== 0 || result.error) {
        const detail = redactText(result.stderr || '', secrets).trim()
        fail('import-failed', detail ? `Could not import pictures (${detail.slice(0, 200)}).` : 'Could not import pictures.')
      }
    }
    return { writtenFiles: [], createdDirs, createdFiles, containerUsed: true }
  } catch (error) {
    rollbackContainerStorage({ createdFiles, createdDirs, run })
    throw error
  }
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
  targetStorageBucket = DEFAULT_TARGET_STORAGE_BUCKET,
  targetStorageTenant = DEFAULT_TARGET_STORAGE_TENANT,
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
  if (!migrationsEqual(manifest.migrations, serverMigrations)) {
    fail(
      'wrong-schema',
      'This export does not match the database schema on this server. Install the same Zentra version first.',
    )
  }

  const execDb = runDb ?? (sql => defaultRunDb(sql, { secrets, run }))
  const execReencrypt = runReencrypt ?? (payload => defaultRunReencrypt(payload, { release, secrets, run }))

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

  const { dataSql, sequenceSql } = splitDatabaseSql(databaseSql)

  // 5. Stop app services while keeping Postgres running.
  compose('stopApp')

  let storageHandle = null
  let committed = false
  let importedCounts = {}
  let reencrypted = { sql: '', counts: {} }
  try {
    // 6. Phase 1: Dry-run load in a rolled-back transaction to validate SQL, extract counts & encrypted rows.
    //    Sequence updates (setval) are excluded here so rollback leaves target sequences untouched.
    //    Nothing is committed to workspace_audit_log until re-encryption succeeds.
    const stageSql = [
      'BEGIN;',
      'SET session_replication_role = replica;',
      DELETE_SEEDS_SQL,
      dataSql,
      EXTRACT_ENCRYPTED_SQL,
      'ROLLBACK;',
    ].join('\n')
    const staged = parseJsonLine(
      execDb(stageSql, { queryOnly: false }),
      'import-failed',
      'Could not validate the database export against this server.',
    )
    importedCounts = staged.counts ?? {}
    for (const [table, expected] of Object.entries(manifest.counts)) {
      if (Number(importedCounts[table] ?? 0) !== Number(expected)) {
        fail('count-mismatch', `Row count mismatch for ${table}. Nothing was imported.`)
      }
    }

    // 7. Phase 2: Re-encrypt ALL secrets from source keys to target server keys in memory.
    reencrypted = execReencrypt({
      source_keys: sourceKeys,
      target_keys: targetKeys ?? {},
      records: staged.records ?? {},
    })

    // 8. Map logical archive paths to destination storage layout (<bucket>/<tenant>/<bucket_id>/<name>[/<ver>])
    //    and copy without overwriting existing files; roll back only newly created paths on failure.
    const mappedStorageFiles = mapStorageFilesToTarget(storageFiles, manifest, {
      targetBucket: targetStorageBucket,
      targetTenant: targetStorageTenant,
    })
    storageHandle = mappedStorageFiles.length === 0
      ? { writtenFiles: [], createdFiles: [], createdDirs: [], containerUsed: false }
      : storageDir
        ? { ...writeStorageFiles(storageDir, mappedStorageFiles), createdFiles: [], containerUsed: false }
        : copyStorageToContainer(mappedStorageFiles, { secrets, run })

    // 9. Phase 3: Commit data, re-encrypted secrets, deferred sequence restarts (BEFORE the
    //    audit insert so explicit imported IDs cannot collide), and queue/session cleanup
    //    in ONE atomic transaction.
    const commitSql = [
      'BEGIN;',
      'SET session_replication_role = replica;',
      DELETE_SEEDS_SQL,
      dataSql,
      reencrypted.sql ?? '',
      'SET session_replication_role = DEFAULT;',
      sequenceSql,
      buildPostImportCleanupSql({ openRegistration: finalOpenRegistration, version: manifest.version }),
      'COMMIT;',
    ].join('\n')
    execDb(commitSql, { queryOnly: false })
    committed = true
  } catch (error) {
    if (!committed && storageHandle) {
      if (storageHandle.containerUsed) {
        rollbackContainerStorage({ createdFiles: storageHandle.createdFiles, createdDirs: storageHandle.createdDirs, run })
      } else {
        rollbackStorageFiles(storageHandle)
      }
    }
    try {
      compose('up')
    } catch { /* preserve original error */ }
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
