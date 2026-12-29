import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { folder } from './fixtures.mjs'
import {
  buildCandidateCaddy,
  buildForgottenHostsCaddy,
  buildOldAddressCaddy,
  ensureInstalledCertificate,
  generateDualIpCert,
  installCertificateFiles,
  parseTrustedProxy,
  proxyInstructions,
  removeCertificateFiles,
  validateCertificate,
} from './https.mjs'
import { questions } from './questions.mjs'

function makeCert(dir, { cn = 'zentra.company.com', san = `DNS:${cn}`, days = 30, prefix = '' } = {}) {
  const certPath = path.join(dir, `${prefix}cert.pem`)
  const keyPath = path.join(dir, `${prefix}key.pem`)
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-days', String(days),
    '-subj', `/CN=${cn}`,
    '-addext', `subjectAltName=${san}`,
    '-out', certPath, '-keyout', keyPath,
  ], { stdio: 'ignore' })
  return { certPath, keyPath }
}

const ip = '192.168.1.20'
const domain = 'zentra.company.com'

async function interview(args, answers = [], lookup = async () => [ip]) {
  let output = ''
  const choice = await questions({
    args, ip, addresses: [ip], lookup,
    print: value => { output += value + '\n' },
    ask: async prompt => {
      output += prompt
      assert.ok(answers.length, 'Unexpected question: ' + prompt)
      return answers.shift()
    },
  })
  return { choice, output }
}

test('accepts a valid company certificate and key for the domain', t => {
  const dir = folder(t)
  const { certPath, keyPath } = makeCert(dir, { cn: domain })
  const result = validateCertificate({ certPath, keyPath, host: domain })
  assert.match(result.certPem, /BEGIN CERTIFICATE/)
  assert.match(result.keyPem, /BEGIN PRIVATE KEY/)
  assert.match(result.fingerprint256, /^[0-9A-F]{2}(?::[0-9A-F]{2}){31}$/)
})

test('rejects a key that does not belong to the certificate', t => {
  const dir = folder(t)
  const a = makeCert(dir, { cn: domain, prefix: 'a-' })
  const b = makeCert(dir, { cn: domain, prefix: 'b-' })
  assert.throws(
    () => validateCertificate({ certPath: a.certPath, keyPath: b.keyPath, host: domain }),
    /This key doesn't belong to this certificate\./,
  )
})

test('rejects a certificate for a different domain with its name', t => {
  const dir = folder(t)
  const { certPath, keyPath } = makeCert(dir, { cn: 'www.company.com' })
  assert.throws(
    () => validateCertificate({ certPath, keyPath, host: domain }),
    /This certificate is for www\.company\.com, not zentra\.company\.com\./,
  )
})

test('rejects an expired certificate with the date it ended', t => {
  const dir = folder(t)
  const { certPath, keyPath } = makeCert(dir, { cn: domain, days: 1 })
  // Move "now" past cert validity and ensure formatting matches "<day> <Month> <year>".
  const ended = new Date(Date.now() + 2 * 86400 * 1000)
  assert.throws(
    () => validateCertificate({ certPath, keyPath, host: domain, now: ended }),
    /This certificate ended on \d{1,2} [A-Z][a-z]+ \d{4}\./,
  )
})

test('installs and removes certificate files with safe permissions', t => {
  const dir = folder(t)
  const { certPath, keyPath } = makeCert(dir, { cn: domain, prefix: 'src-' })
  const certPem = fs.readFileSync(certPath, 'utf8')
  const keyPem = fs.readFileSync(keyPath, 'utf8')
  const me = { uid: process.getuid(), gid: process.getgid() }
  installCertificateFiles({ certDir: dir, prefix: 'candidate-', certPem, keyPem, owner: me })
  assert.equal(fs.statSync(path.join(dir, 'candidate-cert.pem')).mode & 0o777, 0o644)
  assert.equal(fs.statSync(path.join(dir, 'candidate-key.pem')).mode & 0o777, 0o640)
  removeCertificateFiles(dir, 'candidate-')
  assert.equal(fs.existsSync(path.join(dir, 'candidate-cert.pem')), false)
  assert.equal(fs.existsSync(path.join(dir, 'candidate-key.pem')), false)
})

test('validates trusted proxy IPv4 addresses and prints forwarding settings', () => {
  assert.equal(parseTrustedProxy('127.0.0.1'), '127.0.0.1')
  assert.equal(parseTrustedProxy('172.18.0.1'), '172.18.0.1')
  for (const bad of ['0.0.0.0', '224.0.0.1', 'not-an-ip', '10.0.0.1/24', '10.0.0.1\nx']) {
    assert.throws(() => parseTrustedProxy(bad), /IPv4 address/i)
  }
  const text = proxyInstructions({ address: domain, trustedProxy: '127.0.0.1' })
  assert.match(text, /http:\/\/127\.0\.0\.1:8080/)
  assert.match(text, /X-Forwarded-For/)
  assert.match(text, /X-Forwarded-Proto/)
  assert.match(text, /zentra\.company\.com/)
})

