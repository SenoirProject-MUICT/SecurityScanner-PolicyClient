import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import path from 'node:path'
import tls from 'node:tls'
import { isIPv4 } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { resolve4 } from 'node:dns/promises'
import { buildSettings, readSettings, writeSettings } from './config.mjs'
import {
  buildCandidateCaddy,
  buildForgottenHostsCaddy,
  buildOldAddressCaddy,
  connectionLabel,
  copyCertificateFiles,
  generateDualIpCert,
  installCertificateFiles,
  removeCertificateFiles,
} from './https.mjs'
import { askConnection } from './questions.mjs'
import { checkFormat, fail, readFile } from './release.mjs'
import { API_IDS, writeAtomic } from './state.mjs'

const ADDRESS_STATE_FILE = 'address.json'
const CANDIDATE_FILE = 'candidate.caddy'
const OLD_FILE = 'old.caddy'
const FORGOTTEN_FILE = 'forgotten.caddy'
const yes = answer => /^(y|yes)$/i.test(answer)

export function readAddressState(etcDir) {
  const bytes = readFile(path.join(etcDir, ADDRESS_STATE_FILE), 65536, 'bad-state')
  if (!bytes) return null
  let data
  try {
    data = JSON.parse(bytes.toString())
  } catch {
    fail('bad-state')
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail('bad-state')
  checkFormat(data.format, 'bad-state')
  if (typeof data.pendingEndLinks !== 'boolean') fail('bad-state')
  return { ...data, forgotten: Array.isArray(data.forgotten) ? data.forgotten : [] }
}

export function writeAddressState(etcDir, state) {
  const next = {
    format: 1,
    previous: state.previous ?? null,
    old: state.old ?? null,
    forgotten: Array.isArray(state.forgotten) ? [...new Set(state.forgotten)] : [],
    pendingEndLinks: Boolean(state.pendingEndLinks),
  }
  writeAtomic(path.join(etcDir, ADDRESS_STATE_FILE), JSON.stringify(next), { mode: 0o600 })
  return next
}

function settingsToOptions(settings) {
  const siteHost = new URL(settings.SITE_URL).hostname
  const defaultSni = settings.ZENTRA_DEFAULT_SNI
    && (settings.ZENTRA_CONNECTION !== 'own' || settings.ZENTRA_DEFAULT_SNI !== siteHost)
    ? settings.ZENTRA_DEFAULT_SNI
    : undefined
  return {
    address: settings.SITE_URL,
    connection: settings.ZENTRA_CONNECTION,
    trustedProxy: settings.ZENTRA_TRUSTED_PROXY?.replace(/\/32$/, ''),
    webhooks: settings.ZENTRA_GITHUB_WEBHOOKS === 'true',
    updateCheck: settings.ZENTRA_UPDATE_CHECK === 'true'
      ? true
      : settings.ZENTRA_UPDATE_CHECK === 'false'
        ? false
        : undefined,
    bindAddress: settings.ZENTRA_BIND_ADDRESS,
    appSubnet: settings.ZENTRA_APP_SUBNET,
    appRange: settings.ZENTRA_APP_RANGE,
    webIp: settings.ZENTRA_WEB_IP,
    defaultSni,
    ownTls: settings.ZENTRA_OWN_TLS,
  }
}

function settingsEqual(a, b) {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(key => a[key] === b[key])
}

function certsEqual(certDir, certPem, keyPem) {
  const certFile = path.join(certDir, 'cert.pem')
  const keyFile = path.join(certDir, 'key.pem')
  if (!fs.existsSync(certFile) || !fs.existsSync(keyFile)) return false
  return fs.readFileSync(certFile, 'utf8') === certPem && fs.readFileSync(keyFile, 'utf8') === keyPem
}

export function resolveConnectHost({ connection, bindAddress, ip }) {
  if (connection === 'proxy') return '127.0.0.1'
  return bindAddress ?? ip ?? '127.0.0.1'
}

export function impactSummary(newSiteUrl) {
  return `Change the address to ${newSiteUrl} ?

  - Everyone signs in again.
  - The old address sends people to the new one.
  - Invite, reset and confirmation links you already sent stop working.
    Send them again. Join codes still work.
  - The GitHub App needs new addresses. Zentra shows them afterwards.
  - Tools that use an API key need the new address.

  Nothing changes until the new address works.`
}

export function githubAppSummary(siteUrl, webhooks) {
  const lines = [
    'Update your GitHub App settings:',
    `  Homepage URL  ${siteUrl}`,
    `  Callback URL  ${siteUrl}/api/v1/integrations/github/callback`,
  ]
  if (webhooks) {
    lines.push(`  Webhook URL   ${siteUrl}/api/v1/integrations/github/webhook`)
  }
  return lines.join('\n')
}

function probeOnce({ host, connectHost, connection, certPem, staging = false, port, timeoutMs = 4000 }) {
  const isHttp = connection === 'http' || connection === 'proxy'
  const targetPort = port ?? (connection === 'proxy' ? 8080 : isHttp ? 80 : 443)
  return new Promise(resolve => {
    let settled = false
    const finish = result => {
      if (settled) return
      settled = true
      resolve(result)
    }
    const onResponse = res => {
      // Capture the peer certificate immediately: keep-alive agents can detach res.socket before 'end'.
      let cert = null
      if (!isHttp) {
        try {
          cert = res.socket?.getPeerX509Certificate?.() ?? null
        } catch {
          cert = null
        }
      }
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('error', err => finish({ ok: false, reason: err.message || 'response interrupted' }))
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8')
        if (res.statusCode !== 200 || !body.includes('"status":"ok"')) {
          return finish({ ok: false, reason: `Zentra answered with status ${res.statusCode}` })
        }
        if (isHttp) return finish({ ok: true })
        if (!cert) return finish({ ok: false, reason: 'the server did not send a certificate' })
        const hostOk = isIPv4(host) ? Boolean(cert.checkIP(host)) : Boolean(cert.checkHost(host))
        if (!hostOk) return finish({ ok: false, reason: `the certificate is not for ${host}` })
        if (Date.now() > new Date(cert.validTo).getTime()) {
          return finish({ ok: false, reason: 'the certificate has expired' })
        }
        finish({ ok: true, fingerprint256: cert.fingerprint256 })
      })
    }
    const options = {
      host: connectHost,
      port: targetPort,
      path: '/api/v1/health/ready',
      headers: { Host: host },
      timeout: timeoutMs,
      ...(isHttp ? {} : {
        servername: isIPv4(host) ? undefined : host,
        rejectUnauthorized: connection === 'auto' && !staging,
        ...(connection === 'files' && certPem
          ? { ca: [...tls.rootCertificates, certPem], rejectUnauthorized: true }
          : {}),
      }),
    }
    const mod = isHttp ? http : https
    const req = mod.get(options, onResponse)
    req.on('timeout', () => { req.destroy(); finish({ ok: false, reason: `port ${targetPort} did not answer in time` }) })
    req.on('error', err => {
      const reason = err.code === 'ECONNREFUSED'
        ? `port ${targetPort} could not be reached`
        : err.code === 'DEPTH_ZERO_SELF_SIGNED_CERT' || err.code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'
          ? 'the certificate is not trusted yet'
          : (connection === 'auto' ? "port 80 or 443 can't be reached from the internet" : err.message)
      finish({ ok: false, reason })
    })
  })
}

