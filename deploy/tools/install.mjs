import fs from 'node:fs'
import { isIPv4 } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import tls from 'node:tls'
import { spawnSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { complete, ensureSecrets, prepareFolders, readSecrets, readSettings, writeSettings } from './config.mjs'
import { prepareDirectory, readState, withLock, writeAtomic, writeState } from './state.mjs'
import { fail, version } from './release.mjs'
import { cleanEnv, verifyRelease } from './verify.mjs'
import { layout } from './layout.mjs'
import { runCompose } from './compose.mjs'
import { questions } from './questions.mjs'
import { ensureInstalledCertificate } from './https.mjs'
import { changeAddress, finishAddress, forgetOldAddress, undoAddress } from './address.mjs'
import {
  DEFAULT_BACKUP_DIR,
  createBackup,
  evaluateBackupHealth,
  finalizeBackupRun,
  formatBackupWarnings,
  manageSchedule,
  parsePostgresMajor,
  pruneBackups,
  readOffsiteConfig,
  writeOffsiteConfig,
} from './backup.mjs'
import { classifyRestoreTarget, formatBackupList, listBackups, restoreBackup } from './restore.mjs'
import { importInstallation } from './import.mjs'
import { COMMAND_HELP, isServerCommand, runServerCommand } from './commands.mjs'
import { changesAddress, failureText, ownsCommand, recovery, writeAsset, writeCommand } from './recovery.mjs'
import { checkDiskSpace, checkUpdate, installRecoveryUnit, repairUpdate, runUpdate, runUpdateFromRequest, validateUpdateArgs } from './update.mjs'

const [number, tools, mode, ...args] = process.argv.slice(2)
const etc = layout.etc
const update = layout.update
const releaseDir = layout.releases + '/' + number
const marked = etc + '/registration-set'
const command = layout.command
const windows = layout.platform === 'windows'
const commandVersion = windows ? path.join(path.dirname(command), 'zentra-release.cmd') : command
const localHelp = 'zentra status | start | stop | logs [service] | setup-code | ' +
  'update [--check | --version <tag> | repair] | backup [--list | --status] | help'
const print = console.log
const stop = message => fail('install', message)
let reader
let lines
async function ask(prompt) {
  process.stdout.write(prompt)
  reader ??= createInterface({ input: process.stdin })
  lines ??= reader[Symbol.asyncIterator]()
  const line = await lines.next()
  if (line.done) stop('Input stopped. Run the command again.')
  return line.value.trim()
}

const helperFile = () => ({ linux: './zentra', darwin: './zentra-mac', windows: './zentra-windows.cmd' })[layout.platform]

// On a Mac or Windows computer there is nothing to ask: plain HTTP on localhost.
function localChoice(options) {
  let localPort = 8080
  for (let i = 0; i < options.length; i++) {
    if (options[i] === '--yes') continue
    if (options[i] === '--port' && /^[0-9]{4,5}$/.test(options[i + 1] ?? '')) localPort = Number(options[++i])
    else stop('Use --port NUMBER (1024 to 65535) with this install.')
  }
  if (localPort < 1024 || localPort > 65535) stop('Use a port from 1024 to 65535.')
  return { address: 'localhost', connection: 'http', localPort }
}

async function getRelease(installed) {
  const tag = 'v' + number
  const verify = () => verifyRelease({ dir: releaseDir, tag, installed, allowSame: true })
  prepareDirectory(releaseDir, 0o700)
  try { return verify() } catch {
    if (mode !== 'install') stop(layout.local ? 'Check the release files. Run the install command again.' : 'Check the release files. Run sudo sh install.sh again.')
  }
  const base = 'https://github.com/SenoirProject-MUICT/SecurityScanner-PolicyClient/releases/download/' + tag
  for (const name of ['release.json', 'release.json.sigstore.json', 'compose.yml', 'compose.ports.yml',
    'compose.proxy.yml', 'database/roles.sql', 'database/pg_hba.conf', 'router/Caddyfile']) {
    const response = await fetch(base + '/' + name.split('/').at(-1), { signal: AbortSignal.timeout(60000) })
    if (!response.ok || !response.url.startsWith('https:')) stop('Check the release on GitHub and try again.')
    const chunks = []
    let size = 0
    for await (const chunk of response.body) {
      size += chunk.length
      if (size > 4 << 20) stop('The release is too large. Check the release on GitHub.')
      chunks.push(chunk)
    }
    writeAsset(releaseDir, name, Buffer.concat(chunks))
  }
  return verify()
}

function docker(...args) {
  const result = spawnSync('docker', args, { env: cleanEnv, encoding: 'utf8' })
  if (result.status !== 0) stop('Check Docker and try again.')
  return result.stdout.trim()
}

function volumes() {
  const names = new Set(docker('volume', 'ls', '-q').split('\n'))
  const owned = []
  for (const key of ['db', 'db_config', 'storage', 'jobs', 'tmp', 'web']) {
    const name = layout.project + '_' + key
    if (!names.has(name)) continue
    const labels = JSON.parse(docker('volume', 'inspect', '-f', '{{json .Labels}}', name))
    if (labels?.['com.docker.compose.project'] !== layout.project || labels['com.docker.compose.volume'] !== key) {
      stop('A Docker volume belongs to another project. Check ' + name + '.')
    }
    owned.push(name)
  }
  return owned
}

// Ask the local web server, even if the public address is behind NAT.
async function fingerprint(settings, ip) {
  if (settings.ZENTRA_CONNECTION === 'http' || settings.ZENTRA_CONNECTION === 'proxy') return
  const own = settings.ZENTRA_CONNECTION === 'own'
  const host = new URL(settings.SITE_URL).hostname
  const hostIsIp = isIPv4(host)
  for (let attempt = 0; attempt < 30; attempt++) {
    const result = await new Promise(resolve => {
      const socket = tls.connect({ host: ip, port: 443, servername: own && hostIsIp ? undefined : host,
        rejectUnauthorized: settings.ZENTRA_CONNECTION === 'auto', timeout: 3000 })
      const finish = value => { socket.destroy(); resolve(value) }
      socket.on('secureConnect', () => {
        const cert = socket.getPeerX509Certificate()
        const hostOk = hostIsIp ? Boolean(cert.checkIP(host)) : Boolean(cert.checkHost(host))
        finish(!hostOk ? null : cert.fingerprint256)
      })
      socket.on('timeout', () => finish(null))
      socket.on('error', () => finish(null))
    })
    if (result) return own ? result : undefined
    await delay(2000)
  }
  stop('Check the address and ports 80 and 443, then run the installer again.')
}

function setupCode(compose) {
  const code = compose('code').match(/Setup code:\s+([A-Z2-9]{4}(?:-[A-Z2-9]{4}){3})\b/)?.[1]
  return code ? '  Setup code   ' + code + '   (works once, for 24 hours)' : 'Zentra already has an owner.'
}

async function manageBackup(rest, release) {
  const backupsDir = DEFAULT_BACKUP_DIR
  if (rest[0] === 'schedule') {
    const sub = rest[1] ?? 'status'
    const targetDir = fs.existsSync('/host-systemd') ? '/host-systemd' : '/etc/systemd/system'
    const result = manageSchedule({ action: sub, targetDir })
    print(result.message)
    if (!result.ok) process.exitCode = 1
    return
  }
  if (rest[0] === 'offsite') {
    const repoIdx = rest.indexOf('--repo')
    const pwIdx = rest.indexOf('--password-file')
    const keyIdx = rest.indexOf('--ssh-key')
    const hostsIdx = rest.indexOf('--known-hosts')
    if (repoIdx < 0 || pwIdx < 0 || !rest[repoIdx + 1] || !rest[pwIdx + 1]) {
      stop('Use: sudo zentra backup offsite --repo <folder-or-sftp> --password-file <file> [--ssh-key <file> --known-hosts <file>]')
    }
    writeOffsiteConfig(etc, {
      repository: rest[repoIdx + 1],
      passwordFile: rest[pwIdx + 1],
      sshKeyFile: keyIdx >= 0 ? rest[keyIdx + 1] : undefined,
      knownHostsFile: hostsIdx >= 0 ? rest[hostsIdx + 1] : undefined,
    })
    return print('Off-server backup location saved. Keep the backup password somewhere safe.')
  }
  if (rest.includes('--list')) return print(formatBackupList(listBackups({ backupsDir })))
  if (rest.includes('--prune')) {
    const pruned = pruneBackups({ backupsDir })
    return print(`Removed ${pruned.removed.length} old backup(s). Kept ${pruned.kept.length}.`)
  }
  if (rest.includes('--status')) {
    const health = evaluateBackupHealth({ backups: listBackups({ backupsDir }), offsiteConfig: readOffsiteConfig(etc) })
    print(health.lastGoodAt ? `Last good backup: ${health.lastGoodAt}` : 'No good backup yet.')
    if (!health.ok) print(formatBackupWarnings(health))
    return
  }
  const kindIdx = rest.indexOf('--kind')
  const kind = kindIdx >= 0 ? rest[kindIdx + 1] : 'manual'
  const paused = rest.includes('--paused')
  const storageDir = fs.existsSync('/mnt/zentra-storage') ? '/mnt/zentra-storage' : undefined
  const created = createBackup({ etcDir: etc, backupsDir, storageDir, version: number, postgres: release.postgres, kind, paused, print })
  finalizeBackupRun({ etcDir: etc, backupsDir, backupDir: created.backupDir, manifest: created.manifest, kind, print })
}

async function manageRestore(rest, release, compose, owned) {
  const backupsDir = DEFAULT_BACKUP_DIR
  if (rest.includes('--list')) return print(formatBackupList(listBackups({ backupsDir })))
  const expectedPostgresMajor = parsePostgresMajor(release.postgres)
  const yes = rest.includes('--yes')
  const fromIdx = rest.indexOf('--from')
  const from = fromIdx >= 0 ? rest[fromIdx + 1] : undefined
  const target = classifyRestoreTarget(owned)
  if (target === 'partial' && from) {
    stop('Zentra still has data volumes without zentra_db. Back up or remove them before restoring with --from.')
  }
  const hasLiveData = target === 'live'
  if (rest.includes('--test-latest')) {
    const latest = listBackups({ backupsDir }).find(item => item.valid)
    if (!latest) stop('No valid backup found to test.')
    await restoreBackup({
      backupId: latest.id, backupsDir, etcDir: etc, version: number, postgres: release.postgres,
      postgresImage: release.images?.db, expectedPostgresMajor, hasLiveData, testOnly: true, print, compose,
    })
    return
  }
  const testIdx = rest.indexOf('--test')
  if (testIdx >= 0) {
    const id = rest[testIdx + 1]
    if (!id) stop('Use: sudo zentra restore --test <backup-id>')
    await restoreBackup({
      backupId: id, backupsDir, etcDir: etc, version: number, postgres: release.postgres,
      postgresImage: release.images?.db, expectedPostgresMajor, hasLiveData, testOnly: true, print, compose,
    })
    return
  }
  const backupIdx = rest.indexOf('--backup')
  let backupId = backupIdx >= 0 ? rest[backupIdx + 1] : undefined
  if (!from && !backupId) {
    const items = listBackups({ backupsDir })
    print(formatBackupList(items))
    if (!items.some(item => item.valid)) stop('No valid backup found to restore.')
    backupId = await ask('Backup ID to restore: ')
  }
  const storageDir = fs.existsSync('/mnt/zentra-storage') ? '/mnt/zentra-storage' : undefined
  await restoreBackup({
    backupId, from, backupsDir, etcDir: etc, storageDir, version: number, postgres: release.postgres,
    postgresImage: release.images?.db, expectedPostgresMajor, hasLiveData, yes, ask, print, compose,
  })
}

async function askSecret(prompt) {
  if (!process.stdin.isTTY) stop('Pass --passphrase-stdin when running without a terminal.')
  process.stdout.write(prompt)
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true })
  const orig = rl._writeToOutput
  rl._writeToOutput = function write(text) {
    if (text !== '\n' && text !== '\r\n') return
    orig.call(rl, text)
  }
  return new Promise((resolve, reject) => {
    rl.question('', answer => {
      rl.close()
      process.stdout.write('\n')
      resolve(answer)
    })
    rl.on('SIGINT', () => {
      rl.close()
      reject(Object.assign(new Error('Input stopped. Run the command again.'), { code: 'install' }))
    })
  })
}