test('builds candidate Caddy blocks for staging auto, prod auto, files, own, http and proxy', () => {
  const staging = buildCandidateCaddy({ address: domain, connection: 'auto', staging: true })
  assert.match(staging, /^https:\/\/zentra\.company\.com \{/)
  assert.match(staging, /issuer acme/)
  assert.match(staging, /https:\/\/acme-staging-v02\.api\.letsencrypt\.org\/directory/)
  assert.match(staging, /import zentra_app/)

  const prod = buildCandidateCaddy({ address: domain, connection: 'auto', staging: false })
  assert.doesNotMatch(prod, /acme-staging/)
  assert.match(prod, /import connection_auto/)

  const files = buildCandidateCaddy({ address: domain, connection: 'files', certPrefix: 'candidate-' })
  assert.match(files, /tls \/etc\/zentra\/certs\/candidate-cert\.pem \/etc\/zentra\/certs\/candidate-key\.pem/)

  const own = buildCandidateCaddy({ address: '192.168.1.20', connection: 'own' })
  assert.match(own, /^https:\/\/192\.168\.1\.20 \{/)
  assert.match(own, /tls internal/)

  const http = buildCandidateCaddy({ address: '192.168.1.20', connection: 'http' })
  assert.match(http, /^http:\/\/192\.168\.1\.20 \{/)

  const proxy = buildCandidateCaddy({ address: domain, connection: 'proxy' })
  assert.match(proxy, /^http:\/\/zentra\.company\.com:8080 \{/)

  assert.throws(() => buildCandidateCaddy({ address: 'bad.com\n}', connection: 'auto' }))
})

test('builds old-address Caddy block: redirects pages, accepts webhook, refuses other API calls', () => {
  const block = buildOldAddressCaddy({
    oldSettings: { SITE_URL: 'https://192.168.1.20', ZENTRA_CONNECTION: 'own' },
    newSiteUrl: 'https://zentra.company.com',
    newConnection: 'auto',
  })
  assert.match(block, /^https:\/\/192\.168\.1\.20 \{/)
  assert.match(block, /tls internal/)
  assert.match(block, /method POST/)
  assert.match(block, /path \/api\/v1\/integrations\/github\/webhook/)
  assert.match(block, /reverse_proxy api:8000/)
  assert.match(block, /handle \/api\/\*/)
  assert.match(block, /Zentra moved to https:\/\/zentra\.company\.com/)
  assert.match(block, /respond .* 410/)
  assert.match(block, /redir https:\/\/zentra\.company\.com\{uri\} 301/)
  // Must not put a 3xx redirect inside the /api/* handler.
  const apiSection = block.slice(block.indexOf('handle /api/*'), block.indexOf('handle @internal'))
  assert.doesNotMatch(apiSection, /redir\b/)

  const filesOld = buildOldAddressCaddy({
    oldSettings: { SITE_URL: 'https://old.company.com', ZENTRA_CONNECTION: 'files' },
    newSiteUrl: 'https://new.company.com',
    newConnection: 'auto',
    certPrefix: 'old-',
  })
  assert.match(filesOld, /tls \/etc\/zentra\/certs\/old-cert\.pem \/etc\/zentra\/certs\/old-key\.pem/)

  const behindProxy = buildOldAddressCaddy({
    oldSettings: { SITE_URL: 'https://old.company.com', ZENTRA_CONNECTION: 'auto' },
    newSiteUrl: 'https://new.company.com',
    newConnection: 'proxy',
  })
  assert.match(behindProxy, /^http:\/\/old\.company\.com:8080 \{/)
})

test('installer domain choice 2 validates company certificate and asks about webhooks', async t => {
  const dir = folder(t)
  const { certPath, keyPath } = makeCert(dir, { cn: domain })
  const bad = makeCert(dir, { cn: 'other.company.com', prefix: 'bad-' })
  const { choice, output } = await interview(
    [],
    [domain, '2', bad.certPath, bad.keyPath, certPath, keyPath, 'y', ''],
  )
  assert.equal(choice.address, domain)
  assert.equal(choice.connection, 'files')
  assert.equal(choice.webhooks, true)
  assert.match(choice.certPem, /BEGIN CERTIFICATE/)
  assert.match(output, /Our own company certificate/)
  assert.match(output, /This certificate is for other\.company\.com, not zentra\.company\.com\./)
  assert.match(output, /Can the internet reach this address\?/)
})

test('installer domain choice 3 notes missing DNS without blocking', async () => {
  const { choice, output } = await interview([], [domain, '3', ''], async () => [])
  assert.deepEqual(choice, { address: domain, connection: 'own' })
  assert.match(output, /Zentra's own certificate/)
  assert.match(output, /Note: zentra\.company\.com doesn't point to this server yet\. Add it to your company's DNS\./)
})

test('installer domain choice 4 asks proxy IP, shows forwarding settings, and asks about webhooks', async () => {
  const { choice, output } = await interview([], [domain, '4', '', 'n', ''], async () => [])
  assert.deepEqual(choice, { address: domain, connection: 'proxy', trustedProxy: '127.0.0.1', webhooks: false })
  assert.match(output, /Behind our own proxy/)
  assert.match(output, /X-Forwarded-For/)
  assert.match(output, /X-Forwarded-Proto/)
  assert.match(output, /Can the internet reach this address\?/)
})

test('installer supports non-interactive flags for files, own and proxy domains', async t => {
  const dir = folder(t)
  const { certPath, keyPath } = makeCert(dir, { cn: domain })
  const filesChoice = await interview(
    ['--yes', '--address', domain, '--https', 'files', '--cert', certPath, '--key', keyPath, '--webhooks'],
  )
  assert.equal(filesChoice.choice.connection, 'files')
  assert.equal(filesChoice.choice.webhooks, true)

  const ownChoice = await interview(['--yes', '--address', domain, '--https', 'own'], [], async () => [])
  assert.deepEqual(ownChoice.choice, { address: domain, connection: 'own' })

  const proxyChoice = await interview(
    ['--yes', '--address', domain, '--https', 'proxy', '--proxy-ip', '172.18.0.1'],
  )
  assert.deepEqual(proxyChoice.choice, { address: domain, connection: 'proxy', trustedProxy: '172.18.0.1', webhooks: false })
})

test('resuming an unfinished files install validates and reuses the saved certificate pair', t => {
  const dir = folder(t)
  const certDir = path.join(dir, 'certs')
  fs.mkdirSync(certDir)
  const { certPath, keyPath } = makeCert(dir, { cn: domain })
  const me = { uid: process.getuid(), gid: process.getgid() }

  // Fresh install writes the pair.
  ensureInstalledCertificate({
    certDir,
    choice: {
      address: domain,
      connection: 'files',
      certPem: fs.readFileSync(certPath, 'utf8'),
      keyPem: fs.readFileSync(keyPath, 'utf8'),
    },
    owner: me,
  })
  assert.equal(fs.existsSync(path.join(certDir, 'cert.pem')), true)

  // Resume without certPem/keyPem reuses and validates the saved pair.
  ensureInstalledCertificate({
    certDir,
    choice: { address: domain, connection: 'files' },
    owner: me,
  })

  // Wrong host is rejected on resume.
  assert.throws(
    () => ensureInstalledCertificate({ certDir, choice: { address: 'other.company.com', connection: 'files' }, owner: me }),
    /This certificate is for zentra\.company\.com, not other\.company\.com\./,
  )
})

test('yes mode fails immediately when --cert or --key is missing for files unless reusing saved pair', async () => {
  await assert.rejects(
    interview(['--yes', '--address', domain, '--https', 'files']),
    /--cert.*--key/,
  )
  await assert.rejects(
    interview(['--yes', '--address', domain, '--https', 'files', '--cert', '/tmp/cert.pem']),
    /--key/,
  )
  let output = ''
  const reused = await questions({
    args: ['--yes', '--address', domain, '--https', 'files'],
    ip,
    addresses: [ip],
    previous: { address: domain, connection: 'files', hasSavedCerts: true },
    print: value => { output += value + '\n' },
    ask: async () => { throw new Error('must not ask in --yes mode') },
  })
  assert.equal(reused.address, domain)
  assert.equal(reused.connection, 'files')
  assert.equal(reused.certPem, undefined)
})

test('generates a dual-IP self-signed certificate and forgotten-hosts Caddy blocks', () => {
  const { certPem, keyPem } = generateDualIpCert({ ips: ['192.168.1.20', '192.168.1.30'] })
  assert.match(certPem, /BEGIN CERTIFICATE/)
  assert.match(keyPem, /BEGIN PRIVATE KEY/)
  assert.throws(() => generateDualIpCert({ ips: ['not-an-ip', '192.168.1.30'] }))

  const proxyBlock = buildForgottenHostsCaddy({ hosts: ['old.company.com'], connection: 'proxy' })
  assert.match(proxyBlock, /^http:\/\/old\.company\.com:8080 \{\n\trespond 404\n\}/)
  const httpBlock = buildForgottenHostsCaddy({ hosts: ['192.168.1.20'], connection: 'http' })
  assert.match(httpBlock, /^http:\/\/192\.168\.1\.20 \{\n\trespond 404\n\}/)
  assert.equal(buildForgottenHostsCaddy({ hosts: ['old.company.com'], connection: 'auto' }), '')
})
