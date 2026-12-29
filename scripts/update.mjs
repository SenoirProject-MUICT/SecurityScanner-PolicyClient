// `pnpm update-app`: move this copy to a newer GitHub release. The app's Update button runs the same code.
// Only a published release tag of the configured repository is ever fetched and run. A failed update
// puts the previous version (and, if migrations ran, the database) back. .env files are never touched.
// Node built-ins only, and everything is imported up front: the checkout changes these files on disk.
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, closeSync, existsSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { backend, client, destructiveMigrations, isListening, isLocalUrl, isWindows, pnpmCommand, redact, root, runSupabase, settingReader, venvPython } from './lib.mjs'
import { compareReleaseTags, readVersion, RELEASE_TAG } from './version.mjs'
import { backupDir, lockFile, logFile, prepareUpdateDir, readStatus, updaterRunning, writeStatus } from './update-state.mjs'

const DEFAULT_REPOSITORY = 'SenoirProject-MUICT/SecurityScanner-PolicyClient'
const MIGRATIONS = 'apps/backend/supabase/migrations'
const DATA_DIR = '/var/lib/postgresql/data'
const BACKUPS_KEPT = 3
const LABELS = {
  check: 'Check the release',
  download: 'Download the release',
  install: 'Install dependencies',
  build: 'Build and check',
  backup: 'Back up the database',
  migrate: 'Apply database migrations',
  restart: 'Restart the app',
}

const { values: options } = parseArgs({ options: {
  version: { type: 'string' }, check: { type: 'boolean' }, rollback: { type: 'boolean' }, help: { type: 'boolean' },
  // Used by the app: `--preflight` answers the API, `--supervised` runs under `pnpm start`.
  preflight: { type: 'boolean' }, supervised: { type: 'boolean' }, 'api-port': { type: 'string' }, 'app-origin': { type: 'string' },
} })

const backendValue = settingReader([path.join(backend, '.env')])
const clientValue = settingReader(['.env', '.env.local', '.env.development', '.env.development.local'].map((name) => path.join(client, name)))
const repository = backendValue('POLICYDESK_UPDATE_REPOSITORY') || DEFAULT_REPOSITORY
const releaseApi = (backendValue('POLICYDESK_UPDATE_API_URL') || 'https://api.github.com').replace(/\/$/, '')
const gitUrl = backendValue('POLICYDESK_UPDATE_GIT_URL') || `https://github.com/${repository}.git`
const supabaseUrl = backendValue('POLICYDESK_SUPABASE_URL')
const hostedDatabase = Boolean(supabaseUrl) && !isLocalUrl(supabaseUrl)

class Refusal extends Error {
  constructor(code, message, manualSteps) {
    super(message)
    this.code = code
    this.manualSteps = manualSteps
  }
}

let status = null
let interrupted = false

if (options.help) {
  console.log(`Usage: pnpm update-app [options]

  (no option)        Update to the latest release
  --version vX.Y.Z   Update to this release
  --check            Only report whether a newer release exists
  --rollback         Undo an update that did not finish`)
  process.exit(0)
}
if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) {
  console.error('POLICYDESK_UPDATE_REPOSITORY must look like owner/name.')
  process.exit(1)
}

try {
  if (options.preflight) await reportPreflight()
  else if (options.check) await reportLatest()
  else if (options.rollback) await recover()
  else await update()
} catch (error) {
  console.error(`\n${redact(error.message)}`)
  if (error.manualSteps?.length) console.error(`\nTo do it by hand:\n${error.manualSteps.map((line) => `  ${line}`).join('\n')}`)
  process.exitCode = 1
}

async function reportPreflight() {
  try {
    const plan = await preflight(options.version, { fromApp: true })
    console.log(JSON.stringify({ ok: true, from: plan.from, to: plan.to }))
  } catch (error) {
    console.log(JSON.stringify({ ok: false, code: error.code ?? 'error', message: redact(error.message), manualSteps: error.manualSteps ?? [] }))
    process.exitCode = 1
  }
}

async function reportLatest() {
  const release = await fetchLatestReadyRelease()
  const current = currentVersion()
  if (!release) console.log(`v${current} is installed. ${repository} has no release ready to install yet.`)
  else if (compareReleaseTags(release.tag_name, `v${current}`) > 0) console.log(`Update available: v${current} → ${release.tag_name}. Run "pnpm update-app".`)
  else console.log(`v${current} is up to date.`)
}

