import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { folder } from './fixtures.mjs'
import {
  EXPORT_MAGIC,
  copyStorageToContainer,
  defaultRunReencrypt,
  importInstallation,
  packEncryptedArchive,
  splitDatabaseSql,
  unpackEncryptedArchive,
} from './import.mjs'
import { exportData } from '../../scripts/export-data.mjs'

const refused = code => error => error.code === code

function makeSampleExportBundle(overrides = {}) {
  const manifest = {
    format: 1,
    kind: 'zentra-export',
    createdAt: '2026-12-30T02:00:00.000Z',
    version: '1.4.0',
    postgres: '17.12.0.006',
    postgresMajor: 17,
    migrations: ['20261019000000_workspace_join_codes.sql', '20270130000000_backup_audit_area.sql'],
    openRegistration: true,
    sourceKeySource: 'join_code_encryption_key',
    counts: {
      'auth.users': 2,
      'public.workspaces': 1,
      'public.policies': 3,
      'public.platform_audit_log': 4,
      'public.workspace_audit_log': 5,
      'public.email_services': 1,
      'public.github_app_credentials': 1,
      'public.notification_channel_secrets': 1,
      'storage.objects': 1,
    },
    ...overrides.manifest,
  }
  const sourceKeys = {
    join_code_encryption_key: 'source-join-secret-' + 'a'.repeat(32),
    email_encryption_key: 'source-email-secret-' + 'b'.repeat(32),
    notification_encryption_key: 'source-notif-secret-' + 'c'.repeat(32),
    two_step_encryption_key: 'source-totp-secret-' + 'e'.repeat(32),
    supabase_service_role_key: 'source-service-role-' + 'd'.repeat(32),
    ...overrides.sourceKeys,
  }
  const databaseSql = overrides.databaseSql ?? "COPY public.workspaces (id, name) FROM stdin;\n00000000-0000-0000-0000-000000000001\tAcme\n\\.\n"
  const storageFiles = overrides.storageFiles ?? [{ path: 'avatars/user-1.png', data: Buffer.from('png-avatar-secret-bytes') }]
  return { manifest, sourceKeys, databaseSql, storageFiles }
}

function makeFakeImportEnv({
  targetVersion = '1.4.0',
  targetPostgresMajor = 17,
  targetMigrations = ['20261019000000_workspace_join_codes.sql', '20270130000000_backup_audit_area.sql'],
  emptyCounts = {},
  importedCounts,
  encryptedRecords = { 'public.email_services': [{ id: '00000000-0000-0000-0000-000000000010', username_ciphertext: 'gAAAold', credential_ciphertext: 'gAAAold2' }] },
  failReencrypt = false,
  failCommit = false,
  reencryptSql = "DO $$ BEGIN PERFORM 1; END $$;",
} = {}) {
  const calls = []
  const sqlInputs = []
  const reencryptInputs = []
  const compose = (action) => {
    calls.push(`compose:${action}`)
    if (action === 'readMigrations') return targetMigrations.join('\n')
    return ''
  }
  const runDb = (sql, { queryOnly = false } = {}) => {
    sqlInputs.push({ sql, queryOnly })
    if (sql.includes('__ZENTRA_EMPTY_CHECK__')) {
      return JSON.stringify({
        'auth.users': 0,
        'public.workspaces': 0,
        'public.profiles': 0,
        'public.policies': 0,
        'public.platform_setup_owner': 0,
        'storage.objects': 0,
        'public.workspace_audit_log': 0,
        'public.platform_audit_log': 0,
        ...emptyCounts,
      })
    }
    if (sql.includes('__ZENTRA_STAGE_EXTRACT__')) {
      const counts = importedCounts ?? {
        'auth.users': 2,
        'public.workspaces': 1,
        'public.policies': 3,
        'public.platform_audit_log': 4,
        'public.workspace_audit_log': 5,
        'public.email_services': 1,
        'public.github_app_credentials': 1,
        'public.notification_channel_secrets': 1,
        'storage.objects': 1,
      }
      return JSON.stringify({ counts, records: encryptedRecords })
    }
    if (failCommit && sql.includes('backup.imported')) {
      throw Object.assign(new Error('Simulated commit failure'), { code: 'import-failed' })
    }
    return ''
  }
  const runReencrypt = (payload) => {
    reencryptInputs.push(payload)
    if (failReencrypt) {
      throw Object.assign(new Error('Could not decrypt saved secrets.'), { code: 'reencrypt-failed' })
    }
    return { sql: reencryptSql, counts: { 'public.email_services': 1 } }
  }
  return {
    targetVersion,
    targetPostgresMajor,
    targetKeys: {
      join_code_encryption_key: 'target-join-secret-' + '1'.repeat(32),
      email_encryption_key: 'target-email-secret-' + '2'.repeat(32),
      notification_encryption_key: '',
      supabase_service_role_key: 'target-service-role-' + '3'.repeat(32),
    },
    calls,
    sqlInputs,
    reencryptInputs,
    compose,
    runDb,
    runReencrypt,
  }
}

