// `pnpm start`: install what is missing, start local Supabase, write missing settings into the .env
// files, apply pending migrations, then run the API and the web client. Safe to run every time.
// An apps/backend/.env that points at a hosted Supabase is respected: the database is never touched.
// `--lan` also serves the web client and API to this network; the database stays on this computer.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { connect, isIPv4 } from 'node:net'
import { networkInterfaces } from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { backend, checkDocker, client, fail, isWindows, root, runSupabase, venvPython } from './lib.mjs'

const { values: options } = parseArgs({ options: { 'setup-only': { type: 'boolean' }, lan: { type: 'boolean' }, 'lan-ip': { type: 'string' }, help: { type: 'boolean' } } })
if (options.help) {
  console.log(`Usage: pnpm start [options]

  --lan           Also serve the web client and API to your network, for phones and other computers
  --lan-ip <ip>   Like --lan, using this address of this computer
  --setup-only    Install, configure and start the database, but do not run the API and web client`)
  process.exit(0)
}
const addresses = lanAddresses()
const lanIp = options['lan-ip'] ?? (options.lan ? addresses[0] : undefined)
if (options.lan && !lanIp) fail('No network address was found. Connect to Wi-Fi or Ethernet, or pass --lan-ip <ip>.')
if (lanIp && !isIPv4(lanIp)) fail(`--lan-ip needs an IPv4 address such as 192.168.1.20, not "${lanIp}".`)

const [major, minor] = process.versions.node.split('.').map(Number)
if (major < 22 || (major === 22 && minor < 12)) fail(`Node.js 22.12 or newer is required; this is ${process.versions.node}.`)

step('Installing dependencies')
pnpmInstall()
if (spawnSync(process.execPath, [path.join(root, 'scripts', 'install-backend.mjs'), '--if-needed'], { stdio: 'inherit' }).status !== 0) process.exit(1)

const backendEnv = path.join(backend, '.env')
const clientEnv = path.join(client, '.env')
// The same precedence the apps use: the shell wins over the files, later files win over earlier ones.
const backendValue = settingReader([backendEnv])
const clientValue = settingReader(['.env', '.env.local', '.env.development', '.env.development.local'].map((name) => path.join(client, name)))

const appUrl = backendValue('POLICYDESK_APP_BASE_URL') || 'http://localhost:5173'
const apiBaseUrl = clientValue('VITE_API_BASE_URL') || 'http://localhost:8000/api/v1'
// The API listens on IPv4, which browsers also reach through "localhost".
const api = { host: '127.0.0.1', port: localPort(apiBaseUrl, 8000) }
const web = { host: isLocalUrl(appUrl) && new URL(appUrl).hostname === '127.0.0.1' ? '127.0.0.1' : 'localhost', port: localPort(appUrl, 5173) }

const supabaseUrl = backendValue('POLICYDESK_SUPABASE_URL')
const hosted = Boolean(supabaseUrl) && !isLocalUrl(supabaseUrl)
let mailUrl = ''

if (hosted) {
  step(`Using the Supabase project in apps/backend/.env (${new URL(supabaseUrl).host})`)
  console.log('  Docker is not needed, and the database is not changed. To apply migrations, see docs/supabase-setup.md.')
  for (const key of ['POLICYDESK_SUPABASE_ANON_KEY', 'POLICYDESK_SUPABASE_SERVICE_ROLE_KEY']) {
    if (!backendValue(key)) console.warn(`  Warning: ${key} is not set, so sign-in will not work.`)
  }
} else {
  await startDatabase()
}

writeSettings(clientEnv, path.join(client, '.env.example'), { VITE_DATA_MODE: 'production', VITE_API_BASE_URL: apiBaseUrl })
if (clientValue('VITE_DATA_MODE') === 'mock') {
  console.warn('  Warning: VITE_DATA_MODE=mock, so the web client uses sample data in the browser and ignores the API.')
}

if (options['setup-only']) {
  console.log('\nSetup is done. Run "pnpm start" to run the application.')
  process.exit(0)
}

await runApplication()