async function update() {
  let tag = options.version
  if (!tag) {
    const release = await fetchLatestReadyRelease()
    if (!release) return console.log(`${repository} has no release ready to install yet.`)
    const current = currentVersion()
    if (compareReleaseTags(release.tag_name, `v${current}`) <= 0) return console.log(`v${current} is up to date.`)
    tag = release.tag_name
  }
  // The supervisor waits for the API, web client and jobs runner to exit before it starts us.
  await requireStoppedApp()
  lock()
  let server
  let resumeJobs
  try {
    const from = currentVersion()
    status = {
      token: process.env.POLICYDESK_UPDATE_TOKEN ?? '', from, to: tag.replace(/^v/, ''), state: 'running', rolledBack: false, message: '',
      previous: null, backup: null, dbChanged: false, startedAt: new Date().toISOString(), log: [],
      steps: Object.entries(LABELS).filter(([id]) => options.supervised || id !== 'restart').map(([id, label]) => ({ id, label, state: 'pending' })),
    }
    prepareUpdateDir()
    writeFileSync(logFile, '', { mode: 0o600 })
    save()
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { interrupted = true })
    server = options.supervised ? await serveProgress() : null
    log(`Updating v${from} → ${tag} from ${repository}`)
    try {
      await applyRelease(tag, async () => { resumeJobs = await pauseJobs() })
    } catch (error) {
      await undo(error)
      return
    }
    if (options.supervised) {
      setStep('restart', 'running')
      status.state = 'restarting'
      log('▸ Restarting the app')
    } else {
      status.state = 'succeeded'
      status.finishedAt = new Date().toISOString()
      log(`\nUpdated to ${tag}. Run "pnpm start".`)
    }
    save()
  } finally {
    await resumeJobs?.()
    await closeServer(server)
    rmSync(lockFile, { force: true })
  }
}

// Hold the scheduler's locks through migrations and any database restore. Keep the process
// outside the terminal signal group so an interrupted updater can finish its rollback first.
async function pauseJobs() {
  const child = spawn(venvPython, ['-m', 'policydesk_api.jobs.runner', '--hold-for-update'], {
    cwd: backend, stdio: ['pipe', 'pipe', 'inherit'], detached: !isWindows,
    env: { ...process.env, PYTHONPATH: path.join(backend, 'src') },
  })
  const closed = new Promise((resolve) => child.once('close', resolve))
  await new Promise((resolve, reject) => {
    const unavailable = () => reject(new Error('Could not pause scheduled jobs. Stop any separate job runner or cron job and try the update again.'))
    child.stdout.once('data', resolve)
    child.once('error', unavailable)
    child.once('close', unavailable)
  })
  return async () => {
    child.stdin.end()
    await closed
  }
}

async function applyRelease(tag, pauseScheduledJobs) {
  let plan
  await step('check', async () => {
    plan = await preflight(tag, { fromApp: options.supervised })
    status.previous = plan.previous
    const needsDatabase = plan.migrations.length > 0 && !hostedDatabase
    if (!needsDatabase) status.steps = status.steps.filter(({ id }) => id !== 'backup' && id !== 'migrate')
    else {
      await pauseScheduledJobs()
      // Started with the current version's migrations, before anything changes.
      if (!databaseRunning()) await mustRun('Starting the local database', process.execPath, [path.join(root, 'scripts', 'start.mjs'), '--setup-only'])
    }
  })
  await step('download', async () => {
    // --no-overwrite-ignore: a release can never replace an ignored file such as .env.
    mustGit(['checkout', '--quiet', '--no-overwrite-ignore', '--detach', plan.commit])
    log(`Checked out ${tag} (${plan.commit.slice(0, 7)})`)
  })
  await step('install', async () => {
    const pnpm = pnpmCommand(['install:all'])
    await mustRun('"pnpm install:all"', pnpm.command, pnpm.args, { shell: pnpm.shell, env: { CI: 'true', npm_config_frozen_lockfile: 'true' } })
  })
  await step('build', async () => {
    const pnpm = pnpmCommand(['build'])
    await mustRun('"pnpm build"', pnpm.command, pnpm.args, { shell: pnpm.shell })
    await mustRun('Loading the API', venvPython, ['-c', 'import policydesk_api.main'], { cwd: path.join(backend, 'src') })
  })
  if (plan.migrations.length === 0) return
  if (hostedDatabase) {
    log(`This release adds migrations. Your database is hosted, so apply them yourself (docs/supabase-setup.md):\n  ${plan.migrations.join('\n  ')}`)
    return
  }
  await step('backup', async () => {
    status.backup = await backupDatabase(`${new Date().toISOString().replace(/[:.]/g, '-')}-before-${tag}.tar`)
    log(`Database backup: ${path.relative(root, status.backup)}`)
  })
  await step('migrate', async () => {
    status.dbChanged = true
    save()
    // --local: only ever the Supabase on this computer. --include-all: a release can add a migration
    // older than the newest one this database already has, and the CLI refuses those without the flag.
    warnAboutDestructiveMigrations(plan.migrations)
    const result = await runSupabase(['migration', 'up', '--local', '--include-all'], { progress: 'still migrating' })
    log(result.output)
    if (!result.ok) throw new Error('A database migration failed; ask a developer to look at the messages above.')
  })
}

