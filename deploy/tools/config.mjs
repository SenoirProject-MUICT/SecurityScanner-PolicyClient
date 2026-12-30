import { createHmac, randomBytes } from 'node:crypto'
import { isIPv4 } from 'node:net'
import path from 'node:path'
import { checkFormat, fail, parseRelease, readFile } from './release.mjs'
import { API_IDS, prepareDirectory, prepareUpdateDir, writeAtomic } from './state.mjs'

function badAddress() {
  fail('bad-address', "That isn't a full address. Use a domain like zentra.company.com, or an IP address.")
}

export function parseAddress(input) {
  if (typeof input !== 'string' || !/^(?:https?:\/\/)?[a-z0-9.-]+\/?$/i.test(input)) badAddress()
  const host = input.toLowerCase().replace(/^https?:\/\//, '').replace(/\/$/, '')
  const isIp = isIPv4(host)
  if (host === 'localhost' || host.endsWith('.localhost') || (isIp && host.startsWith('127.'))) {
    fail('bad-address', 'Other computers can\'t open "localhost". Use this server\'s IP address or a domain.')
  }
  if (isIp) {
    if (host.startsWith('0.') || Number(host.split('.')[0]) >= 224) badAddress()
  } else {
    const labels = host.split('.')
    if (host.length > 253 || labels.length < 2 || !/^[a-z]/.test(labels.at(-1))
      || !labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) badAddress()
    if (!URL.canParse('https://' + host) || new URL('https://' + host).hostname !== host) badAddress()
  }
  return { host, isIp }
}

export function isPublicIp(ip) {
  if (!isIPv4(ip)) badAddress()
  const [a, b] = ip.split('.').map(Number)
  return !(a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
    || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254))
}

function ipv4Number(ip) {
  if (!isIPv4(ip) || ip.startsWith('0.') || parseInt(ip, 10) >= 224) fail('bad-setting')
  return ip.split('.').reduce((value, octet) => value * 256 + Number(octet), 0)
}

function network(cidr) {
  const match = typeof cidr === 'string' && /^([0-9.]+)\/([1-9]|[12][0-9]|3[0-2])$/.exec(cidr)
  if (!match) fail('bad-setting')
  const first = ipv4Number(match[1])
  const size = 2 ** (32 - Number(match[2]))
  if (first % size) fail('bad-setting')
  return { first, last: first + size - 1 }
}

function networkSettings(appSubnet, appRange, webIp) {
  if ([appSubnet, appRange, webIp].every(value => value === undefined)) return {}
  const subnet = network(appSubnet)
  const range = network(appRange)
  const web = ipv4Number(webIp)
  // Docker reserves the first host for its gateway. The API trusts only the static web IP.
  if (range.first < subnet.first || range.last > subnet.last
    || web <= subnet.first + 1 || web >= subnet.last || (web >= range.first && web <= range.last)) fail('bad-setting')
  return { ZENTRA_APP_SUBNET: appSubnet, ZENTRA_APP_RANGE: appRange, ZENTRA_WEB_IP: webIp }
}

