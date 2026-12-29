import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import path from 'node:path'
import { test } from 'node:test'
import { folder, me } from './fixtures.mjs'
import { prepareFolders, readSettings, writeSettings } from './config.mjs'
import {
  changeAddress,
  finishAddress,
  forgetOldAddress,
  probeAddress,
  readAddressState,
  resolveConnectHost,
  undoAddress,
} from './address.mjs'

function setupEtc(t, initial = { address: '192.168.1.20', connection: 'own' }) {
  const root = folder(t)
  const etcDir = path.join(root, 'etc')
  const updateDir = path.join(root, 'update')
  prepareFolders({ etc: etcDir, update: updateDir }, me)
  writeSettings(etcDir, initial)
  return { etcDir, certDir: path.join(etcDir, 'certs') }
}

function makeCert(dir, cn, prefix = '') {
  const certPath = path.join(dir, `${prefix}cert.pem`)
  const keyPath = path.join(dir, `${prefix}key.pem`)
  const san = /^\d+\.\d+\.\d+\.\d+$/.test(cn) ? `IP:${cn}` : `DNS:${cn}`
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30',
    '-subj', `/CN=${cn}`, '-addext', `subjectAltName=${san}`,
    '-out', certPath, '-keyout', keyPath,
  ], { stdio: 'ignore' })
  return { certPath, keyPath }
}

function recorder({ answers = [], failAction = null, probeFn } = {}) {
  const calls = []
  const probes = []
  let output = ''
  const print = value => { output += value + '\n' }
  const ask = async prompt => {
    output += prompt
    assert.ok(answers.length, 'Unexpected prompt: ' + prompt)
    return answers.shift()
  }
  const compose = action => {
    calls.push(action)
    if (failAction && (failAction === action || (typeof failAction === 'function' && failAction(action, calls)))) {
      throw Object.assign(new Error(`failed ${action}`), { code: 'compose-failed' })
    }
    return ''
  }
  const probe = async info => {
    probes.push(info)
    if (probeFn) return probeFn(info, probes)
    return { ok: true, fingerprint256: 'AA:BB' }
  }
  return { calls, probes, getOutput: () => output, print, ask, compose, probe }
}

test('address.change: IP own -> domain auto tests staging cert first, cuts over, redirects old, runs step 8', async t => {
  const { etcDir, certDir } = setupEtc(t, { address: '192.168.1.20', connection: 'own' })
  const rec = recorder({ answers: ['zentra.company.com', '1', 'y'] })
  const result = await changeAddress({
    etcDir, args: [], ip: '192.168.1.20', addresses: ['192.168.1.20'],
    lookup: async () => ['192.168.1.20'],
    owner: me,
    ...rec,
  })
  assert.equal(result.ok, true)
  const out = rec.getOutput()
  for (const text of [
    'https://192.168.1.20',
    'Change the address to https://zentra.company.com ?',
    'Everyone signs in again.',
    'The old address sends people to the new one.',
    'Invite, reset and confirmation links you already sent stop working.',
    'Join codes still work.',
    'The GitHub App needs new addresses.',
    'Tools that use an API key need the new address.',
    'Nothing changes until the new address works.',
    'https://zentra.company.com/api/v1/integrations/github/callback',
    'https://zentra.company.com/api/v1/integrations/github/webhook',
  ]) assert.ok(out.includes(text), text)

  // Trial (staging) cert probed before production cert, before API restart, before endLinks.
  assert.equal(rec.probes.length, 3)
  assert.equal(rec.probes[0].staging, true)
  assert.equal(rec.probes[1].staging, false)
  assert.equal(rec.probes[2].staging, false)
  assert.deepEqual(rec.calls.slice(-4), ['restartApi', 'restartJobs', 'restartWeb', 'endLinks'])

  const settings = readSettings(etcDir)
  assert.equal(settings.SITE_URL, 'https://zentra.company.com')
  assert.equal(settings.ZENTRA_CONNECTION, 'auto')

  // Candidate config removed; old address redirect kept.
  assert.equal(fs.existsSync(path.join(certDir, 'candidate.caddy')), false)
  const oldCaddy = fs.readFileSync(path.join(certDir, 'old.caddy'), 'utf8')
  assert.match(oldCaddy, /^https:\/\/192\.168\.1\.20 \{/)
  assert.match(oldCaddy, /Zentra moved to https:\/\/zentra\.company\.com/)
  assert.match(oldCaddy, /redir https:\/\/zentra\.company\.com\{uri\} 301/)

  const state = readAddressState(etcDir)
  assert.equal(state.pendingEndLinks, false)
  assert.equal(state.old.siteUrl, 'https://192.168.1.20')
  assert.equal(state.previous.settings.SITE_URL, 'https://192.168.1.20')
})

test('address.change: warns people to change passwords when leaving http', async t => {
  const { etcDir } = setupEtc(t, { address: '192.168.1.20', connection: 'http' })
  const rec = recorder()
  await changeAddress({
    etcDir, args: ['--yes', '--address', 'zentra.company.com', '--https', 'auto'],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], lookup: async () => ['192.168.1.20'], owner: me,
    ...rec,
  })
  assert.match(rec.getOutput(), /change their password/i)
})

test('address.change: company cert is staged first and old cert is preserved for forwarding', async t => {
  const { etcDir, certDir } = setupEtc(t, { address: 'old.company.com', connection: 'files' })
  const oldCerts = makeCert(certDir, 'old.company.com')
  const oldCertPem = fs.readFileSync(oldCerts.certPath, 'utf8')
  const newCertDir = folder(t)
  const newCerts = makeCert(newCertDir, 'new.company.com')
  const rec = recorder()
  await changeAddress({
    etcDir,
    args: ['--yes', '--address', 'new.company.com', '--https', 'files', '--cert', newCerts.certPath, '--key', newCerts.keyPath, '--webhooks'],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], owner: me,
    ...rec,
  })
  assert.equal(readSettings(etcDir).SITE_URL, 'https://new.company.com')
  assert.equal(fs.readFileSync(path.join(certDir, 'cert.pem'), 'utf8'), fs.readFileSync(newCerts.certPath, 'utf8'))
  assert.equal(fs.readFileSync(path.join(certDir, 'old-cert.pem'), 'utf8'), oldCertPem)
  assert.equal(fs.readFileSync(path.join(certDir, 'previous-cert.pem'), 'utf8'), oldCertPem)
  assert.equal(fs.existsSync(path.join(certDir, 'candidate-cert.pem')), false)
  assert.equal(fs.existsSync(path.join(certDir, 'candidate.caddy')), false)
})