// A migration this release adds has not run on this database yet; one that would delete data gets a
// note, because it may run out of order, after migrations that came later than it. Pull requests review
// migrations, so this never blocks.
function warnAboutDestructiveMigrations(migrations) {
  for (const { file, statements } of destructiveMigrations(migrations.map((name) => path.join(root, name)))) {
    log(`  Warning: ${path.relative(root, file)} has not been applied yet and contains ${statements.join(' and ')}. It was reviewed in its pull request; this is a note, not a stop.`)
  }
}

// Everything that can refuse an update. Nothing in the working copy changes here.
async function preflight(tag, { fromApp }) {
  const manual = manualSteps(tag)
  const refuse = (code, message, steps = manual) => { throw new Refusal(code, message, steps) }
  if (!tag || !RELEASE_TAG.test(tag)) refuse('bad-version', 'A release version looks like v1.2.3.', [])
  const top = git(['rev-parse', '--show-toplevel'])
  if (!top.ok || realpathSync(top.out) !== realpathSync(root)) {
    refuse('not-git', 'This folder is not a git clone (or git is not installed), so it cannot update itself.', [
      `git clone --branch ${tag} ${redact(gitUrl)} policydesk-${tag}`,
      'Copy apps/backend/.env and apps/client/.env from this folder into the new one.',
      'Stop Zentra here, then run "pnpm start" in the new folder.',
    ])
  }
  if (fromApp && hostedDatabase) refuse('hosted', 'apps/backend/.env points at a hosted Supabase. The Update button only works with the local database.')
  const from = currentVersion()
  const changes = mustGit(['status', '--porcelain', '--untracked-files=normal'])
  if (changes) {
    const files = changes.split('\n')
    const listed = files.slice(0, 10).map((line) => line.replace(/^\s*\S+\s+/, '')).join(', ')
    refuse('dirty', `This copy has local changes, which an update could overwrite: ${listed}${files.length > 10 ? ` and ${files.length - 10} more` : ''}.`,
      ['Commit your changes, or move them somewhere else ("git status" lists them).', ...manual])
  }

  const release = await fetchRelease(`tags/${tag}`)
  if (!release || release.tag_name !== tag || release.draft || release.prerelease) refuse('not-a-release', `${tag} is not a published release of ${repository}.`, [])
  if (!hasReleaseAssets(release)) refuse('not-ready', `${tag} is not ready to install yet. Its release files are missing.`, [])
  const remote = git(['ls-remote', '--tags', gitUrl, `refs/tags/${tag}`, `refs/tags/${tag}^{}`], { network: true })
  if (!remote.ok) refuse('offline', `Could not reach the release repository: ${remote.err}`)
  const refs = Object.fromEntries(remote.out.split('\n').filter(Boolean).map((line) => line.split('\t').reverse()))
  // An annotated tag lists its commit under ^{}.
  const commit = refs[`refs/tags/${tag}^{}`] ?? refs[`refs/tags/${tag}`]
  if (!commit) refuse('not-a-release', `${repository} has no tag ${tag}.`, [])

  // Fetched into a private ref, so a local tag with the same name cannot stand in for the release.
  const ref = `refs/policydesk-update/${tag}`
  const fetched = git(['fetch', '--quiet', '--no-tags', gitUrl, `+refs/tags/${tag}:${ref}`], { network: true })
  if (!fetched.ok) refuse('offline', `Could not download ${tag}: ${fetched.err}`)
  if (mustGit(['rev-parse', `${ref}^{commit}`]) !== commit) refuse('not-a-release', `${tag} changed while it was being downloaded. Try again.`)
  if (mustGit(['rev-parse', '--is-shallow-repository']) === 'true') {
    refuse('shallow', 'This is a shallow clone, so it cannot be compared with the release.', [`git fetch --unshallow ${redact(gitUrl)}`, 'Then update again.'])
  }
  const head = mustGit(['rev-parse', 'HEAD'])
  if (head !== commit && git(['merge-base', '--is-ancestor', commit, head]).ok) {
    refuse('not-newer', `This copy is newer than ${tag}.`, [])
  }
  if (head === commit) refuse('not-newer', `${tag} is not newer than the installed ${tag}.`, [])
  if (compareReleaseTags(tag, `v${from}`) <= 0) refuse('not-newer', `${tag} is not newer than the installed v${from}.`, [])
  if (!git(['merge-base', '--is-ancestor', head, commit]).ok) {
    refuse('diverged', `This copy has commits that are not in ${tag}. Updating would leave them out.`,
      [`Merge the release into your own branch: git fetch ${redact(gitUrl)} ${tag} && git merge FETCH_HEAD`, 'pnpm install:all', 'pnpm start'])
  }
  const settings = mustGit(['ls-tree', '-r', '--name-only', commit, '--', 'apps/backend/.env', 'apps/client/.env'])
  if (settings) refuse('not-a-release', `${tag} contains ${settings.split('\n').join(' and ')}, which would replace your settings.`, [])

  const added = mustGit(['diff', '--name-only', '--no-renames', '--diff-filter=A', 'HEAD', commit, '--', MIGRATIONS])
  const migrations = added ? added.split('\n') : []
  if (migrations.length && !hostedDatabase && !spawnOk('docker', ['info'])) {
    refuse('docker', 'This release changes the database, but Docker is not running.', ['Start Docker, then update again.'])
  }
  const branch = git(['symbolic-ref', '--quiet', '--short', 'HEAD'])
  return { from, to: tag.slice(1), commit, migrations, previous: { branch: branch.ok ? branch.out : null, commit: head } }
}