export async function probeAddress({ host, ip, bindAddress, connection, certPem, staging = false, port, attempts = 15, delayMs = 2000 }) {
  const connectHost = resolveConnectHost({ connection, bindAddress, ip })
  let last = { ok: false, reason: 'no response' }
  for (let i = 0; i < attempts; i++) {
    last = await probeOnce({ host, connectHost, connection, certPem, staging, port })
    if (last.ok) return last
    if (i < attempts - 1) await delay(delayMs)
  }
  return last
}

function writeCaddyFile(certDir, name, content, owner = API_IDS) {
  writeAtomic(path.join(certDir, name), content, { mode: 0o644, owner })
}

function syncForgottenCaddy(certDir, forgotten, connection, owner = API_IDS) {
  const forgottenPath = path.join(certDir, FORGOTTEN_FILE)
  const content = buildForgottenHostsCaddy({ hosts: forgotten, connection })
  if (content) {
    writeCaddyFile(certDir, FORGOTTEN_FILE, content, owner)
  } else {
    fs.rmSync(forgottenPath, { force: true })
  }
}

function cleanupCandidate(certDir) {
  fs.rmSync(path.join(certDir, CANDIDATE_FILE), { force: true })
  removeCertificateFiles(certDir, 'candidate-')
}

const ALL_STAGING_PREFIXES = ['next-previous-', 'alt-previous-', 'saved-own-', 'alt-own-', 'saved-old-']

function cleanupStaging(certDir, prefixes = ALL_STAGING_PREFIXES) {
  for (const prefix of prefixes) removeCertificateFiles(certDir, prefix)
}