test('address.fails: staging cert failure keeps old address untouched and skips step 8', async t => {
  const { etcDir, certDir } = setupEtc(t, { address: '192.168.1.20', connection: 'own' })
  const rec = recorder({
    probeFn: async () => ({ ok: false, reason: "port 80 can't be reached from the internet" }),
  })
  const result = await changeAddress({
    etcDir, args: ['--yes', '--address', 'zentra.company.com', '--https', 'auto'],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], lookup: async () => ['192.168.1.20'], owner: me,
    ...rec,
  })
  assert.equal(result.ok, false)
  assert.match(rec.getOutput(), /The new address doesn't work yet: port 80 can't be reached from the internet\./)
  assert.match(rec.getOutput(), /Zentra still runs at https:\/\/192\.168\.1\.20\. Nothing was changed\./)
  assert.equal(readSettings(etcDir).SITE_URL, 'https://192.168.1.20')
  assert.equal(fs.existsSync(path.join(certDir, 'candidate.caddy')), false)
  assert.equal(fs.existsSync(path.join(certDir, 'old.caddy')), false)
  assert.equal(rec.calls.includes('restartApi'), false)
  assert.equal(rec.calls.includes('endLinks'), false)
})

test('address.fails: API restart failure rolls back settings, certs and old.caddy', async t => {
  const { etcDir, certDir } = setupEtc(t, { address: 'old.company.com', connection: 'files' })
  const oldCerts = makeCert(certDir, 'old.company.com')
  const oldCertPem = fs.readFileSync(oldCerts.certPath, 'utf8')
  const newCertDir = folder(t)
  const newCerts = makeCert(newCertDir, 'new.company.com')
  const rec = recorder({
    failAction: (action, calls) => action === 'restartApi' && calls.filter(c => c === 'restartApi').length === 1,
  })
  const result = await changeAddress({
    etcDir,
    args: ['--yes', '--address', 'new.company.com', '--https', 'files', '--cert', newCerts.certPath, '--key', newCerts.keyPath],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], owner: me,
    ...rec,
  })
  assert.equal(result.ok, false)
  assert.match(rec.getOutput(), /Nothing was changed\./)
  assert.equal(readSettings(etcDir).SITE_URL, 'https://old.company.com')
  assert.equal(fs.readFileSync(path.join(certDir, 'cert.pem'), 'utf8'), oldCertPem)
  assert.equal(fs.existsSync(path.join(certDir, 'old.caddy')), false)
  assert.equal(rec.calls.includes('endLinks'), false)
})

test('address.fails: step 8 failure keeps new address running and --finish completes it', async t => {
  const { etcDir } = setupEtc(t, { address: '192.168.1.20', connection: 'own' })
  const rec = recorder({ failAction: 'endLinks' })
  const result = await changeAddress({
    etcDir, args: ['--yes', '--address', 'zentra.company.com', '--https', 'auto'],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], lookup: async () => ['192.168.1.20'], owner: me,
    ...rec,
  })
  assert.equal(result.ok, true)
  assert.equal(result.pendingEndLinks, true)
  assert.equal(readSettings(etcDir).SITE_URL, 'https://zentra.company.com')
  assert.equal(readAddressState(etcDir).pendingEndLinks, true)
  assert.match(rec.getOutput(), /--finish/)

  const retry = recorder()
  await finishAddress({ etcDir, ...retry })
  assert.deepEqual(retry.calls, ['endLinks'])
  assert.equal(readAddressState(etcDir).pendingEndLinks, false)
})

test('address.undo: restores previous address and certs, removes old.caddy, notes ended links stay ended', async t => {
  const { etcDir, certDir } = setupEtc(t, { address: 'old.company.com', connection: 'files' })
  const oldCerts = makeCert(certDir, 'old.company.com')
  const oldCertPem = fs.readFileSync(oldCerts.certPath, 'utf8')
  const newCertDir = folder(t)
  const newCerts = makeCert(newCertDir, 'new.company.com')
  await changeAddress({
    etcDir,
    args: ['--yes', '--address', 'new.company.com', '--https', 'files', '--cert', newCerts.certPath, '--key', newCerts.keyPath],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], owner: me,
    ...recorder(),
  })
  assert.equal(readSettings(etcDir).SITE_URL, 'https://new.company.com')

  const rec = recorder()
  await undoAddress({ etcDir, ip: '192.168.1.20', owner: me, ...rec })
  assert.equal(readSettings(etcDir).SITE_URL, 'https://old.company.com')
  assert.equal(fs.readFileSync(path.join(certDir, 'cert.pem'), 'utf8'), oldCertPem)
  assert.equal(fs.existsSync(path.join(certDir, 'old.caddy')), false)
  assert.equal(fs.existsSync(path.join(certDir, 'old-cert.pem')), false)
  assert.equal(readAddressState(etcDir).previous, null)
  assert.match(rec.getOutput(), /Ended links and sessions stay ended\./)
  assert.deepEqual(rec.calls, ['restartApi', 'restartJobs', 'restartWeb'])

  await assert.rejects(() => undoAddress({ etcDir, ip: '192.168.1.20', owner: me, ...recorder() }), /no previous address/i)
})

test('address --forget-old: stops serving the old address and keeps the new one', async t => {
  const { etcDir, certDir } = setupEtc(t, { address: 'old.company.com', connection: 'files' })
  makeCert(certDir, 'old.company.com')
  const newCertDir = folder(t)
  const newCerts = makeCert(newCertDir, 'new.company.com')
  await changeAddress({
    etcDir,
    args: ['--yes', '--address', 'new.company.com', '--https', 'files', '--cert', newCerts.certPath, '--key', newCerts.keyPath],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], owner: me,
    ...recorder(),
  })
  assert.equal(fs.existsSync(path.join(certDir, 'old.caddy')), true)
  assert.equal(fs.existsSync(path.join(certDir, 'old-cert.pem')), true)

  const rec = recorder()
  await forgetOldAddress({ etcDir, ...rec })
  assert.equal(fs.existsSync(path.join(certDir, 'old.caddy')), false)
  assert.equal(fs.existsSync(path.join(certDir, 'old-cert.pem')), false)
  assert.equal(readSettings(etcDir).SITE_URL, 'https://new.company.com')
  assert.equal(readAddressState(etcDir).old, null)
  assert.deepEqual(rec.calls, ['restartWeb'])
  assert.match(rec.getOutput(), /https:\/\/old\.company\.com/)
})