function manualSteps(tag) {
  return [
    'Stop Zentra with Ctrl+C.',
    `git fetch ${redact(gitUrl)} tag ${tag}`,
    `git checkout ${tag}`,
    'pnpm install:all',
    ...(hostedDatabase ? ['Apply any new migrations to your Supabase project (docs/supabase-setup.md).'] : []),
    'pnpm start',
  ]
}

async function undo(error) {
  const failed = status.steps.find((item) => item.state === 'running')
  if (failed) failed.state = 'failed'
  const reason = redact(error.message)
  const before = `v${status.from}`
  try {
    const changed = await rollback()
    status.rolledBack = true
    status.message = error instanceof Refusal
      ? `${reason} Nothing was changed.`
      : `${failed ? `"${failed.label}" failed` : 'The update failed'}: ${reason} ${changed ? `${before} was restored.` : 'Nothing was changed.'}`
    status.state = options.supervised ? 'restarting' : 'failed'
    log(`\n${status.message}`)
    if (error.manualSteps?.length && !options.supervised) log(`\nTo do it by hand:\n  ${error.manualSteps.join('\n  ')}`)
    process.exitCode = 1
  } catch (problem) {
    rollbackFailed(reason, problem)
  }
  save()
}

function rollbackFailed(reason, problem) {
  const previous = status.previous?.branch ?? status.previous?.commit
  status.state = 'rollback-failed'
  status.message = `${reason} Restoring v${status.from} also failed: ${redact(problem.message)}`
  log(`\n${status.message}
Finish by hand:
  git checkout ${previous}
  pnpm update-app --rollback${status.backup ? `\nYour database backup is kept in ${path.relative(root, status.backup)}` : ''}`)
  process.exitCode = 2
}

