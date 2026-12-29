import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { folder, me, release } from './fixtures.mjs'
import {
  buildSettings, ensureSecrets, isPublicIp, parseAddress, prepareFolders, readSecrets, readSettings,
  writeImages, writeSettings,
} from './config.mjs'

const refused = code => error => error.code === code
const mode = file => fs.statSync(file).mode & 0o777

test('an address is accepted and cleaned up', () => {
  assert.deepEqual(parseAddress('https://Zentra.Company.com/'), { host: 'zentra.company.com', isIp: false })
  assert.deepEqual(parseAddress('zentra.company.com'), { host: 'zentra.company.com', isIp: false })
  assert.deepEqual(parseAddress('http://192.168.1.20'), { host: '192.168.1.20', isIp: true })
})

test('an address with a path, a user, spaces, shell or YAML signs is refused', () => {
  for (const input of [
    'zentra', 'my server', '', ' ', 'zentra.company.com/app', 'https://zentra.company.com//', 'a.com?x=1',
    'a.com#x', 'user@a.com', 'https://user:pass@a.com', 'a.com:8443', 'a.com.', '-a.com', 'a-.com', 'a..com',
    ' a.com', 'a.com ', 'a.com\n', 'a.com\nSITE_URL=x', 'a.com;id', '$(id).com', '`id`.com', 'a.com|b', 'a&b.com',
    "a'.com", 'a".com', 'a\\.com', '*.a.com', '{a}.com', '[a].com', 'a.com,b.com', 'ftp://a.com',
    'ünicode.com', 'a.123', '127.0.0.0x1', 'example.localhost', '300.1.1.1', '1.2.3', '01.2.3.4', '0.0.0.0', '224.0.0.1', '255.255.255.255',
    '[::1]', 'fe80::1', `${'a'.repeat(64)}.com`, `${'a.'.repeat(130)}com`,
  ]) {
    assert.throws(() => parseAddress(input), refused('bad-address'), JSON.stringify(input))
  }
  assert.throws(() => parseAddress('zentra'), /That isn't a full address\. Use a domain like zentra\.company\.com/)
  for (const input of ['localhost', 'http://LOCALHOST/', '127.0.0.1']) {
    assert.throws(() => parseAddress(input), /Other computers can't open "localhost"/, input)
  }
})

test('public IP addresses are told apart from private ones', () => {
  for (const ip of ['10.0.0.1', '172.16.0.1', '172.31.255.1', '192.168.1.1', '100.64.0.1', '169.254.1.1']) {
    assert.equal(isPublicIp(ip), false, ip)
  }
  for (const ip of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '203.0.113.7']) assert.equal(isPublicIp(ip), true, ip)
})

test('the settings Compose reads are written from the chosen address', () => {
  const own = buildSettings({ address: 'https://192.168.1.20/', connection: 'own' })
  assert.equal(own.SITE_URL, 'https://192.168.1.20')
  assert.equal(own.ZENTRA_SITE_ADDRESS, 'https://192.168.1.20')
  assert.equal(own.ZENTRA_DEFAULT_SNI, '192.168.1.20')
  assert.equal(own.ZENTRA_GITHUB_WEBHOOKS, 'false')

  const auto = buildSettings({ address: 'zentra.company.com', connection: 'auto' })
  assert.equal(auto.SITE_URL, 'https://zentra.company.com')
  assert.equal(auto.ZENTRA_GITHUB_WEBHOOKS, 'true')
  assert.equal(auto.ZENTRA_DEFAULT_SNI, undefined)
  assert.equal(auto.ZENTRA_TRUSTED_PROXY, undefined)

  const http = buildSettings({ address: '192.168.1.20', connection: 'http' })
  assert.equal(http.SITE_URL, 'http://192.168.1.20')
  assert.equal(http.ZENTRA_SITE_ADDRESS, ':8080')

  const proxy = buildSettings({ address: 'a.company.com', connection: 'proxy', trustedProxy: '172.18.0.1', webhooks: true })
  assert.equal(proxy.SITE_URL, 'https://a.company.com')
  assert.equal(proxy.ZENTRA_SITE_ADDRESS, ':8080')
  assert.equal(proxy.ZENTRA_TRUSTED_PROXY, '172.18.0.1/32')
  assert.equal(proxy.ZENTRA_GITHUB_WEBHOOKS, 'true')
})

test('choices that do not fit together are refused', () => {
  for (const choices of [
    { address: '192.168.1.20', connection: 'auto' },
    { address: '192.168.1.20', connection: 'files' },
    { address: '192.168.1.20', connection: 'proxy' },
    { address: 'a.company.com', connection: 'http' },
    { address: '8.8.8.8', connection: 'http' },
    { address: 'a.company.com', connection: 'off' },
    { address: 'a.company.com', connection: 'auto', trustedProxy: '10.0.0.1' },
    { address: 'a.company.com', connection: 'proxy', trustedProxy: '0.0.0.0/0' },
    { address: 'a.company.com', connection: 'proxy', trustedProxy: '10.0.0.1 172.18.0.1' },
    { address: 'a.company.com', connection: 'auto', bindAddress: 'any' },
    { address: 'a.company.com', connection: 'auto', webhooks: 'yes' },
    { address: 'a.company.com', connection: 'own', webhooks: true },
  ]) {
    assert.throws(() => buildSettings(choices), refused('bad-setting'), JSON.stringify(choices))
  }
})

test('settings are stored root-only and read back; a newer format is refused', t => {
  const etc = folder(t)
  assert.equal(readSettings(etc), null)
  writeSettings(etc, { address: 'a.company.com', connection: 'auto' })
  assert.equal(mode(path.join(etc, 'settings.env')), 0o600)
  assert.equal(readSettings(etc).SITE_URL, 'https://a.company.com')

  // Settings may change, unlike secrets.
  writeSettings(etc, { address: 'b.company.com', connection: 'auto' })
  assert.equal(readSettings(etc).SITE_URL, 'https://b.company.com')

  fs.writeFileSync(path.join(etc, 'settings.env'), 'ZENTRA_FORMAT=2\n')
  assert.throws(() => readSettings(etc), refused('newer-format'))
  assert.throws(() => writeSettings(etc, { address: 'a.company.com', connection: 'auto' }), refused('newer-format'))
})

const NAMES = ['DB_PASSWORD', 'AUTH_DB_PASSWORD', 'STORAGE_DB_PASSWORD', 'REST_DB_PASSWORD', 'JWT_SECRET',
  'JOIN_CODE_ENCRYPTION_KEY', 'EMAIL_ENCRYPTION_KEY', 'ANON_KEY', 'SERVICE_ROLE_KEY']

test('secrets are random, root only, and cover everything Compose requires', t => {
  const [one, two] = [folder(t), folder(t)]
  assert.equal(readSecrets(one), null)
  assert.deepEqual(ensureSecrets(one), NAMES)
  ensureSecrets(two)
  assert.equal(mode(path.join(one, 'secrets.env')), 0o600)
  const secrets = readSecrets(one)
  for (const name of NAMES.slice(0, 7)) {
    assert.match(secrets[name], /^[a-f0-9]{64}$/, name)
    assert.notEqual(secrets[name], readSecrets(two)[name], name)
  }
  assert.equal(new Set(Object.values(secrets)).size, Object.values(secrets).length)

  const compose = ['compose.yml'].map(name => fs.readFileSync(new URL('../' + name, import.meta.url), 'utf8')).join('')
  const given = new Set([...NAMES, ...Object.keys(buildSettings({ address: 'a.company.com', connection: 'auto' }))])
  for (const [, name] of compose.matchAll(/\$\{(\w+):\?required\}/g)) assert.ok(given.has(name), name)
})

test('the two sign-in keys are signed with the signing secret', t => {
  const etc = folder(t)
  ensureSecrets(etc)
  const secrets = readSecrets(etc)
  for (const [name, role] of [['ANON_KEY', 'anon'], ['SERVICE_ROLE_KEY', 'service_role']]) {
    const [head, body, signature] = secrets[name].split('.')
    assert.equal(createHmac('sha256', secrets.JWT_SECRET).update(`${head}.${body}`).digest('base64url'), signature)
    const claims = JSON.parse(Buffer.from(body, 'base64url'))
    assert.equal(claims.role, role)
    assert.ok(claims.exp - claims.iat > 5 * 365 * 86400)
  }
})

test('existing secrets are never changed; only missing ones are added', t => {
  const etc = folder(t)
  const file = path.join(etc, 'secrets.env')
  ensureSecrets(etc)
  const before = fs.readFileSync(file, 'utf8')
  assert.deepEqual(ensureSecrets(etc), [])
  assert.equal(fs.readFileSync(file, 'utf8'), before)

  const without = before.split('\n').filter(line => !line.startsWith('EMAIL_ENCRYPTION_KEY=')).join('\n')
  fs.writeFileSync(file, without)
  assert.deepEqual(ensureSecrets(etc), ['EMAIL_ENCRYPTION_KEY'])
  assert.ok(fs.readFileSync(file, 'utf8').startsWith(without))
})

test('a damaged, emptied or newer secrets file is left alone and not printed', t => {
  const etc = folder(t)
  const file = path.join(etc, 'secrets.env')
  for (const [text, code] of [
    ['', 'bad-secrets'],
    ['ZENTRA_FORMAT=1\nDB_PASSWORD=hunter2 secret\n', 'bad-secrets'],
    ['ZENTRA_FORMAT=1\nDB_PASSWORD=hunter2\nDB_PASSWORD=hunter2\n', 'bad-secrets'],
    ['ZENTRA_FORMAT=1\nDB_PASSWORD=\n', 'bad-secrets'],
    ['ZENTRA_FORMAT=1\nANON_KEY=hunter2.a.b\n', 'bad-secrets'],
    ['ZENTRA_FORMAT=2\nDB_PASSWORD=hunter2\n', 'newer-format'],
  ]) {
    fs.writeFileSync(file, text, { mode: 0o600 })
    assert.throws(() => ensureSecrets(etc), error => error.code === code && !/hunter2/.test(error.message + error.stack), text)
    assert.equal(fs.readFileSync(file, 'utf8'), text)
  }
})

test('a full disk while adding a key leaves the old secrets usable', t => {
  const etc = folder(t)
  const file = path.join(etc, 'secrets.env')
  fs.writeFileSync(file, 'ZENTRA_FORMAT=1\nDB_PASSWORD=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n', { mode: 0o600 })
  t.mock.method(fs, 'fsyncSync', () => { throw Object.assign(new Error('full'), { code: 'ENOSPC' }) })
  assert.throws(() => ensureSecrets(etc), { code: 'ENOSPC' })
  t.mock.restoreAll()
  assert.equal(fs.readFileSync(file, 'utf8'), 'ZENTRA_FORMAT=1\nDB_PASSWORD=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n')
})

test('folders get the owners and rights the containers need', t => {
  const root = folder(t)
  const paths = { etc: path.join(root, 'etc'), update: path.join(root, 'update') }
  prepareFolders(paths, me)
  assert.equal(mode(paths.etc), 0o700)
  assert.equal(mode(path.join(paths.etc, 'certs')), 0o750)
  assert.equal(mode(paths.update), 0o750)
})

test('image names for Compose come from the release', t => {
  const dir = folder(t)
  const content = release()
  writeImages(dir, content)
  assert.equal(fs.readFileSync(path.join(dir, 'images.env'), 'utf8'),
    `ZENTRA_WEB_IMAGE=${content.images.web}\nZENTRA_API_IMAGE=${content.images.api}\nZENTRA_MIGRATE_IMAGE=${content.images.migrate}\n`)
})

test('settings cannot add Docker options or change the selected origin', t => {
  const dir = folder(t)
  writeSettings(dir, { address: 'a.company.com', connection: 'auto' })
  const file = path.join(dir, 'settings.env')
  const original = fs.readFileSync(file, 'utf8')
  for (const bad of [original + 'DOCKER_HOST=tcp://other\n', original.replace('https:', 'http:')]) {
    fs.writeFileSync(file, bad)
    assert.throws(() => readSettings(dir), refused('bad-setting'))
  }
})

test('unsafe permissions and short existing secrets are refused without replacing them', t => {
  const dir = folder(t)
  ensureSecrets(dir)
  const file = path.join(dir, 'secrets.env')
  fs.chmodSync(file, 0o644)
  assert.throws(() => ensureSecrets(dir), refused('bad-secrets'))
  fs.chmodSync(file, 0o600)
  const bad = 'ZENTRA_FORMAT=1\nDB_PASSWORD=abc\n'
  fs.writeFileSync(file, bad)
  assert.throws(() => ensureSecrets(dir), refused('bad-secrets'))
  assert.equal(fs.readFileSync(file, 'utf8'), bad)
})

test('custom port and network settings round-trip with the trusted web IP outside the pool', t => {
  const dir = folder(t)
  const options = { address: 'a.company.com', connection: 'auto', bindAddress: '192.168.1.10',
    appSubnet: '10.40.0.0/23', appRange: '10.40.1.0/24', webIp: '10.40.0.2' }
  writeSettings(dir, options)
  const settings = readSettings(dir)
  assert.equal(settings.ZENTRA_BIND_ADDRESS, options.bindAddress)
  assert.equal(settings.ZENTRA_APP_SUBNET, options.appSubnet)
  assert.equal(settings.ZENTRA_APP_RANGE, options.appRange)
  assert.equal(settings.ZENTRA_WEB_IP, options.webIp)
  const file = path.join(dir, 'settings.env')
  const [header, ...entries] = fs.readFileSync(file, 'utf8').trimEnd().split('\n')
  fs.writeFileSync(file, [header, ...entries.reverse()].join('\n') + '\n')
  assert.deepEqual(readSettings(dir), settings)
  for (const changes of [
    { bindAddress: '0.0.0.0' }, { bindAddress: '127.0.0.1:80' }, { bindAddress: '1.2.3.4\nX=y' },
    { connection: 'proxy', trustedProxy: '127.0.0.1' }, { appRange: undefined }, { webIp: undefined },
    { webIp: '10.40.1.1' }, { webIp: '10.41.0.2' }, { webIp: '10.40.0.0' }, { webIp: '10.40.0.1' },
    { appRange: '10.41.0.0/24' }, { appRange: '10.40.1.1/24' }, { appRange: '10.40.1.0/33' },
    { appSubnet: '10.40.0.0/0' }, { appSubnet: '10.40.0.0/23;id' },
  ]) assert.throws(() => buildSettings({ ...options, ...changes }), refused('bad-setting'))
})

test('defaultSni preserves an old IP fallback for auto/files and refuses invalid combinations', t => {
  const dir = folder(t)
  writeSettings(dir, { address: 'zentra.company.com', connection: 'auto', defaultSni: '192.168.1.20' })
  assert.equal(readSettings(dir).ZENTRA_DEFAULT_SNI, '192.168.1.20')
  writeSettings(dir, { address: 'zentra.company.com', connection: 'auto' })
  assert.equal(readSettings(dir).ZENTRA_DEFAULT_SNI, undefined)
  for (const bad of [
    { address: 'zentra.company.com', connection: 'proxy', defaultSni: '192.168.1.20' },
    { address: '192.168.1.20', connection: 'http', defaultSni: '192.168.1.20' },
    { address: 'zentra.company.com', connection: 'auto', defaultSni: 'not-an-ip.company.com' },
  ]) {
    assert.throws(() => buildSettings(bad), refused('bad-setting'), JSON.stringify(bad))
  }
})

test('ownTls dual is allowed only with own connection', t => {
  const dir = folder(t)
  writeSettings(dir, { address: '192.168.1.30', connection: 'own', ownTls: 'dual' })
  assert.equal(readSettings(dir).ZENTRA_OWN_TLS, 'dual')
  writeSettings(dir, { address: '192.168.1.30', connection: 'own' })
  assert.equal(readSettings(dir).ZENTRA_OWN_TLS, undefined)
  assert.throws(() => buildSettings({ address: 'zentra.company.com', connection: 'auto', ownTls: 'dual' }), refused('bad-setting'))
  assert.throws(() => buildSettings({ address: '192.168.1.30', connection: 'own', ownTls: 'invalid' }), refused('bad-setting'))
})
