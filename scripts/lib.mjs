// Shared by the start, stop and backend scripts. Node built-ins only: it runs before `pnpm install`.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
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