// Puts back what the update changed. Returns whether there was anything to put back.
async function rollback() {
  const { previous } = status
  let changed = false
  if (status.dbChanged && status.backup) {
    log('Restoring the database from the backup')
    await restoreDatabase(status.backup)
    status.dbChanged = false
    changed = true
    save()
  }
  if (!previous) return changed
  const head = mustGit(['rev-parse', 'HEAD'])
  const branch = git(['symbolic-ref', '--quiet', '--short', 'HEAD'])
  if (head === previous.commit && (branch.ok ? branch.out : null) === previous.branch) return changed
  log(`Restoring v${status.from}`)
  mustGit(previous.branch ? ['checkout', '--quiet', previous.branch] : ['checkout', '--quiet', '--detach', previous.commit])
  if (mustGit(['rev-parse', 'HEAD']) !== previous.commit) throw new Error(`The branch ${previous.branch} moved during the update.`)
  // Offline-friendly: reuse downloaded packages, and reinstall Python packages only if they changed.
  const pnpm = pnpmCommand(['install'])
  await mustRun('"pnpm install"', pnpm.command, pnpm.args, { shell: pnpm.shell, env: { CI: 'true', npm_config_prefer_offline: 'true' } })
  const installBackend = path.join(root, 'scripts', 'install-backend.mjs')
  await mustRun('Installing the backend', process.execPath, [installBackend, '--if-needed'])
  if (!spawnOk(venvPython, ['-c', 'import policydesk_api.main'], { cwd: path.join(backend, 'src') })) {
    await mustRun('Installing the backend', process.execPath, [installBackend])
  }
  return true
}

// `--rollback`: the update was interrupted, or `pnpm start` could not start the new version.
async function recover() {
  status = readStatus()
  if (!status || !['running', 'restarting', 'rollback-failed'].includes(status.state)) return console.log('There is no unfinished update to undo.')
  // The supervisor waits for the API, web client and jobs runner to exit before it starts us.
  await requireStoppedApp()
  lock()
  let server
  let resumeJobs
  try {
    status.state = 'running'
    status.token = process.env.POLICYDESK_UPDATE_TOKEN || status.token
    save()
    server = options.supervised ? await serveProgress() : null
    try {
      if (status.dbChanged && status.backup) resumeJobs = await pauseJobs()
      const reason = options.supervised ? `v${status.to} did not start.` : 'The update did not finish.'
      log(`\n${reason}`)
      await rollback()
      status.rolledBack = true
      status.message = `${reason} v${status.from} was restored.`
      status.state = options.supervised ? 'restarting' : 'failed'
      log(status.message)
    } catch (problem) {
      rollbackFailed('The update did not finish.', problem)
    }
    save()
  } finally {
    await resumeJobs?.()
    await closeServer(server)
    rmSync(lockFile, { force: true })
  }
}

async function requireStoppedApp() {
  const port = (url, fallback) => (isLocalUrl(url) && new URL(url).port) || fallback
  const ports = [port(clientValue('VITE_API_BASE_URL'), '8000'), port(backendValue('POLICYDESK_APP_BASE_URL'), '5173')]
  for (const item of ports) {
    if (await isListening(item)) throw new Error(`Port ${item} is in use. Stop Zentra with Ctrl+C first, or use the Update button in the app.`)
  }
}

function lock() {
  prepareUpdateDir()
  if (updaterRunning()) throw new Error('Another update is already running.')
  rmSync(lockFile, { force: true })
  writeFileSync(lockFile, String(process.pid), { flag: 'wx' })
}

async function step(id, work) {
  setStep(id, 'running')
  log(`\n▸ ${LABELS[id]}`)
  await work()
  if (interrupted) throw new Error('The update was stopped.')
  setStep(id, 'done')
}

function setStep(id, state) {
  const item = status.steps.find((entry) => entry.id === id)
  if (item) item.state = state
  save()
}

function save() {
  writeStatus(status)
}

function log(text) {
  // Terminal colours out, keys and passwords out.
  const lines = redact(String(text)).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').split(/\r?\n/)
  console.log(lines.join('\n'))
  const kept = lines.filter((line) => line.trim())
  if (!kept.length) return
  appendFileSync(logFile, `${kept.join('\n')}\n`)
  status.log = [...status.log, ...kept].slice(-200)
  save()
}

function currentVersion() {
  return readVersion(root).version
}

const RELEASE_ASSETS = ['release.json', 'release.json.sigstore.json']

