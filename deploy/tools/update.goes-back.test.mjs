import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { folder, me, release, releaseFolder } from './fixtures.mjs'
import { ensureSecrets, writeSettings } from './config.mjs'
import { readState, writeState } from './state.mjs'
import { verifyRelease } from './verify.mjs'
import { writeBackupFixture } from './update.test-helpers.mjs'
import { readUpdateJournal } from './rollback.mjs'
import { downloadReleaseAssets, runUpdate } from './update.mjs'

function setupRollbackServer(t) {
  const root = folder(t)
  const etcDir = path.join(root, 'etc')
  const updateDir = path.join(root, 'update')
  const backupsDir = path.join(root, 'backups')
  const releasesRoot = path.join(root, 'releases')
  for (const dir of [etcDir, updateDir, backupsDir, releasesRoot]) {
    fs.mkdirSync(dir, { recursive: true })
  }
  writeSettings(etcDir, { address: 'zentra.company.com', connection: 'auto' })
  ensureSecrets(etcDir)
  writeState(etcDir, { installed: '1.4.0', installing: null })

  const fromRel = release({ version: '1.4.0', tag: 'v1.4.0' })
  const fromDir = path.join(releasesRoot, '1.4.0')
  fs.cpSync(releaseFolder(t, fromRel), fromDir, { recursive: true })
  const verifiedFrom = verifyRelease({ dir: fromDir, tag: fromRel.tag, run: () => ({ status: 0 }) })

  const toRel = release({
    version: '1.5.0',
    tag: 'v1.5.0',
    minimumFrom: '1.0.0',
    migrations: {
      '20260101000000_first.sql': fromRel.migrations['20260101000000_first.sql'],
      '20260201000000_second.sql': 'b'.repeat(64),
    },
  })
  const toStageDir = releaseFolder(t, toRel)
  const backupId = 'pre-update-20261229T110000Z-def456'

  const createBackupFn = ({ version, kind, paused }) => {
    const backupDir = writeBackupFixture({
      backupsDir,
      id: backupId,
      version,
      postgres: fromRel.postgres,
      kind,
      paused,
      etcDir,
    })
    return { ok: true, backupDir, manifest: { id: backupId, version, kind, paused } }
  }

  const downloadFn = ({ tag, targetDir }) => {
    fs.mkdirSync(targetDir, { recursive: true })
    fs.cpSync(toStageDir, targetDir, { recursive: true })
    return verifyRelease({ dir: targetDir, tag, installed: '1.4.0', run: () => ({ status: 0 }) })
  }

  const dockerCalls = []
  const dockerRun = (_file, args, options) => {
    dockerCalls.push({ args, options })
    return { status: 0, stdout: '', stderr: '' }
  }

  return {
    etcDir,
    updateDir,
    backupsDir,
    releasesRoot,
    fromRel,
    verifiedFrom,
    toRel,
    backupId,
    createBackupFn,
    downloadFn,
    dockerCalls,
    dockerRun,
  }
}

test('update.goes-back leaves everything untouched when release signature verification fails', async t => {
  const env = setupRollbackServer(t)
  const events = []
  const result = await runUpdate({
    etcDir: env.etcDir,
    updateDir: env.updateDir,
    backupsDir: env.backupsDir,
    releasesRoot: env.releasesRoot,
    installed: '1.4.0',
    fromRelease: env.verifiedFrom,
    targetTag: 'v1.5.0',
    owner: me,
    drainMs: 0,
    statfs: () => ({ bavail: 1000, bsize: 10 * 1024 * 1024 }),
    downloadFn: () => {
      events.push('download')
      throw Object.assign(new Error('signature invalid'), { code: 'signature' })
    },
    createBackupFn: () => {
      events.push('backup')
      throw new Error('must not back up after signature failure')
    },
    composeFor: () => (action) => {
      events.push(`compose:${action}`)
      return ''
    },
    run: env.dockerRun,
  })

  assert.equal(result.ok, false)
  assert.equal(result.reason, 'signature')
  assert.equal(result.phase, 'download')
  assert.equal(result.rolledBack, false)
  assert.deepEqual(events, ['download'])
  assert.deepEqual(readState(env.etcDir), { format: 1, installed: '1.4.0', installing: null })
  assert.equal(fs.existsSync(path.join(env.releasesRoot, '1.5.0')), false)
  const status = JSON.parse(fs.readFileSync(path.join(env.updateDir, 'status.json'), 'utf8'))
  assert.equal(status.paused, false)
  assert.equal(status.state, 'failed')
})

