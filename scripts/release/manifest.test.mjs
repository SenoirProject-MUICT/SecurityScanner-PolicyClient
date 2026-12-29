import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { checkFiles, parseRelease } from '../../deploy/tools/release.mjs'
import {
  buildManifest, MANIFEST_FILES, MANIFEST_IMAGES, MIGRATIONS_DIR, postgresVersionFromCompose, serializeManifest, sha256,
} from './manifest.mjs'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const cli = fileURLToPath(new URL('./manifest.mjs', import.meta.url))
const COMMIT = 'a'.repeat(40)
const imageRef = (name) => `ghcr.io/example/zentra-${name}@sha256:${createHash('sha256').update(name).digest('hex')}`
const images = (changes = {}) => ({ ...Object.fromEntries(MANIFEST_IMAGES.map((name) => [name, imageRef(name)])), ...changes })
const run = (args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' })

test('postgresVersionFromCompose reads the pinned database image version', () => {
  assert.equal(postgresVersionFromCompose(readFileSync(path.join(ROOT, 'deploy/compose.yml'), 'utf8')), '17.12.0.006')
  assert.throws(() => postgresVersionFromCompose('services:\n  db:\n    image: postgres:17\n'), /Postgres/i)
})

test('buildManifest makes a release.json the tools image accepts', () => {
  const manifest = buildManifest({ root: ROOT, tag: 'v1.4.0', commit: COMMIT, images: images(), minimumFrom: '1.0.0' })
  assert.equal(manifest.format, 1)
  assert.equal(manifest.version, '1.4.0')
  assert.equal(manifest.tag, 'v1.4.0')
  assert.equal(manifest.commit, COMMIT)
  assert.equal(manifest.minimumFrom, '1.0.0')
  assert.equal(manifest.postgres, '17.12.0.006')
  assert.deepEqual(Object.keys(manifest.images), MANIFEST_IMAGES)
  assert.deepEqual(Object.keys(manifest.files), MANIFEST_FILES)
  for (const name of MANIFEST_FILES) {
    assert.equal(manifest.files[name], sha256(readFileSync(path.join(ROOT, 'deploy', name))), name)
  }
  const migrationDir = path.join(ROOT, MIGRATIONS_DIR)
  const migrationFiles = readdirSync(migrationDir).filter((name) => name.endsWith('.sql')).sort()
  assert.deepEqual(Object.keys(manifest.migrations), migrationFiles)
  for (const name of migrationFiles) {
    assert.equal(manifest.migrations[name], sha256(readFileSync(path.join(migrationDir, name))), name)
  }
  // Prove the tools parser accepts it unchanged, and that its hashes match the repository files.
  const parsed = parseRelease(serializeManifest(manifest))
  assert.equal(parsed.tag, 'v1.4.0')
  const dir = mkdtempSync(path.join(tmpdir(), 'zentra-manifest-'))
  try {
    for (const name of MANIFEST_FILES) {
      mkdirSync(path.join(dir, path.dirname(name)), { recursive: true })
      cpSync(path.join(ROOT, 'deploy', name), path.join(dir, name))
    }
    assert.doesNotThrow(() => checkFiles(dir, parsed))
    writeFileSync(path.join(dir, 'compose.yml'), 'changed')
    assert.throws(() => checkFiles(dir, parsed), (error) => error.code === 'changed-file')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('buildManifest refuses broken input', () => {
  const base = { root: ROOT, tag: 'v1.4.0', commit: COMMIT, images: images() }
  assert.equal(buildManifest(base).minimumFrom, '0.0.0')
  assert.throws(() => buildManifest({ ...base, tag: '1.4.0' }), /vX\.Y\.Z/)
  assert.throws(() => buildManifest({ ...base, commit: 'abc' }), /commit/i)
  for (const missing of MANIFEST_IMAGES) {
    const next = images()
    delete next[missing]
    assert.throws(() => buildManifest({ ...base, images: next }), new RegExp(missing))
  }
  assert.throws(() => buildManifest({ ...base, images: images({ api: 'ghcr.io/example/zentra-api:latest' }) }), /bad-release|image/i)
  assert.throws(() => buildManifest({ ...base, minimumFrom: '2.0.0' }), /bad-release|minimum/i)
})

test('the manifest command writes a valid manifest file', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'zentra-manifest-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const imagesFile = path.join(dir, 'images.json')
  const out = path.join(dir, 'release.json')
  writeFileSync(imagesFile, JSON.stringify(images()))
  const result = run(['--root', ROOT, '--tag', 'v1.4.0', '--commit', COMMIT, '--images', imagesFile, '--minimum-from', '1.0.0', '--out', out])
  assert.equal(result.status, 0, result.stderr)
  const manifest = parseRelease(readFileSync(out, 'utf8'))
  assert.equal(manifest.version, '1.4.0')
  const missing = run(['--root', ROOT, '--tag', 'v1.4.0', '--commit', COMMIT, '--images', path.join(dir, 'none.json'), '--out', out])
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /images/i)
})