async function readStdinLine() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '')
}

async function manageImport(rest, release, compose) {
  const archivePath = rest[0]
  if (!archivePath || archivePath.startsWith('-')) {
    stop('Use: sudo zentra import <file> [--yes] [--passphrase-stdin] [--keep-open-registration]')
  }
  const flags = rest.slice(1)
  const allowed = new Set(['--yes', '--passphrase-stdin', '--keep-open-registration'])
  if (flags.some(flag => !allowed.has(flag))) {
    stop('Use: sudo zentra import <file> [--yes] [--passphrase-stdin] [--keep-open-registration]')
  }
  const yes = flags.includes('--yes')
  const passphraseStdin = flags.includes('--passphrase-stdin')
  const keepOpenRegistration = flags.includes('--keep-open-registration') ? true : undefined
  const passphrase = passphraseStdin
    ? await readStdinLine()
    : await askSecret('Export file passphrase: ')
  if (!passphrase) stop('Enter the passphrase for this export file.')
  const secrets = readSecrets(etc)
  if (!complete(secrets)) stop('There is Zentra data here, but its keys are missing. Restore them before continuing.')
  const targetKeys = {
    join_code_encryption_key: secrets.JOIN_CODE_ENCRYPTION_KEY ?? '',
    email_encryption_key: secrets.EMAIL_ENCRYPTION_KEY ?? '',
    notification_encryption_key: secrets.NOTIFICATION_ENCRYPTION_KEY ?? '',
    two_step_encryption_key: secrets.TWO_STEP_ENCRYPTION_KEY ?? '',
    supabase_service_role_key: secrets.SERVICE_ROLE_KEY ?? '',
  }
  await importInstallation({
    archivePath,
    passphrase,
    etcDir: etc,
    releaseDir,
    release,
    targetVersion: number,
    targetPostgresMajor: parsePostgresMajor(release.postgres),
    targetKeys,
    yes,
    keepOpenRegistration,
    ask: passphraseStdin ? undefined : ask,
    print,
    compose,
  })
}