// The release workflow attaches the signed manifest and its signature last. A release without both
// is not offered or installed, so a published release waiting for its files cannot start an update.
function hasReleaseAssets(release) {
  const names = new Set((Array.isArray(release?.assets) ? release.assets : []).map((asset) => asset?.name))
  return RELEASE_ASSETS.every((name) => names.has(name))
}

function readyRelease(release) {
  return Boolean(release) && !release.draft && !release.prerelease && hasReleaseAssets(release)
}

async function fetchLatestReadyRelease() {
  const release = await fetchRelease('latest')
  return readyRelease(release) ? release : null
}

// Unauthenticated: no token is ever sent. Returns null when there is no such release.
async function fetchRelease(which) {
  let response
  try {
    response = await fetch(`${releaseApi}/repos/${repository}/releases/${which}`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'policydesk-updater' }, signal: AbortSignal.timeout(10_000),
    })
  } catch {
    throw new Refusal('offline', 'Could not reach GitHub to check the release. Check your connection and try again.', [])
  }
  if (response.status === 404) return null
  if (response.status === 403 || response.status === 429) throw new Refusal('rate-limited', 'GitHub is limiting requests from this network. Try again later.', [])
  if (!response.ok) throw new Refusal('offline', `GitHub answered ${response.status}. Try again later.`, [])
  return response.json()
}

function git(args, { network = false } = {}) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', timeout: network ? 300_000 : 60_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
  return { ok: result.status === 0, out: (result.stdout ?? '').trim(), err: redact((result.stderr || result.error?.message || '').trim()) }
}

function mustGit(args) {
  const result = git(args)
  if (!result.ok) throw new Error(`git ${args[0]} failed: ${result.err}`)
  return result.out
}

function spawnOk(command, args, settings = {}) {
  return spawnSync(command, args, { stdio: 'ignore', ...settings }).status === 0
}

// `quiet` drops normal output; errors are always logged.
function mustRun(what, command, args, { cwd = root, env = {}, shell = false, quiet = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, shell, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } })
    const read = (stream) => {
      let rest = ''
      stream.setEncoding('utf8')
      stream.on('data', (data) => {
        const lines = (rest + data).split(/\r?\n|\r/)
        rest = lines.pop()
        if (lines.length) log(lines.join('\n'))
      })
      stream.on('end', () => rest && log(rest))
    }
    if (quiet) child.stdout.resume()
    else read(child.stdout)
    read(child.stderr)
    child.on('error', (error) => reject(new Error(`${what} could not run: ${error.message}`)))
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${what} failed. The log above says why.`))))
  })
}

// --- Local database ---------------------------------------------------------------------------
// The backup is a file copy of the database volume, taken while Postgres is stopped, so restoring it
// brings back exactly what was there: every schema, including accounts.

function databaseContainer() {
  const config = readFileSync(path.join(backend, 'supabase', 'config.toml'), 'utf8')
  return `supabase_db_${/^project_id\s*=\s*"([^"]+)"/m.exec(config)?.[1]}`
}

function inspect(format, container = databaseContainer()) {
  const result = spawnSync('docker', ['inspect', '--format', format, container], { encoding: 'utf8' })
  return result.status === 0 ? result.stdout.trim() : ''
}

function databaseRunning() {
  return inspect('{{.State.Running}}') === 'true'
}

function databaseParts() {
  const volume = inspect(`{{range .Mounts}}{{if eq .Destination "${DATA_DIR}"}}{{.Name}}{{end}}{{end}}`)
  const image = inspect('{{.Config.Image}}')
  if (!volume || !image) throw new Error('The local database container was not found. Run "pnpm start" once, then try again.')
  return { volume, image }
}

async function withDatabaseStopped(work) {
  const container = databaseContainer()
  await mustRun('Stopping the database', 'docker', ['stop', container], { quiet: true })
  try {
    await work()
  } finally {
    await mustRun('Starting the database', 'docker', ['start', container], { quiet: true })
    await healthy(container)
    await reconnectServices()
  }
}

// Sign-in and REST still hold connections to the Postgres that stopped, so their next requests would fail.
async function reconnectServices() {
  const names = ['auth', 'rest'].map((service) => databaseContainer().replace('_db_', `_${service}_`))
    .filter((name) => inspect('{{.State.Running}}', name) === 'true')
  if (!names.length) return
  await mustRun('Restarting the database services', 'docker', ['restart', ...names], { quiet: true })
  for (const name of names) await healthy(name)
}