test('exportData writes a single 0600 encrypted archive read-only with no plaintext secrets', async t => {
  const root = folder(t)
  const storageDir = path.join(root, 'storage')
  const envFile = path.join(root, 'backend.env')
  const outputPath = path.join(root, 'zentra-move.zexport')
  fs.mkdirSync(path.join(storageDir, 'avatars'), { recursive: true })
  fs.writeFileSync(path.join(storageDir, 'avatars', 'owner.png'), Buffer.from('SECRET_PNG_DATA_XYZ'))
  fs.writeFileSync(envFile, [
    'POLICYDESK_SUPABASE_URL=http://127.0.0.1:54321',
    'POLICYDESK_SUPABASE_SERVICE_ROLE_KEY=legacy-service-role-secret-999',
  ].join('\n'))

  const snapshotId = '00000003-00000010-1'
  const dockerCalls = []
  const run = (cmd, args, opts) => {
    dockerCalls.push({ cmd, args, input: opts?.input ?? '' })
    const input = String(opts?.input ?? '')
    if (args.includes('pg_dump')) {
      return { status: 0, stdout: 'COPY public.workspaces FROM stdin;\nSECRET_DB_ROW_ABC\n\\.\n', stderr: '' }
    }
    if (input.includes('server_version')) {
      return { status: 0, stdout: '17.12.0.006\n', stderr: '' }
    }
    if (input.includes('schema_migrations')) {
      return { status: 0, stdout: '20261019000000_workspace_join_codes.sql\n20270130000000_backup_audit_area.sql\n', stderr: '' }
    }
    if (input.includes('openRegistration')) {
      return { status: 0, stdout: 't\n', stderr: '' }
    }
    if (input.includes('__ZENTRA_COUNTS__')) {
      return { status: 0, stdout: JSON.stringify({ 'auth.users': 2, 'public.workspaces': 1 }), stderr: '' }
    }
    if (input.includes('__ZENTRA_STORAGE_OBJECTS__')) {
      return { status: 0, stdout: JSON.stringify([{ bucket_id: 'avatars', name: 'owner.png', version: null }]), stderr: '' }
    }
    return { status: 0, stdout: '', stderr: '' }
  }

  const printed = []
  const result = await exportData({
    outputPath,
    envFile,
    storageDir,
    dbContainer: 'supabase_db_test',
    version: '1.4.0',
    passphrase: 'correct horse battery staple',
    withSnapshot: work => work(snapshotId),
    run,
    print: line => printed.push(line),
  })

  // Every metadata query and pg_dump must share the exact same exported PostgreSQL snapshot.
  const pgDumpCall = dockerCalls.find(c => c.args.includes('pg_dump'))
  assert.ok(pgDumpCall.args.includes(`--snapshot=${snapshotId}`))
  for (const call of dockerCalls.filter(c => c.args.includes('psql'))) {
    assert.ok(call.input.includes(`SET TRANSACTION SNAPSHOT '${snapshotId}';`))
  }

  assert.equal(result.ok, true)
  const stat = fs.lstatSync(outputPath)
  assert.equal(stat.mode & 0o777, 0o600)
  const raw = fs.readFileSync(outputPath)
  assert.ok(raw.subarray(0, EXPORT_MAGIC.length).equals(EXPORT_MAGIC))
  assert.equal(raw.includes('SECRET_PNG_DATA_XYZ'), false)
  assert.equal(raw.includes('SECRET_DB_ROW_ABC'), false)
  assert.equal(raw.includes('legacy-service-role-secret-999'), false)
  assert.ok(printed.join('\n').includes('GitHub App keys'))
  // Never runs mutating SQL or stops containers.
  assert.equal(
    dockerCalls.some(c => c.args.some(a => /\b(stop|reset|insert|update|delete|truncate)\b/i.test(String(a).replaceAll('ON_ERROR_STOP=1', '')))),
    false,
  )

  const unpacked = unpackEncryptedArchive(raw, 'correct horse battery staple')
  assert.equal(unpacked.manifest.version, '1.4.0')
  assert.equal(unpacked.manifest.postgresMajor, 17)
  assert.equal(unpacked.manifest.openRegistration, true)
  assert.equal(unpacked.manifest.sourceKeySource, 'supabase_service_role_key')
  assert.equal(unpacked.storageFiles.length, 1)
  assert.equal(unpacked.storageFiles[0].path, 'avatars/owner.png')
  assert.equal(unpacked.storageFiles[0].data.toString(), 'SECRET_PNG_DATA_XYZ')
})

