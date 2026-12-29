import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { folder, me } from './fixtures.mjs'
import { prepareFolders, readSettings, writeSettings } from './config.mjs'
import { changeAddress, finishAddress, forgetOldAddress, readAddressState, undoAddress } from './address.mjs'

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
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30',
    '-subj', `/CN=${cn}`, '-addext', `subjectAltName=DNS:${cn}`,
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