test('address.change: declining confirmation changes nothing', async t => {
  const { etcDir } = setupEtc(t, { address: '192.168.1.20', connection: 'own' })
  const rec = recorder({ answers: ['zentra.company.com', '1', 'n'] })
  const result = await changeAddress({
    etcDir, args: [], ip: '192.168.1.20', addresses: ['192.168.1.20'],
    lookup: async () => ['192.168.1.20'], owner: me,
    ...rec,
  })
  assert.equal(result.ok, false)
  assert.equal(readSettings(etcDir).SITE_URL, 'https://192.168.1.20')
  assert.deepEqual(rec.calls, [])
  assert.match(rec.getOutput(), /Nothing was changed\./)
})

test('address.change: switching from files with webhooks to own clears webhooks cleanly', async t => {
  const { etcDir, certDir } = setupEtc(t, { address: 'zentra.company.com', connection: 'files', webhooks: true })
  makeCert(certDir, 'zentra.company.com')
  const rec = recorder()
  const result = await changeAddress({
    etcDir, args: ['--yes', '--address', 'zentra.company.com', '--https', 'own'],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], lookup: async () => ['192.168.1.20'], owner: me,
    ...rec,
  })
  assert.equal(result.ok, true)
  const settings = readSettings(etcDir)
  assert.equal(settings.ZENTRA_CONNECTION, 'own')
  assert.equal(settings.ZENTRA_GITHUB_WEBHOOKS, 'false')
})

test('probeAddress captures peer certificate on response arrival and never crashes on detached socket', async t => {
  const dir = folder(t)
  const { certPath, keyPath } = makeCert(dir, '127.0.0.1')
  const server = https.createServer({
    cert: fs.readFileSync(certPath),
    key: fs.readFileSync(keyPath),
  }, (req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'keep-alive' })
    res.write('{"status":')
    setTimeout(() => res.end('"ok"}'), 10)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const { port } = server.address()

  const result = await probeAddress({
    host: '127.0.0.1',
    ip: '127.0.0.1',
    connection: 'files',
    certPem: fs.readFileSync(certPath, 'utf8'),
    port,
    attempts: 1,
  })
  assert.equal(result.ok, true)
  assert.match(result.fingerprint256, /^[0-9A-F]{2}(?::[0-9A-F]{2}){31}$/)
})

test('probeAddress always uses 127.0.0.1 for proxy mode', async t => {
  assert.equal(resolveConnectHost({ connection: 'proxy', bindAddress: '192.168.1.20', ip: '192.168.1.20' }), '127.0.0.1')
  assert.equal(resolveConnectHost({ connection: 'auto', bindAddress: '192.168.1.20', ip: '10.0.0.5' }), '192.168.1.20')
  assert.equal(resolveConnectHost({ connection: 'auto', ip: '10.0.0.5' }), '10.0.0.5')

  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end('{"status":"ok"}')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const { port } = server.address()

  const result = await probeAddress({
    host: 'zentra.company.com',
    ip: '203.0.113.7',
    connection: 'proxy',
    port,
    attempts: 1,
  })
  assert.equal(result.ok, true)
})

test('failed move from B to C preserves A undo and forwarding cert pairs', async t => {
  const { etcDir, certDir } = setupEtc(t, { address: 'a.company.com', connection: 'files' })
  const dirB = folder(t)
  const dirC = folder(t)
  const certA = makeCert(certDir, 'a.company.com')
  const pemA = fs.readFileSync(certA.certPath, 'utf8')
  const certB = makeCert(dirB, 'b.company.com')
  const pemB = fs.readFileSync(certB.certPath, 'utf8')
  const certC = makeCert(dirC, 'c.company.com')

  // Move A -> B succeeds.
  const first = await changeAddress({
    etcDir,
    args: ['--yes', '--address', 'b.company.com', '--https', 'files', '--cert', certB.certPath, '--key', certB.keyPath],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], owner: me,
    ...recorder(),
  })
  assert.equal(first.ok, true)

  // Failed staging check for C leaves previous-* and old-* at A and live cert at B.
  const stagingFail = await changeAddress({
    etcDir,
    args: ['--yes', '--address', 'c.company.com', '--https', 'files', '--cert', certC.certPath, '--key', certC.keyPath],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], owner: me,
    ...recorder({ probeFn: async () => ({ ok: false, reason: 'certificate check failed' }) }),
  })
  assert.equal(stagingFail.ok, false)
  assert.equal(fs.readFileSync(path.join(certDir, 'cert.pem'), 'utf8'), pemB)
  assert.equal(fs.readFileSync(path.join(certDir, 'previous-cert.pem'), 'utf8'), pemA)
  assert.equal(fs.readFileSync(path.join(certDir, 'old-cert.pem'), 'utf8'), pemA)
  assert.match(fs.readFileSync(path.join(certDir, 'old.caddy'), 'utf8'), /^https:\/\/a\.company\.com \{/)

  // Failed cutover (restartApi) for C restores live cert B, old-* A, old.caddy A->B, and keeps previous-* A.
  const cutoverFail = await changeAddress({
    etcDir,
    args: ['--yes', '--address', 'c.company.com', '--https', 'files', '--cert', certC.certPath, '--key', certC.keyPath],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], owner: me,
    ...recorder({ failAction: (action, calls) => action === 'restartApi' && calls.filter(c => c === 'restartApi').length === 1 }),
  })
  assert.equal(cutoverFail.ok, false)
  assert.equal(fs.readFileSync(path.join(certDir, 'cert.pem'), 'utf8'), pemB)
  assert.equal(fs.readFileSync(path.join(certDir, 'previous-cert.pem'), 'utf8'), pemA)
  assert.equal(fs.readFileSync(path.join(certDir, 'old-cert.pem'), 'utf8'), pemA)
  assert.match(fs.readFileSync(path.join(certDir, 'old.caddy'), 'utf8'), /^https:\/\/a\.company\.com \{/)
  assert.equal(fs.existsSync(path.join(certDir, 'next-previous-cert.pem')), false)
  assert.equal(fs.existsSync(path.join(certDir, 'saved-old-cert.pem')), false)

  // Undo still restores A with A's certificate.
  await undoAddress({ etcDir, ip: '192.168.1.20', owner: me, ...recorder() })
  assert.equal(readSettings(etcDir).SITE_URL, 'https://a.company.com')
  assert.equal(fs.readFileSync(path.join(certDir, 'cert.pem'), 'utf8'), pemA)
})