test('happy-path import decrypts, checks counts, clears stale queues, re-encrypts, writes pictures and handles openRegistration prompt', async t => {
  const root = folder(t)
  const archivePath = path.join(root, 'move.zexport')
  const storageDir = path.join(root, 'server-storage')
  fs.mkdirSync(storageDir, { recursive: true })
  const bundle = makeSampleExportBundle()
  fs.writeFileSync(archivePath, packEncryptedArchive(bundle, 'move-passphrase-123'), { mode: 0o600 })

  const env = makeFakeImportEnv()
  const prompts = []
  const printed = []
  const result = await importInstallation({
    archivePath,
    passphrase: 'move-passphrase-123',
    storageDir,
    targetVersion: env.targetVersion,
    targetPostgresMajor: env.targetPostgresMajor,
    targetKeys: env.targetKeys,
    compose: env.compose,
    runDb: env.runDb,
    runReencrypt: env.runReencrypt,
    ask: async q => { prompts.push(q); return 'n' },
    print: line => printed.push(line),
  })

  assert.equal(result.ok, true)
  assert.equal(prompts.length, 1)
  assert.match(prompts[0], /Anyone who can reach this server can register\. Keep it that way\? \[y\/N\]/)
  assert.equal(result.openRegistration, false)

  // Storage picture imported cleanly into Zentra's <GLOBAL_S3_BUCKET>/<TENANT_ID> layout.
  assert.equal(fs.readFileSync(path.join(storageDir, 'zentra', 'zentra', 'avatars', 'user-1.png'), 'utf8'), 'png-avatar-secret-bytes')

  // App stopped before import and started after.
  assert.ok(env.calls.includes('compose:stopApp'))
  assert.ok(env.calls.includes('compose:up'))
  assert.ok(env.calls.indexOf('compose:stopApp') < env.calls.indexOf('compose:up'))

  // Re-encryption invoked with source keys in memory and target keys.
  assert.equal(env.reencryptInputs.length, 1)
  assert.equal(env.reencryptInputs[0].source_keys.join_code_encryption_key, bundle.sourceKeys.join_code_encryption_key)
  assert.equal(env.reencryptInputs[0].source_keys.two_step_encryption_key, bundle.sourceKeys.two_step_encryption_key)
  assert.equal(env.reencryptInputs[0].target_keys.join_code_encryption_key, env.targetKeys.join_code_encryption_key)

  // Commit SQL clears stale email_outbox, channel deliveries, sessions, pending MFA sign-ins, sets openRegistration=false, uses replica mode, and logs audit entry.
  const commitSql = env.sqlInputs.find(entry => entry.sql.includes('backup.imported'))?.sql ?? ''
  assert.match(commitSql, /SET session_replication_role = replica;/i)
  assert.match(commitSql, /SET session_replication_role = DEFAULT;/i)
  assert.match(commitSql, /public\.email_outbox/)
  assert.match(commitSql, /public\.close_email\(v_job, 'cancelled', 'imported'\)/)
  assert.match(commitSql, /public\.notification_channel_deliveries/)
  assert.match(commitSql, /private\.mfa_pending_sign_ins/)
  assert.match(commitSql, /auth\.sessions/)
  assert.match(commitSql, /openRegistration', false/)
  assert.match(commitSql, /DO \$\$ BEGIN PERFORM 1; END \$\$/)

  // Zero secrets printed.
  const allPrinted = printed.join('\n')
  assert.equal(allPrinted.includes(bundle.sourceKeys.join_code_encryption_key), false)
  assert.equal(allPrinted.includes(env.targetKeys.join_code_encryption_key), false)
})

test('import refuses wrong Zentra version, wrong Postgres major, and wrong migrations', async t => {
  const root = folder(t)
  const archivePath = path.join(root, 'move.zexport')
  const storageDir = path.join(root, 'storage')
  fs.mkdirSync(storageDir, { recursive: true })
  fs.writeFileSync(archivePath, packEncryptedArchive(makeSampleExportBundle(), 'pw'), { mode: 0o600 })

  const wrongVer = makeFakeImportEnv({ targetVersion: '1.5.0' })
  await assert.rejects(
    () => importInstallation({
      archivePath, passphrase: 'pw', storageDir,
      targetVersion: wrongVer.targetVersion, targetPostgresMajor: wrongVer.targetPostgresMajor,
      targetKeys: wrongVer.targetKeys, compose: wrongVer.compose, runDb: wrongVer.runDb, runReencrypt: wrongVer.runReencrypt,
    }),
    refused('wrong-version'),
  )
  assert.equal(wrongVer.sqlInputs.length, 0)

  const wrongPg = makeFakeImportEnv({ targetPostgresMajor: 16 })
  await assert.rejects(
    () => importInstallation({
      archivePath, passphrase: 'pw', storageDir,
      targetVersion: wrongPg.targetVersion, targetPostgresMajor: wrongPg.targetPostgresMajor,
      targetKeys: wrongPg.targetKeys, compose: wrongPg.compose, runDb: wrongPg.runDb, runReencrypt: wrongPg.runReencrypt,
    }),
    refused('wrong-postgres-version'),
  )

  const wrongMig = makeFakeImportEnv({ targetMigrations: ['20261019000000_workspace_join_codes.sql'] })
  await assert.rejects(
    () => importInstallation({
      archivePath, passphrase: 'pw', storageDir,
      targetVersion: wrongMig.targetVersion, targetPostgresMajor: wrongMig.targetPostgresMajor,
      targetKeys: wrongMig.targetKeys, compose: wrongMig.compose, runDb: wrongMig.runDb, runReencrypt: wrongMig.runReencrypt,
    }),
    refused('wrong-schema'),
  )

  const emptyMig = makeFakeImportEnv({ targetMigrations: [] })
  await assert.rejects(
    () => importInstallation({
      archivePath, passphrase: 'pw', storageDir,
      targetVersion: emptyMig.targetVersion, targetPostgresMajor: emptyMig.targetPostgresMajor,
      targetKeys: emptyMig.targetKeys, compose: emptyMig.compose, runDb: emptyMig.runDb, runReencrypt: emptyMig.runReencrypt,
    }),
    refused('wrong-schema'),
  )
  assert.equal(emptyMig.calls.includes('compose:stopApp'), false)
})

test('import refuses non-empty target server without touching data or storage', async t => {
  const root = folder(t)
  const archivePath = path.join(root, 'move.zexport')
  const storageDir = path.join(root, 'storage')
  fs.mkdirSync(storageDir, { recursive: true })
  fs.writeFileSync(archivePath, packEncryptedArchive(makeSampleExportBundle(), 'pw'), { mode: 0o600 })

  for (const field of [
    'auth.users',
    'public.workspaces',
    'public.profiles',
    'public.policies',
    'public.platform_setup_owner',
    'storage.objects',
    'public.workspace_audit_log',
    'public.platform_audit_log',
  ]) {
    const env = makeFakeImportEnv({ emptyCounts: { [field]: 1 } })
    await assert.rejects(
      () => importInstallation({
        archivePath, passphrase: 'pw', storageDir,
        targetVersion: env.targetVersion, targetPostgresMajor: env.targetPostgresMajor,
        targetKeys: env.targetKeys, compose: env.compose, runDb: env.runDb, runReencrypt: env.runReencrypt,
      }),
      refused('target-not-empty'),
      field,
    )
    assert.equal(env.reencryptInputs.length, 0)
    assert.equal(fs.readdirSync(storageDir).length, 0)
  }
})

test('import refuses wrong passphrase, tampered header/ciphertext/tag, and unsafe paths', async t => {
  const root = folder(t)
  const storageDir = path.join(root, 'storage')
  fs.mkdirSync(storageDir, { recursive: true })
  const good = packEncryptedArchive(makeSampleExportBundle(), 'good-pass')

  // Wrong passphrase
  assert.throws(() => unpackEncryptedArchive(good, 'wrong-pass'), refused('damaged-archive'))

  // Wrong magic
  assert.throws(() => unpackEncryptedArchive(Buffer.from('NOT-ZENTRA-EXPORT'), 'good-pass'), refused('damaged-archive'))

  // Tampered header (AAD mismatch)
  const headerTampered = Buffer.from(good)
  const headerPos = headerTampered.indexOf(Buffer.from('"n":16384'))
  assert.ok(headerPos > 0)
  headerTampered[headerPos + 6] = headerTampered[headerPos + 6] === 0x36 ? 0x37 : 0x36
  assert.throws(() => unpackEncryptedArchive(headerTampered, 'good-pass'), refused('damaged-archive'))

  // Tampered ciphertext byte
  const ctTampered = Buffer.from(good)
  const nlPos = ctTampered.indexOf(0x0a, EXPORT_MAGIC.length)
  ctTampered[nlPos + 10] ^= 0xff
  assert.throws(() => unpackEncryptedArchive(ctTampered, 'good-pass'), refused('damaged-archive'))

  // Tampered GCM tag byte
  const tagTampered = Buffer.from(good)
  tagTampered[tagTampered.length - 1] ^= 0xff
  assert.throws(() => unpackEncryptedArchive(tagTampered, 'good-pass'), refused('damaged-archive'))

  // Path traversal inside archive
  const badPathArchive = packEncryptedArchive(
    makeSampleExportBundle({ storageFiles: [{ path: '../escape.png', data: Buffer.from('evil') }] }),
    'pw',
    { allowUnsafePathsForTest: true },
  )
  assert.throws(() => unpackEncryptedArchive(badPathArchive, 'pw'), refused('damaged-archive'))

  // Truncated file
  assert.throws(() => unpackEncryptedArchive(good.subarray(0, good.length - 20), 'good-pass'), refused('damaged-archive'))
})

test('import leaves target DB and storage untouched when reencrypt or commit fails', async t => {
  const root = folder(t)
  const archivePath = path.join(root, 'move.zexport')
  const storageDir = path.join(root, 'storage')
  fs.mkdirSync(storageDir, { recursive: true })
  fs.writeFileSync(archivePath, packEncryptedArchive(makeSampleExportBundle(), 'pw'), { mode: 0o600 })

  const reencFail = makeFakeImportEnv({ failReencrypt: true })
  await assert.rejects(
    () => importInstallation({
      archivePath, passphrase: 'pw', storageDir, yes: true,
      targetVersion: reencFail.targetVersion, targetPostgresMajor: reencFail.targetPostgresMajor,
      targetKeys: reencFail.targetKeys, compose: reencFail.compose, runDb: reencFail.runDb, runReencrypt: reencFail.runReencrypt,
    }),
    refused('reencrypt-failed'),
  )
  assert.equal(reencFail.sqlInputs.some(e => e.sql.includes('backup.imported')), false)
  assert.equal(fs.readdirSync(storageDir).length, 0)
  // Previously stopped services must be brought back up after a rejected import.
  assert.ok(reencFail.calls.includes('compose:stopApp'))
  assert.ok(reencFail.calls.includes('compose:up'))

  const commitFail = makeFakeImportEnv({ failCommit: true })
  await assert.rejects(
    () => importInstallation({
      archivePath, passphrase: 'pw', storageDir, yes: true,
      targetVersion: commitFail.targetVersion, targetPostgresMajor: commitFail.targetPostgresMajor,
      targetKeys: commitFail.targetKeys, compose: commitFail.compose, runDb: commitFail.runDb, runReencrypt: commitFail.runReencrypt,
    }),
    refused('import-failed'),
  )
  // Storage files written before commit must be rolled back on commit failure.
  assert.equal(fs.existsSync(path.join(storageDir, 'zentra', 'zentra', 'avatars', 'user-1.png')), false)
  assert.ok(commitFail.calls.includes('compose:up'))

  // Count mismatch fails in staging before re-encrypt or commit and restores services.
  const countMismatch = makeFakeImportEnv({ importedCounts: { 'auth.users': 99 } })
  await assert.rejects(
    () => importInstallation({
      archivePath, passphrase: 'pw', storageDir, yes: true,
      targetVersion: countMismatch.targetVersion, targetPostgresMajor: countMismatch.targetPostgresMajor,
      targetKeys: countMismatch.targetKeys, compose: countMismatch.compose, runDb: countMismatch.runDb, runReencrypt: countMismatch.runReencrypt,
    }),
    refused('count-mismatch'),
  )
  assert.equal(countMismatch.reencryptInputs.length, 0)
  assert.equal(countMismatch.sqlInputs.some(e => e.sql.includes('backup.imported')), false)
  assert.ok(countMismatch.calls.includes('compose:up'))
})

test('defaultRunReencrypt uses docker run --network none with verified API image (never docker compose run --network)', () => {
  const calls = []
  const apiImage = 'ghcr.io/senoirproject-muict/securityscanner-policyclient-api@sha256:' + 'a'.repeat(64)
  const fakeRun = (cmd, args, opts) => {
    calls.push({ cmd, args, opts })
    return { status: 0, stdout: 'DO $$ BEGIN END $$;', stderr: 'Re-encrypted 1 row(s) across 1 table(s).\n' }
  }
  const out = defaultRunReencrypt(
    { source_keys: {}, target_keys: {}, records: {} },
    { release: { images: { api: apiImage } }, run: fakeRun },
  )
  assert.equal(calls.length, 1)
  assert.equal(calls[0].cmd, 'docker')
  assert.equal(calls[0].args[0], 'run')
  assert.ok(calls[0].args.includes('--network'))
  assert.ok(calls[0].args.includes('none'))
  assert.ok(calls[0].args.includes('-i'))
  assert.ok(calls[0].args.includes(apiImage))
  assert.equal(calls[0].args.includes('compose'), false)
  assert.match(out.summary, /Re-encrypted 1 row/)

  assert.throws(
    () => defaultRunReencrypt({ source_keys: {}, target_keys: {}, records: {} }, { release: {}, run: fakeRun }),
    refused('reencrypt-failed'),
  )
})

test('exportData fails before writing archive when docker cp fails or explicit storageDir is missing', async t => {
  const root = folder(t)
  const envFile = path.join(root, 'backend.env')
  const outputPath = path.join(root, 'zentra-move.zexport')
  fs.writeFileSync(envFile, 'POLICYDESK_SUPABASE_SERVICE_ROLE_KEY=test-key\n')

  const baseRun = (cmd, args, opts) => {
    const input = String(opts?.input ?? '')
    if (args.includes('cp')) return { status: 1, stdout: '', stderr: 'No such container' }
    if (args.includes('pg_dump')) return { status: 0, stdout: 'COPY x FROM stdin;\n\\.\n', stderr: '' }
    if (input.includes('server_version')) return { status: 0, stdout: '17.12.0.006\n', stderr: '' }
    if (input.includes('schema_migrations')) return { status: 0, stdout: '20261019000000\n', stderr: '' }
    if (input.includes('openRegistration')) return { status: 0, stdout: 't\n', stderr: '' }
    if (input.includes('__ZENTRA_COUNTS__')) return { status: 0, stdout: '{}', stderr: '' }
    if (input.includes('__ZENTRA_STORAGE_OBJECTS__')) return { status: 0, stdout: '[]', stderr: '' }
    return { status: 0, stdout: '', stderr: '' }
  }

  await assert.rejects(
    () => exportData({
      outputPath, envFile, dbContainer: 'db', storageContainer: 'missing', version: '1.4.0', passphrase: 'pw',
      withSnapshot: work => work('00000003-00000010-1'), run: baseRun,
    }),
    /copy pictures/i,
  )
  assert.equal(fs.existsSync(outputPath), false)

  await assert.rejects(
    () => exportData({
      outputPath, envFile, storageDir: path.join(root, 'does-not-exist'), dbContainer: 'db', version: '1.4.0', passphrase: 'pw',
      withSnapshot: work => work('00000003-00000010-1'), run: baseRun,
    }),
    /storage folder could not be found/i,
  )
  assert.equal(fs.existsSync(outputPath), false)
})

test('exportData fails with retry message when a snapshot picture file is missing or has a different version', async t => {
  const root = folder(t)
  const envFile = path.join(root, 'backend.env')
  const storageDir = path.join(root, 'storage')
  const outputPath = path.join(root, 'zentra-move.zexport')
  fs.writeFileSync(envFile, 'POLICYDESK_SUPABASE_SERVICE_ROLE_KEY=test-key\n')
  fs.mkdirSync(path.join(storageDir, 'stub', 'avatars', 'old.webp'), { recursive: true })
  fs.writeFileSync(path.join(storageDir, 'stub', 'avatars', 'old.webp', 'v2'), 'new-bytes')

  const makeRun = storageObjects => (cmd, args, opts) => {
    const input = String(opts?.input ?? '')
    if (args.includes('pg_dump')) return { status: 0, stdout: 'COPY x FROM stdin;\n\\.\n', stderr: '' }
    if (input.includes('server_version')) return { status: 0, stdout: '17.12.0.006\n', stderr: '' }
    if (input.includes('schema_migrations')) return { status: 0, stdout: '20261019000000\n', stderr: '' }
    if (input.includes('openRegistration')) return { status: 0, stdout: 't\n', stderr: '' }
    if (input.includes('__ZENTRA_COUNTS__')) return { status: 0, stdout: '{}', stderr: '' }
    if (input.includes('__ZENTRA_STORAGE_OBJECTS__')) return { status: 0, stdout: JSON.stringify(storageObjects), stderr: '' }
    return { status: 0, stdout: '', stderr: '' }
  }

  // Missing previous UUID file (replaced during export)
  await assert.rejects(
    () => exportData({
      outputPath, envFile, storageDir, dbContainer: 'db', version: '1.4.0', passphrase: 'pw',
      withSnapshot: work => work('00000003-00000010-1'),
      run: makeRun([{ bucket_id: 'avatars', name: 'deleted.webp', version: 'v1' }]),
    }),
    /changed or disappeared.*run pnpm export-data again/i,
  )
  assert.equal(fs.existsSync(outputPath), false)

  // Version mismatch (same name, replaced version)
  await assert.rejects(
    () => exportData({
      outputPath, envFile, storageDir, dbContainer: 'db', version: '1.4.0', passphrase: 'pw',
      withSnapshot: work => work('00000003-00000010-1'),
      run: makeRun([{ bucket_id: 'avatars', name: 'old.webp', version: 'v1' }]),
    }),
    /changed or disappeared.*run pnpm export-data again/i,
  )
  assert.equal(fs.existsSync(outputPath), false)

  // Exact prefixed version matches cleanly, normalizes to logical path on export, and lands under zentra/zentra on import.
  const ok = await exportData({
    outputPath, envFile, storageDir, dbContainer: 'db', version: '1.4.0', passphrase: 'pw',
    withSnapshot: work => work('00000003-00000010-1'),
    run: makeRun([{ bucket_id: 'avatars', name: 'old.webp', version: 'v2' }]),
    print: () => {},
  })
  assert.equal(ok.ok, true)
  assert.equal(fs.existsSync(outputPath), true)
  const unpacked = unpackEncryptedArchive(fs.readFileSync(outputPath), 'pw')
  assert.equal(unpacked.manifest.storageLayout, 'logical-v1')
  assert.deepEqual(unpacked.storageFiles.map(f => f.path), ['avatars/old.webp/v2'])

  const destStorage = path.join(root, 'dest-storage')
  fs.mkdirSync(destStorage, { recursive: true })
  const importEnv = makeFakeImportEnv({ targetMigrations: ['20261019000000'] })
  await importInstallation({
    archivePath: outputPath, passphrase: 'pw', storageDir: destStorage, yes: true,
    targetVersion: importEnv.targetVersion, targetPostgresMajor: importEnv.targetPostgresMajor,
    targetKeys: importEnv.targetKeys, compose: importEnv.compose, runDb: importEnv.runDb, runReencrypt: importEnv.runReencrypt,
  })
  assert.equal(fs.readFileSync(path.join(destStorage, 'zentra', 'zentra', 'avatars', 'old.webp', 'v2'), 'utf8'), 'new-bytes')
  assert.equal(fs.existsSync(path.join(destStorage, 'stub')), false)

  // Two-prefix Supabase Storage layout (<GLOBAL_S3_BUCKET>/<TENANT_ID>/<bucket>/<name>/<version>) also normalizes & remaps cleanly.
  const twoPrefixDir = path.join(root, 'two-prefix-src')
  const twoPrefixOut = path.join(root, 'two-prefix.zexport')
  fs.mkdirSync(path.join(twoPrefixDir, 'local-s3', 'stub', 'avatars', 'pic.webp'), { recursive: true })
  fs.writeFileSync(path.join(twoPrefixDir, 'local-s3', 'stub', 'avatars', 'pic.webp', 'v9'), 'two-prefix-bytes')
  await exportData({
    outputPath: twoPrefixOut, envFile, storageDir: twoPrefixDir, dbContainer: 'db', version: '1.4.0', passphrase: 'pw',
    withSnapshot: work => work('00000003-00000010-1'),
    run: makeRun([{ bucket_id: 'avatars', name: 'pic.webp', version: 'v9' }]),
    print: () => {},
  })
  const twoPrefixDest = path.join(root, 'two-prefix-dest')
  fs.mkdirSync(twoPrefixDest, { recursive: true })
  const twoPrefixEnv = makeFakeImportEnv({ targetMigrations: ['20261019000000'] })
  await importInstallation({
    archivePath: twoPrefixOut, passphrase: 'pw', storageDir: twoPrefixDest, yes: true,
    targetVersion: twoPrefixEnv.targetVersion, targetPostgresMajor: twoPrefixEnv.targetPostgresMajor,
    targetKeys: twoPrefixEnv.targetKeys, compose: twoPrefixEnv.compose, runDb: twoPrefixEnv.runDb, runReencrypt: twoPrefixEnv.runReencrypt,
  })
  assert.equal(fs.readFileSync(path.join(twoPrefixDest, 'zentra', 'zentra', 'avatars', 'pic.webp', 'v9'), 'utf8'), 'two-prefix-bytes')
})

test('storage import refuses overwrites and rolls back only newly created container paths on partial failure', async t => {
  const root = folder(t)
  const storageDir = path.join(root, 'storage')
  fs.mkdirSync(path.join(storageDir, 'zentra', 'zentra', 'avatars'), { recursive: true })
  const existingPath = path.join(storageDir, 'zentra', 'zentra', 'avatars', 'user-1.png')
  fs.writeFileSync(existingPath, 'EXISTING_BYTES')

  const archivePath = path.join(root, 'move.zexport')
  fs.writeFileSync(archivePath, packEncryptedArchive(makeSampleExportBundle(), 'pw'), { mode: 0o600 })

  const env = makeFakeImportEnv()
  await assert.rejects(
    () => importInstallation({
      archivePath, passphrase: 'pw', storageDir, yes: true,
      targetVersion: env.targetVersion, targetPostgresMajor: env.targetPostgresMajor,
      targetKeys: env.targetKeys, compose: env.compose, runDb: env.runDb, runReencrypt: env.runReencrypt,
    }),
    refused('import-failed'),
  )
  // Pre-existing file must be untouched and server restarted.
  assert.equal(fs.readFileSync(existingPath, 'utf8'), 'EXISTING_BYTES')
  assert.ok(env.calls.includes('compose:up'))

  // Also test unrelated pre-existing file survives commit failure.
  fs.unlinkSync(existingPath)
  const unrelatedPath = path.join(storageDir, 'keep-me.bin')
  fs.writeFileSync(unrelatedPath, 'UNRELATED')
  const commitFail = makeFakeImportEnv({ failCommit: true })
  await assert.rejects(
    () => importInstallation({
      archivePath, passphrase: 'pw', storageDir, yes: true,
      targetVersion: commitFail.targetVersion, targetPostgresMajor: commitFail.targetPostgresMajor,
      targetKeys: commitFail.targetKeys, compose: commitFail.compose, runDb: commitFail.runDb, runReencrypt: commitFail.runReencrypt,
    }),
    refused('import-failed'),
  )
  assert.equal(fs.readFileSync(unrelatedPath, 'utf8'), 'UNRELATED')
  assert.equal(fs.existsSync(existingPath), false)

  // Partial container write failure removes only newly created paths (never find /var/lib/storage -exec rm -rf).
  const dockerCalls = []
  let writeCount = 0
  const fakeContainerRun = (cmd, args) => {
    dockerCalls.push({ cmd, args })
    if (args.includes('exec') && !args.includes('-i')) return { status: 0, stdout: '', stderr: '' }
    if (args.includes('exec') && args.includes('-i')) {
      writeCount += 1
      if (writeCount === 1) return { status: 0, stdout: 'DIR:/var/lib/storage/avatars\nFILE:/var/lib/storage/avatars/a.png\n', stderr: '' }
      return { status: 1, stdout: 'FILE:/var/lib/storage/avatars/b.png\n', stderr: 'disk full' }
    }
    return { status: 0, stdout: '', stderr: '' }
  }
  assert.throws(
    () => copyStorageToContainer(
      [{ path: 'avatars/a.png', data: Buffer.from('a') }, { path: 'avatars/b.png', data: Buffer.from('b') }],
      { run: fakeContainerRun },
    ),
    refused('import-failed'),
  )
  const rmCall = dockerCalls.find(c => c.args.includes('rm'))
  assert.ok(rmCall, 'expected selective rm cleanup on partial copy failure')
  assert.ok(rmCall.args.includes('/var/lib/storage/avatars/b.png'))
  assert.ok(rmCall.args.includes('/var/lib/storage/avatars/a.png'))
  assert.equal(dockerCalls.some(c => c.args.some(a => String(a).includes('find /var/lib/storage'))), false)
})

test('splitDatabaseSql defers setval out of Phase 1 staging and emits transactional ALTER SEQUENCE for Phase 3', async t => {
  const dump = [
    'COPY public.platform_audit_log (id, action) FROM stdin;',
    "1\tSELECT pg_catalog.setval('public.fake_in_copy', 99, true);",
    '\\.',
    "SELECT pg_catalog.setval('public.platform_audit_log_id_seq', 42, true);",
    "SELECT pg_catalog.setval('public.other_seq', 1, false);",
  ].join('\n')

  const { dataSql, sequenceSql } = splitDatabaseSql(dump)
  assert.ok(dataSql.includes('public.fake_in_copy'))
  assert.equal(dataSql.includes('platform_audit_log_id_seq'), false)
  assert.equal(dataSql.includes('other_seq'), false)
  assert.match(sequenceSql, /ALTER SEQUENCE public\.platform_audit_log_id_seq RESTART WITH 43;/)
  assert.match(sequenceSql, /ALTER SEQUENCE public\.other_seq RESTART WITH 1;/)

  const root = folder(t)
  const archivePath = path.join(root, 'move.zexport')
  const storageDir = path.join(root, 'storage')
  fs.mkdirSync(storageDir, { recursive: true })
  fs.writeFileSync(archivePath, packEncryptedArchive(makeSampleExportBundle({ databaseSql: dump }), 'pw'), { mode: 0o600 })

  const env = makeFakeImportEnv()
  await importInstallation({
    archivePath, passphrase: 'pw', storageDir, yes: true,
    targetVersion: env.targetVersion, targetPostgresMajor: env.targetPostgresMajor,
    targetKeys: env.targetKeys, compose: env.compose, runDb: env.runDb, runReencrypt: env.runReencrypt,
  })
  const stageSql = env.sqlInputs.find(e => e.sql.includes('__ZENTRA_STAGE_EXTRACT__'))?.sql ?? ''
  const commitSql = env.sqlInputs.find(e => e.sql.includes('backup.imported'))?.sql ?? ''
  assert.equal(stageSql.includes('platform_audit_log_id_seq'), false)
  const seqPos = commitSql.indexOf('ALTER SEQUENCE public.platform_audit_log_id_seq RESTART WITH 43;')
  const auditPos = commitSql.indexOf('backup.imported')
  assert.ok(seqPos >= 0, 'expected deferred sequence restart in Phase 3')
  assert.ok(auditPos >= 0, 'expected backup.imported audit insert in Phase 3')
  assert.ok(seqPos < auditPos, 'sequence restart must precede backup.imported audit insert')
})

test('import keeps openRegistration true when operator answers y', async t => {
  const root = folder(t)
  const archivePath = path.join(root, 'move.zexport')
  const storageDir = path.join(root, 'storage')
  fs.mkdirSync(storageDir, { recursive: true })
  fs.writeFileSync(archivePath, packEncryptedArchive(makeSampleExportBundle(), 'pw'), { mode: 0o600 })

  const env = makeFakeImportEnv()
  const result = await importInstallation({
    archivePath, passphrase: 'pw', storageDir,
    targetVersion: env.targetVersion, targetPostgresMajor: env.targetPostgresMajor,
    targetKeys: env.targetKeys, compose: env.compose, runDb: env.runDb, runReencrypt: env.runReencrypt,
    ask: async () => 'y',
  })
  assert.equal(result.openRegistration, true)
  const commitSql = env.sqlInputs.find(entry => entry.sql.includes('backup.imported'))?.sql ?? ''
  assert.match(commitSql, /openRegistration', true/)
})

test('import parses JSON stage output even when psql prints command tags like ROLLBACK', async t => {
  const root = folder(t)
  const archivePath = path.join(root, 'move.zexport')
  const storageDir = path.join(root, 'storage')
  fs.mkdirSync(storageDir, { recursive: true })
  fs.writeFileSync(archivePath, packEncryptedArchive(makeSampleExportBundle(), 'pw'), { mode: 0o600 })

  const env = makeFakeImportEnv()
  const baseRunDb = env.runDb
  const noisyRunDb = (sql, opts) => {
    const out = baseRunDb(sql, opts)
    if (sql.includes('__ZENTRA_STAGE_EXTRACT__')) return `BEGIN\nSET\nDO\n${out}\nROLLBACK\n`
    return out
  }
  const result = await importInstallation({
    archivePath, passphrase: 'pw', storageDir, yes: true,
    targetVersion: env.targetVersion, targetPostgresMajor: env.targetPostgresMajor,
    targetKeys: env.targetKeys, compose: env.compose, runDb: noisyRunDb, runReencrypt: env.runReencrypt,
  })
  assert.equal(result.ok, true)
})
