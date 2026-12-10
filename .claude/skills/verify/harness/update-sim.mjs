// A throwaway installation for driving the updater without GitHub:
//   node update-sim.mjs up      build a bare "remote" with releases, an installed v0.1.0 clone, a fake release API
//   node update-sim.mjs latest v0.2.0     choose what the fake API reports as the latest release
//   node update-sim.mjs down    remove only what this created (its own Supabase project, ports and files)
// The installation uses its own Supabase project (pd-updatesim) on its own ports, never policies-client.
// It is built from the working tree, so uncommitted changes are what gets tested.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const source = path.resolve(here, '../../../..')
export const sim = path.join(tmpdir(), 'policydesk-update-sim')
export const app = path.join(sim, 'app')
export const remote = path.join(sim, 'origin.git')
export const PROJECT = 'pd-updatesim'
export const PORTS = { api: 8812, web: 5812, releases: 8890, supabase: 59321 }
export const REPOSITORY = 'sim/policy-desk'
const seed = path.join(sim, 'seed')
const releasesFile = path.join(sim, 'releases.json')

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim()

const edit = (file, change) => {
  const target = path.join(seed, file)
  writeFileSync(target, change(existsSync(target) ? readFileSync(target, 'utf8') : ''))
}

// Each release branches from `from`, so failing ones do not become part of later ones.
function release(version, from, changes) {
  git(seed, 'checkout', '-q', '-B', `release-${version}`, from)
  edit('package.json', (text) => text.replace(/"version": "[^"]+"/, `"version": "${version}"`))
  changes?.()
  git(seed, 'add', '-A')
  git(seed, 'commit', '-q', '-m', `release ${version}`)
  git(seed, 'tag', '-a', `v${version}`, '-m', `v${version}`)
  git(seed, 'push', '-q', remote, `v${version}`)
}

const migration = (name, sql) => () => edit(`apps/backend/supabase/migrations/${name}.sql`, () => sql)

function build() {
  rmSync(sim, { recursive: true, force: true })
  mkdirSync(seed, { recursive: true })
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: source, encoding: 'utf8' }).split('\0').filter(Boolean)
  for (const file of files) if (existsSync(path.join(source, file))) cpSync(path.join(source, file), path.join(seed, file), { recursive: true })
  edit('apps/backend/supabase/config.toml', (text) => text.replace('"policies-client"', `"${PROJECT}"`).replace(/\b543(2\d)\b/g, '593$1'))
  edit('package.json', (text) => text.replace(/"version": "[^"]+"/, '"version": "0.1.0"'))
  execFileSync('git', ['init', '-q', '--bare', '--initial-branch=main', remote])
  git(seed, 'init', '-q', '--initial-branch=main')
  git(seed, 'add', '-A')
  git(seed, 'commit', '-q', '-m', 'release 0.1.0')
  git(seed, 'tag', 'v0.1.0')
  git(seed, 'push', '-q', remote, 'main', 'v0.1.0')
  git(remote, 'config', 'receive.denyNonFastForwards', 'true')

  release('0.2.0', 'v0.1.0', migration('20990101000000_sim_marker', 'create table public.sim_marker (id int primary key);\n'))
  // Installing fails: a Python package that does not exist.
  release('0.3.0', 'v0.2.0', () => edit('apps/backend/pyproject.toml', (text) => text.replace('dependencies = [', 'dependencies = [\n    "policydesk-sim-missing-package==9.9.9",')))
  // A migration fails after an earlier one in the same release has already been applied.
  release('0.4.0', 'v0.2.0', () => {
    migration('20990102000000_sim_half', 'create table public.sim_half (id int primary key);\ndelete from public.workspaces;\n')()
    migration('20990103000000_sim_broken', 'alter table public.sim_missing add column nope int;\n')()
  })
  // Installs and builds, but `pnpm start` fails.
  release('0.5.0', 'v0.2.0', () => edit('scripts/start.mjs', (text) => text.replace('await runApplication()\n', "fail('Simulated: this release cannot start.')\n")))

  execFileSync('git', ['clone', '-q', remote, app])
  git(app, 'reset', '-q', '--hard', 'v0.1.0')
  writeFileSync(path.join(app, 'apps/backend/.env'), [
    `POLICYDESK_APP_BASE_URL=http://localhost:${PORTS.web}`,
    `POLICYDESK_CORS_ORIGINS=["http://localhost:${PORTS.web}"]`,
    `POLICYDESK_UPDATE_REPOSITORY=${REPOSITORY}`,
    `POLICYDESK_UPDATE_API_URL=http://127.0.0.1:${PORTS.releases}`,
    `POLICYDESK_UPDATE_GIT_URL=${remote}`, '',
  ].join('\n'))
  writeFileSync(path.join(app, 'apps/client/.env'), `VITE_DATA_MODE=production\nVITE_API_BASE_URL=http://localhost:${PORTS.api}/api/v1\n`)
}