test('update.goes-back fails cleanly before pausing when pulling the target tools digest fails', async t => {
  const env = setupRollbackServer(t)
  const events = []
  const result = await runUpdate({
    etcDir: env.etcDir,
    updateDir: env.updateDir,
    backupsDir: env.backupsDir,
    releasesRoot: env.releasesRoot,
    installed: '1.4.0',
    fromRelease: env.verifiedFrom,
    targetTag: 'v1.5.0',
    owner: me,
    drainMs: 0,
    statfs: () => ({ bavail: 1000, bsize: 10 * 1024 * 1024 }),
    downloadFn: env.downloadFn,
    createBackupFn: () => {
      events.push('backup')
      throw new Error('must not back up when tools image pull fails')
    },
    composeFor: () => (action) => {
      events.push(`compose:${action}`)
      return ''
    },
    run: (_file, args) => {
      if (args[0] === 'pull' && args.includes(env.toRel.images.tools)) {
        return { status: 1, stdout: '', stderr: 'registry unavailable' }
      }
      return { status: 0, stdout: '', stderr: '' }
    },
  })

  assert.equal(result.ok, false)
  assert.equal(result.phase, 'download')
  assert.equal(result.rolledBack, false)
  assert.deepEqual(events, ['compose:pull'])
  assert.deepEqual(readState(env.etcDir), { format: 1, installed: '1.4.0', installing: null })
  const status = JSON.parse(fs.readFileSync(path.join(env.updateDir, 'status.json'), 'utf8'))
  assert.equal(status.paused, false)
  assert.equal(status.state, 'failed')
})

test('update.goes-back rejects incomplete pre-update backup with changedFiles before migration', async t => {
  const env = setupRollbackServer(t)
  const events = []
  const result = await runUpdate({
    etcDir: env.etcDir,
    updateDir: env.updateDir,
    backupsDir: env.backupsDir,
    releasesRoot: env.releasesRoot,
    installed: '1.4.0',
    fromRelease: env.verifiedFrom,
    targetTag: 'v1.5.0',
    owner: me,
    drainMs: 0,
    statfs: () => ({ bavail: 1000, bsize: 10 * 1024 * 1024 }),
    downloadFn: env.downloadFn,
    createBackupFn: ({ version, kind, paused }) => {
      events.push('backup-incomplete')
      const backupDir = writeBackupFixture({
        backupsDir: env.backupsDir,
        id: env.backupId,
        version,
        postgres: env.fromRel.postgres,
        kind,
        paused,
        etcDir: env.etcDir,
      })
      return {
        ok: true,
        backupDir,
        manifest: { id: env.backupId, version, kind, paused, changedFiles: ['storage/missing.png'] },
      }
    },
    composeFor: ({ release: rel }) => (action) => {
      events.push(`${rel.version}:${action}`)
      if (action === 'readOpenRegistration') return 'false\n'
      return ''
    },
    run: env.dockerRun,
  })

  assert.equal(result.ok, false)
  assert.equal(result.phase, 'backup')
  assert.equal(result.rolledBack, false)
  assert.match(result.error.message, /incomplete/i)
  assert.ok(events.includes('1.4.0:stopApp'))
  assert.ok(events.includes('1.4.0:up'))
  assert.ok(events.includes('1.4.0:syncRepositories'))
  assert.equal(events.some(e => e.includes('migrate')), false)
  assert.deepEqual(readState(env.etcDir), { format: 1, installed: '1.4.0', installing: null })
  assert.equal(JSON.parse(fs.readFileSync(path.join(env.updateDir, 'status.json'), 'utf8')).paused, false)
  assert.equal(readUpdateJournal(env.etcDir), null)
})

test('update.goes-back fails download on 404 asset and preserves existing cached release', async t => {
  const env = setupRollbackServer(t)
  const staging = path.join(env.releasesRoot, '.staging-test')
  await assert.rejects(
    () => downloadReleaseAssets({
      tag: 'v1.5.0',
      targetDir: staging,
      installed: '1.4.0',
      fetchImpl: async () => ({ ok: false, status: 404, url: 'https://github.com/example/release.json' }),
      verifyFn: () => assert.fail('must not verify on 404'),
    }),
    error => error.code === 'update-failed',
  )

  const cachedDir = path.join(env.releasesRoot, '1.5.0')
  fs.mkdirSync(cachedDir, { recursive: true })
  fs.writeFileSync(path.join(cachedDir, 'sentinel.txt'), 'keep')

  const result = await runUpdate({
    etcDir: env.etcDir,
    updateDir: env.updateDir,
    backupsDir: env.backupsDir,
    releasesRoot: env.releasesRoot,
    installed: '1.4.0',
    fromRelease: env.verifiedFrom,
    targetTag: 'v1.5.0',
    owner: me,
    drainMs: 0,
    statfs: () => ({ bavail: 1000, bsize: 10 * 1024 * 1024 }),
    fetchImpl: async () => ({ ok: false, status: 404, url: 'https://github.com/example/release.json' }),
    createBackupFn: () => assert.fail('must not back up after 404'),
    composeFor: () => () => assert.fail('must not touch docker after 404'),
    run: env.dockerRun,
  })

  assert.equal(result.ok, false)
  assert.equal(result.phase, 'download')
  assert.equal(result.rolledBack, false)
  assert.equal(fs.readFileSync(path.join(cachedDir, 'sentinel.txt'), 'utf8'), 'keep')
  assert.equal(JSON.parse(fs.readFileSync(path.join(env.updateDir, 'status.json'), 'utf8')).paused, false)
})