function restorePrevious({
  etcDir,
  certDir,
  previous,
  hadSavedOldCerts,
  hadSavedOwnCerts,
  previousOldCaddy,
  previousForgottenCaddy,
  stageCertPrefix,
  stageOwnPrefix,
  runPrefixes,
  owner,
}) {
  writeSettings(etcDir, settingsToOptions(previous.settings))
  if (previous.hadCerts) {
    copyCertificateFiles({ certDir, fromPrefix: stageCertPrefix, toPrefix: '', owner })
  } else {
    removeCertificateFiles(certDir, '')
  }
  if (hadSavedOldCerts) {
    copyCertificateFiles({ certDir, fromPrefix: 'saved-old-', toPrefix: 'old-', owner })
  } else {
    removeCertificateFiles(certDir, 'old-')
  }
  if (hadSavedOwnCerts) {
    copyCertificateFiles({ certDir, fromPrefix: stageOwnPrefix, toPrefix: 'own-', owner })
  } else {
    removeCertificateFiles(certDir, 'own-')
  }
  const oldPath = path.join(certDir, OLD_FILE)
  if (previousOldCaddy !== null) {
    writeCaddyFile(certDir, OLD_FILE, previousOldCaddy, owner)
  } else {
    fs.rmSync(oldPath, { force: true })
  }
  const forgottenPath = path.join(certDir, FORGOTTEN_FILE)
  if (previousForgottenCaddy !== null) {
    writeCaddyFile(certDir, FORGOTTEN_FILE, previousForgottenCaddy, owner)
  } else {
    fs.rmSync(forgottenPath, { force: true })
  }
  cleanupCandidate(certDir)
  cleanupStaging(certDir, runPrefixes)
}

function attemptRollback({ compose, ...restoreArgs }) {
  const errors = []
  try {
    restorePrevious(restoreArgs)
  } catch (error) {
    errors.push(`restore files: ${error.message || 'failed'}`)
  }
  for (const action of ['restartApi', 'restartJobs', 'restartWeb']) {
    try {
      compose(action)
    } catch (error) {
      errors.push(`${action}: ${error.message || 'failed'}`)
    }
  }
  return { ok: errors.length === 0, errors }
}

