// Dry run of the release pipeline: checks the tag, version order, commit, licences, builds
// release.json and install.sh, adds the Database changes section to the notes and verifies the
// manifest with the tools image's own parser and file checks. It never signs or publishes.
//
//   node scripts/release/dry-run.mjs --tag v1.4.0 --out /tmp/zentra-dry-run
//   options: --root --commit --images --releases --minimum-from --branch --no-branch-check --repository
import { spawnSync } from 'node:child_process'
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { checkFiles, parseRelease } from '../../deploy/tools/release.mjs'
import { verifyReleaseFiles } from './check-files.mjs'
import { renderInstallScript } from './install-script.mjs'
import { verifyLicenses } from './licenses.mjs'
import { buildManifest, MANIFEST_FILES, MANIFEST_IMAGES, MIGRATIONS_DIR, serializeManifest, sha256 } from './manifest.mjs'
import { ensureDatabaseHeading } from './notes.mjs'
import { checkVersionOrder } from './order.mjs'
import { parseTag } from './tag.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const DEFAULT_REPOSITORY = 'SenoirProject-MUICT/SecurityScanner-PolicyClient'
const DEFAULT_HIGHLIGHTS = '## Highlights\n\nA dry run of the release pipeline. Nothing was signed or published.'

function git(root, args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
  return { ok: result.status === 0, out: result.stdout.trim() }
}

export function dryRunImages({ tag, commit, repository = DEFAULT_REPOSITORY }) {
  const owner = repository.split('/')[0].toLowerCase()
  return Object.fromEntries(MANIFEST_IMAGES.map((name) => [
    name,
    `ghcr.io/${owner}/zentra-${name}@sha256:${sha256(`${repository}:${tag}:${commit}:${name}:dry-run`)}`,
  ]))
}

function checkBranch({ root, commit, branch }) {
  if (branch === null || branch === false) return null
  let ref = branch && branch !== 'auto' ? branch : null
  if (!ref) {
    ref = ['refs/remotes/origin/main', 'refs/heads/main'].find((candidate) => git(root, ['rev-parse', '--verify', '--quiet', candidate]).ok) ?? null
  }
  if (!ref) return 'No main branch to compare with; the on-main check was skipped.'
  if (!git(root, ['merge-base', '--is-ancestor', commit, ref]).ok) {
    throw new Error(`Commit ${commit.slice(0, 12)} is not on ${ref}. A release commit must be on main.`)
  }
  return null
}

function addedMigrations({ root, previous, commit, manifest }) {
  if (!previous) return Object.keys(manifest.migrations)
  const known = git(root, ['rev-parse', '--verify', '--quiet', `${previous}^{commit}`]).ok
  if (!known) return Object.keys(manifest.migrations)
  const diff = git(root, ['diff', '--name-only', '--no-renames', '--diff-filter=A', `${previous}..${commit}`, '--', MIGRATIONS_DIR])
  if (!diff.ok) return Object.keys(manifest.migrations)
  return diff.out.split('\n').filter(Boolean).map((file) => path.basename(file))
}