test('moving from own-certificate IP to domain keeps old IP as default_sni until forget-old', async t => {
  const { etcDir } = setupEtc(t, { address: '192.168.1.20', connection: 'own' })
  await changeAddress({
    etcDir,
    args: ['--yes', '--address', 'zentra.company.com', '--https', 'auto'],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], lookup: async () => ['192.168.1.20'], owner: me,
    ...recorder(),
  })
  assert.equal(readSettings(etcDir).ZENTRA_DEFAULT_SNI, '192.168.1.20')

  // Unchanged re-run still preserves ZENTRA_DEFAULT_SNI and exits early.
  const noop = recorder()
  const unchanged = await changeAddress({
    etcDir,
    args: ['--yes', '--address', 'zentra.company.com', '--https', 'auto'],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], lookup: async () => ['192.168.1.20'], owner: me,
    ...noop,
  })
  assert.equal(unchanged.unchanged, true)
  assert.deepEqual(noop.calls, [])

  // Forgetting the old address resets ZENTRA_DEFAULT_SNI and restarts web.
  const forget = recorder()
  await forgetOldAddress({ etcDir, ...forget })
  assert.equal(readSettings(etcDir).ZENTRA_DEFAULT_SNI, undefined)
  assert.deepEqual(forget.calls, ['restartWeb'])
})

test('address.change skips destructive cleanup when settings and certs are unchanged', async t => {
  const { etcDir, certDir } = setupEtc(t, { address: 'zentra.company.com', connection: 'auto' })
  const noop = recorder()
  const res = await changeAddress({
    etcDir,
    args: ['--yes'],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], lookup: async () => ['192.168.1.20'], owner: me,
    ...noop,
  })
  assert.deepEqual(res, { ok: true, unchanged: true })
  assert.deepEqual(noop.calls, [])
  assert.equal(readAddressState(etcDir), null)
  assert.match(noop.getOutput(), /Nothing was changed\./)

  // Same files cert and key -> unchanged; different cert -> proceeds.
  writeSettings(etcDir, { address: 'zentra.company.com', connection: 'files' })
  const firstCert = makeCert(certDir, 'zentra.company.com')
  const sameFiles = recorder()
  const sameRes = await changeAddress({
    etcDir,
    args: ['--yes', '--address', 'zentra.company.com', '--https', 'files', '--cert', firstCert.certPath, '--key', firstCert.keyPath],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], owner: me,
    ...sameFiles,
  })
  assert.deepEqual(sameRes, { ok: true, unchanged: true })
  assert.deepEqual(sameFiles.calls, [])

  const replacementDir = folder(t)
  const replacementCert = makeCert(replacementDir, 'zentra.company.com')
  const replaceRec = recorder()
  const replaceRes = await changeAddress({
    etcDir,
    args: ['--yes', '--address', 'zentra.company.com', '--https', 'files', '--cert', replacementCert.certPath, '--key', replacementCert.keyPath],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], owner: me,
    ...replaceRec,
  })
  assert.equal(replaceRes.ok, true)
  assert.equal(replaceRes.unchanged, undefined)
  assert.ok(replaceRec.calls.includes('endLinks'))
})

test('proxy install with custom trusted IP and webhooks stays unchanged on zentra address --yes', async t => {
  const { etcDir } = setupEtc(t, {
    address: 'zentra.company.com',
    connection: 'proxy',
    trustedProxy: '172.18.0.1',
    webhooks: true,
  })
  const noop = recorder()
  const res = await changeAddress({
    etcDir,
    args: ['--yes'],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], owner: me,
    ...noop,
  })
  assert.deepEqual(res, { ok: true, unchanged: true })
  assert.deepEqual(noop.calls, [])
  assert.equal(readSettings(etcDir).ZENTRA_TRUSTED_PROXY, '172.18.0.1/32')
  assert.equal(readSettings(etcDir).ZENTRA_GITHUB_WEBHOOKS, 'true')
})

test('moving from one own-certificate IP to another uses a dual-IP cert and updates default_sni to new IP', async t => {
  const { etcDir, certDir } = setupEtc(t, { address: '192.168.1.20', connection: 'own' })
  const rec = recorder()
  const res = await changeAddress({
    etcDir,
    args: ['--yes', '--address', '192.168.1.30', '--https', 'own'],
    ip: '192.168.1.20', addresses: ['192.168.1.20', '192.168.1.30'], owner: me,
    ...rec,
  })
  assert.equal(res.ok, true)
  const settings = readSettings(etcDir)
  assert.equal(settings.SITE_URL, 'https://192.168.1.30')
  assert.equal(settings.ZENTRA_DEFAULT_SNI, '192.168.1.30')
  assert.equal(settings.ZENTRA_OWN_TLS, 'dual')
  assert.equal(fs.existsSync(path.join(certDir, 'own-cert.pem')), true)
  const oldCaddy = fs.readFileSync(path.join(certDir, 'old.caddy'), 'utf8')
  assert.match(oldCaddy, /tls \/etc\/zentra\/certs\/own-cert\.pem \/etc\/zentra\/certs\/own-key\.pem/)

  await forgetOldAddress({ etcDir, ...recorder() })
  const after = readSettings(etcDir)
  assert.equal(after.ZENTRA_OWN_TLS, undefined)
  assert.equal(after.ZENTRA_DEFAULT_SNI, '192.168.1.30')
  assert.equal(fs.existsSync(path.join(certDir, 'own-cert.pem')), false)
})

