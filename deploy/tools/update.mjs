import { randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Worker } from 'node:worker_threads'
import { DEFAULT_BACKUP_DIR, createBackup, parsePostgresMajor } from './backup.mjs'
import { runCompose } from './compose.mjs'
import { fail, readFile, version } from './release.mjs'
import { ownsCommand, writeAsset, writeCommand } from './recovery.mjs'
import {
  cleanupFailedVolumes,
  clearUpdateJournal,
  readUpdateJournal,
  rollbackUpdate,
  writeUpdateJournal,
} from './rollback.mjs'
import { API_IDS, prepareDirectory, prepareUpdateDir, readRequestFile, readState, writeAtomic, writeState, writeStatus } from './state.mjs'
import { cleanEnv, verifyRelease } from './verify.mjs'

export const UPDATE_REPOSITORY = 'SenoirProject-MUICT/SecurityScanner-PolicyClient'
export const UPDATE_API_URL = 'https://api.github.com'
export const UPDATE_RELEASE_BASE = `https://github.com/${UPDATE_REPOSITORY}/releases/download`
export const DEFAULT_MIN_FREE_BYTES = 2 * 1024 * 1024 * 1024
export const PAUSE_REFRESH_MS = 5 * 60 * 1000
export const DEFAULT_DRAIN_MS = 3000
export const RECOVERY_UNIT = 'zentra-update-recover.service'
export const PAUSE_GATE_UNIT = 'zentra-update-pause.service'
export const RECOVERY_UNITS = Object.freeze([PAUSE_GATE_UNIT, RECOVERY_UNIT])
export const REQUEST_PATH_UNIT = 'zentra-update.path'
export const REQUEST_SERVICE_UNIT = 'zentra-update.service'
export const REQUEST_UNITS = Object.freeze([REQUEST_PATH_UNIT, REQUEST_SERVICE_UNIT])
export const UPDATE_UNITS = Object.freeze([...RECOVERY_UNITS, ...REQUEST_UNITS])
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/
export const RELEASE_ASSETS = Object.freeze([
  'release.json',
  'release.json.sigstore.json',
  'compose.yml',
  'compose.ports.yml',
  'compose.proxy.yml',
  'database/roles.sql',
  'database/pg_hba.conf',
  'router/Caddyfile',
])
const REQUIRED_RELEASE_ASSETS = RELEASE_ASSETS.map(name => name.split('/').at(-1))
const MAX_ASSET_BYTES = 4 << 20
const TAG_PATTERN = /^v((?:0|[1-9]\d{0,14})(?:\.(?:0|[1-9]\d{0,14})){2})$/

export const UPDATE_STEPS = Object.freeze([
  { id: 'check', label: 'Check the release' },
  { id: 'download', label: 'Download the release' },
  { id: 'pause', label: 'Pause Zentra' },
  { id: 'backup', label: 'Back up your data' },
  { id: 'migrate', label: 'Update the database' },
  { id: 'start', label: 'Start the new version' },
  { id: 'verify', label: 'Test the new version' },
  { id: 'open', label: 'Open Zentra' },
])

export function compareVersions(a, b) {
  const left = String(a).replace(/^v/, '').split('.')
  const right = String(b).replace(/^v/, '').split('.')
  for (let i = 0; i < 3; i++) {
    const diff = Number(left[i]) - Number(right[i])
    if (diff !== 0) return diff
  }
  return 0
}

export function isNewerVersion(candidate, installed) {
  return compareVersions(candidate, installed) > 0
}

function normalizeTag(raw) {
  if (typeof raw !== 'string') fail('bad-command', 'Enter a version like v1.5.0.')
  const trimmed = raw.trim()
  const tagged = trimmed.startsWith('v') ? trimmed : 'v' + trimmed
  if (!TAG_PATTERN.test(tagged) || !version(tagged.slice(1))) {
    fail('bad-command', 'Enter a version like v1.5.0.')
  }
  return tagged
}

export function validateUpdateArgs(args = []) {
  if (!Array.isArray(args)) fail('bad-command', 'Run sudo zentra help.')
  if (args.length === 0) return { mode: 'update' }
  if (args.length === 1 && args[0] === '--check') return { mode: 'check' }
  if (args.length === 1 && args[0] === 'install-units') return { mode: 'install-units' }
  if (args[0] === '--from-request') {
    if (args.length !== 1) fail('bad-command', 'Use: sudo zentra update --from-request')
    return { mode: 'from-request' }
  }
  if (args[0] === 'repair') {
    if (args.length === 1) return { mode: 'repair', onBoot: false }
    if (args.length === 2 && args[1] === '--on-boot') return { mode: 'repair', onBoot: true }
    fail('bad-command', 'Use: sudo zentra update repair')
  }
  if (args[0] === '--version') {
    if (args.length !== 2) fail('bad-command', 'Use: sudo zentra update --version <tag>')
    return { mode: 'update', version: normalizeTag(args[1]) }
  }
  fail('bad-command', 'Use: sudo zentra update [--check | --version <tag> | repair]')
}

function makeSteps() {
  return UPDATE_STEPS.map(step => ({ ...step, state: 'pending' }))
}

function setStep(steps, id, state, detail) {
  const step = steps.find(item => item.id === id)
  if (!step) return
  step.state = state
  if (detail !== undefined) step.detail = detail
  else delete step.detail
}

function makeToken() {
  return randomBytes(32).toString('base64url')
}

const HEARTBEAT_WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads')
let currentStatus = workerData.status
let stopped = false
let timer = null

parentPort.on('message', msg => {
  if (msg && msg.type === 'status') {
    currentStatus = msg.status
  } else if (msg && msg.type === 'stop') {
    stopped = true
    if (timer) {
      clearInterval(timer)
      timer = null
    }
    parentPort.close()
  }
})

