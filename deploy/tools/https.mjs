import { execFileSync } from 'node:child_process'
import { createPrivateKey, createPublicKey, X509Certificate } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import { isIPv4 } from 'node:net'
import path from 'node:path'
import { parseAddress } from './config.mjs'
import { fail } from './release.mjs'
import { API_IDS, writeAtomic } from './state.mjs'

const MAX_PEM_BYTES = 1 << 20
const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]

export const CONNECTION_LABELS = Object.freeze({
  auto: 'Automatic HTTPS',
  files: 'Company certificate',
  own: "Encrypted with Zentra's own certificate",
  proxy: 'Behind your own proxy',
  http: 'Not encrypted',
})

export function connectionLabel(connection) {
  return CONNECTION_LABELS[connection] ?? connection
}

export function formatUtcDate(date) {
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`
}

function readPemFile(filePath, label) {
  if (typeof filePath !== 'string' || !filePath.trim()) {
    fail('bad-cert', `Enter a path for the ${label} file.`)
  }
  let fd
  try {
    fd = fs.openSync(filePath, 'r')
    const stat = fs.fstatSync(fd)
    if (!stat.isFile()) fail('bad-cert', `The ${label} path must be a file.`)
    if (stat.size === 0 || stat.size > MAX_PEM_BYTES) {
      fail('bad-cert', `The ${label} file is empty or too large.`)
    }
    return fs.readFileSync(fd, 'utf8')
  } catch (error) {
    if (error.code === 'bad-cert') throw error
    if (error.code === 'ENOENT') fail('bad-cert', `Could not find the ${label} file: ${filePath}`)
    if (error.code === 'EACCES') fail('bad-cert', `Could not read the ${label} file: ${filePath}`)
    fail('bad-cert', `Could not open the ${label} file.`)
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

function certificateDisplayName(cert) {
  const san = cert.subjectAltName ?? ''
  const dns = san.match(/\bDNS:([^,\s]+)/)?.[1]
  if (dns) return dns
  const ip = san.match(/\bIP Address:([^,\s]+)/)?.[1]
  if (ip) return ip
  return cert.subject?.match(/(?:^|\n)CN=([^\n]+)/)?.[1] ?? null
}

export function validateCertificate({ certPath, keyPath, host, now = new Date() }) {
  const { host: cleanHost, isIp } = parseAddress(host)
  const certPem = readPemFile(certPath, 'certificate')
  const keyPem = readPemFile(keyPath, 'key')

  let cert
  try {
    cert = new X509Certificate(certPem)
  } catch {
    fail('bad-cert', "That certificate file isn't a valid PEM certificate.")
  }

  let privateKey
  try {
    privateKey = createPrivateKey(keyPem)
  } catch {
    fail('bad-cert', "That key file isn't a valid PEM private key (or it needs a password).")
  }

  const certPub = cert.publicKey.export({ type: 'spki', format: 'der' })
  const keyPub = createPublicKey(privateKey).export({ type: 'spki', format: 'der' })
  if (!certPub.equals(keyPub)) {
    fail('bad-cert', "This key doesn't belong to this certificate.")
  }

  const validTo = new Date(cert.validTo)
  const validFrom = new Date(cert.validFrom)
  if (now.getTime() > validTo.getTime()) {
    fail('bad-cert', `This certificate ended on ${formatUtcDate(validTo)}.`)
  }
  if (now.getTime() < validFrom.getTime()) {
    fail('bad-cert', `This certificate isn't valid yet. It starts on ${formatUtcDate(validFrom)}.`)
  }

  const matches = isIp ? Boolean(cert.checkIP(cleanHost)) : Boolean(cert.checkHost(cleanHost))
  if (!matches) {
    const found = certificateDisplayName(cert)
    fail('bad-cert', found
      ? `This certificate is for ${found}, not ${cleanHost}.`
      : `This certificate is not for ${cleanHost}.`)
  }

  return {
    certPem,
    keyPem,
    validFrom,
    validTo,
    fingerprint256: cert.fingerprint256,
  }
}

