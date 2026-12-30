// Daily check of every published release: verify release.json's signature and that the files of
// its tag still match the signed fingerprints, the migration list and install.sh. Raises a Discord
// alarm when something does not match. Never prints the webhook URL.
//
//   node scripts/release/check-releases.mjs [--releases file]
// Environment: GH_TOKEN, GITHUB_REPOSITORY, DISCORD_WEBHOOK_URL (optional), RUN_URL (optional).
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { verifyRelease } from '../../deploy/tools/verify.mjs'
import { verifyReleaseFiles } from './check-files.mjs'
import { MANIFEST_FILES, MIGRATIONS_DIR, sha256 } from './manifest.mjs'
import { finishedReleases } from './order.mjs'

const WEBHOOK = /^https:\/\/(discord|discordapp)\.com\/api\/webhooks\/\d+\/[\w-]+$/

export function buildAlarm({ problems, repository = '', runUrl = '' }) {
  const lines = problems.slice(0, 8).map((problem) => `• ${String(problem).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/@/g, '@\u200b').slice(0, 300)}`)
  if (problems.length > 8) lines.push(`…and ${problems.length - 8} more`)
  const fields = []
  if (repository) fields.push({ name: 'Repository', value: repository, inline: true })
  if (/^https:\/\/github\.com\/[\w./?=#&%-]+$/.test(runUrl)) fields.push({ name: 'Run', value: `[Open run](${runUrl})` })
  return {
    allowed_mentions: { parse: [] },
    embeds: [{
      title: '❌ Release files check failed',
      color: 0xe74c3c,
      description: lines.join('\n').slice(0, 4000),
      fields,
      ...(/^https:\/\/github\.com\/[\w./?=#&%-]+$/.test(runUrl) ? { url: runUrl } : {}),
      timestamp: new Date().toISOString(),
    }],
  }
}

async function postAlarm(webhook, payload, fetchImpl = fetch) {
  if (!webhook) return 'no-webhook'
  if (!WEBHOOK.test(webhook)) return 'bad-webhook'
  try {
    const response = await fetchImpl(webhook, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    })
    return response.ok ? 'sent' : `http-${response.status}`
  } catch {
    return 'failed'
  }
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, ...options })
  if (result.status !== 0) throw new Error(result.stderr.trim() || `${command} ${args[0] ?? ''} failed`)
  return result.stdout
}

// Only finished releases have signed files to check. Pre-releases waiting for approval (or left
// behind by a failed build) have no signed assets yet.
export function finishedTags(releases = []) {
  return finishedReleases(releases).map((item) => item.tag)
}

function releaseTags() {
  const text = run('gh', ['release', 'list', '--limit', '500', '--json', 'tagName,isDraft,isPrerelease'], {
    env: { ...process.env },
  })
  return finishedTags(JSON.parse(text))
}

function migrationFiles(dir) {
  if (!dir) return []
  const out = []
  for (const name of readdirSync(dir).sort()) {
    if (name.endsWith('.sql')) out.push(name)
  }
  return out
}

export function checkRelease({ tag, workRoot = process.cwd(), dir }) {
  const problems = []
  const tree = path.join(dir, 'tree')
  const extracted = path.join(dir, 'release')
  const home = path.join(dir, 'home')
  mkdirSync(extracted, { recursive: true })
  mkdirSync(home, { recursive: true })
  try {
    const listing = spawnSync('git', ['ls-tree', '--name-only', tag, '--', 'deploy/install.ps1'], {
      cwd: workRoot, encoding: 'utf8',
    })
    if (listing.status !== 0) return [`${tag}: could not read the tag's files from git.`]
    const hasWindows = Boolean(listing.stdout.trim())
    const archive = spawnSync('git', [
      'archive', '--format=tar', tag,
      'deploy/compose.yml', 'deploy/compose.ports.yml', 'deploy/compose.proxy.yml',
      'deploy/database/roles.sql', 'deploy/database/pg_hba.conf', 'deploy/router/Caddyfile',
      'deploy/install.sh', ...(hasWindows ? ['deploy/install.ps1'] : []), MIGRATIONS_DIR,
    ], { cwd: workRoot, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 })
    if (archive.status !== 0) return [`${tag}: could not read the tag's files from git.`]
    const untar = spawnSync('tar', ['-x', '-C', tree], { input: archive.stdout })
    if (untar.status !== 0) return [`${tag}: could not unpack the tag's files.`]

    // The tag determines which installer assets are required, including for old releases.
    run('gh', ['release', 'download', tag, '--dir', extracted,
      '--pattern', 'release.json', '--pattern', 'release.json.sigstore.json', '--pattern', 'install.sh',
      ...(hasWindows ? ['--pattern', 'install.ps1'] : [])])
    for (const name of MANIFEST_FILES) {
      const from = path.join(tree, 'deploy', ...name.split('/'))
      const to = path.join(extracted, ...name.split('/'))
      mkdirSync(path.dirname(to), { recursive: true })
      copyFileSync(from, to)
    }

    let release
    try {
      release = verifyRelease({
        dir: extracted, tag,
        env: { HOME: home, PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin' },
      })
    } catch (error) {
      return [`${tag}: ${error.code === 'changed-file' ? 'a file does not match its signed fingerprint' : error.code || 'signature check failed'}.`]
    }

    const files = Object.fromEntries(MANIFEST_FILES.map((name) => [
      name, sha256(readFileSync(path.join(tree, 'deploy', ...name.split('/')))),
    ]))
    const migrations = Object.fromEntries(migrationFiles(path.join(tree, ...MIGRATIONS_DIR.split('/'))).map((name) => [
      name, sha256(readFileSync(path.join(tree, ...MIGRATIONS_DIR.split('/'), name))),
    ]))
    const template = readFileSync(path.join(tree, 'deploy', 'install.sh'), 'utf8')
    const attached = readFileSync(path.join(extracted, 'install.sh'), 'utf8')
    const windowsPath = path.join(extracted, 'install.ps1')
    const windows = hasWindows ? {
      template: readFileSync(path.join(tree, 'deploy', 'install.ps1'), 'utf8'),
      install: existsSync(windowsPath) ? readFileSync(windowsPath, 'utf8') : undefined,
    } : undefined
    const checked = verifyReleaseFiles({ manifest: release, files, migrations, install: attached, template, windows })
    for (const error of checked.errors) problems.push(`${tag}: ${error}`)
  } catch (error) {
    problems.push(`${tag}: ${error.message}`)
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
  return problems
}

async function main() {
  let values
  try {
    ({ values } = parseArgs({ options: { releases: { type: 'string' } } }))
  } catch (error) {
    console.error(`::error::${error.message}`)
    process.exit(1)
  }
  const repository = process.env.GITHUB_REPOSITORY || ''
  let tags
  try {
    tags = values.releases
      ? finishedTags(JSON.parse(readFileSync(values.releases, 'utf8')))
      : releaseTags()
  } catch (error) {
    console.error(`::error::Could not list releases: ${error.message}`)
    process.exit(1)
  }
  const problems = []
  for (const tag of tags) {
    const dir = mkdtempSync(path.join(tmpdir(), 'zentra-release-check-'))
    mkdirSync(path.join(dir, 'tree'), { recursive: true })
    problems.push(...checkRelease({ tag, workRoot: process.cwd(), dir }))
    console.log(`${problems.length ? 'checked with problems' : 'ok'}: ${tag}`)
  }
  if (!problems.length) {
    console.log(`Release files OK: ${tags.length} release${tags.length === 1 ? '' : 's'} checked.`)
    return
  }
  for (const problem of problems) console.error(`::error::${problem}`)
  const payload = buildAlarm({ problems, repository, runUrl: process.env.RUN_URL ?? '' })
  const outcome = await postAlarm(process.env.DISCORD_WEBHOOK_URL, payload)
  console.log(`Discord alarm: ${outcome}`)
  process.exit(1)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