test('update.goes-back reopens and restarts jobs when pre-update backup fails', async t => {
  const env = setupRollbackServer(t)
  const events = []
  const result = await runUpdate({
    etcDir: env.etcDir,
    updateDir: env.updateDir,
    backupsDir: env.backupsDir,
    releasesRoot: env.releasesRoot,
    installed: '1.4.0',
    fromRelease: env.verifiedFrom,
    targetTag: 'v1.5.0',
    owner: me,
    drainMs: 0,
    statfs: () => ({ bavail: 1000, bsize: 10 * 1024 * 1024 }),
    downloadFn: env.downloadFn,
    createBackupFn: () => {
      events.push('backup-fail')
      throw Object.assign(new Error('disk error'), { code: 'backup-failed' })
    },
    composeFor: ({ release: rel }) => (action) => {
      events.push(`${rel.version}:${action}`)
      if (action === 'readOpenRegistration') return 'false\n'
      return ''
    },
    run: env.dockerRun,
  })

  assert.equal(result.ok, false)
  assert.equal(result.phase, 'backup')
  assert.equal(result.rolledBack, false)
  assert.ok(events.includes('1.4.0:stopApp'))
  assert.ok(events.includes('1.4.0:up'))
  assert.ok(events.includes('1.4.0:syncRepositories'))
  assert.equal(events.some(e => e.includes('migrate')), false)
  assert.deepEqual(readState(env.etcDir), { format: 1, installed: '1.4.0', installing: null })
  assert.equal(JSON.parse(fs.readFileSync(path.join(env.updateDir, 'status.json'), 'utf8')).paused, false)
  assert.equal(readUpdateJournal(env.etcDir), null)
})

test('update.goes-back retains pause/backup journal and paused status when resuming previous app fails', async t => {
  for (const [scenario, failOn] of [
    ['partial-stopApp', action => action === 'stopApp'],
    ['backup-and-up-fail', action => action === 'up'],
  ]) {
    const env = setupRollbackServer(t)
    const result = await runUpdate({
      etcDir: env.etcDir,
      updateDir: env.updateDir,
      backupsDir: env.backupsDir,
      releasesRoot: env.releasesRoot,
      installed: '1.4.0',
      fromRelease: env.verifiedFrom,
      targetTag: 'v1.5.0',
      owner: me,
      drainMs: 0,
      statfs: () => ({ bavail: 1000, bsize: 10 * 1024 * 1024 }),
      downloadFn: env.downloadFn,
      createBackupFn: () => {
        if (scenario === 'backup-and-up-fail') {
          throw Object.assign(new Error('disk error'), { code: 'backup-failed' })
        }
        assert.fail('must not back up when stopApp fails')
      },
      composeFor: ({ release: rel }) => (action) => {
        if (action === 'readOpenRegistration') return 'false\n'
        if (rel.version === '1.4.0' && (failOn(action) || action === 'up')) {
          throw Object.assign(new Error(`${action} failed`), { code: 'compose-failed' })
        }
        return ''
      },
      run: env.dockerRun,
    })

    assert.equal(result.ok, false, scenario)
    assert.equal(result.resumeFailed, true, scenario)
    const expectedPhase = scenario === 'partial-stopApp' ? 'pause' : 'backup'
    assert.equal(readUpdateJournal(env.etcDir)?.phase, expectedPhase, scenario)
    const status = JSON.parse(fs.readFileSync(path.join(env.updateDir, 'status.json'), 'utf8'))
    assert.equal(status.paused, true, scenario)
    assert.match(status.message, /update repair/i, scenario)
  }
})