function validatePrefix(prefix) {
  if (typeof prefix !== 'string' || !/^[a-z-]*$/.test(prefix)) fail('bad-setting')
}

export function installCertificateFiles({ certDir, prefix = '', certPem, keyPem, owner = API_IDS }) {
  validatePrefix(prefix)
  writeAtomic(path.join(certDir, `${prefix}cert.pem`), certPem, { mode: 0o644, owner })
  writeAtomic(path.join(certDir, `${prefix}key.pem`), keyPem, { mode: 0o640, owner })
}

export function removeCertificateFiles(certDir, prefix = '') {
  validatePrefix(prefix)
  fs.rmSync(path.join(certDir, `${prefix}cert.pem`), { force: true })
  fs.rmSync(path.join(certDir, `${prefix}key.pem`), { force: true })
}

export function ensureInstalledCertificate({ certDir, choice, owner = API_IDS }) {
  if (choice.connection !== 'files') return
  if (choice.certPem && choice.keyPem) {
    installCertificateFiles({ certDir, certPem: choice.certPem, keyPem: choice.keyPem, owner })
    return
  }
  validateCertificate({
    certPath: path.join(certDir, 'cert.pem'),
    keyPath: path.join(certDir, 'key.pem'),
    host: choice.address,
  })
}

export function copyCertificateFiles({ certDir, fromPrefix = '', toPrefix, owner = API_IDS }) {
  validatePrefix(fromPrefix)
  validatePrefix(toPrefix)
  const certFile = path.join(certDir, `${fromPrefix}cert.pem`)
  const keyFile = path.join(certDir, `${fromPrefix}key.pem`)
  if (!fs.existsSync(certFile) || !fs.existsSync(keyFile)) return false
  installCertificateFiles({
    certDir,
    prefix: toPrefix,
    certPem: fs.readFileSync(certFile, 'utf8'),
    keyPem: fs.readFileSync(keyFile, 'utf8'),
    owner,
  })
  return true
}

export function parseTrustedProxy(input) {
  const value = typeof input === 'string' ? input.trim() : ''
  if (!isIPv4(value) || value.startsWith('0.') || Number(value.split('.')[0]) >= 224) {
    fail('bad-proxy', 'Enter a single IPv4 address for your proxy, for example 127.0.0.1.')
  }
  return value
}

export function proxyInstructions({ address, trustedProxy, proxyPort = 8080 }) {
  const { host } = parseAddress(address)
  const proxy = parseTrustedProxy(trustedProxy)
  return `  Forward your proxy for https://${host} to:

    Address  http://127.0.0.1:${proxyPort}
    Headers  Host: ${host}
             X-Forwarded-For: <visitor IP address>
             X-Forwarded-Proto: https

  Zentra will trust forwarded headers from ${proxy}.`
}

export function buildCandidateCaddy({ address, connection, staging = false, certPrefix = 'candidate-' }) {
  const { host } = parseAddress(address)
  validatePrefix(certPrefix)
  if (connection === 'auto') {
    const tlsBlock = staging
      ? `\ttls {\n\t\tissuer acme {\n\t\t\tdir https://acme-staging-v02.api.letsencrypt.org/directory\n\t\t}\n\t}`
      : '\timport connection_auto'
    return `https://${host} {\n${tlsBlock}\n\timport zentra_app\n}\n`
  }
  if (connection === 'files') {
    return `https://${host} {\n\ttls /etc/zentra/certs/${certPrefix}cert.pem /etc/zentra/certs/${certPrefix}key.pem\n\theader Strict-Transport-Security "max-age=31536000"\n\timport zentra_app\n}\n`
  }
  if (connection === 'own') {
    return `https://${host} {\n\ttls internal\n\timport zentra_app\n}\n`
  }
  if (connection === 'http') {
    return `http://${host} {\n\timport zentra_app\n}\n`
  }
  if (connection === 'proxy') {
    return `http://${host}:8080 {\n\timport zentra_app\n}\n`
  }
  fail('bad-setting')
}

