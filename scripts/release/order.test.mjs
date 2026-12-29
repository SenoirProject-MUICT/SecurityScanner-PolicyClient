import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { checkVersionOrder, finishedReleases, normalizeRelease, previousRelease } from './order.mjs'

const cli = fileURLToPath(new URL('./order.mjs', import.meta.url))
const release = (tag, changes = {}) => ({ tag, draft: false, prerelease: false, ...changes })
const run = (args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' })

test('releases are normalized from GitHub API, gh CLI and plain shapes', () => {
  assert.deepEqual(normalizeRelease({ tag_name: 'v1.0.0', draft: false, prerelease: true }), { tag: 'v1.0.0', draft: false, prerelease: true })
  assert.deepEqual(normalizeRelease({ tagName: 'v1.0.0', isDraft: false, isPrerelease: false }), { tag: 'v1.0.0', draft: false, prerelease: false })
  assert.deepEqual(normalizeRelease({ tag: 'v1.0.0' }), { tag: 'v1.0.0', draft: false, prerelease: false })
  assert.equal(normalizeRelease(null), null)
  assert.equal(normalizeRelease({}), null)
})

test('finished releases exclude drafts, pre-releases and malformed tags', () => {
  const releases = [
    release('v1.0.0'),
    release('v1.1.0', { prerelease: true }),
    release('v1.2.0', { draft: true }),
    release('v2.0.0'),
    { tag_name: 'nightly' },
  ]
  assert.deepEqual(finishedReleases(releases).map((item) => item.tag), ['v1.0.0', 'v2.0.0'])
})

test('a new tag must be higher than every finished release', () => {
  const releases = [release('v1.0.0'), release('v1.5.0'), release('v1.6.0', { prerelease: true })]
  const ok = checkVersionOrder({ tag: 'v1.6.0', releases })
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.errors, [])
  assert.equal(ok.previous, 'v1.5.0')
  assert.equal(ok.latest, true)

  // Pre-releases do not block a lower version, and neither do drafts.
  assert.equal(checkVersionOrder({ tag: 'v1.5.0', releases: [release('v1.0.0'), release('v2.0.0', { prerelease: true })] }).ok, true)
  assert.equal(checkVersionOrder({ tag: 'v1.5.0', releases: [release('v1.0.0'), release('v2.0.0', { draft: true })] }).ok, true)

  // The release being checked may already be listed as a pre-release or finished release.
  assert.equal(checkVersionOrder({ tag: 'v1.5.0', releases: [release('v1.0.0'), release('v1.5.0'), release('v1.6.0', { prerelease: true })] }).ok, true)

  for (const [tag, blocking] of [['v1.4.9', 'v1.5.0'], ['v1.5.0', 'v1.6.0']]) {
    const result = checkVersionOrder({ tag, releases: [release('v1.0.0'), release(blocking)] })
    assert.equal(result.ok, false, tag)
    assert.match(result.errors.join('\n'), new RegExp(`not higher than the finished release ${blocking.replaceAll('.', '\\.')}`))
    assert.equal(result.latest, false)
  }
})

test('a tag that is not vX.Y.Z is refused and has no previous release', () => {
  const bad = checkVersionOrder({ tag: '1.5.0', releases: [] })
  assert.equal(bad.ok, false)
  assert.match(bad.errors.join('\n'), /vX\.Y\.Z/)
  assert.equal(bad.previous, null)
  assert.equal(bad.latest, false)
})

test('previousRelease is the highest finished release below the tag', () => {
  const releases = [release('v1.0.0'), release('v1.4.0'), release('v1.10.0'), release('v2.0.0', { prerelease: true }), release('v1.9.0', { draft: true })]
  assert.equal(previousRelease({ tag: 'v1.10.0', releases }), 'v1.4.0')
  assert.equal(previousRelease({ tag: 'v1.11.0', releases }), 'v1.10.0')
  assert.equal(previousRelease({ tag: 'v1.0.0', releases }), null)
  assert.equal(previousRelease({ tag: 'v0.1.0', releases }), null)
})

test('the command prints previous and latest, and fails with a clear error on a lower tag', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'zentra-order-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'releases.json')
  writeFileSync(file, JSON.stringify([release('v1.0.0'), release('v1.4.0'), release('v1.5.0', { prerelease: true })]))

  const ok = run(['v1.5.0', '--releases', file])
  assert.equal(ok.status, 0, ok.stderr)
  assert.equal(ok.stdout, 'previous=v1.4.0\nlatest=true\n')

  const lower = run(['v1.3.0', '--releases', file])
  assert.equal(lower.status, 1)
  assert.match(lower.stderr, /not higher than the finished release v1\.4\.0/)

  const missing = run(['v1.5.0', '--releases', path.join(dir, 'none.json')])
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /releases/i)
})
