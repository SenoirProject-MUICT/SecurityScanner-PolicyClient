// Runs the backend tests: node scripts/test-backend.mjs [unit|integration|all] [pytest arguments]
//
// Integration tests need a local Supabase that may be filled with test data and thrown away. Unless
// VERIFY_SUPABASE_WORKDIR already names one, this starts a temporary project (own project_id and ports),
// applies the migrations to an empty database, and removes it afterwards. The developer's own
// "policies-client" project is never touched.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { backend, checkDocker, fail, redact, root, supabaseCli, venv, venvPython } from './lib.mjs'

const args = process.argv.slice(2)
const suite = ['unit', 'integration', 'all'].includes(args[0]) ? args.shift() : 'all'

install()

const env = { ...process.env }
let temporary
try {
  if (suite !== 'unit' && !env.VERIFY_SUPABASE_WORKDIR) {
    temporary = startSupabase()
    env.VERIFY_SUPABASE_WORKDIR = temporary
  }
  const select = suite === 'all' ? [] : ['-m', suite]
  // A handful of workers is enough; one per core would slow the machine down without helping.
  // loadgroup keeps tests marked xdist_group (the shared GitHub App row) on one worker.
  const parallel = suite === 'unit' ? [] : ['-n', env.PD_TEST_WORKERS || '4', '--dist', 'loadgroup']
  const result = spawnSync(venvPython, ['-m', 'pytest', ...select, ...parallel, '--durations=5', ...args], { cwd: backend, env, stdio: 'inherit' })
  process.exitCode = result.status ?? 1
} finally {
  if (temporary) stopSupabase(temporary)
}

function install() {
  const base = spawnSync(process.execPath, [path.join(root, 'scripts', 'install-backend.mjs'), '--if-needed'], { stdio: 'inherit' })
  if (base.status !== 0) process.exit(base.status ?? 1)
  const stamp = path.join(venv, '.policydesk-test-installed')
  const pyproject = path.join(backend, 'pyproject.toml')
  const lock = path.join(backend, 'requirements.lock')
  const wanted = createHash('sha256').update(readFileSync(pyproject)).update(readFileSync(lock)).digest('hex')
  if (existsSync(stamp) && readFileSync(stamp, 'utf8') === wanted) return
  console.log('Installing the backend test dependencies…')
  // Dependency groups need pip 25.1 or newer.
  for (const install of [['--upgrade', 'pip>=25.1'], ['-e', backend, '--group', `${pyproject}:dev`, '-c', lock]]) {
    const result = spawnSync(venvPython, ['-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', ...install], { cwd: root, stdio: 'inherit' })
    if (result.status !== 0) fail('Installing the backend test dependencies failed. See the messages above.')
  }
  writeFileSync(stamp, wanted)
}

function startSupabase() {
  checkDocker()
  const workdir = mkdtempSync(path.join(tmpdir(), 'pd-backend-tests-'))
  const port = Number(env.PD_TEST_PORT_BASE || 15020)
  mkdirSync(path.join(workdir, 'supabase'))
  cpSync(path.join(backend, 'supabase', 'migrations'), path.join(workdir, 'supabase', 'migrations'), { recursive: true })
  writeFileSync(path.join(workdir, 'supabase', 'config.toml'), [
    `project_id = "pd-backend-tests-${process.pid}"`,
    '[api]', `port = ${port + 1}`,
    '[db]', `port = ${port + 2}`, `shadow_port = ${port}`,
    '[studio]', `port = ${port + 3}`,
    '[local_smtp]', `port = ${port + 4}`,
    // The same Auth rule as apps/backend/supabase/config.toml.
    '[auth.email]', 'require_current_password = true',
    '',
  ].join('\n'))
  console.log(`Starting a throwaway Supabase on ports ${port}–${port + 4}…`)
  // Storage runs because the image upload tests exercise it; imgproxy is only for image transformations.
  const started = supabase(workdir, ['start', '-x', 'realtime,imgproxy,mailpit,postgres-meta,studio,edge-runtime,logflare,vector,supavisor'])
  if (started.status !== 0) {
    stopSupabase(workdir)
    fail(`Supabase did not start. Set PD_TEST_PORT_BASE if the ports are taken.\n${redact(`${started.stdout}${started.stderr}`).split('\n').slice(-30).join('\n')}`)
  }
  // Ctrl+C reaches pytest and this process alike; remove the stack either way.
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {})
  return workdir
}

function stopSupabase(workdir) {
  console.log('Removing the throwaway Supabase…')
  if (supabase(workdir, ['stop', '--no-backup']).status !== 0) {
    console.error(`Could not stop it. Run: supabase --workdir ${workdir} stop --no-backup`)
    return
  }
  rmSync(workdir, { recursive: true, force: true })
}

function supabase(workdir, command) {
  const [entry] = supabaseCli()
  return spawnSync(process.execPath, [entry, '--workdir', workdir, ...command], { cwd: workdir, encoding: 'utf8' })
}