import(workerData.stateModuleUrl).then(({ prepareUpdateDir, writeStatus }) => {
  if (stopped) return
  const tick = () => {
    if (stopped) return
    try {
      prepareUpdateDir(workerData.updateDir, workerData.owner)
      writeStatus(workerData.updateDir, { ...currentStatus, paused: true }, workerData.owner)
    } catch {
      // Best-effort background refresh; foreground steps also refresh synchronously.
    }
  }
  timer = setInterval(tick, workerData.intervalMs)
}).catch(() => {
  parentPort.close()
})
`

// Rewrites status.json atomically (mode 0640, owned by API user 10001) on a dedicated worker thread
// so synchronous backup work (spawnSync, file copies, hashing) cannot stall the refresh past the
// API's 15-minute silence timeout.
export function createPauseHeartbeat({
  updateDir,
  getStatus,
  owner = API_IDS,
  intervalMs = PAUSE_REFRESH_MS,
}) {
  let worker = null
  let exitPromise = null
  let active = false

  const writeSync = () => {
    const status = { ...getStatus(), paused: true }
    prepareUpdateDir(updateDir, owner)
    writeStatus(updateDir, status, owner)
    return status
  }

  return {
    start() {
      active = true
      const initial = writeSync()
      worker = new Worker(HEARTBEAT_WORKER_SOURCE, {
        eval: true,
        workerData: {
          updateDir,
          owner,
          intervalMs,
          status: initial,
          stateModuleUrl: new URL('./state.mjs', import.meta.url).href,
        },
      })
      exitPromise = new Promise(resolve => {
        worker.once('exit', resolve)
        worker.once('error', resolve)
      })
      worker.unref?.()
    },
    refresh() {
      if (!active) return
      const next = writeSync()
      worker?.postMessage({ type: 'status', status: next })
    },
    async stop() {
      active = false
      const current = worker
      const done = exitPromise
      worker = null
      exitPromise = null
      if (!current) return
      // Re-ref while shutting down so the event loop waits for the worker to finish any atomic write.
      current.ref?.()
      try {
        current.postMessage({ type: 'stop' })
      } catch {
        // Worker may already have exited.
      }
      let timeout
      await Promise.race([
        done,
        new Promise(resolve => {
          timeout = setTimeout(async () => {
            try { await current.terminate() } catch { /* ignore */ }
            resolve()
          }, 5000)
          timeout.unref?.()
        }),
      ])
      if (timeout) clearTimeout(timeout)
    },
  }
}

export function checkDiskSpace({ targetPath, minBytes = DEFAULT_MIN_FREE_BYTES, statfs = fs.statfsSync }) {
  let target = targetPath
  while (!fs.existsSync(target)) {
    const parent = path.dirname(target)
    if (parent === target) break
    target = parent
  }
  let stat
  try {
    stat = statfs(target)
  } catch {
    fail('disk-space', 'Could not check free disk space.')
  }
  const available = Number(stat.bavail) * Number(stat.bsize)
  if (!Number.isFinite(available) || available < minBytes) {
    const neededMb = Math.ceil(minBytes / (1024 * 1024))
    fail('disk-space', `Not enough free disk space for an update. Free at least ${neededMb} MB and try again.`)
  }
  return available
}

export async function fetchLatestRelease({
  apiUrl = UPDATE_API_URL,
  repository = UPDATE_REPOSITORY,
  fetchImpl = fetch,
} = {}) {
  const url = `${apiUrl.replace(/\/$/, '')}/repos/${repository}/releases?per_page=100`
  const response = await fetchImpl(url, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'zentra-updater' },
    signal: AbortSignal.timeout(30_000),
  })
  if (response.status === 404) return null
  if (!response.ok || (response.url && !response.url.startsWith('https:'))) {
    fail('update-failed', 'Could not reach GitHub to check for updates.')
  }
  const items = await response.json()
  if (!Array.isArray(items)) fail('update-failed', 'Could not read the release list from GitHub.')

  const candidates = []
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    if (item.draft || item.prerelease) continue
    if (typeof item.tag_name !== 'string' || !TAG_PATTERN.test(item.tag_name)) continue
    const names = new Set(
      (Array.isArray(item.assets) ? item.assets : [])
        .filter(asset => asset && typeof asset.name === 'string'
          && (!Object.hasOwn(asset, 'state') || asset.state === 'uploaded')
          && (!Object.hasOwn(asset, 'size') || (Number.isInteger(asset.size) && asset.size > 0)))
        .map(asset => asset.name),
    )
    if (REQUIRED_RELEASE_ASSETS.every(name => names.has(name))) {
      candidates.push(item.tag_name)
    }
  }
  if (!candidates.length) return null
  candidates.sort((a, b) => compareVersions(b, a))
  return candidates[0]
}

export async function downloadReleaseAssets({
  tag,
  targetDir,
  installed,
  baseUrl = UPDATE_RELEASE_BASE,
  fetchImpl = fetch,
  verifyFn = verifyRelease,
}) {
  const normalized = normalizeTag(tag)
  prepareDirectory(targetDir, 0o700)
  const base = `${baseUrl.replace(/\/$/, '')}/${normalized}`
  for (const name of RELEASE_ASSETS) {
    const assetName = name.split('/').at(-1)
    const response = await fetchImpl(`${base}/${assetName}`, {
      signal: AbortSignal.timeout(60_000),
    })
    if (!response.ok || (response.url && !response.url.startsWith('https:'))) {
      fail('update-failed', 'Could not download the release files from GitHub.')
    }
    const chunks = []
    let size = 0
    for await (const chunk of response.body) {
      size += chunk.length
      if (size > MAX_ASSET_BYTES) {
        fail('update-failed', 'A release file is larger than allowed.')
      }
      chunks.push(chunk)
    }
    writeAsset(targetDir, name, Buffer.concat(chunks))
  }
  return verifyFn({ dir: targetDir, tag: normalized, installed })
}

export function updateHostWrapper(commandPath, nextVersion, toolsImage) {
  if (!commandPath || !fs.existsSync(commandPath)) return
  const current = fs.readFileSync(commandPath, 'utf8')
  if (!ownsCommand(current)) return
  const updated = current
    .replace(/^version='[^']*'/m, `version='${nextVersion}'`)
    .replace(/^tools='[^']*'/m, `tools='${toolsImage}'`)
    .replace(/^set "version=[^"\r\n]*"/m, `set "version=${nextVersion}"`)
    .replace(/^set "tools=[^"\r\n]*"/m, `set "tools=${toolsImage}"`)
  writeCommand(commandPath, updated)
}

export function installRecoveryUnit({
  sourceDir = path.resolve(import.meta.dirname, 'systemd'),
  targetDir = fs.existsSync('/host-systemd') ? '/host-systemd' : '/etc/systemd/system',
  units = UPDATE_UNITS,
} = {}) {
  prepareDirectory(targetDir, 0o755)
  for (const unit of units) {
    const src = path.join(sourceDir, unit)
    if (!fs.existsSync(src)) fail('update-failed', `The startup unit ${unit} is missing from the tools image.`)
    writeAtomic(path.join(targetDir, unit), fs.readFileSync(src), { mode: 0o644 })
  }
  return { ok: true, unit: RECOVERY_UNIT, units: [...units], targetDir }
}

function normalizeRegistration(value) {
  const text = String(value ?? '').trim().toLowerCase()
  if (text === 't' || text === 'true') return 'true'
  if (text === 'f' || text === 'false') return 'false'
  if (text === '') return 'missing'
  return text
}

export function verifyNewVersion({ compose, targetVersion, targetRelease, openRegistrationBefore }) {
  // 1. Ready check (API reaches database).
  compose('checkReady')

  // 2. Right running API version.
  const runningVersion = String(compose('readVersion') ?? '').trim().replace(/^v/, '')
  if (runningVersion !== targetVersion) {
    fail('verify-failed', `Expected Zentra ${targetVersion}, but the running app reported ${runningVersion || 'unknown'}.`)
  }

  // 3. All release migrations applied.
  const applied = new Set(
    String(compose('readMigrations') ?? '')
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean),
  )
  const expected = Object.keys(targetRelease?.migrations ?? {}).map(name => name.split('_')[0])
  const missing = expected.filter(id => !applied.has(id))
  if (missing.length) {
    fail('verify-failed', `Missing database migration(s): ${missing.slice(0, 5).join(', ')}.`)
  }

  // 4. Sign-in service healthy.
  compose('checkAuth')

  // 5. Registration setting unchanged.
  if (openRegistrationBefore !== undefined) {
    const after = normalizeRegistration(compose('readOpenRegistration'))
    if (after !== openRegistrationBefore) {
      fail('verify-failed', 'The open registration setting changed during the update.')
    }
  }
}

function defaultComposeFor({ etcDir }) {
  return ({ release, releaseDir }) => (action, service, options) =>
    runCompose({ action, service, ...options, release, releaseDir, etcDir })
}

function promoteStagingDir(stagingDir, targetDir) {
  const backupOld = targetDir + '.old-' + randomBytes(3).toString('hex')
  let movedOld = false
  try {
    if (fs.existsSync(targetDir)) {
      fs.renameSync(targetDir, backupOld)
      movedOld = true
    }
    fs.renameSync(stagingDir, targetDir)
    if (movedOld) fs.rmSync(backupOld, { recursive: true, force: true })
  } catch (error) {
    if (movedOld && !fs.existsSync(targetDir) && fs.existsSync(backupOld)) {
      fs.renameSync(backupOld, targetDir)
    }
    throw error
  }
}

function cleanupStagingDirs(releasesRoot) {
  if (!fs.existsSync(releasesRoot)) return
  for (const name of fs.readdirSync(releasesRoot)) {
    if (name.startsWith('.staging-')) {
      fs.rmSync(path.join(releasesRoot, name), { recursive: true, force: true })
    }
  }
}

export async function checkUpdate({
  etcDir = '/etc/zentra',
  releasesRoot = '/opt/zentra/releases',
  installed,
  targetTag,
  minFreeBytes = DEFAULT_MIN_FREE_BYTES,
  fetchImpl = fetch,
  statfs = fs.statfsSync,
  downloadFn = downloadReleaseAssets,
  verifyFn = verifyRelease,
} = {}) {
  const journal = readUpdateJournal(etcDir)
  if (journal && journal.phase !== 'idle') {
    fail('unfinished-update', 'A previous update did not finish. Run sudo zentra update repair first.')
  }
  const resolvedTag = targetTag ? normalizeTag(targetTag) : await fetchLatestRelease({ fetchImpl })
  if (!resolvedTag) {
    return { ok: true, updateAvailable: false, currentVersion: installed, message: 'No newer release is published yet.' }
  }
  const nextVersion = resolvedTag.slice(1)
  if (!isNewerVersion(nextVersion, installed)) {
    if (targetTag) fail('older-version', `Zentra ${nextVersion} is not newer than the installed version ${installed}.`)
    return { ok: true, updateAvailable: false, currentVersion: installed, message: `Zentra ${installed} is up to date.` }
  }
  checkDiskSpace({ targetPath: releasesRoot, minBytes: minFreeBytes, statfs })

  prepareDirectory(releasesRoot, 0o700)
  const stagingDir = path.join(releasesRoot, `.staging-check-${nextVersion}-${randomBytes(4).toString('hex')}`)
  try {
    const release = await downloadFn({ tag: resolvedTag, targetDir: stagingDir, installed, fetchImpl, verifyFn })
    return {
      ok: true,
      updateAvailable: true,
      currentVersion: installed,
      targetVersion: release.version,
      targetTag: release.tag,
      message: `Zentra ${release.version} is available and verified.`,
    }
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true })
  }
}

export async function runUpdate({
  etcDir = '/etc/zentra',
  updateDir = '/var/lib/zentra/update',
  backupsDir = DEFAULT_BACKUP_DIR,
  releasesRoot = '/opt/zentra/releases',
  storageDir,
  commandPath = '/host-bin/zentra',
  installed,
  fromRelease,
  targetTag,
  requestToken,
  onStatusWritten,
  owner = API_IDS,
  minFreeBytes = DEFAULT_MIN_FREE_BYTES,
  drainMs = DEFAULT_DRAIN_MS,
  pauseRefreshMs = PAUSE_REFRESH_MS,
  fetchImpl = fetch,
  statfs = fs.statfsSync,
  downloadFn = downloadReleaseAssets,
  verifyFn = verifyRelease,
  createBackupFn = createBackup,
  composeFor = defaultComposeFor({ etcDir }),
  run = spawnSync,
  print = () => {},
  now = () => new Date(),
} = {}) {
  if (requestToken !== undefined && (typeof requestToken !== 'string' || !TOKEN_PATTERN.test(requestToken))) {
    fail('bad-request', 'Invalid update request.')
  }
  const existingJournal = readUpdateJournal(etcDir)
  if (existingJournal && existingJournal.phase !== 'idle') {
    fail('unfinished-update', 'A previous update did not finish. Run sudo zentra update repair first.')
  }
  const previousFailedVolumes = existingJournal?.failedVolumes ?? []
  const token = requestToken ?? makeToken()
  const startedAt = now().toISOString()
  const steps = makeSteps()
  let targetVersion = targetTag ? normalizeTag(targetTag).slice(1) : null
  let statusMessage = ''
  let currentState = 'running'

  const snapshot = (overrides = {}) => ({
    token,
    from: installed,
    ...(targetVersion ? { to: targetVersion } : {}),
    startedAt,
    state: currentState,
    rolledBack: false,
    message: statusMessage,
    log: [],
    steps,
    ...overrides,
  })

  const writeUnpaused = (extra) => {
    prepareUpdateDir(updateDir, owner)
    writeStatus(updateDir, { ...snapshot(extra), paused: false }, owner)
  }

  const clearOrIdleJournal = () => {
    if (previousFailedVolumes.length) {
      writeUpdateJournal(etcDir, { format: 1, phase: 'idle', failedVolumes: previousFailedVolumes })
    } else {
      clearUpdateJournal(etcDir)
    }
  }

  const heartbeat = createPauseHeartbeat({
    updateDir,
    owner,
    intervalMs: pauseRefreshMs,
    getStatus: () => snapshot({ paused: true }),
  })

  const fromReleaseDir = path.join(releasesRoot, installed)
  let previousCompose = null
  const getPreviousCompose = () => {
    previousCompose ??= composeFor({ release: fromRelease, releaseDir: fromReleaseDir })
    return previousCompose
  }

  // Step 1: Check the release (nothing changed on failure).
  setStep(steps, 'check', 'running')
  if (requestToken) {
    writeUpdateJournal(etcDir, {
      format: 1,
      phase: 'check',
      fromVersion: installed,
      ...(targetVersion ? { toVersion: targetVersion } : {}),
      token,
      startedAt,
      ...(previousFailedVolumes.length ? { failedVolumes: previousFailedVolumes } : {}),
    })
    writeUnpaused()
    onStatusWritten?.()
  }
  let resolvedTag
  try {
    resolvedTag = targetTag ? normalizeTag(targetTag) : await fetchLatestRelease({ fetchImpl })
    if (!resolvedTag) {
      setStep(steps, 'check', 'done', 'Already up to date')
      if (requestToken) {
        currentState = 'succeeded'
        statusMessage = `Zentra ${installed} is up to date.`
        writeUnpaused({ finishedAt: now().toISOString() })
        clearOrIdleJournal()
      }
      return { ok: true, updateAvailable: false, from: installed, to: installed, rolledBack: false }
    }
    targetVersion = resolvedTag.slice(1)
    if (!isNewerVersion(targetVersion, installed)) {
      fail('older-version', `Zentra ${targetVersion} is not newer than the installed version ${installed}.`)
    }
    checkDiskSpace({ targetPath: releasesRoot, minBytes: minFreeBytes, statfs })
    setStep(steps, 'check', 'done')
  } catch (error) {
    setStep(steps, 'check', 'failed', error.message)
    currentState = 'failed'
    statusMessage = error.message
    writeUnpaused({ finishedAt: now().toISOString() })
    clearOrIdleJournal()
    throw error
  }

  // Step 2: Download and verify the release (nothing changed on failure).
  setStep(steps, 'download', 'running')
  if (requestToken) {
    writeUpdateJournal(etcDir, {
      format: 1,
      phase: 'download',
      fromVersion: installed,
      toVersion: targetVersion,
      token,
      startedAt,
      ...(previousFailedVolumes.length ? { failedVolumes: previousFailedVolumes } : {}),
    })
  }
  prepareDirectory(releasesRoot, 0o700)
  const stagingDir = path.join(releasesRoot, `.staging-${targetVersion}-${randomBytes(4).toString('hex')}`)
  const targetReleaseDir = path.join(releasesRoot, targetVersion)
  let targetRelease
  let targetCompose
  try {
    targetRelease = await downloadFn({ tag: resolvedTag, targetDir: stagingDir, installed, fetchImpl, verifyFn })
    promoteStagingDir(stagingDir, targetReleaseDir)
    targetCompose = composeFor({ release: targetRelease, releaseDir: targetReleaseDir })
    targetCompose('pull')
    // compose.yml has no tools service, so explicitly pull the verified tools digest before pausing.
    const toolsPull = run('docker', ['pull', '--quiet', targetRelease.images.tools], {
      env: { ...cleanEnv, DOCKER_HOST: 'unix:///var/run/docker.sock' },
      encoding: 'utf8',
      timeout: 300_000,
    })
    if (toolsPull?.status !== 0 || toolsPull?.error) {
      fail('update-failed', 'Could not download the Zentra tools image. Nothing was changed.')
    }
    setStep(steps, 'download', 'done')
  } catch (error) {
    fs.rmSync(stagingDir, { recursive: true, force: true })
    setStep(steps, 'download', 'failed', error.message)
    currentState = 'failed'
    statusMessage = error.message
    writeUnpaused({ finishedAt: now().toISOString() })
    clearOrIdleJournal()
    return {
      ok: false,
      phase: 'download',
      reason: error.code === 'signature' || error.code === 'changed-file' ? 'signature' : (error.code ?? 'download'),
      rolledBack: false,
      error,
    }
  }

  // Shared handler when Step 3 (pause) or Step 4 (backup) fails before migration.
  // Keeps the active journal phase intact and paused:true if resuming the previous app fails.
  const finishPreMigrationFailure = async ({ phase, error, needsResume }) => {
    setStep(steps, phase, 'failed', error.message)
    let resumeFailed = false
    if (needsResume) {
      try {
        getPreviousCompose()('up')
        getPreviousCompose()('checkReady')
      } catch {
        resumeFailed = true
      }
    }
    if (resumeFailed) {
      statusMessage = `Update failed during ${phase} and restarting Zentra ${installed} did not finish. Run sudo zentra update repair.`
      currentState = 'failed'
      heartbeat.refresh()
      await heartbeat.stop()
      return { ok: false, phase, rolledBack: false, resumeFailed: true, error }
    }
    await heartbeat.stop()
    currentState = 'failed'
    statusMessage = error.message
    writeUnpaused({ finishedAt: now().toISOString() })
    try { getPreviousCompose()('syncRepositories') } catch { /* best effort */ }
    if (previousFailedVolumes.length) {
      writeUpdateJournal(etcDir, { format: 1, phase: 'idle', failedVolumes: previousFailedVolumes })
    } else {
      clearUpdateJournal(etcDir)
    }
    return { ok: false, phase, rolledBack: false, error }
  }

  // Step 3: Pause Zentra and gracefully stop web, api and jobs so no in-flight write can race the backup.
  let openRegistrationBefore
  let appStopped = false
  let stopAttempted = false
  setStep(steps, 'pause', 'running')
  try {
    writeUpdateJournal(etcDir, {
      format: 1,
      phase: 'pause',
      fromVersion: installed,
      toVersion: targetVersion,
      token,
      startedAt,
      ...(previousFailedVolumes.length ? { failedVolumes: previousFailedVolumes } : {}),
    })
    heartbeat.start()
    if (drainMs > 0) await delay(drainMs)
    stopAttempted = true
    getPreviousCompose()('stopApp')
    appStopped = true
    openRegistrationBefore = normalizeRegistration(getPreviousCompose()('readOpenRegistration'))
    setStep(steps, 'pause', 'done')
  } catch (error) {
    return finishPreMigrationFailure({ phase: 'pause', error, needsResume: stopAttempted })
  }

  // Step 4: Automatic pre-update backup (opens again on failure).
  let backupId
  setStep(steps, 'backup', 'running')
  try {
    writeUpdateJournal(etcDir, {
      format: 1,
      phase: 'backup',
      fromVersion: installed,
      toVersion: targetVersion,
      openRegistrationBefore,
      token,
      startedAt,
      ...(previousFailedVolumes.length ? { failedVolumes: previousFailedVolumes } : {}),
    })
    heartbeat.refresh()
    const effectiveStorageDir = storageDir ?? (fs.existsSync('/mnt/zentra-storage') ? '/mnt/zentra-storage' : undefined)
    const created = createBackupFn({
      etcDir,
      backupsDir,
      storageDir: effectiveStorageDir,
      version: installed,
      postgres: fromRelease.postgres,
      kind: 'pre-update',
      paused: true,
      now: now(),
      run,
      print,
    })
    if (Array.isArray(created?.manifest?.changedFiles) && created.manifest.changedFiles.length > 0) {
      fail(
        'backup-failed',
        `The pre-update backup is incomplete (${created.manifest.changedFiles.length} file(s) changed during copy). Nothing was migrated.`,
      )
    }
    backupId = created.manifest.id
    writeUpdateJournal(etcDir, {
      format: 1,
      phase: 'backup',
      fromVersion: installed,
      toVersion: targetVersion,
      backupId,
      openRegistrationBefore,
      token,
      startedAt,
      ...(previousFailedVolumes.length ? { failedVolumes: previousFailedVolumes } : {}),
    })
    heartbeat.refresh()
    setStep(steps, 'backup', 'done')
  } catch (error) {
    return finishPreMigrationFailure({ phase: 'backup', error, needsResume: true })
  }

  // Helper to roll back cleanly on step 5, 6, or 7 failure.
  const goBack = async (phase, error) => {
    setStep(steps, phase, 'failed', error.message)
    try {
      const rb = await rollbackUpdate({
        etcDir,
        updateDir,
        backupsDir,
        backupId,
        fromVersion: installed,
        fromRelease,
        toVersion: targetVersion,
        composePrevious: getPreviousCompose(),
        token,
        startedAt,
        steps,
        message: `Update to ${targetVersion} failed during ${phase}. Zentra rolled back to ${installed}.`,
        owner,
        run,
        print,
        now,
        onHeartbeat: () => heartbeat.refresh(),
        onBeforeUnpause: () => heartbeat.stop(),
      })
      return { ok: false, phase, rolledBack: true, failedVolumes: rb.failedVolumes, error }
    } finally {
      await heartbeat.stop()
    }
  }

  // Step 5: Stop old app and update the database (goes back on failure).
  setStep(steps, 'migrate', 'running')
  try {
    writeUpdateJournal(etcDir, {
      format: 1,
      phase: 'migrate',
      fromVersion: installed,
      toVersion: targetVersion,
      backupId,
      openRegistrationBefore,
      token,
      startedAt,
      ...(previousFailedVolumes.length ? { failedVolumes: previousFailedVolumes } : {}),
    })
    if (readState(etcDir)) writeState(etcDir, { installed, installing: targetVersion })
    heartbeat.refresh()
    if (!appStopped) getPreviousCompose()('stopApp')
    targetCompose('startCore')
    targetCompose('migrate')
    setStep(steps, 'migrate', 'done')
  } catch (error) {
    return goBack('migrate', error)
  }

  // Step 6: Start the new version (goes back on failure).
  setStep(steps, 'start', 'running')
  try {
    writeUpdateJournal(etcDir, {
      format: 1,
      phase: 'start',
      fromVersion: installed,
      toVersion: targetVersion,
      backupId,
      openRegistrationBefore,
      token,
      startedAt,
      ...(previousFailedVolumes.length ? { failedVolumes: previousFailedVolumes } : {}),
    })
    heartbeat.refresh()
    // Start only the private API and its dependencies for verification so web and jobs stay
    // offline if this tools container exits before Step 8 commits.
    targetCompose('private')
    setStep(steps, 'start', 'done')
  } catch (error) {
    return goBack('start', error)
  }

  // Step 7: Test the new version (goes back on failure).
  setStep(steps, 'verify', 'running')
  try {
    writeUpdateJournal(etcDir, {
      format: 1,
      phase: 'verify',
      fromVersion: installed,
      toVersion: targetVersion,
      backupId,
      openRegistrationBefore,
      token,
      startedAt,
      ...(previousFailedVolumes.length ? { failedVolumes: previousFailedVolumes } : {}),
    })
    heartbeat.refresh()
    verifyNewVersion({ compose: targetCompose, targetVersion, targetRelease, openRegistrationBefore })
    setStep(steps, 'verify', 'done')
  } catch (error) {
    return goBack('verify', error)
  }

  // Step 8: Open Zentra. After this point there is NO automatic rollback.
  setStep(steps, 'open', 'running')
  writeUpdateJournal(etcDir, {
    format: 1,
    phase: 'opening',
    fromVersion: installed,
    toVersion: targetVersion,
    backupId,
    openRegistrationBefore,
    token,
    startedAt,
    ...(previousFailedVolumes.length ? { failedVolumes: previousFailedVolumes } : {}),
  })
  if (readState(etcDir)) writeState(etcDir, { installed: targetVersion, installing: null })
  updateHostWrapper(commandPath, targetVersion, targetRelease.images.tools)
  targetCompose('up')
  await heartbeat.stop()
  setStep(steps, 'open', 'done')
  currentState = 'succeeded'
  statusMessage = `Updated to Zentra ${targetVersion}.`
  writeUnpaused({ finishedAt: now().toISOString() })

  // Best-effort repository sync because webhooks were refused during the pause.
  try {
    targetCompose('syncRepositories')
  } catch {
    print('Warning: Could not run repository sync after opening Zentra. Run a manual sync later.')
  }

  // Remove old failed rollback volumes only after this good update opened cleanly.
  if (previousFailedVolumes.length) {
    cleanupFailedVolumes({ etcDir, run, print })
  }
  clearUpdateJournal(etcDir)
  print(`Zentra updated to ${targetVersion}.`)
  return {
    ok: true,
    from: installed,
    to: targetVersion,
    backupId,
    rolledBack: false,
  }
}

export async function runUpdateFromRequest({
  updateDir = '/var/lib/zentra/update',
  expectedUid = API_IDS.uid,
  fromRelease,
  getFromRelease,
  ...options
} = {}) {
  let dirStat
  try {
    dirStat = fs.lstatSync(updateDir)
  } catch (error) {
    if (error.code === 'ENOENT') return { ok: true, skipped: true, reason: 'missing' }
    fail('bad-request', 'Invalid update request.')
  }
  if (!dirStat.isDirectory()) fail('bad-request', 'Invalid update request.')

  const reqPath = path.join(updateDir, 'request.json')
  const processingPath = path.join(updateDir, '.request.processing')
  fs.rmSync(processingPath, { force: true })

  const entry = fs.lstatSync(reqPath, { throwIfNoEntry: false })
  if (!entry) return { ok: true, skipped: true, reason: 'missing' }
  if (entry.isDirectory()) fail('bad-request', 'Invalid update request.')

  try {
    fs.renameSync(reqPath, processingPath)
  } catch (error) {
    if (error.code === 'ENOENT') return { ok: true, skipped: true, reason: 'cancelled' }
    fail('bad-request', 'Invalid update request.')
  }

  let request
  try {
    request = readRequestFile(processingPath, { expectedUid })
    if (!request) return { ok: true, skipped: true, reason: 'cancelled' }

    let resolvedFromRelease = fromRelease
    if (resolvedFromRelease === undefined && typeof getFromRelease === 'function') {
      try {
        resolvedFromRelease = getFromRelease()
      } catch (error) {
        const journal = options.etcDir ? readUpdateJournal(options.etcDir) : null
        if (!journal || journal.phase === 'idle') {
          const owner = options.owner ?? API_IDS
          const now = options.now ?? (() => new Date())
          prepareUpdateDir(updateDir, owner)
          writeStatus(updateDir, {
            token: request.token,
            ...(options.installed ? { from: options.installed } : {}),
            to: request.version.slice(1),
            state: 'failed',
            paused: false,
            rolledBack: false,
            message: 'Could not verify the currently installed release.',
            steps: [],
            log: [],
            finishedAt: now().toISOString(),
          }, owner)
        }
        throw error
      }
    }

    return await runUpdate({
      ...options,
      updateDir,
      fromRelease: resolvedFromRelease,
      targetTag: request.version,
      requestToken: request.token,
      onStatusWritten: () => {
        try { fs.unlinkSync(processingPath) } catch { /* already gone */ }
      },
    })
  } finally {
    try { fs.unlinkSync(processingPath) } catch { /* already gone */ }
  }
}

export async function repairUpdate({
  etcDir = '/etc/zentra',
  updateDir = '/var/lib/zentra/update',
  backupsDir = DEFAULT_BACKUP_DIR,
  releasesRoot = '/opt/zentra/releases',
  commandPath = '/host-bin/zentra',
  owner = API_IDS,
  onBoot = false,
  pauseRefreshMs = PAUSE_REFRESH_MS,
  verifyFn = verifyRelease,
  composeFor = defaultComposeFor({ etcDir }),
  run = spawnSync,
  print = () => {},
  now = () => new Date(),
} = {}) {
  const journal = readUpdateJournal(etcDir)
  const state = readState(etcDir)

  if (!journal || journal.phase === 'idle') {
    if (state?.installing) {
      // Orphan installing state with no journal: pause first so API cannot serve half-migrated state.
      prepareUpdateDir(updateDir, owner)
      writeStatus(updateDir, {
        state: 'failed',
        paused: true,
        rolledBack: false,
        from: state.installed,
        to: state.installing,
        message: 'An interrupted update has no recovery journal. Check the server before opening Zentra.',
        steps: [],
        log: [],
      }, owner)
      fail('unfinished-update', 'An interrupted update has no recovery journal. Check the server before opening Zentra.')
    }
    const processingPath = path.join(updateDir, '.request.processing')
    let claimed = null
    try {
      claimed = readRequestFile(processingPath)
    } catch {
      claimed = null
    }
    if (claimed) {
      let existingStatus = null
      try {
        const bytes = readFile(path.join(updateDir, 'status.json'), 256 * 1024, 'bad-status')
        existingStatus = bytes ? JSON.parse(bytes.toString('utf8')) : null
      } catch {
        existingStatus = null
      }
      const alreadyTerminal = existingStatus
        && typeof existingStatus === 'object'
        && existingStatus.token === claimed.token
        && existingStatus.paused !== true
        && (existingStatus.state === 'succeeded' || existingStatus.state === 'failed')
      if (!alreadyTerminal) {
        prepareUpdateDir(updateDir, owner)
        writeStatus(updateDir, {
          token: claimed.token,
          ...(state?.installed ? { from: state.installed } : {}),
          to: claimed.version.slice(1),
          state: 'failed',
          paused: false,
          rolledBack: false,
          message: 'Previous interrupted update check was cleaned up.',
          steps: [],
          log: [],
          finishedAt: now().toISOString(),
        }, owner)
      }
      fs.rmSync(processingPath, { force: true })
      print('Cleaned up an interrupted update check.')
      return { ok: true, recovered: true, action: 'cleaned' }
    }
    fs.rmSync(processingPath, { force: true })
    if (!onBoot) print('No interrupted update to repair.')
    return { ok: true, recovered: false }
  }

  const { phase, fromVersion, toVersion, backupId, token, startedAt, failedVolumes = [] } = journal

  // Interrupted before pause: nothing live changed.
  if (phase === 'check' || phase === 'download') {
    cleanupStagingDirs(releasesRoot)
    fs.rmSync(path.join(updateDir, '.request.processing'), { force: true })
    if (failedVolumes.length) {
      writeUpdateJournal(etcDir, { format: 1, phase: 'idle', failedVolumes })
    } else {
      clearUpdateJournal(etcDir)
    }
    prepareUpdateDir(updateDir, owner)
    writeStatus(updateDir, {
      ...(token ? { token } : {}),
      ...(fromVersion ? { from: fromVersion } : {}),
      ...(toVersion ? { to: toVersion } : {}),
      state: 'failed',
      paused: false,
      rolledBack: false,
      message: 'Previous interrupted download was cleaned up.',
      steps: [],
      log: [],
      finishedAt: now().toISOString(),
    }, owner)
    print('Cleaned up an interrupted update download.')
    return { ok: true, recovered: true, action: 'cleaned' }
  }

  // CRITICAL (power-cut safety): write status.json with paused:true BEFORE starting the API!
  const heartbeat = createPauseHeartbeat({
    updateDir,
    owner,
    intervalMs: pauseRefreshMs,
    getStatus: () => ({
      ...(token ? { token } : {}),
      ...(fromVersion ? { from: fromVersion } : {}),
      ...(toVersion ? { to: toVersion } : {}),
      ...(startedAt ? { startedAt } : {}),
      state: 'running',
      rolledBack: false,
      message: 'Recovering from an interrupted update.',
      steps: [],
      log: [],
    }),
  })
  heartbeat.start()

  try {
    // Interrupted during step 8 after step 7 passed: finish forward, never roll back.
    if (phase === 'opening') {
      const targetDir = path.join(releasesRoot, toVersion)
      const targetRelease = verifyFn({ dir: targetDir, tag: 'v' + toVersion })
      const targetCompose = composeFor({ release: targetRelease, releaseDir: targetDir })
      if (readState(etcDir)) writeState(etcDir, { installed: toVersion, installing: null })
      updateHostWrapper(commandPath, toVersion, targetRelease.images.tools)
      targetCompose('up')
      targetCompose('checkReady')
      await heartbeat.stop()
      writeStatus(updateDir, {
        ...(token ? { token } : {}),
        ...(fromVersion ? { from: fromVersion } : {}),
        to: toVersion,
        ...(startedAt ? { startedAt } : {}),
        state: 'succeeded',
        paused: false,
        rolledBack: false,
        message: `Finished recovering update to Zentra ${toVersion}.`,
        steps: [],
        log: [],
        finishedAt: now().toISOString(),
      }, owner)
      try { targetCompose('syncRepositories') } catch { print('Warning: Could not run repository sync after recovery.') }
      if (failedVolumes.length) cleanupFailedVolumes({ etcDir, run, print })
      clearUpdateJournal(etcDir)
      print(`Recovered interrupted update. Zentra ${toVersion} is running.`)
      return { ok: true, recovered: true, action: 'finished' }
    }

    // In rollback phases, stop writer containers directly before verifying the previous release.
    // Even if the previous release bundle is missing or corrupt, writers must stay stopped so they
    // cannot accept new writes after the 15-minute pause timeout and lose them on a later repair.
    if (phase === 'migrate' || phase === 'start' || phase === 'verify') {
      try {
        run('docker', ['stop', '-t', '60', 'zentra-web-1', 'zentra-api-1', 'zentra-jobs-1'], {
          env: { ...cleanEnv, DOCKER_HOST: 'unix:///var/run/docker.sock' },
          encoding: 'utf8',
          timeout: 90_000,
        })
      } catch {
        // Best-effort per container; keep paused:true below if recovery cannot proceed.
      }
    }

    const fromDir = path.join(releasesRoot, fromVersion)
    const fromRelease = verifyFn({ dir: fromDir, tag: 'v' + fromVersion })
    const previousCompose = composeFor({ release: fromRelease, releaseDir: fromDir })

    // Interrupted after rollback restored volumes (phase=restored): retry startup and verification
    // only — never re-restore the pre-update backup over potentially accepted writes.
    if (phase === 'restored') {
      previousCompose('up')
      previousCompose('checkReady')
      const runningVersion = String(previousCompose('readVersion') ?? '').trim().replace(/^v/, '')
      if (runningVersion && runningVersion !== fromVersion) {
        fail('rollback-failed', `Expected Zentra ${fromVersion} after rollback, but saw ${runningVersion}.`)
      }
      if (readState(etcDir)) writeState(etcDir, { installed: fromVersion, installing: null })
      if (failedVolumes.length) {
        writeUpdateJournal(etcDir, { format: 1, phase: 'idle', failedVolumes })
      } else {
        clearUpdateJournal(etcDir)
      }
      await heartbeat.stop()
      writeStatus(updateDir, {
        ...(token ? { token } : {}),
        from: fromVersion,
        ...(toVersion ? { to: toVersion } : {}),
        ...(startedAt ? { startedAt } : {}),
        state: 'failed',
        paused: false,
        rolledBack: true,
        message: `Recovered from an interrupted update. Zentra rolled back to ${fromVersion}.`,
        steps: [],
        log: [],
        finishedAt: now().toISOString(),
      }, owner)
      try { previousCompose('syncRepositories') } catch { print('Warning: Could not run repository sync after recovery.') }
      print(`Recovered interrupted rollback. Zentra ${fromVersion} is running.`)
      return { ok: true, recovered: true, action: 'rolled-back', failedVolumes }
    }

    // Interrupted during pause/backup (before database migration): resume previous release cleanly.
    if (phase === 'pause' || phase === 'backup') {
      previousCompose('up')
      previousCompose('checkReady')
      if (readState(etcDir)) writeState(etcDir, { installed: fromVersion, installing: null })
      await heartbeat.stop()
      writeStatus(updateDir, {
        ...(token ? { token } : {}),
        from: fromVersion,
        ...(toVersion ? { to: toVersion } : {}),
        ...(startedAt ? { startedAt } : {}),
        state: 'failed',
        paused: false,
        rolledBack: false,
        message: 'Recovered from an interrupted update. The previous version is running.',
        steps: [],
        log: [],
        finishedAt: now().toISOString(),
      }, owner)
      try { previousCompose('syncRepositories') } catch { print('Warning: Could not run repository sync after recovery.') }
      if (failedVolumes.length) {
        writeUpdateJournal(etcDir, { format: 1, phase: 'idle', failedVolumes })
      } else {
        clearUpdateJournal(etcDir)
      }
      print(`Recovered from interrupted update. Zentra ${fromVersion} is running.`)
      return { ok: true, recovered: true, action: 'resumed' }
    }

    // Interrupted during migrate, start, or verify: roll back from verified pre-update backup.
    const rb = await rollbackUpdate({
      etcDir,
      updateDir,
      backupsDir,
      backupId,
      fromVersion,
      fromRelease,
      toVersion,
      composePrevious: previousCompose,
      token,
      startedAt,
      message: `Recovered from an interrupted update. Zentra rolled back to ${fromVersion}.`,
      owner,
      run,
      print,
      now,
      onHeartbeat: () => heartbeat.refresh(),
      onBeforeUnpause: () => heartbeat.stop(),
    })
    await heartbeat.stop()
    return { ok: true, recovered: true, action: 'rolled-back', failedVolumes: rb.failedVolumes }
  } catch (error) {
    if (phase === 'migrate' || phase === 'start' || phase === 'verify' || phase === 'restored') {
      try { heartbeat.refresh() } catch { /* best effort */ }
    }
    await heartbeat.stop()
    throw error
  }
}
