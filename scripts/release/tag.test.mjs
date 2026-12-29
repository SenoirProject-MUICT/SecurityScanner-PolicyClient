import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { compareTags, compareVersions, formatTag, parseTag } from './tag.mjs'

const cli = fileURLToPath(new URL('./tag.mjs', import.meta.url))
const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' })

test('parseTag reads strict vX.Y.Z release tags', () => {
  assert.deepEqual(parseTag('v1.4.0'), { tag: 'v1.4.0', version: '1.4.0', parts: [1, 4, 0] })
  assert.deepEqual(parseTag('v0.0.0'), { tag: 'v0.0.0', version: '0.0.0', parts: [0, 0, 0] })
  assert.deepEqual(parseTag('v10.20.30'), { tag: 'v10.20.30', version: '10.20.30', parts: [10, 20, 30] })
  // Same limits as deploy/tools/release.mjs: no leading zeros, at most 15 digits per number.
  assert.deepEqual(parseTag('v999999999999999.0.0')?.parts, [999999999999999, 0, 0])
})

test('parseTag refuses anything that is not a vX.Y.Z tag', () => {
  for (const tag of [
    '1.4.0', 'v1.4', 'v1', 'v1.4.0.0', 'v1.4.0-rc.1', 'v1.4.0+build', 'v01.4.0', 'v1.04.0', 'v1.4.00',
    'v1.4.x', ' v1.4.0', 'v1.4.0 ', 'v1234567890123456.0.0', 'V1.4.0', 'v1..4', '', null, undefined, 140,
  ]) assert.equal(parseTag(tag), null, String(tag))
})

test('versions compare numerically, not as text', () => {
  assert.equal(compareVersions('1.4.0', '1.4.0'), 0)
  assert.ok(compareVersions('1.4.0', '1.10.0') < 0)
  assert.ok(compareVersions('1.10.0', '1.4.0') > 0)
  assert.ok(compareVersions('1.9.9', '2.0.0') < 0)
  assert.ok(compareVersions('1.4.1', '1.4.0') > 0)
  assert.ok(compareTags('v1.2.3', 'v1.2.4') < 0)
  assert.equal(compareTags('v1.2.3', 'v1.2.3'), 0)
  assert.throws(() => compareVersions('1.4', '1.4.0'), /vX\.Y\.Z|version/i)
  assert.throws(() => compareTags('1.4.0', 'v1.4.0'), /vX\.Y\.Z|tag/i)
})

test('formatTag builds a tag from a strict version', () => {
  assert.equal(formatTag('1.4.0'), 'v1.4.0')
  assert.throws(() => formatTag('v1.4.0'), /vX\.Y\.Z|version/i)
  assert.throws(() => formatTag('1.4'), /vX\.Y\.Z|version/i)
})

test('the tag command prints the version and fails clearly on a bad tag', () => {
  const good = run('v1.4.0')
  assert.equal(good.status, 0, good.stderr)
  assert.equal(good.stdout.trim(), '1.4.0')

  const bad = run('v1.4')
  assert.equal(bad.status, 1)
  assert.match(bad.stderr, /vX\.Y\.Z/)
  assert.equal(bad.stdout, '')

  const missing = run()
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /Usage/i)
})