export function buildSettings({ address, connection, trustedProxy, webhooks = connection === 'auto',
  bindAddress, appSubnet, appRange, webIp, defaultSni, ownTls, updateCheck, localPort, ...extra }) {
  // A Mac or Windows install: plain HTTP on localhost, published only on this computer.
  const local = localPort !== undefined
  if (local && (address !== 'localhost' || connection !== 'http' || !Number.isInteger(localPort)
    || localPort < 1024 || localPort > 65535 || webhooks !== false || bindAddress !== undefined
    || defaultSni !== undefined || ownTls !== undefined || trustedProxy !== undefined
    || [appSubnet, appRange, webIp].some(value => value !== undefined))) fail('bad-setting')
  const { host, isIp } = local ? { host: 'localhost', isIp: false } : parseAddress(address)
  const proxy = connection === 'proxy'
  const http = connection === 'http'
  if (Object.keys(extra).length || !(local ? ['http'] : isIp ? ['own', 'http'] : ['auto', 'own', 'files', 'proxy']).includes(connection)
    || (http && !local && isPublicIp(host)) || typeof webhooks !== 'boolean'
    || (updateCheck !== undefined && typeof updateCheck !== 'boolean')
    || (webhooks && ['own', 'http'].includes(connection))
    || (proxy ? !isIPv4(trustedProxy) || trustedProxy.startsWith('0.') || parseInt(trustedProxy, 10) >= 224
      : trustedProxy !== undefined)) fail('bad-setting')
  if (bindAddress !== undefined) {
    if (proxy) fail('bad-setting')
    ipv4Number(bindAddress)
  }
  if (defaultSni !== undefined) {
    if (proxy || http) fail('bad-setting')
    const parsedSni = parseAddress(defaultSni)
    if (!parsedSni.isIp) fail('bad-setting')
  }
  if (ownTls !== undefined && (connection !== 'own' || ownTls !== 'dual')) fail('bad-setting')
  const effectiveSni = defaultSni ?? (connection === 'own' ? host : undefined)
  const site = (http ? 'http://' : 'https://') + host + (local ? ':' + localPort : '')
  return {
    SITE_URL: site,
    ...(bindAddress && { ZENTRA_BIND_ADDRESS: bindAddress }),
    ...networkSettings(appSubnet, appRange, webIp),
    ZENTRA_CONNECTION: connection,
    ZENTRA_SITE_ADDRESS: http || proxy ? ':8080' : site,
    ZENTRA_GITHUB_WEBHOOKS: String(webhooks),
    ...(updateCheck !== undefined && { ZENTRA_UPDATE_CHECK: String(updateCheck) }),
    ...(effectiveSni && { ZENTRA_DEFAULT_SNI: effectiveSni }),
    ...(ownTls && { ZENTRA_OWN_TLS: ownTls }),
    ...(proxy && { ZENTRA_TRUSTED_PROXY: trustedProxy + '/32' }),
    ...(local && { ZENTRA_LOCAL_PORT: String(localPort) }),
  }
}

export function prepareFolders({ etc, update }, owner = API_IDS) {
  prepareDirectory(etc, 0o700)
  prepareDirectory(path.join(etc, 'certs'), 0o750, { uid: process.getuid(), gid: owner.gid })
  prepareUpdateDir(update, owner)
}

const lines = obj => Object.entries(obj).map(([key, value]) => key + '=' + value + '\n').join('')
const header = 'ZENTRA_FORMAT=1\n'

function readEnv(file, code) {
  const bytes = readFile(file, 32768, code, { privateFile: code === 'bad-secrets' })
  if (!bytes) return null
  const text = bytes.toString()
  const format = /^ZENTRA_FORMAT=(\d+)\n/.exec(text)
  checkFormat(Number(format?.[1]), code)
  if (!text.startsWith(header) || !text.endsWith('\n')) fail(code)
  const values = Object.create(null)
  for (const line of text.slice(header.length, -1).split('\n')) {
    const pair = /^([A-Z_]+)=([a-zA-Z0-9_./:-]+)$/.exec(line)
    if (!pair || Object.hasOwn(values, pair[1])) fail(code)
    values[pair[1]] = pair[2]
  }
  return values
}