test('retaining old.caddy rebuilds redirect and 410 body when scheme changes on same host', async t => {
  const { etcDir, certDir } = setupEtc(t, { address: 'a.company.com', connection: 'auto' })
  await changeAddress({
    etcDir,
    args: ['--yes', '--address', '10.0.0.2', '--https', 'off', '--accept-no-encryption'],
    ip: '10.0.0.2', addresses: ['10.0.0.2'], owner: me,
    ...recorder(),
  })
  assert.match(fs.readFileSync(path.join(certDir, 'old.caddy'), 'utf8'), /redir http:\/\/10\.0\.0\.2\{uri\} 301/)

  // Now switch 10.0.0.2 from http to own HTTPS.
  await changeAddress({
    etcDir,
    args: ['--yes', '--https', 'own'],
    ip: '10.0.0.2', addresses: ['10.0.0.2'], owner: me,
    ...recorder(),
  })
  const updated = fs.readFileSync(path.join(certDir, 'old.caddy'), 'utf8')
  assert.match(updated, /Zentra moved to https:\/\/10\.0\.0\.2/)
  assert.match(updated, /redir https:\/\/10\.0\.0\.2\{uri\} 301/)
})

test('forget-old in proxy and http modes writes forgotten.caddy to reject old host', async t => {
  const { etcDir, certDir } = setupEtc(t, { address: 'a.company.com', connection: 'proxy', trustedProxy: '127.0.0.1' })
  await changeAddress({
    etcDir,
    args: ['--yes', '--address', 'b.company.com', '--https', 'proxy', '--proxy-ip', '127.0.0.1'],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], owner: me,
    ...recorder(),
  })
  await forgetOldAddress({ etcDir, owner: me, ...recorder() })
  assert.equal(fs.existsSync(path.join(certDir, 'old.caddy')), false)
  const forgotten = fs.readFileSync(path.join(certDir, 'forgotten.caddy'), 'utf8')
  assert.match(forgotten, /^http:\/\/a\.company\.com:8080 \{\n\trespond 404\n\}/)

  // Moving back to a.company.com unblocks it.
  await changeAddress({
    etcDir,
    args: ['--yes', '--address', 'a.company.com', '--https', 'proxy', '--proxy-ip', '127.0.0.1'],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], owner: me,
    ...recorder(),
  })
  assert.equal(fs.existsSync(path.join(certDir, 'forgotten.caddy')), false)
})

test('incomplete rollback attempts remaining restarts and does not claim nothing was changed', async t => {
  const { etcDir } = setupEtc(t, { address: '192.168.1.20', connection: 'own' })
  let probeCount = 0
  const rec = recorder({
    probeFn: async () => (++probeCount <= 2 ? { ok: true } : { ok: false, reason: 'final check failed' }),
    failAction: (action, calls) => action === 'restartApi' && calls.filter(c => c === 'restartApi').length === 2,
  })
  const res = await changeAddress({
    etcDir,
    args: ['--yes', '--address', 'zentra.company.com', '--https', 'auto'],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], lookup: async () => ['192.168.1.20'], owner: me,
    ...rec,
  })
  assert.equal(res.ok, false)
  assert.equal(res.rollbackFailed, true)
  // Both remaining services still attempted after rollback restartApi failed.
  assert.equal(rec.calls.filter(c => c === 'restartJobs').length, 2)
  assert.equal(rec.calls.filter(c => c === 'restartWeb').length >= 3, true)
  assert.doesNotMatch(rec.getOutput(), /Nothing was changed\./)
  assert.match(rec.getOutput(), /could not finish restoring/i)
})

test('candidate staging reports incomplete recovery when restoring web also fails', async t => {
  const { etcDir } = setupEtc(t, { address: '192.168.1.20', connection: 'own' })
  const rec = recorder({
    failAction: action => action === 'restartWeb',
  })
  const res = await changeAddress({
    etcDir,
    args: ['--yes', '--address', 'zentra.company.com', '--https', 'auto'],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], lookup: async () => ['192.168.1.20'], owner: me,
    ...rec,
  })
  assert.equal(res.ok, false)
  assert.equal(res.rollbackFailed, true)
  assert.doesNotMatch(rec.getOutput(), /Nothing was changed\./)
  assert.match(rec.getOutput(), /could not finish restoring/i)
})

test('dual own-IP cert stays consistent across undo and switching B to http', async t => {
  const { etcDir, certDir } = setupEtc(t, { address: '192.168.1.20', connection: 'own' })
  // A (own IP) -> B (own IP): generates dual cert.
  await changeAddress({
    etcDir,
    args: ['--yes', '--address', '192.168.1.30', '--https', 'own'],
    ip: '192.168.1.20', addresses: ['192.168.1.20', '192.168.1.30'], owner: me,
    ...recorder(),
  })
  const dualCertPem = fs.readFileSync(path.join(certDir, 'own-cert.pem'), 'utf8')

  // B -> C (domain): then --undo must restore B WITH own-cert.pem intact.
  await changeAddress({
    etcDir,
    args: ['--yes', '--address', 'zentra.company.com', '--https', 'auto'],
    ip: '192.168.1.30', addresses: ['192.168.1.30'], lookup: async () => ['192.168.1.30'], owner: me,
    ...recorder(),
  })
  await undoAddress({ etcDir, ip: '192.168.1.30', owner: me, ...recorder() })
  assert.equal(readSettings(etcDir).SITE_URL, 'https://192.168.1.30')
  assert.equal(readSettings(etcDir).ZENTRA_OWN_TLS, 'dual')
  assert.equal(fs.readFileSync(path.join(certDir, 'own-cert.pem'), 'utf8'), dualCertPem)

  // Now switch B to http: old.caddy must switch back to tls internal when own-cert.pem is deleted.
  await changeAddress({
    etcDir,
    args: ['--yes', '--address', '192.168.1.20', '--https', 'own'],
    ip: '192.168.1.30', addresses: ['192.168.1.20', '192.168.1.30'], owner: me,
    ...recorder(),
  })
  await changeAddress({
    etcDir,
    args: ['--yes', '--address', '192.168.1.30', '--https', 'own'],
    ip: '192.168.1.20', addresses: ['192.168.1.20', '192.168.1.30'], owner: me,
    ...recorder(),
  })
  await changeAddress({
    etcDir,
    args: ['--yes', '--https', 'off', '--accept-no-encryption'],
    ip: '192.168.1.30', addresses: ['192.168.1.30'], owner: me,
    ...recorder(),
  })
  assert.equal(fs.existsSync(path.join(certDir, 'own-cert.pem')), false)
  const oldCaddy = fs.readFileSync(path.join(certDir, 'old.caddy'), 'utf8')
  assert.doesNotMatch(oldCaddy, /own-cert\.pem/)
  assert.match(oldCaddy, /tls internal/)
})