async function healthy(container) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const state = inspect('{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}', container)
    if (state === 'healthy' || state === 'running') return
    await sleep(1000)
  }
  throw new Error(`${container} did not become healthy.`)
}

// Runs a throwaway container from the database image, with a file as its input or output.
function dockerFile(args, file, direction) {
  return new Promise((resolve, reject) => {
    const handle = openSync(file, direction === 'out' ? 'w' : 'r', 0o600)
    const child = spawn('docker', ['run', '--rm', '--network', 'none', '--user', '0', ...args],
      { stdio: direction === 'out' ? ['ignore', handle, 'pipe'] : [handle, 'ignore', 'pipe'] })
    let errors = ''
    child.stderr.on('data', (data) => { errors += data })
    const done = (code) => {
      closeSync(handle)
      if (code === 0) resolve()
      else reject(new Error(`Copying the database failed: ${redact(errors).trim().slice(-500)}`))
    }
    child.on('error', (error) => { errors += error.message; done(1) })
    child.on('close', done)
  })
}

// Reads the whole archive and fails unless it holds a Postgres data directory.
function checkBackup(file, image) {
  return dockerFile(['-i', '--entrypoint', 'tar', image, '-tf', '-', './PG_VERSION'], file, 'in')
}

async function backupDatabase(name) {
  const { volume, image } = databaseParts()
  const file = path.join(backupDir, name)
  await withDatabaseStopped(async () => {
    await dockerFile(['-v', `${volume}:/data:ro`, '--entrypoint', 'tar', image, '-C', '/data', '-cf', '-', '.'], file, 'out')
    await checkBackup(file, image)
  })
  const older = readdirSync(backupDir).filter((item) => item.endsWith('.tar')).sort().slice(0, -BACKUPS_KEPT)
  for (const item of older) rmSync(path.join(backupDir, item), { force: true })
  return file
}

async function restoreDatabase(file) {
  const { volume, image } = databaseParts()
  if (!existsSync(file)) throw new Error(`The database backup ${file} is missing.`)
  // Read the whole backup before emptying anything.
  await checkBackup(file, image)
  await withDatabaseStopped(() => dockerFile(['-i', '-v', `${volume}:/data`, '--entrypoint', 'sh', image, '-c', 'find /data -mindepth 1 -delete && tar -C /data -xf -'], file, 'in'))
}

// --- Progress while the app is stopped ----------------------------------------------------------
// Answers on the API's port, loopback only, so the open page can keep showing what happens.

async function serveProgress() {
  const port = options['api-port']
  const origin = options['app-origin']
  const server = createServer((request, response) => {
    const send = (code, body) => {
      response.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      response.end(body ? JSON.stringify(body) : undefined)
    }
    // A Host check stops other sites reaching this through DNS rebinding.
    if (![`localhost:${port}`, `127.0.0.1:${port}`].includes(request.headers.host) || (request.headers.origin && request.headers.origin !== origin)) return send(403)
    response.setHeader('Access-Control-Allow-Origin', origin)
    response.setHeader('Access-Control-Allow-Credentials', 'true')
    if (request.method === 'OPTIONS') {
      response.setHeader('Access-Control-Allow-Methods', 'GET')
      response.setHeader('Access-Control-Allow-Headers', request.headers['access-control-request-headers'] ?? '')
      return send(204)
    }
    if (request.method === 'GET' && request.url.endsWith('/updates/progress') && status.token && request.headers['x-update-token'] === status.token) {
      const { state, from, to, steps, message, log: lines, rolledBack } = status
      return send(200, { state, from, to, steps, message, log: lines, rolledBack })
    }
    send(503, { detail: 'Zentra is updating.' })
  })
  // The API that was just stopped may still be letting go of the port.
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const listening = await new Promise((resolve) => {
      server.once('error', () => resolve(false))
      server.listen(Number(port), '127.0.0.1', () => resolve(true))
    })
    server.removeAllListeners('error')
    server.removeAllListeners('listening')
    if (listening) return server
    await sleep(500)
  }
  log(`Port ${port} is still busy, so the page cannot show progress. This terminal does.`)
  return null
}

async function closeServer(server) {
  if (!server) return
  // Long enough for the page to read the last state.
  await sleep(2500)
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