export function readSettings(dir) {
  const data = readEnv(path.join(dir, 'settings.env'), 'bad-setting')
  if (!data) return null
  const siteHost = data.SITE_URL ? (() => { try { return new URL(data.SITE_URL).hostname } catch { return null } })() : null
  const defaultSni = data.ZENTRA_DEFAULT_SNI
    && (data.ZENTRA_CONNECTION !== 'own' || data.ZENTRA_DEFAULT_SNI !== siteHost)
    ? data.ZENTRA_DEFAULT_SNI
    : undefined
  const expected = buildSettings({
    bindAddress: data.ZENTRA_BIND_ADDRESS, appSubnet: data.ZENTRA_APP_SUBNET,
    appRange: data.ZENTRA_APP_RANGE, webIp: data.ZENTRA_WEB_IP,
    address: data.ZENTRA_LOCAL_PORT ? 'localhost' : data.SITE_URL, connection: data.ZENTRA_CONNECTION,
    localPort: data.ZENTRA_LOCAL_PORT === undefined ? undefined : Number(data.ZENTRA_LOCAL_PORT),
    trustedProxy: data.ZENTRA_TRUSTED_PROXY?.replace(/\/32$/, ''),
    webhooks: data.ZENTRA_GITHUB_WEBHOOKS === 'true',
    updateCheck: data.ZENTRA_UPDATE_CHECK === 'true' ? true : (data.ZENTRA_UPDATE_CHECK === 'false' ? false : undefined),
    defaultSni,
    ownTls: data.ZENTRA_OWN_TLS,
  })
  if (Object.keys(expected).length !== Object.keys(data).length
    || Object.entries(expected).some(([key, value]) => data[key] !== value)) fail('bad-setting')
  return expected
}

export function writeSettings(dir, options) {
  readSettings(dir)
  writeAtomic(path.join(dir, 'settings.env'), header + lines(buildSettings(options)))
}

const randomKeys = ['DB_PASSWORD', 'AUTH_DB_PASSWORD', 'STORAGE_DB_PASSWORD', 'REST_DB_PASSWORD',
  'JWT_SECRET', 'JOIN_CODE_ENCRYPTION_KEY', 'EMAIL_ENCRYPTION_KEY']
const roles = { ANON_KEY: 'anon', SERVICE_ROLE_KEY: 'service_role' }
const encode = obj => Buffer.from(JSON.stringify(obj)).toString('base64url')

function token(secret, role, iat) {
  const claims = { role, iss: 'supabase', iat, exp: iat + 10 * 365 * 86400 }
  const data = encode({ alg: 'HS256', typ: 'JWT' }) + '.' + encode(claims)
  return data + '.' + createHmac('sha256', secret).update(data).digest('base64url')
}

export function readSecrets(dir) {
  const data = readEnv(path.join(dir, 'secrets.env'), 'bad-secrets')
  if (!data) return null
  for (const [key, value] of Object.entries(data)) {
    if (randomKeys.includes(key)) {
      if (!/^[0-9a-f]{64}$/.test(value)) fail('bad-secrets')
    } else {
      if (!Object.hasOwn(roles, key) || !data.JWT_SECRET) fail('bad-secrets')
      let iat
      try { iat = JSON.parse(Buffer.from(value.split('.')[1], 'base64url')).iat } catch { fail('bad-secrets') }
      if (!Number.isSafeInteger(iat) || token(data.JWT_SECRET, roles[key], iat) !== value) fail('bad-secrets')
    }
  }
  return data
}

// Caller holds the server lock for the whole operation.
export function ensureSecrets(dir) {
  const existing = readSecrets(dir)
  const added = {}
  for (const key of randomKeys) {
    if (!existing?.[key]) added[key] = randomBytes(32).toString('hex')
  }
  for (const [key, role] of Object.entries(roles)) {
    if (!existing?.[key]) added[key] = token(existing?.JWT_SECRET ?? added.JWT_SECRET, role, Math.floor(Date.now() / 1000))
  }
  if (Object.keys(added).length) {
    writeAtomic(path.join(dir, 'secrets.env'), header + lines(existing ?? {}) + lines(added), { keep: !existing })
  }
  return Object.keys(added)
}

export function complete(secrets) {
  return secrets && [...randomKeys, ...Object.keys(roles)].every(key => secrets[key])
}

export function writeImages(dir, release) {
  const { images } = parseRelease(JSON.stringify(release))
  writeAtomic(path.join(dir, 'images.env'), lines({
    ZENTRA_WEB_IMAGE: images.web, ZENTRA_API_IMAGE: images.api, ZENTRA_MIGRATE_IMAGE: images.migrate,
  }))
}