test('moving from own-certificate domain to own-certificate IP stages candidate default_sni and restores on failure', async t => {
  const { etcDir } = setupEtc(t, { address: 'zentra.company.com', connection: 'own' })
  let candidateDefaultSni = null
  const failRec = recorder({
    compose: undefined,
    probeFn: async () => {
      candidateDefaultSni = readSettings(etcDir).ZENTRA_DEFAULT_SNI
      return { ok: false, reason: 'probe failed' }
    },
  })
  // Wrap compose to inspect settings.env when restartWeb runs for candidate.
  const origCompose = failRec.compose
  const inspectCompose = action => {
    if (action === 'restartWeb' && candidateDefaultSni === null) {
      candidateDefaultSni = readSettings(etcDir).ZENTRA_DEFAULT_SNI
    }
    return origCompose(action)
  }
  const res = await changeAddress({
    etcDir,
    args: ['--yes', '--address', '192.168.1.20', '--https', 'own'],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], owner: me,
    ...failRec,
    compose: inspectCompose,
  })
  assert.equal(res.ok, false)
  assert.equal(candidateDefaultSni, '192.168.1.20')
  assert.equal(readSettings(etcDir).ZENTRA_DEFAULT_SNI, 'zentra.company.com')
})

test('moving back to a forgotten or active old proxy host clears conflict during candidate staging and restores on failure', async t => {
  const { etcDir, certDir } = setupEtc(t, { address: 'a.company.com', connection: 'proxy', trustedProxy: '127.0.0.1' })
  await changeAddress({
    etcDir,
    args: ['--yes', '--address', 'b.company.com', '--https', 'proxy', '--proxy-ip', '127.0.0.1'],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], owner: me,
    ...recorder(),
  })
  await forgetOldAddress({ etcDir, owner: me, ...recorder() })
  assert.match(fs.readFileSync(path.join(certDir, 'forgotten.caddy'), 'utf8'), /a\.company\.com/)

  let forgottenDuringProbe = null
  const failRec = recorder({
    probeFn: async () => {
      forgottenDuringProbe = fs.existsSync(path.join(certDir, 'forgotten.caddy'))
        ? fs.readFileSync(path.join(certDir, 'forgotten.caddy'), 'utf8')
        : ''
      return { ok: false, reason: 'probe failed' }
    },
  })
  const res = await changeAddress({
    etcDir,
    args: ['--yes', '--address', 'a.company.com', '--https', 'proxy', '--proxy-ip', '127.0.0.1'],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], owner: me,
    ...failRec,
  })
  assert.equal(res.ok, false)
  assert.equal(forgottenDuringProbe, '')
  assert.match(fs.readFileSync(path.join(certDir, 'forgotten.caddy'), 'utf8'), /a\.company\.com/)
})

test('moving from plain HTTP on IP A to own HTTPS on IP B passes temporary candidateSni to restartWeb', async t => {
  const { etcDir } = setupEtc(t, { address: '192.168.1.20', connection: 'http' })
  const restartOpts = []
  const orig = recorder({
    probeFn: async () => ({ ok: false, reason: 'probe failed' }),
  })
  const compose = (action, service, opts) => {
    if (action === 'restartWeb') restartOpts.push(opts)
    return orig.compose(action)
  }
  const res = await changeAddress({
    etcDir,
    args: ['--yes', '--address', '192.168.1.30', '--https', 'own'],
    ip: '192.168.1.20', addresses: ['192.168.1.20', '192.168.1.30'], owner: me,
    ...orig,
    compose,
  })
  assert.equal(res.ok, false)
  assert.deepEqual(restartOpts[0], { candidateSni: '192.168.1.30' })
  assert.equal(restartOpts[1], undefined)
  assert.equal(readSettings(etcDir).ZENTRA_DEFAULT_SNI, undefined)
})

test('unchanged rerun after undo preserves dual own TLS without ending links', async t => {
  const { etcDir, certDir } = setupEtc(t, { address: '192.168.1.20', connection: 'own' })
  await changeAddress({
    etcDir,
    args: ['--yes', '--address', '192.168.1.30', '--https', 'own'],
    ip: '192.168.1.20', addresses: ['192.168.1.20', '192.168.1.30'], owner: me,
    ...recorder(),
  })
  const dualCertPem = fs.readFileSync(path.join(certDir, 'own-cert.pem'), 'utf8')
  await changeAddress({
    etcDir,
    args: ['--yes', '--address', 'zentra.company.com', '--https', 'auto'],
    ip: '192.168.1.30', addresses: ['192.168.1.30'], lookup: async () => ['192.168.1.30'], owner: me,
    ...recorder(),
  })
  await undoAddress({ etcDir, ip: '192.168.1.30', owner: me, ...recorder() })
  assert.equal(readAddressState(etcDir).old, null)
  assert.equal(readSettings(etcDir).ZENTRA_OWN_TLS, 'dual')

  const noop = recorder()
  const res = await changeAddress({
    etcDir,
    args: ['--yes'],
    ip: '192.168.1.30', addresses: ['192.168.1.30'], owner: me,
    ...noop,
  })
  assert.deepEqual(res, { ok: true, unchanged: true })
  assert.deepEqual(noop.calls, [])
  assert.equal(readSettings(etcDir).ZENTRA_OWN_TLS, 'dual')
  assert.equal(fs.readFileSync(path.join(certDir, 'own-cert.pem'), 'utf8'), dualCertPem)
})