async function manage(compose, settings, owned) {
  const [action, option] = args
  if (layout.local && (['address', 'import', 'restore', 'uninstall'].includes(action) ||
      (action === 'backup' && ['schedule', 'offsite'].includes(option)))) {
    stop('"zentra ' + action + '" is not available for an install on this computer yet.')
  }
  if (action === 'backup') return manageBackup(args.slice(1), compose.release)
  if (action === 'restore') return manageRestore(args.slice(1), compose.release, compose, owned)
  if (action === 'import') return manageImport(args.slice(1), compose.release, compose)
  if (action === 'address') {
    const rest = args.slice(1)
    const addresses = Object.values(os.networkInterfaces()).flat().filter(Boolean).map(item => item.address)
    const serverIp = addresses.find(addr => isIPv4(addr) && !addr.startsWith('127.')) ?? '127.0.0.1'
    if (rest.length === 1 && rest[0] === '--forget-old') return forgetOldAddress({ etcDir: etc, print, compose })
    if (rest.length === 1 && rest[0] === '--undo') return undoAddress({ etcDir: etc, ip: serverIp, print, compose })
    if (rest.length === 1 && rest[0] === '--finish') return finishAddress({ etcDir: etc, print, compose })
    const result = await changeAddress({ etcDir: etc, args: rest, ip: serverIp, addresses, ask, print, compose })
    if (!result.ok) process.exitCode = 1
    return
  }
  if (isServerCommand(action)) {
    await runServerCommand({ action, args: args.slice(1), compose, print })
    return
  }
  if (args.length > 2) stop('Run sudo zentra help.')
  if (action === 'uninstall') {
    if (option && option !== '--delete-data') stop('Run sudo zentra help.')
    if (option && await ask('Type ' + settings.SITE_URL + ' to delete the data: ') !== settings.SITE_URL) {
      stop('The address did not match. Nothing was removed.')
    }
    compose('down')
    if (option) {
      for (const name of owned) docker('volume', 'rm', name)
      fs.rmSync(marked, { force: true })
      for (const name of ['state.json', 'settings.env', 'secrets.env']) fs.unlinkSync(etc + '/' + name)
    }
    fs.rmSync(releaseDir, { recursive: true })
    fs.unlinkSync(command)
    return print(option ? 'Zentra data removed. Backups kept.' : 'Zentra removed. Data, keys and backups kept.')
  }
  if (action === 'logs') return process.stdout.write(compose('logs', option))
  if (option !== undefined) stop('Run sudo zentra help.')
  if (action === 'setup-code') return print(setupCode(compose))
  if (action === 'status') {
    print(settings.SITE_URL, '\n' + compose('status'))
    if (layout.local) return
    const health = evaluateBackupHealth({ backups: listBackups(), offsiteConfig: readOffsiteConfig(etc) })
    const warnings = formatBackupWarnings(health)
    if (warnings) print('\n' + warnings)
    return
  }
  if (action === 'start' || action === 'stop') return compose(action === 'start' ? 'up' : 'stop')
  stop('Run sudo zentra help.')
}

