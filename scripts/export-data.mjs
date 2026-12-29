// Export an existing `pnpm start` Zentra installation into one encrypted file (0600).
// Read-only: never writes to, stops, or resets the database or storage.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { packEncryptedArchive } from '../deploy/tools/import.mjs'
import { parsePostgresMajor } from '../deploy/tools/backup.mjs'
import { writeAtomic } from '../deploy/tools/state.mjs'
import { backend, isLocalUrl, parseEnv, root } from './lib.mjs'
import { readVersion } from './version.mjs'

const DUMP_ARGS = [
  '-d', 'postgres',
  '--data-only',
  '--no-owner',
  '--no-privileges',
  '--schema=public',
  '--schema=private',
  '--schema=zentra_admission',
  '--schema=zentra_invites',
  '--schema=zentra_joins',
  '--schema=zentra_proofs',
  '--schema=auth',
  '--schema=storage',
  '--exclude-table=auth.schema_migrations',
  '--exclude-table=auth.sessions',
  '--exclude-table=auth.refresh_tokens',
  '--exclude-table=auth.flow_state',
  '--exclude-table=auth.mfa_challenges',
  '--exclude-table=auth.mfa_amr_claims',
  '--exclude-table=storage.migrations',
]

const COUNTS_SQL = `/* __ZENTRA_COUNTS__ */
select json_build_object(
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
)::text;`

const STORAGE_OBJECTS_SQL = `/* __ZENTRA_STORAGE_OBJECTS__ */
select case
  when to_regclass('storage.objects') is not null then
    coalesce((
      select json_agg(
        json_build_object('bucket_id', bucket_id, 'name', name, 'version', version)
        order by bucket_id, name
      )
      from storage.objects
    ), '[]'::json)
  else '[]'::json
end::text;`

function normalizeStorageFiles(storageObjects, storageFiles) {
  if (!Array.isArray(storageObjects) || storageObjects.length === 0) return []
  const byLogicalKey = new Map()
  for (const file of storageFiles) {
    const rel = String(file.path ?? '')
    const parts = rel.split('/')
    // Match 0-prefix (bucket/name[/ver]), 1-prefix (tenant/bucket/name[/ver]),
    // and 2-prefix (globalS3Bucket/tenant/bucket/name[/ver]) layouts.
    for (const skip of [0, 1, 2]) {
      if (parts.length <= skip) continue
      const candidate = parts.slice(skip).join('/')
      if (!byLogicalKey.has(candidate)) byLogicalKey.set(candidate, [])
      byLogicalKey.get(candidate).push(file)
    }
  }
  const normalized = []
  const missing = []
  for (const obj of storageObjects) {
    if (!obj || typeof obj.bucket_id !== 'string' || typeof obj.name !== 'string') {
      throw new Error('Could not verify picture objects from the database snapshot.')
    }
    const cleanName = obj.name.replace(/^\/+/, '')
    const hasVersion = typeof obj.version === 'string' && obj.version.length > 0
    const expectedKey = hasVersion
      ? `${obj.bucket_id}/${cleanName}/${obj.version}`
      : `${obj.bucket_id}/${cleanName}`
    const matches = byLogicalKey.get(expectedKey) ?? []
    if (matches.length === 0) {
      missing.push(expectedKey)
      continue
    }
    if (matches.length > 1) {
      throw new Error(
        `Multiple picture files matched ${expectedKey} during the export. Stop Zentra and run pnpm export-data again.`,
      )
    }
    normalized.push({ path: expectedKey, data: matches[0].data })
  }
  if (missing.length > 0) {
    throw new Error(
      `One or more picture files (${missing.length}) changed or disappeared during the export. Stop Zentra and run pnpm export-data again.`,
    )
  }
  return normalized.sort((a, b) => a.path.localeCompare(b.path))
}

function readProjectId() {
  const configPath = path.join(backend, 'supabase', 'config.toml')
  if (!fs.existsSync(configPath)) return 'policies-client'
  const match = /^\s*project_id\s*=\s*"([^"]+)"/m.exec(fs.readFileSync(configPath, 'utf8'))
  return match ? match[1] : 'policies-client'
}

function defaultOutputPath(now = new Date()) {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
  return path.resolve(root, `zentra-export-${stamp}.zexport`)
}