export async function changeAddress({
  etcDir,
  args = [],
  ip,
  addresses = [ip],
  ask,
  print,
  compose,
  probe = probeAddress,
  lookup = resolve4,
  owner = API_IDS,
  dualCert = generateDualIpCert,
}) {
  const string = { type: 'string' }
  const boolean = { type: 'boolean' }
  const { values } = parseArgs({
    args,
    options: {
      address: string,
      https: string,
      cert: string,
      key: string,
      'proxy-ip': string,
      webhooks: boolean,
      yes: boolean,
      'accept-no-encryption': boolean,
      'accept-other-address': boolean,
    },
  })

  const current = readSettings(etcDir)
  if (!current) fail('not-set-up', 'Zentra is not set up yet.')
  const currentHost = new URL(current.SITE_URL).hostname
  const certDir = path.join(etcDir, 'certs')
  const automatic = Boolean(values.yes)
  const hadCerts = fs.existsSync(path.join(certDir, 'cert.pem')) && fs.existsSync(path.join(certDir, 'key.pem'))

  print(`Zentra's address now:  ${current.SITE_URL}  (${connectionLabel(current.ZENTRA_CONNECTION)})`)
  print(`
  New address, for example  zentra.company.com
  Press Enter to keep the address and change only the connection.`)

  const choice = await askConnection({
    values,
    ip,
    addresses,
    ask,
    print,
    lookup,
    keepHost: currentHost,
    previous: {
      address: currentHost,
      connection: current.ZENTRA_CONNECTION,
      ...(current.ZENTRA_TRUSTED_PROXY ? { trustedProxy: current.ZENTRA_TRUSTED_PROXY.replace(/\/32$/, '') } : {}),
      webhooks: current.ZENTRA_GITHUB_WEBHOOKS === 'true',
      hasSavedCerts: hadCerts,
    },
  })
  if (!choice) {
    print('Nothing was changed.')
    return { ok: false, cancelled: true }
  }

  const priorState = readAddressState(etcDir)
  const newHost = choice.address
  const sameHost = newHost === currentHost
  const overlayChanges = (current.ZENTRA_CONNECTION === 'proxy') !== (choice.connection === 'proxy')
  const tlsTerminated = !['proxy', 'http'].includes(choice.connection)
  const isDualOwnIp = !sameHost
    && current.ZENTRA_CONNECTION === 'own' && isIPv4(currentHost)
    && choice.connection === 'own' && isIPv4(newHost)
  // Keep an old own-certificate IP as Caddy's default_sni when moving to a domain (domains send SNI).
  // When moving from one own IP to another, use a dual-IP cert and switch default_sni to the new IP.
  const preservedDefaultSni = !tlsTerminated || isDualOwnIp
    ? undefined
    : !sameHost && current.ZENTRA_CONNECTION === 'own' && isIPv4(currentHost)
      ? currentHost
      : sameHost && !overlayChanges && priorState?.old?.connection === 'own'
        && isIPv4(priorState.old.host) && !(choice.connection === 'own' && isIPv4(newHost))
        ? priorState.old.host
        : undefined
  const nextOwnTls = isDualOwnIp
    ? 'dual'
    : sameHost && !overlayChanges && current.ZENTRA_OWN_TLS === 'dual' && choice.connection === 'own'
      ? 'dual'
      : undefined
  const nextSettings = buildSettings({
    ...settingsToOptions(current),
    address: choice.address,
    connection: choice.connection,
    trustedProxy: choice.trustedProxy,
    webhooks: choice.webhooks ?? (choice.connection === 'auto'),
    bindAddress: choice.connection === 'proxy' ? undefined : current.ZENTRA_BIND_ADDRESS,
    defaultSni: preservedDefaultSni,
    ownTls: nextOwnTls,
  })
  const newSiteUrl = nextSettings.SITE_URL

  const certUnchanged = choice.connection !== 'files'
    || (!choice.certPem && !choice.keyPem)
    || certsEqual(certDir, choice.certPem, choice.keyPem)
  if (settingsEqual(current, nextSettings) && certUnchanged) {
    print(`Zentra is already using ${current.SITE_URL} (${connectionLabel(current.ZENTRA_CONNECTION)}). Nothing was changed.`)
    if (priorState?.pendingEndLinks) {
      print('Run  sudo zentra address --finish  to end open links and sessions from the previous change.')
    }
    return { ok: true, unchanged: true }
  }

  print('\n' + impactSummary(newSiteUrl))
  if (!automatic && !yes(await ask('  Continue? [y/N] '))) {
    print('Nothing was changed.')
    return { ok: false, cancelled: true }
  }

  // Record current state without overwriting previous-* / old-* until cutover succeeds.
  const oldCaddyPath = path.join(certDir, OLD_FILE)
  const forgottenCaddyPath = path.join(certDir, FORGOTTEN_FILE)
  const previousOldCaddy = fs.existsSync(oldCaddyPath) ? fs.readFileSync(oldCaddyPath, 'utf8') : null
  const previousForgottenCaddy = fs.existsSync(forgottenCaddyPath) ? fs.readFileSync(forgottenCaddyPath, 'utf8') : null
  const hadSavedOwnCerts = fs.existsSync(path.join(certDir, 'own-cert.pem')) && fs.existsSync(path.join(certDir, 'own-key.pem'))
  const failAndKeepOld = reason => {
    print(`The new address doesn't work yet: ${reason}. Zentra still runs at ${current.SITE_URL}. Nothing was changed.`)
    return { ok: false, reason }
  }

  const reportIncompleteRollback = (reason, errors) => {
    print(`The new address failed (${reason}), and Zentra could not finish restoring ${current.SITE_URL}: ${errors.join('; ')}.`)
    print('Check the server status with  sudo zentra status  and the container logs.')
    return { ok: false, reason, rollbackFailed: true, rollbackErrors: errors }
  }

  const nextForgotten = (priorState?.forgotten ?? []).filter(host => host !== newHost)
  const isHttpToOwnIp = !sameHost && !isDualOwnIp
    && choice.connection === 'own' && isIPv4(newHost)
    && current.ZENTRA_CONNECTION === 'http'
  const stageCandidateDefaultSni = !sameHost && !isDualOwnIp
    && choice.connection === 'own' && isIPv4(newHost)
    && !['http', 'proxy'].includes(current.ZENTRA_CONNECTION)
  const conflictingOld = !sameHost && priorState?.old?.host === newHost
  const conflictingForgotten = !sameHost && (priorState?.forgotten ?? []).includes(newHost)

  const hadSavedOldCerts = fs.existsSync(path.join(certDir, 'old-cert.pem')) && fs.existsSync(path.join(certDir, 'old-key.pem'))
  // Never reuse a staging prefix still referenced by address.json from an earlier failed promotion.
  const stageCertPrefix = priorState?.previous?.certPrefix === 'next-previous-' ? 'alt-previous-' : 'next-previous-'
  const stageOwnPrefix = priorState?.previous?.ownCertPrefix === 'saved-own-' ? 'alt-own-' : 'saved-own-'
  const runPrefixes = [stageCertPrefix, stageOwnPrefix, 'saved-old-']
  const previous = {
    settings: current,
    hadCerts,
    hadOwnCerts: hadSavedOwnCerts,
    certPrefix: hadCerts ? stageCertPrefix : null,
    ownCertPrefix: hadSavedOwnCerts ? stageOwnPrefix : null,
  }

  // Prepare isolated backup copies BEFORE activating the candidate or touching old/forgotten rules.
  let stagedDualCert = null
  try {
    if (hadCerts) {
      copyCertificateFiles({ certDir, fromPrefix: '', toPrefix: stageCertPrefix, owner })
    } else {
      removeCertificateFiles(certDir, stageCertPrefix)
    }
    if (hadSavedOldCerts) {
      copyCertificateFiles({ certDir, fromPrefix: 'old-', toPrefix: 'saved-old-', owner })
    } else {
      removeCertificateFiles(certDir, 'saved-old-')
    }
    if (hadSavedOwnCerts) {
      copyCertificateFiles({ certDir, fromPrefix: 'own-', toPrefix: stageOwnPrefix, owner })
    } else {
      removeCertificateFiles(certDir, stageOwnPrefix)
    }
    if (isDualOwnIp) {
      stagedDualCert = dualCert({ ips: [currentHost, newHost] })
    }
  } catch (error) {
    cleanupStaging(certDir, runPrefixes)
    return failAndKeepOld(error.message || 'could not back up current certificates')
  }

  // Steps 3–5: add candidate site next to old address and verify it (only when port overlay matches).
  if (!overlayChanges && !sameHost) {
    const recoverCandidate = reason => {
      const errors = []
      const run = (label, fn) => {
        try { fn() } catch (err) { errors.push(`${label}: ${err.message || 'failed'}`) }
      }
      run('remove candidate', () => cleanupCandidate(certDir))
      if (isDualOwnIp || stageCandidateDefaultSni) {
        run('restore settings', () => writeSettings(etcDir, settingsToOptions(current)))
      }
      if (isDualOwnIp) {
        run('restore own certificate', () => {
          if (hadSavedOwnCerts) {
            copyCertificateFiles({ certDir, fromPrefix: stageOwnPrefix, toPrefix: 'own-', owner })
          } else {
            removeCertificateFiles(certDir, 'own-')
          }
        })
      }
      run('clean staging backups', () => cleanupStaging(certDir, runPrefixes))
      if (conflictingOld && previousOldCaddy !== null) {
        run('restore old address rule', () => writeCaddyFile(certDir, OLD_FILE, previousOldCaddy, owner))
      }
      if (conflictingForgotten) {
        run('restore forgotten hosts rule', () => {
          if (previousForgottenCaddy !== null) {
            writeCaddyFile(certDir, FORGOTTEN_FILE, previousForgottenCaddy, owner)
          } else {
            fs.rmSync(forgottenCaddyPath, { force: true })
          }
        })
      }
      run('restartWeb', () => compose('restartWeb'))
      return errors.length ? reportIncompleteRollback(reason, errors) : failAndKeepOld(reason)
    }
    try {
      if (conflictingOld) fs.rmSync(oldCaddyPath, { force: true })
      if (conflictingForgotten) syncForgottenCaddy(certDir, nextForgotten, current.ZENTRA_CONNECTION, owner)
      if (choice.connection === 'files' && choice.certPem && choice.keyPem) {
        installCertificateFiles({ certDir, prefix: 'candidate-', certPem: choice.certPem, keyPem: choice.keyPem, owner })
      }
      if (isDualOwnIp) {
        // Install one cert covering both IPs and turn on own_tls_dual so non-SNI checks pass for both.
        installCertificateFiles({ certDir, prefix: 'own-', certPem: stagedDualCert.certPem, keyPem: stagedDualCert.keyPem, owner })
        writeSettings(etcDir, { ...settingsToOptions(current), ownTls: 'dual' })
        writeCaddyFile(certDir, CANDIDATE_FILE, buildCandidateCaddy({ address: newHost, connection: 'files', certPrefix: 'own-' }), owner)
        compose('restartWeb')
        const check = await probe({
          host: newHost, ip, bindAddress: nextSettings.ZENTRA_BIND_ADDRESS,
          connection: 'own', staging: false,
        })
        if (!check.ok) return recoverCandidate(check.reason)
      } else if (choice.connection === 'auto') {
        // Step 4: trial (staging) certificate first so failed attempts do not consume rate limits.
        writeCaddyFile(certDir, CANDIDATE_FILE, buildCandidateCaddy({ address: newHost, connection: 'auto', staging: true }), owner)
        compose('restartWeb')
        const stagingProbe = await probe({
          host: newHost, ip, bindAddress: nextSettings.ZENTRA_BIND_ADDRESS,
          connection: 'auto', staging: true,
        })
        if (!stagingProbe.ok) return recoverCandidate(stagingProbe.reason)
        // Step 4b: real certificate now that the trial certificate succeeded.
        writeCaddyFile(certDir, CANDIDATE_FILE, buildCandidateCaddy({ address: newHost, connection: 'auto', staging: false }), owner)
        compose('restartWeb')
        const prodProbe = await probe({
          host: newHost, ip, bindAddress: nextSettings.ZENTRA_BIND_ADDRESS,
          connection: 'auto', staging: false,
        })
        if (!prodProbe.ok) return recoverCandidate(prodProbe.reason)
      } else {
        if (stageCandidateDefaultSni) {
          // Temporarily point default_sni to the candidate IP so non-SNI probes receive its cert.
          writeSettings(etcDir, { ...settingsToOptions(current), defaultSni: newHost })
        }
        writeCaddyFile(certDir, CANDIDATE_FILE, buildCandidateCaddy({ address: newHost, connection: choice.connection }), owner)
        if (isHttpToOwnIp) {
          // buildSettings rejects defaultSni for HTTP, so pass a temporary web-only override during staging.
          compose('restartWeb', undefined, { candidateSni: newHost })
        } else {
          compose('restartWeb')
        }
        const check = await probe({
          host: newHost, ip, bindAddress: nextSettings.ZENTRA_BIND_ADDRESS,
          connection: choice.connection, certPem: choice.certPem, staging: false,
        })
        if (!check.ok) return recoverCandidate(check.reason)
      }
    } catch (error) {
      return recoverCandidate(error.message || 'could not start the new address')
    }
  }

  // Steps 6–7: cut over, restart API/jobs/web, and re-test (backups are already prepared above).
  let oldInfo = null
  try {
    const hasOldCerts = !sameHost && current.ZENTRA_CONNECTION === 'files' && hadCerts
    if (hasOldCerts) {
      copyCertificateFiles({ certDir, fromPrefix: stageCertPrefix, toPrefix: 'old-', owner })
    } else if (!sameHost) {
      removeCertificateFiles(certDir, 'old-')
    }
    if (choice.connection === 'files' && choice.certPem && choice.keyPem) {
      installCertificateFiles({ certDir, prefix: '', certPem: choice.certPem, keyPem: choice.keyPem, owner })
    }
    const retainDualOnSameHost = sameHost && !overlayChanges && choice.connection === 'own'
      && (Boolean(priorState?.old?.hasDualCert) || current.ZENTRA_OWN_TLS === 'dual')
    if (isDualOwnIp && stagedDualCert) {
      installCertificateFiles({ certDir, prefix: 'own-', certPem: stagedDualCert.certPem, keyPem: stagedDualCert.keyPem, owner })
    } else if (!nextOwnTls && !retainDualOnSameHost) {
      removeCertificateFiles(certDir, 'own-')
    }
    writeSettings(etcDir, settingsToOptions(nextSettings))
    cleanupCandidate(certDir)
    if (!sameHost) {
      writeCaddyFile(certDir, OLD_FILE, buildOldAddressCaddy({
        oldSettings: current,
        newSiteUrl,
        newConnection: choice.connection,
        ...(isDualOwnIp ? { dualCertPrefix: 'own-' } : {}),
      }), owner)
      oldInfo = {
        siteUrl: current.SITE_URL,
        host: currentHost,
        connection: current.ZENTRA_CONNECTION,
        hasOldCerts,
        hasDualCert: isDualOwnIp,
      }
    } else if (priorState?.old && !overlayChanges) {
      // Rebuild retained old.caddy so scheme changes update both redirect and 410 body.
      // Drop dualCertPrefix when switching off own TLS so old.caddy never points to removed files.
      writeCaddyFile(certDir, OLD_FILE, buildOldAddressCaddy({
        oldSettings: { SITE_URL: priorState.old.siteUrl, ZENTRA_CONNECTION: priorState.old.connection },
        newSiteUrl,
        newConnection: choice.connection,
        ...(retainDualOnSameHost ? { dualCertPrefix: 'own-' } : {}),
      }), owner)
      oldInfo = { ...priorState.old, hasDualCert: retainDualOnSameHost }
    } else {
      fs.rmSync(oldCaddyPath, { force: true })
      removeCertificateFiles(certDir, 'old-')
    }
    syncForgottenCaddy(certDir, nextForgotten, choice.connection, owner)
    compose('restartApi')
    compose('restartJobs')
    compose('restartWeb')

    const finalProbe = await probe({
      host: newHost, ip, bindAddress: nextSettings.ZENTRA_BIND_ADDRESS,
      connection: choice.connection, certPem: choice.certPem, staging: false,
    })
    if (!finalProbe.ok) {
      const rollback = attemptRollback({
        etcDir, certDir, previous, hadSavedOldCerts, hadSavedOwnCerts,
        previousOldCaddy, previousForgottenCaddy, stageCertPrefix, stageOwnPrefix, runPrefixes, owner, compose,
      })
      return rollback.ok
        ? failAndKeepOld(finalProbe.reason)
        : reportIncompleteRollback(finalProbe.reason, rollback.errors)
    }

    // Persist recoverable undo/old/pending state BEFORE overwriting previous-* backups.
    writeAddressState(etcDir, { previous, old: oldInfo, forgotten: nextForgotten, pendingEndLinks: true })
  } catch (error) {
    const reason = error.message || 'could not apply the new address'
    const rollback = attemptRollback({
      etcDir, certDir, previous, hadSavedOldCerts, hadSavedOwnCerts,
      previousOldCaddy, previousForgottenCaddy, stageCertPrefix, stageOwnPrefix, runPrefixes, owner, compose,
    })
    return rollback.ok
      ? failAndKeepOld(reason)
      : reportIncompleteRollback(reason, rollback.errors)
  }

  // Promote staged undo certs only after address.json is durably written.
  // Keep previous pointing at stageCertPrefix / stageOwnPrefix until promotion finishes cleanly.
  let committedPrevious = previous
  let promotionFailed = false
  try {
    if (hadCerts) {
      copyCertificateFiles({ certDir, fromPrefix: stageCertPrefix, toPrefix: 'previous-', owner })
    } else {
      removeCertificateFiles(certDir, 'previous-')
    }
    if (hadSavedOwnCerts) {
      copyCertificateFiles({ certDir, fromPrefix: stageOwnPrefix, toPrefix: 'previous-own-', owner })
    } else {
      removeCertificateFiles(certDir, 'previous-own-')
    }
    const promotedPrevious = {
      ...previous,
      certPrefix: hadCerts ? 'previous-' : null,
      ownCertPrefix: hadSavedOwnCerts ? 'previous-own-' : null,
    }
    writeAddressState(etcDir, { previous: promotedPrevious, old: oldInfo, forgotten: nextForgotten, pendingEndLinks: true })
    committedPrevious = promotedPrevious
    cleanupStaging(certDir)
  } catch (error) {
    promotionFailed = true
    print(`Warning: could not update the saved undo certificates (${error.message || 'failed'}). Keeping the staged backup files.`)
  }

  // Step 8: end all open links and sessions and cancel waiting emails with old links.
  let pendingEndLinks = false
  try {
    compose('endLinks')
    writeAddressState(etcDir, { previous: committedPrevious, old: oldInfo, forgotten: nextForgotten, pendingEndLinks: false })
  } catch {
    pendingEndLinks = true
    print(`Zentra now runs at ${newSiteUrl}, but open links and sessions could not be ended yet.`)
    print('Run  sudo zentra address --finish  to try that step again.')
  }

  if (!pendingEndLinks) {
    print(`Zentra now runs at ${newSiteUrl}.`)
  }
  if (current.ZENTRA_CONNECTION === 'http' && choice.connection !== 'http') {
    print('Anyone who used Zentra over http should change their password.')
  }
  print('\n' + githubAppSummary(newSiteUrl, nextSettings.ZENTRA_GITHUB_WEBHOOKS === 'true'))
  if (oldInfo) {
    print('\nTo stop serving the old address later:  sudo zentra address --forget-old')
  }
  print('To go back to the previous address:     sudo zentra address --undo')
  return { ok: true, siteUrl: newSiteUrl, pendingEndLinks, ...(promotionFailed ? { promotionFailed: true } : {}) }
}