export function runDryRun({
  root = ROOT, tag, commit, releases = [], images, minimumFrom = '0.0.0', outDir,
  branch = 'auto', repository = DEFAULT_REPOSITORY, notes = DEFAULT_HIGHLIGHTS,
} = {}) {
  if (!parseTag(tag)) throw new Error(`Release tag ${JSON.stringify(tag)} must look like vX.Y.Z (for example v1.4.0).`)
  const order = checkVersionOrder({ tag, releases })
  if (!order.ok) throw new Error(order.errors.join(' '))

  let resolvedCommit = commit
  if (!resolvedCommit) {
    const head = git(root, ['rev-parse', 'HEAD'])
    if (!head.ok) throw new Error('Could not read the current commit; pass --commit.')
    resolvedCommit = head.out
  }
  if (typeof resolvedCommit !== 'string' || !/^[a-f0-9]{40}$/.test(resolvedCommit)) {
    throw new Error('Commit must be a full 40-character lowercase Git hash.')
  }
  const tagged = git(root, ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`])
  if (tagged.ok && tagged.out !== resolvedCommit) {
    throw new Error(`Tag ${tag} points at ${tagged.out.slice(0, 12)}, not at ${resolvedCommit.slice(0, 12)}.`)
  }

  const warnings = []
  const branchWarning = checkBranch({ root, commit: resolvedCommit, branch })
  if (branchWarning) warnings.push(branchWarning)

  const licenses = verifyLicenses({ root })
  if (!licenses.ok) throw new Error(`Licence check failed: ${licenses.errors.join('; ')}`)

  const resolvedImages = images ?? dryRunImages({ tag, commit: resolvedCommit, repository })
  const manifest = buildManifest({ root, tag, commit: resolvedCommit, images: resolvedImages, minimumFrom })

  const template = readFileSync(path.join(root, 'deploy', 'install.sh'), 'utf8')
  const render = source => renderInstallScript(source, { version: manifest.version, toolsImage: manifest.images.tools })
  const install = render(template)
  const windowsTemplate = readFileSync(path.join(root, 'deploy', 'install.ps1'), 'utf8')
  const windows = { template: windowsTemplate, install: render(windowsTemplate) }
  const added = addedMigrations({ root, previous: order.previous, commit: resolvedCommit, manifest })
  const notesResult = ensureDatabaseHeading(notes, added)

  const files = Object.fromEntries(MANIFEST_FILES.map((name) => [
    name, sha256(readFileSync(path.join(root, 'deploy', ...name.split('/')))),
  ]))
  const migrations = Object.fromEntries(Object.keys(manifest.migrations).map((name) => [
    name, sha256(readFileSync(path.join(root, ...MIGRATIONS_DIR.split('/'), name))),
  ]))
  const checked = verifyReleaseFiles({ manifest, files, migrations, install, template, windows })
  if (!checked.ok) throw new Error(`Release files failed verification: ${checked.errors.join('; ')}`)

  // Exercise the same file check the tools image runs, in a throwaway directory.
  const verifyDir = mkdtempSync(path.join(tmpdir(), 'zentra-dry-run-check-'))
  try {
    for (const name of MANIFEST_FILES) {
      cpSync(path.join(root, 'deploy', ...name.split('/')), path.join(verifyDir, ...name.split('/')))
    }
    const parsed = parseRelease(serializeManifest(manifest))
    checkFiles(verifyDir, parsed)
  } finally {
    rmSync(verifyDir, { recursive: true, force: true })
  }

  const target = path.resolve(outDir ?? mkdtempSync(path.join(tmpdir(), 'zentra-release-dry-run-')))
  mkdirSync(target, { recursive: true })
  const releaseFile = path.join(target, 'release.json')
  const installFile = path.join(target, 'install.sh')
  const windowsInstallFile = path.join(target, 'install.ps1')
  const notesFile = path.join(target, 'notes.md')
  const reportFile = path.join(target, 'report.json')
  writeFileSync(releaseFile, serializeManifest(manifest))
  writeFileSync(installFile, install)
  writeFileSync(windowsInstallFile, windows.install)
  chmodSync(installFile, 0o755)
  writeFileSync(notesFile, `${notesResult.notes}\n`)

  const report = {
    dryRun: true,
    signed: false,
    published: false,
    verified: true,
    tag: manifest.tag,
    version: manifest.version,
    commit: manifest.commit,
    previous: order.previous,
    latest: order.latest,
    minimumFrom: manifest.minimumFrom,
    postgres: manifest.postgres,
    images: manifest.images,
    files: { release: releaseFile, install: installFile, installPs1: windowsInstallFile, notes: notesFile, report: reportFile },
    warnings,
  }
  writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`)
  return report
}

function main() {
  let values
  try {
    ({ values } = parseArgs({ options: {
      root: { type: 'string' },
      tag: { type: 'string' },
      commit: { type: 'string' },
      images: { type: 'string' },
      releases: { type: 'string' },
      'minimum-from': { type: 'string', default: '0.0.0' },
      out: { type: 'string' },
      branch: { type: 'string' },
      'no-branch-check': { type: 'boolean', default: false },
      repository: { type: 'string' },
    } }))
  } catch (error) {
    console.error(`::error::${error.message}`)
    process.exit(1)
  }
  if (!values.tag) {
    console.error('Usage: node scripts/release/dry-run.mjs --tag vX.Y.Z [--out dir] [--images file] [--releases file]')
    process.exit(1)
  }
  try {
    const root = path.resolve(values.root ?? ROOT)
    let releases = []
    if (values.releases) {
      releases = JSON.parse(readFileSync(values.releases, 'utf8'))
    } else {
      const tags = git(root, ['tag', '--list', 'v*.*.*'])
      if (tags.ok) releases = tags.out.split('\n').filter(Boolean).map((tag) => ({ tag, draft: false, prerelease: false }))
    }
    const images = values.images ? JSON.parse(readFileSync(values.images, 'utf8')) : undefined
    const report = runDryRun({
      root,
      tag: values.tag,
      commit: values.commit,
      releases,
      images,
      minimumFrom: values['minimum-from'],
      outDir: values.out,
      branch: values['no-branch-check'] ? null : (values.branch ?? 'auto'),
      repository: values.repository,
    })
    console.log(JSON.stringify(report, null, 2))
  } catch (error) {
    console.error(`::error::${error.message}`)
    process.exit(1)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
