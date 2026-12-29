import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { parseRelease } from '../../deploy/tools/release.mjs'
import { MANIFEST_IMAGES } from './manifest.mjs'
import { runDryRun } from './dry-run.mjs'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const cli = fileURLToPath(new URL('./dry-run.mjs', import.meta.url))
const head = () => spawnSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).stdout.trim()
const releases = [{ tag: 'v0.1.0', draft: false, prerelease: false }]

function output(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'zentra-dry-run-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('a dry run builds and checks every release file without signing or publishing', (t) => {
  const outDir = output(t)
  const report = runDryRun({
    root: ROOT, tag: 'v99.0.0', commit: head(), releases, branch: null, outDir, minimumFrom: '0.1.0',
  })
  assert.equal(report.dryRun, true)
  assert.equal(report.signed, false)
  assert.equal(report.published, false)
  assert.equal(report.tag, 'v99.0.0')
  assert.equal(report.version, '99.0.0')
  assert.equal(report.previous, 'v0.1.0')
  assert.equal(report.latest, true)
  assert.equal(report.verified, true)

  const manifest = parseRelease(readFileSync(path.join(outDir, 'release.json'), 'utf8'))
  assert.equal(manifest.version, '99.0.0')
  assert.equal(manifest.minimumFrom, '0.1.0')
  assert.deepEqual(Object.keys(manifest.images), MANIFEST_IMAGES)
  assert.deepEqual(report.images, manifest.images)
  assert.ok(manifest.images.web.startsWith('ghcr.io/'))
  assert.match(manifest.images.web, /@sha256:[0-9a-f]{64}$/)

  const script = readFileSync(path.join(outDir, 'install.sh'), 'utf8')
  assert.doesNotMatch(script, /@VERSION@|@TOOLS_IMAGE@/)
  assert.ok(script.includes("version='99.0.0'"))
  assert.ok(script.includes(`tools='${manifest.images.tools}'`))

  const notes = readFileSync(path.join(outDir, 'notes.md'), 'utf8')
  assert.match(notes, /^## [^\n]*Database changes/m)
  const firstMigration = Object.keys(manifest.migrations).sort()[0]
  assert.ok(notes.includes(`\`${firstMigration}\``))

  assert.equal(existsSync(path.join(outDir, 'release.json.sigstore.json')), false)
  assert.equal(existsSync(path.join(outDir, 'report.json')), true)
})

test('a dry run uses the image digests it is given', (t) => {
  const outDir = output(t)
  const images = Object.fromEntries(MANIFEST_IMAGES.map((name) => [name, `ghcr.io/example/zentra-${name}@sha256:${String(MANIFEST_IMAGES.indexOf(name) + 1).padStart(64, '0')}`]))
  const report = runDryRun({ root: ROOT, tag: 'v99.1.0', commit: head(), releases, branch: null, outDir, images })
  const manifest = parseRelease(readFileSync(path.join(outDir, 'release.json'), 'utf8'))
  assert.deepEqual(manifest.images, images)
  assert.equal(report.images.tools, images.tools)
})

test('a dry run refuses a bad tag, a lower version or missing images', (t) => {
  const outDir = output(t)
  const base = { root: ROOT, tag: 'v99.0.0', commit: head(), releases, branch: null, outDir }
  assert.throws(() => runDryRun({ ...base, tag: '1.0.0' }), /vX\.Y\.Z/)
  assert.throws(() => runDryRun({ ...base, tag: 'v0.0.1' }), /not higher/)
  assert.throws(() => runDryRun({ ...base, commit: 'abc' }), /commit/i)
  const missing = Object.fromEntries(MANIFEST_IMAGES.slice(1).map((name) => [name, `ghcr.io/example/zentra-${name}@sha256:${'a'.repeat(64)}`]))
  assert.throws(() => runDryRun({ ...base, images: missing }), /web/)
})

test('the dry-run command prints a JSON report and writes files', (t) => {
  const dir = output(t)
  const releasesFile = path.join(dir, 'releases.json')
  const outDir = path.join(dir, 'out')
  writeFileSync(releasesFile, JSON.stringify([{ tagName: 'v0.1.0', isDraft: false, isPrerelease: false }]))
  const result = spawnSync(process.execPath, [cli, '--tag', 'v99.0.0', '--releases', releasesFile, '--minimum-from', '0.1.0',
    '--out', outDir, '--no-branch-check'], { cwd: ROOT, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  const report = JSON.parse(result.stdout)
  assert.equal(report.tag, 'v99.0.0')
  assert.equal(report.dryRun, true)
  assert.equal(report.verified, true)
  assert.ok(existsSync(path.join(outDir, 'release.json')))
  assert.ok(existsSync(path.join(outDir, 'install.sh')))
  assert.ok(existsSync(path.join(outDir, 'notes.md')))

  const bad = spawnSync(process.execPath, [cli, '--tag', '1.0.0', '--out', outDir, '--no-branch-check'], { cwd: ROOT, encoding: 'utf8' })
  assert.equal(bad.status, 1)
  assert.match(bad.stderr, /vX\.Y\.Z/)
})
