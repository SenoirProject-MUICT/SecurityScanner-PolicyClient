// The install on a Mac or Windows computer: a user folder, one project name, localhost.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { makeLayout } from './layout.mjs'
import { buildSettings, ensureSecrets, readSettings, writeSettings } from './config.mjs'
import { runCompose } from './compose.mjs'
import { verifyRelease } from './verify.mjs'
import { ownsCommand } from './recovery.mjs'
import { updateHostWrapper } from './update.mjs'
import { folder, releaseFolder } from './fixtures.mjs'

const mac = { ZENTRA_HOME: '/Users/ann/.zentra', ZENTRA_PLATFORM: 'darwin' }

test('without settings the layout is the Linux server layout', () => {
  assert.deepEqual({ ...makeLayout({}) }, {
    local: false, platform: 'linux', project: 'zentra', home: undefined,
    etc: '/etc/zentra', certs: '/etc/zentra/certs', update: '/var/lib/zentra/update',
    backups: '/var/lib/zentra/backups', lock: '/var/lib/zentra/server.lock',
    releases: '/opt/zentra/releases', command: '/host-bin/zentra', stateRoot: '/var/lib/zentra',
  })
})

test('a user folder puts every path under one folder', () => {
  const layout = makeLayout(mac)
  assert.equal(layout.local, true)
  assert.equal(layout.etc, '/Users/ann/.zentra/etc')
  assert.equal(layout.update, '/Users/ann/.zentra/state/update')
  assert.equal(layout.backups, '/Users/ann/.zentra/state/backups')
  assert.equal(layout.lock, '/Users/ann/.zentra/state/server.lock')
  assert.equal(layout.releases, '/Users/ann/.zentra/releases')
  assert.equal(layout.command, '/Users/ann/.zentra/bin/zentra')
  assert.equal(makeLayout({ ...mac, ZENTRA_PLATFORM: 'windows' }).command, '/host-bin/zentra.cmd')
})

test('a folder or project name that Compose could misread is refused', () => {
  for (const home of ['relative/dir', '/Users/ann smith/.zentra', '/Users/ann/.zentra;rm', '/', '/a/../b', '/a//b']) {
    assert.throws(() => makeLayout({ ZENTRA_HOME: home, ZENTRA_PLATFORM: 'darwin' }), /ZENTRA_HOME/, home)
  }
  assert.throws(() => makeLayout({ ZENTRA_HOME: '/Users/ann/.zentra' }), /ZENTRA_PLATFORM/)
  for (const project of ['Zentra', 'a-b', '1a', '', 'x'.repeat(30)]) {
    assert.throws(() => makeLayout({ ...mac, ZENTRA_PROJECT: project }), /ZENTRA_PROJECT/, project)
  }
  assert.equal(makeLayout({ ...mac, ZENTRA_PROJECT: 'zentratest' }).project, 'zentratest')
})

test('local settings point at localhost and a port above 1023', () => {
  assert.deepEqual(buildSettings({ address: 'localhost', connection: 'http', localPort: 8080 }), {
    SITE_URL: 'http://localhost:8080', ZENTRA_CONNECTION: 'http', ZENTRA_SITE_ADDRESS: ':8080',
    ZENTRA_GITHUB_WEBHOOKS: 'false', ZENTRA_LOCAL_PORT: '8080',
  })
  for (const bad of [
    { address: 'localhost', connection: 'http', localPort: 80 },
    { address: 'localhost', connection: 'http', localPort: 70000 },
    { address: 'localhost', connection: 'http', localPort: 8080.5 },
    { address: 'localhost', connection: 'http', localPort: '8080' },
    { address: 'zentra.company.com', connection: 'http', localPort: 8080 },
    { address: 'localhost', connection: 'own', localPort: 8080 },
    { address: 'localhost', connection: 'http', localPort: 8080, webhooks: true },
    { address: 'localhost', connection: 'http', localPort: 8080, bindAddress: '0.0.0.0' },
  ]) assert.throws(() => buildSettings(bad), error => error.code === 'bad-setting', JSON.stringify(bad))
})

test('localhost stays refused for a server without a local port', () => {
  assert.throws(() => buildSettings({ address: 'localhost', connection: 'http' }), error => error.code === 'bad-address')
})

test('local settings are saved and read back unchanged, and edits are refused', t => {
  const dir = folder(t)
  writeSettings(dir, { address: 'localhost', connection: 'http', localPort: 8123 })
  assert.equal(readSettings(dir).SITE_URL, 'http://localhost:8123')
  assert.equal(readSettings(dir).ZENTRA_LOCAL_PORT, '8123')
  const file = path.join(dir, 'settings.env')
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('8123', '99'))
  assert.throws(() => readSettings(dir), error => error.code === 'bad-setting')
})