async function main() {
  if (!version(number)) stop('Download install.sh from a published release.')
  if (mode === 'command' && (!args.length || args[0] === 'help')) {
    return print(layout.local ? localHelp : COMMAND_HELP)
  }
  for (const file of new Set([command, commandVersion])) {
    const existing = fs.lstatSync(file, { throwIfNoEntry: false })
    if (existing && (!existing.isFile() || !ownsCommand(fs.readFileSync(file, 'utf8')))) {
      stop('Move the other command at ' + (windows ? path.basename(file) : layout.local ? file : '/usr/local/bin/zentra') + ' and try again.')
    }
  }
  if (mode === 'command' && args[0] === 'update') {
    const parsed = validateUpdateArgs(args.slice(1))
    if (layout.local && (parsed.onBoot || ['install-units', 'from-request'].includes(parsed.mode))) {
      stop('Use zentra update [--check | --version <tag> | repair] on this computer.')
    }
    if (layout.project !== 'zentra' && parsed.mode !== 'check') {
      stop('Updates only work with the default project name.')
    }
    if (parsed.mode === 'install-units') {
      const unitResult = installRecoveryUnit()
      print(`Installed ${unitResult.units.join(', ')}.`)
      return
    }
    const secrets = readSecrets(etc)
    if (!complete(secrets)) stop('There is Zentra data here, but its keys are missing. Restore them before continuing.')
    const settings = readSettings(etc)
    if (!settings) stop('Restore the Zentra settings and try again.')
    const state = readState(etc)
    const installed = state?.installed ?? number
    const releasesRoot = layout.releases
    if (parsed.mode === 'repair') {
      await repairUpdate({
        etcDir: etc, updateDir: update, backupsDir: DEFAULT_BACKUP_DIR, releasesRoot, commandPath: commandVersion,
        onBoot: parsed.onBoot, print,
      })
      return
    }
    if (parsed.mode === 'check') {
      const checked = await checkUpdate({ etcDir: etc, releasesRoot, installed, print })
      print(checked.message)
      return
    }
    const currentReleaseDir = path.join(releasesRoot, installed)
    if (parsed.mode === 'from-request') {
      const result = await runUpdateFromRequest({
        etcDir: etc, updateDir: update, backupsDir: DEFAULT_BACKUP_DIR, releasesRoot, commandPath: command,
        installed, getFromRelease: () => verifyRelease({ dir: currentReleaseDir, tag: 'v' + installed }), print,
      })
      if (result.skipped) return
      if (!result.ok) {
        if (result.error?.message) console.error(result.error.message)
        process.exitCode = 1
      }
      return
    }
    const fromRelease = verifyRelease({ dir: currentReleaseDir, tag: 'v' + installed })
    if (fs.existsSync('/host-systemd')) installRecoveryUnit({ targetDir: '/host-systemd' })
    const result = await runUpdate({
      etcDir: etc, updateDir: update, backupsDir: DEFAULT_BACKUP_DIR, releasesRoot, commandPath: commandVersion,
      installed, fromRelease, targetTag: parsed.version, print,
    })
    if (!result.ok) {
      if (result.error?.message) console.error(result.error.message)
      process.exitCode = 1
    }
    return
  }
  const state = readState(etc)
  if (mode === 'install' && windows && !state) {
    checkDiskSpace({ targetPath: layout.home, minBytes: 4_000_000_000 })
  }
  if (mode === 'install' && state?.installed && changesAddress(args.slice(1))) {
    stop('Zentra is already installed. Its address is changed with a later command. Nothing was changed.')
  }
  const owned = volumes()
  const task = recovery(state, number, owned.length > 0, complete(readSecrets(etc)))
  let settings = readSettings(etc)
  const restoringFromPlace = mode === 'command' && args[0] === 'restore' && args.includes('--from')
  if (state && !settings && !restoringFromPlace) stop('Restore the Zentra settings and try again.')
  if ((task === 'repair' || fs.existsSync(marked)) && !owned.includes(layout.project + '_db') && !restoringFromPlace) stop('Restore the Zentra database before continuing.')
  print('Checking the signed release files...')
  const release = await getRelease(state?.installed)
  if (release.images.tools !== tools) stop('Download install.sh for this release.')
  const compose = Object.assign(
    (action, service, options) => runCompose({ action, service, ...options, release, releaseDir, etcDir: etc }),
    { release },
  )
  if (mode === 'command') return manage(compose, settings, owned)

  const ip = layout.local ? undefined : args.shift()
  const repair = task === 'repair'
  print('Zentra ' + number + (repair ? ' is already installed.' : ''))
  print('Preparing Zentra configuration...')
  prepareFolders({ etc, update })
  // Until an install has finished, its address and connection can still be corrected.
  if (!settings || !state?.installed) {
    const addresses = Object.values(os.networkInterfaces()).flat().filter(Boolean).map(item => item.address)
    const certDir = path.join(etc, 'certs')
    const hasSavedCerts = fs.existsSync(path.join(certDir, 'cert.pem')) && fs.existsSync(path.join(certDir, 'key.pem'))
    const previous = settings ? {
      address: new URL(settings.SITE_URL).hostname,
      connection: settings.ZENTRA_CONNECTION,
      ...(settings.ZENTRA_TRUSTED_PROXY ? { trustedProxy: settings.ZENTRA_TRUSTED_PROXY.replace(/\/32$/, '') } : {}),
      webhooks: settings.ZENTRA_GITHUB_WEBHOOKS === 'true',
      hasSavedCerts,
    } : undefined
    const choice = layout.local ? localChoice(args) : await questions({ args, ip, addresses, ask, print, previous })
    if (!choice) return
    if (choice.connection === 'files') {
      ensureInstalledCertificate({ certDir: path.join(etc, 'certs'), choice })
    }
    writeSettings(etc, {
      address: choice.address,
      connection: choice.connection,
      ...(choice.localPort ? { localPort: choice.localPort } : {}),
      ...(choice.trustedProxy ? { trustedProxy: choice.trustedProxy } : {}),
      ...(choice.webhooks !== undefined ? { webhooks: choice.webhooks } : {}),
      ...(fs.existsSync('/host-systemd') ? { updateCheck: true } : {}),
    })
    settings = readSettings(etc)
  }
  ensureSecrets(etc)
  if (!repair) writeState(etc, { installed: null, installing: number })
  compose('check')
  print('Pulling application images...')
  compose('pull')
  if (!repair && !fs.existsSync(marked)) {
    compose('private')
    compose('mark')
    writeAtomic(marked, number)
  }
  print('Starting services and waiting for readiness...')
  compose('up')
  if (fs.existsSync('/host-systemd')) installRecoveryUnit({ targetDir: '/host-systemd' })
  const hash = await fingerprint(settings, ip)
  const script = fs.readFileSync(new URL(helperFile(), import.meta.url), 'utf8')
  const context = process.env.ZENTRA_DOCKER_CONTEXT ?? ''
  if (windows && !/^[a-zA-Z0-9_.-]+$/.test(context)) stop('Select a local Docker Desktop context and try again.')
  const fill = { '@VERSION@': number, '@TOOLS_IMAGE@': tools, '@HOME@': layout.home ?? '',
    '@PROJECT@': layout.project, '@CONTEXT@': context }
  writeCommand(command, script.replace(/@(?:VERSION|TOOLS_IMAGE|HOME|PROJECT|CONTEXT)@/g, name => fill[name]))
  if (windows) {
    writeCommand(commandVersion, `@echo off\nrem Zentra server command\nset "version=${number}"\nset "tools=${tools}"\n`)
  }
  print('Zentra is ready.\n\n  Open         ' + settings.SITE_URL)
  if (!repair) print(setupCode(compose))
  if (hash) print('  Your browser will show a warning. Compare this fingerprint before you go on:\n  SHA-256  ' + hash)
  writeState(etc, { installed: number, installing: null })
  print(layout.local ? '  Help:  zentra help' : '  Help:  sudo zentra help')
}