test('forget-old keeps state.old when restartWeb fails so it can be retried', async t => {
  const { etcDir } = setupEtc(t, { address: '192.168.1.20', connection: 'own' })
  await changeAddress({
    etcDir,
    args: ['--yes', '--address', 'zentra.company.com', '--https', 'auto'],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], lookup: async () => ['192.168.1.20'], owner: me,
    ...recorder(),
  })
  await assert.rejects(
    () => forgetOldAddress({ etcDir, owner: me, ...recorder({ failAction: 'restartWeb' }) }),
    /failed restartWeb/,
  )
  assert.equal(readAddressState(etcDir).old.siteUrl, 'https://192.168.1.20')

  const retry = recorder()
  const res = await forgetOldAddress({ etcDir, owner: me, ...retry })
  assert.equal(res.removed, true)
  assert.deepEqual(retry.calls, ['restartWeb'])
  assert.equal(readAddressState(etcDir).old, null)
})

test('cutover rolls back if persisting address.json fails before replacing previous backups', async t => {
  const { etcDir, certDir } = setupEtc(t, { address: 'old.company.com', connection: 'files' })
  const oldCert = makeCert(certDir, 'old.company.com')
  const oldPem = fs.readFileSync(oldCert.certPath, 'utf8')
  const newDir = folder(t)
  const newCert = makeCert(newDir, 'new.company.com')

  const origRename = fs.renameSync
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (String(to).endsWith('address.json')) {
      throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
    }
    return origRename(from, to)
  })
  const rec = recorder()
  const res = await changeAddress({
    etcDir,
    args: ['--yes', '--address', 'new.company.com', '--https', 'files', '--cert', newCert.certPath, '--key', newCert.keyPath],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], owner: me,
    ...rec,
  })
  t.mock.restoreAll()
  assert.equal(res.ok, false)
  assert.equal(readSettings(etcDir).SITE_URL, 'https://old.company.com')
  assert.equal(fs.readFileSync(path.join(certDir, 'cert.pem'), 'utf8'), oldPem)
  assert.equal(rec.calls.includes('endLinks'), false)
})

test('undo uses retained next-previous-* certs when promoting to previous-* fails after address.json commit', async t => {
  const { etcDir, certDir } = setupEtc(t, { address: 'a.company.com', connection: 'files' })
  const dirB = folder(t)
  const dirC = folder(t)
  makeCert(certDir, 'a.company.com')
  const certB = makeCert(dirB, 'b.company.com')
  const pemB = fs.readFileSync(certB.certPath, 'utf8')
  const certC = makeCert(dirC, 'c.company.com')

  await changeAddress({
    etcDir,
    args: ['--yes', '--address', 'b.company.com', '--https', 'files', '--cert', certB.certPath, '--key', certB.keyPath],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], owner: me,
    ...recorder(),
  })

  // Fail copy to previous-cert.pem after address.json is written.
  const origRename = fs.renameSync
  let addressWritten = false
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (String(to).endsWith('address.json')) addressWritten = true
    if (addressWritten && String(to).endsWith('previous-cert.pem')) {
      throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
    }
    return origRename(from, to)
  })
  const moveC = await changeAddress({
    etcDir,
    args: ['--yes', '--address', 'c.company.com', '--https', 'files', '--cert', certC.certPath, '--key', certC.keyPath],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], owner: me,
    ...recorder(),
  })
  t.mock.restoreAll()
  assert.equal(moveC.ok, true)
  assert.equal(moveC.promotionFailed, true)
  assert.equal(readAddressState(etcDir).previous.certPrefix, 'next-previous-')

  await undoAddress({ etcDir, ip: '192.168.1.20', owner: me, ...recorder() })
  assert.equal(readSettings(etcDir).SITE_URL, 'https://b.company.com')
  assert.equal(fs.readFileSync(path.join(certDir, 'cert.pem'), 'utf8'), pemB)
})

test('backup copy failure never leaves candidate.caddy active or old.caddy missing', async t => {
  const { etcDir, certDir } = setupEtc(t, { address: 'a.company.com', connection: 'files' })
  const dirB = folder(t)
  const dirC = folder(t)
  makeCert(certDir, 'a.company.com')
  const certB = makeCert(dirB, 'b.company.com')
  const certC = makeCert(dirC, 'c.company.com')

  await changeAddress({
    etcDir,
    args: ['--yes', '--address', 'b.company.com', '--https', 'files', '--cert', certB.certPath, '--key', certB.keyPath],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], owner: me,
    ...recorder(),
  })

  const origRename = fs.renameSync
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (String(to).endsWith('next-previous-key.pem')) {
      throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
    }
    return origRename(from, to)
  })
  const rec = recorder()
  const res = await changeAddress({
    etcDir,
    args: ['--yes', '--address', 'c.company.com', '--https', 'files', '--cert', certC.certPath, '--key', certC.keyPath],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], owner: me,
    ...rec,
  })
  t.mock.restoreAll()
  assert.equal(res.ok, false)
  assert.equal(fs.existsSync(path.join(certDir, 'candidate.caddy')), false)
  assert.match(fs.readFileSync(path.join(certDir, 'old.caddy'), 'utf8'), /^https:\/\/a\.company\.com \{/)
  assert.deepEqual(rec.calls, [])
})

test('undo clears stale old-IP default_sni when discarding old.caddy so rerun stays unchanged', async t => {
  const { etcDir } = setupEtc(t, { address: '192.168.1.20', connection: 'own' })
  // own IP A -> auto domain B (sets ZENTRA_DEFAULT_SNI = 192.168.1.20)
  await changeAddress({
    etcDir,
    args: ['--yes', '--address', 'b.company.com', '--https', 'auto'],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], lookup: async () => ['192.168.1.20'], owner: me,
    ...recorder(),
  })
  assert.equal(readSettings(etcDir).ZENTRA_DEFAULT_SNI, '192.168.1.20')

  // auto domain B -> auto domain C -> --undo (discards old.caddy for A)
  await changeAddress({
    etcDir,
    args: ['--yes', '--address', 'c.company.com', '--https', 'auto'],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], lookup: async () => ['192.168.1.20'], owner: me,
    ...recorder(),
  })
  await undoAddress({ etcDir, ip: '192.168.1.20', owner: me, ...recorder() })
  assert.equal(readSettings(etcDir).SITE_URL, 'https://b.company.com')
  assert.equal(readSettings(etcDir).ZENTRA_DEFAULT_SNI, undefined)

  const noop = recorder()
  const res = await changeAddress({
    etcDir,
    args: ['--yes'],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], lookup: async () => ['192.168.1.20'], owner: me,
    ...noop,
  })
  assert.deepEqual(res, { ok: true, unchanged: true })
  assert.deepEqual(noop.calls, [])
})