async function startDatabase() {
  checkDocker()
  const database = databaseConfig()
  await checkDatabasePorts(database)
  step('Starting local Supabase')
  console.log('  The first start downloads about 1.5 GB of Docker images and can take several minutes.')
  // Only what Policy Desk uses: Postgres, Auth, the REST gateway and the test mailbox.
  const unused = 'realtime,storage-api,imgproxy,postgres-meta,studio,edge-runtime,logflare,vector,supavisor'
  const started = await runSupabase(['start', '--exclude', unused, ...loopbackNetwork(database.projectId)], { progress: 'still starting' })
  if (!started.ok) fail(`Local Supabase did not start:\n${started.output}\n\nSee "Troubleshooting" in README.md.`)

  const status = await runSupabase(['status', '--output', 'env'])
  const stack = parseEnv(status.stdout)
  if (!status.ok || !stack.API_URL || !stack.ANON_KEY || !stack.SERVICE_ROLE_KEY) {
    fail(`Could not read the local Supabase settings from "supabase status":\n${status.output}`)
  }
  mailUrl = stack.MAILPIT_URL || stack.INBUCKET_URL || ''
  await warnIfDatabaseExposed(database)

  writeSettings(backendEnv, path.join(backend, '.env.example'), {
    POLICYDESK_CORS_ORIGINS: JSON.stringify([new URL(appUrl).origin]),
    POLICYDESK_SUPABASE_URL: stack.API_URL,
    POLICYDESK_SUPABASE_ANON_KEY: stack.ANON_KEY,
    POLICYDESK_SUPABASE_SERVICE_ROLE_KEY: stack.SERVICE_ROLE_KEY,
    POLICYDESK_APP_BASE_URL: appUrl,
  })

  // Existing values are never replaced, so say so when they do not belong to this local stack.
  const expected = {
    POLICYDESK_SUPABASE_URL: [stack.API_URL],
    POLICYDESK_SUPABASE_ANON_KEY: [stack.ANON_KEY, stack.PUBLISHABLE_KEY],
    POLICYDESK_SUPABASE_SERVICE_ROLE_KEY: [stack.SERVICE_ROLE_KEY, stack.SECRET_KEY],
  }
  const port = (url) => new URL(url).port
  for (const [key, values] of Object.entries(expected)) {
    const current = backendValue(key)
    const matches = key === 'POLICYDESK_SUPABASE_URL' ? port(current) === port(stack.API_URL) : values.includes(current)
    if (!matches) console.warn(`  Warning: ${key} does not match the running local Supabase. Delete that line from apps/backend/.env and run "pnpm start" again.`)
  }

  step('Applying pending database migrations')
  const migrated = await runSupabase(['migration', 'up', '--local'], { progress: 'still migrating' })
  if (!migrated.ok) fail(`Migrations failed:\n${migrated.output}`)
}

function databaseConfig() {
  const config = readFileSync(path.join(backend, 'supabase', 'config.toml'), 'utf8')
  const ports = ['api', 'db', 'local_smtp']
    .map((section) => ({ section, port: new RegExp(`^\\[${section}\\][^\\[]*?^port\\s*=\\s*(\\d+)`, 'm').exec(config)?.[1] }))
    .filter(({ port }) => port)
  return { projectId: /^project_id\s*=\s*"([^"]+)"/m.exec(config)?.[1], ports }
}

// Docker does not always refuse a taken port; Supabase then fails much later with an unrelated error.
async function checkDatabasePorts({ projectId, ports }) {
  const running = spawnSync('docker', ['ps', '--quiet', '--filter', `label=com.supabase.cli.project=${projectId}`], { encoding: 'utf8' })
  if (running.stdout.trim()) return
  for (const { section, port } of ports) {
    if (await isListening(port)) {
      fail(`Port ${port} ([${section}] in apps/backend/supabase/config.toml) is already in use, often by another Supabase project.\nSee "Ports already in use" in README.md.`)
    }
  }
}

// Local Supabase has well-known keys, and Docker publishes ports to the whole network by default.
// A network that binds to 127.0.0.1 keeps the database reachable from this computer only.
function loopbackNetwork(projectId) {
  const name = `supabase_loopback_${projectId}`
  const docker = (...args) => spawnSync('docker', ['network', ...args], { stdio: 'ignore' }).status === 0
  if (docker('inspect', name) || docker('create', '--opt', 'com.docker.network.bridge.host_binding_ipv4=127.0.0.1', name)) return ['--network-id', name]
  console.warn('  Warning: could not create a private Docker network for Supabase.')
  return []
}

async function warnIfDatabaseExposed({ ports }) {
  for (const { port } of ports) {
    if (addresses.length && await isListening(port, addresses)) {
      console.warn(`  Warning: local Supabase (port ${port}) can be reached from your network. Run "pnpm stop", then "pnpm start" again.\n  If this warning stays, block ports ${ports.map((item) => item.port).join(', ')} in your firewall.`)
      return
    }
  }
}

