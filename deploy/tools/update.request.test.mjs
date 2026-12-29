import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { folder, me, release, releaseFolder } from './fixtures.mjs'
import { ensureSecrets, writeSettings } from './config.mjs'
import { writeState } from './state.mjs'
import { verifyRelease } from './verify.mjs'
import { writeUpdateJournal } from './rollback.mjs'
import { writeBackupFixture } from './update.test-helpers.mjs'
import {
  REQUEST_PATH_UNIT,
  REQUEST_SERVICE_UNIT,
  REQUEST_UNITS,
  UPDATE_UNITS,
  installRecoveryUnit,
  runUpdate,
  runUpdateFromRequest,
  validateUpdateArgs,
} from './update.mjs'

const systemdSourceDir = path.resolve(import.meta.dirname, '../systemd')
const TOKEN = 'R'.repeat(43)
const refused = code => error => error.code === code

function setupServer(t, { fromVersion = '1.4.0', toVersion = '1.5.0' } = {}) {
  const root = folder(t)
  const etcDir = path.join(root, 'etc')
  const updateDir = path.join(root, 'update')
  const backupsDir = path.join(root, 'backups')
  const releasesRoot = path.join(root, 'releases')
  const binDir = path.join(root, 'bin')
  for (const dir of [etcDir, updateDir, backupsDir, releasesRoot, binDir]) {
    fs.mkdirSync(dir, { recursive: true })
  }
  writeSettings(etcDir, { address: 'zentra.company.com', connection: 'auto' })
  ensureSecrets(etcDir)
  writeState(etcDir, { installed: fromVersion, installing: null })

  const commandPath = path.join(binDir, 'zentra')
  fs.writeFileSync(
    commandPath,
    `#!/bin/sh\n# Zentra server command\nversion='${fromVersion}'\ntools='ghcr.io/example/zentra-tools@sha256:${'1'.repeat(64)}'\n`,
    { mode: 0o755 },
  )

  const fromRel = release({ version: fromVersion, tag: 'v' + fromVersion })
  fs.cpSync(releaseFolder(t, fromRel), path.join(releasesRoot, fromVersion), { recursive: true })

  const toRel = release({ version: toVersion, tag: 'v' + toVersion })
  const toFixtureDir = releaseFolder(t, toRel)

  const compose = () => (action) => {
    if (action === 'readOpenRegistration') return 'false'
    if (action === 'readVersion') return toVersion
    if (action === 'readMigrations') return Object.keys(toRel.migrations).map(name => name.split('_')[0]).join('\n')
    return ''
  }

  return {
    root,
    etcDir,
    updateDir,
    backupsDir,
    releasesRoot,
    commandPath,
    fromRel,
    toRel,
    toFixtureDir,
    compose,
    backupFn: ({ backupsDir: dir, etcDir: etc, version, postgres }) => {
      const id = 'pre-update-20261229T120000Z-abc123'
      writeBackupFixture({ backupsDir: dir, id, version, postgres, kind: 'pre-update', paused: true, etcDir: etc })
      return { manifest: { id, changedFiles: [] } }
    },
    downloadFn: async ({ targetDir }) => {
      fs.cpSync(toFixtureDir, targetDir, { recursive: true })
      return toRel
    },
    runOk: () => ({ status: 0, stdout: '', stderr: '' }),
  }
}

test('systemd path and service units wake helper on request.json and install cleanly', t => {
  assert.deepEqual([...REQUEST_UNITS], [REQUEST_PATH_UNIT, REQUEST_SERVICE_UNIT])
  assert.ok(UPDATE_UNITS.includes(REQUEST_PATH_UNIT))
  assert.ok(UPDATE_UNITS.includes(REQUEST_SERVICE_UNIT))

  const pathUnit = fs.readFileSync(path.join(systemdSourceDir, REQUEST_PATH_UNIT), 'utf8')
  assert.match(pathUnit, /PathExists=\/var\/lib\/zentra\/update\/request\.json/)
  assert.match(pathUnit, /Unit=zentra-update\.service/)
  assert.match(pathUnit, /WantedBy=multi-user\.target/)

  const serviceUnit = fs.readFileSync(path.join(systemdSourceDir, REQUEST_SERVICE_UNIT), 'utf8')
  assert.match(serviceUnit, /After=docker\.service/)
  assert.match(serviceUnit, /Requires=docker\.service/)
  assert.match(serviceUnit, /Type=oneshot/)
  assert.match(serviceUnit, /ExecStart=\/usr\/local\/bin\/zentra update --from-request/)
  assert.match(serviceUnit, /UMask=0077/)
  assert.match(serviceUnit, /NoNewPrivileges=true/)
  assert.match(serviceUnit, /PrivateTmp=true/)

  const targetDir = folder(t)
  const installed = installRecoveryUnit({ sourceDir: systemdSourceDir, targetDir })
  assert.equal(installed.ok, true)
  for (const unit of UPDATE_UNITS) {
    assert.equal(fs.statSync(path.join(targetDir, unit)).mode & 0o777, 0o644)
  }

  const dockerfile = fs.readFileSync(path.resolve(import.meta.dirname, './Dockerfile'), 'utf8')
  assert.match(dockerfile, /systemd\/\*\.path/)

  const wrapper = fs.readFileSync(path.resolve(import.meta.dirname, '../zentra'), 'utf8')
  assert.match(wrapper, /\[ "\$\{2:-\}" != --from-request \]/)
  assert.match(wrapper, /systemctl enable --now zentra-update\.path/)
  assert.match(wrapper, /zentra-update\.path zentra-update\.service/)
})

