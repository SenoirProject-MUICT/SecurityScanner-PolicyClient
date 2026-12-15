// Shared by the start, stop and backend scripts. Node built-ins only: it runs before `pnpm install`.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { connect } from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const backend = path.join(root, 'apps', 'backend')
export const client = path.join(root, 'apps', 'client')
export const isWindows = process.platform === 'win32'
export const venv = path.join(backend, '.venv')
export const venvPython = path.join(venv, isWindows ? 'Scripts' : 'bin', isWindows ? 'python.exe' : 'python')

export function fail(message) {
  console.error(`\n${message}`)
  process.exit(1)
}

export function checkDocker() {
  const result = spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], { encoding: 'utf8' })
  if (result.error) fail('Docker was not found. Install Docker Desktop (or OrbStack, or Docker Engine on Linux), start it, and run this again.')
  if (result.status !== 0) {
    fail(`Docker is not running, or this user cannot use it. Start Docker and run this again.\n${result.stderr.trim()}`)
  }
}

// The CLI is a pinned dependency of apps/backend. Running its JavaScript entry point with Node
// behaves the same on macOS, Linux and Windows.
export function supabaseCli() {
  const entry = path.join(backend, 'node_modules', 'supabase', 'dist', 'supabase.js')
  if (!existsSync(entry)) fail('The Supabase CLI is not installed. Run "pnpm install" first.')
  return [entry, '--workdir', backend]
}

// `supabase start` and `status` print keys, so CLI output is captured and only shown, redacted, on failure.
export function redact(text) {
  return text
    .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[redacted]')
    .replace(/sb_(publishable|secret)_[\w-]+/g, '[redacted]')
    .replace(/(postgres(?:ql)?:\/\/[^:\s]+:)[^@\s]+@/g, '$1[redacted]@')
    .replace(/(https?:\/\/)[^/\s@]+@/g, '$1[redacted]@')
    .replace(/super-secret[\w-]*|\b[a-f0-9]{32,}\b/gi, '[redacted]')
}

export function runSupabase(args, { progress } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [...supabaseCli(), ...args], { cwd: backend, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let output = ''
    child.stdout.on('data', (data) => { stdout += data; output += data })
    child.stderr.on('data', (data) => { output += data })
    const started = Date.now()
    const timer = progress && setInterval(() => console.log(`  …${progress} (${Math.round((Date.now() - started) / 1000)}s)`), 15_000)
    const done = (code) => {
      clearInterval(timer)
      resolve({ ok: code === 0, stdout, output: redact(output).trim().split('\n').slice(-30).join('\n') })
    }
    child.on('error', (error) => { output += error.message; done(1) })
    child.on('close', done)
  })
}

// The data-deleting statement kinds the start and update scripts warn about before a migration runs.
// Best-effort: line and block comments are stripped, and a statement means text between semicolons.
export function destructiveStatements(text) {
  const found = []
  const stripped = String(text).replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ')
  for (const statement of stripped.split(';')) {
    const sql = statement.trim()
    if (!sql) continue
    if (/^drop\s+table\b/i.test(sql)) found.push('DROP TABLE')
    if (/^alter\s+table\b/i.test(sql) && /\bdrop\s+column\b/i.test(sql)) found.push('DROP COLUMN')
    if (/^truncate\b/i.test(sql)) found.push('TRUNCATE')
    if (/^delete\s+from\b/i.test(sql) && !/\bwhere\b/i.test(sql)) found.push('DELETE without WHERE')
  }
  return [...new Set(found)]
}

// Which of the given migration files would delete data, as { file, statements }. Missing files are skipped.
export function destructiveMigrations(files) {
  return files.flatMap((file) => {
    const statements = existsSync(file) ? destructiveStatements(readFileSync(file, 'utf8')) : []
    return statements.length ? [{ file, statements }] : []
  })
}

export function parseEnv(text) {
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
export function isSet(value) {
  return Boolean(value) && !/your-(project|supabase|publishable|service)/.test(value)
}

export function settingReader(files) {
  return (key) => {
    let value = ''
    for (const file of files) {
      if (existsSync(file)) value = parseEnv(readFileSync(file, 'utf8'))[key] ?? value
    }
    value = process.env[key] ?? value
    return isSet(value) ? value : ''
  }
}

export function isLocalUrl(url) {
  try {
    return ['localhost', '127.0.0.1', '[::1]', '0.0.0.0'].includes(new URL(url).hostname)
  } catch {
    return false
  }
}

export async function isListening(port, hosts = ['127.0.0.1', '::1']) {
  const probe = (host) => new Promise((resolve) => {
    const socket = connect({ host, port: Number(port) })
    socket.setTimeout(1000, () => { socket.destroy(); resolve(false) })
    socket.on('connect', () => { socket.destroy(); resolve(true) })
    socket.on('error', () => resolve(false))
  })
  return (await Promise.all(hosts.map(probe))).some(Boolean)
}

// Runs pnpm the way it ran this script. Using npm_execpath avoids needing a shell to find pnpm.cmd on Windows.
export function pnpmCommand(args) {
  const pnpm = process.env.npm_execpath
  if (!pnpm || !/pnpm/i.test(pnpm)) return { command: `pnpm ${args.join(' ')}`, args: [], shell: true }
  if (/\.[cm]?js$/.test(pnpm)) return { command: process.execPath, args: [pnpm, ...args], shell: false }
  return { command: pnpm, args, shell: isWindows }
}

export function runPnpm(args) {
  const pnpm = pnpmCommand(args)
  return spawnSync(pnpm.command, pnpm.args, { cwd: root, stdio: 'inherit', shell: pnpm.shell })
}
