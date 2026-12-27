// The backend's Nx targets: node apps/backend/check.mjs lint|typecheck|test
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const backend = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(backend, '../..')
// The project's own environment if there is one (pnpm install:all), otherwise whatever CI set up.
const venvPython = path.join(backend, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
const python = existsSync(venvPython) ? venvPython : process.platform === 'win32' ? 'python' : 'python3'

const run = (command, args, cwd = backend) => spawnSync(command, args, { cwd, stdio: 'inherit' }).status ?? 1
const tool = (name, ...args) => {
  if (spawnSync(python, ['-m', name, '--version'], { stdio: 'ignore' }).status !== 0) {
    console.error(`${name} is not installed. Run: ${python} -m pip install --group apps/backend/pyproject.toml:dev -c apps/backend/requirements.lock`)
    process.exit(1)
  }
  return run(python, ['-m', name, ...args])
}
const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' }).stdout.trim()

const targets = {
  lint() {
    const lint = tool('ruff', 'check', '.')
    // Only changed files are format-checked until the existing code has been formatted once.
    const base = process.env.NX_BASE || git('merge-base', 'origin/main', 'HEAD')
    const files = git('diff', '--name-only', '--diff-filter=AMR', base, '--', 'apps/backend/*.py').split('\n').filter(Boolean)
    const format = files.length ? tool('ruff', 'format', '--check', ...files.map((file) => path.join(root, file))) : 0
    // The application must also import and build its API schema with no environment configured.
    const imports = run(python, ['-c', 'import sys; sys.path.insert(0, "src"); from policydesk_api.main import app; app.openapi()'])
    return lint || format || imports
  },
  typecheck() {
    // ty is still in beta, so its findings are reported without failing the build.
    if (tool('ty', 'check', 'src')) console.log('::warning::ty reported type problems in the backend (not blocking yet).')
    return 0
  },
  test() {
    const tests = path.join(backend, 'tests')
    const found = existsSync(tests) && readdirSync(tests, { recursive: true }).some((file) => /(^|[\\/])test_[^\\/]*\.py$/.test(file))
    if (!found) {
      console.log('No backend tests in apps/backend/tests yet.')
      return 0
    }
    // This target runs unit tests. The separate integration command needs a throwaway Supabase.
    return tool('pytest', '-m', 'unit')
  },
}

const target = targets[process.argv[2]]
if (!target) throw new Error('Usage: node apps/backend/check.mjs lint|typecheck|test')
process.exit(target())