test('validateUpdateArgs accepts --from-request and rejects extra arguments', () => {
  assert.deepEqual(validateUpdateArgs(['--from-request']), { mode: 'from-request' })
  assert.throws(() => validateUpdateArgs(['--from-request', 'v1.5.0']), refused('bad-command'))
})

test('runUpdateFromRequest claims valid request, preserves token in status.json, and cleans up', async t => {
  const env = setupServer(t)
  const reqFile = path.join(env.updateDir, 'request.json')
  fs.writeFileSync(reqFile, JSON.stringify({ version: 'v1.5.0', token: TOKEN, askedBy: 'owner-uuid' }), { mode: 0o600 })

  const result = await runUpdateFromRequest({
    ...env,
    installed: '1.4.0',
    fromRelease: env.fromRel,
    owner: me,
    expectedUid: process.getuid(),
    drainMs: 0,
    pauseRefreshMs: 60_000,
    statfs: () => ({ bavail: 10000000, bsize: 4096 }),
    downloadFn: env.downloadFn,
    verifyFn: verifyRelease,
    createBackupFn: env.backupFn,
    composeFor: env.compose,
    run: env.runOk,
  })

  assert.equal(result.ok, true)
  assert.equal(fs.existsSync(reqFile), false)
  assert.equal(fs.existsSync(path.join(env.updateDir, '.request.processing')), false)
  const status = JSON.parse(fs.readFileSync(path.join(env.updateDir, 'status.json'), 'utf8'))
  assert.equal(status.token, TOKEN)
  assert.equal(status.state, 'succeeded')
  assert.equal(status.from, '1.4.0')
  assert.equal(status.to, '1.5.0')
  assert.equal(status.paused, false)
})

test('runUpdateFromRequest skips cleanly when request.json is missing', async t => {
  const env = setupServer(t)
  const result = await runUpdateFromRequest({
    ...env,
    installed: '1.4.0',
    fromRelease: env.fromRel,
    owner: me,
    expectedUid: process.getuid(),
  })
  assert.equal(result.ok, true)
  assert.equal(result.skipped, true)
})