const record = calls => (file, args, options) => {
  calls.push({ file, args, options })
  return { status: 0, stdout: '', stderr: '' }
}

function localServer(t) {
  const etcDir = folder(t)
  writeSettings(etcDir, { address: 'localhost', connection: 'http', localPort: 8123 })
  ensureSecrets(etcDir)
  const releaseDir = releaseFolder(t)
  const release = verifyRelease({ dir: releaseDir, tag: 'v1.4.0', run: () => ({ status: 0 }) })
  return { etcDir, releaseDir, release }
}

test('a local server publishes only on 127.0.0.1 and uses its own project and host folders', t => {
  const where = localServer(t)
  const calls = []
  runCompose({ ...where, action: 'up', layout: makeLayout({ ...mac, ZENTRA_PROJECT: 'zentratest' }), run: record(calls) })
  const [{ args, options }] = calls
  assert.deepEqual(args.slice(0, 4), ['compose', '--project-name', 'zentratest', '--project-directory'])
  assert.ok(args.includes(path.join(where.releaseDir, 'compose.proxy.yml')))
  assert.ok(!args.includes(path.join(where.releaseDir, 'compose.ports.yml')))
  assert.equal(options.env.ZENTRA_PROXY_PORT, '8123')
  assert.equal(options.env.ZENTRA_UPDATE_DIR, '/Users/ann/.zentra/state/update')
  assert.equal(options.env.ZENTRA_CERT_DIR, '/Users/ann/.zentra/etc/certs')
})

test('a Linux server run keeps the same compose command and environment', t => {
  const where = localServer(t)
  fs.writeFileSync(path.join(where.etcDir, 'settings.env'), '')
  const server = folder(t)
  writeSettings(server, { address: 'a.company.com', connection: 'auto' })
  fs.copyFileSync(path.join(where.etcDir, 'secrets.env'), path.join(server, 'secrets.env'))
  const calls = []
  runCompose({ ...where, etcDir: server, action: 'up', run: record(calls) })
  const [{ args, options }] = calls
  assert.equal(args[2], 'zentra')
  assert.ok(args.includes(path.join(where.releaseDir, 'compose.ports.yml')))
  assert.deepEqual(Object.keys(options.env).sort(), ['DOCKER_HOST', 'HOME', 'PATH'])
})

test('Windows API and jobs retain the installer volume through mounts of only its update subdirectory', t => {
  const where = localServer(t)
  const calls = []
  const layout = makeLayout({
    ZENTRA_HOME: '/var/lib/docker/volumes/zentratest_installer/_data',
    ZENTRA_PLATFORM: 'windows',
    ZENTRA_PROJECT: 'zentratest',
  })
  runCompose({ ...where, action: 'up', layout, run: record(calls) })
  const [{ args }] = calls
  const override = path.join(where.releaseDir, 'compose.windows.local.yml')
  assert.ok(args.includes(override))
  assert.ok(args.indexOf(override) > args.indexOf(path.join(where.releaseDir, 'compose.proxy.yml')))
  const text = fs.readFileSync(override, 'utf8')
  assert.match(text, /api:\n    volumes:\n      - &update\n        type: volume/)
  assert.match(text, /jobs:\n    volumes:\n      - <<: \*update\n        read_only: true/)
  assert.match(text, /target: \/var\/lib\/zentra\/update/)
  assert.match(text, /volume: \{nocopy: true, subpath: state\/update\}/)
  assert.match(text, /external: true\n    name: zentratest_installer/)
})

test('the helper written for Windows is recognised as ours and gets the new version', t => {
  assert.equal(ownsCommand('@echo off\r\nrem Zentra server command\r\nset "version=1.0.0"\r\n'), true)
  assert.equal(ownsCommand('@echo off\r\necho mine\r\n'), false)
  const dir = folder(t)
  const file = path.join(dir, 'zentra.cmd')
  const image = `ghcr.io/example/tools@sha256:${'b'.repeat(64)}`
  fs.writeFileSync(file, '@echo off\r\nrem Zentra server command\r\nset "version=1.0.0"\r\nset "tools=old"\r\n')
  updateHostWrapper(file, '1.1.0', image)
  const text = fs.readFileSync(file, 'utf8')
  assert.ok(text.includes('set "version=1.1.0"\r\n'))
  assert.ok(text.includes(`set "tools=${image}"\r\n`))
})