export function setLatest(tag) {
  writeFileSync(releasesFile, JSON.stringify({ latest: tag }))
}

const notes = {
  '0.1.0': 'The first release.',
  '0.2.0': '## ⚠️ Database changes\n\n- `20990101000000_sim_marker.sql`\n\n## New features\n\n- **sim:** a marker table',
  '0.3.0': '## Fixes\n\n- A release whose dependencies cannot be installed',
  '0.4.0': '## ⚠️ Database changes\n\n- `20990102000000_sim_half.sql`\n\n## Fixes\n\n- A release whose migration fails',
  '0.5.0': '## New features\n\n- A release that does not start',
}

function describe(tag) {
  return {
    tag_name: tag, draft: false, prerelease: false, html_url: `https://example.invalid/releases/${tag}`, published_at: '2026-01-01T00:00:00Z',
    body: notes[tag.slice(1)] ?? `Simulated release ${tag}`,
  }
}

// What GitHub's releases endpoints would answer: the list, the latest and one by tag. Releases
// newer than the one chosen as latest are not published yet.
function serveReleases() {
  createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost')
    const match = new RegExp(`^/repos/${REPOSITORY}/releases(?:/(latest|tags/(v[\\d.]+)))?$`).exec(url.pathname)
    const { latest } = JSON.parse(readFileSync(releasesFile, 'utf8'))
    const tags = spawnSync('git', ['tag', '--list', 'v*', '--sort=-version:refname'], { cwd: remote, encoding: 'utf8' }).stdout.split('\n').filter(Boolean)
    const published = tags.slice(Math.max(tags.indexOf(latest), 0))
    let body
    if (match && !match[1]) body = published.map(describe)
    else if (match) {
      const tag = match[2] ?? latest
      if (tags.includes(tag)) body = describe(tag)
    }
    response.writeHead(body ? 200 : 404, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify(body ?? { message: 'Not Found' }))
  }).listen(PORTS.releases, '127.0.0.1')
}

function down() {
  const pidFile = path.join(sim, 'releases.pid')
  if (existsSync(pidFile)) try { process.kill(Number(readFileSync(pidFile, 'utf8'))) } catch { /* already gone */ }
  // Everything is selected by this project's own label and names.
  const list = (...args) => spawnSync('docker', args, { encoding: 'utf8' }).stdout.split('\n').filter(Boolean)
  const label = `label=com.supabase.cli.project=${PROJECT}`
  const containers = list('ps', '-aq', '--filter', label)
  if (containers.length) spawnSync('docker', ['rm', '-f', ...containers], { stdio: 'ignore' })
  for (const volume of list('volume', 'ls', '-q', '--filter', label)) spawnSync('docker', ['volume', 'rm', volume], { stdio: 'ignore' })
  for (const network of [`supabase_loopback_${PROJECT}`, `supabase_network_${PROJECT}`]) spawnSync('docker', ['network', 'rm', network], { stdio: 'ignore' })
  rmSync(sim, { recursive: true, force: true })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, argument] = process.argv.slice(2)
  if (command === 'up') {
    build()
    setLatest('v0.2.0')
    const log = openSync(path.join(sim, 'releases.log'), 'w')
    const server = spawn(process.execPath, [fileURLToPath(import.meta.url), 'serve'], { detached: true, stdio: ['ignore', log, log] })
    server.unref()
    writeFileSync(path.join(sim, 'releases.pid'), String(server.pid))
    console.log(`Simulation ready.\n  installation: ${app} (v0.1.0)\n  remote:       ${remote}\n  releases API: http://127.0.0.1:${PORTS.releases}\n  Next: cd "${app}" && pnpm start`)
  } else if (command === 'serve') serveReleases()
  else if (command === 'latest') setLatest(argument)
  else if (command === 'down') down()
  else console.log('Usage: node update-sim.mjs up | latest <tag> | down')
}