function runDocker(run, args, label, { input } = {}) {
  const result = run('docker', args, {
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
    ...(input !== undefined ? { input } : {}),
  })
  if (result.status !== 0 || result.error) {
    throw new Error(`${label} failed. Check that Docker and the local database are running.`)
  }
  return result.stdout ?? ''
}

const SNAPSHOT_ID_PATTERN = /^[0-9A-Fa-f-]+$/

async function defaultWithSnapshot(dbContainer, work) {
  const child = spawn(
    'docker',
    ['exec', '-i', '-u', 'postgres', dbContainer, 'psql', '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-d', 'postgres'],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  )
  child.stdin.on('error', () => {})
  const snapshotId = await new Promise((resolve, reject) => {
    let stdout = ''
    let settled = false
    const done = (fn, val) => {
      if (settled) return
      settled = true
      fn(val)
    }
    child.stdout.on('data', chunk => {
      stdout += chunk.toString('utf8')
      const nl = stdout.indexOf('\n')
      if (nl >= 0) {
        const line = stdout.slice(0, nl).trim()
        if (SNAPSHOT_ID_PATTERN.test(line)) done(resolve, line)
        else done(reject, new Error('Could not open a consistent database snapshot.'))
      }
    })
    child.on('error', () => done(reject, new Error('Could not open a consistent database snapshot.')))
    child.on('close', code => {
      if (code !== 0) done(reject, new Error('Could not open a consistent database snapshot.'))
      else done(reject, new Error('Could not read the database snapshot ID.'))
    })
    child.stdin.write('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;\nSELECT pg_export_snapshot();\n')
  })
  try {
    return await work(snapshotId)
  } finally {
    if (!child.stdin.destroyed && child.stdin.writable) {
      child.stdin.end('COMMIT;\n')
    }
    if (child.exitCode === null) {
      await new Promise(resolve => child.once('close', resolve))
    }
  }
}

function readStorageTree(storageDir, { required = false } = {}) {
  const files = []
  if (!storageDir || !fs.existsSync(storageDir)) {
    if (required) throw new Error(`The storage folder could not be found: ${storageDir}`)
    return files
  }
  if (!fs.lstatSync(storageDir).isDirectory()) {
    throw new Error(`The storage path is not a folder: ${storageDir}`)
  }
  const stack = ['']
  while (stack.length) {
    const rel = stack.pop()
    const abs = rel ? path.join(storageDir, rel) : storageDir
    for (const entry of fs.readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      const childAbs = path.join(storageDir, childRel)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        stack.push(childRel)
      } else if (entry.isFile()) {
        files.push({ path: childRel, data: fs.readFileSync(childAbs) })
      }
    }
  }
  return files.sort((a, b) => a.path.localeCompare(b.path))
}

