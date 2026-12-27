// Creates apps/backend/.venv and installs the API into it, with the versions in requirements.lock.
// With --if-needed it does nothing when pyproject.toml and the lock are unchanged since the last install.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { backend, fail, isWindows, root, venv, venvPython } from './lib.mjs'

const stamp = path.join(venv, '.policydesk-installed')
const lock = path.join(backend, 'requirements.lock')
const wanted = createHash('sha256')
  .update(readFileSync(path.join(backend, 'pyproject.toml')))
  .update(readFileSync(lock))
  .digest('hex')
const isRecentPython = (command, args = []) =>
  spawnSync(command, [...args, '-c', 'import sys; sys.exit(sys.version_info < (3, 12))'], { stdio: 'ignore' }).status === 0

const usable = existsSync(venvPython) && isRecentPython(venvPython)
if (process.argv.includes('--if-needed') && usable && existsSync(stamp) && readFileSync(stamp, 'utf8') === wanted) {
  process.exit(0)
}

if (!usable) {
  const candidates = isWindows
    ? [['py', ['-3']], ['python', []], ['python3', []]]
    : ['python3', 'python3.14', 'python3.13', 'python3.12', 'python'].map((name) => [name, []])
  const python = candidates.find(([command, args]) => isRecentPython(command, args))
  if (!python) fail('Python 3.12 or newer was not found. Install it from https://www.python.org/downloads/ and run this again.')
  // A .venv left by an older Python, a moved checkout or a failed attempt cannot be repaired in place.
  rmSync(venv, { recursive: true, force: true })
  console.log('Creating apps/backend/.venv…')
  const [command, args] = python
  if (spawnSync(command, [...args, '-m', 'venv', venv], { cwd: root, stdio: 'inherit' }).status !== 0) {
    rmSync(venv, { recursive: true, force: true })
    fail('Could not create the Python environment. On Debian or Ubuntu, install the "python3-venv" package and run this again.')
  }
}

console.log('Installing the backend dependencies…')
// A .venv created by uv has no pip.
if (spawnSync(venvPython, ['-m', 'pip', '--version'], { stdio: 'ignore' }).status !== 0) run(['-m', 'ensurepip', '--upgrade'])
run(['-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', '-e', backend, '-c', lock])
writeFileSync(stamp, wanted)

function run(args) {
  const result = spawnSync(venvPython, args, { cwd: root, stdio: 'inherit' })
  if (result.status !== 0) fail('Installing the backend dependencies failed. See the messages above.')
}
