import { spawn } from 'node:child_process'
import { backend, root, venvPython as python } from './lib.mjs'
import { readVersion } from './version.mjs'

const mode = process.argv[2] === 'run' ? 'run' : 'dev'
// --no-proxy-headers: the API reads the client address from the socket, never from a header the
// caller can set (sign-in and API key limits depend on it). Put a proxy in front only if it
// terminates TLS on this computer; see docs/api-keys.md.
const args = [
  '-m', 'uvicorn', 'policydesk_api.main:app', '--app-dir', 'src',
  '--no-proxy-headers', '--no-access-log',
]
if (mode === 'dev') args.push('--reload')

const { version } = readVersion(root, process.env.POLICYDESK_APP_VERSION)
const child = spawn(python, args, {
  cwd: backend, stdio: 'inherit', shell: false,
  env: { ...process.env, POLICYDESK_APP_VERSION: version },
})
child.on('error', (error) => {
  console.error(`Could not start the backend. Run "pnpm install:all" first. ${error.message}`)
  process.exitCode = 1
})
child.on('exit', (code) => { process.exitCode = code ?? 1 })