test('failed move C->D after promotion failure does not overwrite B backup referenced by address.json', async t => {
  const { etcDir, certDir } = setupEtc(t, { address: 'b.company.com', connection: 'files' })
  const dirC = folder(t)
  const dirD = folder(t)
  const certB = makeCert(certDir, 'b.company.com')
  const pemB = fs.readFileSync(certB.certPath, 'utf8')
  const certC = makeCert(dirC, 'c.company.com')
  const certD = makeCert(dirD, 'd.company.com')

  // B -> C commits address.json with previous.certPrefix = 'next-previous-' because promotion fails.
  const origRename = fs.renameSync
  let addressWritten = false
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (String(to).endsWith('address.json')) addressWritten = true
    if (addressWritten && String(to).endsWith('previous-cert.pem')) {
      throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
    }
    return origRename(from, to)
  })
  const moveC = await changeAddress({
    etcDir,
    args: ['--yes', '--address', 'c.company.com', '--https', 'files', '--cert', certC.certPath, '--key', certC.keyPath],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], owner: me,
    ...recorder(),
  })
  t.mock.restoreAll()
  assert.equal(moveC.promotionFailed, true)
  assert.equal(readAddressState(etcDir).previous.certPrefix, 'next-previous-')

  // Attempting C -> D that fails during probe must NOT overwrite or delete next-previous-* (B).
  const moveD = await changeAddress({
    etcDir,
    args: ['--yes', '--address', 'd.company.com', '--https', 'files', '--cert', certD.certPath, '--key', certD.keyPath],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], owner: me,
    ...recorder({ probeFn: async () => ({ ok: false, reason: 'probe failed' }) }),
  })
  assert.equal(moveD.ok, false)
  assert.equal(fs.readFileSync(path.join(certDir, 'next-previous-cert.pem'), 'utf8'), pemB)

  // Undo still restores B with B's certificate.
  await undoAddress({ etcDir, ip: '192.168.1.20', owner: me, ...recorder() })
  assert.equal(readSettings(etcDir).SITE_URL, 'https://b.company.com')
  assert.equal(fs.readFileSync(path.join(certDir, 'cert.pem'), 'utf8'), pemB)
})

test('undo keeps backup files until all restarts succeed so a failed restart can be retried', async t => {
  const { etcDir, certDir } = setupEtc(t, { address: 'a.company.com', connection: 'files' })
  const dirB = folder(t)
  const certA = makeCert(certDir, 'a.company.com')
  const pemA = fs.readFileSync(certA.certPath, 'utf8')
  const certB = makeCert(dirB, 'b.company.com')

  const origRename = fs.renameSync
  let addressWritten = false
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (String(to).endsWith('address.json')) addressWritten = true
    if (addressWritten && String(to).endsWith('previous-cert.pem')) {
      throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
    }
    return origRename(from, to)
  })
  const moveB = await changeAddress({
    etcDir,
    args: ['--yes', '--address', 'b.company.com', '--https', 'files', '--cert', certB.certPath, '--key', certB.keyPath],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], owner: me,
    ...recorder(),
  })
  t.mock.restoreAll()
  assert.equal(moveB.promotionFailed, true)
  assert.equal(readAddressState(etcDir).previous.certPrefix, 'next-previous-')

  await assert.rejects(
    () => undoAddress({ etcDir, ip: '192.168.1.20', owner: me, ...recorder({ failAction: 'restartWeb' }) }),
    /failed restartWeb/,
  )
  // Backup and undo state are still intact for retry.
  assert.equal(readAddressState(etcDir).previous.settings.SITE_URL, 'https://a.company.com')
  assert.equal(fs.readFileSync(path.join(certDir, 'next-previous-cert.pem'), 'utf8'), pemA)

  await undoAddress({ etcDir, ip: '192.168.1.20', owner: me, ...recorder() })
  assert.equal(readSettings(etcDir).SITE_URL, 'https://a.company.com')
  assert.equal(fs.readFileSync(path.join(certDir, 'cert.pem'), 'utf8'), pemA)
  assert.equal(readAddressState(etcDir).previous, null)
  assert.equal(fs.existsSync(path.join(certDir, 'next-previous-cert.pem')), false)
})

test('changeAddress preserves ZENTRA_UPDATE_CHECK across no-op, change, and undo', async t => {
  const { etcDir } = setupEtc(t, { address: 'a.company.com', connection: 'auto' })
  writeSettings(etcDir, { address: 'a.company.com', connection: 'auto', updateCheck: true })
  assert.equal(readSettings(etcDir).ZENTRA_UPDATE_CHECK, 'true')

  // Same address must be detected as a true no-op (not restart services).
  const noopRec = recorder()
  const noop = await changeAddress({
    etcDir,
    args: ['--yes', '--address', 'a.company.com', '--https', 'auto'],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], lookup: async () => ['192.168.1.20'], owner: me,
    ...noopRec,
  })
  assert.equal(noop.unchanged, true)
  assert.equal(noopRec.calls.length, 0)
  assert.equal(readSettings(etcDir).ZENTRA_UPDATE_CHECK, 'true')

  // Address change preserves ZENTRA_UPDATE_CHECK=true.
  const move = await changeAddress({
    etcDir,
    args: ['--yes', '--address', 'b.company.com', '--https', 'auto'],
    ip: '192.168.1.20', addresses: ['192.168.1.20'], lookup: async () => ['192.168.1.20'], owner: me,
    ...recorder(),
  })
  assert.equal(move.unchanged, undefined)
  assert.equal(readSettings(etcDir).ZENTRA_UPDATE_CHECK, 'true')

  // Undo also preserves ZENTRA_UPDATE_CHECK=true.
  await undoAddress({ etcDir, ip: '192.168.1.20', owner: me, ...recorder() })
  assert.equal(readSettings(etcDir).SITE_URL, 'https://a.company.com')
  assert.equal(readSettings(etcDir).ZENTRA_UPDATE_CHECK, 'true')
})