export async function forgetOldAddress({ etcDir, print, compose, owner = API_IDS }) {
  const state = readAddressState(etcDir)
  if (!state?.old) {
    print('There is no old address to forget.')
    return { ok: true, removed: false }
  }
  const certDir = path.join(etcDir, 'certs')
  fs.rmSync(path.join(certDir, OLD_FILE), { force: true })
  removeCertificateFiles(certDir, 'old-')
  removeCertificateFiles(certDir, 'own-')
  const current = readSettings(etcDir)
  let nextForgotten = state.forgotten ?? []
  if (current) {
    const options = settingsToOptions(current)
    if (options.defaultSni !== undefined || options.ownTls !== undefined) {
      writeSettings(etcDir, { ...options, defaultSni: undefined, ownTls: undefined })
    }
    if (['http', 'proxy'].includes(current.ZENTRA_CONNECTION)) {
      nextForgotten = [...new Set([...nextForgotten, state.old.host])]
      syncForgottenCaddy(certDir, nextForgotten, current.ZENTRA_CONNECTION, owner)
    }
  }
  // Commit state.old = null only after web restarts cleanly so failures stay retryable.
  compose('restartWeb')
  writeAddressState(etcDir, { ...state, old: null, forgotten: nextForgotten })
  print(`The old address ${state.old.siteUrl} is no longer served.`)
  return { ok: true, removed: true }
}