try {
  if (windows) prepareDirectory(layout.stateRoot, 0o700)
  const waitForLock = mode === 'command' && args[0] === 'update' && args[1] === '--from-request'
  await withLock(layout.lock, main, undefined, waitForLock ? { waitSeconds: 1800 } : undefined)
} catch (error) {
  const safe = ['install', 'question', 'busy', 'compose-failed', 'address', 'bad-cert', 'bad-proxy', 'command',
    'bad-command', 'damaged-backup', 'incompatible-backup', 'backup-failed', 'backup-db-failed',
    'backup-verify-failed', 'backup-copy-failed', 'backup-manifest-too-large', 'restore-failed',
    'restore-test-failed', 'restore-volume-failed', 'restore-switch-failed', 'restore-rollback-failed',
    'restore-cleanup-failed', 'restore-cancelled',
    'bad-offsite', 'no-offsite', 'offsite-failed', 'insecure-password-file', 'insecure-ssh-file',
    'damaged-archive', 'wrong-version', 'wrong-postgres-version', 'wrong-schema',
    'target-not-empty', 'count-mismatch', 'reencrypt-failed', 'import-failed',
    'unfinished-update', 'older-version', 'too-old-to-update', 'disk-space', 'rollback-failed',
    'verify-failed', 'update-failed', 'bad-journal']
  console.error(safe.includes(error.code) ? failureText(error, mode) :
    error.code === 'signature' || error.code === 'changed-file' ? 'Zentra could not verify the release. Download it again.' :
      'Check the Zentra files, network and free disk space, then try again.')
  process.exitCode = 1
} finally {
  reader?.close()
}