export function generateDualIpCert({ ips, days = 3650 }) {
  if (!Array.isArray(ips) || ips.length < 2) fail('bad-setting')
  const unique = [...new Set(ips)]
  for (const ip of unique) {
    if (!parseAddress(ip).isIp) fail('bad-setting')
  }
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'zentra-dual-cert-'))
  try {
    const certPath = path.join(temp, 'cert.pem')
    const keyPath = path.join(temp, 'key.pem')
    const san = unique.map(ip => `IP:${ip}`).join(',')
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
      '-days', String(days),
      '-subj', `/CN=${unique[0]}`,
      '-addext', `subjectAltName=${san}`,
      '-out', certPath, '-keyout', keyPath,
    ], { stdio: 'ignore' })
    return {
      certPem: fs.readFileSync(certPath, 'utf8'),
      keyPem: fs.readFileSync(keyPath, 'utf8'),
    }
  } catch {
    fail('bad-cert', 'Could not create a certificate covering both IP addresses.')
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
}

export function buildForgottenHostsCaddy({ hosts, connection }) {
  if (!['http', 'proxy'].includes(connection) || !Array.isArray(hosts) || !hosts.length) return ''
  const suffix = connection === 'proxy' ? ':8080' : ''
  const unique = [...new Set(hosts.map(host => parseAddress(host).host))]
  return unique.map(host => `http://${host}${suffix} {\n\trespond 404\n}\n`).join('')
}

export function buildOldAddressCaddy({ oldSettings, newSiteUrl, newConnection, certPrefix = 'old-', dualCertPrefix }) {
  validatePrefix(certPrefix)
  if (dualCertPrefix !== undefined) validatePrefix(dualCertPrefix)
  const oldParsed = parseAddress(oldSettings.SITE_URL)
  const newUrl = new URL(newSiteUrl)
  if (!['http:', 'https:'].includes(newUrl.protocol) || newUrl.pathname !== '/' || newUrl.search || newUrl.hash) {
    fail('bad-setting')
  }
  const cleanNew = newUrl.origin
  const oldConnection = oldSettings.ZENTRA_CONNECTION
  let siteHeader
  let tlsLine = ''
  if (newConnection === 'proxy') {
    siteHeader = `http://${oldParsed.host}:8080`
  } else if (oldConnection === 'http') {
    siteHeader = `http://${oldParsed.host}`
  } else {
    siteHeader = `https://${oldParsed.host}`
    if (oldConnection === 'own' && dualCertPrefix) {
      tlsLine = `\ttls /etc/zentra/certs/${dualCertPrefix}cert.pem /etc/zentra/certs/${dualCertPrefix}key.pem\n`
    } else if (oldConnection === 'own') {
      tlsLine = '\ttls internal\n'
    } else if (oldConnection === 'files') {
      tlsLine = `\ttls /etc/zentra/certs/${certPrefix}cert.pem /etc/zentra/certs/${certPrefix}key.pem\n`
    }
  }
  const movedBody = JSON.stringify({ detail: `Zentra moved to ${cleanNew}` })
  return `${siteHeader} {
${tlsLine}\t@webhook {
\t\tmethod POST
\t\tpath /api/v1/integrations/github/webhook
\t}
\t@internal path /storage/* /auth/* /rest/*
\troute {
\t\thandle @webhook {
\t\t\trequest_body {
\t\t\t\tmax_size 26MB
\t\t\t}
\t\t\treverse_proxy api:8000 {
\t\t\t\theader_up X-Forwarded-For {client_ip}
\t\t\t}
\t\t}
\t\thandle /api/* {
\t\t\theader Content-Type application/json
\t\t\trespond ${JSON.stringify(movedBody)} 410
\t\t}
\t\thandle @internal {
\t\t\trespond 404
\t\t}
\t\thandle {
\t\t\tredir ${cleanNew}{uri} 301
\t\t}
\t}
}
`
}