function copyStorageReadOnly(run, container) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zentra-export-storage-'))
  try {
    fs.chmodSync(tmpDir, 0o700)
    const result = run('docker', ['cp', `${container}:/var/lib/storage/.`, tmpDir], {
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
    })
    if (result.status !== 0 || result.error) {
      throw new Error('Could not copy pictures from the storage container. Check that Docker and the storage container are running.')
    }
    return readStorageTree(tmpDir)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

export async function exportData({
  outputPath = defaultOutputPath(),
  envFile = path.join(backend, '.env'),
  storageDir,
  projectId = readProjectId(),
  dbContainer,
  storageContainer,
  version,
  passphrase,
  now = new Date(),
  run = spawnSync,
  withSnapshot,
  print = console.log,
} = {}) {
  if (typeof passphrase !== 'string' || !passphrase.length) {
    throw new Error('A passphrase is required to encrypt the export file.')
  }
  const envValues = fs.existsSync(envFile) ? parseEnv(fs.readFileSync(envFile, 'utf8')) : {}
  const supabaseUrl = envValues.POLICYDESK_SUPABASE_URL ?? ''
  if (supabaseUrl && !isLocalUrl(supabaseUrl) && !dbContainer) {
    throw new Error('This installation points at a hosted Supabase project. Export only supports a local database or an explicit --db-container.')
  }

  const effectiveDb = dbContainer ?? `supabase_db_${projectId}`
  const effectiveStorage = storageContainer ?? `supabase_storage_${projectId}`
  const resolvedVersion = version ?? readVersion(root).version

  const sourceKeys = {
    join_code_encryption_key: envValues.POLICYDESK_JOIN_CODE_ENCRYPTION_KEY ?? '',
    email_encryption_key: envValues.POLICYDESK_EMAIL_ENCRYPTION_KEY ?? '',
    notification_encryption_key: envValues.POLICYDESK_NOTIFICATION_ENCRYPTION_KEY ?? '',
    two_step_encryption_key: envValues.POLICYDESK_TWO_STEP_ENCRYPTION_KEY ?? '',
    supabase_service_role_key: envValues.POLICYDESK_SUPABASE_SERVICE_ROLE_KEY ?? '',
  }
  const sourceKeySource = sourceKeys.join_code_encryption_key
    ? 'join_code_encryption_key'
    : 'supabase_service_role_key'

  const openSnapshot = withSnapshot ?? (work => defaultWithSnapshot(effectiveDb, work))
  const { postgres, postgresMajor, migrations, openRegistration, counts, storageObjects, databaseSql } = await openSnapshot(async snapshotId => {
    if (typeof snapshotId !== 'string' || !SNAPSHOT_ID_PATTERN.test(snapshotId)) {
      throw new Error('Invalid database snapshot ID.')
    }
    const psqlQuery = (sql, label) => runDocker(
      run,
      ['exec', '-i', '-u', 'postgres', effectiveDb, 'psql', '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-d', 'postgres'],
      label,
      {
        input: [
          'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;',
          `SET TRANSACTION SNAPSHOT '${snapshotId}';`,
          sql,
          'COMMIT;',
          '',
        ].join('\n'),
      },
    ).trim()

    const pgVersion = psqlQuery('SHOW server_version;', 'Reading Postgres version')
    const pgMajor = parsePostgresMajor(pgVersion)
    if (!pgMajor) {
      throw new Error('Could not determine the Postgres version.')
    }

    const migrationsRaw = psqlQuery(
      'select version from supabase_migrations.schema_migrations order by version;',
      'Reading database migrations',
    )
    const migs = migrationsRaw ? migrationsRaw.split('\n').map(line => line.trim()).filter(Boolean) : []

    const openRegRaw = psqlQuery(
      "select case when to_regclass('public.feature_flags') is not null then (select enabled from public.feature_flags where key = 'openRegistration') else null end;",
      'Reading registration setting',
    )
    const openReg = openRegRaw === 't' ? true : openRegRaw === 'f' ? false : null

    const countsRaw = psqlQuery(COUNTS_SQL, 'Reading row counts')
    let parsedCounts = {}
    try {
      const jsonLine = countsRaw.split('\n').map(l => l.trim()).filter(l => l.startsWith('{')).at(-1) ?? ''
      parsedCounts = JSON.parse(jsonLine)
    } catch {
      throw new Error('Could not read row counts from the database.')
    }

    const storageObjectsRaw = psqlQuery(STORAGE_OBJECTS_SQL, 'Reading picture metadata')
    let parsedStorageObjects = []
    try {
      const jsonLine = storageObjectsRaw.split('\n').map(l => l.trim()).filter(l => l.startsWith('[')).at(-1) ?? ''
      const parsed = JSON.parse(jsonLine)
      if (!Array.isArray(parsed)) throw new Error('Invalid list')
      parsedStorageObjects = parsed
    } catch {
      throw new Error('Could not read picture metadata from the database.')
    }

    const sqlDump = runDocker(
      run,
      ['exec', '-i', '-u', 'postgres', effectiveDb, 'pg_dump', `--snapshot=${snapshotId}`, ...DUMP_ARGS],
      'Exporting database',
    )
    return {
      postgres: pgVersion,
      postgresMajor: pgMajor,
      migrations: migs,
      openRegistration: openReg,
      counts: parsedCounts,
      storageObjects: parsedStorageObjects,
      databaseSql: sqlDump,
    }
  })

  const rawStorageFiles = storageDir !== undefined
    ? readStorageTree(storageDir, { required: true })
    : copyStorageReadOnly(run, effectiveStorage)

  const storageFiles = normalizeStorageFiles(storageObjects, rawStorageFiles)

  const manifest = {
    createdAt: now.toISOString(),
    version: resolvedVersion,
    postgres,
    postgresMajor,
    migrations,
    openRegistration,
    sourceKeySource,
    storageLayout: 'logical-v1',
    storageObjects,
    counts,
  }

  const encrypted = packEncryptedArchive({ manifest, sourceKeys, databaseSql, storageFiles }, passphrase)
  const resolvedOutput = path.resolve(outputPath)
  fs.mkdirSync(path.dirname(resolvedOutput), { recursive: true, mode: 0o700 })
  writeAtomic(resolvedOutput, encrypted, { mode: 0o600 })

  print(`Export saved (mode 0600): ${resolvedOutput}`)
  print(`  Zentra version : ${resolvedVersion}`)
  print(`  Postgres       : ${postgres}`)
  print(`  Pictures       : ${storageFiles.length}`)
  for (const [table, count] of Object.entries(counts)) {
    print(`  ${table.padEnd(36)} ${count}`)
  }
  if (sourceKeySource === 'supabase_service_role_key') {
    print('Note: POLICYDESK_JOIN_CODE_ENCRYPTION_KEY was not set, so saved keys used the local default key. Create new GitHub App keys after moving.')
  }
  print('Keep this file private and copy it to the new server, then run: sudo zentra import <file>')

  return { ok: true, outputPath: resolvedOutput, manifest, storageFileCount: storageFiles.length }
}

async function promptPassphrase(stdinFlag) {
  if (stdinFlag) {
    const chunks = []
    for await (const chunk of process.stdin) chunks.push(chunk)
    const value = Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '')
    if (!value) throw new Error('Passphrase on stdin was empty.')
    return value
  }
  if (!process.stdin.isTTY) {
    throw new Error('Pass --passphrase-stdin when running without a terminal.')
  }
  const askHidden = prompt => new Promise((resolve, reject) => {
    process.stdout.write(prompt)
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true })
    const orig = rl._writeToOutput
    rl._writeToOutput = function write(text) {
      if (text !== '\n' && text !== '\r\n') return
      orig.call(rl, text)
    }
    rl.question('', answer => {
      rl.close()
      process.stdout.write('\n')
      resolve(answer)
    })
    rl.on('SIGINT', () => {
      rl.close()
      reject(new Error('Cancelled.'))
    })
  })
  const first = await askHidden('Choose a passphrase to encrypt this export: ')
  if (!first) throw new Error('Passphrase cannot be empty.')
  const second = await askHidden('Enter the passphrase again: ')
  if (first !== second) throw new Error('Passphrases did not match.')
  return first
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
if (isEntrypoint) {
  const { values } = parseArgs({
    options: {
      output: { type: 'string', short: 'o' },
      'env-file': { type: 'string' },
      'storage-dir': { type: 'string' },
      'db-container': { type: 'string' },
      'storage-container': { type: 'string' },
      'project-id': { type: 'string' },
      version: { type: 'string' },
      'passphrase-stdin': { type: 'boolean' },
      help: { type: 'boolean' },
    },
  })
  if (values.help) {
    console.log(`Usage: pnpm export-data [options]

  -o, --output <file>         Output file path (default: ./zentra-export-<timestamp>.zexport)
  --env-file <file>           Backend .env file (default: apps/backend/.env)
  --storage-dir <dir>         Read pictures from a local folder instead of the storage container
  --db-container <name>       Local Postgres container name
  --storage-container <name>  Local storage container name
  --project-id <id>           Supabase project id (default: from apps/backend/supabase/config.toml)
  --version <version>         Override Zentra version metadata
  --passphrase-stdin          Read encryption passphrase from stdin`)
    process.exit(0)
  }
  try {
    const passphrase = await promptPassphrase(Boolean(values['passphrase-stdin']))
    await exportData({
      outputPath: values.output,
      envFile: values['env-file'],
      storageDir: values['storage-dir'],
      dbContainer: values['db-container'],
      storageContainer: values['storage-container'],
      projectId: values['project-id'],
      version: values.version,
      passphrase,
    })
  } catch (error) {
    console.error(error?.message || 'Export failed.')
    process.exit(1)
  }
}
