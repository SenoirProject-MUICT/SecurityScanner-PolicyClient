// Installs the apt packages Playwright needs for Chromium. On GitHub's Ubuntu runners the apt
// mirror can be very slow, so the .deb files are kept in a cache written by actions/cache and
// installed with dpkg, without a network update. When the cache is empty or incomplete, the
// Playwright command runs as before, with apt timeouts and retries, and the .deb files it
// downloads are saved for the next job.
//
// CLI: node scripts/ci/playwright-deps.mjs
import { spawnSync } from 'node:child_process'
import {
  copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export const CACHE_DIR = path.join(homedir(), '.cache', 'playwright-deps')
export const MANIFEST = 'debs.txt'
const ARCHIVES = '/var/cache/apt/archives'
const APT_CONF = '/etc/apt/apt.conf.d/99-ci-apt-timeouts'
// Bounded downloads so one stalled mirror cannot use the whole job.
const APT_CONF_TEXT = [
  'Acquire::Retries "3";',
  'Acquire::http::Timeout "20";',
  'Acquire::https::Timeout "20";',
  // Keep the .deb files in /var/cache/apt/archives so the step can cache them.
  'APT::Keep-Downloaded-Packages "true";',
  '',
].join('\n')

const PACKAGE_NAME = /^[a-z0-9][a-z0-9+.-]*$/

/** The apt packages from `playwright install-deps --dry-run chromium`, in order. */
export function parsePackages(dryRunOutput) {
  const line = String(dryRunOutput).split(/\r?\n/).find((text) => text.includes('--no-install-recommends'))
  if (!line) throw new Error('playwright install-deps --dry-run printed no apt-get install command')
  const after = line.slice(line.indexOf('--no-install-recommends') + '--no-install-recommends'.length)
  const packages = []
  for (const raw of after.trim().split(/\s+/)) {
    const token = raw.replace(/["']$/, '')
    if (!PACKAGE_NAME.test(token)) break
    packages.push(token)
    if (token !== raw) break
  }
  const unique = [...new Set(packages)]
  if (!unique.length) throw new Error('playwright install-deps --dry-run printed no packages')
  return unique
}

/** Absolute paths of the cached .deb files, or null when the cache is missing or incomplete. */
export function cachedDebs(cacheDir = CACHE_DIR) {
  let names
  try {
    names = readFileSync(path.join(cacheDir, MANIFEST), 'utf8').split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  } catch {
    return null
  }
  if (!names.length) return null
  const files = []
  for (const name of names) {
    if (!name.endsWith('.deb') || name !== path.basename(name)) return null
    const file = path.join(cacheDir, name)
    if (!existsSync(file)) return null
    files.push(file)
  }
  return files
}

export function manifestText(names) {
  return `${[...names].sort().join('\n')}\n`
}

/** Packages whose dpkg status is not "install ok installed", from `dpkg-query` output. */
export function notInstalled(packages, queryOutput) {
  const statuses = new Map()
  for (const line of String(queryOutput).split('\n')) {
    const tab = line.indexOf('\t')
    if (tab > 0) statuses.set(line.slice(0, tab).trim(), line.slice(tab + 1).trim())
  }
  return packages.filter((name) => statuses.get(name) !== 'install ok installed')
}

/**
 * dpkg arguments for cached files. --auto-deconfigure is needed when a cached package breaks the
 * older one on the runner image (libasound2-data breaks libasound2t64); the conffile flags keep
 * dpkg from asking questions in CI.
 */
export function dpkgArgs(files) {
  return ['-i', '--auto-deconfigure', '--force-confdef', '--force-confold', ...files]
}

/** .deb files in dir that were downloaded during this run: new names, or an old name written again. */
export function downloadedDebs(dir, before, startedAt) {
  let names
  try {
    names = readdirSync(dir).filter((name) => name.endsWith('.deb'))
  } catch {
    return []
  }
  return names.filter((name) => {
    if (!before.has(name)) return true
    try {
      return statSync(path.join(dir, name)).mtimeMs >= startedAt - 1000
    } catch {
      return false
    }
  })
}

function run(command, args, options = {}) {
  return spawnSync(command, args, { stdio: 'inherit', ...options })
}

function playwright(args) {
  return run('pnpm', ['exec', 'playwright', ...args])
}

function packageList() {
  const result = spawnSync('pnpm', ['exec', 'playwright', 'install-deps', '--dry-run', 'chromium'], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error((result.stderr || result.stdout || '').trim() || `exit ${result.status}`)
  return parsePackages(result.stdout)
}

// Null when every package is installed and dpkg has nothing half-configured; otherwise the reason.
function verifyInstalled(packages) {
  const query = spawnSync('dpkg-query', ['-W', '-f=${Package}\\t${Status}\\n', ...packages], { encoding: 'utf8' })
  const missing = notInstalled(packages, query.stdout ?? '')
  const audit = spawnSync('dpkg', ['--audit'], { encoding: 'utf8' })
  const auditOutput = (audit.stdout ?? '').trim()
  if (missing.length === 0 && audit.status === 0 && !auditOutput) return null
  return JSON.stringify({ missing, audit: auditOutput })
}

function writeAptConf() {
  const result = spawnSync('sudo', ['tee', APT_CONF], { input: APT_CONF_TEXT, stdio: ['pipe', 'ignore', 'inherit'] })
  if (result.status !== 0) console.log(`playwright-deps: could not write ${APT_CONF}; apt keeps its default timeouts.`)
}

function cacheDownloaded(cacheDir, before, startedAt) {
  const names = downloadedDebs(ARCHIVES, before, startedAt)
  if (!names.length) {
    console.log('playwright-deps: apt downloaded no new .deb files, so nothing was cached.')
    return
  }
  mkdirSync(cacheDir, { recursive: true })
  for (const entry of readdirSync(cacheDir)) rmSync(path.join(cacheDir, entry), { recursive: true, force: true })
  for (const name of names) copyFileSync(path.join(ARCHIVES, name), path.join(cacheDir, name))
  writeFileSync(path.join(cacheDir, MANIFEST), manifestText(names))
  console.log(`playwright-deps: cached ${names.length} .deb files in ${cacheDir} for the next job.`)
}

function main() {
  const cacheDir = CACHE_DIR
  let packages = []
  try {
    packages = packageList()
  } catch (error) {
    console.log(`playwright-deps: could not read Playwright's package list (${error.message}); using the fallback.`)
  }

  const files = packages.length ? cachedDebs(cacheDir) : null
  let cachedAttemptFailed = false
  if (files) {
    console.log(`playwright-deps: installing ${files.length} cached .deb files from ${cacheDir}.`)
    const install = run('sudo', ['dpkg', ...dpkgArgs(files)])
    const problem = install.status === 0 ? verifyInstalled(packages) : 'dpkg -i failed'
    if (problem === null) {
      const browser = playwright(['install', '--only-shell', 'chromium'])
      process.exit(browser.status ?? 1)
    }
    cachedAttemptFailed = true
    console.log(`playwright-deps: the cached packages did not install cleanly (${problem}); using the fallback.`)
    run('sudo', ['dpkg', '--configure', '-a'])
  } else if (packages.length) {
    console.log('playwright-deps: no complete .deb cache; using the Playwright fallback.')
  }

  writeAptConf()
  if (cachedAttemptFailed) {
    // Repair anything the cached attempt left half-configured before Playwright runs apt.
    if (run('sudo', ['apt-get', 'update']).status === 0) run('sudo', ['apt-get', 'install', '-f', '-y'])
  }
  const startedAt = Date.now()
  let before = new Set()
  try {
    before = new Set(readdirSync(ARCHIVES))
  } catch {
    before = new Set()
  }
  const fallback = playwright(['install', '--with-deps', '--only-shell', 'chromium'])
  if (fallback.status !== 0) process.exit(fallback.status ?? 1)
  cacheDownloaded(cacheDir, before, startedAt)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