async function runApplication() {
  for (const [label, address, setting] of [
    ['API', api, 'VITE_API_BASE_URL in apps/client/.env'],
    ['web client', web, 'POLICYDESK_APP_BASE_URL and POLICYDESK_CORS_ORIGINS in apps/backend/.env'],
  ]) {
    if (await isListening(address.port, ['127.0.0.1', '::1', ...(lanIp ? [lanIp] : [])])) {
      fail(`Port ${address.port} (${label}) is already in use. Stop what is using it, or change the port in ${setting}.`)
    }
  }
  const origins = backendValue('POLICYDESK_CORS_ORIGINS')
  if (origins && !origins.includes(new URL(appUrl).origin)) {
    console.warn(`  Warning: POLICYDESK_CORS_ORIGINS does not include ${new URL(appUrl).origin}, so the browser will block API calls.`)
  }

  const vite = path.join(client, 'node_modules', 'vite', 'bin', 'vite.js')
  let webArgs = ['--host', web.host]
  let apiHost = api.host
  let apiEnv = process.env
  if (lanIp) {
    // Overrides for this run only; the .env files are left as they are.
    const lanOrigin = `http://${lanIp}:${web.port}`
    apiEnv = {
      ...process.env,
      POLICYDESK_APP_BASE_URL: lanOrigin,
      POLICYDESK_CORS_ORIGINS: JSON.stringify([...new Set([lanOrigin, new URL(appUrl).origin])]),
    }
    apiHost = '0.0.0.0'
    // A built copy, not the Vite dev server, which would offer project files to everyone on the network.
    step('Building the web client for your network')
    const outDir = path.join('node_modules', '.policydesk-lan')
    const built = spawnSync(process.execPath, [vite, 'build', '--outDir', outDir, '--emptyOutDir', '--logLevel', 'warn'], {
      cwd: client, stdio: 'inherit', env: { ...process.env, VITE_API_BASE_URL: `http://${lanIp}:${api.port}/api/v1` },
    })
    if (built.status !== 0) fail('Building the web client failed. See the messages above.')
    webArgs = ['preview', '--outDir', outDir, '--host', '0.0.0.0']
  }

  step('Starting the API and the web client (Ctrl+C to stop)')
  const children = [
    spawn(venvPython, ['-m', 'uvicorn', 'policydesk_api.main:app', '--app-dir', 'src', '--reload', '--reload-dir', 'src', '--host', apiHost, '--port', api.port], { cwd: backend, stdio: 'inherit', env: apiEnv }),
    spawn(process.execPath, [vite, ...webArgs, '--port', web.port, '--strictPort', '--clearScreen', 'false'], { cwd: client, stdio: 'inherit' }),
  ]

  let stopping = false
  let running = children.length
  const stop = (code) => {
    if (stopping) return
    stopping = true
    process.exitCode = code
    for (const child of children) {
      if (child.exitCode !== null || !child.pid) continue
      // Windows has no signals; end the whole tree so the reload worker does not keep the port.
      if (isWindows) spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' })
      else child.kill('SIGTERM')
    }
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => stop(0))
  for (const child of children) {
    child.on('error', (error) => { console.error(error.message); stop(1) })
    child.on('close', () => {
      stop(1)
      running -= 1
      if (running === 0 && !hosted) console.log('\nThe application stopped. Local Supabase is still running; "pnpm stop" stops it and keeps your data.')
    })
  }

  for (let attempt = 0; attempt < 120 && !stopping; attempt += 1) {
    // The web port is probed on both loopback addresses: "localhost" can resolve differently for Vite and for Node's fetch.
    if (await responds(`http://127.0.0.1:${api.port}/openapi.json`) && await isListening(web.port)) {
      const open = lanIp ? `http://${lanIp}:${web.port}` : appUrl
      console.log(`\n  Policy Desk is ready:  ${open}\n  API documentation:     ${new URL('/docs', lanIp ? `http://${lanIp}:${api.port}` : apiBaseUrl)}${mailUrl ? `\n  Local test mailbox:    ${mailUrl}` : ''}\n`)
      if (lanIp) {
        const others = addresses.filter((address) => address !== lanIp)
        console.log(`  Open ${open} on a phone or computer on the same Wi-Fi.
  Anyone on this network can reach it, over unencrypted HTTP. Use only a network you trust.
  If your computer asks whether Node or Python may accept incoming connections, allow it.
  Connect GitHub from this computer with plain "pnpm start".${others.length ? `\n  Not reachable? Try another address of this computer: --lan-ip ${others.join(' or ')}` : ''}\n`)
      }
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  if (!stopping) console.warn('\n  The application has not answered yet. Check the messages above.')
}

function step(message) {
  console.log(`\n▸ ${message}`)
}

function pnpmInstall() {
  // Set by pnpm when it runs this script; using it avoids needing a shell to find pnpm.cmd on Windows.
  const pnpm = process.env.npm_execpath
  const result = !pnpm ? spawnSync('pnpm install', { cwd: root, stdio: 'inherit', shell: true })
    : /\.[cm]?js$/.test(pnpm) ? spawnSync(process.execPath, [pnpm, 'install'], { cwd: root, stdio: 'inherit' })
    : spawnSync(pnpm, ['install'], { cwd: root, stdio: 'inherit', shell: isWindows })
  if (result.status !== 0) fail('"pnpm install" failed. See the messages above.')
}

function parseEnv(text) {
  const values = {}
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=\s*(.*)$/.exec(line)
    if (!match) continue
    const quoted = /^(["'])(.*?)\1/.exec(match[2])
    values[match[1]] = quoted ? quoted[2] : match[2].replace(/(^|\s+)#.*$/, '').trim()
  }
  return values
}

// Placeholders copied from .env.example count as not set.
function isSet(value) {
  return Boolean(value) && !/your-(project|supabase|publishable|service)/.test(value)
}

function settingReader(files) {
  return (key) => {
    let value = ''
    for (const file of files) {
      if (existsSync(file)) value = parseEnv(readFileSync(file, 'utf8'))[key] ?? value
    }
    value = process.env[key] ?? value
    return isSet(value) ? value : ''
  }
}

// Adds the settings that are missing. A value that is already there is never changed, and values are never printed.
function writeSettings(file, example, settings) {
  const exists = existsSync(file)
  const text = readFileSync(exists ? file : example, 'utf8')
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.replace(/\r?\n$/, '').split(/\r?\n/)
  const current = parseEnv(text)
  const added = []
  for (const [key, value] of Object.entries(settings)) {
    if (isSet(current[key])) continue
    const index = lines.findIndex((line) => new RegExp(`^\\s*(export\\s+)?${key}\\s*=`).test(line))
    if (index === -1) lines.push(`${key}=${value}`)
    else lines[index] = `${key}=${value}`
    added.push(key)
  }
  if (exists && added.length === 0) return
  writeFileSync(file, `${lines.join(eol)}${eol}`, { mode: 0o600 })
  const name = path.relative(root, file)
  console.log(exists ? `  Added ${added.join(', ')} to ${name}` : `  Created ${name}`)
}

function isLocalUrl(url) {
  try {
    return ['localhost', '127.0.0.1', '[::1]', '0.0.0.0'].includes(new URL(url).hostname)
  } catch {
    return false
  }
}

// A URL on another machine keeps the default local port.
function localPort(url, fallback) {
  return (isLocalUrl(url) && new URL(url).port) || String(fallback)
}

// IPv4 addresses of real network adapters, home and office ranges first.
function lanAddresses() {
  const virtual = /^(lo|docker|br-|veth|virbr|bridge|vmnet|vboxnet|utun|tun|tap|wg|llw|awdl|anpi|zt)|virtual|vmware|vethernet|hyper-v|wsl|loopback|tailscale|zerotier|vpn/i
  const rank = (address) => [/^192\.168\./, /^10\./, /^172\.(1[6-9]|2\d|3[01])\./, /./].findIndex((range) => range.test(address))
  return Object.entries(networkInterfaces())
    .filter(([name]) => !virtual.test(name))
    .flatMap(([, items]) => items ?? [])
    .filter((item) => item.family === 'IPv4' && !item.internal && !item.address.startsWith('169.254.'))
    .map((item) => item.address)
    .sort((a, b) => rank(a) - rank(b))
}

async function isListening(port, hosts = ['127.0.0.1', '::1']) {
  const probe = (host) => new Promise((resolve) => {
    const socket = connect({ host, port: Number(port) })
    socket.setTimeout(1000, () => { socket.destroy(); resolve(false) })
    socket.on('connect', () => { socket.destroy(); resolve(true) })
    socket.on('error', () => resolve(false))
  })
  return (await Promise.all(hosts.map(probe))).some(Boolean)
}

async function responds(url) {
  try {
    await fetch(url, { signal: AbortSignal.timeout(2000) })
    return true
  } catch {
    return false
  }
}