test('runUpdateFromRequest rejects hostile and malformed requests without touching status.json', async t => {
  const env = setupServer(t)
  const statusPath = path.join(env.updateDir, 'status.json')
  const sentinelStatus = { state: 'running', paused: true, token: 'Z'.repeat(43) }
  fs.writeFileSync(statusPath, JSON.stringify(sentinelStatus), { mode: 0o640 })

  const reqFile = path.join(env.updateDir, 'request.json')
  const cases = [
    {
      name: 'symlink',
      setup: () => {
        const target = path.join(env.root, 'outside.json')
        fs.writeFileSync(target, JSON.stringify({ version: 'v1.5.0', token: TOKEN }), { mode: 0o600 })
        fs.symlinkSync(target, reqFile)
        return () => assert.ok(fs.existsSync(target))
      },
    },
    {
      name: 'fifo',
      setup: () => {
        assert.equal(spawnSync('mkfifo', [reqFile]).status, 0)
        return () => {}
      },
    },
    {
      name: 'hardlink',
      setup: () => {
        const other = path.join(env.root, 'hardlink-source.json')
        fs.writeFileSync(other, JSON.stringify({ version: 'v1.5.0', token: TOKEN }), { mode: 0o600 })
        fs.linkSync(other, reqFile)
        return () => {
          assert.ok(fs.existsSync(other))
          fs.rmSync(other, { force: true })
        }
      },
    },
    ...([0o644, 0o640, 0o666, 0o622, 0o604]).map(mode => ({
      name: `mode-${mode.toString(8)}`,
      setup: () => {
        fs.writeFileSync(reqFile, JSON.stringify({ version: 'v1.5.0', token: TOKEN }))
        fs.chmodSync(reqFile, mode)
        return () => {}
      },
    })),
    {
      name: 'wrong-uid',
      expectedUid: process.getuid() + 1,
      setup: () => {
        fs.writeFileSync(reqFile, JSON.stringify({ version: 'v1.5.0', token: TOKEN }), { mode: 0o600 })
        return () => {}
      },
    },
    ...[
      '../v1.5.0',
      'v1.5.0/../1.6.0',
      'v1.5.0/extra',
      'v01.5.0',
      '1.5.0',
      'v1.5.0;id',
    ].map(badVersion => ({
      name: `bad-version-${badVersion}`,
      setup: () => {
        fs.writeFileSync(reqFile, JSON.stringify({ version: badVersion, token: TOKEN }), { mode: 0o600 })
        return () => {}
      },
    })),
    {
      name: 'oversized-json',
      setup: () => {
        fs.writeFileSync(reqFile, JSON.stringify({ version: 'v1.5.0', token: TOKEN, pad: 'x'.repeat(20_000) }), { mode: 0o600 })
        return () => {}
      },
    },
    {
      name: 'invalid-json',
      setup: () => {
        fs.writeFileSync(reqFile, '{SECRET_SENTINEL', { mode: 0o600 })
        return () => {}
      },
    },
    {
      name: 'non-object-json',
      setup: () => {
        fs.writeFileSync(reqFile, '["v1.5.0"]', { mode: 0o600 })
        return () => {}
      },
    },
    {
      name: 'bad-token',
      setup: () => {
        fs.writeFileSync(reqFile, JSON.stringify({ version: 'v1.5.0', token: 'short' }), { mode: 0o600 })
        return () => {}
      },
    },
  ]

  for (const item of cases) {
    fs.rmSync(reqFile, { force: true })
    const verifyAfter = item.setup()
    await assert.rejects(
      () => runUpdateFromRequest({
        ...env,
        installed: '1.4.0',
        fromRelease: env.fromRel,
        owner: me,
        expectedUid: item.expectedUid ?? process.getuid(),
      }),
      error => {
        assert.equal(error.code, 'bad-request', item.name)
        assert.doesNotMatch(error.message, /SECRET_SENTINEL/, item.name)
        return true
      },
      item.name,
    )
    assert.equal(fs.existsSync(reqFile), false, `${item.name}: request.json should be cleaned up`)
    assert.equal(fs.existsSync(path.join(env.updateDir, '.request.processing')), false, item.name)
    assert.deepEqual(JSON.parse(fs.readFileSync(statusPath, 'utf8')), sentinelStatus, item.name)
    verifyAfter()
  }

  // Directory at request.json must not be followed or recursively deleted.
  fs.mkdirSync(reqFile)
  await assert.rejects(
    () => runUpdateFromRequest({
      ...env,
      installed: '1.4.0',
      fromRelease: env.fromRel,
      owner: me,
      expectedUid: process.getuid(),
    }),
    refused('bad-request'),
  )
  assert.ok(fs.lstatSync(reqFile).isDirectory())
  fs.rmdirSync(reqFile)

  // Symlinked updateDir is rejected without modifying target.
  const symDir = path.join(env.root, 'sym-update')
  fs.symlinkSync(env.updateDir, symDir)
  fs.writeFileSync(reqFile, JSON.stringify({ version: 'v1.5.0', token: TOKEN }), { mode: 0o600 })
  await assert.rejects(
    () => runUpdateFromRequest({
      ...env,
      updateDir: symDir,
      installed: '1.4.0',
      fromRelease: env.fromRel,
      owner: me,
      expectedUid: process.getuid(),
    }),
    refused('bad-request'),
  )
  assert.deepEqual(JSON.parse(fs.readFileSync(statusPath, 'utf8')), sentinelStatus)
})

test('runUpdateFromRequest refuses older version and writes failed status with matching token', async t => {
  const env = setupServer(t, { fromVersion: '1.4.0', toVersion: '1.5.0' })
  const reqFile = path.join(env.updateDir, 'request.json')
  fs.writeFileSync(reqFile, JSON.stringify({ version: 'v1.3.0', token: TOKEN }), { mode: 0o600 })

  await assert.rejects(
    () => runUpdateFromRequest({
      ...env,
      installed: '1.4.0',
      fromRelease: env.fromRel,
      owner: me,
      expectedUid: process.getuid(),
      statfs: () => ({ bavail: 10000000, bsize: 4096 }),
    }),
    refused('older-version'),
  )
  assert.equal(fs.existsSync(reqFile), false)
  const status = JSON.parse(fs.readFileSync(path.join(env.updateDir, 'status.json'), 'utf8'))
  assert.equal(status.token, TOKEN)
  assert.equal(status.state, 'failed')
  assert.equal(status.paused, false)
})

test('runUpdate rejects invalid requestToken and preserves active pause on unfinished journal', async t => {
  const env = setupServer(t)
  await assert.rejects(
    () => runUpdate({
      ...env,
      installed: '1.4.0',
      fromRelease: env.fromRel,
      owner: me,
      requestToken: 'not-valid',
    }),
    refused('bad-request'),
  )

  const statusPath = path.join(env.updateDir, 'status.json')
  const pausedStatus = { state: 'running', paused: true, token: 'P'.repeat(43) }
  fs.writeFileSync(statusPath, JSON.stringify(pausedStatus), { mode: 0o640 })
  writeUpdateJournal(env.etcDir, { format: 1, phase: 'migrate', fromVersion: '1.4.0', toVersion: '1.5.0' })
  await assert.rejects(
    () => runUpdate({
      ...env,
      installed: '1.4.0',
      fromRelease: env.fromRel,
      owner: me,
      requestToken: TOKEN,
    }),
    refused('unfinished-update'),
  )
  assert.deepEqual(JSON.parse(fs.readFileSync(statusPath, 'utf8')), pausedStatus)
})