export async function undoAddress({ etcDir, ip, print, compose, probe = probeAddress, owner = API_IDS }) {
  const state = readAddressState(etcDir)
  if (!state?.previous) {
    fail('address', 'There is no previous address to go back to.')
  }
  const certDir = path.join(etcDir, 'certs')
  const { settings, hadCerts, hadOwnCerts, certPrefix, ownCertPrefix } = state.previous
  const prevHost = new URL(settings.SITE_URL).hostname
  const nextForgotten = (state.forgotten ?? []).filter(host => host !== prevHost)
  const effectiveCertPrefix = certPrefix ?? 'previous-'
  const effectiveOwnPrefix = ownCertPrefix ?? 'previous-own-'
  if (hadCerts && (!fs.existsSync(path.join(certDir, `${effectiveCertPrefix}cert.pem`))
    || !fs.existsSync(path.join(certDir, `${effectiveCertPrefix}key.pem`)))) {
    fail('address', 'The saved certificate backup for the previous address is missing.')
  }
  const hasPreviousOwn = Boolean(hadOwnCerts)
    && fs.existsSync(path.join(certDir, `${effectiveOwnPrefix}cert.pem`))
    && fs.existsSync(path.join(certDir, `${effectiveOwnPrefix}key.pem`))
  const restoredOptions = settingsToOptions(settings)
  // Discard any old-IP default_sni fallback when removing old.caddy; own-IP keeps its own host default.
  restoredOptions.defaultSni = undefined
  // Restore the dual-IP cert when previous settings reference it; otherwise fall back to internal TLS.
  if (restoredOptions.ownTls === 'dual' && !hasPreviousOwn) {
    restoredOptions.ownTls = undefined
  }
  writeSettings(etcDir, restoredOptions)
  if (hadCerts) {
    copyCertificateFiles({ certDir, fromPrefix: effectiveCertPrefix, toPrefix: '', owner })
  } else {
    removeCertificateFiles(certDir, '')
  }
  if (restoredOptions.ownTls === 'dual' && hasPreviousOwn) {
    copyCertificateFiles({ certDir, fromPrefix: effectiveOwnPrefix, toPrefix: 'own-', owner })
  } else {
    removeCertificateFiles(certDir, 'own-')
  }
  fs.rmSync(path.join(certDir, OLD_FILE), { force: true })
  removeCertificateFiles(certDir, 'old-')
  syncForgottenCaddy(certDir, nextForgotten, settings.ZENTRA_CONNECTION, owner)
  cleanupCandidate(certDir)
  // Keep referenced backup/staging files until restarts and state commit succeed so retries work.
  compose('restartApi')
  compose('restartJobs')
  compose('restartWeb')
  const certPem = hadCerts && fs.existsSync(path.join(certDir, 'cert.pem'))
    ? fs.readFileSync(path.join(certDir, 'cert.pem'), 'utf8')
    : undefined
  const check = await probe({
    host: prevHost, ip, bindAddress: settings.ZENTRA_BIND_ADDRESS,
    connection: settings.ZENTRA_CONNECTION, certPem, staging: false,
  })
  writeAddressState(etcDir, { previous: null, old: null, forgotten: nextForgotten, pendingEndLinks: state.pendingEndLinks })
  removeCertificateFiles(certDir, 'previous-own-')
  cleanupStaging(certDir)
  print(`Zentra is back at ${settings.SITE_URL}. Ended links and sessions stay ended.`)
  if (!check.ok) {
    print(`Warning: ${settings.SITE_URL} did not answer the check (${check.reason}).`)
  }
  print('\n' + githubAppSummary(settings.SITE_URL, settings.ZENTRA_GITHUB_WEBHOOKS === 'true'))
  return { ok: true, siteUrl: settings.SITE_URL }
}

export async function finishAddress({ etcDir, print, compose }) {
  const state = readAddressState(etcDir)
  if (!state?.pendingEndLinks) {
    print('All open links and sessions are already ended.')
    return { ok: true, finished: false }
  }
  compose('endLinks')
  writeAddressState(etcDir, { ...state, pendingEndLinks: false })
  print('Open links and sessions were ended, and waiting emails with old links were cancelled.')
  return { ok: true, finished: true }
}