test('update.goes-back automatically rolls back on migration failure and keeps failed volumes', async t => {
  const env = setupRollbackServer(t)
  const events = []
  const result = await runUpdate({
    etcDir: env.etcDir,
    updateDir: env.updateDir,
    backupsDir: env.backupsDir,
    releasesRoot: env.releasesRoot,
    installed: '1.4.0',
    fromRelease: env.verifiedFrom,
    targetTag: 'v1.5.0',
    owner: me,
    drainMs: 0,
    statfs: () => ({ bavail: 1000, bsize: 10 * 1024 * 1024 }),
    downloadFn: env.downloadFn,
    createBackupFn: env.createBackupFn,
    composeFor: ({ release: rel }) => (action) => {
      events.push(`${rel.version}:${action}`)
      if (action === 'readOpenRegistration') return 'false\n'
      if (action === 'readVersion') return `${rel.version}\n`
      if (rel.version === '1.5.0' && action === 'migrate') {
        throw Object.assign(new Error('migration failed'), { code: 'compose-failed' })
      }
      return ''
    },
    run: env.dockerRun,
  })

  assert.equal(result.ok, false)
  assert.equal(result.phase, 'migrate')
  assert.equal(result.rolledBack, true)
  assert.equal(result.failedVolumes.length, 3)
  assert.deepEqual(readState(env.etcDir), { format: 1, installed: '1.4.0', installing: null })
  const status = JSON.parse(fs.readFileSync(path.join(env.updateDir, 'status.json'), 'utf8'))
  assert.equal(status.paused, false)
  assert.equal(status.rolledBack, true)
  assert.equal(status.state, 'failed')
  assert.equal(readUpdateJournal(env.etcDir).phase, 'idle')
  assert.deepEqual(readUpdateJournal(env.etcDir).failedVolumes, result.failedVolumes)
  assert.ok(events.includes('1.4.0:up'))
  assert.ok(events.includes('1.4.0:syncRepositories'))
})

test('update.goes-back automatically rolls back on startup failure', async t => {
  const env = setupRollbackServer(t)
  const result = await runUpdate({
    etcDir: env.etcDir,
    updateDir: env.updateDir,
    backupsDir: env.backupsDir,
    releasesRoot: env.releasesRoot,
    installed: '1.4.0',
    fromRelease: env.verifiedFrom,
    targetTag: 'v1.5.0',
    owner: me,
    drainMs: 0,
    statfs: () => ({ bavail: 1000, bsize: 10 * 1024 * 1024 }),
    downloadFn: env.downloadFn,
    createBackupFn: env.createBackupFn,
    composeFor: ({ release: rel }) => (action) => {
      if (action === 'readOpenRegistration') return 'false\n'
      if (action === 'readVersion') return `${rel.version}\n`
      if (rel.version === '1.5.0' && action === 'private') {
        throw Object.assign(new Error('api crashed'), { code: 'compose-failed' })
      }
      return ''
    },
    run: env.dockerRun,
  })

  assert.equal(result.ok, false)
  assert.equal(result.phase, 'start')
  assert.equal(result.rolledBack, true)
  assert.deepEqual(readState(env.etcDir), { format: 1, installed: '1.4.0', installing: null })
})

test('update.goes-back rolls back when step 7 detects registration flag drift or missing migration', async t => {
  for (const [label, override] of [
    ['registration-changed', action => action === 'readOpenRegistration' ? 'true\n' : null],
    ['missing-migration', action => action === 'readMigrations' ? '20260101000000\n' : null],
    ['wrong-version', action => action === 'readVersion' ? '1.4.0\n' : null],
    ['auth-down', action => {
      if (action === 'checkAuth') throw Object.assign(new Error('auth down'), { code: 'compose-failed' })
      return null
    }],
  ]) {
    const env = setupRollbackServer(t)
    const result = await runUpdate({
      etcDir: env.etcDir,
      updateDir: env.updateDir,
      backupsDir: env.backupsDir,
      releasesRoot: env.releasesRoot,
      installed: '1.4.0',
      fromRelease: env.verifiedFrom,
      targetTag: 'v1.5.0',
      owner: me,
      drainMs: 0,
      statfs: () => ({ bavail: 1000, bsize: 10 * 1024 * 1024 }),
      downloadFn: env.downloadFn,
      createBackupFn: env.createBackupFn,
      composeFor: ({ release: rel }) => (action) => {
        if (rel.version === '1.5.0') {
          const custom = override(action)
          if (custom !== null) return custom
        }
        if (action === 'readOpenRegistration') return 'false\n'
        if (action === 'readVersion') return `${rel.version}\n`
        if (action === 'readMigrations') return '20260101000000\n20260201000000\n'
        return ''
      },
      run: env.dockerRun,
    })

    assert.equal(result.ok, false, label)
    assert.equal(result.phase, 'verify', label)
    assert.equal(result.rolledBack, true, label)
    assert.deepEqual(readState(env.etcDir), { format: 1, installed: '1.4.0', installing: null }, label)
  }
})
